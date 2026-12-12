// Call recording, step 2: the recordings (the owner, 11 Dec 2026: « Okk do step 2 now », then Cloudflare R2, 30 days,
// an agency's calls only for the agency, any connection). The Android app sends the phone's own recordings of the calls
// with the agent's own clients; the administrator hears every call, a chef d'équipe his team's, never the seller nor the
// agent himself; each listen is written down; 30 days, then deleted. Off until the administrator turns it on.
import assert from 'node:assert/strict';
import { before, test } from 'node:test';
import { CALLREC, callExtOf, DEMO_PASSWORD, isSound } from '@pilotix/shared';
import { call as rawCall, Ctx, Db, login, migrate, migrateAll, PCtx, pgliteTenancy, platformCall, seedBase, shopCtx, shopStatus, staffLogin, Tenancy } from '../index';
import { attachProfile, confirmSignup, loadShop, passwordFromLink, startSignup } from '../platform';
import { createOrder } from '../modules/orders';
import { getSetting, setSetting } from '../settings';
import { EMAILS, setup } from './harness';

const call = (name: string, ctx: Ctx, input: unknown) => rawCall(name, ctx, input) as Promise<any>;

let db: Db;
let admin: Ctx;
let vendeur: Ctx;
let yacine: Ctx;
let amel: Ctx;
let samira: Ctx;
let rania: Ctx;
let karim: Ctx;
const id = async (email: string) => Number((await db.query('SELECT id FROM profiles WHERE email = $1', [email]))[0].id);

/** A small M4A file (« ftyp » at byte 4), `n` bytes long. */
const m4a = (n: number) => {
  const b = new Uint8Array(n);
  b.set([0, 0, 0, 0x20, 0x66, 0x74, 0x79, 0x70, 0x4d, 0x34, 0x41, 0x20]);
  for (let i = 12; i < n; i++) b[i] = (i * 31) % 251;
  return b;
};
const b64 = (u: Uint8Array) => Buffer.from(u).toString('base64');
const free: number[] = [];
/** An order of the demo, made this agent's, new, with this number (and came now). */
async function orderOf(agent: number, phone: string, over?: 'delivered' | 'cancelled'): Promise<number> {
  const o = free.shift()!;
  await db.query(
    `UPDATE orders SET agent_id = $2, follow_agent_id = NULL, phone = $3, phone2 = NULL, conf_status = $4, follow_status = $5, created_at = now(), updated_at = $6::timestamptz,
       delivered_at = CASE WHEN $5::text = 'delivered' THEN $6::timestamptz END WHERE id = $1`,
    [o, agent, phone, over === 'cancelled' ? 'cancelled' : over ? 'confirmed' : 'new', over === 'delivered' ? 'delivered' : null, new Date(Date.now() - (over ? 10 : 0) * 86_400_000).toISOString()],
  );
  await db.query(`DELETE FROM order_events WHERE order_id = $1 AND kind IN ('conf_status', 'follow_status')`, [o]);
  return o;
}
const send = (ctx: Ctx, phone: string, at: number, extra: Record<string, unknown> = {}) => {
  const file = m4a(4000);
  return call('callrec.start', ctx, { phone, at, seconds: 42, dir: 'out', ext: 'm4a', bytes: file.length, source: 'android', data: b64(file), ...extra });
};

before(async () => {
  const s = await setup(60);
  db = s.db;
  admin = await s.as(EMAILS.admin);
  vendeur = await s.as(EMAILS.vendeur);
  yacine = await s.as(EMAILS.manager);
  amel = await s.as(EMAILS.manager2);
  samira = await s.as(EMAILS.conf);
  rania = await s.as(EMAILS.conf2);
  karim = await s.as(EMAILS.depot);
  free.push(...(await db.query('SELECT id FROM orders ORDER BY id LIMIT 30')).map((r: any) => Number(r.id)));
});

test('the files Pilotix takes: the recorders’ sound files only', () => {
  assert.ok(isSound(m4a(100)));
  assert.ok(isSound(new TextEncoder().encode('#!AMR\n0123456789abc')));
  assert.ok(isSound(new TextEncoder().encode('ID3\u0004\u0000\u0000\u0000\u0000\u0000\u0000\u0000\u0000')));
  assert.ok(isSound(new Uint8Array([0x4f, 0x67, 0x67, 0x53, 0, 2, 0, 0, 0, 0, 0, 0])));
  assert.ok(!isSound(new TextEncoder().encode('<html><script>alert(1)</script></html>')));
  assert.ok(!isSound(new Uint8Array(4)));
  assert.equal(callExtOf('Appel 0550 12.M4A'), 'm4a');
  assert.equal(callExtOf('voice', 'audio/mpeg'), 'mp3');
  assert.equal(callExtOf('page.html', 'text/html'), null);
});

