// Marketing › Publicité, what is read from Meta (18 Dec 2026): the days a cut left out are read again (a link cut two days
// left two empty days: one later read marked the whole span as fresh), a finished day is read once for good, and the
// people reached are Meta's own count over the period, never its days added up.
import assert from 'node:assert/strict';
import { before, test } from 'node:test';
import { ADS_KPI } from '@pilotix/shared';
import { call, Ctx, Db, setSetting } from '../index';
import { getRaw, META_TOKEN_KEY, setRaw } from '../modules/admin';
import { addDays, daysToRead, reachOf, syncFrom, syncMeta } from '../modules/ads';
import { EMAILS, setup } from './harness';

let db: Db;
let as: (email: string, server?: Ctx['server']) => Promise<Ctx>;
const algDay = (ms: number) => new Date(ms + 3_600_000).toISOString().slice(0, 10);
const NOW = Date.parse('2026-12-18T11:00:00Z');
const MIN = 60_000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;
before(async () => {
  ({ db, as } = await setup(60));
  await setRaw(db, META_TOKEN_KEY, 'tok');
  await setSetting(db, 'meta', { adAccountId: '111111', adAccountIds: ['111111', '222222'], hasToken: true });
  await db.query(`DELETE FROM settings WHERE key = 'ads_last_sync'`);
});

type Call = { action: string; args: any };
function fake(reply: (action: string, args: any) => unknown) {
  const calls: Call[] = [];
  const server: Ctx['server'] = {
    courier: async () => ({}),
    hashPassword: async (p) => p,
    meta: async (action: string, args: any) => {
      calls.push({ action, args });
      return reply(action, args);
    },
  };
  return { calls, server, spans: () => calls.filter((c) => c.action === 'insights').map((c) => [c.args.from, c.args.to]) };
}
const nothing = { adsets: [], ads: [], adsetDays: [], adDays: [] };
/** the same person at another moment */
const at = (ctx: Ctx, now: number): Ctx => ({ ...ctx, now: () => now });

test('which days Meta must give again: never read, or it may still change them', () => {
  const read = (day: string, when: number, part = false): [string, string] => [day, new Date(when).toISOString() + (part ? '|p' : '')];
  const old = (from: string, to: string, when: number) => {
    const out: [string, string][] = [];
    for (let d = from; d <= to; d = addDays(d, 1)) out.push(read(d, when));
    return out;
  };
  // 1–9 Dec read for good (8 days after each or more), 10–14 read on the 14th, 15–16 never (the link was cut), 17–18 read 5 minutes ago
  const days = Object.fromEntries([...old('2026-12-01', '2026-12-09', NOW), ...old('2026-12-10', '2026-12-14', NOW - 4 * DAY), ...old('2026-12-17', '2026-12-18', NOW - 5 * MIN)]);
  assert.deepEqual(daysToRead(days, '2026-12-01', '2026-12-18', NOW), { from: '2026-12-10', to: '2026-12-16' });
  // the two lost days alone, when the others were read just now
  const fresh = { ...days, ...Object.fromEntries(old('2026-12-10', '2026-12-14', NOW - 5 * MIN)) };
  assert.deepEqual(daysToRead(fresh, '2026-12-01', '2026-12-18', NOW), { from: '2026-12-15', to: '2026-12-16' });
  assert.equal(daysToRead(fresh, '2026-12-01', '2026-12-09', NOW), null);
  // Pilote auto, every 15 minutes: only what was never read; the night job: all that is not for good
  assert.deepEqual(daysToRead(days, '2026-12-01', '2026-12-18', NOW, 'gaps'), { from: '2026-12-15', to: '2026-12-16' });
  assert.deepEqual(daysToRead(days, '2026-12-01', '2026-12-18', NOW, 'final'), { from: '2026-12-10', to: '2026-12-18' });
  // a day an ad account did not answer for is never « for good »
  assert.deepEqual(daysToRead(Object.fromEntries([read('2026-12-02', NOW - HOUR, true)]), '2026-12-02', '2026-12-02', NOW), { from: '2026-12-02', to: '2026-12-02' });
  assert.equal(daysToRead(Object.fromEntries([read('2026-12-02', NOW - 5 * MIN, true)]), '2026-12-02', '2026-12-02', NOW), null);
  // days to come are not asked
  assert.deepEqual(daysToRead({}, '2026-12-17', '2026-12-31', NOW), { from: '2026-12-17', to: '2026-12-18' });
});

