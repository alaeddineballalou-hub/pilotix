// S-11c — Meta's and TikTok's webhooks are saved in the queue, answered 200, then worked with retries
// (apps/server/src/hookqueue.ts). Here: what a second try reads before it acts, a « Stop » cut in the middle, and the
// doors that must save before they answer. The queue itself, with a real Redis and a killed process:
// scripts/hookqueue-test.mjs.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { before, test } from 'node:test';
import { answerActed, AppError, call, Ctx, Db, hookRefused, ServerHooks, unansweredMessage } from '../index';
import { EMAILS, setup } from './harness';

let db: Db;
let as: (email: string, server?: Ctx['server']) => Promise<Ctx>;
before(async () => {
  ({ db, as } = await setup(60));
});
const ROOT = join(__dirname, '..', '..', '..', '..');
const read = (f: string) => readFileSync(join(ROOT, f), 'utf8').replace(/\r\n/g, '\n');

test('tried again: a passing failure yes, a refusal or a value the database cannot take no', () => {
  const pg = (code: string) => Object.assign(new Error('pg'), { code });
  assert.equal(hookRefused(new AppError('bad_request', 'Champ invalide')), true);
  assert.equal(hookRefused(pg('22P05')), true);
  assert.equal(hookRefused(pg('23514')), true);
  for (const e of [pg('57P01'), pg('08006'), pg('40P01'), pg('ECONNREFUSED'), new Error('timeout'), null, 'x']) assert.equal(hookRefused(e), false, String((e as any)?.code ?? e));
});

test('a message stored by a cut try is found again, until someone has written after it', async () => {
  const sys = await as(EMAILS.admin);
  const m = { channel: 'messenger' as const, externalId: 'hq-1', accountId: 'p1', text: 'Salam', messageId: 'hq-m1' };
  assert.equal(await unansweredMessage(db, m), null, 'not stored yet');
  const r: any = await call('dellal.receive', sys, m);
  assert.deepEqual(await unansweredMessage(db, m), { conversationId: r.conversationId, messageId: r.messageId });
  assert.equal(await unansweredMessage(db, { ...m, channel: 'instagram' }), null, 'another channel');
  assert.equal(await unansweredMessage(db, { ...m, messageId: null }), null, 'no id: never guessed');
  await db.query(`INSERT INTO conv_messages (conversation_id, role, body) VALUES ($1, 'staff', 'Bonjour')`, [r.conversationId]);
  assert.equal(await unansweredMessage(db, m), null, 'the team answered');
});

test('an answer cut in the middle: run again only when it had not acted', async () => {
  const sys = await as(EMAILS.admin);
  let n = 0;
  const fresh = async () => {
    n++;
    return (await call('dellal.receive', sys, { channel: 'messenger', externalId: `hq-act-${n}`, accountId: 'p1', text: 'Je commande', messageId: `hq-act-m${n}` })) as { conversationId: number; messageId: number };
  };
  const row = (c: number, role: string, meta: unknown = null) => db.query(`INSERT INTO conv_messages (conversation_id, role, body, meta) VALUES ($1, $2, 'x', $3::jsonb)`, [c, role, meta ? JSON.stringify(meta) : null]);
  const a = await fresh();
  assert.equal(await answerActed(db, a.conversationId, a.messageId), false, 'nothing done yet');
  await row(a.conversationId, 'tool', { tool: 'delivery_fee' });
  await row(a.conversationId, 'customer');
  assert.equal(await answerActed(db, a.conversationId, a.messageId), false, 'a price read, another message of the customer: harmless');
  await row(a.conversationId, 'tool', { tool: 'create_order', result: { ok: true } });
  assert.equal(await answerActed(db, a.conversationId, a.messageId), true, 'the order was made');
  const f = await fresh();
  await row(f.conversationId, 'tool', { tool: 'create_order', result: { error: 'Wilaya introuvable' } });
  assert.equal(await answerActed(db, f.conversationId, f.messageId), false, 'a refused order is not an order');
  const b = await fresh();
  await row(b.conversationId, 'agent');
  assert.equal(await answerActed(db, b.conversationId, b.messageId), true, 'the answer was written');
  // the order written, the process killed before its line in the chat
  const c = await fresh();
  const o = (await db.query(`SELECT id FROM orders ORDER BY id LIMIT 1`))[0];
  await db.query(`UPDATE orders SET conversation_id = $1, created_at = now() - interval '1 day' WHERE id = $2`, [c.conversationId, o.id]);
  assert.equal(await answerActed(db, c.conversationId, c.messageId), false, 'an order of before this message does not count');
  await db.query(`UPDATE orders SET created_at = now() + interval '1 second' WHERE id = $1`, [o.id]);
  assert.equal(await answerActed(db, c.conversationId, c.messageId), true, 'an order made since, with no line in the chat yet');
});