test('off until the administrator turns it on: the app is told so and nothing is taken', async () => {
  const { now: clock, ...off } = await call('callrec.clients', samira, {});
  assert.deepEqual(off, { on: false, since: null, phones: [] });
  assert.ok(Math.abs(clock - Date.now()) < 60_000, 'Pilotix’s clock, for the app to measure its own');
  const o = await orderOf(await id(EMAILS.conf), '0550001001');
  assert.equal((await send(samira, '0550001001', Date.now())).skip, 'off');
  assert.equal((await db.query('SELECT count(*)::int AS n FROM call_recordings'))[0].n, 0);
  free.unshift(o);
});

test('only the administrator turns it on or off: never the seller, a chef or an agent', async () => {
  await assert.rejects(call('callrec.setOn', vendeur, { on: true }), /Accès refusé/);
  await assert.rejects(call('callrec.setOn', yacine, { on: true }), /Accès refusé/);
  await assert.rejects(call('callrec.setOn', samira, { on: true }), /Accès refusé/);
  const on = await call('callrec.setOn', admin, { on: true });
  assert.equal(on.on, true);
  assert.ok(Date.now() - Date.parse(on.since) < 60_000, 'from now');
  // turned on again: the same moment (a call made while it was on stays taken)
  assert.equal((await call('callrec.setOn', admin, { on: true })).since, on.since);
  const st = await call('callrec.state', admin, {});
  assert.deepEqual([st.on, st.storage, st.admin, st.keepDays], [true, 'local', true, 30]);
});

test('a call made before it was turned on is never taken; nor one from the future or from last week', async () => {
  await orderOf(await id(EMAILS.conf), '0550001002');
  assert.equal((await send(samira, '0550001002', Date.now() - 3_600_000)).skip, 'before');
  assert.equal((await send(samira, '0550001002', Date.now() + 3_600_000)).skip, 'old');
});

test('a phone whose clock is 10 minutes ahead: its call is kept at its real time, and found again when sent again', async () => {
  const o = await orderOf(await id(EMAILS.conf), '0550001003');
  const real = Date.now() + 21_000;
  const ahead = real + 600_000;
  // an app that does not say how far its clock is: a call « from the future », left
  assert.equal((await send(samira, '0550001003', ahead)).skip, 'old');
  const r = await send(samira, '0550001003', ahead, { skew: -600_000 });
  assert.equal(r.done, true);
  const row = (await db.query('SELECT order_id, started_at, phone_at FROM call_recordings WHERE id = $1', [r.id]))[0];
  assert.equal(Number(row.order_id), o);
  assert.equal(new Date(row.started_at).getTime(), real, 'kept at its real time');
  assert.equal(new Date(row.phone_at).getTime(), ahead, 'named by the phone’s own time of the call');
  assert.deepEqual((await call('callrec.forOrder', admin, { orderId: o })).rows.map((x: any) => [x.at, x.ext]), [[new Date(real).toISOString(), 'm4a']], 'shown at its real time, with its kind');
  // sent again, the clock measured a little differently: the same call, nothing new
  const again = await send(samira, '0550001003', ahead, { skew: -600_450 });
  assert.deepEqual([again.id, again.done], [r.id, true]);
  assert.equal((await db.query('SELECT count(*)::int AS n FROM call_recordings WHERE order_id = $1', [o]))[0].n, 1);
  // a small difference (under 2 minutes): the phone's time is kept as it is
  const near = await send(samira, '0550001003', real + 60_000, { skew: 40_000 });
  assert.equal(new Date((await db.query('SELECT started_at FROM call_recordings WHERE id = $1', [near.id]))[0].started_at).getTime(), real + 60_000);
  // a phone 10 minutes behind: corrected the other way
  const behind = await send(samira, '0550001003', real + 120_000 - 600_000, { skew: 600_000 });
  assert.equal(new Date((await db.query('SELECT started_at FROM call_recordings WHERE id = $1', [behind.id]))[0].started_at).getTime(), real + 120_000);
});

