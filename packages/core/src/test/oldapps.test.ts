// Old phone apps keep working (ledger R-07a; docs/old-apps.md, AGENTS.md §3.13). The app shows the live website, so its
// pages are always today's; what stays old on a phone is the app itself: its plugins, what it reads in a notification,
// and the addresses written in it. These lists are what the app of the download page knows (build 86, 21 Dec 2026); an
// older one can lack the newest plugins and methods: the pages check before they ask.
// A line may be ADDED (a new method: the page must first check that the phone's app has it). A line is removed or
// changed only when no phone has an app that needs it any more: never to make this test pass. Read from the files.
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import ts from 'typescript';
import { APP_RELEASE_URL, parseAppCard, relayAppErrors } from '@pilotix/shared';
import { call } from '../index';
import { isAppUserAgent } from '../appsession';
import { tell } from '../modules/inbox';
import { fcmMessage } from '../modules/push';
import { EMAILS, setup } from './harness';

// dist/test → repo root
const ROOT = join(__dirname, '..', '..', '..', '..');
const read = (p: string) => readFileSync(join(ROOT, p), 'utf8').replace(/\r\n/g, '\n');
const JAVA = 'mobile/android/app/src/main/java/com/pilotix/app';
const WEB = 'apps/web/src/lib';

/** plugin → its methods → the options each one reads. The page sends these names; the app reads these names. */
const PLUGINS: Record<string, { page: string; methods: Record<string, string[]>; events?: string[] }> = {
  AppUpdate: { page: 'appUpdate.ts', methods: { info: [], canInstall: [], openInstallSettings: [], progress: [], install: ['url'] } },
  WaShare: { page: 'waShare.ts', methods: { apps: [], chat: ['app', 'phone', 'text'], photos: ['app', 'phone', 'photos', 'text'] } },
  PilotixPush: { page: 'push.ts', methods: { state: [], enable: ['ask'], openSettings: [] }, events: ['message', 'tap', 'token'] },
  CallRec: {
    page: 'callRec.ts',
    methods: {
      facts: [], ask: [], openSettings: [], openRobotSettings: [], check: ['robot'], count: ['minSeconds', 'since'], pending: ['minSeconds', 'numbers', 'since'],
      read: ['id', 'length', 'offset'], robot: ['at', 'phone'], forget: ['id'],
    },
  },
  AppErrors: { page: 'appErrors.ts', methods: { keep: ['items'], list: [], clear: ['upTo'] } },
  PlayIntegrity: { page: 'appProof.ts', methods: { ready: [], proof: ['nonce'] } },
};

/** What the app reads in a notification (Firebase « data »): text only, « 1 » for yes. */
const PUSH_FIELDS = ['ack', 'alarm', 'body', 'conf', 'order', 'ring', 'tag', 'title', 'url', 'workspace'];

