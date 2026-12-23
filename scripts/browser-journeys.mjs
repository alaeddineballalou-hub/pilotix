#!/usr/bin/env node
// Five journeys clicked in a real browser (ledger R-09, ROADMAP Phase 3 item 6), at phone and computer sizes: log in,
// create an order, confirm it, take its product at the depot, plan a call back on a Suivi alert. The critical journeys
// (scripts/critical-journeys.mjs) call the server; these press the real buttons of the built website. LOCAL STAGING OR
// CI ONLY, made-up data, never pilotix.online.
//
//   bash scripts/staging-local.sh --keep                the demo shop, server on :3100
//   (cd apps/web && MSYS_NO_PATHCONV=1 VITE_API_URL=http://pilotix.localhost:3200 VITE_BASE=/ VITE_DEMO=0 npx vite build --outDir ../../.staging/web)
//   node scripts/browser-journeys.mjs                   the 5 journeys × 2 sizes, about 15 s
//   node scripts/browser-journeys.mjs --repeat 10       10 times in a row, stops at the first red one (more than about 15 in
//                                                       10 minutes meets the server's own limit per person: 429)
//   node scripts/browser-journeys.mjs --broken          each journey's button made dead: every journey must turn red
//   … --only <id>                                       one journey
//   … --write                                           write docs/accessibility.md again (never a higher number)
//   bash scripts/staging-local.sh --down                afterwards
//
// Each journey makes its own customer and order first (through the server, as the shop's people), so no run sees another
// one's; then it clicks, and asks both the screen and the server what happened. Nothing is retried: a
// journey that fails once is red. An error of the page itself (an uncaught exception) is red too.
//
// On the way each journey stops at its pages (`see`) and their accessibility is looked at (scripts/a11y.mjs, ledger R-10):
// today's problems are listed in docs/accessibility.md, more than listed on a page is red. --broken also plants one
// problem of each kind in the login page: each must be found.
//
// `button` is the one the journey is about and `says` the step that must then fail: --broken makes that button do
// nothing (its click is swallowed, as when its onClick is lost) and checks the journey goes red at that step, for that
// button. A button moved or renamed → fix the journey, never remove the breakage.
//
// Options (environment): API_PORT (3100), WEB (.staging/web), CHROME (path to Chrome or Edge), HEADED=1 to watch,
// TOGETHER (4: journeys running at the same time). A red journey leaves a picture in .staging/browser-<id>-<size>.png.
import { mkdirSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright-core';
import { judge, look, lookAtDesigns, openDesign, plantedTest, readList, writeList } from './a11y.mjs';
import { checkBuild, chromePath, openWebBox, ORIGIN } from './webbox.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const WEB = resolve(ROOT, process.env.WEB || join('.staging', 'web'));
const API_PORT = Number(process.env.API_PORT || 3100);
const API = `http://127.0.0.1:${API_PORT}/api`; // this computer only, never an address given from outside
const PASS = 'demo-pilotix';
const TOGETHER = Number(process.env.TOGETHER || 4);
const WAIT = 15_000;
const mail = (who) => `${who}@demo.pilotix.dz`;

const SIZES = {
  phone: { viewport: { width: 360, height: 740 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true, userAgent: 'Mozilla/5.0 (Linux; Android 11) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Mobile Safari/537.36' },
  computer: { viewport: { width: 1366, height: 768 } },
};

// ---------------------------------------------------------------- the server, as the shop's people
const tokens = new Map();
async function post(path, body, token) {
  const r = await fetch(`${API}/${path}`, { method: 'POST', headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) }, body: JSON.stringify(body) });
  const text = await r.text();
  if (!r.ok) throw new Error(`${path} answered ${r.status}: ${text.slice(0, 300)}`);
  return JSON.parse(text);
}
async function as(who, name, input = {}) {
  if (!tokens.has(who)) tokens.set(who, post('auth/login', { email: mail(who), password: PASS }).then((r) => r.token));
  return post(`rpc/${name}`, input, await tokens.get(who));
}

