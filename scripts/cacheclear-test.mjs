// S-03b: a change made on one copy of the server is seen at once on the others (apps/server/src/cacheclear.ts).
//   1. in-process (built server, no Redis): what is told, never one's own word twice, never passed on, junk dropped
//      and a session read while a change is saved is never kept (the real guards)
//   2. two copies of the website (ports 3064 and 3065) on the same database and a Redis database of their own: each
//      thing is first asked on copy B (so B keeps it), changed on copy A, then asked again on B within a second — far
//      below the 10 to 30 s the caches keep
//      (S-05c: wrong passwords counted on B, cleared by the good one on A)
//   3. S-05a, the same two copies: a change made on A reaches a screen connected to B, once (and one on A, once)
//   DATABASE_URL=… REDIS_URL=… JWT_SECRET=… MAILS_DIR=… node scripts/cacheclear-test.mjs   (after npm run seed:demo, with
//   scripts/smtp-sink.cjs running: the control room's login asks for a code by e-mail)
import { spawn } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { staffLogin } from './mailbox.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const require = createRequire(join(ROOT, 'apps/server/package.json'));
let failed = 0;
function check(cond, label, extra) {
  console.log(`${cond ? '✓' : '✗'} ${label}${!cond && extra !== undefined ? ` — ${JSON.stringify(extra).slice(0, 400)}` : ''}`);
  if (!cond) failed++;
}
const step = (s) => console.log(`→ ${s}`);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const core = require('@pilotix/core');
const cc = require(join(ROOT, 'apps/server/dist/cacheclear.js'));
const { CoreService } = require(join(ROOT, 'apps/server/dist/core.service.js'));

// ---------------------------------------------------------------- 1. in-process
step('one word, every copy');
{
  const hub = new Set();
  const sent = [];
  class FakeBus {
    constructor() {
      this.ev = new EventEmitter();
      this.channels = new Set();
      hub.add(this);
    }
    async publish(ch, msg) {
      sent.push(msg);
      if (sent.length > 1000) {
        console.log('✗ a word heard is passed on again: it never ends');
        process.exit(1);
      }
      for (const b of hub) if (b.channels.has(ch)) b.ev.emit('message', ch, msg);
    }
    async subscribe(...chs) {
      for (const c of chs) this.channels.add(c);
    }
    on(e, fn) {
      this.ev.on(e, fn);
    }
  }
  // the real CoreService methods, over a stand-in database
  const copy = () => Object.assign(Object.create(CoreService.prototype), { cache: new Map(), settingsCache: null, sys: new Map(), authEpoch: 0, revoked: new Map(), tellCopies: null, t: { platform: { query: async () => [] } } });
  const fill = (c) => {
    c.cache.set('i1', { at: Date.now(), p: null });
    c.settingsCache = { at: Date.now(), p: null };
    c.sys.set(1, { at: Date.now(), s: null });
  };
  const kept = (c) => [c.cache.size, c.settingsCache ? 1 : 0, c.sys.size];
  const [a, b, w] = [copy(), copy(), copy()];
  const stops = [a, b, w].map((c) => {
    const bus = new FakeBus();
    return cc.wireCacheClear(c, bus, bus);
  });
  for (const c of [a, b, w]) fill(c);
  a.invalidate();
  check([a, b, w].every((c) => kept(c).join() === '0,0,0' && c.authEpoch === 1), 'invalidate: cleared once in all three, its own word not done twice', [a, b, w].map((c) => [kept(c), c.authEpoch]));
  check(sent.length === 1, 'told once, never passed on (no loop)', sent);
  for (const c of [a, b, w]) fill(c);
  b.sessionsChanged();
  check([a, b, w].every((c) => c.authEpoch === 2 && kept(c).join() === '1,1,1'), 'sessionsChanged: the sessions only', [a, b, w].map((c) => [kept(c), c.authEpoch]));
  const exp = new Date(Date.now() + 60_000);
  await a.revoke('tok-1', exp);
  check([a, b, w].every((c) => c.revoked.get('tok-1') === exp.getTime()), 'a token ended in one is ended in all');
  // the rights live in the module, one for this process: a word from another copy makes them read again
  let reads = 0;
  const db = { query: async () => (reads++, [{ value: { roles: {}, people: {} } }]) };
  await core.boutiqueRights(db);
  const n = reads;
  await core.boutiqueRights(db);
  check(reads === n, 'rights: from memory');
  const out = new FakeBus();
  await out.publish(cc.CACHE_CLEAR_CHANNEL, cc.encodeClear('another copy', { k: 'rights' }));
  await core.boutiqueRights(db);
  check(reads > n, 'rights: read again after another copy’s change');
  sent.length = 0;
  core.forgetRights(db);
  check(sent.length === 1 && cc.decodeClear(sent[0])?.c.k === 'rights', 'rights changed here: told', sent);
  const before = [a.authEpoch, a.revoked.size];
  for (const junk of ['{', 'null', '1', JSON.stringify({ from: 'x' }), JSON.stringify({ from: 'x', c: { k: 'hack' } }), JSON.stringify({ c: { k: 'all' } }), JSON.stringify({ from: 'x', c: { k: 'revoked', jti: 5, exp: 1 } }), JSON.stringify({ from: 'x', c: { k: 'revoked', jti: 'j', exp: 'soon' } })]) await out.publish(cc.CACHE_CLEAR_CHANNEL, junk);
  await out.publish('pilotix:other', cc.encodeClear('x', { k: 'all' }));
  check([a.authEpoch, a.revoked.size].join() === before.join(), 'junk and other channels are dropped');
  for (const s of stops) s();
  sent.length = 0;
  a.invalidate();
  core.forgetRights(db);
  check(sent.length === 0 && a.authEpoch === before[0] + 1, 'stopped: cleared here, nothing told');
  // Redis away: the word is lost, the change itself is done
  const dead = { publish: async () => Promise.reject(new Error('away')), subscribe: () => new Promise(() => {}), on() {} };
  const off = cc.wireCacheClear(a, dead, dead);
  a.invalidate();
  await sleep(10);
  check(a.authEpoch === before[0] + 2, 'Redis away: the change is done here, nothing breaks');
  off();
}

