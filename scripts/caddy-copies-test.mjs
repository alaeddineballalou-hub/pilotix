// S-01: see scripts/caddy-copies-test.sh. « --copy »: a stand-in for one copy of the website (what it answers, below).
import { createServer } from 'node:http';
import { connect } from 'node:net';

if (process.argv[2] === '--copy') {
  // /api/cut…: takes the request, then drops the connection without an answer; /api/seen?id=: how many times it came
  // (counted when it arrives: a second try may come without its body)
  const seen = {};
  createServer((req, res) => {
    const u = new URL(req.url, 'http://x');
    const id = u.searchParams.get('id');
    req.on('error', () => {});
    if (u.pathname === '/api/cut') seen[id] = (seen[id] ?? 0) + 1;
    req.resume().on('end', () => {
      if (u.pathname === '/api/cut') return req.socket.destroy();
      res.end(JSON.stringify({ copy: process.env.COPY, seen: seen[id] ?? 0 }));
    });
  }).listen(3000);
} else {
  const PORT = Number(process.env.PORT);
  const BASE = `http://localhost:${PORT}`;
  let failed = 0;
  const check = (ok, label, extra) => {
    console.log(`${ok ? '✓' : '✗'} ${label}${ok || extra === undefined ? '' : ` — ${JSON.stringify(extra).slice(0, 300)}`}`);
    if (!ok) failed++;
    if (!ok && process.env.GITHUB_ACTIONS) console.log(`::error title=Caddy, two copies::${label}`);
  };
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const ask = async (path, method = 'GET', body = method === 'GET' ? undefined : '{"a":1}') => {
    const t = Date.now();
    const r = await fetch(BASE + path, { method, body: body || undefined, signal: AbortSignal.timeout(20_000) }).catch((e) => ({ status: 0, text: async () => String(e) }));
    const text = await r.text();
    return { status: r.status, ms: Date.now() - t, text, data: text.startsWith('{') ? JSON.parse(text) : null };
  };
  for (let i = 0; i < 60 && (await ask('/api/x')).status !== 200; i++) await sleep(250);
  const copies = new Set();
  for (let i = 0; i < 10; i++) copies.add((await ask('/api/x')).data?.copy);
  check(copies.size === 2, 'both copies answer', [...copies]);

  // a visitor's broken uploads: a chunk whose size is no number; a body cut short
  const broken = (path, kind) => {
    const s = connect(PORT, 'localhost', () => {
      s.write(`POST ${path} HTTP/1.1\r\nHost: localhost:${PORT}\r\n${kind ? 'Transfer-Encoding: chunked\r\n\r\n5\r\nhello\r\nZZZ\r\n' : 'Content-Length: 5000\r\n\r\nhello'}`);
      setTimeout(() => s.destroy(), kind ? 1000 : 50);
    });
    s.on('error', () => {});
    s.resume();
  };
  for (const path of ['/api/x', '/live/x']) {
    const timer = setInterval(() => [0, 1, 1].forEach((k) => broken(path, k)), 100);
    const got = [];
    for (const end = Date.now() + 5000; Date.now() < end; await sleep(100)) got.push(await ask(path));
    clearInterval(timer);
    const slow = Math.max(...got.map((g) => g.ms));
    check(got.length > 30 && got.every((g) => g.status === 200) && slow < 1000, `30 broken uploads a second on ${path}: ${got.length} other requests answered, the slowest in ${slow} ms`, got.find((g) => g.status !== 200) ?? { n: got.length, slow });
  }

  // a request the copy took, then cut: an error, never a second try on the other copy (a GET may come twice to the same
  // one: Caddy's own connection does that, with one copy too)
  for (const [method, body] of [['POST', '{"a":1}'], ['POST', ''], ['PUT', '{"a":1}'], ['GET', '']]) {
    const id = `${method}${Date.now()}`;
    const r = await ask(`/api/cut?id=${id}`, method, body);
    await sleep(300);
    const by = {};
    for (let i = 0; i < 8; i++) { const { data } = await ask(`/api/seen?id=${id}`); by[data.copy] = data.seen; }
    const came = [by[1] ?? 0, by[2] ?? 0].sort();
    check(r.status === 502 && came[0] === 0 && (came[1] === 1 || (method === 'GET' && came[1] === 2)), `a ${method}${method !== 'GET' && !body ? ' without a body' : ''} cut in the middle: an error, never sent to the other copy`, { status: r.status, by });
  }
  console.log(failed ? `✗ ${failed} check(s) failed` : '✓ S-01: the Caddy rules for two copies');
  process.exit(failed ? 1 : 0);
}
