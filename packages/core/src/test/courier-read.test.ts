// « À jour il y a … » (ledger S-10b): when each delivery company's parcels were last all read (Suivi), « Dernière mise à
// jour » in Réglages (`courier_last_sync`, read there but written by nothing until 25 Dec 2026), and when a team board's
// numbers were read. A reading that failed never makes the screen say « just now ».
import assert from 'node:assert/strict';
import { before, test } from 'node:test';
import { call, Ctx, Db } from '../index';
import { wholeRead } from '../modules/delivery';
import { EMAILS, setup } from './harness';

let db: Db;
let as: (email: string, server?: Ctx['server']) => Promise<Ctx>;
let zr: number;
let parcel: number;
const T0 = Date.now();

before(async () => {
  ({ db, as } = await setup(200));
  zr = Number((await db.query(`SELECT id FROM delivery_companies WHERE kind = 'zr' ORDER BY id LIMIT 1`))[0].id);
  // ZR alone (the others off), one parcel of it on the road
  await db.query('UPDATE delivery_companies SET active = (id = $1)', [zr]);
  parcel = Number((await db.query(`SELECT id FROM orders WHERE conf_status = 'confirmed' AND NOT is_exchange ORDER BY id LIMIT 1`))[0].id);
  await db.query(`UPDATE orders SET company_id = $2, tracking = 'READ-1', ext_id = 'READ-1', livreur_id = NULL, follow_status = 'out_for_delivery' WHERE id = $1`, [parcel, zr]);
});

type Zr = 'ok' | 'down' | 'away' | 'refused' | 'silent' | 'oneAway' | 'cut' | 'oneLost';
/** a person at T0 + `s` seconds, ZR answering this way */
const at = async (s: number, says: Zr = 'ok', email: string = EMAILS.admin): Promise<Ctx> => ({
  ...(await as(email, {
    courier: async (action: string, args: any) => {
      if (action !== 'track') return [];
      if (says === 'down') throw new Error('ZR ne répond pas');
      if (says === 'silent') return [];
      const good = (i: any) => ({ id: i.id, key: 'sortie_en_livraison', status: 'Sortie en livraison', at: null });
      if (says === 'oneAway') return args.items.map((i: any, k: number) => (k ? good(i) : { id: i.id, status: '', at: null, error: 'ZR 503', away: true }));
      // the adapters leave out in silence what they did not reach (240 s) or the company does not know
      if (says === 'cut') return args.items.slice(0, Math.ceil(args.items.length / 2)).map(good);
      if (says === 'oneLost') return args.items.slice(1).map(good);
      return args.items.map((i: any) => (says === 'ok' ? good(i) : { id: i.id, status: '', at: null, error: 'non lu', ...(says === 'away' ? { away: true } : {}) }));
    },
    meta: async () => null,
    hashPassword: async (v: string) => v,
  } as any)),
  now: () => T0 + s * 1000,
});
const age = async (s: number, email: string = EMAILS.suivi) => (await call('delivery.readAge', await at(s, 'ok', email), {})) as { company: string; keys: boolean; live: boolean; seconds: number | null }[];
const seconds = async (s: number) => (await age(s)).map((c) => c.seconds);
const lastSync = async () => ((await call('admin.settings.get', await at(0), {})) as any).lastSync;

test('before the first reading: not read yet, nothing in Réglages', async () => {
  assert.deepEqual(await seconds(0), [null]);
  assert.equal(await lastSync(), null);
});

test('all the parcels read: its age, and Réglages says when, how many', async () => {
  const r: any = await call('delivery.sync', await at(0), {});
  assert.ok(r.checked >= 1);
  assert.deepEqual(await seconds(0), [0]);
  assert.deepEqual(await seconds(240), [240]);
  assert.deepEqual(await lastSync(), { at: new Date(T0).toISOString(), checked: r.checked, changed: r.changed });
});

test('a reading that failed, or of one parcel only, never makes it younger', async () => {
  await db.query(`UPDATE orders SET company_id = $1, tracking = 'READ-' || id, livreur_id = NULL, follow_status = 'out_for_delivery' WHERE id IN (SELECT id FROM orders WHERE conf_status = 'confirmed' AND NOT is_exchange AND id <> $2 ORDER BY id LIMIT 30)`, [zr, parcel]);
  const said = await lastSync();
  for (const says of ['down', 'away', 'refused', 'silent', 'oneAway', 'cut'] as const) {
    await call('delivery.sync', await at(300, says), {});
    assert.deepEqual(await seconds(360), [360], says);
    // Réglages: nothing answered = no « Dernière mise à jour »
    if (says !== 'oneAway' && says !== 'cut') assert.deepEqual(await lastSync(), said, says);
  }
  await call('delivery.syncOne', await at(310, 'ok', EMAILS.suivi), { orderId: parcel });
  await call('delivery.hookWork', await at(320), { companyId: zr, trackings: ['READ-1'] });
  assert.deepEqual(await seconds(360), [360], 'one parcel');
  // the whole run failed: Réglages keeps the last good one
  await db.query(`UPDATE settings SET value = $1 WHERE key = 'courier_last_sync'`, [JSON.stringify({ at: 'before', checked: 1, changed: 0 })]);
  await call('delivery.sync', await at(330, 'down'), {});
  assert.equal((await lastSync()).at, 'before');
  // one company asked alone: its own age, not « every company »
  await call('delivery.sync', await at(400), { companyId: zr });
  assert.deepEqual(await seconds(400), [0]);
  assert.equal((await lastSync()).at, 'before');
});

