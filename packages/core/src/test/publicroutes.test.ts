// docs/public-routes.md is written from the code (ledger P1-04, 14 Dec 2026): every `@Public()` door of the server
// (apps/server api.ts, mcp.ts, platform.ts) with what it reads or writes, its key and its limit. This test fails when the
// file differs from the code, or when a door has no description in `publicdoors.ts` (a new door without a login is
// always seen). To write it again: UPDATE_PUBLIC_ROUTES=1 npm test.
import assert from 'node:assert/strict';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { doorKey, PUBLIC_DOORS, PUBLIC_FILES, publicRoutesMarkdown, scanAllDoors, scanPublicDoors } from '../publicroutes';

// dist/test → repo root
const ROOT = join(__dirname, '..', '..', '..', '..');
const read = (p: string) => readFileSync(join(ROOT, p), 'utf8');
const FILE = join(ROOT, 'docs', 'public-routes.md');

test('docs/public-routes.md is what the code says', () => {
  const now = publicRoutesMarkdown(scanAllDoors(read));
  if (process.env.UPDATE_PUBLIC_ROUTES) writeFileSync(FILE, now);
  assert.ok(existsSync(FILE), 'docs/public-routes.md is missing: UPDATE_PUBLIC_ROUTES=1 npm test');
  // a Windows checkout may have CRLF line ends
  const saved = readFileSync(FILE, 'utf8').replace(/\r\n/g, '\n');
  assert.ok(saved === now, 'docs/public-routes.md differs from the code: UPDATE_PUBLIC_ROUTES=1 npm test, then check the diff');
});

test('every @Public() door has its description, and every description its door', () => {
  const doors = scanAllDoors(read);
  const keys = doors.map(doorKey);
  assert.equal(new Set(keys).size, keys.length, 'two doors with the same file, method and handler');
  const missing = keys.filter((k) => !PUBLIC_DOORS[k]);
  assert.deepEqual(missing, [], `doors without a line in packages/core/src/publicdoors.ts: ${missing.join(', ')}`);
  const stale = Object.keys(PUBLIC_DOORS).filter((k) => !keys.includes(k));
  assert.deepEqual(stale, [], `lines of publicdoors.ts whose door is gone: ${stale.join(', ')}`);
  for (const k of keys) {
    const d = PUBLIC_DOORS[k];
    assert.ok(d.does.trim() && d.key.trim() && d.limit.trim(), `${k}: an empty field`);
    assert.ok(['strong', 'medium', 'open'].includes(d.strength), `${k}: strength`);
  }
  // a handler that counts requests itself cannot be described as having no limit
  for (const door of doors)
    if (door.limits.length) assert.notEqual(PUBLIC_DOORS[doorKey(door)].limit, 'none', `${doorKey(door)} calls ${door.limits.join(', ')}: its « Limit » says none`);
});

test('the scan finds every @Public() of the server files, each with its route', () => {
  for (const { file, prefix } of PUBLIC_FILES) {
    const text = read(file);
    const marks = text.split(/\r?\n/).filter((l) => /^\s*@Public\(\)\s*$/.test(l)).length;
    assert.ok(marks > 0, file);
    // one door per route decorator: a @Public() with two decorators (none today) would count twice
    const doors = scanPublicDoors(file, text, prefix);
    assert.equal(new Set(doors.map((d) => `${d.handler}`)).size, marks, `${file}: one handler per @Public()`);
    for (const d of doors) assert.ok(d.paths.every((p) => p.startsWith(`/api/${prefix}`)), `${file}:${d.line}`);
  }
  // no @Public() anywhere else in the server (a new file with one must be added to PUBLIC_FILES)
  const { readdirSync } = require('node:fs') as typeof import('node:fs');
  const dir = join(ROOT, 'apps', 'server', 'src');
  const listed = PUBLIC_FILES.map((f) => f.file.replace(/^apps\/server\/src\//, ''));
  for (const f of readdirSync(dir).filter((x) => x.endsWith('.ts'))) {
    if (listed.includes(f) || f === 'public.ts') continue;
    assert.ok(!/@Public\(\)/.test(readFileSync(join(dir, f), 'utf8')), `apps/server/src/${f} has a @Public() door: add it to PUBLIC_FILES`);
  }
});

test('the scan reads a door, its paths, its handler and the limit calls in its body', () => {
  const src = [
    'class X {',
    '  @Public()',
    "  @Post(['lp/:slug/order', 's/:shop/lp/:slug/order'])",
    '  async landingOrder(@Body() body: any) {',
    "    if (await overLanding(ip, 'order')) return { ok: true };",
    '    return { ok: true };',
    '  }',
    '',
    '  @Public()',
    "  @Get('health')",
    '  health() {',
    '    return { ok: true };',
    '  }',
    '',
    '  @Post(\'auth/switch\')',
    '  switchStore() {',
    '    checkLogin(k, 1);',
    '  }',
    '}',
  ].join('\r\n');
  const doors = scanPublicDoors('apps/server/src/api.ts', src);
  assert.deepEqual(
    doors.map((d) => [d.line, d.method, d.paths, d.handler, d.limits]),
    [
      [3, 'POST', ['/api/lp/:slug/order', '/api/s/:shop/lp/:slug/order'], 'landingOrder', ['overLanding']],
      [10, 'GET', ['/api/health'], 'health', []],
    ],
  );
  assert.deepEqual(scanPublicDoors('apps/server/src/platform.ts', "  @Public()\n  @Post('auth/login')\n  async login() {\n  }\n", 'platform/')[0].paths, ['/api/platform/auth/login']);
  assert.throws(() => scanPublicDoors('x.ts', '  @Public()\n  private helper() {\n  }\n'), /without a route/);
});