test('the purge: what is not in the bucket goes at once, even when the bucket’s files cannot be taken away now', async () => {
  const o = await orderOf(await id(EMAILS.conf), '0550009001');
  const agent = await id(EMAILS.conf);
  // two old files « in the bucket » (no bucket in this test: they cannot be taken away now)
  for (const n of [1, 2])
    await db.query(
      `INSERT INTO call_recordings (profile_id, order_id, direction, started_at, seconds, bytes, ext, source, status, store, key)
       VALUES ($1, $2, 'out', $3::timestamptz, 10, 100, 'm4a', 'android', 'ready', 'r2', $4)`,
      [agent, o, new Date(Date.now() - 40 * 86_400_000 - n * 1000).toISOString(), `callrec/test/2026-11/${n}-abc.m4a`],
    );
  // an old recording kept in the database (the preview's) and a send stuck for 3 days, its first piece here
  const local = await send(samira, '0550009001', Date.now() + 23_000);
  await db.query(`UPDATE call_recordings SET started_at = now() - interval '35 days' WHERE id = $1`, [local.id]);
  const stuck = await call('callrec.start', samira, { phone: '0550009001', at: Date.now() + 24_000, seconds: 42, dir: 'out', ext: 'm4a', bytes: 2_500_000, source: 'android' });
  await call('callrec.part', samira, { id: stuck.id, n: 0, data: b64(m4a(2_000_000)) });
  await db.query(`UPDATE call_recordings SET created_at = now() - interval '3 days' WHERE id = $1`, [stuck.id]);
  const p = await call('callrec.purge', admin, {});
  assert.deepEqual(await db.query('SELECT id FROM call_recordings WHERE id = ANY($1::bigint[])', [[local.id, stuck.id]]), [], 'gone, the bucket or not');
  assert.equal((await db.query('SELECT count(*)::int AS n FROM call_recording_parts WHERE recording_id = $1', [stuck.id]))[0].n, 0, 'its pieces with it');
  assert.equal((await db.query(`SELECT count(*)::int AS n FROM call_recordings WHERE store = 'r2'`))[0].n, 2, 'the bucket’s files stay listed: the next hour tries again');
  assert.equal(p.left, 2);
  await db.query(`DELETE FROM call_recordings WHERE store = 'r2'`);
});

test('the app gets the numbers of my own clients only: never another agent’s, never one whose order is over', async () => {
  const me = await id(EMAILS.conf);
  await orderOf(me, '0550002001');
  await orderOf(await id(EMAILS.conf2), '0550002002');
  await orderOf(me, '0550002003', 'delivered');
  await orderOf(me, '0550002004', 'cancelled');
  const r = await call('callrec.clients', samira, {});
  assert.equal(r.on, true);
  assert.ok(r.phones.includes('0550002001'), 'my client');
  assert.ok(!r.phones.includes('0550002002'), 'Rania’s client');
  assert.ok(!r.phones.includes('0550002003'), 'delivered 10 days ago: his number is hidden from me now (oldphones.ts)');
  assert.ok(!r.phones.includes('0550002004'), 'cancelled 10 days ago');
  // the depot and the seller send nothing (the seller's roles include confirmation, but he does not call by his own)
  await assert.rejects(call('callrec.clients', karim, {}), /Accès refusé/);
  const { now: _clock, ...sellerSees } = await call('callrec.clients', vendeur, {});
  assert.deepEqual(sellerSees, { on: false, since: null, phones: [] });
  await assert.rejects(send(vendeur, '0550002001', Date.now() + 500), /appellent les clients/);
});

test('a call with my client goes on the order whose call button I pressed; a call back on my newest order still going', async () => {
  const me = await id(EMAILS.conf);
  const old = await orderOf(me, '0550003001');
  const recent = await orderOf(me, '0550003001');
  await db.query(`UPDATE orders SET created_at = now() - interval '3 days' WHERE id = $1`, [old]);
  await call('orders.logCall', samira, { id: old });
  const out = await send(samira, '+213 550 00 30 01', Date.now() + 1500);
  assert.equal(out.skip, null);
  assert.equal(out.done, true);
  const row = (await db.query('SELECT order_id, direction, seconds, status, store, source FROM call_recordings WHERE id = $1', [out.id]))[0];
  assert.deepEqual([Number(row.order_id), row.direction, row.seconds, row.status, row.store, row.source], [old, 'out', 42, 'ready', 'local', 'android']);
  const back = await send(samira, '0550003001', Date.now() + 3000, { dir: 'in' });
  assert.equal(Number((await db.query('SELECT order_id FROM call_recordings WHERE id = $1', [back.id]))[0].order_id), recent, 'the newest');
  // sent again (the app after a cut): the same recording, nothing twice
  const at = Date.now() + 5000;
  const a = await send(samira, '0550003001', at);
  const b = await send(samira, '0550003001', at);
  assert.deepEqual([b.id, b.done], [a.id, true]);
});