test('a company that calls Pilotix itself: its open alerts alone (every 5 minutes) are not a full reading', async () => {
  await db.query(`UPDATE delivery_companies SET config = jsonb_set(COALESCE(config, '{}'::jsonb), '{settings}', COALESCE(config->'settings', '{}'::jsonb) || '{"webhook_id":"hook-1"}'::jsonb) WHERE id = $1`, [zr]);
  await db.query(`UPDATE orders SET follow_status = 'alert' WHERE id = $1`, [parcel]);
  await call('delivery.sync', await at(700), { fast: true });
  assert.deepEqual((await age(700)).map((c) => [c.live, c.seconds]), [[true, 300]]);
  assert.equal((await lastSync()).at, 'before', 'nor « Dernière mise à jour »');
  await call('delivery.sync', await at(1000), {});
  assert.deepEqual(await seconds(1000), [0]);
  // one parcel ZR does not know never keeps the age growing for ever
  await call('delivery.sync', await at(1100, 'oneLost'), {});
  assert.deepEqual(await seconds(1100), [0]);
});

test('a company Pilotix does not read is said, never hidden behind the others: never read, or its keys are gone', async () => {
  const other = Number((await db.query(`SELECT id FROM delivery_companies WHERE kind = 'yalidine' ORDER BY id LIMIT 1`))[0].id);
  await db.query('UPDATE delivery_companies SET active = true WHERE id = $1', [other]);
  const list = async () => (await age(1100)).map((c) => [c.keys, c.seconds]).sort();
  assert.deepEqual(await list(), [[true, 0], [true, null]].sort());
  // Yalidine has nothing on the road: it never answers in ZR's place in Réglages
  await db.query('UPDATE orders SET company_id = NULL WHERE company_id = $1', [other]);
  const said = await lastSync();
  for (const says of ['away', 'silent', 'down'] as const) {
    await call('delivery.sync', await at(1200, says), {});
    assert.deepEqual(await lastSync(), said, says);
  }
  await call('delivery.sync', await at(1300), {});
  assert.notDeepEqual(await lastSync(), said);
  await db.query('UPDATE delivery_companies SET active = false WHERE id = $1', [other]);
  const had = (await db.query('SELECT credentials FROM delivery_companies WHERE id = $1', [zr]))[0].credentials;
  await db.query(`UPDATE delivery_companies SET credentials = '{}'::jsonb WHERE id = $1`, [zr]);
  assert.deepEqual(await list(), [[false, null]], 'its parcels are on the road, nobody reads them');
  await db.query('UPDATE delivery_companies SET credentials = $2 WHERE id = $1', [zr, typeof had === 'string' ? had : JSON.stringify(had)]);
});

test('what counts as all read: 1 parcel in 20 left out at most, never a list cut at 2000', () => {
  const yes: [number, number][] = [[0, 0], [1, 1], [2, 1], [20, 19], [100, 95], [1999, 1999]];
  const no: [number, number][] = [[1, 0], [3, 1], [20, 18], [100, 94], [2000, 2000]];
  for (const [road, got] of yes) assert.ok(wholeRead(road, got), `${got} of ${road}`);
  for (const [road, got] of no) assert.ok(!wholeRead(road, got), `${got} of ${road}`);
});

test('nothing on the road: nothing can be late; a company switched off is not said', async () => {
  await db.query(`UPDATE orders SET company_id = NULL WHERE company_id = $1`, [zr]);
  await call('delivery.sync', await at(2000, 'down'), {});
  assert.deepEqual(await seconds(2000), [0]);
  assert.equal((await lastSync()).at, new Date(T0 + 2000 * 1000).toISOString(), 'Réglages: nobody had anything to ask, still said');
  await db.query('UPDATE delivery_companies SET active = false');
  assert.deepEqual(await age(2000), []);
});

test('who may ask: the team of the orders, not a livreur; the demo is never late', async () => {
  await db.query('UPDATE delivery_companies SET active = (id = $1)', [zr]);
  for (const email of [EMAILS.conf, EMAILS.depot, EMAILS.admin]) assert.equal((await age(2000, email)).length, 1, email);
  await assert.rejects(age(2000, EMAILS.livreur), /refusé/);
  assert.deepEqual(((await call('delivery.readAge', await as(EMAILS.suivi), {})) as any[]).map((c) => c.seconds), [0]);
});

test('a team board says when its numbers were read: the first reading’s time while the server gives it again', async () => {
  const { boardCache } = await import('../modules/board');
  const range = { from: new Date(T0 - 7 * 86_400_000).toISOString(), to: new Date(T0).toISOString(), area: 'suivi' };
  const admin = await as(EMAILS.admin);
  boardCache.ttlMs = 20_000;
  try {
    const first: any = await call('stats.board', { ...admin, now: () => T0 }, range);
    assert.deepEqual([first.readAt, first.keptMs], [new Date(T0).toISOString(), 20_000]);
    const again: any = await call('stats.board', { ...admin, now: () => T0 + 9000 }, range);
    assert.equal(again.readAt, first.readAt, 'the same numbers keep their time');
  } finally {
    boardCache.ttlMs = 0;
  }
  const off: any = await call('stats.board', { ...admin, now: () => T0 + 9000 }, range);
  assert.deepEqual([off.readAt, off.keptMs], [new Date(T0 + 9000).toISOString(), 0]);
});
