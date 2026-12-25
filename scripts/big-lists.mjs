#!/usr/bin/env node
// The two big one-shot lists (ledger R-04), on LOCAL STAGING ONLY: Dépôt › Étiquettes (LabelsBar, PrintSelected) and
// Confirmation (the list, « Exporter ») asked in one request, against the same rows asked in parts of 200.
//
//   bash scripts/staging-local.sh --big --keep          staging with P4-01's big made-up data (LOAD_SHOPS=1 is enough)
//   (the website for the phone part: the top of scripts/webbox.mjs)
//   node scripts/big-lists.mjs                          about two minutes; prints the tables, writes .staging/biglists-<time>.json
//
// It CHANGES the made-up shop load-1: delivered orders become « prepared » and cancelled ones « new », to reach the
// sizes measured. Build staging again afterwards. It refuses any address that is not this PC.
// Options: SAMPLES (7), PHONE (1; 0 = no browser, only = only the phone), RUNS (3 per size on the phone), CPU (6), NETS (4g-faible),
// API (http://localhost:3100/api), DATABASE_URL (staging-local.sh's).
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { gzipSync } from 'node:zlib';
import pg from 'pg';
import { chosenNets, med, NETWORKS, PHONE, slowDown } from './smallphone.mjs';

const API = (process.env.API || 'http://localhost:3100/api').replace(/\/+$/, '');
const DB = process.env.DATABASE_URL || 'postgres://pilotix:pilotix_staging@127.0.0.1:55432/pilotix';
// (no « ?host=… » either: pg would go there instead)
for (const u of [API, DB]) if (!['localhost', '127.0.0.1'].includes(new URL(u).hostname) || new URL(u).search) { console.error('refused: not local staging'); process.exit(2); }
const SAMPLES = Number(process.env.SAMPLES || 7);
const RUNS = Number(process.env.RUNS || 3);
const CPU = Number(process.env.CPU || 6);
const PART = 200;
const WAIT = 30_000;
const EMAIL = 'owner@load-1.pilotix.test';
const DEPOT = 'depot@load-1.pilotix.test'; // the phone: the depot's own person
const PASS = 'demo-pilotix';

// ---------------------------------------------------------------- the sizes
const db = new pg.Client({ connectionString: DB });
await db.connect();
const shop = (await db.query("SELECT id FROM platform.shops WHERE name = 'Boutique charge 1'")).rows[0]?.id;
if (!shop) { console.error('no made-up shop load-1 here: bash scripts/staging-local.sh --big --keep'); process.exit(2); }
await db.query("SELECT set_config('app.shop', $1, false)", [String(shop)]);
// seed:load gives the shop no plan, whose menu has no Dépôt: the « Interne » plan (everything) opens it
await db.query("UPDATE platform.shops SET plan_id = (SELECT id FROM platform.plans WHERE code = 'interne'), never_expires = true WHERE id = $1", [shop]);
/** Brings a list of the made-up shop to exactly `n` orders, taking (or giving back) finished ones. */
async function sizeTo(list, n) {
  const [is, from, to, back] = list === 'prepared'
    ? ["conf_status = 'confirmed' AND follow_status = 'prepared'", "conf_status = 'confirmed' AND follow_status = 'delivered' AND tracking IS NOT NULL", "follow_status = 'prepared', delivered_at = NULL", "follow_status = 'delivered', delivered_at = updated_at"]
    : ["conf_status = 'new'", "conf_status = 'cancelled'", "conf_status = 'new'", "conf_status = 'cancelled'"];
  const have = (await db.query(`SELECT count(*)::int n FROM orders WHERE shop_id = $1 AND ${is}`, [shop])).rows[0].n;
  const [where, set] = n > have ? [from, to] : [is, back];
  await db.query(`UPDATE orders SET ${set} WHERE shop_id = $1 AND id IN (SELECT id FROM orders WHERE shop_id = $1 AND ${where} ORDER BY id DESC LIMIT $2)`, [shop, Math.abs(n - have)]);
  await db.query('ANALYZE orders');
}

// ---------------------------------------------------------------- the server's side
const post = async (path, body, tok) => {
  const r = await fetch(`${API}${path}`, { method: 'POST', headers: { 'Content-Type': 'application/json', ...(tok && { Authorization: `Bearer ${tok}` }) }, body: JSON.stringify(body) });
  const text = await r.text();
  return { ok: r.ok, status: r.status, text, j: JSON.parse(text || '{}') };
};
/** A made-up person logs in (a first login asks for a number: a made-up 0699… one, staging sends no WhatsApp code). */
async function login(email) {
  let a = await post('/auth/login', { email, password: PASS });
  if (a.j.phone && a.j.ticket) a = await post('/auth/phone', { ticket: a.j.ticket, phone: `0699${String(Math.floor(Math.random() * 1e6)).padStart(6, '0')}` });
  if (a.j.pick) a = await post('/auth/pick', { ticket: a.j.ticket, shop: a.j.stores[0].id });
  if (!a.j.token) throw new Error(`login ${email}: ${a.status} ${a.text.slice(0, 200)}`);
  return a.j.token;
}
const tok = await login(EMAIL);
await login(DEPOT); // its number saved now: the phone below goes straight in

