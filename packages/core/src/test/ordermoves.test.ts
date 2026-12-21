// docs/order-transitions.md is written from the code (ledger P2-01): this test fails when the two differ, and when a side
// effect the file lists is no longer called by `setConf` / `setFollow` (modules/orders.ts).
import assert from 'node:assert/strict';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { orderMovesMarkdown, SIDE_EFFECTS } from '../ordermoves';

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
