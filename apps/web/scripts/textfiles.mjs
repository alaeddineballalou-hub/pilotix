// Which French text files each part of the app needs (ledger P4-03b1, issues L2, 16 Dec 2026).
//
// The French texts (src/locales/fr, 66 files, about 1.1 MB) all sat in the app's first file, for every page. Now only the
// texts of the app's frame (what main.tsx reaches without waiting: menu, login, the order card…) stay there; each page
// fetches its other files with its code (lib/i18n.ts › textsFor, pages/registry.tsx).
//
// What a file of code needs is read from its text: any quoted text that starts with a text file's name and a dot or a
// colon (« 'orders.tabs.all' », « `spy.set.src.${x}` », « const K = 'comptes.' »). A part needs the files of every code
// file it reaches through its imports (`import('./x')` too, the page loads it itself later). Reading too much only puts a
// file in a bigger download; a key the reading misses is caught at run time (lib/i18n.ts: the missing file is fetched and
// the page draws again).
//
// Run `node apps/web/scripts/textfiles.mjs` after changing which texts a page uses: it writes src/lib/textfiles.gen.ts.
// apps/web/test/textfiles.test.mjs (CI « Web ») fails while that file is out of date.
import { existsSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const WEB = fileURLToPath(new URL('../', import.meta.url));
const SRC = join(WEB, 'src');
const SHARED = fileURLToPath(new URL('../../../packages/shared/src/', import.meta.url));
const EXT = ['.tsx', '.ts'];
export const GEN = join(SRC, 'lib', 'textfiles.gen.ts');

/** The files whose own `import('./x')` wait for that part's texts (withTexts): their lazy parts are not in the frame. */
const GATES = ['main.tsx', 'pages/registry.tsx'].map((f) => join(SRC, f));

const rel = (f) => relative(SRC, f).replace(/\\/g, '/');
export const TEXT_FILES = readdirSync(join(SRC, 'locales', 'fr'))
  .filter((f) => f.endsWith('.json'))
  .map((f) => f.slice(0, -5))
  .sort();
const KEY = new RegExp(`['"\`](${TEXT_FILES.join('|')})[.:]`, 'g');

function codeFiles(dir) {
  const out = [];
  for (const f of readdirSync(dir)) {
    const p = join(dir, f);
    if (statSync(p).isDirectory()) out.push(...codeFiles(p));
    else if (EXT.some((e) => f.endsWith(e)) && !f.endsWith('.d.ts')) out.push(p);
  }
  return out;
}

function resolveImport(from, spec) {
  const base = resolve(dirname(from), spec.replace(/\.js$/, ''));
  for (const c of [base, ...EXT.map((e) => base + e), ...EXT.map((e) => join(base, 'index' + e))]) if (existsSync(c) && statSync(c).isFile()) return c;
  return null;
}

let defs;
/** name → the shared package's file that defines it */
function sharedDefs() {
  if (!defs) {
    defs = new Map();
    for (const f of codeFiles(SHARED)) {
      for (const m of readFileSync(f, 'utf8').matchAll(/^export\s+(?:declare\s+)?(?:async\s+)?(?:const|let|var|function\*?|class|enum)\s+([\w$]+)/gm)) {
        defs.set(m[1], [...(defs.get(m[1]) ?? []), f]);
      }
    }
  }
  return defs;
}

const cache = new Map();
function read(file) {
  let r = cache.get(file);
  if (!r) {
    const src = readFileSync(file, 'utf8');
    const stat = [], lazy = [];
    // in the shared package, `export … from` only passes names on: the file that defines a name is found by its name
    const inShared = !relative(SHARED, file).startsWith('..');
    for (const m of src.matchAll(/^\s*(import|export)\s+(type\s+)?[^;]*?\bfrom\s+['"](\.[^'"]+)['"]/gm)) if (!m[2] && !(inShared && m[1] === 'export')) stat.push(m[3]);
    for (const m of src.matchAll(/^\s*import\s+['"](\.[^'"]+)['"]/gm)) stat.push(m[1]);
    for (const m of src.matchAll(/\bimport\(\s*['"](\.[^'"]+)['"]\s*\)/g)) lazy.push(m[1]);
    const res = (l) => l.map((s) => resolveImport(file, s)).filter(Boolean);
    // the shared package: the files that define the names imported from it (their keys are shown by who imports them)
    const shared = [];
    for (const m of src.matchAll(/^\s*import\s+(type\s+)?\{([^}]*)\}\s*from\s+['"]@pilotix\/shared['"]/gm)) {
      if (m[1]) continue;
      for (const n of m[2].split(',')) {
        const name = n.trim().replace(/^type\s+/, '').split(/\s+as\s+/)[0];
        if (name && !/^type\s/.test(n.trim())) shared.push(...(sharedDefs().get(name) ?? []));
      }
    }
    r = { stat: [...res(stat), ...shared], lazy: res(lazy), texts: new Set([...src.matchAll(KEY)].map((m) => m[1])) };
    cache.set(file, r);
  }
  return r;
}

/** every code file reached from `starts`; `import('./x')` followed except in the gates' own code */
function reach(starts) {
  const seen = new Set();
  const todo = [...starts];
  while (todo.length) {
    const f = todo.pop();
    if (seen.has(f)) continue;
    seen.add(f);
    const r = read(f);
    todo.push(...r.stat);
    if (!GATES.includes(f)) todo.push(...r.lazy);
  }
  return seen;
}
const textsOf = (files) => new Set([...files].flatMap((f) => [...read(f).texts]));

/** The parts that wait for their texts: `P('<path>', () => import(…))` and `withTexts('<path>', () => import(…))` in the gates. */
export function gatedParts() {
  const parts = new Map();
  for (const g of GATES) {
    const src = readFileSync(g, 'utf8');
    for (const m of src.matchAll(/\bP\('([^']+)',\s*\(\) => import\('([^']+)'\)/g)) parts.set(m[1], resolveImport(g, m[2]));
    for (const m of src.matchAll(/withTexts\('([^']+)',\s*\(\) => import\('([^']+)'\)/g)) parts.set(m[1], resolveImport(g, m[2]));
  }
  return parts;
}

export function compute() {
  // the frame: main.tsx and what it reaches without a gate (with the shared package's files whose names it imports)
  const frame = textsOf(reach([join(SRC, 'main.tsx')]));
  const parts = {};
  for (const [key, file] of gatedParts()) {
    if (!file || rel(file).replace(/(\/index)?\.tsx?$/, '') !== key) throw new Error(`the part '${key}' must import src/${key}`);
    parts[key] = [...textsOf(reach([file]))].filter((t) => !frame.has(t)).sort();
  }
  return { frame: [...frame].sort(), parts };
}

export function render({ frame, parts }) {
  const lines = [
    '// Written by apps/web/scripts/textfiles.mjs (`node apps/web/scripts/textfiles.mjs`): do not edit by hand.',
    "// The frame's French texts (in the app's first file) and the other French files each part fetches with its code.",
    '// apps/web/test/textfiles.test.mjs fails while this file is out of date.',
    '',
    'type Files = Record<string, { default: Record<string, unknown> }>;',
    '',
    'export const FRAME_FR = import.meta.glob(',
    '  [',
    ...frame.map((t) => `    '../locales/fr/${t}.json',`),
    '  ],',
    '  { eager: true },',
    ') as Files;',
    '',
    "/** the other French files, each fetched on its own when a part needs it (or when a text of it is missing) */",
    'export const LATER_FR = import.meta.glob(',
    '  [',
    "    '../locales/fr/*.json',",
    ...frame.map((t) => `    '!../locales/fr/${t}.json',`),
    '  ],',
    ') as Record<string, () => Promise<Files[string]>>;',
    '',
    'export const PART_TEXTS: Record<string, string[]> = {',
    ...Object.keys(parts)
      .sort()
      .map((k) => `  '${k}': [${parts[k].map((t) => `'${t}'`).join(', ')}],`),
    '};',
    '',
  ];
  return lines.join('\n');
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  writeFileSync(GEN, render(compute()));
  console.log(`written ${rel(GEN)}`);
}