test('a call with someone who is not my client is never taken', async () => {
  await orderOf(await id(EMAILS.conf2), '0550004001');
  assert.equal((await send(samira, '0550004001', Date.now() + 7000)).skip, 'notClient', 'Rania’s client');
  assert.equal((await send(samira, '0660999999', Date.now() + 8000)).skip, 'notClient', 'a personal call');
  assert.equal((await send(samira, '+33 6 12 34 56 78', Date.now() + 9000)).skip, 'notClient');
  // by hand on an order that is not mine
  const theirs = await orderOf(await id(EMAILS.conf2), '0550004002');
  const file = m4a(3000);
  const r = await call('callrec.start', samira, { orderId: theirs, at: Date.now() + 10_000, seconds: 30, dir: 'out', ext: 'm4a', bytes: file.length, source: 'upload', data: b64(file) });
  assert.equal(r.skip, 'notClient');
});

test('a long recording comes in pieces, in any order, sent again after a cut; a piece missing or cut is refused', async () => {
  const me = await id(EMAILS.conf);
  await orderOf(me, '0550005001');
  const file = m4a(CALLREC.partBytes + 1234);
  const at = Date.now() + 12_000;
  const s = await call('callrec.start', samira, { phone: '0550005001', at, seconds: 600, dir: 'out', ext: 'm4a', bytes: file.length, source: 'android' });
  assert.deepEqual([s.done, s.have, s.skip], [false, [], null]);
  const piece = (n: number) => b64(file.subarray(n * CALLREC.partBytes, (n + 1) * CALLREC.partBytes));
  await assert.rejects(call('callrec.finish', samira, { id: s.id }), /morceaux manquent/);
  assert.deepEqual((await call('callrec.part', samira, { id: s.id, n: 1, data: piece(1) })).have, [1]);
  // a piece of the wrong size, or a piece past the end
  await assert.rejects(call('callrec.part', samira, { id: s.id, n: 0, data: piece(1) }), /abîmé/);
  await assert.rejects(call('callrec.part', samira, { id: s.id, n: 2, data: piece(1) }), /inconnu/);
  // someone else cannot add to my recording
  await assert.rejects(call('callrec.part', rania, { id: s.id, n: 0, data: piece(0) }), /inconnu/);
  // after a cut: the app asks again and sends what is missing
  assert.deepEqual((await call('callrec.start', samira, { phone: '0550005001', at, seconds: 600, dir: 'out', ext: 'm4a', bytes: file.length, source: 'android' })).have, [1]);
  assert.deepEqual((await call('callrec.part', samira, { id: s.id, n: 0, data: piece(0) })).have, [0, 1]);
  assert.deepEqual((await call('callrec.part', samira, { id: s.id, n: 0, data: piece(0) })).have, [0, 1], 'twice is fine');
  assert.deepEqual(await call('callrec.finish', samira, { id: s.id }), { done: true });
  const kept = (await db.query('SELECT status, data FROM call_recordings WHERE id = $1', [s.id]))[0];
  assert.equal(kept.status, 'ready');
  assert.deepEqual(Buffer.from(kept.data, 'base64'), Buffer.from(file), 'the same file');
  assert.equal((await db.query('SELECT count(*)::int AS n FROM call_recording_parts WHERE recording_id = $1', [s.id]))[0].n, 0, 'its pieces are gone');
});

test('a file that is not a sound is refused, and nothing is kept', async () => {
  await orderOf(await id(EMAILS.conf), '0550006001');
  const page = new TextEncoder().encode('<html><body>not a call</body></html>');
  await assert.rejects(
    call('callrec.start', samira, { phone: '0550006001', at: Date.now() + 14_000, seconds: 20, dir: 'out', ext: 'm4a', bytes: page.length, source: 'android', data: b64(page) }),
    /pas un enregistrement/,
  );
  assert.equal((await db.query(`SELECT count(*)::int AS n FROM call_recordings r JOIN orders o ON o.id = r.order_id WHERE o.phone = '0550006001'`))[0].n, 0);
  // a size that does not match its file
  await assert.rejects(call('callrec.start', samira, { phone: '0550006001', at: Date.now() + 15_000, seconds: 20, dir: 'out', ext: 'm4a', bytes: 999, source: 'android', data: b64(m4a(1000)) }), /abîmé/);
});

