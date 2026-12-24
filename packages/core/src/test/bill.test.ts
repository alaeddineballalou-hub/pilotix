// « La facture du mois » (control room › Doctor, ledger R-12): what Pilotix costs each month. The AI lines are read from
// platform.ai_usage (Pilotix's own key only), the others typed by hand; each line may have a limit; the Doctor's « bill »
// line is red above a limit, yellow when a line doubled. Money in whole cents, per currency, never converted.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { BILL_LINES, billDoctorItem, billFlags, billTotals, cleanCents, usdToCents } from '@pilotix/shared';
import type { CostLine } from '@pilotix/shared';
import { migrate, migrateAll, PCtx, pgliteTenancy, platformCall, seedBase, staffLogin } from '../index';
import { recordAiUsage } from '../platform/aiusage';
import { monthBefore, readBill } from '../platform/bill';
import { loadShop } from '../platform/shops';

const OWNER = { email: 'owner@boutique.dz', password: 'Owner-Password-1' };

async function server() {
  const { PGlite } = await import('@electric-sql/pglite');
  const pg = new PGlite();
  const t = pgliteTenancy(pg as any);
  await migrate(t.shop('public'), (sql) => t.exec('public', sql));
  await seedBase(t.shop('public'), { ...OWNER, name: 'Amine' });
  await migrateAll(t);
  const { staff } = await staffLogin(t, OWNER.email, OWNER.password);
  const pctx: PCtx = { t, staff, now: () => Date.now() };
  const p = <T = any>(name: string, input: unknown = {}, as: PCtx = pctx) => platformCall(name, as, input) as Promise<T>;
  return { t, pctx, p };
}

const line = (x: Partial<CostLine>): CostLine => ({ line: 'server', source: 'hand', currency: 'USD', cents: 0, limitCents: null, week: null, weekBefore: null, monthBefore: null, note: null, ...x });

test('the rules: over the limit, doubled (a week for AI, a month for a typed line), never under 5.00, cents only', () => {
  assert.deepEqual(billFlags(line({ cents: 1001, limitCents: 1000 })), ['limit']);
  assert.deepEqual(billFlags(line({ cents: 1000, limitCents: 1000 })), [], 'exactly the limit is not over it');
  assert.deepEqual(billFlags(line({ cents: 2000, monthBefore: 1000 })), ['double']);
  assert.deepEqual(billFlags(line({ cents: 1999, monthBefore: 1000 })), []);
  assert.deepEqual(billFlags(line({ cents: 400, monthBefore: 100 })), [], 'under 5.00 a jump is no news');
  assert.deepEqual(billFlags(line({ cents: 5000, monthBefore: 0 })), [], 'nothing last month: not « doubled »');
  // a read line judges its last 7 days against the 7 before, not the month
  assert.deepEqual(billFlags(line({ line: 'ai_claude', source: 'read', cents: 900, week: 600, weekBefore: 300 })), ['double']);
  assert.deepEqual(billFlags(line({ line: 'ai_claude', source: 'read', cents: 900, week: 500, weekBefore: 300, monthBefore: 1 })), []);
  assert.deepEqual(billFlags(line({ cents: 3000, limitCents: 1000, monthBefore: 1000 })), ['limit', 'double']);
  assert.equal(usdToCents(0.125), 13);
  assert.equal(usdToCents(-1), 0);
  assert.equal(usdToCents(Number.NaN), 0);
  assert.equal(cleanCents(12.5), null, 'never a fraction of a cent');
  assert.equal(cleanCents(-1), null);
  assert.equal(cleanCents('1250'), 1250);
  // totals per currency, never mixed; per active shop rounded to the cent; none when no shop is active
  const ls = [line({ cents: 1000 }), line({ line: 'sms', currency: 'DZD', cents: 300_000 }), line({ line: 'ai_claude', source: 'read', cents: 333 })];
  assert.deepEqual(billTotals(ls, 3), { totals: { USD: 1333, DZD: 300_000 }, perShop: { USD: 444, DZD: 100_000 } });
  assert.deepEqual(billTotals(ls, 0).perShop, { USD: null, DZD: null });
});

test('the Doctor line: info while empty, red above a limit, yellow when doubled, green otherwise', () => {
  const month = (lines: CostLine[]) => ({ month: '2026-12', lines, activeShops: 2, ...billTotals(lines, 2) });
  const empty = BILL_LINES.map((l) => line({ line: l, source: l.startsWith('ai_') ? 'read' : 'none' }));
  assert.equal(billDoctorItem(month(empty)).level, 'info');
  assert.equal(billDoctorItem(month([line({ cents: 900, limitCents: 1000 })])).level, 'ok');
  const red = billDoctorItem(month([line({ cents: 1200, limitCents: 1000 }), line({ line: 'sms', cents: 2000, monthBefore: 500 })]));
  assert.equal(red.level, 'bad');
  assert.equal(red.params?.over, 1);
  assert.equal(red.params?.doubled, 1);
  assert.equal(red.list?.[0].label, 'server · 12.00 USD > 10.00');
  assert.equal(billDoctorItem(month([line({ line: 'sms', cents: 2000, monthBefore: 500 })])).level, 'warn');
});