let made = Date.now() % 1e8;
/** a new customer for each journey: his name and his phone are nobody else's */
const fresh = () => {
  const n = String((made = (made + 1) % 1e8)).padStart(8, '0');
  return { name: `Essai Client ${n}`, phone: `05${n}` };
};
// The demo shop's products used here. The depot journey picks every piece « à prendre » of a colour, so each size has
// its own colour, and no other journey orders them (one confirmed in the middle would change the number to take).
const ANY = { product: 'Poussette canne pliable', variant: 'Bleu marine' };
const PICK = { phone: { product: 'Couverture bébé coton', variant: 'Rose' }, computer: { product: 'Couverture bébé coton', variant: 'Bleu' } };
let shop;
/** the product as Samira's order form knows it, with 5 more pieces in stock: never short, however often this runs */
async function stocked(what) {
  shop ??= Promise.all([as('samira', 'orders.formData'), as('admin', 'orders.list', { conf: ['confirmed'], follow: ['to_prepare'], pageSize: 1 })]);
  const [form, some] = await shop;
  const p = form.products.find((x) => x.name === what.product);
  const v = p?.variants.find((x) => x.title === what.variant);
  if (!v) throw new Error(`the demo shop has no « ${what.product} ${what.variant} » any more`);
  await as('admin', 'catalog.move', { variantId: v.id, warehouseId: some.rows[0].warehouseId, kind: 'entry', qty: 5, unitCost: 1000 });
  return { productId: p.id, variantId: v.id, price: p.price };
}
/** an order of Samira's, made (and confirmed) through the server */
async function order(x, what, confirm = false) {
  const { productId, variantId } = await stocked(what);
  return as('samira', 'orders.create', { customerName: x.name, phone: x.phone, wilayaId: 16, commune: 'Hydra', address: 'Rue des essais', items: [{ productId, variantId, qty: 1 }], confirm });
}
const orderOf = async (x) => (await as('admin', 'orders.list', { q: x.phone, pageSize: 5 })).rows;

// ---------------------------------------------------------------- the journeys
class Red extends Error {}
/** One step, by name: what fails in it is told with that name. */
async function step(name, fn) {
  try {
    return await fn();
  } catch (e) {
    throw new Red(`${name}: ${String(e?.message ?? e).split('\n').slice(0, 6).join('\n')}`);
  }
}
const must = (ok, what) => { if (!ok) throw new Error(what); };
const saved = (page, name) => page.waitForResponse((r) => r.url().endsWith(`/api/rpc/${name}`) && r.request().method() === 'POST').then(async (r) => must(r.ok(), `${name} answered ${r.status()}: ${(await r.text()).slice(0, 200)}`));
/** presses a button and waits for what it asks the server; a dead button never asks */
const press = (page, button, name) => Promise.all([saved(page, name), button.click()]);

/** the customer looked for in the list's own search box, as an agent does: a list shows one page, and orders of earlier
 *  runs may fill it */
async function find(page, x) {
  await page.getByPlaceholder(/^(Nom, téléphone|Réf., nom du client)/).filter({ visible: true }).first().fill(x.phone);
  const line = page.locator('.pxp-list .pxp-card, table.qtbl tbody tr, .svc-card, tr.clickable').getByText(x.name).first();
  await line.waitFor();
  return line;
}

async function logIn(page, who) {
  await page.goto(`${ORIGIN}/`);
  await page.fill('#login-email', mail(who));
  await page.fill('#login-password', PASS);
  await page.locator('button.pxa-submit').click();
  await page.locator('#login-email').waitFor({ state: 'detached' });
  await page.locator('a[href$="/aide"]').first().waitFor({ state: 'attached' });
}