test('who hears: the administrator every call, a chef his team’s; never the seller, another chef’s team or the agent', async () => {
  const me = await id(EMAILS.conf);
  const o = await orderOf(me, '0550007001');
  const r = await send(samira, '0550007001', Date.now() + 16_000);
  const list = async (ctx: Ctx) => (await call('callrec.forOrder', ctx, { orderId: o })).rows.map((x: any) => `${x.agent}:${x.dir}:${x.seconds}`);
  assert.deepEqual(await list(admin), ['Samira:out:42']);
  assert.deepEqual(await list(yacine), ['Samira:out:42'], 'Samira is in Yacine’s team');
  assert.deepEqual(await list(amel), [], 'not Amel’s team');
  await assert.rejects(call('callrec.listen', amel, { id: r.id }), /introuvable/);
  await assert.rejects(call('callrec.forOrder', vendeur, { orderId: o }), /Accès refusé/);
  await assert.rejects(call('callrec.listen', vendeur, { id: r.id }), /Accès refusé/);
  await assert.rejects(call('callrec.forOrder', samira, { orderId: o }), /Accès refusé/);
  await assert.rejects(call('callrec.listen', samira, { id: r.id }), /Accès refusé/);
  // listening gives the file (the preview: the file itself; a server: a link to the bucket for an hour) and is written down
  const heard = await call('callrec.listen', yacine, { id: r.id });
  assert.match(heard.url, /^data:audio\/mp4;base64,/);
  await call('callrec.listen', admin, { id: r.id });
  const nameOf = async (email: string) => String((await db.query('SELECT name FROM profiles WHERE email = $1', [email]))[0].name);
  const log = (await call('callrec.listens', admin, {})).rows;
  assert.deepEqual(log.slice(0, 2).map((x: any) => [x.who, x.agent]), [[await nameOf(EMAILS.admin), 'Samira'], [await nameOf(EMAILS.manager), 'Samira']], 'newest first');
  assert.ok(log.every((x: any) => x.orderRef && x.callAt));
  // only the administrator reads who listened
  await assert.rejects(call('callrec.listens', yacine, {}), /Accès refusé/);
  await assert.rejects(call('callrec.listens', vendeur, {}), /Accès refusé/);
});

test('30 days, then deleted (the listens stay a year); turned off, nothing more is taken', async () => {
  const o = await orderOf(await id(EMAILS.conf), '0550008001');
  const r = await send(samira, '0550008001', Date.now() + 18_000);
  await db.query(`UPDATE call_recordings SET started_at = now() - interval '31 days' WHERE id = $1`, [r.id]);
  assert.deepEqual((await call('callrec.forOrder', admin, { orderId: o })).rows, [], 'not shown after 30 days');
  await assert.rejects(call('callrec.listen', admin, { id: r.id }), /introuvable/);
  const p = await call('callrec.purge', admin, {});
  assert.ok(p.removed >= 1);
  assert.equal((await db.query('SELECT count(*)::int AS n FROM call_recordings WHERE id = $1', [r.id]))[0].n, 0);
  await assert.rejects(call('callrec.purge', yacine, {}), /Accès refusé/);
  await call('callrec.setOn', admin, { on: false });
  assert.equal((await send(samira, '0550008001', Date.now() + 19_000)).skip, 'off');
  assert.deepEqual((await call('callrec.clients', samira, {})).phones, []);
  await call('callrec.setOn', admin, { on: true });
});

test('never a call made before the order came (a friend who orders two days later)', async () => {
  await orderOf(await id(EMAILS.conf), '0550009001');
  // recording on since 6 hours; the order came now; the call was an hour ago
  await setSetting(db, 'callrec', { on: true, since: new Date(Date.now() - 6 * 3_600_000).toISOString() });
  assert.equal((await send(samira, '0550009001', Date.now() - 3_600_000)).skip, 'notClient');
  assert.equal((await send(samira, '0550009001', Date.now() + 20_000)).skip, null, 'after it came: taken');
});