test('the link cut two days: the next reads fill them, once', async () => {
  const { server, spans, calls } = fake((a) => (a === 'insights' ? nothing : {}));
  const owner = await as(EMAILS.vendeur, server);
  const on = (iso: string) => at(owner, Date.parse(iso));
  // 14 Dec: the month is read. Then nothing for two days (the link is cut). 17 Dec: linked again, the page shows today
  await syncMeta(on('2026-12-14T20:00:00Z'), '2026-12-01', '2026-12-14');
  await syncMeta(on('2026-12-17T09:00:00Z'), '2026-12-17', '2026-12-17');
  calls.length = 0;
  // the month again, a minute later: the two empty days come (and those Meta may still change), not the settled ones
  await syncMeta(on('2026-12-17T09:01:00Z'), '2026-12-01', '2026-12-17');
  assert.deepEqual(spans(), [['2026-12-07', '2026-12-16']]);
  calls.length = 0;
  assert.equal(await syncMeta(on('2026-12-17T09:02:00Z'), '2026-12-01', '2026-12-17'), null, 'everything is there');
  assert.deepEqual(spans(), []);
  // « Actualiser » reads the whole period, as before
  await syncMeta(on('2026-12-17T09:03:00Z'), '2026-12-01', '2026-12-17', true);
  assert.deepEqual(spans(), [['2026-12-01', '2026-12-17']]);
});

test('the night job and Pilote auto go back to the days a cut left out, 35 days at most', async () => {
  const { server } = fake((a) => (a === 'insights' ? nothing : {}));
  const owner = at(await as(EMAILS.vendeur, server), NOW);
  // before this change: the span alone (« read from 1 Aug to today »). Its last 35 days are read again, once
  await setRaw(db, 'ads_last_sync', { at: new Date(NOW).toISOString(), from: '2026-08-01', to: '2026-12-18' });
  assert.equal(await syncFrom(owner, '2026-12-16', 'gaps'), '2026-11-14');
  await syncMeta(owner, '2026-11-14', '2026-12-18');
  assert.equal(await syncFrom(owner, '2026-12-16', 'gaps'), '2026-12-16', 'nothing is missing any more');
  assert.equal(await syncFrom(owner, '2026-12-15', 'final'), '2026-12-11', 'the days Meta may still change');
  // the night: « auto » starts there
  const night = fake((a) => (a === 'insights' ? nothing : {}));
  await call('ads.sync', at(await as(EMAILS.admin, night.server), NOW), { from: '2026-12-15', to: '2026-12-18', auto: true });
  assert.deepEqual(night.spans(), [['2026-12-11', '2026-12-18']]);
  // an ad account ticked since: its days are missing everywhere, so every day is read again
  await setSetting(db, 'meta', { adAccountId: '111111', adAccountIds: ['111111', '222222', '333333'], hasToken: true });
  assert.equal(await syncMeta(owner, '2026-12-01', '2026-12-18').then((r) => !!r), true);
  const marks: any = await getRaw(db, 'ads_last_sync', null);
  assert.deepEqual(marks.accounts, ['111111', '222222', '333333']);
  await setSetting(db, 'meta', { adAccountId: '111111', adAccountIds: ['111111', '222222'], hasToken: true });
});

test('an ad account that does not answer: the days are read again later, its saved numbers stay', async () => {
  let failed: string[] | undefined = ['222222'];
  const { server, spans, calls } = fake((a) => (a === 'insights' ? { ...nothing, ...(failed ? { failed } : {}) } : {}));
  const owner = await as(EMAILS.vendeur, server);
  await db.query(`DELETE FROM settings WHERE key = 'ads_last_sync'`);
  await syncMeta(at(owner, NOW), '2026-11-01', '2026-11-05');
  calls.length = 0;
  failed = undefined;
  // (the days are old enough to be final: they are not, one account is missing)
  await syncMeta(at(owner, NOW + 31 * MIN), '2026-11-01', '2026-11-05');
  assert.deepEqual(spans(), [['2026-11-01', '2026-11-05']]);
  calls.length = 0;
  assert.equal(await syncMeta(at(owner, NOW + 2 * DAY), '2026-11-01', '2026-11-05'), null);
});

test('the people reached: Meta’s count over the period, kept 30 minutes, for good once the days are over', async () => {
  let people = 4_000;
  const { server, calls } = fake((a) => (a === 'reach' ? { sets: { s1: people }, ads: { a1: people / 2 } } : nothing));
  const owner = await as(EMAILS.vendeur, server);
  const asked = () => calls.filter((c) => c.action === 'reach');
  assert.equal((await reachOf(at(owner, NOW), '2026-12-12', '2026-12-18', '111111'))?.sets.s1, 4_000);
  assert.deepEqual(asked()[0].args, { from: '2026-12-12', to: '2026-12-18', account: '111111', adset: null });
  people = 5_000;
  assert.equal((await reachOf(at(owner, NOW + 10 * MIN), '2026-12-12', '2026-12-18', '111111'))?.sets.s1, 4_000, 'not asked twice in 30 minutes');
  assert.equal((await reachOf(at(owner, NOW + 40 * MIN), '2026-12-12', '2026-12-18', '111111'))?.sets.s1, 5_000);
  // a week long over: asked once
  await reachOf(at(owner, NOW), '2026-11-01', '2026-11-07', '111111');
  const n = asked().length;
  await reachOf(at(owner, NOW + 5 * DAY), '2026-11-01', '2026-11-07', '111111');
  assert.equal(asked().length, n);
  // Meta does not answer: the last count of that window, else not known — never a wrong number
  const down = fake(() => {
    throw new Error('Meta injoignable');
  });
  const off = await as(EMAILS.vendeur, down.server);
  assert.equal((await reachOf(at(off, NOW + 9 * HOUR), '2026-12-12', '2026-12-18', '111111'))?.sets.s1, 5_000);
  assert.equal(await reachOf(at(off, NOW), '2026-10-01', '2026-10-07', '111111'), null);
  // the demo has no Meta
  assert.equal(await reachOf(await as(EMAILS.vendeur), '2026-12-12', '2026-12-18', '111111'), null);
});

