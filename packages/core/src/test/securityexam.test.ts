// Security exam (ledger P1-03b): the exam's points and the server's doors live in one place, `@pilotix/shared ›
// security-exam.ts`. This file reads every route from the server's code and fails when the list and the code differ:
// a new route without its guard, a route gone but still listed, a route made public (or no longer public) without the
// list saying so, an upload door whose types or size limit changed. It also proves it would catch each of those.
import assert from 'node:assert/strict';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { DOOR_GUARDS, EXAM_DEFAULT_BODY_LIMIT, EXAM_DOORS, EXAM_POINTS, EXAM_UPLOADS } from '@pilotix/shared';

// dist/test → repo root
const ROOT = join(__dirname, '..', '..', '..', '..');
const read = (p: string) => readFileSync(join(ROOT, p), 'utf8');

/** The server's controllers and the path each puts before its routes (after the global /api). */
const CONTROLLERS = [
  { file: 'apps/server/src/api.ts', prefix: '', controller: '@Controller()', guard: 'AuthGuard' },
  { file: 'apps/server/src/mcp.ts', prefix: '', controller: '@Controller()', guard: 'AuthGuard' },
  { file: 'apps/server/src/platform.ts', prefix: 'platform/', controller: "@Controller('platform')", guard: 'PlatformGuard' },
] as const;

interface Route {
  key: string;
  paths: string[];
  public: boolean;
}

const METHODS = 'Get|Post|Put|Delete|Patch|All|Options|Head';

/**
 * Every route of one controller file: each `@Get(…)` / `@Post(…)` … with its paths, and whether `@Public()` is among the
 * decorators of the same method. A route decorator written in another shape (over two lines, a constant instead of
 * the path) is refused, so it can never slip past the list.
 */
