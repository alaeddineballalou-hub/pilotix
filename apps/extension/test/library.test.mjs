// Pilotix extension: the bar on Facebook's ad library (library.js), run for real in a headless Google Chrome on a page
// built like the library (its search box and menus, a page's header, the grey grid of ad cards). Pilotix is played by a
// fake worker in the page. Run: node apps/extension/test/library.test.mjs (needs Google Chrome or Chromium: CHROME_PATH,
// else the usual places; skipped without one). PILOTIX_SHOTS=<folder> also saves pictures of the bar.
// The owner, 1 Dec 2026: the bar sat at the top of the page when the page showed one ad; it stayed locked when Pilotix
// was opened after the page; an ad kept on the wrong product could not change product.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, test } from 'node:test';

const here = new URL('..', import.meta.url);
const LIBRARY = readFileSync(new URL('library.js', here), 'utf8');
const ICON = `data:image/png;base64,${readFileSync(new URL('icons/icon32.png', here)).toString('base64')}`;
const SHOTS = process.env.PILOTIX_SHOTS || '';
const CHROME = [process.env.CHROME_PATH, '/usr/bin/google-chrome', '/usr/bin/google-chrome-stable', '/usr/bin/chromium', '/usr/bin/chromium-browser', '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'].find(
  (p) => p && existsSync(p),
);
const skip = CHROME ? false : 'no Google Chrome here (CHROME_PATH)';

// ---------------------------------------------------------------- a tiny Chrome DevTools client
let proc;
let ws;
let dir;
let seq = 0;
const pending = new Map();
const cdp = (method, params = {}, sessionId) =>
  new Promise((res, rej) => {
    const id = ++seq;
    pending.set(id, { res, rej });
    ws.send(JSON.stringify({ id, method, params, ...(sessionId ? { sessionId } : {}) }));
  });

before(async () => {
  if (!CHROME) return;
  dir = mkdtempSync(join(tmpdir(), 'pilotix-library-'));
  const args = ['--headless=new', '--remote-debugging-port=0', `--user-data-dir=${dir}`, '--no-first-run', '--no-default-browser-check', '--disable-gpu', '--hide-scrollbars'];
  // as root, or on a throwaway CI runner (GitHub's Ubuntu may refuse Chrome's own sandbox): the page tested is local
  if (process.getuid?.() === 0 || process.env.CI) args.push('--no-sandbox');
  proc = spawn(CHROME, [...args, 'about:blank'], { stdio: ['ignore', 'ignore', 'pipe'] });
  const url = await new Promise((res, rej) => {
    let out = '';
    const t = setTimeout(() => rej(new Error('Chrome did not start')), 30_000);
    proc.stderr.on('data', (d) => {
      out += d;
      const m = /DevTools listening on (ws:\/\/\S+)/.exec(out);
      if (m) {
        clearTimeout(t);
        res(m[1]);
      }
    });
    proc.on('exit', (c) => rej(new Error(`Chrome stopped (${c})`)));
  });
  ws = new WebSocket(url);
  await new Promise((res, rej) => {
    ws.onopen = res;
    ws.onerror = rej;
  });
  ws.onmessage = (e) => {
    const m = JSON.parse(String(e.data));
    const p = m.id && pending.get(m.id);
    if (!p) return;
    pending.delete(m.id);
    if (m.error) p.rej(new Error(m.error.message));
    else p.res(m.result);
  };
});

after(async () => {
  try {
    ws?.close();
  } catch {
    /* gone */
  }
  // Chrome gone first: its profile folder can then be removed (it still writes there while it stops)
  if (proc && proc.exitCode === null) {
    const gone = new Promise((r) => proc.once('exit', r));
    proc.kill('SIGKILL');
    await Promise.race([gone, wait(5000)]);
  }
  try {
    if (dir) rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  } catch {
    /* a leftover in the system's temporary folder */
  }
});