test('a SAV ticket: its customer is my client while it is open or its satisfaction call is still to make, not after', async () => {
  const me = await id(EMAILS.conf);
  const o = free.shift()!;
  await db.query(`UPDATE orders SET agent_id = NULL, follow_agent_id = NULL, phone = '0550010001', conf_status = 'confirmed', follow_status = 'delivered', delivered_at = now() - interval '20 days', updated_at = now() - interval '20 days', created_at = now() - interval '25 days' WHERE id = $1`, [o]);
  await db.query(`DELETE FROM order_events WHERE order_id = $1 AND kind IN ('conf_status', 'follow_status')`, [o]);
  const k = Number((await db.query(`INSERT INTO complaints (ref, order_id, phone, type, wish, status, assigned_to) VALUES ('SAV-T1', $1, '0550010001', 'broken', 'exchange', 'open', $2) RETURNING id`, [o, me]))[0].id);
  assert.ok((await call('callrec.clients', samira, {})).phones.includes('0550010001'), 'open ticket');
  await db.query(`UPDATE complaints SET status = 'resolved', resolved_at = now() - interval '2 days' WHERE id = $1`, [k]);
  assert.ok((await call('callrec.clients', samira, {})).phones.includes('0550010001'), 'resolved, the satisfaction call still to make');
  await db.query(`UPDATE complaints SET satisfaction = 4, satisfaction_at = now() WHERE id = $1`, [k]);
  assert.ok(!(await call('callrec.clients', samira, {})).phones.includes('0550010001'), 'asked how it went: his number is hidden now, not my client');
  assert.equal((await send(samira, '0550010001', Date.now() + 22_000)).skip, 'notClient');
});

test('a whole file sent again after a cut is kept; a piece sent again replaces the one there; a day’s size is limited', async () => {
  const me = await id(EMAILS.conf);
  await orderOf(me, '0550011001');
  const at = Date.now() + 24_000;
  // the first time was cut after the row was written (the bucket did not answer): the same call sent again whole
  const r1 = await call('callrec.start', samira, { phone: '0550011001', at, seconds: 30, dir: 'out', ext: 'm4a', bytes: 4000, source: 'android' });
  assert.equal(r1.done, false);
  const again = await send(samira, '0550011001', at);
  assert.deepEqual([again.id, again.done], [r1.id, true]);
  assert.equal((await db.query('SELECT status FROM call_recordings WHERE id = $1', [r1.id]))[0].status, 'ready');
  // a piece sent twice: the last one counts
  const file = m4a(CALLREC.partBytes + 10);
  const s2 = await call('callrec.start', samira, { phone: '0550011001', at: at + 60_000, seconds: 300, dir: 'out', ext: 'm4a', bytes: file.length, source: 'android' });
  const bad = new Uint8Array(CALLREC.partBytes);
  await call('callrec.part', samira, { id: s2.id, n: 0, data: b64(bad) });
  await call('callrec.part', samira, { id: s2.id, n: 0, data: b64(file.subarray(0, CALLREC.partBytes)) });
  await call('callrec.part', samira, { id: s2.id, n: 1, data: b64(file.subarray(CALLREC.partBytes)) });
  assert.deepEqual(await call('callrec.finish', samira, { id: s2.id }), { done: true });
  // 400 MB a day at most per person
  await assert.rejects(
    call('callrec.start', samira, { phone: '0550011001', at: at + 120_000, seconds: 3000, dir: 'out', ext: 'm4a', bytes: CALLREC.maxBytes, source: 'android' }).then(async (r: any) => {
      await db.query(`UPDATE call_recordings SET bytes = $2 WHERE id = $1`, [r.id, CALLREC.bytesPerDay]);
      return call('callrec.start', samira, { phone: '0550011001', at: at + 180_000, seconds: 30, dir: 'out', ext: 'm4a', bytes: 4000, source: 'android' });
    }),
    /Mo d’enregistrements par jour/,
  );
});

test('a seller who is also a chef d’équipe hears nothing (the seller never listens)', async () => {
  const both = Number((await db.query(`INSERT INTO profiles (name, email, password_hash, roles) SELECT 'Hybride', 'hybride@demo.pilotix.dz', password_hash, '{vendeur,agent_manager}' FROM profiles WHERE email = $1 RETURNING id`, [EMAILS.vendeur]))[0].id);
  await setSetting(db, 'teams', [...(await getSetting(db, 'teams')), { id: 'tx', name: 'Équipe hybride', managerId: both, agentIds: [await id(EMAILS.conf)] }]);
  const hybride: Ctx = { ...samira, session: await login(db, 'hybride@demo.pilotix.dz', DEMO_PASSWORD) };
  const me = await id(EMAILS.conf);
  const o = await orderOf(me, '0550012001');
  const r = (await db.query(
    `INSERT INTO call_recordings (profile_id, order_id, order_ref, direction, started_at, seconds, bytes, ext, source, status, store, data)
     VALUES ($1, $2, 'PX-T', 'out', now(), 30, 4000, 'm4a', 'android', 'ready', 'local', $3) RETURNING id`,
    [me, o, b64(m4a(4000))],
  ))[0];
  assert.deepEqual((await call('callrec.forOrder', hybride, { orderId: o })).rows, []);
  await assert.rejects(call('callrec.listen', hybride, { id: Number(r.id) }), /Accès refusé/);
  assert.deepEqual((await call('callrec.team', hybride, {})).rows, [], 'nor the phones list');
  // a chef who is not a seller still hears his team
  assert.deepEqual((await call('callrec.forOrder', yacine, { orderId: o })).rows.map((x: any) => x.agent), ['Samira']);
});

