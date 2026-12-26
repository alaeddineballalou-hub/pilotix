// AI Spy reading a competitor's page as a browser shows it (the owner, 3 Dec 2026: « make my ad spy tool open the website
// of a concurant »): a price its JavaScript draws is read; the page's own code never reaches the server's network; the
// « no robots » sign and the walls against robots stay a no. Needs a Chrome / Chromium on the machine (GitHub's runners
// have one): without it, these tests are skipped and say so.
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { createServer, request, type Server } from 'node:http';
import { connect } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import { readSite, runSpy } from '../spy-server';
import { showPage, startGuard, startSpyGuard, startSpyReader } from '../spy-browser';

const ROOT = join(__dirname, '..', '..', '..', '..');

const CHROME = [process.env.CHROME_PATH ?? '', '/usr/bin/google-chrome', '/usr/bin/google-chrome-stable', '/usr/bin/chromium', '/usr/bin/chromium-browser'].find((p) => p && existsSync(p));
const skip = CHROME ? false : 'no Chrome / Chromium on this machine';

const hits: Record<string, number> = {};
let server: Server;
let port = 0;
let robots = 'User-agent: *\nAllow: /\n';
const PAGES: Record<string, [number, string]> = {
  // the price only once the page's JavaScript ran (the plain read sees an empty shell)
  '/js-price': [200, `<html><head><title>Lampe</title></head><body><div id="app">…</div><script>setTimeout(function(){document.getElementById('app').innerHTML='<h1>Lampe LED</h1><b>4 900 دج</b> <s>6 500 دج</s>'},150)</script></body></html>`],
  // the server's own network as a page's code would try it
  '/inside': [200, 'secret'],
  '/calls-inside': [200, ''],
  // a wall against robots shown to every visitor
  '/wall': [403, '<html><head><title>Just a moment...</title></head><body><div id="challenge-platform"></div></body></html>'],
};