/** A new tab with the library page; returns evaluate(js) and shot(name) for it. */
async function open(cards, { dark = true } = {}) {
  const { targetId } = await cdp('Target.createTarget', { url: 'about:blank' });
  const { sessionId } = await cdp('Target.attachToTarget', { targetId, flatten: true });
  const s = (m, p) => cdp(m, p, sessionId);
  await s('Page.enable');
  await s('Runtime.enable');
  await s('Emulation.setDeviceMetricsOverride', { width: 1100, height: 900, deviceScaleFactor: 1, mobile: false });
  await s('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: dark ? 'dark' : 'light' }] });
  const { frameTree } = await s('Page.getFrameTree');
  await s('Page.setDocumentContent', { frameId: frameTree.frame.id, html: pageHtml(cards) });
  const evaluate = async (js) => {
    const r = await s('Runtime.evaluate', { expression: js, awaitPromise: true, returnByValue: true });
    if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description || r.exceptionDetails.text);
    return r.result.value;
  };
  const shot = async (name, selector) => {
    if (!SHOTS) return;
    const box = await evaluate(`(() => { const r = document.querySelector(${JSON.stringify(selector)}).getBoundingClientRect(); return { x: r.x, y: r.y, width: r.width, height: r.height }; })()`);
    const pad = 12;
    const clip = { x: Math.max(0, box.x - pad), y: Math.max(0, box.y - pad), width: box.width + 2 * pad, height: box.height + 2 * pad, scale: 2 };
    const { data } = await s('Page.captureScreenshot', { format: 'png', clip, captureBeyondViewport: true });
    mkdirSync(SHOTS, { recursive: true });
    writeFileSync(join(SHOTS, `${name}.png`), Buffer.from(data, 'base64'));
  };
  const close = () => cdp('Target.closeTarget', { targetId });
  return { evaluate, shot, close };
}

/** The fake Pilotix (the worker and the open Pilotix tab), then library.js itself. */
const start = (state) => `
(() => {
  window.__state = ${JSON.stringify(state)};
  window.__sent = [];
  window.__vis = 'visible';
  Object.defineProperty(document, 'visibilityState', { get: () => window.__vis, configurable: true });
  // the bar's shadow root is closed for Facebook's page: open here, so the test can read it
  const attach = Element.prototype.attachShadow;
  Element.prototype.attachShadow = function (init) { return attach.call(this, { ...init, mode: 'open' }); };
  const answer = (msg) => {
    const st = window.__state;
    if (!st.open) return { ok: false, message: 'Ouvrez Pilotix dans ce Chrome (et connectez-vous), puis réessayez.' };
    if (msg.kind === 'pilotix' && msg.name === 'spy.libraryInfo')
      return { ok: true, out: { products: st.products, tags: [], ads: st.ads.filter((a) => msg.input.adIds.includes(a.adId)), followed: st.followed } };
    if (msg.kind === 'library-save') {
      window.__sent.push(msg);
      return { ok: true, out: { gkey: 'g' + msg.adId, pageKey: 'p-offres', tag: msg.tag, tagBy: msg.tag ? 'person' : null, followed: !!st.followed.length, moved: !!msg.fromProductId } };
    }
    return { ok: false, message: 'Action refusée.' };
  };
  const fake = {
    runtime: { id: 'pilotix-test', lastError: undefined, getURL: () => ${JSON.stringify(ICON)}, sendMessage: (msg, cb) => setTimeout(() => cb(answer(msg)), 5) },
    storage: { local: { get: async () => ({}), set: async () => {} } },
  };
  Object.defineProperty(window, 'chrome', { value: fake, configurable: true, writable: true });
})();
${LIBRARY}
`;