export const JOURNEYS = [
  {
    id: 'login',
    title: 'Log in',
    button: { css: 'button.pxa-submit' },
    says: 'the form opens the shop',
    async run({ page, see }) {
      await step('the login page shows', async () => {
        await page.goto(`${ORIGIN}/`);
        await page.locator('#login-email').waitFor();
      });
      await see('Connexion', (p) => lookAtDesigns(p, `${ORIGIN}/`));
      await step('the form opens the shop', () => logIn(page, 'samira'));
    },
  },
  {
    id: 'create',
    title: 'Create an order',
    who: 'samira',
    button: { css: '.modal-wrap button, dialog button', text: 'Créer la commande' },
    says: '« Créer la commande » saves it',
    async run({ page, see }) {
      const x = fresh();
      const { price } = await stocked(ANY);
      const form = page.locator('.modal-wrap, dialog[open]').filter({ has: page.locator('.pxo') });
      await step('« Nouvelle commande » opens the form', async () => {
        await page.goto(`${ORIGIN}/ma-boutique/confirmation`);
        await page.getByRole('button', { name: 'Nouvelle commande' }).first().click();
        await form.waitFor();
        // the form puts the cursor in « Nom » a moment after it opens; typing before that (no person can) would land there
        const nom = await form.getByLabel('Nom').first().elementHandle();
        await page.waitForFunction((el) => document.activeElement === el, nom);
      });
      await step('the form is filled', async () => {
        await form.getByLabel('Nom').first().fill(x.name);
        await form.locator('.pxo-ph input').first().fill(x.phone);
        await form.getByLabel('Wilaya').selectOption('16');
        await form.getByLabel('Commune').selectOption('Hydra');
        await form.getByLabel('Adresse').fill('Rue des essais 7');
        await form.locator('.combo input').first().fill(ANY.product);
        await form.locator('.combo-list button', { hasText: ANY.product }).click();
        const variant = form.getByLabel('Variante').first();
        await variant.selectOption(await variant.locator('option', { hasText: ANY.variant }).getAttribute('value'));
      });
      await see('Confirmation › Nouvelle commande', '.modal-wrap, dialog[open]');
      await step('« Créer la commande » saves it', async () => {
        await press(page, form.getByRole('button', { name: 'Créer la commande', exact: true }), 'orders.create');
        await form.waitFor({ state: 'detached' });
      });
      await step('the server has it, once, to call', async () => {
        const rows = await orderOf(x);
        must(rows.length === 1, `${rows.length} orders of ${x.phone}`);
        const o = rows[0];
        const has = [o.confStatus, o.customerName, o.phone, o.wilayaId, o.commune, o.address, o.items.length, o.items[0].name, o.items[0].variantTitle, o.items[0].qty, o.subtotal].join(' | ');
        const typed = ['new', x.name, x.phone, 16, 'Hydra', 'Rue des essais 7', 1, ANY.product, ANY.variant, 1, price].join(' | ');
        must(has === typed, `saved « ${has} », typed « ${typed} »`);
      });
      await step('it shows in « Nouvelles commandes »', () => find(page, x));
    },
  },
  {
    id: 'confirm',
    title: 'Confirm an order',
    who: 'samira',
    button: { css: 'button.qd6-cta' },
    says: '« Confirmer la commande » confirms it',
    async run({ page, see }) {
      const x = fresh();
      const o = await order(x, ANY);
      await step('the order is in the list and opens', async () => {
        await page.goto(`${ORIGIN}/ma-boutique/confirmation/nouvelles`);
        const line = await find(page, x);
        await see('Confirmation › Nouvelles commandes');
        await line.click();
        await page.locator('button.qd6-cta').waitFor();
      });
      await see('Confirmation › une commande ouverte');
      await step('« Confirmer la commande » confirms it', async () => {
        await press(page, page.locator('button.qd6-cta'), 'orders.setConf');
        await page.getByText(`${o.ref} confirmée`).first().waitFor();
      });
      await step('the server sent it to the depot', async () => {
        const n = await as('admin', 'orders.get', { id: o.id });
        must(n.confStatus === 'confirmed' && n.followStatus === 'to_prepare', `${n.confStatus} / ${n.followStatus}`);
      });
    },
  },
  {
    id: 'depot',
    title: 'Dépôt: take the product of an order',
    who: 'karim',
    button: { css: 'button.pxd-ok' },
    says: '« OK » asks once more',
    async run({ page, size, see }) {
      const o = await order(fresh(), PICK[size], true);
      const card = page.locator('.pk-card').filter({ hasText: PICK[size].product }).filter({ has: page.getByText(PICK[size].variant, { exact: true }) });
      await step('the product is « à prendre »', async () => {
        await page.goto(`${ORIGIN}/ma-boutique/depot/preparer`);
        await card.locator('button.pxd-top').click();
        await card.locator('button.pxd-ok').waitFor();
      });
      await see('Dépôt › À préparer');
      const sure = page.locator('.modal-wrap button.btn.ok, dialog[open] button.btn.ok');
      await step('« OK » asks once more', async () => {
        await card.locator('button.pxd-ok').click();
        await sure.waitFor();
      });
      await step('« Oui » takes it', async () => {
        await press(page, sure, 'depot.pick');
        await card.waitFor({ state: 'detached' });
      });
      await step('the server has it picked, waiting for a company', async () => {
        must((await as('admin', 'depot.toAssign')).rows.some((r) => r.id === o.id), `${o.ref} is not in « À attribuer »`);
      });
      await step('the order waits in « À attribuer »', async () => {
        await page.getByRole('tab', { name: 'À attribuer' }).click();
        await page.locator('.as-tbl tbody tr, .pxd-ord').filter({ hasText: o.ref }).first().waitFor();
      });
      await see('Dépôt › À attribuer');
    },
  },
  {
    id: 'suivi',
    title: 'Suivi: a call back planned on an alert',
    who: 'nadia',
    button: { css: '.svc-sheet button.btn.primary' },
    says: '« Rappel » is saved',
    async run({ page, see }) {
      const x = fresh();
      const o = await order(x, ANY, true);
      const ids = [o.id];
      const company = (await as('admin', 'depot.companies')).find((c) => c.kind === 'manual'); // a company without an API: nothing leaves
      await as('admin', 'orders.assignCompany', { ids, companyId: company.id, livreurId: null });
      for (const s of [{ status: 'prepared' }, { status: 'shipped', tracking: `ESSAI-${o.id}` }, { status: 'alert', note: 'Client absent' }]) await as('admin', 'orders.setFollow', { ids, ...s });
      await as('admin', 'suivi.assign', { ids, agentId: (await as('nadia', 'me.get')).profile.id });
      await step('the alert is in the list and opens', async () => {
        await page.goto(`${ORIGIN}/ma-boutique/suivi/alertes`);
        const line = await find(page, x);
        await see('Suivi › Alertes');
        await line.click(); // his name: the middle of the line is another button
        await page.locator('button.svc-stat').first().waitFor();
      });
      await see('Suivi › une alerte ouverte');
      await step('« Changer le statut » › « Rappel » asks when', async () => {
        await page.locator('button.svc-stat').first().click();
        await page.locator('.svc-menu').getByRole('menuitem', { name: /^Rappel/ }).click();
        await page.locator('.svc-sheet input[type="time"]').waitFor();
      });
      await see('Suivi › Rappel', '.svc-sheet');
      // tomorrow in Algiers at 10:35, never the hour the sheet proposes
      const day = new Date(Date.now() + 25 * 3_600_000).toISOString().slice(0, 10);
      await step('the day and the hour are chosen', async () => {
        await page.locator('.svc-sheet input[type="date"]').fill(day);
        await page.locator('.svc-sheet input[type="time"]').fill('10:35');
      });
      await step('« Rappel » is saved', async () => {
        await press(page, page.locator('.svc-sheet button.btn.primary'), 'suivi.callResult');
        await page.locator('.svc-sheet').waitFor({ state: 'detached' });
      });
      await step('the server wrote it on the parcel, still an alert', async () => {
        const events = await as('admin', 'orders.events', { id: o.id });
        const notes = events.filter((e) => e.toValue === 'suivi_rappel').map((e) => e.note);
        const want = `Rappel le ${day.slice(8)}/${day.slice(5, 7)} à 10:35`;
        must(notes.length === 1 && notes[0] === want, `saved « ${notes.join(', ')} », chosen « ${want} »`);
        must((await as('admin', 'orders.get', { id: o.id })).followStatus === 'alert', 'no longer an alert');
      });
      await step('it shows in « En cours »', async () => {
        await page.goto(`${ORIGIN}/ma-boutique/suivi/alertes_encours`);
        await find(page, x);
      });
      await see('Suivi › En cours');
    },
  },
];