step('a change saved while a session is being read');
{
  // the server's own guards: the answer read before the change serves this request only, it is never kept
  const { AuthGuard } = require(join(ROOT, 'apps/server/dist/api.js'));
  const { PlatformGuard } = require(join(ROOT, 'apps/server/dist/platform.js'));
  const { JwtService } = require('@nestjs/jwt');
  const { config } = require(join(ROOT, 'apps/server/dist/config.js'));
  const jwt = new JwtService({ secret: config.jwtSecret });
  const ctx = (token) => ({ getHandler: () => null, getClass: () => null, switchToHttp: () => ({ getRequest: () => ({ headers: { authorization: `Bearer ${token}` } }), getResponse: () => ({ header() {} }) }) });
  const reflector = { getAllAndOverride: () => false };
  let reads = 0;
  let during = () => {};
  const row = { id: 7, email: 'a@b.dz', name: 'A', active: true, roles: ['confirmation'], role: 'support', token_version: 0, tv: 0 };
  const query = async () => {
    reads++;
    during();
    return [row];
  };
  const ref = { db: { query }, shop: { id: 3, slug: 's', status: 'active', kind: 'store' }, status: {} };
  const fake = { isRevoked: async () => false, shop: async () => ref, primary: async () => ref, withShop: async (s) => s, touch() {}, authEpoch: 0, t: { platform: { query } } };
  const cases = [
    ['a shop’s session', new AuthGuard(jwt, fake, reflector), await jwt.signAsync({ sub: 7, tv: 0, shop: 3, jti: 'j' })],
    ['the control room’s', new PlatformGuard(jwt, fake, reflector), await jwt.signAsync({ st: 7, tv: 0, typ: 'staff' }, { secret: `${config.jwtSecret}:platform` })],
  ];
  for (const [who, guard, token] of cases) {
    const asked = async () => {
      const n = reads;
      await guard.canActivate(ctx(token));
      return reads > n;
    };
    during = () => fake.authEpoch++;
    await asked();
    during = () => {};
    check(await asked(), `${who}: read again after it`);
    check(!(await asked()), `${who}: then kept`);
  }
}