const wait = (ms) => new Promise((r) => setTimeout(r, ms));
/** what the bar of each card shows: where it sits and its buttons */
const BARS = `[...document.querySelectorAll('.pilotix-library-bar')].map((h) => {
  const r = h.shadowRoot;
  const btn = (b) => ({ text: b.textContent, on: b.classList.contains('on'), disabled: b.disabled, hidden: b.hidden });
  return {
    card: h.parentElement.dataset.card || null,
    inCell: !!h.closest('[data-cell]'),
    product: r.querySelector('select').value,
    productDisabled: r.querySelector('select').disabled,
    tags: [...r.querySelectorAll('.tags button')].map(btn),
    follow: btn(r.querySelector('.follow')),
    retry: btn(r.querySelector('.retry')),
    msg: r.querySelector('.msg').textContent,
  };
})`;
async function bars(t, n, ms = 4000) {
  for (let i = 0; i < ms / 100; i++) {
    const b = await t.evaluate(BARS);
    if (b.length === n) return b;
    await wait(100);
  }
  return t.evaluate(BARS);
}

const PRODUCTS = [
  { id: 11, name: 'Pouf bébé ourson' },
  { id: 12, name: 'Poussette double sens' },
];

test('a page with one ad: the bar sits on the ad’s card, not at the top of the page', { skip }, async () => {
  const t = await open(['297577669204864']);
  await t.evaluate(start({ open: true, products: PRODUCTS, ads: [], followed: [] }));
  await bars(t, 1);
  await wait(250); // Pilotix's answer
  const [b] = await t.evaluate(BARS);
  assert.equal(b.card, '297577669204864', 'inside the ad’s card');
  assert.equal(b.inCell, true);
  assert.equal(await t.evaluate(`document.querySelector('#app').firstElementChild.classList.contains('pilotix-library-bar')`), false, 'not at the top of the page');
  assert.equal(b.product, '11');
  assert.deepEqual(
    b.tags.map((x) => x.disabled),
    [false, false, false],
  );
  await t.shot('1-bar-on-the-ad', '[data-cell]');
  await t.close();
});

test('a page with several ads: one bar on each card', { skip }, async () => {
  const t = await open(['880000001', '880000002', '880000003']);
  await t.evaluate(start({ open: true, products: PRODUCTS, ads: [], followed: [] }));
  const b = await bars(t, 3);
  assert.deepEqual(
    b.map((x) => x.card),
    ['880000001', '880000002', '880000003'],
  );
  await t.close();
});

test('Pilotix opened after the page: the bar asks again by itself (back into view, « Réessayer », a few seconds)', { skip }, async () => {
  const t = await open(['297577669204864']);
  await t.evaluate(start({ open: false, products: PRODUCTS, ads: [], followed: [] }));
  let [b] = await bars(t, 1);
  await wait(200);
  [b] = await t.evaluate(BARS);
  assert.match(b.msg, /Ouvrez Pilotix/);
  assert.equal(b.retry.hidden, false, '« Réessayer » shows');
  assert.ok(b.tags.every((x) => x.disabled));
  await t.shot('2-locked-with-retry', '[data-cell]');
  // the person opens Pilotix in another tab, then comes back to this one
  await t.evaluate(`window.__state.open = true; window.__vis = 'hidden'; document.dispatchEvent(new Event('visibilitychange'));`);
  await t.evaluate(`window.__vis = 'visible'; document.dispatchEvent(new Event('visibilitychange'));`);
  await wait(300);
  [b] = await t.evaluate(BARS);
  assert.equal(b.msg, '');
  assert.equal(b.retry.hidden, true);
  assert.ok(b.tags.every((x) => !x.disabled), 'unlocked without reloading the page');
  await t.close();

  // « Réessayer »
  const t2 = await open(['297577669204864']);
  await t2.evaluate(start({ open: false, products: PRODUCTS, ads: [], followed: [] }));
  await bars(t2, 1);
  await wait(200);
  await t2.evaluate(`window.__state.open = true; document.querySelector('.pilotix-library-bar').shadowRoot.querySelector('.retry').click();`);
  await wait(300);
  [b] = await t2.evaluate(BARS);
  assert.ok(b.tags.every((x) => !x.disabled));
  await t2.close();

  // the tab stays in view: asked again after a few seconds
  const t3 = await open(['297577669204864']);
  await t3.evaluate(start({ open: false, products: PRODUCTS, ads: [], followed: [] }));
  await bars(t3, 1);
  await wait(200);
  await t3.evaluate(`window.__state.open = true;`);
  await wait(3600);
  [b] = await t3.evaluate(BARS);
  assert.ok(b.tags.every((x) => !x.disabled));
  await t3.close();
});