// ---------------------------------------------------------------- running them
/** in the page: a click on the button does nothing, and is counted */
function deadButton({ css, text }) {
  window.__dead = 0;
  addEventListener('click', (e) => {
    const b = e.target instanceof Element && e.target.closest(css);
    if (!b || (text && b.textContent.trim() !== text)) return;
    window.__dead++;
    e.preventDefault();
    e.stopImmediatePropagation();
  }, true);
}

const doors = new Map();
/** a person's browser once logged in through the form, shared by his journeys (as a phone keeps its login) */
const door = (browser, who) => {
  if (!doors.has(who)) doors.set(who, (async () => {
    const c = await browser.newContext({ locale: 'fr-FR', timezoneId: 'Africa/Algiers' });
    const p = await c.newPage();
    p.setDefaultTimeout(WAIT);
    await logIn(p, who);
    const s = await c.storageState();
    await c.close();
    return s;
  })());
  return doors.get(who);
};

async function one(browser, j, size, broken) {
  const t0 = performance.now();
  let page, ctx;
  let why = null;
  let dead = 0;
  const errors = [];
  const seen = [];
  try {
    ctx = await browser.newContext({ ...SIZES[size], locale: 'fr-FR', timezoneId: 'Africa/Algiers', storageState: j.who ? await step(`${j.who} logs in`, () => door(browser, j.who)) : undefined });
    if (broken) await ctx.addInitScript(deadButton, j.button);
    page = await ctx.newPage();
    page.setDefaultTimeout(broken ? 8_000 : WAIT);
    page.on('pageerror', (e) => errors.push(e.message));
    // a dead button stops its journey: the accessibility of its pages is looked at in the other runs only
    await j.run({ page, size, see: async (name, how) => { if (!broken) seen.push({ page: name, size, found: await step(`the accessibility of « ${name} »`, () => (typeof how === 'function' ? how(page) : look(page, how))) }); } });
    if (errors.length) why = `the page broke: ${errors[0]}`;
  } catch (e) {
    why = e instanceof Red ? e.message : `could not be prepared: ${e?.message ?? e}`;
    if (errors.length) why += `\nthe page broke: ${errors[0]}`;
    if (page) {
      dead = await page.evaluate(() => window.__dead ?? 0).catch(() => 0);
      if (!broken) await page.screenshot({ path: join(ROOT, '.staging', `browser-${j.id}-${size}.png`) }).catch(() => {});
    }
  } finally {
    await ctx?.close();
  }
  return { id: j.id, size, title: j.title, says: j.says, why, dead, seen, ms: Math.round(performance.now() - t0) };
}

