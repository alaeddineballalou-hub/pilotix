// The Pilotix phone app's bridge in pilotix.online's pages (lib/appBridge). 12 Dec 2026, the owner's phone, version 51:
// « Mettez d'abord l'app Pilotix à jour » and « Nouvelle version de l'app » again and again, because Capacitor 8 puts
// window.Capacitor only in the app's start page. The page builds it from window.androidBridge, the app's message
// channel. Here a fake app answers as Capacitor's MessageHandler does: a call's answer by callbackId, an unknown plugin
// answers « unable to find plugin », an unknown method never answers, a listener's events keep their call (save).
import assert from 'node:assert/strict';
import { test } from 'node:test';

const APP_UA = 'Mozilla/5.0 (Linux; Android 14; Pixel 7) AppleWebKit/537.36 Chrome/131 Mobile Safari/537.36 PilotixApp';

/** A fake Pilotix app: `plugins` maps a plugin to its methods (a function per method: options → data); `slow`: ms per « Plugin.method ». */
function fakeApp(plugins, slow = {}) {
  const sent = [];
  const kept = new Map(); // listeners: callbackId → { plugin, eventName }
  const bridge = {
    onmessage: null,
    postMessage(json) {
      const c = JSON.parse(json);
      sent.push(c);
      const reply = (r) => setTimeout(() => bridge.onmessage?.({ data: JSON.stringify({ callbackId: c.callbackId, pluginId: c.pluginId, methodName: c.methodName, ...r }) }), slow[`${c.pluginId}.${c.methodName}`] ?? 1);
      const p = plugins[c.pluginId];
      if (!p) return c.callbackId !== '-1' && reply({ save: false, success: false, error: { message: `unable to find plugin : ${c.pluginId}` } });
      if (c.methodName === 'addListener') return void kept.set(c.callbackId, { plugin: c.pluginId, eventName: c.options.eventName });
      if (c.methodName === 'removeListener') return void kept.delete(c.options.callbackId);
      const m = p[c.methodName];
      if (!m) return; // Capacitor: InvalidPluginMethodException, logged, no answer
      try {
        const data = m(c.options);
        if (c.callbackId !== '-1') reply({ save: false, success: true, data });
      } catch (e) {
        reply({ save: false, success: false, error: { message: e.message } });
      }
    },
  };
  /** the app tells its listeners (Plugin.notifyListeners) */
  const emit = (plugin, eventName, data) => {
    for (const [callbackId, l] of kept)
      if (l.plugin === plugin && l.eventName === eventName)
        bridge.onmessage?.({ data: JSON.stringify({ callbackId, pluginId: plugin, methodName: 'addListener', save: true, success: true, data }) });
  };
  return { bridge, sent, kept, emit };
}

const V51 = {
  AppUpdate: { info: () => ({ build: 51, version: '1.0.51' }), canInstall: () => ({ allowed: true }) },
  WaShare: { apps: () => ({ apps: ['com.whatsapp'] }) },
  PilotixPush: { state: () => ({ state: 'on', token: 'tok' }) },
  CallRec: { facts: () => ({ brand: 'Google', calls: 'granted' }), count: () => ({ count: 0 }), pending: () => ({ calls: [] }) },
  App: {},
};
/** build 57: the app's own errors for the Doctor too */
const V57 = { ...V51, AppErrors: { list: () => ({ items: [] }) } };

let n = 0;
/** A page in this world: its window and user agent, and a fresh copy of lib/appBridge. */
async function page({ ua = APP_UA, androidBridge, Capacitor } = {}) {
  globalThis.window = { androidBridge, Capacitor, dispatchEvent: () => true };
  Object.defineProperty(globalThis, 'navigator', { value: { userAgent: ua }, configurable: true, writable: true });
  return import(`../src/lib/appBridge.ts?page=${++n}`);
}
const headers = () => Object.fromEntries((window.Capacitor?.PluginHeaders ?? []).map((h) => [h.name, h.methods.map((m) => m.name)]));

test('version 51 in pilotix.online: the page finds the app and all its plugins', async () => {
  const app = fakeApp(V51);
  const b = await page({ androidBridge: app.bridge });
  b.installAppBridge();
  assert.equal(typeof window.Capacitor.nativePromise, 'function');
  assert.equal(b.appBridgeKnown(), false, 'the plugins are being asked');
  await b.appBridgeReady();
  assert.equal(b.appBridgeKnown(), true);
  const h = headers();
  assert.deepEqual(Object.keys(h).sort(), ['AppUpdate', 'CallRec', 'PilotixPush', 'WaShare'], 'version 51 has no AppErrors');
  assert.ok(h.CallRec.includes('pending') && h.CallRec.includes('read'), 'the app that sends the recordings');
  // the update check reads the real build: no « Nouvelle version » for the version already installed
  assert.deepEqual(await window.Capacitor.nativePromise('AppUpdate', 'info'), { build: 51, version: '1.0.51' });
  // the app's message format (Capacitor's MessageHandler): the plugin, the method and the options
  const c = app.sent.find((x) => x.pluginId === 'AppUpdate' && x.methodName === 'info');
  assert.deepEqual(Object.keys(c).sort(), ['callbackId', 'methodName', 'options', 'pluginId']);
});

