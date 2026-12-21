// docs/idempotency.md lists every outside door and stock or money action with its replay test (ledger S-12g):
// this test fails when a replay-*.test.ts file is not named there, or when the page names one that does not exist.
import assert from 'node:assert/strict';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';

const FILE = join(__dirname, '..', '..', '..', '..', 'docs', 'idempotency.md');

test('docs/idempotency.md names every replay test file, and only files that exist', () => {
  assert.ok(existsSync(FILE), 'docs/idempotency.md is missing');
  const page = readFileSync(FILE, 'utf8');
  const named = new Set([...page.matchAll(/replay-[a-z0-9-]+\.test\.ts/g)].map((m) => m[0]));
  // Tests run from dist/test: each replay-x.test.js there was built from src/test/replay-x.test.ts.
  const files = readdirSync(__dirname)
    .filter((f) => /^replay-[a-z0-9-]+\.test\.js$/.test(f))
    .map((f) => f.replace(/\.js$/, '.ts'));
  assert.ok(files.length >= 6, `expected the six S-12 replay test files, found ${files.length}`);
  for (const f of files) assert.ok(named.has(f), `${f} is not listed in docs/idempotency.md`);
  for (const f of named) assert.ok(files.includes(f), `docs/idempotency.md names ${f}, which does not exist`);
});