/** The methods of a plugin's Java file and the options each one reads. */
function javaMethods(src: string): Record<string, string[]> {
  const out: Record<string, string[]> = {};
  const parts = src.split(/@PluginMethod\b[^\n]*\n/).slice(1);
  for (const p of parts) {
    const name = p.match(/public void (\w+)\(PluginCall call\)/)?.[1];
    assert.ok(name, `a plugin method this test cannot read: ${p.slice(0, 80)}`);
    out[name] = [...new Set([...p.matchAll(/\bcall\.get\w+\("(\w+)"/g)].map((m) => m[1]!))].sort();
  }
  return out;
}

const sorted = (o: Record<string, unknown>) => Object.keys(o).sort();

test('the app: every plugin, method and option the phones know is still there', () => {
  const found: Record<string, Record<string, string[]>> = {};
  for (const f of readdirSync(join(ROOT, JAVA)).filter((n) => n.endsWith('.java'))) {
    const src = read(`${JAVA}/${f}`);
    const name = src.match(/@CapacitorPlugin\(\s*name = "(\w+)"/)?.[1];
    if (name) found[name] = javaMethods(src);
  }
  const main = read(`${JAVA}/MainActivity.java`);
  assert.deepEqual(sorted(found), sorted(PLUGINS), 'a new plugin gets its line here; an old one is never removed or renamed');
  for (const [name, p] of Object.entries(PLUGINS)) {
    assert.deepEqual(found[name], p.methods, `${name}: its methods and the options they read`);
    assert.ok(main.includes(`registerPlugin(${name}Plugin.class)`), `${name} is registered in MainActivity`);
    const src = read(`${JAVA}/${name}Plugin.java`);
    const events = [...new Set([...src.matchAll(/notifyListeners\("(\w+)"/g)].map((m) => m[1]!))].sort();
    assert.deepEqual(events, p.events ?? [], `${name}: the events it sends to the page`);
  }
});

const parse = (file: string) => ts.createSourceFile(file, read(file), ts.ScriptTarget.Latest, true, file.endsWith('x') ? ts.ScriptKind.TSX : ts.ScriptKind.TS);
function visit(n: ts.Node, f: (n: ts.Node) => void) {
  f(n);
  ts.forEachChild(n, (c) => visit(c, f));
}
/** `cap()!.nativePromise!` → nativePromise, `native<T>` → native */
const calledName = (e: ts.Expression): string => (ts.isNonNullExpression(e) || ts.isParenthesizedExpression(e) ? calledName(e.expression) : ts.isPropertyAccessExpression(e) ? e.name.text : ts.isIdentifier(e) ? e.text : '');
const keysOf = (o: ts.Expression | undefined, where: string): string[] => {
  if (!o) return [];
  assert.ok(ts.isObjectLiteralExpression(o), `${where}: write the options in the call, so this test can read their names`);
  return o.properties.map((x) => {
    assert.ok(x.name && (ts.isIdentifier(x.name) || ts.isStringLiteral(x.name)), `${where}: an option this test cannot read`);
    return x.name.text;
  });
};

/** What a page file asks the app: the plugins it names, its calls (method, option names) and the events it listens to. */
function pageUse(file: string) {
  const src = parse(file);
  const consts = new Map<string, string>();
  visit(src, (n) => {
    if (ts.isVariableDeclaration(n) && ts.isIdentifier(n.name) && n.initializer && ts.isStringLiteralLike(n.initializer)) consts.set(n.name.text, n.initializer.text);
  });
  const text = (e: ts.Expression | undefined) => (e && ts.isStringLiteralLike(e) ? e.text : e && ts.isIdentifier(e) ? consts.get(e.text) : undefined);
  const plugins = new Set<string>();
  const checked = new Set<string>();
  const events = new Set<string>();
  const calls: [string, string[]][] = [];
  visit(src, (n) => {
    // h.name === 'WaShare': the page looks for the plugin in PluginHeaders
    if (ts.isBinaryExpression(n) && /^h\.name$/.test(n.left.getText(src))) checked.add(text(n.right) ?? '?');
    if (!ts.isCallExpression(n)) return;
    const name = calledName(n.expression);
    const at = `${file}: ${n.getText(src).slice(0, 80)}`;
    if (name === 'nativePromise' || name === 'addListener') plugins.add(text(n.arguments[0]) ?? '?');
    // the listener's own helper: listen('tap', …)
    const event = name === 'addListener' ? n.arguments[1] : name === 'listen' ? n.arguments[0] : undefined;
    if (event && text(event)) events.add(text(event)!);
    const [m, o] = name === 'nativePromise' ? n.arguments.slice(1) : name === 'native' || name === 'appCall' ? n.arguments : [];
    if (!m) return;
    const method = text(m);
    // the file's own helper passes its `method` on: its callers are read instead
    if (!method) return assert.equal(m.getText(src), 'method', `${at}: write the method's name in the call`);
    calls.push([method, keysOf(o, at)]);
  });
  return { plugins: [...plugins], checked: [...checked], events: [...events].sort(), calls };
}

test('the pages: they ask the app only what the phones know, with the names they know', async () => {
  for (const [name, p] of Object.entries(PLUGINS)) {
    const use = pageUse(`${WEB}/${p.page}`);
    assert.deepEqual(use.plugins, [name], `${p.page}: the plugin it asks`);
    assert.deepEqual(use.checked, [name], `${p.page}: looks for the plugin in PluginHeaders before asking it`);
    assert.deepEqual(use.events, p.events ?? [], `${p.page}: the events it listens to`);
    // the errors are asked by shared › relayAppErrors: below
    if (name !== 'AppErrors') assert.ok(use.calls.length, `${p.page}: no call found, this test reads nothing any more`);
    for (const [method, options] of use.calls) {
      assert.ok(p.methods[method], `${p.page} asks ${name}.${method}: an app already on a phone does not have it (docs/old-apps.md)`);
      // an option left out is fine (the app has its own default); a name the app does not read would be lost in silence
      for (const o of options) assert.ok(p.methods[method]!.includes(o), `${name}.${method}: the phones' apps do not read « ${o} »`);
    }
  }
  const asked: [string, unknown][] = [];
  await relayAppErrors(async (m, o) => (asked.push([m, o]), m === 'list' ? { upTo: 5, items: [] } : {}), async () => undefined);
  assert.deepEqual(asked, [['list', undefined], ['clear', { upTo: 5 }]]);
  // the words the app puts in what it tells the page
  const push = read(`${WEB}/push.ts`);
  const java = read(`${JAVA}/PilotixPushPlugin.java`);
  assert.ok(push.includes("d.type === 'px-open'") && java.includes('"px-open"'));
  assert.ok(push.includes("d.type === 'px-conf'") && java.includes('"px-conf"'));
});

test('the pages’ own bridge, for the apps made before 12 Dec 2026: what it says those apps have', () => {
  // these apps get no new method: one added to a list here would be announced although it never answers (docs/old-apps.md)
  const src = parse(`${WEB}/appBridge.ts`);
  const value = (name: string) => {
    let v: unknown;
    visit(src, (n) => {
      if (ts.isVariableDeclaration(n) && n.name.getText(src) === name && n.initializer) v = new Function(`return ${n.initializer.getText(src)}`)();
    });
    return v;
  };
  assert.deepEqual(value('PROBES'), [
    { plugin: 'AppUpdate', method: 'info', methods: ['info', 'canInstall', 'openInstallSettings', 'progress', 'install'] },
    { plugin: 'WaShare', method: 'apps', methods: ['apps', 'chat', 'photos'] },
    { plugin: 'PilotixPush', method: 'state', methods: ['state', 'enable', 'openSettings'] },
    { plugin: 'CallRec', method: 'facts', methods: ['facts', 'ask', 'openSettings', 'check'] },
    { plugin: 'AppErrors', method: 'list', methods: ['keep', 'list', 'clear'] },
    { plugin: 'PlayIntegrity', method: 'ready', methods: ['ready', 'proof'] },
  ]);
  assert.deepEqual(value('CALLREC_SEND'), ['count', 'pending', 'read']);
  // how it talks to the app is tried by apps/web/test/app-bridge.test.mjs; here, that the site starts it
  let started = false;
  visit(parse('apps/web/src/main.tsx'), (n) => void (started ||= ts.isCallExpression(n) && calledName(n.expression) === 'installAppBridge'));
  assert.ok(started, 'main.tsx calls installAppBridge()');
});

test('no other page file talks to the app: a new one gets its line in this test', () => {
  const files: string[] = [];
  const walk = (dir: string) => {
    for (const e of readdirSync(join(ROOT, dir), { withFileTypes: true })) {
      const file = `${dir}/${e.name}`;
      if (e.isDirectory()) walk(file);
      else if (/\.tsx?$/.test(e.name) && /nativePromise|androidBridge/.test(read(file))) {
        let talks = false;
        visit(parse(file), (n) => void (talks ||= ts.isPropertyAccessExpression(n) && /^(nativePromise|androidBridge)$/.test(n.name.text)));
        if (talks) files.push(file);
      }
    }
  };
  walk('apps/web/src');
  assert.deepEqual(files.sort(), [...Object.values(PLUGINS).map((p) => `${WEB}/${p.page}`), `${WEB}/appBridge.ts`].sort());
});

test('a notification: the app reads these fields only, and the server sends them as text under the same names', async () => {
  const used = new Set<string>();
  for (const f of readdirSync(join(ROOT, JAVA)).filter((n) => n.endsWith('.java'))) for (const m of read(`${JAVA}/${f}`).matchAll(/\bd\.get\("(\w+)"\)/g)) used.add(m[1]!);
  assert.deepEqual([...used].sort(), PUSH_FIELDS);
  // a real notification of the server (inbox › tell), as it leaves for Firebase
  const { as } = await setup(20);
  const sent: Record<string, unknown>[] = [];
  const server = {
    publicUrl: 'https://pilotix.online',
    fcm: async (tokens: string[], payload: Record<string, unknown>) => {
      sent.push(payload);
      return tokens.map((token) => ({ token, ok: true, gone: false }));
    },
  } as never;
  const me = await as(EMAILS.conf, server);
  await call('push.subscribe', me, { endpoint: `fcm:${'a'.repeat(140)}`, ua: 'Mozilla/5.0 (Linux; Android 14; wv) Mobile PilotixApp' });
  const inShop = { ...me, shop: { ...me.shop, slug: 'baby-joy' } } as typeof me;
  await tell(inShop, [me.session.profile.id], { kind: 'order', text: () => ({ title: 'T', body: 'B' }), url: '#/x', orderId: 1, tag: 'x-1', important: true, phone: 'always' });
  assert.equal(sent.length, 1);
  // « kind » is for the browsers; the ring's own fields (ring, conf, ack) are sent by nothing since b6016dba2
  assert.deepEqual(fcmMessage('t', sent[0]!).message.data, { title: 'T', body: 'B', tag: 'x-1', url: '#/x', alarm: '1', kind: 'order', order: '1', workspace: 'baby-joy' });
  // the other senders (push.ts's own test message left out): only names the apps know
  let senders = 0;
  const modules = readdirSync(join(ROOT, 'packages/core/src/modules')).filter((n) => n.endsWith('.ts') && n !== 'push.ts');
  for (const file of [...modules.map((f) => `packages/core/src/modules/${f}`), 'apps/server/src/api.ts', 'apps/server/src/platform.ts']) {
    if (!/\b(sendPush|pushOnly|pushShopAdmins)\(/.test(read(file))) continue;
    visit(parse(file), (n) => {
      if (!ts.isCallExpression(n) || !/^(sendPush|pushOnly|pushShopAdmins)$/.test(calledName(n.expression))) return;
      senders++;
      for (const k of keysOf(n.arguments.at(-1), `${file}: ${n.getText().slice(0, 60)}`)) assert.ok(k === 'kind' || PUSH_FIELDS.includes(k), `${file} sends « ${k} »: the phones' apps do not read it`);
    });
  }
  assert.ok(senders > 10, `${senders} senders read`);
  // the address an app calls back when a ring arrives
  assert.match(read('apps/server/src/api.ts'), /@Post\(\['push\/ack\/:code', 's\/:shop\/push\/ack\/:code'\]\)/);
});

test('the addresses and words written in the app: they keep answering', () => {
  const door = read('mobile/www/door.js');
  for (const host of ['https://pilotix.online/', 'https://direct.pilotix.online/']) assert.ok(door.includes(`url: '${host}'`), `door.js opens ${host}`);
  assert.ok(door.includes("d.url + 'robots.txt'"), 'the start page asks each door for robots.txt');
  assert.ok(read('apps/web/public/robots.txt').length > 0, 'robots.txt answers');
  // the app updates itself only from here: moving the download page would leave every old app without updates
  assert.ok(APP_RELEASE_URL.startsWith('https://github.com/alaeddineballalou-hub/pilotix/releases/download/'));
  assert.ok(read(`${JAVA}/AppUpdatePlugin.java`).includes('RELEASES = "https://github.com/alaeddineballalou-hub/pilotix/releases/download/"'));
  assert.deepEqual(parseAppCard({ build: 86, sha: 'e62a8a7', date: '2026-12-21T08:14:01Z', size: 5887019, fixedKey: true })?.url, `${APP_RELEASE_URL}/pilotix-test.apk`);
  assert.match(read('.github/workflows/mobile.yml'), /"build":%s,"sha":"%s","date":"%s","size":%s,"fixedKey":%s/);
  // the photos given to WhatsApp: the app takes only this address
  assert.ok(read(`${JAVA}/WaSharePlugin.java`).includes('getPath().contains("/lp/dp/")'));
  assert.match(read('apps/server/src/api.ts'), /@Get\(\['lp\/dp\/:id\/:file', 's\/:shop\/lp\/dp\/:id\/:file'\]\)/);
  assert.equal(read('packages/core/src/dellal-server.ts').split('/lp/dp/${f.id}/${f.key}.jpg').length - 1, 2, 'the two places that make a photo’s address');
  // the app's pages ask here for a newer app
  assert.match(read('apps/server/src/api.ts'), /@Get\('app'\)/);
  // the word that says « this page is in the app »
  assert.equal(JSON.parse(read('mobile/capacitor.config.json')).appendUserAgent, 'PilotixApp');
  assert.equal(isAppUserAgent('Mozilla/5.0 (Linux; Android 13; wv) Chrome/131 Mobile Safari/537.36 PilotixApp'), true);
});
