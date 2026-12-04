// Check of S-15e2 (ledger): a browser error back to the real file and line, the site's source maps kept private.
// No server, no Redis, no database: the built server's sourcemaps.js (apps/server/dist), a small bundle made with esbuild
// (the site's own builder's), and scripts/private-maps.sh on a made-up site folder.
//   1. a place in a minified bundle (« /assets/x.js:1:N », as a stack gives it) → the real file, line and column
//   2. the message: every known place rewritten, an unknown file or a missing map left as it came, odd names never asked
//   3. the reader: only « <WEB_MAPS_URL>/assets/<file>.js.map », nothing without the setting, a missing map remembered
//   4. private-maps.sh: every map leaves the site folder; a « sourceMappingURL » line left in the site stops the build
//   5. the site's build makes no map unless WEB_PRIVATE_MAPS=1, and never for the demo (vite.config.ts)
//   node scripts/sourcemap-test.mjs
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const require = createRequire(join(ROOT, 'apps/web/package.json'));
let failed = 0;
function check(cond, label, extra) {
  console.log(`${cond ? '✓' : '✗'} ${label}${!cond && extra !== undefined ? ` — ${JSON.stringify(extra).slice(0, 400)}` : ''}`);
  if (!cond) failed++;
}
const step = (s) => console.log(`→ ${s}`);

const sm = createRequire(join(ROOT, 'apps/server/package.json'))(join(ROOT, 'apps/server/dist/sourcemaps.js'));
const esbuild = require('esbuild');

// ---------------------------------------------------------------- 1. a minified bundle and its map
step('1. a place in a minified bundle back to its file and line');
const tmp = mkdtempSync(join(tmpdir(), 'pilotix-maps-'));
// the layout of the repository: the map sits in apps/web/dist/assets, the sources in apps/web/src and packages/shared/src
const web = join(tmp, 'apps/web');
mkdirSync(join(web, 'src/pages'), { recursive: true });
mkdirSync(join(tmp, 'packages/shared/src'), { recursive: true });
writeFileSync(
  join(tmp, 'packages/shared/src/money.ts'),
  ['export function total(lines: number[]): number {', '  let t = 0;', '  for (const l of lines) t += l;', "  if (t < 0) throw new Error('SHARED_BOOM');", '  return t;', '}', ''].join('\n'),
);
writeFileSync(
  join(web, 'src/pages/Orders.tsx'),
  [
    "import { total } from '../../../../packages/shared/src/money';",
    '',
    'export function ordersPage(n: number) {',
    '  const lines = [n, 2, 3];',
    '  if (n === 7) {',
    "    throw new Error('PAGE_BOOM');",
    '  }',
    '  return total(lines);',
    '}',
    '(globalThis as any).ordersPage = ordersPage;',
    '',
  ].join('\n'),
);
const out = join(web, 'dist/assets/index-AbCdEf1234.js');
esbuild.buildSync({ entryPoints: [join(web, 'src/pages/Orders.tsx')], bundle: true, minify: true, sourcemap: 'external', outfile: out, format: 'esm', absWorkingDir: web });
const code = readFileSync(out, 'utf8');
const map = JSON.parse(readFileSync(`${out}.map`, 'utf8'));
// where a token is in the bundle (line and column 1-based, as a stack gives them)
function placeOf(token) {
  const at = code.indexOf(token);
  const before = code.slice(0, at).split('\n');
  return { line: before.length, column: before[before.length - 1].length + 1 };
}
const page = placeOf('PAGE_BOOM');
const pageSpot = sm.lookup(map, page.line, page.column);
check(pageSpot?.source === 'apps/web/src/pages/Orders.tsx' && pageSpot.line === 6, 'the page error → apps/web/src/pages/Orders.tsx line 6', pageSpot);
const shared = placeOf('SHARED_BOOM');
const sharedSpot = sm.lookup(map, shared.line, shared.column);
check(sharedSpot?.source === 'packages/shared/src/money.ts' && sharedSpot.line === 4, 'a shared error → packages/shared/src/money.ts line 4', sharedSpot);
check(sm.lookup(map, 999, 1) === null, 'a line the map does not have → nothing (no wrong place)');
check(sm.lookup(map, 0, 0) === null, 'line 0 → nothing');
let threw = false;
try {
  sm.lookup({ version: 2, sources: [], mappings: '' }, 1, 1);
} catch {
  threw = true;
}
check(threw, 'not a source map → refused');
check(sm.cleanSource('../../src/x.tsx') === 'apps/web/src/x.tsx', 'a source name from the repository root', sm.cleanSource('../../src/x.tsx'));
check(sm.cleanSource('../../../../node_modules/react-dom/cjs/x.js') === 'node_modules/react-dom/cjs/x.js', 'a package from node_modules/');
check(sm.cleanSource('/app/apps/web/src/x.tsx') === 'apps/web/src/x.tsx', 'the build box’s own folder never shown', sm.cleanSource('/app/apps/web/src/x.tsx'));
check(!sm.cleanSource('../../../../../../../../etc/passwd').startsWith('/'), 'never an absolute path');