test('an ad kept on the wrong product: its menu changes product, then a tag moves it', { skip }, async () => {
  const t = await open(['297577669204864']);
  const kept = { adId: '297577669204864', productId: 11, product: 'Pouf bébé ourson', gkey: 'g1', pageKey: 'p-offres', tag: 'like', tagBy: 'person' };
  await t.evaluate(start({ open: true, products: PRODUCTS, ads: [kept], followed: [{ key: 'p-offres', name: 'Offres Privilège' }] }));
  let [b] = await bars(t, 1);
  await wait(200);
  [b] = await t.evaluate(BARS);
  assert.equal(b.product, '11');
  assert.equal(b.productDisabled, false, 'the menu is open on an ad already kept');
  assert.equal(b.tags.find((x) => x.on)?.text, 'Ressemble');
  assert.match(b.msg, /Dans AI Spy · Pouf bébé ourson/);
  // the right product in the menu: nothing saved yet, a tag to choose
  await t.evaluate(`(() => { const s = document.querySelector('.pilotix-library-bar').shadowRoot.querySelector('select'); s.value = '12'; s.dispatchEvent(new Event('change')); })()`);
  [b] = await t.evaluate(BARS);
  assert.equal(b.product, '12');
  assert.ok(b.tags.every((x) => !x.on && !x.disabled));
  assert.equal(b.follow.disabled, true, 'a tag first');
  assert.match(b.msg, /passe de « Pouf bébé ourson » à « Poussette double sens »/);
  assert.equal(await t.evaluate('window.__sent.length'), 0);
  await t.shot('3-change-product', '[data-cell]');
  // Identique: saved on the new product, leaving the old one
  await t.evaluate(`[...document.querySelector('.pilotix-library-bar').shadowRoot.querySelectorAll('.tags button')].find((x) => x.textContent === 'Identique').click()`);
  await wait(300);
  const sent = await t.evaluate('window.__sent');
  assert.deepEqual(
    sent.map((m) => [m.adId, m.productId, m.fromProductId, m.tag]),
    [['297577669204864', 12, 11, 'same']],
  );
  [b] = await t.evaluate(BARS);
  assert.equal(b.product, '12');
  assert.equal(b.tags.find((x) => x.on)?.text, 'Identique');
  assert.match(b.msg, /Déplacée sur « Poussette double sens »/);
  await t.shot('4-moved', '[data-cell]');
  // back to its own product in the menu: nothing to move
  await t.evaluate(`(() => { const s = document.querySelector('.pilotix-library-bar').shadowRoot.querySelector('select'); s.value = '12'; s.dispatchEvent(new Event('change')); })()`);
  [b] = await t.evaluate(BARS);
  assert.equal(b.follow.disabled, false);
  await t.close();
});