const LABELS = { follow: ['prepared'], conf: ['confirmed'], sort: 'updated_at', dir: 'asc', tickets: 'include' };
const NEW = { sub: 'nouvelles', sort: 'deadline', dir: 'asc' };
async function get(name, input, size, parts) {
  const t0 = performance.now();
  const ids = [];
  let raw = 0;
  let first = 0;
  const texts = [];
  for (let page = 1; ; page++) {
    // a selection in parts: each part sends only its own orders' numbers
    const cut = parts && input.ids ? { ids: input.ids.slice((page - 1) * PART, page * PART), page: 1 } : { page };
    const r = await post(`/rpc/${name}`, { ...input, ...cut, pageSize: parts ? PART : size }, tok);
    if (!r.ok) throw new Error(`${name}: ${r.status} ${r.text.slice(0, 200)}`);
    first ||= performance.now() - t0;
    texts.push(r.text);
    ids.push(...r.j.rows.map((o) => o.id));
    if (!parts || ids.length >= (input.ids?.length ?? Math.min(size, r.j.total)) || !r.j.rows.length) break;
  }
  const ms = performance.now() - t0;
  let gz = 0;
  for (const x of texts) { raw += Buffer.byteLength(x); gz += gzipSync(x).length; }
  return { ms, first, raw, gz, ids };
}
const server = [];
async function measure(label, name, input, size) {
  const row = { label, name };
  let ids;
  for (const parts of [false, true]) {
    if (parts && size <= PART) continue;
    const got = [];
    for (let k = 0; k < SAMPLES + 1; k++) { const r = await get(name, input, size, parts); if (k) got.push(r); }
    const at = parts ? 'parts' : 'one';
    row[at] = { ms: med(got.map((x) => x.ms)), max: Math.max(...got.map((x) => x.ms)), first: med(got.map((x) => x.first)), raw: got[0].raw, gz: got[0].gz, rows: got[0].ids.length };
    if (parts) row.same = JSON.stringify(ids) === JSON.stringify(got[0].ids) ? 'yes' : JSON.stringify([...ids].sort()) === JSON.stringify([...got[0].ids].sort()) ? 'same rows, another order' : 'NO';
    ids = got[0].ids;
  }
  server.push(row);
}

const phone = [];
let browser, box, meter, cdp, webbox, version = null;
if (process.env.PHONE !== '0') {
  webbox = await import('./webbox.mjs');
  const { chromium } = await import('playwright-core');
  const WEB = join(resolve(dirname(fileURLToPath(import.meta.url)), '..'), '.staging', 'web');
  webbox.checkBuild(WEB);
  box = await webbox.openWebBox({ web: WEB, apiPort: Number(new URL(API).port || 80), squeezeApi: true });
  browser = await chromium.launch({ executablePath: webbox.chromePath(), args: ['--host-resolver-rules=MAP pilotix.localhost 127.0.0.1'] });
  version = browser.version();
}
/** A phone with this person logged in. */
async function phoneOf(email) {
  const page = await (await browser.newContext(PHONE)).newPage();
  await page.goto(`${webbox.ORIGIN}/`);
  await page.fill('#login-email', email);
  await page.fill('#login-password', PASS);
  await page.locator('button.pxa-submit').click();
  await page.locator('#login-email').waitFor({ state: 'detached', timeout: 30_000 });
  await page.waitForTimeout(1500);
  return page.context();
}
const phones = browser ? { depot: await phoneOf(DEPOT), owner: await phoneOf(EMAIL) } : null;
const SCREENS = {
  'Dépôt › En dispatch': { who: 'depot', path: 'depot/prepares', card: '.pxt-card', bar: '.pxl-print', asks: (rq) => rq.url().includes('/rpc/orders.list') && !!rq.postData()?.includes('"pageSize":1000') },
  'Confirmation › Nouvelles': { who: 'owner', path: 'confirmation/nouvelles', card: '.pxp-list .pxp-card', bar: null, asks: (rq) => rq.url().includes('/rpc/confirmation.list') },
};
/** The phone opens a screen again (files kept, data asked again): when the first parcels show, when the
 *  print button shows its number, the bytes, and the memory JavaScript keeps afterwards (after a clean-up). */
