// docs/order-transitions.md is written from the code (ledger P2-01): this test fails when the two differ, and when a side
// effect the file lists is no longer called by `setConf` / `setFollow` (modules/orders.ts).
import assert from 'node:assert/strict';
import { existsSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { DIRECT_WRITERS, orderMovesMarkdown, SIDE_EFFECTS } from '../ordermoves';

const ROOT = join(__dirname, '..', '..', '..', '..');
const FILE = join(ROOT, 'docs', 'order-transitions.md');

test('docs/order-transitions.md is what the code says', () => {
  const now = orderMovesMarkdown();
  if (process.env.UPDATE_ORDER_MOVES) writeFileSync(FILE, now);
  assert.ok(existsSync(FILE), 'docs/order-transitions.md is missing: UPDATE_ORDER_MOVES=1 npm test');
  assert.ok(readFileSync(FILE, 'utf8') === now, 'docs/order-transitions.md differs from the code: UPDATE_ORDER_MOVES=1 npm test, then check the diff');
});

test('every side effect listed is still called by its function', () => {
  const src = readFileSync(join(ROOT, 'packages', 'core', 'src', 'modules', 'orders.ts'), 'utf8');
  const body = (name: string) => {
    const i = src.indexOf(`export async function ${name}(`);
    assert.ok(i >= 0, `${name} not found in orders.ts`);
    return src.slice(i, src.indexOf('\n}\n', i));
  };
  for (const e of SIDE_EFFECTS) assert.match(body(e.in), new RegExp(`\\b${e.fn}\\(`), `${e.in} no longer calls ${e.fn}: change SIDE_EFFECTS in ordermoves.ts`);
});

test('a delivery status is written without setFollow only where DIRECT_WRITERS says why (P2-02)', () => {
  const files = (dir: string): string[] =>
    readdirSync(dir).flatMap((f) => {
      const p = join(dir, f);
      if (statSync(p).isDirectory()) return f === 'test' || f === 'seeds' ? [] : files(p);
      return p.endsWith('.ts') ? [p] : [];
    });
  const core = join(ROOT, 'packages', 'core', 'src');
  const found = new Map<string, number>();
  const update = /UPDATE\s+orders\b(?:\s+\w+)?\s+SET\b([\s\S]*?)\bWHERE\b/g;
  for (const f of [...files(core), ...files(join(ROOT, 'apps', 'server', 'src'))]) {
    const rel = f.startsWith(core) ? f.slice(core.length + 1).split('\\').join('/') : f;
    if (rel === 'modules/orders.ts' || rel.endsWith('seed.ts')) continue;
    const n = [...readFileSync(f, 'utf8').matchAll(update)].filter((m) => /(?<![\w.])follow_status\s*=/.test(m[1])).length;
    if (n) found.set(rel, n);
  }
  assert.deepEqual(Object.fromEntries([...found].sort()), Object.fromEntries(DIRECT_WRITERS.map((w) => [w.file, w.count]).sort()), 'a new direct write of follow_status: route it through setFollow, or add it to DIRECT_WRITERS (ordermoves.ts) with why');
});