before(async () => {
  server = createServer((req, res) => {
    const path = (req.url ?? '/').split('?')[0];
    hits[path] = (hits[path] ?? 0) + 1;
    if (path === '/robots.txt') return res.writeHead(200, { 'Content-Type': 'text/plain' }).end(robots);
    if (path === '/calls-inside') {
      const inside = `http://127.0.0.1:${port}/inside`;
      const named = `http://localhost:${port}/inside`;
      return res
        .writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' })
        .end(`<html><body><b>1 200 دج</b><iframe src="${inside}"></iframe><script>fetch('${inside}').catch(function(){});fetch('${named}').catch(function(){});var x=new XMLHttpRequest();x.open('GET','${inside}');x.send()</script></body></html>`);
    }
    const p = PAGES[path];
    if (!p) return res.writeHead(404).end();
    res.writeHead(p[0], { 'Content-Type': 'text/html; charset=utf-8' }).end(p[1]);
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
  port = (server.address() as { port: number }).port;
});
after(() => new Promise<void>((r) => server.close(() => r())));

/** « shop.test » is this machine, and the only place the guard lets the browser go (a stand-in for a public site) */
const onlyShop = () => ({
  resolve: async (h: string) => (h === 'shop.test' || h === 'localhost' ? ['127.0.0.1'] : []),
  allow: (_ip: string, host: string) => host === 'shop.test',
  ports: [port],
});

test('a price its JavaScript draws: the page’s own text has none, the browser reading has it', { skip }, async () => {
  const plain = await (await fetch(`http://127.0.0.1:${port}/js-price`)).text();
  assert.equal(readSite(plain, 'https://shop.test/js-price', Date.now()).price, null, 'nothing to read without the JavaScript');
  const shown = await showPage(`http://shop.test:${port}/js-price`, { browser: CHROME as string, guard: onlyShop() });
  assert.ok(shown, 'the browser opened the page');
  assert.equal(shown.status, 200);
  const seen = readSite(shown.html, shown.url, Date.now());
  assert.equal(seen.price, 4900);
  assert.equal(seen.oldPrice, 6500);
});

test('the page’s own code never reaches the server’s network: 127.0.0.1 and localhost are refused, nothing arrives', { skip }, async () => {
  hits['/inside'] = 0;
  const shown = await showPage(`http://shop.test:${port}/calls-inside`, { browser: CHROME as string, guard: onlyShop() });
  assert.ok(shown);
  assert.match(shown.html, /1 200 دج/);
  assert.equal(hits['/inside'], 0, 'the inside address got nothing (frame, fetch, XHR)');
  // the page's tries reached the guard and were refused there (Chrome may also stop some of them itself, before asking;
  // the guard's list can hold Chrome's own calls to Google's services too, refused by this test's guard)
  assert.ok(shown.refused.some((r) => r === `127.0.0.1:${port}` || r === `localhost:${port}`), shown.refused.join(' '));
});

test('with the guard’s own rule (the public internet only), a page on the server’s network is never opened', { skip }, async () => {
  hits['/js-price'] = 0;
  const shown = await showPage(`http://127.0.0.1:${port}/js-price`, { browser: CHROME as string, guard: { ports: [port] } });
  assert.equal(hits['/js-price'], 0, 'the page was never asked for');
  assert.ok(!shown || shown.status !== 200);
  assert.equal(shown ? readSite(shown.html, shown.url, Date.now()).price : null, null);
});

test('the guard refuses ports other than the web’s, names with an inside address, and plain http to the inside', async () => {
  const g = await startGuard({ resolve: async (h) => (h === 'mixed.test' ? ['93.184.216.34', '10.0.0.5'] : h === 'out.test' ? ['93.184.216.34'] : []) });
  const ask = (line: string) =>
    new Promise<string>((done) => {
      const s = connect(Number(new URL(g.url).port), '127.0.0.1', () => s.write(`CONNECT ${line} HTTP/1.1\r\nHost: ${line}\r\n\r\n`));
      let got = '';
      s.on('data', (d: Buffer) => {
        got += d.toString();
        s.destroy();
      });
      s.on('close', () => done(got));
      s.on('error', () => done(got));
    });
  assert.match(await ask('mixed.test:443'), /403/, 'one inside IP among the name’s IPs: refused');
  assert.match(await ask('out.test:22'), /403/, 'not a web port');
  assert.match(await ask('169.254.169.254:80'), /403/, 'the cloud’s metadata address');
  assert.match(await ask('[::1]:443'), /403/, 'IPv6 loopback');
  const plain = await new Promise<number>((done) => {
    const r = request({ host: '127.0.0.1', port: Number(new URL(g.url).port), path: 'http://10.1.2.3/', headers: { Host: '10.1.2.3' } }, (res) => done(res.statusCode ?? 0));
    r.on('error', () => done(0));
    r.end();
  });
  assert.equal(plain, 403);
  assert.ok(g.refused.length >= 5, g.refused.join(' '));
  await g.close();
});

test('AI Spy end to end: the plain read first; the browser only for a page without a price; « no robots » and walls stay a no', { skip }, async () => {
  const env = { ...process.env };
  // this test's « competitor » is on this machine: the address rules let it in (as on a development server)
  process.env.PILOTIX_ALLOW_PRIVATE_URLS = '1';
  process.env.SPY_BROWSER = CHROME as string;
  const ctx = { now: () => Date.now() } as any;
  try {
    const got: any = await runSpy('site', { url: `http://127.0.0.1:${port}/js-price` }, ctx);
    assert.equal(got.ok, true);
    assert.equal(got.price, 4900, 'read by the browser');
    // a wall: a no from the plain read, the browser never opens it
    hits['/wall'] = 0;
    const wall: any = await runSpy('site', { url: `http://127.0.0.1:${port}/wall` }, ctx);
    assert.equal(wall.blocked, 'wall');
    assert.equal(hits['/wall'], 1, 'one try only, no browser after it');
    // « no robots »: nothing is opened at all (a new address: robots.txt is read again for it)
    robots = 'User-agent: *\nDisallow: /\n';
    hits['/js-price'] = 0;
    const closed: any = await runSpy('site', { url: `http://localhost:${port}/js-price` }, ctx);
    assert.equal(closed.blocked, 'robots');
    assert.equal(hits['/js-price'], 0);
  } finally {
    robots = 'User-agent: *\nAllow: /\n';
    process.env.PILOTIX_ALLOW_PRIVATE_URLS = env.PILOTIX_ALLOW_PRIVATE_URLS;
    if (env.PILOTIX_ALLOW_PRIVATE_URLS === undefined) delete process.env.PILOTIX_ALLOW_PRIVATE_URLS;
    if (env.SPY_BROWSER === undefined) delete process.env.SPY_BROWSER;
    else process.env.SPY_BROWSER = env.SPY_BROWSER;
  }
});

test('no browser set up (the live server today): no browser read, the plain read as before', async () => {
  const saved = process.env.SPY_BROWSER;
  delete process.env.SPY_BROWSER;
  try {
    assert.equal(await showPage('https://shop.test/x'), null);
  } finally {
    if (saved !== undefined) process.env.SPY_BROWSER = saved;
  }
});

test('a browser that does not start leaves nothing open (3 Dec 2026: its guard stayed open, CI never ended)', async () => {
  const servers = () => process.getActiveResourcesInfo().filter((r) => r === 'TCPServerWrap').length;
  const before = servers();
  assert.equal(await showPage('https://shop.test/x', { browser: '/no/such/chrome' }), null);
  // a closed server is let go at the next turn of the event loop
  for (let i = 0; i < 20 && servers() > before; i++) await new Promise((r) => setTimeout(r, 25));
  assert.equal(servers(), before, 'no guard left listening');
});

test('a browser of this machine is never used on a production server (its pages would run next to the secrets)', async () => {
  const env = process.env.NODE_ENV;
  process.env.NODE_ENV = 'production';
  try {
    assert.equal(await showPage('https://shop.test/x', { browser: '/usr/bin/google-chrome' }), null);
  } finally {
    if (env === undefined) delete process.env.NODE_ENV;
    else process.env.NODE_ENV = env;
  }
});

/** a CONNECT through a guard: its first answer line (« HTTP/1.1 403 … »), or '' when it was closed without one */
const askGuard = (port: number, to: string) =>
  new Promise<string>((done) => {
    const s = connect(port, '127.0.0.1', () => s.write(`CONNECT ${to} HTTP/1.1\r\nHost: ${to}\r\n\r\n`));
    let got = '';
    s.on('data', (d: Buffer) => {
      got += d.toString();
      s.destroy();
    });
    s.on('close', () => done(got.split('\r\n')[0]));
    s.on('error', () => done(got.split('\r\n')[0]));
  });

/** a control line to a spy guard: its road out is open until the returned function closes it */
const holdLine = (path: string) =>
  new Promise<() => void>((ok, ko) => {
    const s = connect(path, () => ok(() => s.destroy()));
    s.once('error', ko);
  });
const waitFor = async (test: () => boolean) => {
  for (let i = 0; i < 40 && !test(); i++) await new Promise((r) => setTimeout(r, 50));
};

test('the live server’s way: the server asks the spy reader through a socket file; the guard opens only during a read', { skip }, async () => {
  const { chromium } = await import('playwright-core');
  const dir = mkdtempSync(join(tmpdir(), 'spy-'));
  // the box: a Playwright browser server (here: this machine's Chrome; live: deploy/spybrowser.Dockerfile)
  const box = await chromium.launchServer({ executablePath: CHROME as string, headless: true, host: '127.0.0.1', port: 0, wsPath: '/spy' });
  const spy = await startSpyGuard({ control: join(dir, 'guard.sock'), guardHost: '127.0.0.1', guardPort: 0, guard: onlyShop() });
  const reader = await startSpyReader({ socket: join(dir, 'reader.sock'), box: box.wsEndpoint(), guardUrl: spy.guard.url, control: join(dir, 'guard.sock') });
  const asReader = { browser: `unix:${join(dir, 'reader.sock')}` };
  try {
    assert.match(await askGuard(spy.guard.port, `shop.test:${port}`), / 403 /, 'between reads, the road out is shut');
    hits['/js-price'] = 0;
    const shown = await showPage(`http://shop.test:${port}/js-price`, asReader);
    assert.ok(shown, 'the reader read the page with the box');
    assert.equal(shown.status, 200);
    assert.equal(readSite(shown.html, shown.url, Date.now()).price, 4900, 'the price its JavaScript draws');
    assert.equal(hits['/js-price'], 1);
    await waitFor(() => spy.reading() === 0);
    assert.equal(spy.reading(), 0, 'the read is over: its control line closed');
    assert.match(await askGuard(spy.guard.port, `shop.test:${port}`), / 403 /, 'shut again after the read');
    // the box's pages may never reach the server's own network, even during a read
    hits['/inside'] = 0;
    const inside = await showPage(`http://shop.test:${port}/calls-inside`, asReader);
    assert.ok(inside);
    assert.equal(hits['/inside'], 0, 'the inside address got nothing');
    assert.ok(spy.guard.refused.some((r) => r === `127.0.0.1:${port}` || r === `localhost:${port}`), spy.guard.refused.join(' '));
  } finally {
    await reader.close();
    await spy.close();
    await box.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test('the spy guard’s control line: open while a read holds it; when the last one ends, shut and every tunnel cut', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'spy-'));
  const spy = await startSpyGuard({ control: join(dir, 'guard.sock'), guardHost: '127.0.0.1', guardPort: 0, guard: onlyShop() });
  try {
    assert.match(await askGuard(spy.guard.port, `shop.test:${port}`), / 403 /);
    const close = await holdLine(join(dir, 'guard.sock'));
    await waitFor(() => spy.reading() === 1);
    // a tunnel through the open guard, to this test's « public site »
    const tunnel = connect(spy.guard.port, '127.0.0.1', () => tunnel.write(`CONNECT shop.test:${port} HTTP/1.1\r\nHost: shop.test:${port}\r\n\r\n`));
    const first = await new Promise<string>((done) => tunnel.once('data', (d: Buffer) => done(d.toString())));
    assert.match(first, /^HTTP\/1\.1 200/, 'open during the read');
    const cut = new Promise<void>((done) => tunnel.once('close', () => done()));
    close();
    await cut;
    assert.equal(spy.reading(), 0);
    assert.match(await askGuard(spy.guard.port, `shop.test:${port}`), / 403 /, 'shut once the read is over');
  } finally {
    await spy.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test('the spy reader keeps running whatever it is asked (« null », a list, no address: 400) (reviewed 3 Dec 2026)', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'spy-'));
  const reader = await startSpyReader({ socket: join(dir, 'reader.sock'), box: 'ws://127.0.0.1:9/spy', guardUrl: 'http://127.0.0.1:9', control: join(dir, 'guard.sock') });
  const ask = (body: string) =>
    new Promise<number>((done) => {
      const r = request({ socketPath: join(dir, 'reader.sock'), method: 'POST', path: '/read' }, (res) => {
        res.resume();
        done(res.statusCode ?? 0);
      });
      r.on('error', () => done(0));
      r.end(body);
    });
  try {
    for (const body of ['null', '[]', '7', '"x"', '{}', '{"url":"file:///etc/passwd"}', '{"url":"javascript:1"}', 'not json']) assert.equal(await ask(body), 400, body);
    // a real address, but no box and no guard there: no page (502), and the reader is still there
    assert.equal(await ask('{"url":"https://shop.test/x"}'), 502);
    assert.equal(await ask('null'), 400, 'still running');
  } finally {
    await reader.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test('the server opens only a real socket as the spy reader: a link or a file left in its place is never asked', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'spy-'));
  try {
    writeFileSync(join(dir, 'file.sock'), 'x');
    symlinkSync(join(dir, 'file.sock'), join(dir, 'link.sock'));
    assert.equal(await showPage('https://shop.test/x', { browser: `unix:${join(dir, 'file.sock')}` }), null);
    assert.equal(await showPage('https://shop.test/x', { browser: `unix:${join(dir, 'link.sock')}` }), null);
    assert.equal(await showPage('https://shop.test/x', { browser: `unix:${join(dir, 'none.sock')}` }), null);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('what the spy reader answers comes from where a competitor’s page ran: checked and cut to size by the server', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'spy-'));
  let answer = '';
  const fake = createServer((_req, res) => res.writeHead(200, { 'content-type': 'application/json' }).end(answer));
  await new Promise<void>((r) => fake.listen(join(dir, 'reader.sock'), () => r()));
  const asReader = { browser: `unix:${join(dir, 'reader.sock')}` };
  try {
    answer = JSON.stringify({ html: 'x'.repeat(2_000_000), status: 200.5, url: 'javascript:alert(1)', headers: { 'X-A': 'b', n: 1, ['k'.repeat(200)]: 'v' }, refused: ['a:1', 2] });
    const got = await showPage('https://shop.test/x', asReader);
    assert.ok(got);
    assert.equal(got.html.length, 1_500_000, 'cut at 1.5 MB');
    assert.equal(got.status, 0, 'a status that is not one');
    assert.equal(got.url, 'https://shop.test/x', 'an address that is not a web page: the one asked');
    assert.deepEqual(got.headers, { 'x-a': 'b' });
    assert.deepEqual(got.refused, ['a:1']);
    answer = '{not json';
    assert.equal(await showPage('https://shop.test/x', asReader), null);
    answer = JSON.stringify({ html: 'x'.repeat(5_000_000) });
    assert.equal(await showPage('https://shop.test/x', asReader), null, 'far more than a page: no answer of the reader’s');
  } finally {
    await new Promise<void>((r) => fake.close(() => r()));
    rmSync(dir, { recursive: true, force: true });
  }
});

test('the box’s own command (deploy/spybrowser.Dockerfile) runs with this Playwright and serves a browser on its path', { skip: existsSync('/opt/google/chrome/chrome') ? false : 'no Google Chrome at /opt/google/chrome' }, async () => {
  const docker = readFileSync(join(ROOT, 'deploy/spybrowser.Dockerfile'), 'utf8');
  const cmd: string[] = JSON.parse(/^CMD (\[.*\])$/m.exec(docker)?.[1] ?? '[]');
  assert.deepEqual(cmd.slice(0, 3), ['node', '/opt/spy/node_modules/playwright-core/cli.js', 'run-server']);
  const args = cmd.slice(2);
  const at = (flag: string) => args[args.indexOf(flag) + 1];
  assert.equal(at('--path'), '/spy');
  assert.equal(at('--port'), '3000');
  assert.equal(at('--max-clients'), '1');
  // here: this machine's address and a free port instead of the box's 0.0.0.0:3000
  const free = await new Promise<number>((done) => {
    const t = createServer();
    t.listen(0, '127.0.0.1', () => {
      const p = (t.address() as { port: number }).port;
      t.close(() => done(p));
    });
  });
  args[args.indexOf('--host') + 1] = '127.0.0.1';
  args[args.indexOf('--port') + 1] = String(free);
  const cli = join(ROOT, 'node_modules/playwright-core/cli.js');
  const proc = spawn(process.execPath, [cli, ...args], { stdio: ['pipe', 'pipe', 'pipe'] });
  let out = '';
  proc.stdout.on('data', (d: Buffer) => (out += d.toString()));
  proc.stderr.on('data', (d: Buffer) => (out += d.toString()));
  try {
    for (let i = 0; i < 100 && !/Listening on/.test(out); i++) await new Promise((r) => setTimeout(r, 100));
    assert.match(out, new RegExp(`Listening on ws://127\\.0\\.0\\.1:${free}/spy`));
    const { chromium } = await import('playwright-core');
    // the box has Playwright's own Chromium; here, Google Chrome (« channel », a choice its server lets a client make)
    const browser = await chromium.connect(`ws://127.0.0.1:${free}/spy`, { timeout: 15_000, headers: { 'x-playwright-launch-options': JSON.stringify({ headless: true, channel: 'chrome' }) } });
    const page = await (await browser.newContext()).newPage();
    await page.setContent('<b id="p">4 900 دج</b>');
    assert.equal(await page.textContent('#p'), '4 900 دج');
    await browser.close();
  } finally {
    proc.kill('SIGKILL');
  }
});

test('one Playwright version everywhere: the server’s, the box’s image and the box’s own package (else they cannot talk)', () => {
  const core = JSON.parse(readFileSync(join(ROOT, 'packages/core/package.json'), 'utf8')).dependencies['playwright-core'];
  const rootLock = JSON.parse(readFileSync(join(ROOT, 'package-lock.json'), 'utf8')).packages['node_modules/playwright-core'];
  const boxPkg = JSON.parse(readFileSync(join(ROOT, 'deploy/spybrowser/package.json'), 'utf8')).dependencies['playwright-core'];
  const boxLock = JSON.parse(readFileSync(join(ROOT, 'deploy/spybrowser/package-lock.json'), 'utf8')).packages['node_modules/playwright-core'];
  const docker = readFileSync(join(ROOT, 'deploy/spybrowser.Dockerfile'), 'utf8');
  assert.match(core, /^\d+\.\d+\.\d+$/, 'an exact version');
  assert.equal(rootLock.version, core);
  assert.equal(boxPkg, core);
  assert.equal(boxLock.version, core);
  assert.equal(boxLock.integrity, rootLock.integrity, 'the same package, checked by its checksum');
  // its browser: the one this Playwright version was made with, installed by this Playwright in the image
  assert.equal(/^FROM (\S+)$/m.exec(docker)?.[1], 'node:22-bookworm-slim');
  assert.match(docker, /^RUN node node_modules\/playwright-core\/cli\.js install --with-deps --only-shell chromium/m);
});

test('the box’s seal in docker-compose.yml: no network has the server and any spy box together; the box’s has no way out', () => {
  const yml = readFileSync(join(ROOT, 'deploy/docker-compose.yml'), 'utf8');
  /** a block of 2-space indented name (a service or a network) */
  const block = (name: string) => new RegExp(`^  ${name}:\\n((?:(?:    .*)?\\n)+)`, 'm').exec(yml)?.[1] ?? '';
  const list = (name: string, key: string) => {
    const m = new RegExp(`^    ${key}: \\[(.*)\\]$`, 'm').exec(block(name));
    return m ? m[1].split(',').map((s) => s.trim().replace(/^"|"$/g, '')).sort() : null;
  };
  const nets = (name: string) => list(name, 'networks') ?? ['default'];
  assert.deepEqual(nets('spybrowser'), ['spy'], 'the box: its own network only');
  assert.deepEqual(nets('spyreader'), ['spy'], 'the reader: the box’s network only');
  assert.deepEqual(nets('spyguard'), ['spy', 'spyout'], 'the guard: the box’s network and its way out');
  for (const s of ['server', 'server2', 'worker', 'postgres', 'redis', 'web']) assert.deepEqual(nets(s), ['default'], `${s}: never a spy network`);
  assert.match(block('spy'), /^    internal: true$/m, 'the box’s network has no way out');
  assert.match(block('spy'), /com\.docker\.network\.bridge\.gateway_mode_ipv4: isolated/, 'no address of this machine on it');
  assert.match(block('spy'), /com\.docker\.network\.bridge\.name: pxspy/, 'its bridge has the name deploy/install.sh checks');
  // the socket folders: the reader's door shared with the server (read only there), the control line with the guard
  assert.deepEqual(list('server', 'volumes')?.filter((v) => v.startsWith('spy')), ['spysock:/run/spy:ro']);
  assert.deepEqual(list('spyreader', 'volumes'), ['spyctl:/run/spyctl', 'spysock:/run/spy']);
  assert.deepEqual(list('spyguard', 'volumes'), ['spyctl:/run/spyctl']);
  assert.equal(list('spybrowser', 'volumes'), null, 'the box: no shared folder');
  for (const s of ['spybrowser', 'spyreader', 'spyguard']) {
    const b = block(s);
    assert.match(b, /^    read_only: true$/m, `${s}: read only`);
    assert.match(b, /^    cap_drop: \[ALL\]$/m, `${s}: no special rights`);
    assert.match(b, /^    profiles: \[spy\]$/m, `${s}: started apart from the site (deploy/install.sh)`);
    assert.match(b, /^    mem_limit: /m, `${s}: its own memory cap`);
    assert.doesNotMatch(b, /\$\{(?!APP_VERSION)|ports:/, `${s}: no secret, no open port`);
  }
  assert.match(block('server'), /SPY_BROWSER: unix:\/run\/spy\/reader\.sock/);
  // the server starts them only through deploy/spybox-start.sh, which keeps them only on a sealed network
  assert.match(readFileSync(join(ROOT, 'deploy/install.sh'), 'utf8'), /^bash deploy\/spybox-start\.sh "\$C" deploy\/\.env \|\| true$/m);
  const start = readFileSync(join(ROOT, 'deploy/spybox-start.sh'), 'utf8');
  assert.match(start, /net\.ipv6\.conf\.pxspy\.disable_ipv6 = 1' >\/etc\/sysctl\.d\//, 'no IPv6 address of this machine, after a restart too');
  assert.match(start, /ip -o addr show dev pxspy \| grep -q inet; then\n  off /, 'any address of this machine left there: the three stop');
  assert.match(start, /spybox-seal\.sh" on/, 'and this machine refuses the box’s network, after a restart too');
  assert.match(readFileSync(join(ROOT, 'deploy/spybox-seal.sh'), 'utf8'), /-w -I INPUT -i pxspy -j DROP/);
});

test('AI Spy start: « running » counts only the three spy boxes, never the site’s own (3 Dec 2026: OFF on the server)', () => {
  // the exact line of deploy/spybox-start.sh, run with a docker compose that lists the site's boxes too, as on the server
  const start = readFileSync(join(ROOT, 'deploy/spybox-start.sh'), 'utf8');
  const inner = /^\s*running=\$\((.+)\)$/m.exec(start)?.[1];
  assert.ok(inner, 'the line that lists the running boxes');
  const dir = mkdtempSync(join(tmpdir(), 'spyps-'));
  try {
    const fake = join(dir, 'compose');
    writeFileSync(fake, '#!/usr/bin/env bash\nprintf "postgres\\nredis\\nserver\\nspybrowser\\nspyguard\\nspyreader\\nweb\\n"\n', { mode: 0o755 });
    const out = execFileSync('bash', ['-c', `C=${JSON.stringify(fake)}; printf '%s' "$(${inner})"`], { encoding: 'utf8' });
    assert.equal(out, 'spybrowser spyguard spyreader ', 'the three, the way the check waits for them');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