// ---------------------------------------------------------------- a page built like Facebook's ad library
function pageHtml(ids) {
  const card = (id) => `
  <div class="cell" data-cell>
    <div class="card" data-card="${id}">
      <span class="badge">● Active</span>
      <div class="meta">Library ID: ${id}</div>
      <div class="meta">Started running on 22 Nov 2026</div>
      <div class="meta">Platforms ⓕ ⓘ</div>
      <div class="btn" role="button">See ad details</div>
      <hr>
      <div class="adpage"><span class="av2">Offres</span><div><a href="https://www.facebook.com/offresprivilege.test">Offres Privilège</a><div class="sp">Sponsored</div></div></div>
      <div class="creative">عربة أطفال باتجاهين 🎀
✅ 3 وضعيات: جلوس، نوم، اتكاء
✅ خفيفة وسهلة الطي</div>
      <div class="media">▶</div>
    </div>
  </div>`;
  return `<!doctype html><html><head><meta charset="utf-8"><style>
  body { margin: 0; font: 14px/1.35 system-ui, 'Segoe UI', Roboto, Arial, sans-serif; color: #1c2b33; background: #fff; }
  .top { display: flex; align-items: center; justify-content: space-between; padding: 14px 32px; border-bottom: 1px solid #e4e6eb; }
  .logo { font-weight: 700; font-size: 22px; color: #0866ff; }
  .search { display: flex; gap: 8px; padding: 12px 32px; border-bottom: 1px solid #e4e6eb; }
  .sel { border: 1px solid #ccd0d5; border-radius: 6px; padding: 7px 12px; }
  .search input, .tools input { flex: 1; border: 1px solid #ccd0d5; border-radius: 6px; padding: 7px 12px; font: inherit; }
  .pagehead { display: flex; align-items: center; gap: 14px; padding: 18px 32px; font-size: 20px; }
  .pagehead a { color: inherit; text-decoration: none; font-weight: 700; }
  .av, .av2 { display: grid; place-items: center; border-radius: 50%; border: 1px solid #e4e6eb; color: #e0245e; font-weight: 700; font-style: italic; }
  .av { width: 64px; height: 64px; font-size: 13px; }
  .av2 { width: 32px; height: 32px; font-size: 8px; }
  .toolsarea .count { padding: 0 32px; font-weight: 700; }
  .tools { display: flex; justify-content: flex-end; gap: 8px; padding: 8px 32px 16px; }
  .tools input { flex: 0 0 220px; }
  .results { background: #f0f2f5; padding: 24px 32px; min-height: 520px; }
  .grid { display: grid; grid-template-columns: repeat(auto-fill, 336px); gap: 16px; }
  .card { background: #fff; border: 1px solid #dadde1; border-radius: 8px; padding: 14px 16px; font-size: 13px; }
  .badge { display: inline-block; background: #e6f4ea; color: #1e7c3a; font-weight: 600; border-radius: 999px; padding: 2px 8px; font-size: 12px; margin-bottom: 6px; }
  .meta { margin: 3px 0; }
  .btn { text-align: center; background: #e4e6eb; border-radius: 6px; padding: 8px; margin: 10px 0; font-weight: 600; }
  hr { border: 0; border-top: 1px solid #dadde1; margin: 12px 0; }
  .adpage { display: flex; gap: 8px; align-items: center; }
  .adpage a { font-weight: 700; color: #1c2b33; text-decoration: none; }
  .sp { color: #65676b; font-size: 12px; }
  .creative { margin-top: 8px; direction: rtl; text-align: right; white-space: pre-wrap; }
  .media { margin-top: 10px; height: 150px; border-radius: 6px; background: linear-gradient(135deg, #d9e2f2, #eef0f3); display: grid; place-items: center; color: #8a94a6; font-size: 28px; }
  </style></head><body><div id="app">
  <header class="top"><div class="logo">∞ Meta</div><nav>Ad Library · Ad Library report · Ad Library API</nav></header>
  <div class="search" role="search"><div class="sel" role="combobox">Algeria ▾</div><div class="sel" role="combobox">All ads ▾</div><input type="text" value="Offres Privilège"></div>
  <div class="pagehead"><span class="av">Offres</span><a href="https://www.facebook.com/offresprivilege.test">Offres Privilège</a></div>
  <div class="toolsarea"><div class="count">~${ids.length} result${ids.length > 1 ? 's' : ''}</div>
    <div class="tools"><input type="text" placeholder="Keyword"><span class="sel" role="combobox">Sort by ▾</span></div>
    <div class="results"><div class="grid">${ids.map(card).join('')}</div></div>
  </div></div></body></html>`;
}
