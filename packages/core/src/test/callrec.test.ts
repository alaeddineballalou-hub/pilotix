// Call recording, step 1: the phone check (the owner, 11 Dec 2026: « A and the app check »). Each person checks his phone
// in the Pilotix app (Mon profil › Appels); the managers see the phones of the people Pilotix already shows them
// (Confirmation › Réglages › « Enregistrement des appels »): the owner everyone who calls, a chef his own tree. Nothing
// carries a phone number or a file name.
import assert from 'node:assert/strict';
import { before, test } from 'node:test';
import { GOOGLE_DIALER, phoneVerdict } from '@pilotix/shared';
import { call as rawCall, Ctx, Db, login, migrate, migrateAll, pgliteTenancy, seedBase, shopCtx, shopStatus, Tenancy } from '../index';
import { confirmSignup, loadShop, startSignup } from '../platform';
import { EMAILS, setup } from './harness';

const call = (name: string, ctx: Ctx, input: unknown) => rawCall(name, ctx, input) as Promise<any>;

let db: Db;
let admin: Ctx;
let vendeur: Ctx;
let yacine: Ctx;
let samira: Ctx;
let karim: Ctx;

before(async () => {
  const s = await setup(40);
  db = s.db;
  admin = await s.as(EMAILS.admin);
  vendeur = await s.as(EMAILS.vendeur);
  yacine = await s.as(EMAILS.manager);
  samira = await s.as(EMAILS.conf);
  karim = await s.as(EMAILS.depot);
});

const ok = { status: 'ok', brand: 'samsung', model: 'Galaxy A15', os: 'Android 14', dialer: 'com.samsung.android.dialer', dialerName: 'Téléphone', appBuild: 31, folder: 'Recordings/Call/', ext: 'm4a' };
const names = (r: any) => r.rows.map((x: any) => `${x.name}:${x.check?.status ?? 'pending'}`);

test('the check: what is missing first, then the result (Google’s app blocked at once, no test call needed)', () => {
  const allowed = { calls: 'granted', audio: 'granted' } as const;
  assert.deepEqual(phoneVerdict({}), { missing: 'calls' });
  assert.deepEqual(phoneVerdict({ calls: 'granted', audio: 'denied' }), { missing: 'audio' });
  assert.deepEqual(phoneVerdict({ ...allowed }), { missing: 'call' });
  assert.deepEqual(phoneVerdict({ ...allowed, dialer: GOOGLE_DIALER }), { status: 'blocked', reason: 'google_dialer' });
  const c = { at: 1, seconds: 20, out: true };
  assert.deepEqual(phoneVerdict({ ...allowed, call: c }), { status: 'blocked', reason: 'no_recording' });
  assert.deepEqual(phoneVerdict({ ...allowed, call: c, recording: { readable: false } }), { status: 'blocked', reason: 'unreadable' });
  assert.deepEqual(phoneVerdict({ ...allowed, call: c, recording: { readable: true, folder: 'Recordings/Call/' } }), { status: 'ok', reason: null });
  // a recording found is the proof, whatever the calling app
  assert.deepEqual(phoneVerdict({ ...allowed, dialer: GOOGLE_DIALER, call: c, recording: { readable: true } }), { status: 'ok', reason: null });
  // the Pilotix robot on (12 Dec 2026): Google's app no longer blocks at once — its test call says
  assert.deepEqual(phoneVerdict({ ...allowed, dialer: GOOGLE_DIALER, robot: true }), { missing: 'call' });
  assert.deepEqual(phoneVerdict({ ...allowed, dialer: GOOGLE_DIALER, robot: true, call: c }), { status: 'blocked', reason: 'no_recording' });
  assert.deepEqual(phoneVerdict({ ...allowed, dialer: GOOGLE_DIALER, robot: true, call: c, recording: { readable: true, folder: 'Pilotix robot' } }), { status: 'ok', reason: null });
  // the robot off (or an app made before it): blocked at once, as before
  assert.deepEqual(phoneVerdict({ ...allowed, dialer: GOOGLE_DIALER, robot: false, call: c }), { status: 'blocked', reason: 'google_dialer' });
});

test('the administrator sees everyone who calls, the problems first; never the depot, the livreurs, the marketer or the owners', async () => {
  const r = await call('callrec.team', admin, {});
  assert.deepEqual(names(r), ['Nadia:pending', 'Amel:blocked', 'Rania:blocked', 'Imane:iphone', 'Samira:ok', 'Yacine:ok']);
  const rania = r.rows.find((x: any) => x.name === 'Rania').check;
  assert.deepEqual([rania.reason, rania.brand, rania.model, rania.dialerName], ['google_dialer', 'Xiaomi', 'Redmi Note 13', 'Téléphone']);
});

