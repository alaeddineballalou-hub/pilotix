// End-to-end check of the wrong short « commander à nouveau » codes counted per address (ledger P1-04a, apps/server
// api.ts › REORDER_WRONG_MAX): a second server on the demo database (port 3050, its own Redis database so its counters
// start at zero, TRUST_PROXY=loopback so each test address is its own visitor). Below the limit every answer is the
// same as before (404 page, 410 page); a wrong code GET or POST, on the platform's address or a shop's own domain,
// counts; at the limit that address gets the same page with 429; another address, and the old long link, never.
//   DATABASE_URL=… REDIS_URL=… JWT_SECRET=… node scripts/reorder-codes-test.mjs   (after npm run seed:demo)
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const PORT = 3050;
const API = `http://localhost:${PORT}/api`;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const ok = (m) => console.log(`   ✓ ${m}`);
const MAX = Number(readFileSync(join(ROOT, 'apps/server/src/api.ts'), 'utf8').match(/export const REORDER_WRONG_MAX = (\d+);/)?.[1]);

const redis = new URL(process.env.REDIS_URL || 'redis://localhost:6379');
redis.pathname = '/6';
const server = spawn(process.execPath, [join(ROOT, 'apps/server/dist/main.js')], {
  env: { ...process.env, PORT: String(PORT), REDIS_URL: redis.toString(), TRUST_PROXY: 'loopback' },
  stdio: ['ignore', 'pipe', 'pipe'],
});
let log = '';
server.stdout.on('data', (d) => (log += d));
server.stderr.on('data', (d) => (log += d));

/** one request from `from`: its status and whether it is the reorder page (never JSON) */
async function hit(path, from, method = 'GET', host) {
  const r = await fetch(`${API}${path}`, { method, headers: { 'x-forwarded-for': from, ...(host ? { 'x-forwarded-host': host } : {}) } });
  const text = await r.text();
  return { status: r.status, page: /<html/i.test(text) && (r.headers.get('content-type') || '').includes('text/html') };
}
let n = 0;
const wrongCode = () => `Zz${String(n++).padStart(8, '0')}`;

try {
  console.log('\n■ Wrong « commander à nouveau » codes counted per address (P1-04a)');
  assert.ok(Number.isInteger(MAX) && MAX >= 50, `REORDER_WRONG_MAX read from api.ts: ${MAX}`);
  for (let i = 0; i < 60; i++) {
    if ((await fetch(`${API}/health`).catch(() => null))?.ok) break;
    await sleep(500);
  }

  // addresses new on each run (198.18.0.0/15, for tests): a second run within 15 minutes starts from zero too
  const net = `198.18.${Math.floor(Math.random() * 250)}`;
  const A = `${net}.71`;
  const first = [await hit(`/r/${wrongCode()}`, A), await hit('/r/short', A), await hit(`/r/${wrongCode()}`, A, 'POST'), await hit(`/s/no-such-shop/r/${wrongCode()}`, A)];
  assert.deepEqual(first.map((r) => r.status), [404, 404, 410, 404], 'below the limit: the same answers as before');
  assert.ok(first.every((r) => r.page), 'the reorder page, never JSON');
  ok('below the limit: the same 404 / 410 pages as before');

  // the rest of the limit, mixed: page and button, platform address and a domain no shop owns
  const doors = [(c) => hit(`/r/${c}`, A), (c) => hit(`/r/${c}`, A, 'POST'), (c) => hit(`/domain/r/${c}`, A, 'GET', 'no-shop.example'), (c) => hit(`/domain/r/${c}`, A, 'POST', 'no-shop.example')];
  const rest = [];
  for (let i = first.length; i < MAX; i++) rest.push((await doors[i % doors.length](wrongCode())).status);
  assert.ok(rest.every((s) => s === 404 || s === 410), `every wrong code before the limit answered as before: ${[...new Set(rest)]}`);
  ok(`${MAX} wrong codes from one address (GET and POST, platform address and own domain) answered as before`);

  for (const d of doors) {
    const r = await d(wrongCode());
    assert.equal(r.status, 429, 'at the limit: refused');
    assert.ok(r.page, 'still the reorder page, never JSON');
  }
  ok('the next ones, on every short-link door, get the same page with 429');

  const IPV6 = await hit(`/r/${wrongCode()}`, `2001:db8:${Math.floor(Math.random() * 65535).toString(16)}:bb::1`);
  assert.equal(IPV6.status, 404);
  const B = await hit(`/r/${wrongCode()}`, `${net}.72`);
  assert.equal(B.status, 404, 'another address is not counted with the first');
  const B2 = await hit(`/r/${wrongCode()}`, `${net}.72`, 'POST');
  assert.equal(B2.status, 410);
  ok('another address answers as before');

  const long = await hit(`/reorder/1/${'a'.repeat(64)}`, A);
  assert.equal(long.status, 200, 'the old long link is not part of this count');
  ok('the old long link (64-hex token) is not refused');

  console.log('\nAll wrong reorder code tests passed.');
} catch (e) {
  console.log(`   ✗ FAILED: ${e.message}`);
  console.log(log.split('\n').slice(-30).join('\n'));
  process.exitCode = 1;
} finally {
  server.kill('SIGTERM');
}
