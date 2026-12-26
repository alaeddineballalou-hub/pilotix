// R-15 — one answer at a time for one person, whatever the process (modules/turns.ts). Two processes are two copies of
// this program's code, each with its own memory, on the same database: what the website and the worker are, or two copies
// of the website. The same on a real PostgreSQL: scripts/copies-test.mjs.
import assert from 'node:assert/strict';
import { dirname, join, sep } from 'node:path';
import { before, test } from 'node:test';
import type { Ctx, Db, ServerHooks } from '../index';
import { runAgent } from '../modules/dellal';
import { inTurn, TURN_TAKEN } from '../modules/turns';
import { EMAILS, setup } from './harness';

let db: Db;
let as: (email: string, server?: Ctx['server']) => Promise<Ctx>;
type Core = typeof import('../index');
type Turns = typeof import('../modules/turns');
const DIST = dirname(__dirname) + sep;

/** The core as one more process has it: its own memory. */
function another(): { core: Core; turns: Turns } {
  const kept = Object.entries(require.cache).filter(([k]) => k.startsWith(DIST));
  for (const [k] of kept) delete require.cache[k];
  try {
    return { core: require(join(DIST, 'index.js')), turns: require(join(DIST, 'modules', 'turns.js')) };
  } finally {
    for (const k of Object.keys(require.cache)) if (k.startsWith(DIST)) delete require.cache[k];
    for (const [k, m] of kept) require.cache[k] = m;
  }
}
let web: ReturnType<typeof another>;
let worker: ReturnType<typeof another>;

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const rows = async () => Number((await db.query('SELECT count(*)::int AS n FROM answer_turns'))[0].n);
/** The AI takes a moment to answer; what leaves for the customer is written down. */
function server(answer: () => string, sent: { action: string; args: any }[], ms = 60): ServerHooks {
  return {
    courier: async () => ({}),
    meta: async () => ({}),
    hashPassword: async (p) => p,
    dellal: async (action, args: any) => {
      if (action === 'complete') {
        await sleep(ms);
        return { content: [{ type: 'text', text: answer() }], stop_reason: 'end_turn' };
      }
      sent.push({ action, args });
      return action === 'cmPrivate' ? { recipientId: `psid-${args.commentId}` } : action === 'cmReply' ? { id: `r-${args.commentId}` } : { ok: true };
    },
  };
}

before(async () => {
  ({ db, as } = await setup(60));
  [web, worker] = [another(), another()];
  const admin = await as(EMAILS.admin);
  const g: any = await web.core.call('dellal.settings.get', admin, {});
  await web.core.call('dellal.settings.save', admin, { ...g.settings, enabled: true, nightReplies: true, secrets: { ai: 'sk-ant-test-1234567890' } });
  await db.query(`INSERT INTO settings (key, value) VALUES ('secret_dellal_page_token', '"EAAB-page"') ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value`);
  const c: any = await web.core.call('cm.settings.get', admin, {});
  await web.core.call('cm.settings.save', admin, { ...c.settings, enabled: true, nightReplies: true });
});

test('two processes here are really apart: each has its own memory', () => {
  assert.notEqual(web.turns.inTurn, worker.turns.inTurn);
  assert.notEqual(web.core.call, worker.core.call);
});

test('two comments of one person, one worked by the worker and one by a click on the website: one private message', async () => {
  const sent: any[] = [];
  const sys = await as(
    EMAILS.admin,
    server(() => JSON.stringify({ intent: 'price', public_reply: 'Jawbnakom f privé 📩', private_reply: 'Salam', reason: 'prix' }), sent),
  );
  const at = { channel: 'facebook', authorId: 'both', authorName: 'Client', postId: 'p-both' };
  const a: any = await web.core.call('cm.receive', sys, { ...at, externalId: 'both-1', text: 'ch7al ?' });
  const b: any = await web.core.call('cm.receive', sys, { ...at, externalId: 'both-2', text: 'ch7al la rose ?' });
  const out: any[] = await Promise.all([worker.core.call('cm.run', sys, { id: a.commentId }), web.core.call('cm.answer', sys, { id: b.commentId })]);
  assert.equal(sent.filter((x) => x.action === 'cmPrivate').length, 1);
  assert.equal(sent.filter((x) => x.action === 'cmReply').length, 2, 'both get their public answer');
  assert.ok(out.every((x) => x.status === 'answered'), JSON.stringify(out));
  assert.equal(await rows(), 0, 'the turns are given back');
});

