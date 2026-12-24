#!/usr/bin/env node
// Landing pages on a small phone (ledger S-02c), on LOCAL STAGING ONLY: how long a customer waits for the main photo of a
// page opened from an ad (LCP, « Largest Contentful Paint »: the moment the biggest thing of the first screen is drawn;
// target < 2.5 s on 4G faible, ROADMAP Phase 4). Never on pilotix.online: opening a real page counts a visit.
//
//   bash scripts/staging-local.sh --keep       staging with the demo shop, server on :3100
//   node scripts/landing-perf.mjs              about a minute: 3 runs per page on 4G faible, prints the table, writes
//                                              .staging/landing-<time>.json (not in git)
//   NETS=3g,3g-lent node scripts/landing-perf.mjs    the slower connections
//   bash scripts/staging-local.sh --down       afterwards
//
// The phone and the connections are phone-perf.mjs's (scripts/smallphone.mjs). The pages are made here, in the staging
// database, with made-up photos drawn by Chrome and prepared by the editor's own compressor (pages/landing/webp.ts):
//   « photos »       5 photos of the page, 2 pictures in the description
//   « heavy »        the same with the worst photo there can be (grain everywhere, heavier than a real one)
//   « hd »           no photo of its own: the product's HD photo, in the light copies the server makes
//   « hd-heavy »     the same with that worst photo
//   « product »      no photo of its own: the product's small photo, 200 000 characters at most (the heaviest allowed)
//   « text »         no photo at all
// Per run a new browser profile (empty cache: a customer comes once). Nothing outside this PC is reached.
//
// Options: RUNS (3), CPU (6: how many times slower), NETS (4g-faible), PAGES (comma list of the names above), CHROME (path).
// One at a time: it changes the photos of four products of the staging shop.
import { mkdirSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import { chromium } from 'playwright-core';
import { chosenNets, med, NETWORKS, PHONE, slowDown } from './smallphone.mjs';
import { chromePath } from './webbox.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const pg = createRequire(join(ROOT, 'packages/core/package.json'))('pg');
// fixed addresses, this PC's staging only (scripts/staging-local.sh)
const SITE = 'http://localhost:3100';
const DB = 'postgres://pilotix:pilotix_staging@127.0.0.1:55432/pilotix';
const RUNS = Number(process.env.RUNS || 3);
const CPU = Number(process.env.CPU || 6);
const NETS = chosenNets(['4g-faible']);
const ALL = ['photos', 'heavy', 'hd', 'hd-heavy', 'product', 'text'];
const PAGES = (process.env.PAGES || ALL.join(',')).split(',').map((s) => s.trim()).filter(Boolean);
for (const p of PAGES) if (!ALL.includes(p)) { console.error(`unknown page ${p} (${ALL.join(', ')})`); process.exit(2); }
const TARGET = 2500;

// ---------------------------------------------------------------- staging: login, made-up photos, pages
let token = '';
async function post(path, body) {
  const r = await fetch(`${SITE}/api/${path}`, { method: 'POST', headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) }, body: JSON.stringify(body) });
  const text = await r.text();
  if (!r.ok) throw new Error(`${path} → ${r.status} ${text.slice(0, 300)}`);
  return JSON.parse(text);
}
const rpc = (name, input = {}) => post(`rpc/${name}`, input);