test('an answer sent, then the database away before it is written: never sent a second time', async () => {
  let sent = 0;
  const server = { courier: async () => ({}), meta: async () => ({}), hashPassword: async (p: string) => p, dellal: async (action: string) => (action === 'send' ? (sent++, { ok: true }) : {}) } as unknown as ServerHooks;
  const sys = await as(EMAILS.admin, server);
  const r: any = await call('dellal.receive', sys, { channel: 'messenger', externalId: 'hq-cut', accountId: 'p1', text: 'Salam', messageId: 'hq-cut-m' });
  const cut: Db = new Proxy(db, {
    get(t, k) {
      if (k === 'query') return (sql: string, p?: any[]) => (/INSERT INTO conv_messages/.test(sql) && p?.includes('agent') ? Promise.reject(new Error('connection lost')) : t.query(sql, p));
      const v = (t as any)[k];
      return typeof v === 'function' ? v.bind(t) : v;
    },
  });
  await assert.rejects(call('dellal.answer', { ...sys, db: cut }, { id: r.conversationId }), /connection lost/);
  assert.equal(sent, 1, 'the customer has the answer');
  assert.equal(await answerActed(db, r.conversationId, r.messageId), true, 'so the next try does not run');
  assert.equal(await unansweredMessage(db, { channel: 'messenger', externalId: 'hq-cut', messageId: 'hq-cut-m' }), null, 'nor is a new answer planned for it');
});

test('a « Stop » cut in the middle is done by the next try, never only marked as seen', async () => {
  const s = (await db.query(`SELECT s.phone, s.campaign_id FROM wa_campaign_sends s JOIN customers c ON c.phone = s.phone WHERE s.sent_at IS NOT NULL AND s.tapped IS NULL AND c.wa_optout_at IS NULL ORDER BY s.id LIMIT 1`))[0] as any;
  assert.ok(s, 'the demo has campaign messages sent');
  let said = 0;
  const server = { courier: async () => ({}), meta: async () => ({}), hashPassword: async (p: string) => p, dellal: async (action: string) => (action === 'send' ? (said++, { ok: true }) : {}) } as unknown as ServerHooks;
  const sys = await as(EMAILS.admin, server);
  // the database goes away just when the customer is taken off the list
  const broken = (d: Db): Db =>
    new Proxy(d, {
      get(t, k) {
        if (k === 'query') return (sql: string, p?: any[]) => (/SET wa_optout_at/.test(sql) ? Promise.reject(new Error('connection lost')) : t.query(sql, p));
        if (k === 'tx') return (fn: (x: Db) => Promise<unknown>) => t.tx((x) => fn(broken(x)));
        const v = (t as any)[k];
        return typeof v === 'function' ? v.bind(t) : v;
      },
    });
  const input = { phone: `213${String(s.phone).slice(1)}`, payload: `pxc:stop:${s.campaign_id}`, text: 'Stop', accountId: '1100', messageId: 'wamid.HQ-STOP' };
  await assert.rejects(call('campaigns.reply', { ...sys, db: broken(sys.db) }, input), /connection lost/);
  assert.equal(said, 0);
  assert.equal(((await call('campaigns.reply', sys, input)) as any).stop, true);
  assert.ok((await db.query(`SELECT wa_optout_at FROM customers WHERE phone = $1`, [s.phone]))[0].wa_optout_at, 'no more offers');
  assert.equal(said, 1, 'said back once');
});

test('the doors: the caller is checked, everything is saved, then 200 — nothing worked in the request’s background', () => {
  const api = read('apps/server/src/api.ts');
  const body = (name: string) => {
    const i = api.indexOf(`  async ${name}(`);
    assert.ok(i > 0, name);
    return api.slice(i, api.indexOf('\n  }\n', i));
  };
  for (const [name, check] of [['metaHook', 'metaSigned('], ['metaAppHook', 'metaSigned('], ['tiktokHook', 'sameKey(']]) {
    const b = body(name);
    const take = b.indexOf('await this.hooks.take(');
    assert.ok(b.indexOf(check) > 0 && take > b.indexOf(check), `${name}: checked before it is saved`);
    assert.ok(b.lastIndexOf('return { ok: true') > take, `${name}: saved before the 200`);
    assert.doesNotMatch(b, /void this\.|setTimeout/, name);
  }
  // worked only where the jobs run (PROCESS_ROLE), in the server's module and the worker's (through JobsModule)
  assert.match(read('apps/server/src/hookqueue.ts'), /this\.start\(config\.redisUrl, core\.roleParts\(config\.processRole\)\.jobs\)/);
  assert.match(read('apps/server/src/jobs.ts'), /@Module\(\{ imports: \[HookModule\], providers: \[JobsService\] \}\)/);
});
