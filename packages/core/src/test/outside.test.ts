// S-14c: Meta, WhatsApp, TikTok, the SMS gateway… are not called while they are down (outside.ts), and what was not sent
// waits for its queue: never lost, never sent twice. The services are fakes; the breaker's clock is moved by hand.
import assert from 'node:assert/strict';
import { afterEach, beforeEach, test } from 'node:test';
import { BREAKER, breakerAsk, breakerClock, resetBreakers } from '../breaker';
import { runDellal } from '../dellal-server';
import { runMeta } from '../meta';
import { askOutside, notAsked, orDown, serviceOf } from '../outside';
import { AppError } from '../rpc';

const real = globalThis.fetch;
let now = Date.parse('2026-12-22T13:29:30Z');
beforeEach(() => {
  breakerClock.now = () => now;
  resetBreakers();
});
afterEach(() => {
  globalThis.fetch = real;
  breakerClock.now = () => Date.now();
  resetBreakers();
});
const cut = () => Promise.reject(Object.assign(new TypeError('fetch failed'), { cause: { code: 'ECONNREFUSED' } }));
const json = (status: number, body: unknown = {}) => Promise.resolve(new Response(JSON.stringify(body), { status }));
const G = 'https://graph.facebook.com/v25.0';
const err = (p: Promise<unknown>) => p.then(() => null, (e: any) => e);
const down = (service: string) => {
  for (let i = 0; i < BREAKER.fails; i++) (breakerAsk(service) as any).fail();
};

test('each use of Meta is counted apart: a slow reading of the ads never holds a message or a sale’s event', () => {
  assert.equal(serviceOf(`${G}/act_1/insights?access_token=x`, 'Meta'), 'graph.facebook.com');
  assert.equal(serviceOf(`${G}/123/events`, 'Meta'), 'graph.facebook.com:events');
  assert.equal(serviceOf(`${G}/me/messages?access_token=x`, 'Messenger'), 'graph.facebook.com:messages');
  assert.equal(serviceOf(`${G}/123/messages`, 'WhatsApp'), 'graph.facebook.com:whatsapp');
  assert.equal(serviceOf('https://api.sms-gate.app/3rdparty/v1/messages', 'SMS Gateway'), 'api.sms-gate.app');
  assert.equal(serviceOf(`${G}/123/conversations?platform=instagram`, 'Instagram'), 'graph.facebook.com:chats');
  assert.equal(serviceOf('https://docs.google.com/spreadsheets/d/x', 'Google Sheets'), 'docs.google.com');
});

test('down: 5 calls without an answer, then none for 2 minutes (« injoignable »), then one test call', async () => {
  let calls = 0;
  let answer = cut;
  const ask = () => err(askOutside('TikTok', 'https://business-api.tiktok.com/x', () => (calls++, answer())));
  for (let i = 0; i < 5; i++) assert.ok(!notAsked(await ask()));
  const e = await ask();
  assert.equal(calls, 5, 'the 6th never left');
  assert.ok(notAsked(e) && e instanceof AppError);
  assert.equal(e.message, 'TikTok injoignable, nouvel essai à 14:32.');
  assert.equal(orDown(e, new Error('other')), e);
  assert.equal(orDown(new Error('cut'), new Error('other')).message, 'other');
  now += BREAKER.openMs;
  answer = (() => json(200)) as any;
  assert.equal(await ask(), null);
  assert.equal(await ask(), null);
  assert.equal(calls, 7);
});

test('a refusal, or an address Pilotix itself refuses, never stops a service', async () => {
  const url = 'https://api.sms-gate.app/x';
  for (let i = 0; i < 8; i++) await askOutside('SMS', url, () => json(i % 2 ? 401 : 500));
  for (let i = 0; i < 8; i++) assert.ok(!notAsked(await err(askOutside('SMS', url, () => Promise.reject(new AppError('bad_request', 'adresse privée'))))));
  assert.ok(!('stopped' in breakerAsk('api.sms-gate.app')));
});

test('a test call that hangs holds the others 60 s, not for ever', () => {
  down('s');
  now += BREAKER.openMs;
  const slow = breakerAsk('s') as any;
  assert.ok((breakerAsk('s') as any).stopped);
  now += BREAKER.probeMs;
  const next = breakerAsk('s') as any;
  assert.ok(!next.stopped);
  slow.fail();
  assert.ok((breakerAsk('s') as any).stopped, 'the slow one no longer decides');
  next.ok();
  assert.ok(!(breakerAsk('s') as any).stopped);
});

const ctx: any = { db: { query: async (sql: string) => (/settings/.test(sql) ? [{ value: 'tok', v: '1098765' }] : []) }, now: () => now };

test('WhatsApp down: a reply in a chat still leaves (nothing sends it later), a template waits for its queue', async () => {
  const urls: string[] = [];
  globalThis.fetch = ((u: any) => (urls.push(String(u)), json(200, { messages: [{ id: 'wamid.1' }] }))) as any;
  down('graph.facebook.com:whatsapp');
  const e = await err(runDellal('waTemplate', { to: '213661000000', name: 't', lang: 'fr', params: [] }, ctx));
  assert.ok(notAsked(e), String(e?.message));
  assert.equal(urls.length, 0);
  await runDellal('send', { channel: 'whatsapp', externalId: '213661000000', text: 'Salam' }, ctx);
  assert.equal(urls.length, 1);
});

test('a sale’s event not sent because Meta is down is said « not asked », never « uncertain »', async () => {
  let calls = 0;
  globalThis.fetch = (() => (calls++, cut())) as any;
  const send = () => err(runMeta('capi', { pixelId: '555566667777888', token: 't', events: [{}] }, ctx));
  for (let i = 0; i < 5; i++) assert.match((await send()).message, /^Reçu CAPI incertain/);
  const e = await send();
  assert.equal(calls, 5);
  assert.ok(notAsked(e));
  assert.match(e.message, /^Meta injoignable, nouvel essai/);
});

test('Meta stopped: a lead from its webhook is still read, the page key made from the ads key included', async () => {
  const lead: any = { db: { query: async (sql: string, p: any[] = []) => {
    const all = sql + JSON.stringify(p);
    if (/secret_meta_token/.test(all)) return [{ value: 'ADS' }];
    if (/secret_dellal_page_token/.test(all)) return [{ value: 'OLD' }];
    if (/settings/.test(sql)) return [{ value: { messengerPageId: '1029384756' }, v: '1029384756', id: '1029384756' }];
    return [];
  } }, now: () => now };
  const keys: string[] = [];
  globalThis.fetch = ((u: any) => {
    const q = new URL(String(u)).searchParams;
    if (q.get('fields') === 'access_token') return json(200, { access_token: 'FROM_ADS' });
    keys.push(String(q.get('access_token')));
    return q.get('access_token') === 'FROM_ADS' ? json(200, { id: '77', field_data: [{ name: 'full_name', values: ['Amina'] }] }) : json(400, { error: { code: 200, message: 'Requires leads_retrieval permission' } });
  }) as any;
  down('graph.facebook.com');
  const r: any = await runDellal('lead', { leadgenId: '77' }, lead);
  assert.equal(r.id, '77');
  assert.equal(keys[0], 'FROM_ADS');
});
