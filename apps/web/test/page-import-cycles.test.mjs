// No two pages import each other (ledger P4-03a, issues L6, 15 Dec 2026). « Pro » (pages/pro) and « Agences »
// (pages/agences) did: the products picker sat in agences/index.tsx and the Pro search in pro/index.tsx, each used by the
// other. The build then had to put pieces of both pages in one shared file and printed « Circular chunk: card -> index
// -> card »: every page's file must be fetchable on its own. The picker now has its own file (agences/picker.tsx).
// Here: the static imports between the app's files (`import … from './x'`, never `import('./x')`, which waits until it
// is used) must have no loop that goes through two different page folders.
import assert from 'node:assert/strict';
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const SRC = fileURLToPath(new URL('../src/', import.meta.url));
const EXT = ['.tsx', '.ts'];

function files(dir) {
  const out = [];
  for (const f of readdirSync(dir)) {
    const p = join(dir, f);
    if (statSync(p).isDirectory()) out.push(...files(p));
    else if (EXT.some((e) => f.endsWith(e)) && !f.endsWith('.d.ts')) out.push(p);
  }
  return out;
}

function resolveImport(from, spec) {
  const base = resolve(dirname(from), spec);
  for (const c of [base, ...EXT.map((e) => base + e), ...EXT.map((e) => join(base, 'index' + e))]) if (existsSync(c) && statSync(c).isFile()) return c;
  return null;
}

/** static imports only: `import … from '.…'` and `export … from '.…'` (type-only imports vanish from the build) */
function imports(file) {
  const src = readFileSync(file, 'utf8');
  const out = [];
  for (const m of src.matchAll(/^\s*(import|export)\s+(type\s+)?[^;]*?\bfrom\s+['"](\.[^'"]+)['"]/gm)) {
    if (m[2]) continue;
    const r = resolveImport(file, m[3]);
    if (r) out.push(r);
  }
  for (const m of src.matchAll(/^\s*import\s+['"](\.[^'"]+)['"]/gm)) {
    const r = resolveImport(file, m[1]);
    if (r) out.push(r);
  }
  return out;
}

// Loops already there on 15 Dec 2026 that the build does not complain about (the three files land in one shared file):
// listed so that a new loop fails, and so that this list is cut when one is untied (the test fails then too).
const KNOWN = [
  { pages: ['confirmation', 'orders', 'suivi'], files: ['pages/confirmation/History.tsx', 'pages/orders/OrderCard.tsx', 'pages/suivi/CourierPanel.tsx'] },
];

const pageOf = (f) => relative(SRC, f).replace(/\\/g, '/').match(/^pages\/([^/]+)\//)?.[1] ?? null;

test('no new import loop goes through two different page folders', () => {
  const all = files(SRC);
  const graph = new Map(all.map((f) => [f, imports(f)]));
  // strongly connected groups (Tarjan): a loop is a group of 2+ files
  let i = 0;
  const idx = new Map(), low = new Map(), on = new Set(), stack = [], loops = [];
  const visit = (v) => {
    idx.set(v, i); low.set(v, i); i++; stack.push(v); on.add(v);
    for (const w of graph.get(v) ?? []) {
      if (!idx.has(w)) { visit(w); low.set(v, Math.min(low.get(v), low.get(w))); }
      else if (on.has(w)) low.set(v, Math.min(low.get(v), idx.get(w)));
    }
    if (low.get(v) === idx.get(v)) {
      const g = [];
      let w;
      do { w = stack.pop(); on.delete(w); g.push(w); } while (w !== v);
      if (g.length > 1) loops.push(g);
    }
  };
  for (const f of all) if (!idx.has(f)) visit(f);
  const crossing = loops
    .map((g) => ({ pages: [...new Set(g.map(pageOf).filter(Boolean))].sort(), files: g.map((f) => relative(SRC, f).replace(/\\/g, '/')).sort() }))
    .filter((l) => l.pages.length > 1);
  assert.deepEqual(crossing, KNOWN, `pages that import each other: ${JSON.stringify(crossing, null, 1)}`);
});

test('the products picker lives in its own file, used by Agences and Pro', () => {
  const pro = readFileSync(join(SRC, 'pages/pro/index.tsx'), 'utf8');
  const ag = readFileSync(join(SRC, 'pages/agences/index.tsx'), 'utf8');
  assert.match(pro, /from '\.\.\/agences\/picker'/);
  assert.doesNotMatch(pro, /from '\.\.\/agences'/);
  assert.match(ag, /from '\.\/picker'/);
});