async function onPhone(net, n, what) {
  const { who, path, card, bar: barAt, asks } = SCREENS[what];
  const got = [];
  for (let k = 0; k <= RUNS; k++) {
    const p = await phones[who].newPage();
    meter = await slowDown(p, NETWORKS[net], CPU);
    cdp = await p.context().newCDPSession(p);
    const t0 = performance.now();
    const at = () => Math.round(performance.now() - t0);
    let bytes = 0;
    p.on('requestfinished', async (rq) => { if (asks(rq)) bytes += (await rq.sizes()).responseBodySize; });
    const [cards, bar] = await Promise.all([
      p.locator(card).first().waitFor({ timeout: WAIT }).then(at),
      barAt ? p.locator(barAt).first().waitFor({ timeout: WAIT }).then(at) : null,
      p.goto(`${webbox.ORIGIN}/load-1/${path}`, { waitUntil: 'commit' }),
    ]);
    await p.waitForTimeout(500);
    await cdp.send('HeapProfiler.collectGarbage');
    const heap = (await cdp.send('Runtime.getHeapUsage')).usedSize;
    if (k) got.push({ cards, bar, bytes, all: meter.take(), heap });
    await p.close();
  }
  phone.push({ what, net, n, ...Object.fromEntries(['cards', 'bar', 'bytes', 'all', 'heap'].map((x) => [x, med(got.map((g) => g[x]))])) });
}

try {
  for (const n of process.env.PHONE === 'only' ? [125, 1000] : [125, 1000, 3000]) {
    await sizeTo('prepared', n);
    if (process.env.PHONE !== 'only') {
      // the bar asks for 1,000 at most; more only by a selection, which sends the orders' numbers
      if (n <= 1000) await measure(`Étiquettes, the bar: ${n} parcels ready`, 'orders.list', LABELS, n);
      const ids = (await db.query("SELECT id FROM orders WHERE shop_id = $1 AND conf_status = 'confirmed' AND follow_status = 'prepared' ORDER BY id", [shop])).rows.map((x) => Number(x.id));
      if (ids.length !== n) throw new Error(`${ids.length} ready parcels, not ${n}`);
      await measure(`Étiquettes, a selection of ${n}`, 'orders.list', { ids, tickets: 'include' }, n);
    }
    if (n <= 1000 && browser) for (const net of chosenNets(['4g-faible'])) await onPhone(net, n, 'Dépôt › En dispatch');
  }
  for (const n of [216, 1000, 3000]) {
    await sizeTo('new', n);
    if (n !== 1000 && browser) for (const net of chosenNets(['4g-faible'])) await onPhone(net, n, 'Confirmation › Nouvelles');
    if (process.env.PHONE === 'only') continue;
    await measure(`Confirmation › Nouvelles, the screen (50 of ${n})`, 'confirmation.list', NEW, 50);
    await measure(`Confirmation › Exporter, ${n} orders`, 'confirmation.list', NEW, n);
  }
} finally {
  await sizeTo('prepared', 125).catch(() => {});
  await sizeTo('new', 216).catch(() => {});
  await db.end();
  await browser?.close();
  box?.stop();
}

const ms = (v) => `${Math.round(v)} ms`;
const kb = (v) => `${Math.round(v / 1024)} KB`;
if (server.length) console.log(`\n| Request | One request | Size (sent, gzip) | In parts of ${PART}: all of it | first part | Same rows, same order |\n|---|---|---|---|---|---|`);
for (const r of server) console.log(`| ${r.label} | **${ms(r.one.ms)}** (max ${ms(r.one.max)}) | ${kb(r.one.raw)} (${kb(r.one.gz)}) | ${r.parts ? `${ms(r.parts.ms)} (max ${ms(r.parts.max)})` : '—'} | ${r.parts ? ms(r.parts.first) : '—'} | ${r.parts ? r.same : '—'} |`);
if (phone.length) {
  console.log(`\n| Phone | First cards shown | Print button shown | The list | All downloads | Memory kept |\n|---|---|---|---|---|---|`);
  for (const p of phone) console.log(`| ${p.what}, ${p.n} orders, ${p.net} | ${ms(p.cards)} | ${p.bar ? ms(p.bar) : '—'} | ${kb(p.bytes)} | ${kb(p.all)} | ${(p.heap / 2 ** 20).toFixed(1)} MB |`);
}
mkdirSync('.staging', { recursive: true });
const file = `.staging/biglists-${new Date().toISOString().replace(/[:.]/g, '-')}.json`;
writeFileSync(file, JSON.stringify({ at: new Date().toISOString(), node: process.version, chrome: version, samples: SAMPLES, cpu: CPU, server, phone }, null, 2));
console.log(`\nsaved ${file}`);