// ---------------------------------------------------------------- 2. two copies
if (!process.env.REDIS_URL || !process.env.DATABASE_URL) {
  console.log('(no REDIS_URL / DATABASE_URL: the two-copy part is skipped)');
} else {
  const u = new URL(process.env.REDIS_URL);
  u.pathname = '/7';
  const REDIS = u.toString();
  const IORedis = require('ioredis');
  const { Pool } = require('pg');
  const bcrypt = require(createRequire(join(ROOT, 'packages/core/package.json')).resolve('bcryptjs'));
  const r = new IORedis(REDIS, { maxRetriesPerRequest: 1 });
  await r.flushdb();
  const pool = new Pool({ connectionString: process.env.DATABASE_URL });
  const procs = [];
  let logs = '';
  const start = (port, role = 'web') => {
    const p = spawn(process.execPath, [join(ROOT, 'apps/server/dist/main.js')], { env: { ...process.env, REDIS_URL: REDIS, PROCESS_ROLE: role, PORT: String(port), PUBLIC_URL: 'http://localhost:3064' }, stdio: ['ignore', 'pipe', 'pipe'] });
    for (const s of [p.stdout, p.stderr]) s.on('data', (d) => (logs += `[${port}] ${d}`));
    procs.push(p);
    return `http://localhost:${port}/api`;
  };
  const undo = [];
  try {
    step('two copies of the website (ports 3064, 3065)');
    const A = start(3064);
    const B = start(3065);
    const up = async (api) => {
      for (let i = 0; i < 120; i++) {
        if ((await fetch(`${api}/health`).catch(() => null))?.ok) return true;
        await sleep(500);
      }
      return false;
    };
    check((await Promise.all([up(A), up(B)])).every(Boolean), 'both answer');
    check(Number((await r.pubsub('NUMSUB', cc.CACHE_CLEAR_CHANNEL))[1]) >= 2, 'both listen to each other'); // (Redis channels are one for the whole server: another one may listen too)

    // the worker listens too (its own caches: the jobs' shops and settings)
    const listening = async () => Number((await r.pubsub('NUMSUB', cc.CACHE_CLEAR_CHANNEL))[1]);
    const n0 = await listening();
    start(3066, 'worker');
    let n1 = n0;
    for (let i = 0; i < 120 && n1 <= n0; i++) {
      await sleep(250);
      n1 = await listening();
    }
    check(n1 > n0, 'the worker listens too', [n0, n1]);

    const post = async (api, path, token, body = {}) => {
      const res = await fetch(api + path, { method: 'POST', headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) }, body: JSON.stringify(body) });
      return { status: res.status, data: await res.json().catch(() => null) };
    };
    const must = async (...a) => {
      const x = await post(...a);
      if (x.status >= 300) throw new Error(`${a[1]}: ${x.status} ${JSON.stringify(x.data).slice(0, 200)}`);
      return x.data;
    };
    const login = async (email) => (await must(A, '/auth/login', null, { email, password: 'demo-pilotix' })).token;
    const me = (token) => post(B, '/rpc/me.get', token);
    /** Asked on B until it is as expected, one second at most (the shortest cache keeps 10 s). */
    const soon = async (ask, ok) => {
      const end = Date.now() + 1000;
      let x;
      do {
        x = await ask();
        if (ok(x)) return { ok: true, x };
        await sleep(50);
      } while (Date.now() < end);
      return { ok: false, x };
    };

    const admin = await login('admin@demo.pilotix.dz');
    const team = await must(A, '/rpc/users.list', admin, {});
    const agent = team.find((p) => p.active && p.roles.length === 1 && p.roles[0] === 'confirmation' && /@demo\.pilotix\.dz$/.test(p.email ?? ''));
    if (!agent) throw new Error('no confirmation agent in the demo shop');

    // « Se déconnecter »
    const out = await login(agent.email);
    check((await me(out)).status < 300, 'B keeps a session');
    await must(A, '/auth/logout', out);
    const gone = await soon(() => me(out), (x) => x.status === 401);
    check(gone.ok, '« Se déconnecter » on A: refused on B at once', gone.x);

    // S-05c: wrong passwords typed on B, then the good one on A: B starts its count again (5 wrong ones refuse the person)
    const typed = async (n) => {
      const out = [];
      for (let i = 0; i < n; i++) out.push((await post(B, '/auth/login', null, { email: agent.email, password: 'not-this-one' })).status);
      return out;
    };
    const first = await typed(3);
    await login(agent.email);
    await sleep(300);
    const then = await typed(3);
    const good = await post(B, '/auth/login', null, { email: agent.email, password: 'demo-pilotix' });
    check([...first, ...then].every((s) => s === 401) && good.status < 300, 'a good password on A clears the wrong ones counted on B: 3 more wrong ones, then B lets the person in', [first, then, good]);

    // a role's right taken away
    const tok = await login(agent.email);
    const rightsNow = (await must(A, '/rpc/rights.get', admin)).rights;
    const mine = (await me(tok)).data?.rights ?? [];
    const right = mine.find((x) => String(x).startsWith('x:')) ?? mine[mine.length - 1];
    if (!right) throw new Error('the agent has no right to take away');
    undo.push(() => must(A, '/rpc/rights.save', admin, { roles: rightsNow.roles, people: rightsNow.people }));
    const was = rightsNow.people[agent.id] ?? {};
    await must(A, '/rpc/rights.save', admin, { roles: rightsNow.roles, people: { ...rightsNow.people, [agent.id]: { on: (was.on ?? []).filter((x) => x !== right), off: [...new Set([...(was.off ?? []), right])] } } });
    const less = await soon(() => me(tok), (x) => x.status < 300 && !x.data.rights.includes(right));
    check(less.ok, `a right taken away on A (${right}): gone on B at once`, less.x.data?.rights);

    // an account switched off (asked with an action that trusts the session kept: me.get reads the account itself)
    const counts = () => post(B, '/rpc/orders.counts', tok);
    check((await counts()).status < 300, 'B keeps the agent’s session');
    undo.push(() => must(A, '/rpc/users.update', admin, { id: agent.id, active: true }));
    await must(A, '/rpc/users.update', admin, { id: agent.id, active: false });
    const shut = await soon(counts, (x) => x.status === 401);
    check(shut.ok, 'an account switched off on A: refused on B at once', shut.x);

    // S-05a: a change made on one copy reaches the screens connected to the other
    const { io } = require(createRequire(join(ROOT, 'apps/web/package.json')).resolve('socket.io-client'));
    const screen = async (api) => {
      const s = io(api.replace(/\/api$/, ''), { path: '/live', auth: { token: admin }, transports: ['websocket'], reconnection: false });
      const got = [];
      s.on('event', (e) => got.push(e));
      undo.push(async () => s.close());
      for (let i = 0; i < 50 && !s.connected; i++) await sleep(100);
      if (!s.connected) throw new Error('a screen did not connect');
      return got;
    };
    const onA = await screen(A);
    const onB = await screen(B);
    await sleep(500); // each has joined its shop
    const order = (await must(A, '/rpc/orders.list', admin, {})).rows[0];
    for (const [who, api] of [['A', A], ['B', B]]) {
      onA.length = onB.length = 0;
      await must(api, '/rpc/orders.note', admin, { id: order.id, note: `Copie ${who}` });
      const mine = (l) => l.filter((e) => e.type === 'orderNote' && e.id === order.id).length;
      for (let i = 0; i < 40 && !(mine(onA) && mine(onB)); i++) await sleep(50);
      await sleep(300); // (a second one would have come)
      check(mine(onA) === 1 && mine(onB) === 1, `a note written on ${who}: told once to the screen on A and once to the one on B`, [onA, onB]);
    }

    // the control room: a setting every shop sees, a shop's limit, someone of the team
    const run = Date.now().toString(36);
    const add = async (role) => {
      const email = `cc-${role}-${run}@pilotix.test`;
      const id = (await pool.query(`INSERT INTO platform.staff (name, email, password_hash, role) VALUES ('Cache Test', $1, $2, $3) RETURNING id`, [email, await bcrypt.hash('Staff-Password-1', 10), role])).rows[0].id;
      undo.push(() => pool.query('UPDATE platform.staff SET active = false WHERE id = $1', [id]));
      return { id: Number(id), email, token: (await staffLogin(A, email, 'Staff-Password-1')).data?.token };
    };
    const boss = await add('owner');
    const helper = await add('support');
    const p = (api, name, token, body) => post(api, `/platform/rpc/${name}`, token, body);
    const save = async (name, body) => {
      const x = await p(A, name, boss.token, body);
      if (x.status >= 300) throw new Error(`${name}: ${JSON.stringify(x.data)}`);
    };
    const notice = (await p(A, 'p.settings.get', boss.token)).data?.notice;
    if (!notice) throw new Error('no message to shops in the settings');
    await me(admin); // B keeps the shop and the settings
    undo.push(() => save('p.settings.save', { notice }));
    await save('p.settings.save', { notice: { ...notice, text: `Message ${run}`, until: null } });
    const told = await soon(() => me(admin), (x) => x.data?.shop?.notice?.text === `Message ${run}`);
    check(told.ok, 'a platform setting changed on A: on B at once', told.x.data?.shop?.notice);

    const shop = (await me(admin)).data.shop;
    undo.push(() => save('p.shops.update', { id: shop.id, name: shop.name }));
    await save('p.shops.update', { id: shop.id, name: `Boutique ${run}` });
    const named = await soon(() => me(admin), (x) => x.data?.shop?.name === `Boutique ${run}`);
    check(named.ok, 'a shop changed in the control room on A: on B at once', named.x.data?.shop?.name);

    const seen = await p(B, 'p.dashboard', helper.token);
    check(seen.status < 300, 'someone of the control room works on B', seen);
    const saved = await p(A, 'p.staff.save', boss.token, { id: helper.id, name: 'Cache Test', email: helper.email, role: 'support', active: false });
    check(saved.status < 300, 'switched off on A', saved);
    const cut = await soon(() => p(B, 'p.dashboard', helper.token), (x) => x.status === 401);
    check(cut.ok, '… refused on B at once', cut.x);
  } catch (e) {
    check(false, `two copies: ${e.message}`);
  } finally {
    // the demo shop as it was (the tests after this one use it)
    for (const f of undo.reverse()) await f().catch((e) => check(false, `put back: ${e.message}`));
    for (const p of procs) p.kill();
    await r.flushdb().catch(() => null);
    r.disconnect();
    await pool.end();
    if (failed) console.log(logs.slice(-3000));
  }
}

console.log(failed ? `\n✗ ${failed} check(s) failed` : '\n✓ S-03b, S-05a: a change on one copy is seen at once on the others');
process.exit(failed ? 1 : 0);
