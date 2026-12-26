// docs/table-writers.md is written from the code (ledger S-13): this test fails when the two differ, so a file that starts
// writing a table is always seen in that file's diff. To write it again: UPDATE_TABLE_WRITERS=1 npm test.
import assert from 'node:assert/strict';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { ALL_SHOP_TABLES, BY_HAND, ROOT, scanAll, scanFile, sourceFiles, stepNames, tableWritersMarkdown, writersOf } from './tablewriters';

const FILE = join(ROOT, 'docs', 'table-writers.md');
const files = sourceFiles();
const scan = scanAll(files);
const writes = (code: string, steps?: Set<string>) => scanFile('x.ts', code, steps).writes.map((w) => `${w.verb} ${w.table}`);

test('docs/table-writers.md is what the code says', () => {
  const now = tableWritersMarkdown(scan);
  if (process.env.UPDATE_TABLE_WRITERS) writeFileSync(FILE, now);
  assert.ok(existsSync(FILE), 'docs/table-writers.md is missing: UPDATE_TABLE_WRITERS=1 npm test');
  // a Windows checkout may have CRLF line ends
  const saved = readFileSync(FILE, 'utf8').replace(/\r\n/g, '\n').split('\n');
  const lines = now.split('\n');
  const differ = [...lines.filter((l) => !saved.includes(l)).map((l) => `+ ${l}`), ...saved.filter((l) => !lines.includes(l)).map((l) => `- ${l}`)];
  assert.ok(
    saved.join('\n') === now,
    `who writes which table changed. Is there a module that owns this table (AGENTS.md §5)? Then call it. Else UPDATE_TABLE_WRITERS=1 npm test and commit docs/table-writers.md:\n${differ.slice(0, 20).join('\n')}`,
  );
});

test('every write of the code is read, and its table is one the code creates', () => {
  assert.deepEqual(scan.unread, [], 'a write the reader does not understand: write it as one text, or teach tablewriters.ts');
  assert.deepEqual([...new Set(scan.byHand)].sort(), Object.keys(BY_HAND).sort(), 'BY_HAND of tablewriters.ts: a table’s name it cannot work out, or a line no longer used');
  const unknown = [...writersOf(scan.writes).keys()].filter((t) => t !== ALL_SHOP_TABLES && !scan.tables.has(t));
  assert.deepEqual(unknown, [], 'not a table of the database steps');
});

test('a file that starts writing another module’s table changes the document', () => {
  const file = 'modules/tickets.ts';
  const before = tableWritersMarkdown(scan);
  const planted = new Map(files).set(file, `${files.get(file)}\nexport const planted = (db: any) => db.query('UPDATE cash_moves SET amount = 0');\n`);
  const after = tableWritersMarkdown(scanAll(planted));
  const line = (doc: string) => doc.split('\n').find((l) => l.startsWith('| `cash_moves` |'))!;
  assert.ok(!line(before).includes(file));
  assert.ok(line(after).includes(`\`${file}\` (change)`));
});

test('the reader: every way the code writes a table', () => {
  assert.deepEqual(writes('q(`INSERT INTO orders (a) VALUES (1) ON CONFLICT (a) DO UPDATE SET a = 2`)'), ['add orders']);
  assert.deepEqual(writes("q('update orders o set a = 1')"), ['change orders']);
  assert.deepEqual(writes('q(`UPDATE ONLY public.orders AS o\n SET a = 1`)'), ['change orders']);
  assert.deepEqual(writes('q(`WITH x AS (DELETE FROM stock RETURNING id) INSERT INTO "platform"."audit" SELECT 1`)'), ['add platform.audit', 'delete stock']);
  assert.deepEqual(writes("q('UPDATE orders ' + 'SET a = ' + n + ' WHERE id = 1')"), ['change orders']);
  assert.deepEqual(writes('q(`SELECT 1 ${ok ? `; DELETE FROM stock` : ""}`)'), ['delete stock']);
  assert.deepEqual(writes('q(`TRUNCATE stock`); q(`MERGE INTO orders USING x ON true`)'), ['delete stock', 'change orders']);
  // not writes
  assert.deepEqual(writes('q(`SELECT 1 FROM orders FOR UPDATE`); q(`SELECT 1 -- UPDATE orders SET a = 1\n`); // DELETE FROM stock'), []);
  // a quoted value is not a comment
  assert.deepEqual(writes(`q("SELECT '--' AS x; DELETE FROM stock")`), ['delete stock']);
  // a database step; the same name inside a function is not one
  assert.deepEqual(writes('const f = () => { const P9 = `DELETE FROM stock`; q(P9); }', new Set(['P9'])), ['delete stock']);
  assert.deepEqual(writes('const P9 = `DELETE FROM stock`', new Set(['P9'])), []);
});

test('the reader: a table’s name written elsewhere in the file', () => {
  assert.deepEqual(writes('const T = "stock"; q(`DELETE FROM ${T}`)'), ['delete stock']);
  assert.deepEqual(writes('const T = { a: "stock", b: "orders" }; q(`DELETE FROM ${T[k]}`); q(`DELETE FROM ${T.b}`)'), ['delete stock', 'delete orders', 'delete orders']);
  assert.deepEqual(writes('const t = a ? "stock" : "orders"; q(`UPDATE ${t} SET a = 1`)'), ['change stock', 'change orders']);
  assert.deepEqual(writes('for (const t of ["stock", "orders"]) q(`UPDATE ${t} SET a = 1`)'), ['change stock', 'change orders']);
  assert.deepEqual(writes('const f = (t: string) => q(`DELETE FROM ${t}`); f("stock"); for (const [t, c] of [["orders", "x"]] as const) f(t);'), ['delete stock', 'delete orders']);
  // what the file does not say is never left out in silence
  for (const code of ['export const f = (t: string) => q(`DELETE FROM ${t}`); f("stock");', 'let t = "stock"; q(`DELETE FROM ${t}`)', 'const f = (t: string) => q(`DELETE FROM ${t}`); list.map(f); f("stock");']) {
    const s = scanFile('x.ts', code);
    assert.deepEqual([s.writes, s.byHand], [[], ['x.ts › ${t}']], code);
  }
  assert.equal(scanFile('x.ts', 'const v = "UPDATE "; q(v)').unread.length, 1);
  assert.equal(scanFile('x.ts', 'q(["DELETE FROM", t].join(" "))').unread.length, 1);
});

test('the platform’s database steps are found, and only them', () => {
  const steps = stepNames(files);
  assert.ok(steps.has('P001') && steps.has('SHIELDS_SQL'));
  assert.throws(() => stepNames(new Map([['a.ts', 'const A_SQL = ``; const PLATFORM_MIGRATIONS = [["p", A_SQL]];'], ['b.ts', 'const A_SQL = `DELETE FROM stock`;']])), /A_SQL/);
});