// ---------------------------------------------------------------- 2. the message
step('2. the message: places rewritten, unknown ones left');
const asked = [];
const reader = async (file) => {
  asked.push(file);
  return file === 'index-AbCdEf1234.js' ? map : null;
};
const msg = `Erreur : PAGE_BOOM — ordersPage (/assets/index-AbCdEf1234.js:${page.line}:${page.column})`;
const mapped = await sm.mapPlaces(msg, reader);
check(mapped === `Erreur : PAGE_BOOM — ordersPage (apps/web/src/pages/Orders.tsx:6:${pageSpot.column})`, 'Chrome’s place → the real file and line', mapped);
const ff = await sm.mapPlaces(`PAGE_BOOM — ordersPage@/assets/index-AbCdEf1234.js:${page.line}:${page.column}`, reader);
check(ff.includes('ordersPage@apps/web/src/pages/Orders.tsx:6:'), 'Firefox’s place too', ff);
const old = 'Erreur : x — f (/assets/index-OldOld1234.js:1:50)';
check((await sm.mapPlaces(old, reader)) === old, 'a map that is not there (an older site) → the message as it came');
asked.length = 0;
const odd = 'x (/assets/..%2f.js:1:2) y (/assets/.hidden.js:1:2)';
check((await sm.mapPlaces(odd, reader)) === odd && !asked.length, 'odd file names are never asked for', asked);
const broken = async () => ({ version: 3, sources: ['a.ts'], mappings: '!!!' });
check((await sm.mapPlaces(msg, broken)) === msg, 'a broken map → the message as it came');
check((await sm.mapPlaces('no place here', reader)) === 'no place here', 'a message without a place → unchanged');

// ---------------------------------------------------------------- 3. the reader
step('3. the reader asks the web box for one file only');
const urls = [];
const fakeFetch = async (url) => {
  urls.push(url);
  if (url.endsWith('/assets/index-AbCdEf1234.js.map')) return new Response(JSON.stringify(map), { status: 200 });
  return new Response('not found', { status: 404 });
};
const r1 = sm.webMapReader('http://web:8079/', fakeFetch);
check((await r1('index-AbCdEf1234.js'))?.version === 3, 'a map read from <WEB_MAPS_URL>/assets/<file>.map');
check(urls[0] === 'http://web:8079/assets/index-AbCdEf1234.js.map', 'the exact address', urls);
await r1('index-AbCdEf1234.js');
check(urls.length === 1, 'kept in memory: not asked again', urls.length);
check((await r1('index-Missing123.js')) === null && (await r1('index-Missing123.js')) === null && urls.length === 2, 'a missing map: null, and not asked again for a while', urls);
check((await r1('../../etc/passwd.js')) === null && urls.length === 2, 'a path is never asked for');
check((await sm.webMapReader('', fakeFetch)('index-AbCdEf1234.js')) === null, 'no WEB_MAPS_URL (local, CI, demo) → nothing asked');
const notMap = sm.webMapReader('http://web:8079', async () => new Response('{"hello":1}', { status: 200 }));
check((await notMap('index-NotAMap1234.js')) === null, 'an answer that is not a map → null');
// the web box not answering at all (an update in progress) is asked again after 30 s; a 404 stays remembered 10 minutes
const realNow = Date.now;
try {
  const t0 = realNow();
  Date.now = () => t0;
  const asked3 = [];
  const flaky = sm.webMapReader('http://web:8079', async (u) => {
    asked3.push(u);
    if (u.includes('Down')) throw new TypeError('fetch failed');
    return new Response('not found', { status: 404 });
  });
  check((await flaky('index-Down1234.js')) === null && (await flaky('index-Down1234.js')) === null && asked3.length === 1, 'no answer: null, not asked again at once', asked3);
  await flaky('index-Gone1234.js');
  Date.now = () => t0 + 31_000;
  await flaky('index-Down1234.js');
  await flaky('index-Gone1234.js');
  check(asked3.filter((u) => u.includes('Down')).length === 2, 'no answer: asked again after 30 s', asked3);
  check(asked3.filter((u) => u.includes('Gone')).length === 1, 'a 404: still not asked again after 30 s', asked3);
} finally {
  Date.now = realNow;
}