test('the seller (vendeur) sees no list and asks nobody (the owner, 11 Dec 2026: « the seller can not listen to it »)', async () => {
  await assert.rejects(call('callrec.team', vendeur, {}), /Accès refusé/);
  const nadiaId = Number((await db.query('SELECT id FROM profiles WHERE email = $1', [EMAILS.suivi]))[0].id);
  await assert.rejects(call('callrec.ask', vendeur, { ids: [nadiaId] }), /Accès refusé/);
});

test('a chef d’équipe sees himself and his team only; an agent and the depot see no list', async () => {
  assert.deepEqual(names(await call('callrec.team', yacine, {})), ['Rania:blocked', 'Samira:ok', 'Yacine:ok']);
  await assert.rejects(call('callrec.team', samira, {}), /Accès refusé/);
  await assert.rejects(call('callrec.team', karim, {}), /Accès refusé/);
});

test('a person saves his own phone’s check and reads it back; blocked always says why', async () => {
  const before = await call('callrec.mine', samira, {});
  assert.equal(before.check.status, 'ok', 'the demo’s check');
  assert.deepEqual(await call('callrec.report', samira, { ...ok, status: 'blocked', reason: 'no_recording', folder: null, ext: null }), { ok: true, spaces: 1 });
  const mine = (await call('callrec.mine', samira, {})).check;
  assert.deepEqual([mine.status, mine.reason, mine.model], ['blocked', 'no_recording', 'Galaxy A15']);
  await assert.rejects(call('callrec.report', samira, { ...ok, status: 'blocked' }), /reason/);
  await assert.rejects(call('callrec.report', samira, { ...ok, reason: 'unreadable' }), /reason/);
  await assert.rejects(call('callrec.report', samira, { ...ok, dialer: 'com.x;DROP TABLE' }));
  await assert.rejects(call('callrec.report', samira, { ...ok, ext: '../m4a' }));
  // only one line per person: the last check replaces the one before
  await call('callrec.report', samira, ok);
  assert.equal((await db.query('SELECT count(*)::int AS n FROM phone_checks WHERE profile_id = (SELECT id FROM profiles WHERE email = $1)', [EMAILS.conf]))[0].n, 1);
  assert.equal((await call('callrec.mine', samira, {})).check.status, 'ok');
});

test('the phone’s texts are cut to one clean line; nothing else is kept (no number, no file name)', async () => {
  await call('callrec.report', yacine, { ...ok, model: `Galaxy\nA35\u0007 ${'x'.repeat(100)}`, number: '0550123456', file: 'Call 0550123456.m4a' });
  const row = (await db.query('SELECT * FROM phone_checks WHERE profile_id = (SELECT id FROM profiles WHERE email = $1)', [EMAILS.manager]))[0];
  assert.equal(row.model.length, 60);
  assert.ok(row.model.startsWith('Galaxy A35 '), row.model);
  assert.ok(!JSON.stringify(row).includes('0550123456'), 'never a number');
  // a recorder that makes a folder per contact: the number never gets in (nor through any other text)
  await call('callrec.report', yacine, { ...ok, folder: 'Recordings/Call/0550123456/', model: 'A 213550123456', dialerName: 'Tel 0771234567' });
  const row2 = (await db.query('SELECT folder, model, dialer_name FROM phone_checks WHERE profile_id = (SELECT id FROM profiles WHERE email = $1)', [EMAILS.manager]))[0];
  assert.deepEqual({ ...row2 }, { folder: 'Recordings/Call/…/', model: 'A …', dialer_name: 'Tel …' });
  await call('callrec.report', yacine, ok);
});

test('the depot, the livreurs and the marketer have no check', async () => {
  await assert.rejects(call('callrec.report', karim, ok), /Accès refusé/);
  await assert.rejects(call('callrec.mine', karim, {}), /Accès refusé/);
});

