// Webhook keys (ledger P1-04c, 14 Dec 2026; docs/webhook-keys.md): the five doors that take a key from the sender also
// take it in a header, nothing writes a request's address (and so a `?key=`) in a log, and the cron sample of Réglages
// sends its key in the header. Read from the source files, like publicroutes.test.ts.
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';

// dist/test → repo root
const ROOT = join(__dirname, '..', '..', '..', '..');
const read = (p: string) => readFileSync(join(ROOT, p), 'utf8').replace(/\r\n/g, '\n');

/** handler → the header it also reads its key from */
const HOOKS: Record<string, string> = {
  orderHook: 'x-webhook-key',
  courierHook: 'x-pilotix-key',
  smsHook: 'x-webhook-key',
  tiktokHook: 'x-webhook-key',
  cron: 'x-webhook-key',
};

/** The handler's whole method: from `async name(` to the next decorator of the class (or its end). */
function handlerOf(src: string, name: string): { signature: string; body: string } {
  const start = src.indexOf(`  async ${name}(`);
  assert.ok(start >= 0, `api.ts: handler ${name} not found`);
  const after = src.slice(start);
  const end = after.slice(1).search(/\n {2}(@|async |private |\/\*\*|}\n)/);
  const body = end >= 0 ? after.slice(0, end + 1) : after;
  return { signature: body.split('\n')[0], body };
}

test('each webhook door takes its key from the address or a header, and compares the one it got', () => {
  const api = read('apps/server/src/api.ts');
  for (const [name, header] of Object.entries(HOOKS)) {
    const { signature, body } = handlerOf(api, name);
    assert.match(signature, /@Query\('key'\) qkey: string/, `${name}: ?key= (senders that only take an address)`);
    assert.ok(signature.includes(`@Headers('${header}') hkey: string`), `${name}: header ${header}`);
    assert.match(body, /qkey \|\| hkey/, `${name}: the key compared is the address's, else the header's`);
  }
});

test('the access log of Caddy never keeps a key', () => {
  const caddy = read('deploy/Caddyfile')
    .split('\n')
    .map((l) => l.replace(/#.*$/, ''))
    .join('\n');
  const logs = caddy.split('\n').filter((l) => /^\s*log(\s|\{|$)/.test(l));
  if (logs.length) assert.match(caddy, /query\s*\{[^}]*\bdelete\s+key\b/, 'deploy/Caddyfile: a `log` directive without `request>uri query { delete key }`');
});

test("every line Caddy writes (its error line too) loses the key: address and headers (P1-04c3)", () => {
  const caddy = read('deploy/Caddyfile')
    .split('\n')
    .map((l) => l.replace(/#.*$/, ''))
    .join('\n');
  // the global options block (the first `{ … }` of the file, closed by a `}` alone at the start of a line)
  const global = /^\{\n([\s\S]*?)\n\}/m.exec(caddy)?.[1] ?? '';
  const log = /\n\tlog default \{\n([\s\S]*?)\n\t\}/.exec(`\n${global}`)?.[1] ?? '';
  assert.ok(log, 'deploy/Caddyfile: the global `log default { … }` is gone (Caddy’s error line would keep ?key= and the key headers)');
  assert.match(log, /format filter \{/, 'log default: format filter');
  assert.match(log, /request>uri query \{[^}]*\bdelete key\s*\n[^}]*\}/, 'log default: request>uri query { delete key }');
  for (const h of ['X-Webhook-Key', 'X-Pilotix-Key']) assert.match(log, new RegExp(`request>headers>${h} delete`), `log default: request>headers>${h} delete`);
  // P1-04c4: Meta's check of a webhook (hooks/meta, hooks/meta-app) carries the verify token in its address
  assert.match(log, /request>uri query \{[^}]*\bdelete hub\.verify_token\b[^}]*\}/, 'log default: request>uri query { delete hub.verify_token }');
  // the real proof (a forced 502, then the box's log read): scripts/caddy-test.mjs with CADDY_CONTAINER, in build.yml
  assert.ok(read('.github/workflows/build.yml').includes('CADDY_CONTAINER=caddytest node scripts/caddy-test.mjs'), 'build.yml: the Caddy log check runs');
});

test("the server never writes a request's address in its logs", () => {
  const dir = join(ROOT, 'apps', 'server', 'src');
  const files = readdirSync(dir).filter((f) => f.endsWith('.ts') && !f.endsWith('.test.ts'));
  assert.ok(files.length > 10, 'apps/server/src read');
  // any `.url` / `originalUrl` (a request's, however it is reached: req.url, getRequest().url, raw.url…)
  const address = /(\.\s*url\b|originalUrl)/;
  const writes = /\b(console\s*\.\s*(log|warn|error|info|debug)|\.(log|warn|error|debug|verbose|fatal)\s*\()/;
  const bad: string[] = [];
  for (const f of files) {
    const lines = readFileSync(join(dir, f), 'utf8').split(/\r?\n/);
    lines.forEach((l, i) => {
      if (writes.test(l) && address.test(l)) bad.push(`${f}:${i + 1}`);
    });
  }
  assert.deepEqual(bad, [], `a log line with the request's address (its ?key= would be written): ${bad.join(', ')}`);
  // Fastify's own request log (it writes every address) stays off
  const main = read('apps/server/src/main.ts');
  const adapter = /new FastifyAdapter\(\{([^)]*)\}\)/.exec(main);
  assert.ok(adapter, 'main.ts: new FastifyAdapter({…}) not found');
  assert.doesNotMatch(adapter[1], /\blogger\s*:/, "main.ts: Fastify's request log turned on");
});

test("the cron sample of Réglages sends the key in the header, never in the address", () => {
  const page = read('apps/web/src/pages/admin/Reglages.tsx');
  assert.ok(page.includes('-H "x-webhook-key: ${key || \'CLE\'}" "${shopApi(publicBase())}/hooks/cron"'), 'Reglages.tsx: the curl line with the header');
  assert.ok(!/hooks\/cron\?key=/.test(page), 'Reglages.tsx: a cron address with ?key=');
});

test('docs/webhook-keys.md names every door and how its key is changed', () => {
  const doc = read('docs/webhook-keys.md');
  for (const path of ['/api/hooks/orders/:channel', '/api/hooks/courier/:companyId', '/api/hooks/sms', '/api/hooks/tiktok', '/api/hooks/cron']) assert.ok(doc.includes(path), `docs/webhook-keys.md: ${path}`);
  for (const proc of ['admin.channels.rotateKey', 'admin.webhook.rotate', 'admin.cron.rotate', 'delivery.webhookOff', 'delivery.webhookOn', 'notify.rotateHookKey', 'dellal.rotateVerifyToken']) assert.ok(doc.includes(proc), `docs/webhook-keys.md: ${proc}`);
});