/** In Chrome: a made-up 1600 × 2000 « photo » (light, shapes, texture; `grain` = how detailed), as a JPEG file. */
function drawPhoto({ seed, grain }) {
  let s = seed;
  const rnd = () => ((s = (s * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff);
  const c = document.createElement('canvas');
  c.width = 1600; c.height = 2000;
  const g = c.getContext('2d');
  const bg = g.createLinearGradient(0, 0, 1600, 2000);
  bg.addColorStop(0, `hsl(${rnd() * 360} 45% 80%)`); bg.addColorStop(1, `hsl(${rnd() * 360} 40% 45%)`);
  g.fillStyle = bg; g.fillRect(0, 0, 1600, 2000);
  for (let i = 0; i < 160; i++) {
    const x = rnd() * 1600, y = rnd() * 2000, r = 20 + rnd() * 260;
    const f = g.createRadialGradient(x - r / 3, y - r / 3, 1, x, y, r);
    const h = rnd() * 360;
    f.addColorStop(0, `hsl(${h} 60% 75%)`); f.addColorStop(1, `hsl(${h} 55% 35%)`);
    g.fillStyle = f; g.beginPath(); g.ellipse(x, y, r, r * (0.4 + rnd()), rnd() * 3, 0, 7); g.fill();
  }
  // texture (cloth, hair, grass): blocks of a few pixels, so it is still there at 720 px wide
  const d = g.getImageData(0, 0, 1600, 2000);
  for (let y = 0; y < 2000; y += 4) for (let x = 0; x < 1600; x += 4) {
    const n = (rnd() - 0.5) * grain;
    for (let j = 0; j < 4; j++) for (let i = 0; i < 4; i++) { const o = ((y + j) * 1600 + x + i) * 4; d.data[o] += n; d.data[o + 1] += n; d.data[o + 2] += n; }
  }
  g.putImageData(d, 0, 0);
  return c;
}

async function madeUpPhotos(browser) {
  const js = (await build({ entryPoints: [join(ROOT, 'apps/web/src/pages/landing/webp.ts')], bundle: true, write: false, format: 'iife', globalName: 'Webp' })).outputFiles[0].text;
  const one = async (o) => {
    const page = await browser.newPage();
    await page.addScriptTag({ content: `${js};window.Webp=Webp;window.drawPhoto=${drawPhoto}` });
    const r = await page.evaluate(async (o) => {
      const c = window.drawPhoto(o);
      const file = await new Promise((ok) => c.toBlob(ok, 'image/jpeg', 0.92));
      const { compare: _c, ...e } = await window.Webp.optimize(file, 'balanced');
      const small = (w, q) => { const k = document.createElement('canvas'); k.width = w; k.height = w * 1.25; k.getContext('2d').drawImage(c, 0, 0, k.width, k.height); return k.toDataURL('image/jpeg', q); };
      // the product's small photo: the heaviest the server takes (200 000 characters)
      let heaviest = '';
      for (let w = 400; w <= 1600; w += 20) { const u = small(w, 0.85); if (u.length > 200_000) break; heaviest = u; }
      return { e, hd: small(1600, 0.9).split(',')[1], thumb: small(320, 0.7), heaviest };
    }, o);
    await page.close();
    return r;
  };
  const [normal, heavy] = await Promise.all([one({ seed: 7, grain: 26 }), one({ seed: 11, grain: 170 })]);
  return { normal, heavy };
}

async function makePages(browser) {
  token = (await post('auth/login', { email: 'admin@demo.pilotix.dz', password: 'demo-pilotix' })).token;
  const { normal, heavy } = await madeUpPhotos(browser);
  const { store } = await rpc('landing.store');
  const products = (await rpc('catalog.products')).filter((p) => p.active && !p.isService);
  if (products.length < 4) throw new Error('staging has fewer than 4 products on sale: run scripts/staging-local.sh --keep again');
  const [own, hdOne, hdHeavyOne, smallOne] = products;
  const all = [own, hdOne, hdHeavyOne, smallOne].map((p) => p.id);
  const run = Date.now().toString(36).slice(-6);
  const add = async (p) => (await rpc('landing.addImage', p.e)).id;
  const text = '## وصف المنتج\nمنتج تجريبي للقياس فقط.\n- خامة جيدة\n- توصيل سريع\n- الدفع عند الاستلام';
  const save = async (name, product, images, description) => {
    const slug = `mesure-${name}-${run}`;
    await rpc('landing.save', { productId: product.id, slug, title: 'منتج تجريبي', price: 4500, oldPrice: 5900, description, images });
    return `${SITE}/api/s/${store}/${slug}`;
  };
  const db = new pg.Client({ connectionString: DB });
  await db.connect();
  const urls = {};
  try {
    // the pages show their product's photos after their own: start from products with none
    await db.query('DELETE FROM product_photos WHERE product_id = ANY($1)', [all]);
    await db.query('UPDATE products SET photo = NULL WHERE id = ANY($1)', [all]);
    await db.query('UPDATE product_variants SET photo = NULL WHERE product_id = ANY($1)', [all]);
    for (const [name, p] of [['photos', normal], ['heavy', heavy]]) {
      if (!PAGES.includes(name)) continue;
      const ids = [];
      for (let i = 0; i < 7; i++) ids.push(await add(p)); // one file each: nothing is shared by the browser
      urls[name] = await save(name, own, ids.slice(0, 5).map((id) => ({ id })), `${text}\n[image:${ids[5]}]\n[image:${ids[6]}]`);
    }
    for (const [name, product, p] of [['hd', hdOne, normal], ['hd-heavy', hdHeavyOne, heavy]]) {
      if (!PAGES.includes(name)) continue;
      // staging has no photo bucket: the HD photo is kept in the database, as in the demo shop
      await db.query('UPDATE products SET photo = $2 WHERE id = $1', [product.id, p.thumb]);
      await db.query(
        `INSERT INTO product_photos (shop_id, product_id, variant_id, kind, store, key, data, w, h, bytes, thumb, position)
         SELECT shop_id, id, NULL, 'photo', 'local', NULL, $2, 1600, 2000, $3, $4, 0 FROM products WHERE id = $1`,
        [product.id, p.hd, Math.floor(p.hd.length * 0.75), p.thumb],
      );
      urls[name] = await save(name, product, [], text);
    }
    if (PAGES.includes('product')) {
      await db.query('UPDATE products SET photo = $2 WHERE id = $1', [smallOne.id, heavy.heaviest]);
      urls.product = await save('product', smallOne, [], text);
    }
    if (PAGES.includes('text')) urls.text = await save('text', own, [], text);
  } finally {
    await db.end();
  }
  return { urls, sizes: { normal: normal.e.info.bytes, heavy: heavy.e.info.bytes } };
}

// ---------------------------------------------------------------- one visit
async function visit(browser, url, netName, withPhoto) {
  const ctx = await browser.newContext(PHONE);
  try {
    const page = await ctx.newPage();
    await page.addInitScript(() => {
      window.__m = { lcp: null, cls: 0 };
      new PerformanceObserver((l) => { for (const e of l.getEntries()) window.__m.lcp = { at: e.startTime, what: e.element?.tagName ?? '', id: e.element?.id ?? '', url: e.url }; }).observe({ type: 'largest-contentful-paint', buffered: true });
      new PerformanceObserver((l) => { for (const e of l.getEntries()) if (!e.hadRecentInput) window.__m.cls += e.value; }).observe({ type: 'layout-shift', buffered: true });
    });
    const meter = await slowDown(page, NETWORKS[netName], CPU);
    const answer = await page.goto(url, { waitUntil: 'load', timeout: 60_000 });
    if (answer.status() !== 200) throw new Error(`${url} answered ${answer.status()}`);
    await page.waitForLoadState('networkidle', { timeout: 60_000 });
    await page.waitForTimeout(300);
    const m = await page.evaluate(() => {
      const nav = performance.getEntriesByType('navigation')[0];
      const mi = document.getElementById('mi');
      const main = mi?.currentSrc ? performance.getEntriesByName(mi.currentSrc)[0] : null;
      return {
        ...window.__m, shown: !!document.getElementById('f'), drawn: mi?.tagName === 'IMG' && mi.complete && mi.naturalWidth > 0,
        fcp: performance.getEntriesByName('first-contentful-paint')[0]?.startTime ?? null,
        ttfb: nav.responseStart, htmlEnd: nav.responseEnd, htmlKB: nav.encodedBodySize / 1024,
        photo: main ? { file: main.name.split('/').slice(-3).join('/'), start: main.startTime, end: main.responseEnd, KB: main.encodedBodySize / 1024 } : null,
        beforePhoto: main ? performance.getEntriesByType('resource').filter((r) => r !== main && r.startTime < main.responseEnd).map((r) => r.name.split('/').slice(-2).join('/')) : [],
      };
    });
    // a page that did not really show must stop the measure, not give a quick time
    if (!m.shown || !m.lcp || (withPhoto && (!m.drawn || m.lcp.id !== 'mi'))) throw new Error(`${url}: the page or its photo did not show (${JSON.stringify(m).slice(0, 300)})`);
    return { ...m, totalKB: meter.take() / 1024 };
  } finally {
    await ctx.close();
  }
}

// ---------------------------------------------------------------- all of it
if (!(await fetch(`${SITE}/api/health`).catch(() => null))?.ok) { console.error('staging is not running: bash scripts/staging-local.sh --keep'); process.exit(2); }
// nothing but this PC can be reached from the browser
const browser = await chromium.launch({ executablePath: chromePath(), headless: true, args: ['--host-resolver-rules=MAP * ~NOTFOUND , EXCLUDE localhost'] });
const results = [];
let sizes;
try {
  const made = await makePages(browser);
  sizes = made.sizes;
  console.log(`made-up photos, KB at 480 / 720 / 960 px wide: ${Object.entries(sizes).map(([k, b]) => `${k} ${[b.w480, b.w720, b.w960].map((x) => Math.round(x / 1024)).join(' / ')}`).join(' · ')}`);
  // the first visit of each page, apart: the server makes a product's HD copies then, and keeps them
  for (const p of PAGES) {
    const first = await visit(browser, made.urls[p], NETS[0], p !== 'text');
    results.push({ net: NETS[0], page: p, run: 0, ...first });
  }
  for (const n of NETS) for (let i = 1; i <= RUNS; i++) for (const p of PAGES) results.push({ net: n, page: p, run: i, ...(await visit(browser, made.urls[p], n, p !== 'text')) });
} finally {
  await browser.close();
}

const s = (ms) => (ms / 1000).toFixed(2);
console.log(`\nCPU ×${CPU} slower, ${RUNS} runs each, median (lowest – highest); the first visit after the page was made is apart\n`);
console.log('| Connection | Page | Main photo shown (LCP) | First thing drawn (FCP) | Server answers (TTFB) | Page KB | Main photo KB | Other photos asked before it was there | All KB | First visit LCP |');
console.log('|---|---|---|---|---|---|---|---|---|---|');
let slow = 0;
for (const n of NETS) for (const p of PAGES) {
  const mine = results.filter((r) => r.net === n && r.page === p && r.run > 0);
  const m = (f) => med(mine.map(f));
  const lcp = mine.map((r) => r.lcp.at);
  if (med(lcp) >= TARGET) slow++;
  const first = results.find((r) => r.net === n && r.page === p && r.run === 0);
  console.log(`| ${n} | ${p} | **${s(med(lcp))} s** (${s(Math.min(...lcp))} – ${s(Math.max(...lcp))}) ${mine[0].lcp.what.toLowerCase()}${mine[0].lcp.id ? `#${mine[0].lcp.id}` : ''} | ${s(m((r) => r.fcp))} s | ${s(m((r) => r.ttfb))} s | ${m((r) => r.htmlKB).toFixed(1)} | ${mine[0].photo ? `${Math.round(m((r) => r.photo.KB))} (${mine[0].photo.file.split('/').pop()})` : '—'} | ${m((r) => r.beforePhoto.filter((x) => /\.(webp|jpg)$/.test(x)).length)} | ${Math.round(m((r) => r.totalKB))} | ${first ? `${s(first.lcp.at)} s` : '—'} |`);
}
console.log(`\n${slow ? `${slow} line(s) at 2.5 s or more` : 'every line under 2.5 s'}. Opening the connection (name, TCP, TLS) is not in these times: Chrome's throttling adds one delay per request only.`);
mkdirSync(join(ROOT, '.staging'), { recursive: true });
const out = join(ROOT, '.staging', `landing-${new Date().toISOString().replace(/[:.]/g, '-')}.json`);
writeFileSync(out, JSON.stringify({ at: new Date().toISOString(), cpu: CPU, runs: RUNS, networks: Object.fromEntries(NETS.map((n) => [n, NETWORKS[n]])), pc: `${os.cpus()[0]?.model} · ${os.cpus().length} threads`, sizes, results }, null, 2));
console.log(`raw results: ${out}`);