test('a video seen on three days: hook and frequency on the people, not on the days added up', async () => {
  const today = algDay(Date.now());
  const from = addDays(today, -6);
  const pid = Number((await db.query('SELECT id FROM products ORDER BY id LIMIT 1'))[0].id);
  await db.query(`INSERT INTO adsets (id, name, campaign, product_ids, status, account_id) VALUES ('r-set', 'Vidéos', 'TEST', $1, 'ACTIVE', '111111')`, [[pid]]);
  await db.query(`INSERT INTO ads (id, adset_id, name, status, is_video, link_product_id) VALUES ('r-vid', 'r-set', 'Vidéo A', 'ACTIVE', true, $1), ('r-pic', 'r-set', 'Photo B', 'ACTIVE', false, $1)`, [pid]);
  // the same 1 000 people on three days: 3 000 impressions, the days' reach adds up to 3 000
  for (let k = 0; k < 3; k++) {
    await db.query(`INSERT INTO ad_daily (day, ad_id, adset_id, spend_cents, impressions, reach, clicks, lpv, video_3s, thruplays) VALUES ($1, 'r-vid', 'r-set', 500, 1000, 1000, 50, 40, 100, 50), ($1, 'r-pic', 'r-set', 100, 500, 400, 20, 15, 5, 0)`, [addDays(today, -k)]);
    await db.query(`INSERT INTO ad_insights (day, adset_id, spend_cents, impressions, reach, clicks, lpv, purchases, video_3s, thruplays) VALUES ($1, 'r-set', 600, 1500, 1400, 70, 55, 1, 105, 50)`, [addDays(today, -k)]);
  }
  const { server } = fake((a) => (a === 'reach' ? { sets: { 'r-set': 1_500 }, ads: { 'r-vid': 1_000, 'r-pic': 600 } } : a === 'insights' ? { ...nothing, failed: ['111111'] } : {}));
  const owner = await as(EMAILS.vendeur, server);
  const r: any = await call('ads.productAds', owner, { productId: pid, from, to: today, accountId: '111111' });
  const v = r.ads.find((x: any) => x.id === 'r-vid');
  assert.equal(v.frequency, 3, '3 000 impressions ÷ 1 000 people (1 with the days added up)');
  assert.equal(v.hook, 0.3, '300 views of 3 s ÷ 1 000 people (10 % before)');
  assert.equal(r.ads.find((x: any) => x.id === 'r-pic').hook, null, 'a photo has no hook');
  // the graph of Publicité › Pro says the same (ads.chart, 22 Dec 2026); its days: the people of that day
  const g: any = await call('ads.chart', owner, { from, to: today, productId: pid, accountId: '111111' });
  const gv = g.ads.find((x: any) => x.id === 'r-vid').facts;
  assert.deepEqual([ADS_KPI.hook.of(gv), ADS_KPI.freq.of(gv)], [0.3, 3]);
  assert.equal(ADS_KPI.hook.of(g.days.find((x: any) => x.day === today).facts), 0.1);
  const one: any = await call('ads.adset', owner, { id: 'r-set', from, to: today });
  assert.equal(one.ads.find((x: any) => x.id === 'r-vid').hook, 0.3);
  // the marketer's page: this week's frequency and hook, its videos alone
  const mk: any = await call('mk.adset', owner, { id: 'r-set' });
  assert.equal(mk.week.now.freq, 3);
  assert.equal(mk.week.now.hook, 0.3);
  assert.equal(mk.week.before.freq, null, 'nothing ran the week before');
  // Meta not answering: « — », never the wrong number
  await db.query(`DELETE FROM settings WHERE key = 'ads_reach'`);
  const down = fake((a) => {
    if (a === 'reach') throw new Error('Meta limite les demandes');
    return { ...nothing, failed: ['111111'] };
  });
  const bad: any = await call('ads.productAds', await as(EMAILS.vendeur, down.server), { productId: pid, from, to: today, accountId: '111111' });
  const w = bad.ads.find((x: any) => x.id === 'r-vid');
  assert.deepEqual([w.frequency, w.hook], [null, null]);
  const gBad: any = await call('ads.chart', await as(EMAILS.vendeur, down.server), { from, to: today, productId: pid, accountId: '111111' });
  const gw = gBad.ads.find((x: any) => x.id === 'r-vid').facts;
  assert.deepEqual([ADS_KPI.hook.of(gw), ADS_KPI.freq.of(gw)], [null, null]);
});
