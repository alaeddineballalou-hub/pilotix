// Pilotix app: its own pages' errors for the Doctor (www/errors.js, S-15e4) and its Android pieces pinned to the shared
// list. Run: node mobile/test/errors.test.mjs (also run by scripts/errorhistory-test.mjs).
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = join(HERE, '..', '..');
const SRC = readFileSync(join(HERE, '..', 'www', 'errors.js'), 'utf8');
const APP = 'https://localhost/';

class FakeErrorEvent {
  constructor(o) { Object.assign(this, o); }
}

/** One page of the app: errors.js run in a fake window; `plugin`: the AppErrors plugin's answer to keep (or none). */
function page({ kind = 'start', storage = new Map(), plugin = null } = {}) {
  const on = {};
  const given = [];
  const win = {
    PILOTIX_PAGE: kind,
    localStorage: { getItem: (k) => (storage.has(k) ? storage.get(k) : null), setItem: (k, v) => storage.set(k, String(v)) },
    addEventListener: (t, f) => { on[t] = f; },
    ErrorEvent: FakeErrorEvent,
  };
  if (plugin)
    win.Capacitor = {
      PluginHeaders: [{ name: 'AppUpdate' }, { name: 'AppErrors' }],
      nativePromise: (p, m, o) => { given.push({ p, m, o }); return plugin(); },
    };
  win.window = win;
  vm.runInNewContext(SRC, win);
  const kit = win.PILOTIX_APP_ERRORS;
  const error = (message, filename, lineno, colno, stack) => on.error(new FakeErrorEvent({ message, filename, lineno, colno, error: stack ? { stack } : undefined }));
  const plain = (x) => JSON.parse(JSON.stringify(x)); // values from the page's own realm
  return { kit, on, given, storage, error, kept: () => plain(kit.read()), plainGiven: () => plain(given) };
}
const tick = () => new Promise((r) => setTimeout(r, 0));

test('an error of the app’s own page is kept with its file and line', () => {
  const p = page();
  p.error('TypeError: x is null', `${APP}door.js?v=1`, 12, 3);
  assert.deepEqual(p.kept().map((e) => [e.piece, e.message]), [['start', 'TypeError: x is null — door.js:12:3']]);
});

test('the place from the stack: the first line that is the app’s own', () => {
  const p = page();
  p.error('boom', `${APP}splash.js`, 1, 1, `Error: boom\n    at f (https://pilotix.online/assets/x.js:1:2)\n    at g (${APP}splash.js:40:7)`);
  assert.equal(p.kept()[0].message, 'boom — splash.js:40:7');
  assert.equal(p.kit.fromStack('at capacitor://localhost/door.js:5:6'), 'door.js:5:6');
});

test('never a site’s error, a picture that did not load, or « Script error. »', () => {
  const p = page();
  p.error('x', 'https://pilotix.online/assets/index.js', 1, 1);
  p.error('Script error.', `${APP}door.js`, 0, 0);
  p.on.error({ message: 'img', target: {} }); // not an ErrorEvent: a resource
  p.on.unhandledrejection({ reason: { message: 'from a site', stack: 'at https://pilotix.online/a.js:1:1' } });
  p.on.unhandledrejection({ reason: 'no stack' });
  assert.equal(p.kept().length, 0);
  assert.equal(p.kit.ours('https://localhost.evil.com/x.js'), false);
});

test('a refusal from the app’s own code is kept', () => {
  const p = page();
  p.on.unhandledrejection({ reason: { message: 'fetch broke', stack: `Error: fetch broke\n at probe (${APP}door.js:99:1)` } });
  assert.equal(p.kept()[0].message, 'fetch broke — door.js:99:1');
});

