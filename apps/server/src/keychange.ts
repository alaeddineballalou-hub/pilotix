// R-11b: changing DATA_KEY (docs/secrets.md §1.5). At its start the server seals what was saved readable (core
// platform/sealing.ts); while DATA_KEY_OLD is there it also seals again, with the new key, what the old one sealed, and
// looks again every 10 minutes: a shop skipped, a value typed in the same instant, another process still on the old key.
// The Doctor shows what is left: the old key may be taken away only at 0.
// Only the website does the passes; during a change each result is also one value of platform.settings, so that the worker,
// which sends the red alerts, sees it too (S-11f).
import { Logger } from '@nestjs/common';
import { sealStoredSecrets, type SealPass, type Tenancy } from '@pilotix/core';
import type { DoctorItem, DoctorLine } from '@pilotix/shared';
import { config } from './config';
import { oldDataKey } from './secretbox';

const EVERY = 10 * 60_000;
const KEY = 'doctor_keychange';
/** A saved result older than this is not today's (the website stopped, or an earlier change of the key). */
const STALE = 3 * EVERY;
const log = new Logger('Secrets');

export interface KeyChangeState {
  /** DATA_KEY_OLD is used */
  on: boolean;
  /** why it is not (empty: there is none) */
  why: string;
  /** the last whole pass (null: not finished yet since the start) */
  last: SealPass | null;
  /** the last pass stopped before its end */
  error: string;
}
let last: SealPass | null = null;
let error = '';
let busy = false;
let timer: NodeJS.Timeout | null = null;

/** The result where the worker reads it (names and numbers only, never a value). */
async function tell(t: Tenancy): Promise<void> {
  if (!oldDataKey().on) return;
  await t.platform
    .query(`INSERT INTO platform.settings (key, value, updated_at) VALUES ($1, $2, now()) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = now()`, [KEY, JSON.stringify({ at: Date.now(), last, error })])
    .catch((e) => log.warn(`DATA_KEY change: its result is not saved: ${(e as Error).message}`));
}

/** A saved result, null when it is too old or not one. */
function told(v: any, now: number): Pick<KeyChangeState, 'last' | 'error'> | null {
  if (typeof v?.at !== 'number' || now - v.at > STALE) return null;
  const p = v.last;
  const whole = p && ['sealed', 'shops', 'renewed', 'left', 'lost', 'failed'].every((k) => typeof p[k] === 'number') && Array.isArray(p.lostAt) && Array.isArray(p.failedAt);
  return { last: whole ? p : null, error: typeof v.error === 'string' ? v.error : '' };
}

/** Where the change is: this process's own passes, or in the worker (which does none) the website's. */
export async function keyChangeState(t: Tenancy, role = config.processRole, now = Date.now()): Promise<KeyChangeState> {
  const key = oldDataKey();
  if (role !== 'worker' || !key.on) return { ...key, last, error };
  const r = await t.platform.query(`SELECT value FROM platform.settings WHERE key = $1`, [KEY]).catch(() => []);
  return { ...key, ...(told(r[0]?.value, now) ?? { last: null, error: '' }) };
}

async function pass(t: Tenancy): Promise<void> {
  if (busy) return;
  busy = true;
  try {
    // since this start nothing is known yet: what a start with other keys had saved is no longer true
    if (!last && !error) await tell(t);
    const r = await sealStoredSecrets(t);
    last = r;
    error = '';
    if (r?.sealed) log.log(`${r.sealed} saved secrets sealed (${r.shops} shops checked)`);
    if (r && oldDataKey().on) log.log(`DATA_KEY change: ${r.renewed} saved secrets sealed again with the new key; still with the old one: ${r.left}, opened by neither: ${r.lost}, shops to look at again: ${r.failed}`);
    if (r && oldDataKey().on && (r.lost || r.failed)) log.warn(`DATA_KEY change, to look at: ${[...r.lostAt.map((w) => `opened by neither key: ${w}`), ...r.failedAt].join(' · ')}`);
  } catch (e) {
    error = (e as Error).message;
    log.warn(`Sealing the saved secrets stopped: ${error}`);
  } finally {
    await tell(t);
    busy = false;
  }
}

/** At the website's start, in the background; again every 10 minutes only while the key is being changed. */
export function keepSealed(t: Tenancy): void {
  const { on, why } = oldDataKey();
  if (why) log.warn(`DATA_KEY_OLD is not used: ${why}`);
  void pass(t);
  if (!on || timer) return;
  timer = setInterval(() => void pass(t), EVERY);
  timer.unref?.();
}

/** The Doctor's line (none outside a change): red when a key is missing or wrong, yellow until it is over, then « may go ». */
export function keyChangeItem(s: KeyChangeState): DoctorItem | null {
  if (!s.on && !s.why) return null;
  const list: DoctorLine[] = [];
  if (s.why) list.push({ label: s.why, n: 0, unit: 'text' });
  else if (s.error) list.push({ label: `Vérification arrêtée : ${s.error.slice(0, 100)}`, n: 0, unit: 'text' });
  else if (!s.last) list.push({ label: 'Vérification en cours', n: 0, unit: 'text' });
  if (s.on && s.last) {
    if (s.last.lost) list.push({ label: 'Clés illisibles, même avec l’ancienne', n: s.last.lost, unit: 'n' });
    for (const w of s.last.lostAt) list.push({ label: `Illisible : ${w}`, n: 0, unit: 'text' });
    if (s.last.left) list.push({ label: 'Clés encore fermées avec l’ancienne', n: s.last.left, unit: 'n' });
    if (s.last.failed) list.push({ label: 'Boutiques à revoir', n: s.last.failed, unit: 'n' });
  }
  if (!list.length) return { id: 'dataKeyDone', level: 'info', area: 'config' };
  return { id: 'dataKey', level: s.why || s.last?.lost ? 'bad' : 'warn', area: 'config', params: { left: s.last?.left ?? 0 }, list };
}
