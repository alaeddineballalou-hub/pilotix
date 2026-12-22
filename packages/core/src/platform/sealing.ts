// The secrets saved before the server had its DATA_KEY (or by an older version) are sealed at each start, in the
// background: the control room's settings, Facebook / TikTok tokens and Turnstile secrets, then every shop's secret
// settings, couriers' keys and notifications key (its private half). Each value is read as it is stored (its text: a sealed value
// is never opened here) and written back only when something in it was still readable, and only if nobody changed it
// meanwhile.
// While DATA_KEY is being changed (R-11b, docs/secrets.md §1.5) the same pass seals again, with the new key, what the old
// one sealed, and counts what is left: the old key may go only at 0.
import type { Db } from '../db';
import { changingKey, isSecretSetting, PLATFORM_SECRETS, renewDeep, SEALED, type SealCount, sealDeep, sealingOn, sealPlatformSetting, sealSetting, sealString } from '../secretbox';
import { loadShops } from './shops';
import type { Tenancy } from './tenancy';

export interface SealPass {
  /** saved readable, sealed now */
  sealed: number;
  shops: number;
  /** values the old key sealed: sealed again with the new one now */
  renewed: number;
  /** values the old key sealed that are still so (changed by someone in the same instant: the next pass does them) */
  left: number;
  /** values neither key opens, left as they are */
  lost: number;
  /** shops not looked at to the end (being made or removed, database busy): the next pass does them */
  failed: number;
  /** where: the place of each lost value, the shop and the reason of each failure (names only, never a value; 10 at most) */
  lostAt: string[];
  failedAt: string[];
}

export async function sealStoredSecrets(t: Tenancy): Promise<SealPass | null> {
  if (!sealingOn()) return null;
  const pass: SealPass = { sealed: 0, shops: 0, renewed: 0, left: 0, lost: 0, failed: 0, lostAt: [], failedAt: [] };
  const note = (list: string[], s: string) => void (list.length < 10 && list.push(s));
  /** One stored text: `next` gives what it should be, `save` writes it (false: someone changed it meanwhile). */
  const one = async (where: string, stored: string, next: (count: SealCount) => string, save: (value: string) => Promise<unknown[]>) => {
    const count: SealCount = { old: 0, lost: 0 };
    const value = next(count);
    pass.lost += count.lost;
    if (count.lost) note(pass.lostAt, where);
    if (value === stored) return;
    const done = (await save(value)).length > 0;
    if (!done) pass.left += count.old;
    else if (count.old) pass.renewed += count.old;
    else pass.sealed++;
  };
  /** The stored JSON as it is (its text, parsed without opening anything), sealed; the same text when nothing changed. */
  const json = (raw: string, seal: (v: unknown) => unknown) => (count: SealCount) => {
    const stored = JSON.parse(raw);
    const next = JSON.stringify(seal(renewDeep(stored, count)));
    return next === JSON.stringify(stored) ? raw : next;
  };
  // the control room's settings
  for (const r of await t.platform.query<{ key: string; raw: string }>(`SELECT key, value::text AS raw FROM platform.settings WHERE key = ANY($1)`, [Object.keys(PLATFORM_SECRETS)]))
    await one(`platform.settings ${r.key}`, r.raw, json(r.raw, (v) => sealPlatformSetting(r.key, v)), (v) => t.platform.query(`UPDATE platform.settings SET value = $2::jsonb WHERE key = $1 AND value::text = $3 RETURNING key`, [r.key, v, r.raw]));
  /**
   * A text column: a value still readable does not start with the seal's mark; during a change of the key the sealed ones
   * too, read behind a « = » so that the database's reader does not open them.
   */
  const texts = async (db: Pick<Db, 'query'>, where: string, table: string, col: string, idCol: string) => {
    const rows = await db.query<{ id: string; v: string }>(`SELECT ${idCol}::text AS id, '=' || ${col} AS v FROM ${table} WHERE ${col} IS NOT NULL AND ${col} <> '' AND ($2::boolean OR left(${col}, ${SEALED.length}) <> $1)`, [SEALED, changingKey()]);
    for (const r of rows) {
      const stored = r.v.slice(1);
      await one(`${where} ${r.id}`, stored, (count) => sealString(renewDeep(stored, count)), (v) => db.query(`UPDATE ${table} SET ${col} = $2 WHERE ${idCol}::text = $1 AND ${col} = $3 RETURNING 1`, [r.id, v, stored]));
    }
  };
  // tokens and widget secrets
  for (const [table, col, idCol] of [
    ['platform.social_links', 'token', 'id'],
    ['platform.social_assets', 'token', 'id'],
    ['platform.turnstile_widgets', 'secret', 'sitekey'],
    ['platform.staff', 'totp_secret', 'id'],
    ['platform.accounts', 'totp_secret', 'id'],
  ] as const)
    await texts(t.platform, `${table}.${col}`, table, col, idCol);
  // a Facebook / TikTok account being linked right now (kept a few minutes; the row a day or more): only for a change
  if (changingKey())
    for (const r of await t.platform.query<{ id: string; raw: string }>(`SELECT state AS id, found::text AS raw FROM platform.social_states WHERE found IS NOT NULL`))
      await one('platform.social_states.found', r.raw, json(r.raw, (v) => sealDeep(v)), (v) => t.platform.query(`UPDATE platform.social_states SET found = $2::jsonb WHERE state = $1 AND found::text = $3 RETURNING 1`, [r.id, v, r.raw]));
  // every shop: its secret settings, its couriers' keys, its notifications key
  const shops = await loadShops(t);
  pass.shops = shops.length;
  for (const s of shops) {
    const db = t.shop(s.schema);
    try {
      for (const r of await db.query<{ key: string; raw: string }>(`SELECT key, value::text AS raw FROM settings WHERE key LIKE 'secret\\_%' OR key = 'landing_secret'`)) {
        if (!isSecretSetting(r.key)) continue;
        await one(`${s.schema} ${r.key}`, r.raw, json(r.raw, (v) => sealSetting(r.key, v)), (v) => db.query(`UPDATE settings SET value = $2::jsonb WHERE key = $1 AND value::text = $3 RETURNING 1`, [r.key, v, r.raw]));
      }
      for (const r of await db.query<{ id: string; raw: string }>(`SELECT id::text AS id, credentials::text AS raw FROM delivery_companies WHERE credentials IS NOT NULL`))
        await one(`${s.schema} delivery_companies ${r.id}`, r.raw, json(r.raw, (v) => sealDeep(v)), (v) => db.query(`UPDATE delivery_companies SET credentials = $2::jsonb WHERE id::text = $1 AND credentials::text = $3 RETURNING 1`, [r.id, v, r.raw]));
      await texts(db, `${s.schema} push_keys.private_key`, 'push_keys', 'private_key', 'id');
    } catch (e) {
      // a shop being made or removed right now: the next pass does it
      pass.failed++;
      note(pass.failedAt, `${s.schema}: ${(e as Error).message}`);
    }
  }
  return pass;
}