/** every journey at every size, a few at a time */
async function round(browser, list, broken) {
  const todo = list.flatMap((j) => Object.keys(SIZES).map((s) => [j, s]));
  const out = [];
  await Promise.all(Array.from({ length: Math.min(TOGETHER, todo.length) }, async () => {
    for (let t = todo.shift(); t; t = todo.shift()) out.push(await one(browser, t[0], t[1], broken));
  }));
  return out;
}

const annotate = (title, text) => process.env.GITHUB_ACTIONS && console.log(`::error title=${title}::${text.slice(0, 1500).replace(/%/g, '%25').replace(/\r/g, '').replace(/\n/g, '%0A')}`);

async function main(argv) {
  const opt = (n) => (argv.includes(n) ? argv[argv.indexOf(n) + 1] : undefined);
  const list = argv.includes('--only') ? JOURNEYS.filter((j) => j.id === opt('--only')) : JOURNEYS;
  if (!list.length) throw new Error(`no journey « ${opt('--only')} »: ${JOURNEYS.map((j) => j.id).join(', ')}`);
  const broken = argv.includes('--broken');
  const repeat = argv.includes('--repeat') ? Number(opt('--repeat')) : 1;
  if (!(Number.isInteger(repeat) && repeat >= 1)) throw new Error('--repeat <n>: a whole number');
  if (argv.includes('--write') && (list !== JOURNEYS || broken || repeat > 1)) throw new Error('--write goes with a full run alone: it writes every page');
  checkBuild(WEB);
  mkdirSync(join(ROOT, '.staging'), { recursive: true });
  const box = await openWebBox({ web: WEB, apiPort: API_PORT });
  const browser = await chromium.launch({ executablePath: chromePath(), headless: process.env.HEADED !== '1', args: ['--host-resolver-rules=MAP pilotix.localhost 127.0.0.1'] });
  let bad = 0;
  try {
    for (let n = 1; n <= repeat && !bad; n++) {
      const t0 = performance.now();
      const done = await round(browser, list, broken);
      for (const r of done) {
        // broken on purpose: green is the failure, and red must be at its own step, its button pressed and dead
        const wrong = !broken ? r.why : !r.why ? 'its button is dead and it stayed green' : !r.why.startsWith(`${r.says}:`) ? `red, but not at « ${r.says} »: ${r.why}` : !r.dead ? 'its button was never pressed' : null;
        if (wrong) bad++;
        if (wrong || repeat === 1) console.log(`${wrong ? '✗' : '✓'} ${r.id} · ${r.size} — ${r.title}${broken && !wrong ? ' (dead button: red, as it must)' : ''} (${(r.ms / 1000).toFixed(1)} s)`);
        if (wrong) {
          console.log(wrong.split('\n').map((l) => `    ${l}`).join('\n'));
          annotate(`Browser journey ${broken ? 'not caught' : 'broken'}: ${r.id} (${r.size})`, `${r.title}\n${wrong}`);
        }
      }
      // the accessibility of the pages they opened (scripts/a11y.mjs): looked at once every journey is green
      if (!broken && !bad) {
        const seen = done.flatMap((r) => r.seen);
        if (argv.includes('--write')) writeList(seen);
        const { up, down } = judge(readList(), seen, list === JOURNEYS);
        for (const l of up) {
          bad++;
          console.log(`✗ accessibility — ${l}`);
          annotate('Accessibility: more problems than docs/accessibility.md lists', l);
        }
        if (repeat === 1 && !up.length) console.log(`✓ accessibility: ${seen.reduce((n, s) => n + s.found.reduce((m, f) => m + f.n, 0), 0)} problems on ${seen.length} pages, none new (docs/accessibility.md)`);
        if (repeat === 1) for (const l of down) console.log(`  fewer now, write the list again (--write) — ${l}`);
      }
      if (repeat > 1) console.log(`run ${n} of ${repeat}: ${bad ? 'RED' : `${done.length} green`} (${((performance.now() - t0) / 1000).toFixed(1)} s)`);
    }
    if (broken && list.some((j) => j.id === 'login')) {
      const ctx = await browser.newContext({ ...SIZES.phone, locale: 'fr-FR' });
      const page = await ctx.newPage();
      page.setDefaultTimeout(WAIT);
      await openDesign(page, `${ORIGIN}/`, 1);
      const wrong = await plantedTest(page, 'Connexion', 'phone');
      if (wrong) bad++;
      console.log(wrong ? `✗ accessibility — ${wrong}` : '✓ accessibility: each problem planted in the page is found and turns it red');
      if (wrong) annotate('Accessibility check: a planted problem was missed', wrong);
    }
  } finally {
    await browser.close();
    box.stop();
  }
  const total = list.length * Object.keys(SIZES).length;
  console.log(bad ? `\nbrowser journeys: ${bad} wrong (${total} journeys and the accessibility of their pages)` : `\nbrowser journeys: ${broken ? `all ${total} turn red when their button is dead` : `all ${total} pass${repeat > 1 ? `, ${repeat} runs in a row` : ''}`}`);
  process.exitCode = bad ? 1 : 0;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === resolve(process.argv[1])) {
  main(process.argv.slice(2)).catch((e) => {
    console.error(e.message);
    process.exitCode = 1;
    // everything is closed and said: leave now, whatever Chrome or a socket still holds (a step of CI must never hang)
  }).finally(() => process.stdout.write('', () => process.exit()));
}
