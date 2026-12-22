// S-11c — Meta's, TikTok's, the couriers' and the SMS gateway's webhooks are saved in the queue, answered 200, then worked with retries
// (apps/server/src/hookqueue.ts). Here: what a second try reads before it acts, a « Stop » cut in the middle, and the
// doors that must save before they answer. The queue itself, with a real Redis and a killed process:
// scripts/hookqueue-test.mjs.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { before, test } from 'node:test';
import { answerActed, AppError, call, Ctx, Db, hookRefused, ServerHooks, unansweredMessage } from '../index';
import { runCourier } from '../couriers';
import { ADAPTERS } from '../couriers/adapters';
import { CourierError } from '../couriers/util';
import { resetZrGate } from '../couriers/zrgate';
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

test('tried again: a courier that is away, failing or asking to slow down yes, one that says no does not (S-11c2)', () => {
  const said = (httpStatus: number) => Object.assign(new CourierError('ZR : erreur'), { httpStatus });
  assert.equal(hookRefused(new CourierError('ZR ne répond pas', 502)), false, 'no answer');
  assert.equal(hookRefused(new CourierError('ZR : trop de demandes', 429)), false, 'slow down');
  assert.equal(hookRefused(said(503)), false, 'its own failure');
  assert.equal(hookRefused(said(404)), true, 'not there');
  assert.equal(hookRefused(new CourierError('ZR refuse les clés API')), true, 'the keys refused: the same answer each time');
});

test('a courier’s call read through the real ZR and Maystro: away → a passing failure (tried again), back → done; not found → not tried again (S-11c2)', async () => {
  const real = globalThis.fetch;
  const zr = (await db.query(`SELECT id, credentials FROM delivery_companies WHERE kind = 'zr' ORDER BY id LIMIT 1`))[0] as any;
  const o = (await db.query(`SELECT id FROM orders WHERE follow_status = 'shipped' ORDER BY id LIMIT 1`))[0] as any;
  await db.query(`UPDATE delivery_companies SET credentials = '{"api_key":"k","tenant":"t"}'::jsonb WHERE id = $1`, [zr.id]);
  await db.query(`UPDATE orders SET company_id = $2, tracking = 'HQ-ZR-1', ext_id = NULL, livreur_id = NULL WHERE id = $1`, [o.id, zr.id]);
  const sys = await as(EMAILS.admin, { courier: runCourier, meta: async () => ({}), hashPassword: async (p: string) => p } as unknown as ServerHooks);
  let answer: () => Response = () => new Response('{}', { status: 503 });
  const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
  let asked = 0;
  globalThis.fetch = (async () => (asked++, answer())) as typeof fetch;
  const work = () => {
    resetZrGate();
    return call('delivery.hookWork', sys, { companyId: Number(zr.id), trackings: ['HQ-ZR-1'], extIds: [] }) as Promise<any>;
  };
  const passing = (e: unknown) => !hookRefused(e);
  try {
    await assert.rejects(work(), passing, 'ZR fails on its side');
    answer = () => {
      throw new Error('network down');
    };
    await assert.rejects(work(), passing, 'ZR does not answer');
    answer = () => json({}, 429);
    await assert.rejects(work(), passing, 'ZR asks to slow down');
    answer = () => json({ detail: 'not found' }, 404);
    assert.equal((await work()).checked, 1, 'ZR does not know the parcel: the same answer each time');
    answer = () => json({ state: { name: 'livre', description: 'Livré' } });
    assert.equal((await work()).checked, 1);
    assert.equal(asked, 5, 'each try asked ZR');
    assert.equal((await db.query('SELECT ext_status FROM orders WHERE id = $1', [o.id]))[0].ext_status, 'Livré', 'back: the parcel follows it');
    // two parcels in one call, ZR asks to slow down after the first: the first is written, the call is tried again
    const o2 = (await db.query(`SELECT id FROM orders WHERE follow_status = 'shipped' AND id <> $1 ORDER BY id LIMIT 1`, [o.id]))[0] as any;
    await db.query(`UPDATE orders SET company_id = $2, tracking = 'HQ-ZR-2', ext_id = NULL, ext_status = NULL, livreur_id = NULL WHERE id = $1`, [o2.id, zr.id]);
    const o3 = (await db.query(`SELECT id FROM orders WHERE follow_status = 'shipped' AND id <> ALL($1) ORDER BY id LIMIT 1`, [[o.id, o2.id]]))[0] as any;
    await db.query(`UPDATE orders SET company_id = $2, tracking = 'HQ-ZR-3', ext_id = NULL, ext_status = NULL, livreur_id = NULL WHERE id = $1`, [o3.id, zr.id]);
    const both = () => {
      resetZrGate();
      return call('delivery.hookWork', sys, { companyId: Number(zr.id), trackings: ['HQ-ZR-2', 'HQ-ZR-3'], extIds: [] }) as Promise<any>;
    };
    const written = async () => Number((await db.query(`SELECT count(*)::int AS n FROM orders WHERE id = ANY($1) AND ext_status = 'Livré'`, [[o2.id, o3.id]]))[0].n);
    let reads = 0;
    answer = () => (reads++ === 0 ? json({ state: { name: 'livre', description: 'Livré' } }) : json({}, 429));
    await assert.rejects(both(), passing, 'one parcel left unread');
    assert.equal(await written(), 1, 'the one read is written');
    answer = () => json({ state: { name: 'livre', description: 'Livré' } });
    await both();
    assert.equal(await written(), 2, 'the next try reads the other');
    const c = { id: 1, name: 'maystro', kind: 'maystro', secret: { token: 't' }, settings: {}, statusMap: {}, shop: {}, cacheKey: 'hq-maystro' } as any;
    const one = [{ id: 7, tracking: 'M1', extId: '55' }];
    answer = () => json({}, 503);
    assert.equal((await ADAPTERS.maystro.track(c, one))[0].away, true);
    answer = () => json({}, 404);
    assert.ok(!(await ADAPTERS.maystro.track(c, one)).some((x) => x.away));
  } finally {
    globalThis.fetch = real;
    resetZrGate();
    await db.query('UPDATE delivery_companies SET credentials = $2::jsonb WHERE id = $1', [zr.id, JSON.stringify(zr.credentials)]);
  }
});