export function routesOf(src: string, prefix: string): Route[] {
  const out: Route[] = [];
  let pub = false;
  let publics = 0;
  let inBlock = false;
  let pending: { method: string; paths: string[] }[] = [];
  for (const raw of src.split(/\r?\n/)) {
    let t = raw.trim();
    // block comments are skipped whole (a route written inside one is not a route)
    if (inBlock) {
      if (t.includes('*/')) inBlock = false;
      continue;
    }
    if (t.startsWith('/*')) {
      if (!t.includes('*/')) inBlock = true;
      continue;
    }
    if (!t || t.startsWith('//') || t.startsWith('*')) continue;
    // a decorator followed by a comment is read without the comment
    if (t.startsWith('@')) t = t.replace(/\s*\/\/.*$/, '');
    // « public » written any other way than a lone @Public() above a route is refused, never read as « needs a login »
    if (/\bPublic\b|SetMetadata\(\s*PUBLIC\b/.test(t) && t !== '@Public()' && !/^import\b|^export const (PUBLIC|Public)\b/.test(t))
      throw new Error(`a « public » mark the exam cannot read: ${t}`);
    if (t === '@Public()') {
      if (!/^  @/.test(raw)) throw new Error('@Public() outside a route (on a class?): the exam cannot read it');
      pub = true;
      publics++;
      continue;
    }
    if (new RegExp(`^@(${METHODS})\\b`).test(t)) {
      const m = new RegExp(`^@(${METHODS})\\((\\[?\\s*'[^']*'(?:\\s*,\\s*'[^']*')*\\s*\\]?)?\\)$`).exec(t);
      if (!m) throw new Error(`a route decorator the exam cannot read: ${t}`);
      const paths = [...(m[2] ?? '').matchAll(/'([^']*)'/g)].map((x) => `/api/${prefix}${x[1]}`.replace(/\/$/, ''));
      pending.push({ method: m[1].toUpperCase(), paths: paths.length ? paths : [`/api/${prefix}`.replace(/\/$/, '')] });
      continue;
    }
    // any other decorator above a method must be a known harmless one (a new kind of route, @Sse…, is refused)
    if (/^  @[A-Z]/.test(raw) && !/^@(HttpCode|Header|Redirect)\(/.test(t)) throw new Error(`a decorator the exam does not know above a method: ${t}`);
    // and on a class, only the known ones
    if (/^@[A-Z]/.test(raw) && !/^@(Controller|UseGuards|Module|Injectable|Catch)\(/.test(t)) throw new Error(`a class decorator the exam does not know: ${t}`);
    if (t.startsWith('@')) continue;
    if (pub && !pending.length) throw new Error('@Public() with no route under it');
    for (const r of pending) out.push({ key: `${r.method} ${r.paths[0]}`, paths: r.paths.slice(1), public: pub });
    pub = false;
    pending = [];
  }
  // every @Public() read went to a route
  const marked = (src.match(/^\s*@Public\(\)/gm) ?? []).length;
  if (marked !== publics) throw new Error(`${marked} @Public() in the file, ${publics} read`);
  return out;
}

function allRoutes(override?: { file: string; src: string }): Route[] {
  return CONTROLLERS.flatMap((c) => routesOf(override?.file === c.file ? override.src : read(c.file), c.prefix));
}

/** What differs between the routes and EXAM_DOORS (empty: the same). */
function differences(routes: Route[]): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  for (const r of routes) {
    if (seen.has(r.key)) out.push(`${r.key}: twice in the code`);
    seen.add(r.key);
    const door = EXAM_DOORS[r.key];
    if (!door) {
      out.push(`${r.key}: a new door, not in EXAM_DOORS (security-exam.ts): give it its guard`);
      continue;
    }
    if (JSON.stringify([...(door.paths ?? [])]) !== JSON.stringify(r.paths)) out.push(`${r.key}: its other paths differ (${r.paths.join(', ') || 'none'})`);
    if (DOOR_GUARDS[door.guard].public !== r.public)
      out.push(`${r.key}: ${r.public ? 'public' : 'needs a login'} in the code, guard « ${door.guard} » in EXAM_DOORS`);
  }
  for (const key of Object.keys(EXAM_DOORS)) if (!seen.has(key)) out.push(`${key}: in EXAM_DOORS, no longer in the code`);
  return out;
}

test('every route of the server is in EXAM_DOORS with a guard that matches its @Public()', () => {
  const routes = allRoutes();
  assert.ok(routes.length >= 120, `only ${routes.length} routes read: the reader is broken`);
  assert.deepEqual(differences(routes), []);
  // and each guard is a known one, pointing to a point of the exam
  for (const [key, d] of Object.entries(EXAM_DOORS)) {
    assert.ok(d.guard in DOOR_GUARDS, `${key}: unknown guard ${d.guard}`);
    assert.ok(DOOR_GUARDS[d.guard].point in EXAM_POINTS, `${key}: its guard's point is not in EXAM_POINTS`);
  }
});

test('the routes that are not public stand behind their controller’s login guard', () => {
  for (const c of CONTROLLERS) {
    const src = read(c.file);
    // the guard written on the controller class itself, right after @Controller(…)
    const esc = c.controller.replace(/[()]/g, (x) => `\\${x}`);
    assert.match(src, new RegExp(`\\n${esc}\\r?\\n@UseGuards\\(${c.guard}\\)\\r?\\n(export )?class `), `${c.file}: ${c.controller} then @UseGuards(${c.guard}) on the controller`);
    assert.equal(src.split('@Controller(').length - 1, 1, `${c.file}: one controller`);
  }
  // and both login guards let in without a session only what carries @Public() (PUBLIC metadata)
  for (const f of ['apps/server/src/api.ts', 'apps/server/src/platform.ts'])
    assert.match(read(f), /canActivate\(ctx: ExecutionContext\)[^{]*\{\r?\n\s*if \(this\.reflector\.getAllAndOverride<boolean>\(PUBLIC, \[ctx\.getHandler\(\), ctx\.getClass\(\)\]\)\) return true;/, f);
});

test('a new door, a door made public, a door gone: each one fails', () => {
  const api = read('apps/server/src/api.ts');
  const added = api.replace("  @Get('health')", "  @Get('debug/dump')\n  dump() {}\n\n  @Public()\n  @Get('health')");
  assert.notEqual(added, api);
  assert.ok(differences(allRoutes({ file: 'apps/server/src/api.ts', src: added })).some((d) => d.startsWith('GET /api/debug/dump: a new door')));
  // POST /api/rpc/:name made public
  const opened = api.replace("  @Post('rpc/:name')", "  @Public()\n  @Post('rpc/:name')");
  assert.notEqual(opened, api);
  assert.ok(differences(allRoutes({ file: 'apps/server/src/api.ts', src: opened })).some((d) => d.startsWith('POST /api/rpc/:name: public in the code')));
  // a public door that now needs a login is listed too (the list must say so)
  const closed = api.replace(/  @Public\(\)\r?\n  @Get\('legal'\)/, "  @Get('legal')");
  assert.notEqual(closed, api);
  assert.ok(differences(allRoutes({ file: 'apps/server/src/api.ts', src: closed })).some((d) => d.startsWith('GET /api/legal: needs a login')));
  const gone = api.replace(/  @Public\(\)\r?\n  @Get\('legal'\)/, '');
  assert.notEqual(gone, api);
  assert.ok(differences(allRoutes({ file: 'apps/server/src/api.ts', src: gone })).some((d) => d.startsWith('GET /api/legal: in EXAM_DOORS, no longer in the code')));
  // a second path added to a door
  const second = api.replace("@Post('rpc/:name')", "@Post(['rpc/:name', 's/:shop/rpc/:name'])");
  assert.ok(differences(allRoutes({ file: 'apps/server/src/api.ts', src: second })).some((d) => d.startsWith('POST /api/rpc/:name: its other paths differ')));
  // a route written in a shape the reader does not know is refused, never skipped
  assert.throws(() => routesOf("  @Get(DOOR)\n  x() {}\n", ''), /cannot read/);
});

/** Every .ts file under a folder (no dist, no node_modules). */
function tsFiles(dir: string): string[] {
  return readdirSync(join(ROOT, dir), { withFileTypes: true }).flatMap((e) =>
    e.isDirectory() ? (e.name === 'node_modules' || e.name === 'dist' ? [] : tsFiles(`${dir}/${e.name}`)) : e.name.endsWith('.ts') ? [`${dir}/${e.name}`] : [],
  );
}

test('no route lives outside the three controllers the exam reads', () => {
  const files = tsFiles('apps/server/src');
  assert.ok(files.length > 20);
  // a new controller file is a new set of doors: it must be added to CONTROLLERS (and its doors to EXAM_DOORS)
  const controllers = files.filter((f) => /^@Controller\(/m.test(read(f))).sort();
  assert.deepEqual(controllers, CONTROLLERS.map((c) => c.file).sort());
  // and no route added straight on the web server (Fastify) around Nest's routes
  const inControllers = new Set<string>(CONTROLLERS.map((c) => c.file));
  for (const f of files) if (!inControllers.has(f)) assert.deepEqual(rawRouteProblems(read(f)), [], `${f}: a route outside a controller`);
});

/**
 * Where a server file (not a controller) could add a door around Nest's routes: any `.use(` / `.route(`, any
 * `.get('/…')`-like call on a path, `fastify.<method>(`, and the web server itself (`getHttpAdapter()` /
 * `getInstance()`) used anywhere but the known places of main.ts (its hooks, its content-type parsers, the 5 functions
 * that add only hooks). Fail closed: a new use of the web server is added here on purpose, in the same commit.
 */
function rawRouteProblems(src: string): string[] {
  const out: string[] = [];
  if (/\.\s*(use|route)\s*\(/.test(src)) out.push('.use( or .route( on a server object');
  if (/\.\s*(get|post|put|patch|delete|all|head|options)\s*\(\s*['"`]\//.test(src)) out.push("a call with a path, like .get('/…')");
  if (/\bfastify\s*\.\s*(get|post|put|patch|delete|all|head|options)\s*\(/.test(src)) out.push('fastify.<method>(');
  // the web server reached another way: Nest's adapter host, Node's own server
  if (/HttpAdapterHost|getHttpServer|\.\s*httpAdapter\b/.test(src)) out.push('HttpAdapterHost / getHttpServer / .httpAdapter');
  // a method called by its name in brackets (x['get'](…), x[m](…)): no server file does it today
  if (/[\w)\]]\s*\[[^\]\n]+\]\s*\(/.test(src)) out.push('a method called through brackets');
  // the guards' files take the web server as `fastify` and may only add a hook on it (the hooks themselves: pinned below)
  if (/(?<![\w@/-])fastify\b(?!\s*\.\s*addHook\s*\(|\s*:)/.test(src.replace(/\/\/[^\n]*|\/\*[\s\S]*?\*\//g, ''))) out.push('fastify used for something else than addHook');
  // the web server's known uses, removed one by one; anything left is a new use
  const rest = src
    .replace(/\b(watchRequests|keepOnlyWhatIsSaid|guardTrap|guardRequests|guardPublicDoors)\(app\.getHttpAdapter\(\)\.getInstance\(\)(, [\w ,]+)?\)/g, '')
    .replace(/\bapp\s*\.getHttpAdapter\(\)\s*\.getInstance\(\)\s*\.(addHook|addContentTypeParser)\(/g, '');
  if (/getHttpAdapter|getInstance/.test(rest)) out.push('the web server (getHttpAdapter / getInstance) used in a new place');
  return out;
}

test('a route added around the controllers, in any of these shapes, is refused', () => {
  const main = read('apps/server/src/main.ts');
  assert.deepEqual(rawRouteProblems(main), [], 'main.ts as it is today passes');
  const shapes = [
    "const fx: any = app.getHttpAdapter().getInstance();\nfx.get('/api/zz', () => 1);",
    "app.getHttpAdapter().get('/api/zz', () => 1);",
    "(app as any).use('/api/zz', () => 1);",
    "(app.getHttpAdapter().getInstance() as any).get('/api/zz', () => 1);",
    "app.getHttpAdapter().getInstance().get('/api/zz', () => 1);",
    "app\n    .getHttpAdapter()\n    .getInstance()\n    .route({ method: 'GET', url: '/api/zz', handler: () => 1 });",
    "const h = app.getHttpAdapter();\nh.getInstance().addHook('onRequest', () => 1);",
    'fastify.post(PATH, () => 1);',
    'server.all(`/api/zz`, () => 1);',
    'app.use(handler);',
    'const ah = app.get(HttpAdapterHost);\nah.httpAdapter.get(PATHX, () => 1);',
    "(app as any)['get']('/zz', () => 1);",
    '(app as any)[m](PATHX, () => 1);',
    "app.getHttpServer().on('request', () => 1);",
    'fastify.register(plugin);',
  ];
  for (const sh of shapes) {
    const changed = main.replace("  app.setGlobalPrefix('api');", `  ${sh}\n  app.setGlobalPrefix('api');`);
    assert.notEqual(changed, main);
    assert.notDeepEqual(rawRouteProblems(changed), [], `not refused: ${sh}`);
  }
});

/**
 * A hook runs before every route and can answer a request itself, so a hook could be a door too. Every hook added on the
 * web server is listed here (file and hook name): a new one fails the build until it is read and added on purpose.
 */
const SERVER_HOOKS = [
  'apps/server/src/apistats.ts onRequest', // the request id and the time of each request (S-15b)
  'apps/server/src/apistats.ts onResponse',
  'apps/server/src/keeprule.ts onSend', // an answer that says nothing about caching: no-store (S-02a); it never answers itself
  'apps/server/src/main.ts onRoute', // the body limits per door (EXAM_UPLOADS)
  'apps/server/src/main.ts preValidation', // a body too big to check: 413
  'apps/server/src/ratelimit.ts onRequest', // the public doors' rate limits (S-04c)
  'apps/server/src/shields.ts onRequest', // a door switched off: 503 (P1-00)
  'apps/server/src/trap.ts onRequest', // the trap alarm (P1-01)
];

function hooksOf(file: string, src: string): string[] {
  const hooks = [...src.matchAll(/addHook\(\s*(['"`]?)(\w*)/g)].map((m) => {
    if (!m[1] || !m[2]) throw new Error(`${file}: a hook whose name the exam cannot read`);
    return `${file} ${m[2]}`;
  });
  return hooks;
}

test('every hook on the web server is a known one', () => {
  const files = tsFiles('apps/server/src');
  assert.deepEqual(files.flatMap((f) => hooksOf(f, read(f))).sort(), [...SERVER_HOOKS].sort());
  // a new hook that answers a request is refused until listed
  const main = read('apps/server/src/main.ts');
  const added = main.replace("  app.setGlobalPrefix('api');", "  app.getHttpAdapter().getInstance().addHook('onRequest', async (q: any, r: any) => { if (q.url === '/api/zz') r.send('x'); });\n  app.setGlobalPrefix('api');");
  assert.notDeepEqual(hooksOf('apps/server/src/main.ts', added).sort(), hooksOf('apps/server/src/main.ts', main).sort());
  assert.throws(() => hooksOf('x.ts', 'f.addHook(NAME, fn)'), /cannot read/);
});

test('a « public » mark or a route written in a shape the reader does not know is refused', () => {
  const refused = [
    "  @Public( )\n  @Post('x')\n  x() {}\n",
    "  @Public(true)\n  @Post('x')\n  x() {}\n",
    "  @SetMetadata(PUBLIC, true)\n  @Post('x')\n  x() {}\n",
    "@Public()\n@Controller()\nclass X {\n  @Post('x')\n  x() {}\n}\n",
    "  @Sse('x')\n  x() {}\n",
    "  @Post(\"x\")\n  x() {}\n",
    '  @Post(`x`)\n  x() {}\n',
    "  @Post(\n    'x',\n  )\n  x() {}\n",
  ];
  for (const src of refused) {
    let routes: Route[] | null = null;
    try {
      routes = routesOf(src, '');
    } catch {
      continue;
    }
    // read without an error: then it must at least be read as public (never a public door hidden as « needs a login »)
    assert.fail(`read without refusal: ${JSON.stringify(src)} → ${JSON.stringify(routes)}`);
  }
  // a route inside a block comment is not a route; a comment after a decorator is fine
  assert.deepEqual(routesOf("  /*\n  @Post('x')\n  */\n  @Public() // a page\n  @Get('y')\n  y() {}\n", ''), [{ key: 'GET /api/y', paths: [], public: true }]);
});

/** The body limit main.ts gives a path: the first `if (/re/.test(url)) route.bodyLimit = …` that matches, else the default. */
function bodyLimitOf(main: string, path: string): number {
  const url = path.replace(/:[a-zA-Z]+/g, 'x');
  for (const m of main.matchAll(/\/(\^[^\n]*?)\/\.test\(url\)\) route\.bodyLimit = ([\d\s*]+);/g)) {
    if (new RegExp(m[1]).test(url)) return m[2].split('*').reduce((a, n) => a * Number(n.trim()), 1);
  }
  const d = /bodyLimit: ([\d\s*]+),/.exec(main);
  return d ? d[1].split('*').reduce((a, n) => a * Number(n.trim()), 1) : NaN;
}

test('each upload door: its types and size limit in main.ts = EXAM_UPLOADS', () => {
  const main = read('apps/server/src/main.ts');
  assert.equal(bodyLimitOf(main, '/api/rpc/x'), EXAM_DEFAULT_BODY_LIMIT, 'the default body limit');
  // the content types the server reads as raw bytes, from its addContentTypeParser lines
  const raw = new Set<string>();
  for (const m of main.matchAll(/addContentTypeParser\((\[[^\]]*\]|'[^']*')/g)) for (const x of m[1].matchAll(/'([^']*)'/g)) raw.add(x[1]);
  const uploadTypes = new Set<string>();
  for (const [key, u] of Object.entries(EXAM_UPLOADS)) {
    assert.ok(EXAM_DOORS[key], `${key}: an upload door must be in EXAM_DOORS`);
    const path = key.split(' ')[1];
    assert.equal(bodyLimitOf(main, path), u.maxBytes, `${key}: size limit`);
    for (const t of u.types) {
      assert.ok(raw.has(t), `${key}: ${t} is not read as a file by main.ts`);
      uploadTypes.add(t);
    }
  }
  // a new raw type in main.ts must name its door here
  assert.deepEqual([...raw].sort(), [...uploadTypes].sort(), 'every raw content type of main.ts belongs to an upload door');
  // and every content-type parser of the server is one the line above could read (a regex or a constant is refused)
  const parsers = [...tsFiles('apps/server/src')].reduce((n, f) => n + (read(f).match(/addContentTypeParser\(/g) ?? []).length, 0);
  assert.equal([...main.matchAll(/addContentTypeParser\((\[[^\]]*\]|'[^']*'),/g)].length, parsers, 'a content-type parser written in a shape the exam cannot read');
  // the photo parser has no limit of its own: its route's limit applies (16 MB), anywhere else the server's 5 MB
  assert.match(main, /addContentTypeParser\(\['image\/jpeg', 'image\/png', 'image\/webp'\], \{ parseAs: 'buffer' \},/);
  // the routes with a limit of their own are the known ones (a new one is a new door with a bigger body: list it here)
  assert.deepEqual(
    [...main.matchAll(/\/(\^[^\n]*?)\/\.test\(url\)\) route\.bodyLimit = ([\d\s*]+);/g)].map((m) => `${m[1]} ${m[2].replace(/\s+/g, '')}`),
    [
      '^\\/api\\/(auth|platform\\/auth)\\/ 64*1024',
      '^\\/api\\/mcp\\/upload\\/ 16*1024*1024',
      '^\\/api\\/mcp(\\/|$) 256*1024',
      '^\\/api\\/(s\\/[^/]+\\/)?lp\\/ 64*1024',
      '^\\/api\\/(s\\/[^/]+\\/)?hooks\\/ 1024*1024',
      '^\\/api\\/(s\\/[^/]+\\/)?cm\\/video\\/ 9*1024*1024',
    ],
  );
  // the octet-stream parser keeps its own limit, the same as its door
  assert.match(main, new RegExp(`addContentTypeParser\\('application/octet-stream', \\{ parseAs: 'buffer', bodyLimit: 9 \\* 1024 \\* 1024 \\}`));
  assert.equal(EXAM_UPLOADS['PUT /api/cm/video/:id/:key'].maxBytes, 9 * 1024 * 1024);
  // a changed limit is caught
  assert.notEqual(bodyLimitOf(main.replace('route.bodyLimit = 16 * 1024 * 1024', 'route.bodyLimit = 64 * 1024 * 1024'), '/api/mcp/upload/:ticket'), EXAM_UPLOADS['POST /api/mcp/upload/:ticket'].maxBytes);
});

test('the exam has its 27 points, each with the files that hold it', () => {
  const points = Object.entries(EXAM_POINTS);
  assert.equal(points.length, 27);
  for (const [id, p] of points) {
    assert.ok(p.subject && p.check && p.expected, `${id}: subject, check and expected`);
    assert.ok(p.where.length > 0, `${id}: where it is checked`);
    for (const f of p.where) assert.ok(existsSync(join(ROOT, f)), `${id}: ${f} does not exist`);
  }
  // the points marked built name a part already done
  const done = new Set(['P1-02a', 'P1-02b', 'P1-02c', 'P1-03a', 'P1-03b', 'P1-03c', 'P1-03d', 'P1-03d2', 'P1-03e']);
  for (const [id, p] of points) if (p.built) assert.ok(done.has(p.part), `${id}: built by ${p.part}, not done yet`);
});