test('build 57: its errors plugin for the Doctor is found too', async () => {
  const app = fakeApp(V57);
  const b = await page({ androidBridge: app.bridge });
  b.installAppBridge();
  await b.appBridgeReady();
  assert.deepEqual(headers().AppErrors, ['keep', 'list', 'clear']);
});

test('an older app: what it lacks is not announced (no plugin, no step-2 sending)', async () => {
  const app = fakeApp({ AppUpdate: V51.AppUpdate, PilotixPush: V51.PilotixPush, CallRec: { facts: V51.CallRec.facts } });
  const b = await page({ androidBridge: app.bridge });
  b.installAppBridge();
  const t0 = Date.now();
  await b.appBridgeReady();
  const h = headers();
  assert.deepEqual(Object.keys(h).sort(), ['AppUpdate', 'CallRec', 'PilotixPush']);
  assert.equal(h.CallRec.includes('pending'), false, 'its CallRec never answers « count »: step 1 only');
  assert.ok(Date.now() - t0 < 4000, 'a missing method is waited for a short time only');
});

test('a call refused by the app rejects; a refused method still counts as there', async () => {
  const app = fakeApp({ ...V51, AppUpdate: { info: () => { throw new Error('no'); } } });
  const b = await page({ androidBridge: app.bridge });
  b.installAppBridge();
  await b.appBridgeReady();
  assert.ok(headers().AppUpdate, 'the plugin answered (with an error): it is there');
  await assert.rejects(() => window.Capacitor.nativePromise('AppUpdate', 'info'), /no/);
  await assert.rejects(() => window.Capacitor.nativePromise('Nope', 'x'), /unable to find plugin/);
});

test('listeners: the app’s events reach the page until it stops listening', async () => {
  const app = fakeApp(V51);
  const b = await page({ androidBridge: app.bridge });
  b.installAppBridge();
  await b.appBridgeReady();
  const got = [];
  const h = window.Capacitor.addListener('PilotixPush', 'tap', (d) => got.push(d));
  app.emit('PilotixPush', 'tap', { type: 'px-open', order: 7 });
  app.emit('PilotixPush', 'tap', { type: 'px-open', order: 8 });
  assert.deepEqual(got.map((d) => d.order), [7, 8]);
  await h.remove();
  assert.equal(app.kept.size, 0, 'the app was told to stop');
  const stop = app.sent.find((x) => x.methodName === 'removeListener');
  assert.equal(stop.callbackId, '-1', 'no answer awaited for the removal');
  app.emit('PilotixPush', 'tap', { type: 'px-open', order: 9 });
  assert.deepEqual(got.map((d) => d.order), [7, 8]);
});

test('whenApp starts once the app can, and not at all once stopped', async () => {
  const app = fakeApp(V51);
  const b = await page({ androidBridge: app.bridge });
  b.installAppBridge();
  const can = () => !!window.Capacitor.PluginHeaders.some((h) => h.name === 'PilotixPush');
  let started = 0;
  let stopped = 0;
  const stop1 = b.whenApp(can, () => (started++, () => stopped++));
  const stop2 = b.whenApp(can, () => (started++, () => stopped++));
  stop2(); // left before the app answered: never starts
  assert.equal(started, 0);
  await b.appBridgeReady();
  assert.equal(started, 1);
  stop1();
  assert.equal(stopped, 1);
  // already known: at once, and only once
  const stop3 = b.whenApp(can, () => (started++, () => stopped++));
  assert.equal(started, 2);
  stop3();
});

test('an answer after the wait still counts: the pages are told', async () => {
  // a slow phone at start: the updater answers after the page stopped waiting
  const app = fakeApp(V51, { 'AppUpdate.info': 3200 });
  const b = await page({ androidBridge: app.bridge });
  b.installAppBridge();
  let told = 0;
  const can = () => !!window.Capacitor.PluginHeaders.some((h) => h.name === 'AppUpdate');
  const stop = b.whenApp(can, () => (told++, () => {}));
  await b.appBridgeReady();
  assert.equal(headers().AppUpdate, undefined, 'not there yet when the page stops waiting');
  assert.equal(told, 0);
  await new Promise((r) => setTimeout(r, 1200));
  assert.deepEqual(headers().AppUpdate, ['info', 'canInstall', 'openInstallSettings', 'progress', 'install']);
  assert.equal(told, 1, 'started once the late answer came');
  stop();
});

test('the app’s own Capacitor bridge (apps made after 12 Dec 2026) is kept as it is', async () => {
  const own = { nativePromise: async () => 'own', PluginHeaders: [{ name: 'AppUpdate', methods: [] }] };
  const app = fakeApp(V51);
  const b = await page({ androidBridge: app.bridge, Capacitor: own });
  b.installAppBridge();
  assert.equal(window.Capacitor, own);
  assert.equal(app.sent.length, 0, 'nothing asked');
  assert.equal(b.appBridgeKnown(), true);
});

test('a browser (not the app), or an app without its channel: nothing is made', async () => {
  const app = fakeApp(V51);
  let b = await page({ ua: 'Mozilla/5.0 (Linux; Android 14) Chrome/131 Mobile Safari/537.36', androidBridge: app.bridge });
  b.installAppBridge();
  assert.equal(window.Capacitor, undefined);
  assert.equal(b.appBridgeKnown(), true);
  b = await page({});
  b.installAppBridge();
  assert.equal(window.Capacitor, undefined);
  assert.equal(b.appBridgeKnown(), true);
});