test('« Demander le test »: a line in the bell of the people asked, only among the chef’s own people', async () => {
  const ids = async (...emails: string[]) => (await db.query('SELECT id FROM profiles WHERE email = ANY($1) ORDER BY id', [emails])).map((r: any) => Number(r.id));
  const [samiraId] = await ids(EMAILS.conf);
  const [nadiaId] = await ids(EMAILS.suivi);
  await assert.rejects(call('callrec.ask', yacine, { ids: [nadiaId] }), /hors de votre équipe/, 'Nadia is not in Yacine’s team');
  await assert.rejects(call('callrec.ask', samira, { ids: [samiraId] }), /Accès refusé/);
  assert.deepEqual(await call('callrec.ask', yacine, { ids: [samiraId, samiraId] }), { asked: 1, already: 0 });
  assert.deepEqual(await call('callrec.ask', yacine, { ids: [samiraId] }), { asked: 0, already: 1 }, 'once an hour: nobody rung twice');
  const line = (await db.query(`SELECT kind, title, url FROM inbox WHERE profile_id = $1 AND tag = 'callrec-ask'`, [samiraId]))[0];
  assert.deepEqual({ ...line }, { kind: 'info', title: 'Test d’enregistrement des appels', url: '#/profil/appels' });
  assert.deepEqual(await call('callrec.ask', admin, { ids: [nadiaId] }), { asked: 1, already: 0 }, 'the administrator asks anyone who calls');
});

test('a phone check goes with its account: deleted with it, never counted as work', async () => {
  const id = Number((await db.query(`INSERT INTO profiles (name, email, password_hash, roles) VALUES ('Test', 'phone-test@demo.pilotix.dz', 'x', '{confirmation}') RETURNING id`))[0].id);
  await db.query(`INSERT INTO phone_checks (profile_id, status) VALUES ($1, 'iphone')`, [id]);
  await db.query('DELETE FROM profiles WHERE id = $1', [id]);
  assert.equal((await db.query('SELECT count(*)::int AS n FROM phone_checks WHERE profile_id = $1', [id]))[0].n, 0);
  await assert.rejects(db.query(`INSERT INTO phone_checks (profile_id, status) VALUES (999999, 'ok')`), 'never a line for an account that does not exist');
});

test('a confirmation agency’s own space: its people check their phones there, its chefs see their team, its chief all', async () => {
  const { PGlite } = await import('@electric-sql/pglite');
  const t = pgliteTenancy(new PGlite() as any);
  await migrate(t.shop('public'), (sql) => t.exec('public', sql));
  await seedBase(t.shop('public'), { email: 'owner@boutique.dz', password: 'Owner-Password-1', name: 'Amine' });
  await migrateAll(t);
  const PW = 'Agence-Password-1';
  let n = 0;
  const tph = () => `077${String(++n).padStart(7, '0')}`;
  const mail: any = await startSignup(t, { name: 'Hamza', email: 'chief-rec@closer.dz', phone: tph(), password: PW, storeName: 'The Closer', language: 'fr', terms: true, kind: 'agency' }, null);
  const A = Number(((await confirmSignup(t, mail.token)) as any).shop.id);
  const as = async (tt: Tenancy, email: string): Promise<Ctx> => {
    const sh = (await loadShop(tt, { id: A }))!;
    const adb = tt.shop(sh.schema);
    return { db: adb, session: await login(adb, email, PW), now: () => Date.now(), emit: () => {}, shop: shopCtx(sh, shopStatus(sh, Date.now(), 3)), t: tt };
  };
  const chief = await as(t, 'chief-rec@closer.dz');
  const person = async (name: string, email: string, roles: string[]) => Number(((await call('users.create', chief, { name, email, phone: tph(), password: PW, roles })) as any).id);
  const moh = await person('Moh', 'moh@closer.dz', ['agent_manager']);
  const sara = await person('Sara', 'sara@closer.dz', ['confirmation']);
  await person('Nour', 'nour@closer.dz', ['suivi']);
  await call('teams.place', chief, { id: moh, boss: null, people: [sara] });
  const saraCtx = await as(t, 'sara@closer.dz');
  assert.deepEqual(await call('callrec.report', saraCtx, ok), { ok: true, spaces: 1 });
  assert.equal((await call('callrec.mine', saraCtx, {})).check.status, 'ok');
  const mohCtx = await as(t, 'moh@closer.dz');
  assert.deepEqual(names(await call('callrec.team', mohCtx, {})), ['Moh:pending', 'Sara:ok'], 'a chef: himself and his team');
  assert.deepEqual(names(await call('callrec.team', chief, {})), ['Moh:pending', 'Nour:pending', 'Sara:ok'], 'the chief: everyone who calls');
  await assert.rejects(call('callrec.team', saraCtx, {}), /Accès refusé/);
  assert.deepEqual(await call('callrec.ask', mohCtx, { ids: [sara] }), { asked: 1, already: 0 });
});

