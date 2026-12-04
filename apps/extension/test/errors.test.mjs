// Pilotix extension: its own errors to Pilotix's Doctor (errors.js, S-15e3). Run: node apps/extension/test/errors.test.mjs
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

await import('../errors.js');
const k = globalThis.pilotixErrorKit;
const base = 'chrome-extension://abcdefghijklmnopabcdefghijklmnop/';

test('the place in the extension: the first line of the stack that is ours, else the error file', () => {
  const stack = `TypeError: x is null\n    at f (https://web.whatsapp.com/app.js:1:2)\n    at g (${base}wa-card.js:120:15)\n    at h (${base}card.js:3:4)`;
  assert.equal(k.place(base, stack, '', 0, 0), 'wa-card.js:120:15');
  assert.equal(k.place(base, '', `${base}popup.js?x=1`, 12, 3), 'popup.js:12:3');
  assert.equal(k.place(base, 'at https://web.whatsapp.com/app.js:1:2', 'https://web.whatsapp.com/app.js', 1, 2), '');
});

test('only the extension’s own errors: the site’s own scripts never', () => {
  assert.equal(k.ours(base, '', `${base}zr.js`), true);
  assert.equal(k.ours(base, `at g (${base}zr.js:1:1)`, 'https://app.zrexpress.app/main.js'), true);
  assert.equal(k.ours(base, 'at g (https://app.zrexpress.app/main.js:1:1)', 'https://app.zrexpress.app/main.js'), false);
  assert.equal(k.ours('chrome-extension://otherotherotherotherotherotherot/', `at g (${base}zr.js:1:1)`, ''), false, 'another extension');
});

test('the sentence: one line, no address, short, with its place', () => {
  assert.equal(k.sentence(base, `Failed at ${base}zr.js and https://app.zrexpress.app/x?phone=0555\n next`, 'zr.js:1:2'), 'Failed at zr.js and … next — zr.js:1:2');
  assert.equal(k.sentence(base, 'x'.repeat(500), '').length, 200);
  assert.equal(k.sentence(base, '  ', 'a.js:1:1'), '');
});

test('not a bug of the extension: an old copy after an update, a closed tab', () => {
  assert.ok(k.noise('Error: Extension context invalidated.'));
  assert.ok(k.noise('Could not establish connection. Receiving end does not exist.'));
  assert.ok(!k.noise('TypeError: x is null'));
});

test('the piece comes from where the script runs', () => {
  assert.equal(k.pieceOf('', true), 'worker');
  assert.equal(k.pieceOf(`${base}popup.html`, false), 'popup');
  assert.equal(k.pieceOf(`${base}card.html?chat=1`, false), 'card');
  assert.equal(k.pieceOf(`${base}adspanel.html`, false), 'adspanel');
  assert.equal(k.pieceOf('https://web.whatsapp.com/', false), 'whatsapp');
  assert.equal(k.pieceOf('https://www.facebook.com/ads/library/?q=x', false), 'library');
  assert.equal(k.pieceOf('https://adsmanager.facebook.com/adsmanager/manage', false), 'adsmanager');
  assert.equal(k.pieceOf('https://business.facebook.com/adsmanager/manage', false), 'adsmanager');
  assert.equal(k.pieceOf('https://app.zrexpress.app/swaps', false), 'zr');
  assert.equal(k.pieceOf('https://pilotix.online/ma-boutique/suivi', false), 'bridge');
  assert.equal(k.pieceOf('https://my-own-pilotix.example/', false), 'bridge');
});

test('the same error told once per 10 minutes, digits blurred', () => {
  assert.equal(k.keyOf({ piece: 'zr', message: 'x at zr.js:12:3' }), k.keyOf({ piece: 'zr', message: 'x at zr.js:99:1' }));
  assert.notEqual(k.keyOf({ piece: 'zr', message: 'x' }), k.keyOf({ piece: 'card', message: 'x' }));
  assert.equal(k.QUIET_MS, 600_000);
});

test('the pieces are shared’s EXT_PIECES (the Doctor refuses another)', () => {
  const ts = readFileSync(new URL('../../../packages/shared/src/doctor.ts', import.meta.url), 'utf8');
  const m = ts.match(/export const EXT_PIECES = \[([^\]]*)\]/);
  assert.ok(m, 'EXT_PIECES in packages/shared/src/doctor.ts');
  assert.deepEqual(k.PIECES, [...m[1].matchAll(/'([a-z-]+)'/g)].map((x) => x[1]));
  for (const u of ['', `${base}popup.html`, `${base}card.html`, `${base}adspanel.html`, 'https://web.whatsapp.com/', 'https://www.facebook.com/ads/library', 'https://adsmanager.facebook.com/', 'https://app.zrexpress.app/', 'https://pilotix.online/'])
    assert.ok(k.PIECES.includes(k.pieceOf(u, u === '')), u);
});

test('loaded first everywhere the extension runs', () => {
  const dir = new URL('../', import.meta.url);
  const m = JSON.parse(readFileSync(new URL('manifest.json', dir), 'utf8'));
  for (const c of m.content_scripts) assert.equal(c.js[0], 'errors.js', c.matches.join());
  assert.match(readFileSync(new URL('background.js', dir), 'utf8'), /^import '\.\/errors\.js';$/m);
  assert.match(readFileSync(new URL('background.js', dir), 'utf8'), /js: \['errors\.js', 'bridge\.js'\]/, 'the bridge on a Pilotix address the user added');
  for (const p of ['popup.html', 'card.html', 'adspanel.html']) {
    const html = readFileSync(new URL(p, dir), 'utf8');
    assert.ok(html.indexOf('src="errors.js"') > 0 && html.indexOf('src="errors.js"') < html.indexOf('type="module"'), `${p}: errors.js before its own script`);
  }
});