test('two messages of one customer, worked by two copies at the same moment: one answer of Dellal', async () => {
  const sent: any[] = [];
  const sys = await as(EMAILS.admin, server(() => 'Mar7ba bikom, la poussette b 12 900 DA. Wach men couleur t7abou ?', sent));
  const who = { channel: 'messenger', externalId: 'psid-copies' };
  const r: any = await web.core.call('dellal.receive', sys, { ...who, text: 'Salam', messageId: 'cp_1' });
  await worker.core.call('dellal.receive', sys, { ...who, text: 'ch7al la poussette ?', messageId: 'cp_2' });
  const out: any[] = await Promise.all([web, worker].map((p) => p.core.call('dellal.answer', sys, { id: r.conversationId })));
  assert.equal(sent.filter((x) => x.action === 'send').length, 1);
  assert.deepEqual(out.map((x) => x.skipped ?? 'answered').sort(), ['Déjà répondu', 'answered']);
  assert.equal(await rows(), 0);
});

test('two persons, two chats or two shops never wait for each other', async () => {
  let inside = 0;
  let most = 0;
  const work = async () => {
    most = Math.max(most, ++inside);
    await sleep(80);
    inside--;
  };
  await Promise.all([web.turns.inTurn(db, 1, 'chat:1', work), worker.turns.inTurn(db, 1, 'chat:2', work), web.turns.inTurn(db, 1, 'cm:facebook:1', work)]);
  assert.equal(most, 3);
});

test('in one process: in their order; the next one goes on when the one before fails', async () => {
  const did: number[] = [];
  const one = (n: number, fail = false) =>
    inTurn(db, 1, 'order', async () => {
      await sleep(20);
      did.push(n);
      if (fail) throw new Error('the AI failed');
    });
  const all = await Promise.allSettled([one(1), one(2, true), one(3), one(4)]);
  assert.deepEqual(did, [1, 2, 3, 4]);
  assert.deepEqual(all.map((x) => x.status), ['fulfilled', 'rejected', 'fulfilled', 'fulfilled']);
  assert.equal(await rows(), 0);
});

test('an answer longer than a turn keeps it; the turn of a process that died ends by itself', async () => {
  const did: string[] = [];
  const long = web.turns.inTurn(db, 1, 'long', async () => (await sleep(3000), did.push('long')), { turnMs: 1600 });
  await sleep(50);
  await worker.turns.inTurn(db, 1, 'long', async () => did.push('next'), { turnMs: 1600 });
  await long;
  assert.deepEqual(did, ['long', 'next']);
  // died: its row stays, nobody moves it on
  await db.query(`INSERT INTO answer_turns (key, holder, ends_at) VALUES ('dead', 'gone', now() + interval '700 milliseconds')`);
  const t = Date.now();
  assert.equal(await web.turns.inTurn(db, 1, 'dead', async () => 'mine'), 'mine');
  assert.ok(Date.now() - t >= 500, 'not before its end');
  assert.equal(await rows(), 0);
});

test('taken all along: said so and nothing is run; a follow-up never waits', async () => {
  await db.query(`INSERT INTO answer_turns (key, holder, ends_at) VALUES ('busy', 'other', now() + interval '1 minute')`);
  let ran = false;
  const go = async () => void (ran = true);
  assert.equal(await inTurn(db, 1, 'busy', go, { waitMs: 400 }), TURN_TAKEN);
  assert.equal(await inTurn(db, 1, 'busy', go, { wait: false }), TURN_TAKEN);
  assert.equal(ran, false);
  assert.equal((await db.query(`SELECT holder FROM answer_turns WHERE key = 'busy'`))[0].holder, 'other', 'the other one keeps it');
  await db.query(`DELETE FROM answer_turns`);
  const mine = inTurn(db, 1, 'busy', () => sleep(100));
  assert.equal(await inTurn(db, 1, 'busy', go, { wait: false }), TURN_TAKEN, 'in this process too');
  await mine;
  assert.equal(ran, false);
});

test('a follow-up is not sent while another process answers in that chat', async () => {
  const sent: any[] = [];
  const sys = await as(EMAILS.admin, server(() => 'Mazal m3ana ?', sent));
  const r: any = await web.core.call('dellal.receive', sys, { channel: 'messenger', externalId: 'psid-follow', text: 'Salam', messageId: 'fu_1' });
  await db.query(`INSERT INTO answer_turns (key, holder, ends_at) VALUES ($1, 'other', now() + interval '1 minute')`, [`chat:${r.conversationId}`]);
  const out = await runAgent(sys, r.conversationId, { followUp: true });
  assert.deepEqual([out.reply, out.skipped, sent.length], [null, 'Une réponse est en cours', 0]);
  await db.query('DELETE FROM answer_turns');
});