test('an SMS answer: twice, or twice at the same moment, is one line; one cut in the middle is written whole by the next try (S-11c2)', async () => {
  const sys = await as(EMAILS.admin);
  const orders = await db.query(`SELECT id FROM orders ORDER BY id DESC LIMIT 3`);
  const sent = async (i: number) => {
    const phone = `055599770${i}`;
    const id = Number((await db.query(`INSERT INTO notifications (order_id, kind, status, channel, phone, body, sms_id, sent_at) VALUES ($1, 'confirmed', 'sms', 'sms', $2, 'Salam', $3, now()) RETURNING id`, [orders[i].id, phone, `hq-sms-${i}`]))[0].id);
    const input = { event: 'received' as const, phone: `+213${phone.slice(1)}`, text: `Oui ${i}` };
    const state = async () => ({
      reply: (await db.query(`SELECT reply FROM notifications WHERE id = $1`, [id]))[0].reply,
      lines: Number((await db.query(`SELECT count(*)::int AS n FROM order_events WHERE order_id = $1 AND to_value = 'reply' AND note = $2`, [orders[i].id, input.text]))[0].n),
    });
    return { input, state };
  };
  const a = await sent(0);
  await call('notify.smsEvent', sys, a.input);
  await call('notify.smsEvent', sys, a.input);
  assert.deepEqual(await a.state(), { reply: 'Oui 0', lines: 1 }, 'sent again');
  const b = await sent(1);
  await Promise.all([call('notify.smsEvent', sys, b.input), call('notify.smsEvent', sys, b.input)]);
  assert.deepEqual(await b.state(), { reply: 'Oui 1', lines: 1 }, 'at the same moment');
  // the database goes away between the answer and its line in the history
  const c = await sent(2);
  const broken = (d: Db): Db =>
    new Proxy(d, {
      get(t, k) {
        if (k === 'query') return (sql: string, p?: any[]) => (/INSERT INTO order_events/.test(sql) ? Promise.reject(new Error('connection lost')) : t.query(sql, p));
        if (k === 'tx') return (fn: (x: Db) => Promise<unknown>) => t.tx((x) => fn(broken(x)));
        const v = (t as any)[k];
        return typeof v === 'function' ? v.bind(t) : v;
      },
    });
  await assert.rejects(call('notify.smsEvent', { ...sys, db: broken(sys.db) }, c.input), /connection lost/);
  assert.deepEqual(await c.state(), { reply: null, lines: 0 }, 'nothing half written');
  await call('notify.smsEvent', sys, c.input);
  assert.deepEqual(await c.state(), { reply: 'Oui 2', lines: 1 }, 'the next try writes both');
  // what became of an SMS, said twice
  for (let i = 0; i < 2; i++) await call('notify.smsEvent', sys, { event: 'delivered', id: 'hq-sms-0' });
  assert.equal((await db.query(`SELECT sms_status FROM notifications WHERE sms_id = 'hq-sms-0'`))[0].sms_status, 'delivered');
  // a report worked late never takes back what came after it
  await call('notify.smsEvent', sys, { event: 'failed', id: 'hq-sms-1', reason: 'éteint' });
  await call('notify.smsEvent', sys, { event: 'sent', id: 'hq-sms-1' });
  assert.equal((await db.query(`SELECT sms_status FROM notifications WHERE sms_id = 'hq-sms-1'`))[0].sms_status, 'failed');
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
  for (const [name, check, save] of [
    ['metaHook', 'metaSigned(', 'take'],
    ['metaAppHook', 'metaSigned(', 'take'],
    ['tiktokHook', 'sameKey(', 'take'],
    // (without Redis these two are worked before the answer: an error makes the sender send again)
    ['courierHook', "'delivery.hookAuth'", 'takeOrWork'],
    ['smsHook', "'notify.hookAuth'", 'takeOrWork'],
  ]) {
    const b = body(name);
    const take = b.indexOf(`await this.hooks.${save}(`);
    assert.ok(b.indexOf(check) > 0 && take > b.indexOf(check), `${name}: checked before it is saved`);
    assert.ok(b.lastIndexOf('return { ok: true') > take, `${name}: saved before the 200`);
    assert.doesNotMatch(b, /void this\.|setTimeout/, name);
  }
  // worked only where the jobs run (PROCESS_ROLE), in the server's module and the worker's (through JobsModule)
  assert.match(read('apps/server/src/hookqueue.ts'), /this\.start\(config\.redisUrl, core\.roleParts\(config\.processRole\)\.jobs\)/);
  assert.match(read('apps/server/src/jobs.ts'), /@Module\(\{ imports: \[HookModule, MailQueueModule\], providers: \[JobsService\] \}\)/);
});