// ---------------------------------------------------------------- 4. private-maps.sh
step('4. scripts/private-maps.sh: no map left in the site');
const sh = (args) => {
  try {
    return { code: 0, out: execFileSync('sh', [join(ROOT, 'scripts/private-maps.sh'), ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }) };
  } catch (e) {
    return { code: e.status ?? 1, out: `${e.stdout ?? ''}${e.stderr ?? ''}` };
  }
};
const site = join(tmp, 'site');
const kept = join(tmp, 'kept');
mkdirSync(join(site, 'assets'), { recursive: true });
writeFileSync(join(site, 'index.html'), '<!doctype html>');
writeFileSync(join(site, 'assets/index-AbCdEf1234.js'), 'console.log(1);\n');
writeFileSync(join(site, 'assets/index-AbCdEf1234.js.map'), JSON.stringify(map));
writeFileSync(join(site, 'assets/worker-ZzZz123456.js.map'), '{}');
const moved = sh([site, kept]);
check(moved.code === 0, 'the maps moved', moved.out);
check(!existsSync(join(site, 'assets/index-AbCdEf1234.js.map')) && !existsSync(join(site, 'assets/worker-ZzZz123456.js.map')), 'no map left in the site');
check(existsSync(join(kept, 'assets/index-AbCdEf1234.js.map')) && existsSync(join(kept, 'assets/worker-ZzZz123456.js.map')), 'both kept outside, same paths');
writeFileSync(join(site, 'assets/index-AbCdEf1234.js'), 'console.log(1);\n//# sourceMappingURL=index-AbCdEf1234.js.map\n');
const pointing = sh([site, join(tmp, 'kept2')]);
check(pointing.code !== 0, 'a « sourceMappingURL » line left in the site stops the build', pointing.out);
rmSync(join(site, 'assets/index-AbCdEf1234.js'));
writeFileSync(join(site, 'assets/index-AbCdEf1234.css'), 'body{}\n/*# sourceMappingURL=index-AbCdEf1234.css.map */\n');
check(sh([site, join(tmp, 'kept4')]).code !== 0, 'a style file’s « /*# sourceMappingURL » line stops the build too');
rmSync(join(site, 'assets/index-AbCdEf1234.css'));
writeFileSync(join(site, 'assets/index-AbCdEf1234.js'), 'const s = "//# sourceMappingURL= inside a string";\n');
check(sh([site, join(tmp, 'kept3')]).code === 0, 'the words inside the code (not a line of their own) do not stop it');

// ---------------------------------------------------------------- 5. the site's build settings
step('5. the site’s build: maps only for the server’s build, never for the demo');
const vite = readFileSync(join(ROOT, 'apps/web/vite.config.ts'), 'utf8');
check(/sourcemap: mode !== 'artifact' && process\.env\.WEB_PRIVATE_MAPS === '1' \? 'hidden' : false/.test(vite), 'vite.config.ts: « hidden » maps only with WEB_PRIVATE_MAPS=1, never for the artifact');
const docker = readFileSync(join(ROOT, 'deploy/web.Dockerfile'), 'utf8');
check(/WEB_PRIVATE_MAPS=1/.test(docker) && /private-maps\.sh apps\/web\/dist \/maps/.test(docker) && /COPY --from=build \/maps \/maps/.test(docker), 'web.Dockerfile: maps made, moved out of the site, kept in /maps');
check(/find \/srv -name '\*\.map'/.test(docker), 'web.Dockerfile: the build stops if a map is in /srv');
check(/\|\| \{[^}]*WEB_PRIVATE_MAPS=0 npm run build:server -w @pilotix\/web; \}/.test(docker), 'web.Dockerfile: a build that fails with maps runs again without them');
const caddy = readFileSync(join(ROOT, 'deploy/Caddyfile'), 'utf8');
check(/http:\/\/:8079 \{[\s\S]*?root \* \/maps/.test(caddy), 'Caddyfile: the maps only on port 8079, from /maps');
const compose = readFileSync(join(ROOT, 'deploy/docker-compose.yml'), 'utf8');
const ports = compose.match(/^\s+ports: .*$/gm) ?? [];
check(ports.length > 0 && ports.every((p) => !p.includes('8079')), 'docker-compose.yml never publishes port 8079', ports);
check(/WEB_MAPS_URL: http:\/\/web:8079/.test(compose), 'the server reads them from the web box');

rmSync(tmp, { recursive: true, force: true });
console.log(failed ? `\n${failed} check(s) failed` : '\nall checks passed');
process.exit(failed ? 1 : 0);