test('the same error once per 10 minutes, at most 10 kept, one line, short', () => {
  const p = page();
  p.error('same', `${APP}door.js`, 1, 1);
  p.error('same', `${APP}door.js`, 1, 1);
  assert.equal(p.kept().length, 1);
  for (let i = 0; i < 15; i++) p.error(`e${i}`, `${APP}door.js`, i + 2, 1);
  assert.equal(p.kept().length, 10);
  const q = page();
  q.error(`a\n  b ${'x'.repeat(400)}`, `${APP}door.js`, 1, 1);
  assert.ok(q.kept()[0].message.startsWith('a b x') && q.kept()[0].message.length <= 270);
});

test('the start page hands them to the app, and forgets them only once the app kept them', async () => {
  const storage = new Map();
  const off = page({ kind: 'error', storage });
  off.error('offline broke', `${APP}door.js`, 7, 1);
  assert.equal(off.kept()[0].piece, 'offline', 'the offline page keeps its own piece');
  // the app refuses (or is busy): kept
  const bad = page({ storage, plugin: () => Promise.reject(new Error('no')) });
  await tick();
  assert.equal(bad.kept().length, 1);
  assert.equal(bad.given[0]?.m, 'keep');
  // the next start: handed, then forgotten
  const ok = page({ storage, plugin: () => Promise.resolve() });
  await tick();
  assert.deepEqual(ok.plainGiven()[0].o, { items: [{ piece: 'offline', message: 'offline broke — door.js:7:1' }] });
  assert.equal(ok.kept().length, 0);
});

test('at most 3 handed a time; the others stay for the next hand', async () => {
  const storage = new Map();
  const p = page({ storage });
  for (let i = 0; i < 5; i++) p.error(`e${i}`, `${APP}door.js`, i + 1, 1);
  const ok = page({ storage, plugin: () => Promise.resolve() });
  await tick();
  assert.equal(ok.plainGiven()[0].o.items.length, 3);
  assert.deepEqual(ok.kept().map((e) => e.message.split(' ')[0]), ['e3', 'e4']);
});

test('an app without the AppErrors plugin: nothing handed, all kept', async () => {
  const storage = new Map();
  const p = page({ storage });
  p.error('x', `${APP}door.js`, 1, 1);
  assert.equal(p.kept().length, 1);
});

test('the pieces are the shared list (Android code, the pages, @pilotix/shared › APP_PIECES)', () => {
  const shared = readFileSync(join(ROOT, 'packages/shared/src/doctor.ts'), 'utf8');
  const list = JSON.parse(shared.match(/APP_PIECES = (\[[^\]]*\])/)[1].replace(/'/g, '"'));
  const java = readFileSync(join(HERE, '..', 'android/app/src/main/java/com/pilotix/app/AppErrorsPlugin.java'), 'utf8');
  const known = [...java.match(/knownPiece\(String piece\) \{\s*return ([^;]*);/)[1].matchAll(/"([a-z]+)"\.equals/g)].map((m) => m[1]);
  assert.deepEqual(known.sort(), [...list].sort());
  // a crash is told by its kind and the app's own place, never by its words (they may quote a customer's data)
  const describe = java.slice(java.indexOf('static String describe'), java.indexOf('private static boolean knownPiece'));
  assert.ok(describe.length > 50 && !/getMessage|getLocalizedMessage|toString\(\)/.test(describe), 'describe(): no exception words');
  assert.ok(java.includes('Math.min(items.length(), PAGE_MAX)'), 'a page hands at most PAGE_MAX at a time');
  assert.match(SRC, /'error' \? 'offline' : 'start'/);
  const main = readFileSync(join(HERE, '..', 'android/app/src/main/java/com/pilotix/app/MainActivity.java'), 'utf8');
  assert.match(main, /AppErrorsPlugin\.watchCrashes\(this\);[\s\S]*registerPlugin\(AppErrorsPlugin\.class\);[\s\S]*super\.onCreate/);
  for (const f of ['index.html', 'offline.html']) {
    const html = readFileSync(join(HERE, '..', 'www', f), 'utf8');
    assert.ok(html.indexOf('<script src="errors.js"') > 0 && html.indexOf('<script src="errors.js"') < html.indexOf('<script src="build.js"'), `${f}: errors.js first`);
  }
});