// ---------------------------------------------------------------- errors.js running, with a fake Chrome
const ID = 'abcdefghijklmnopabcdefghijklmnop';
function fakeChrome() {
  const store = {};
  const sent = [];
  const chrome = {
    runtime: { id: ID, getManifest: () => ({ version: '2.6.0' }), sendMessage: (m, cb) => (sent.push(m), cb?.()), lastError: undefined },
    // a slow storage, like Chrome's: a read and a write each wait a turn
    storage: {
      session: {
        get: async (k) => (await new Promise((r) => setTimeout(r, 2)), { [k]: store[k] ? structuredClone(store[k]) : undefined }),
        set: async (o) => (await new Promise((r) => setTimeout(r, 2)), Object.assign(store, structuredClone(o))),
      },
    },
  };
  return { chrome, store, sent };
}
function run(where, n) {
  const { chrome, store, sent } = fakeChrome();
  const on = {};
  globalThis.chrome = chrome;
  globalThis.addEventListener = (t, f) => (on[t] = f);
  Object.defineProperty(globalThis, 'location', { value: { href: where }, configurable: true });
  delete globalThis.pilotixErrors;
  return import(`../errors.js?${n}`).then(() => ({ api: globalThis.pilotixErrors, on, store, sent }));
}
const listOf = (store) => store.pilotixErrors ?? [];

test('the worker: two errors at the same moment are both kept; the same one once', async () => {
  const { api, on, store } = await run(`${base.replace('abcdefghijklmnopabcdefghijklmnop', ID)}background.js`, 'w1');
  on.error({ message: 'TypeError: a is null', filename: `chrome-extension://${ID}/background.js`, lineno: 10, colno: 2 });
  on.unhandledrejection({ reason: Object.assign(new Error('b failed'), { stack: `Error: b failed\n    at x (chrome-extension://${ID}/parse.js:5:1)` }) });
  api.take({ message: 'c broke — zr.js:1:1' }, 'https://app.zrexpress.app/swaps');
  api.take({ message: 'c broke — zr.js:1:1' }, 'https://app.zrexpress.app/swaps');
  await api._settled();
  await api._settled();
  assert.deepEqual(listOf(store).map((x) => [x.piece, x.message]), [
    ['worker', 'TypeError: a is null — background.js:10:2'],
    ['worker', 'b failed — parse.js:5:1'],
    ['zr', 'c broke — zr.js:1:1'],
  ]);
});

test('the worker: the piece from where the message comes; steps only from the popup and the Ads Manager panel', async () => {
  const { api, store } = await run(`chrome-extension://${ID}/background.js`, 'w2');
  const steps = [{ text: 'Lire la page', inRow: false }];
  await api.take({ piece: 'popup', message: 'card', steps }, `chrome-extension://${ID}/card.html`);
  await api.take({ message: 'wa', steps }, 'https://web.whatsapp.com/');
  await api.take({ message: 'pop', steps }, `chrome-extension://${ID}/popup.html`);
  await api.take({ message: 'ads', steps: [{ text: 'Ali 0555', inRow: 'yes' }] }, `chrome-extension://${ID}/adspanel.html`);
  const l = listOf(store);
  assert.deepEqual(l.map((x) => [x.piece, x.steps.length]), [['card', 0], ['whatsapp', 0], ['popup', 1], ['adspanel', 1]]);
  assert.deepEqual(l[3].steps[0], { text: 'Ali 0555', inRow: true }, 'a step is « in a line » unless it says false');
});

test('the worker: a page that did not take them (logged out, older page): kept; taken: gone, a newer one stays', async () => {
  const { api, store } = await run(`chrome-extension://${ID}/background.js`, 'w3');
  await api.take({ message: 'one' }, 'https://app.zrexpress.app/');
  let answer = false;
  const got = [];
  api.setDeliver(async (p) => {
    got.push(p);
    if (answer) await api.take({ message: 'two' }, 'https://app.zrexpress.app/'); // arrives while the page sends
    return answer;
  });
  await api._flush();
  assert.equal(listOf(store).length, 1, 'not taken: kept');
  answer = true;
  await api._flush();
  await api._settled();
  assert.deepEqual(listOf(store).map((x) => x.message), ['two'], 'only the ones sent go');
  assert.equal(got[1].version, '2.6.0');
  api.setDeliver(null);
});

test('a script on another site: only the extension’s own errors, once per 10 minutes; no steps', async () => {
  globalThis.document = { addEventListener() {} };
  try {
    const { on, sent } = await run('https://web.whatsapp.com/', 'c1');
    on.error({ message: 'WhatsApp’s own error with Mohamed 0555123456', filename: 'https://web.whatsapp.com/app.js', lineno: 1, colno: 1 });
    on.unhandledrejection({ reason: { message: 'theirs', stack: 'at f (https://web.whatsapp.com/app.js:1:1)' } });
    on.unhandledrejection({ reason: 'a plain string, no stack' });
    on.error({ message: 'Extension context invalidated.', filename: `chrome-extension://${ID}/whatsapp.js` });
    assert.equal(sent.length, 0, 'nothing of the site, nothing from an old copy');
    on.error({ message: 'x is null', filename: `chrome-extension://${ID}/wa-card.js`, lineno: 3, colno: 4 });
    on.error({ message: 'x is null', filename: `chrome-extension://${ID}/wa-card.js`, lineno: 3, colno: 4 });
    assert.equal(sent.length, 1, 'the same error sent once');
    assert.deepEqual([sent[0].kind, sent[0].item.piece, sent[0].item.message, sent[0].item.steps], ['pilotix-error', 'whatsapp', 'x is null — wa-card.js:3:4', []]);
  } finally {
    delete globalThis.document;
  }
});