test('control room: the AI read per company (Pilotix’s key only), lines typed by hand, limits, active shops; managers only', async () => {
  const { t, p, pctx } = await server();
  const s1 = (await loadShop(t, { primary: true }))!;
  await t.platform.query(`UPDATE platform.shops SET last_active_at = now() WHERE id = $1`, [s1.id]);
  const now = Date.now();
  const sonnet = { input_tokens: 100_000, output_tokens: 10_000 }; // 0.20 + 0.10 = 0.30 $
  await recordAiUsage(t, { shopId: s1.id, feature: 'dellal', model: 'claude-sonnet-5-5', payer: 'pilotix', usage: sonnet, at: new Date(now) });
  await recordAiUsage(t, { shopId: s1.id, feature: 'cm', model: 'gemini:voice', payer: 'pilotix', usage: null, usd: 0.05, at: new Date(now) });
  // Studio photo › Atelier's pictures: Higgsfield's own line (22 Dec 2026), never counted as Claude
  await recordAiUsage(t, { shopId: s1.id, feature: 'cm', model: 'higgsfield:xai/grok-imagine-image-2.0', payer: 'pilotix', usage: null, usd: 0.04, at: new Date(now) });
  // a shop's own key: the shop pays it, not on Pilotix's bill
  await recordAiUsage(t, { shopId: s1.id, feature: 'dellal', model: 'claude-sonnet-5-5', payer: 'shop', usage: sonnet, at: new Date(now) });

  let b = await p('p.bill.get');
  const of = (id: string) => b.lines.find((l: CostLine) => l.line === id)!;
  assert.equal(of('ai_claude').cents, 30);
  assert.equal(of('ai_claude').week, 30);
  assert.equal(of('ai_gemini').cents, 5);
  assert.equal(of('ai_openai').cents, 0);
  assert.equal(of('ai_higgsfield').cents, 4);
  assert.equal(of('ai_higgsfield').source, 'read');
  assert.equal(of('server').source, 'none');
  assert.equal(b.activeShops, 1);
  assert.equal(b.totals.USD, 39);

  // the server's line typed, then an SMS line in DA; each keeps its own currency
  b = await p('p.bill.setCost', { month: b.month, line: 'server', currency: 'USD', cents: 2400, note: 'Hetzner' });
  b = await p('p.bill.setCost', { month: b.month, line: 'sms', currency: 'DZD', cents: 150_000 });
  assert.equal(of('server').source, 'hand');
  assert.equal(of('server').note, 'Hetzner');
  assert.deepEqual(b.totals, { USD: 2439, DZD: 150_000 });
  assert.deepEqual(b.perShop, { USD: 2439, DZD: 150_000 });
  // last month's server bill was half: « doubled »
  await t.platform.query(`INSERT INTO platform.bill_costs (month, line, currency, cents, set_by) VALUES (($1 || '-01')::date, 'server', 'USD', 1200, 'test')`, [monthBefore(b.month)]);
  b = await p('p.bill.get');
  assert.equal(of('server').monthBefore, 1200);
  assert.deepEqual(billFlags(of('server')), ['double']);
  // a limit: under it, then over it → the Doctor's line is red
  b = await p('p.bill.setLimit', { line: 'ai_claude', currency: 'USD', cents: 100 });
  assert.equal(of('ai_claude').limitCents, 100);
  b = await p('p.bill.setLimit', { line: 'ai_claude', currency: 'USD', cents: 20 });
  assert.equal(billDoctorItem(await readBill(t)).level, 'bad');
  // a limit in another currency than the line's is not compared
  b = await p('p.bill.setLimit', { line: 'ai_claude', currency: 'DZD', cents: 1 });
  assert.equal(of('ai_claude').limitCents, null);
  // removed: no limit, no typed line
  b = await p('p.bill.setLimit', { line: 'ai_claude', currency: 'USD', cents: null });
  b = await p('p.bill.setCost', { month: b.month, line: 'sms', currency: 'DZD', cents: null });
  assert.equal(of('sms').source, 'none');
  assert.equal(b.totals.DZD, 0);

  // what cannot be typed: an AI line (it is read), a fraction of a cent, a negative amount, an unknown line
  await assert.rejects(p('p.bill.setCost', { month: b.month, line: 'ai_claude', currency: 'USD', cents: 100 }));
  await assert.rejects(p('p.bill.setCost', { month: b.month, line: 'server', currency: 'USD', cents: 12.5 }));
  await assert.rejects(p('p.bill.setCost', { month: b.month, line: 'server', currency: 'USD', cents: -1 }));
  await assert.rejects(p('p.bill.setCost', { month: b.month, line: 'rent', currency: 'USD', cents: 1 }));
  await assert.rejects(p('p.bill.setCost', { month: b.month, line: 'server', currency: 'EUR', cents: 1 }));
  await assert.rejects(p('p.bill.get', { month: '2026-13' }));

  // support staff see nothing of it and change nothing
  const support = { ...pctx, staff: { ...pctx.staff, role: 'support' as const } };
  await assert.rejects(p('p.bill.get', {}, support));
  await assert.rejects(p('p.bill.setCost', { month: b.month, line: 'server', currency: 'USD', cents: 1 }, support));
  await assert.rejects(p('p.bill.setLimit', { line: 'server', currency: 'USD', cents: 1 }, support));
  // every change is in the journal
  const j = await t.platform.query(`SELECT action FROM platform.audit WHERE action LIKE 'bill.%'`);
  assert.equal(j.length, 7);
});

test('the month before', () => {
  assert.equal(monthBefore('2026-01'), '2025-12');
  assert.equal(monthBefore('2026-12'), '2026-11');
});