// ---------------------------------------------------------------- a confirmation agency (the owner: « only the agency »)

const PW = 'Agence-Password-1';
let phoneN = 0;
const tph = () => `073${String(++phoneN).padStart(7, '0')}`;

async function as(t: Tenancy, shopId: number, email: string): Promise<Ctx> {
  const s = (await loadShop(t, { id: shopId }))!;
  const sdb = t.shop(s.schema);
  return { db: sdb, session: await login(sdb, email, PW), now: () => Date.now(), emit: () => {}, shop: shopCtx(s, shopStatus(s, Date.now(), 3)), t };
}

test('an agency’s calls: kept in the agency, heard by its chief and its chef there, never by the seller; the seller’s switch counts too', async () => {
  const { PGlite } = await import('@electric-sql/pglite');
  const t = pgliteTenancy(new PGlite() as any);
  await migrate(t.shop('public'), (sql) => t.exec('public', sql));
  await seedBase(t.shop('public'), { email: 'owner@boutique.dz', password: 'Owner-Password-1', name: 'Amine' });
  await migrateAll(t);
  const { staff } = await staffLogin(t, 'owner@boutique.dz', 'Owner-Password-1');
  const pctx: PCtx = { t, staff, now: () => Date.now() };
  const p = <T = any>(name: string, input: unknown = {}) => platformCall(name, pctx, input) as Promise<T>;
  const biz = (await p('p.plans.list')).find((x: any) => x.code === 'business');
  const made = await p('p.shops.create', { name: 'Baby Joy', ownerName: 'Karim', ownerEmail: 'seller-rec@example.dz', planId: biz.id, trialDays: 14 });
  if (made.mail?.token) await passwordFromLink(t, made.mail.token, PW);
  const S = (await loadShop(t, { id: made.id }))!;
  const sdb = t.shop(S.schema);
  await sdb.query(`INSERT INTO products (name, sku, price) VALUES ('Pouf', 'POUF', 2300)`);
  const product = Number((await sdb.query('SELECT id FROM products LIMIT 1'))[0].id);
  const mail = await startSignup(t, { name: 'Hamza', email: 'chief@closer-rec.dz', phone: tph(), password: PW, storeName: 'The Closer', language: 'fr', terms: true, kind: 'agency' }, null);
  const ag: any = await confirmSignup(t, (mail as any).token);
  const A = Number(ag.shop.id);
  await p('p.agencies.verify', { id: A, verified: true });
  const chief = await as(t, A, 'chief@closer-rec.dz');
  const seller = await as(t, S.id, 'seller-rec@example.dz');
  await call('agency.prices', chief, { prices: { perConfirmed: 0, perDelivered: 150, perUpsell: 50, monthly: 0, bonusRate: { min: 70, amount: 20 }, bonusVolume: { above: 0, amount: 0 } } });
  const link = await call('partners.request', seller, { agencyId: A, tasks: ['confirmation', 'suivi'], products: null });
  await call('agency.answer', chief, { id: link.id, accept: true });
  const moh: any = await call('users.create', chief, { phone: tph(), name: 'Moh', email: 'moh@closer-rec.dz', password: PW, roles: ['agent_manager', 'confirmation'] });
  await attachProfile(t, ag.shop.schema, moh.id);
  const sara: any = await call('users.create', chief, { phone: tph(), name: 'Sara', email: 'sara@closer-rec.dz', password: PW, roles: ['confirmation'] });
  await attachProfile(t, ag.shop.schema, sara.id);
  const nour: any = await call('users.create', chief, { phone: tph(), name: 'Nour', email: 'nour@closer-rec.dz', password: PW, roles: ['confirmation'] });
  await attachProfile(t, ag.shop.schema, nour.id);
  await call('teams.place', chief, { id: moh.id, boss: null, people: [sara.id] });
  const saraCtx = await as(t, A, 'sara@closer-rec.dz');
  const mohCtx = await as(t, A, 'moh@closer-rec.dz');
  const nourCtx = await as(t, A, 'nour@closer-rec.dz');

  const o = (await createOrder(seller, { customerName: 'Client', phone: '0661500001', wilayaId: 31, commune: 'Oran', address: '', isStopdesk: false, channel: 'landing', items: [{ productId: product, variantId: null, qty: 1 }], discount: 0, confirm: false, isExchange: false } as any, seller.db, { came: 'form' })) as any;
  const saraHere = Number((await sdb.query(`SELECT id FROM profiles WHERE email = 'sara@closer-rec.dz'`))[0].id);
  await call('orders.assignAgent', { ...chief, seller: S.id }, { ids: [o.id], agentId: saraHere });

  // the agency turns it on; the seller has not: his clients are not recorded
  await call('callrec.setOn', chief, { on: true });
  assert.deepEqual((await call('callrec.clients', saraCtx, {})).phones, [], 'the seller’s switch is off');
  assert.equal((await send(saraCtx, '0661500001', Date.now() + 1000)).skip, 'notClient');
  await call('callrec.setOn', seller, { on: true });
  assert.deepEqual((await call('callrec.clients', saraCtx, {})).phones, ['0661500001']);
  // Sara presses the call button on the order (in the seller's store), then the call
  await call('orders.logCall', { ...saraCtx, seller: S.id }, { id: o.id });
  const r = await send(saraCtx, '0661500001', Date.now() + 2000);
  assert.equal(r.done, true);
  // kept in the agency's space, with the seller's store; nothing in the seller's
  const kept = (await chief.db.query('SELECT store_id, order_id FROM call_recordings WHERE id = $1', [r.id]))[0];
  assert.deepEqual([Number(kept.store_id), Number(kept.order_id)], [S.id, o.id]);
  assert.equal((await sdb.query('SELECT count(*)::int AS n FROM call_recordings'))[0].n, 0);
  // heard in the agency: its chief and Sara's chef; not Nour, not the seller (in his store: nothing)
  const rows = async (ctx: Ctx) => (await call('callrec.forOrder', ctx, { orderId: o.id, sellerId: S.id })).rows.map((x: any) => x.agent);
  assert.deepEqual(await rows(chief), ['Sara']);
  assert.deepEqual(await rows(mohCtx), ['Sara']);
  await assert.rejects(call('callrec.forOrder', nourCtx, { orderId: o.id, sellerId: S.id }), /Accès refusé/);
  assert.deepEqual((await call('callrec.forOrder', seller, { orderId: o.id })).rows, [], 'the seller: none of the agency’s calls');
  await assert.rejects(call('callrec.forOrder', chief, { orderId: o.id }), /vendeur/);
  assert.match((await call('callrec.listen', mohCtx, { id: r.id })).url, /^data:audio\/mp4;base64,/);
  assert.deepEqual((await call('callrec.listens', chief, {})).rows.map((x: any) => [x.who, x.agent]), [['Moh', 'Sara']]);
  // Nour has no client there: nothing of hers is taken
  assert.equal((await send(nourCtx, '0661500001', Date.now() + 3000)).skip, 'notClient');
  // only the sellers the person works for now (12 Dec 2026): never another seller's order, by asking Pilotix directly
  assert.deepEqual((await call('callrec.forOrder', mohCtx, { orderId: o.id, sellerId: S.id + 1000 })).rows, []);
  assert.equal((await call('callrec.state', mohCtx, {})).kept, 1);
  await chief.db.query('UPDATE call_recordings SET store_id = $2 WHERE id = $1', [r.id, S.id + 1000]);
  await assert.rejects(call('callrec.listen', mohCtx, { id: r.id }), /introuvable/);
  await assert.rejects(call('callrec.listen', chief, { id: r.id }), /introuvable/);
  assert.equal((await call('callrec.state', mohCtx, {})).kept, 0);
  assert.equal((await call('callrec.state', chief, {})).kept, 0);
  await chief.db.query('UPDATE call_recordings SET store_id = $2 WHERE id = $1', [r.id, S.id]);
  assert.match((await call('callrec.listen', chief, { id: r.id })).url, /^data:audio\/mp4;base64,/);
});
