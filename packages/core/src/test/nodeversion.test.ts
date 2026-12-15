// Node 22 everywhere (ledger P3-04, 15 Dec 2026; docs/issues.md M8): `.nvmrc` holds the one Node version; the root
// `engines`, the lock file's copy of it, every GitHub workflow's `node-version` and every Dockerfile's `FROM node:`
// must say the same, so a local pass means the same Node as CI and the server. Read from the files, like
// webhookkeys.test.ts.
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';

// dist/test → repo root
const ROOT = join(__dirname, '..', '..', '..', '..');
const read = (p: string) => readFileSync(join(ROOT, p), 'utf8').replace(/\r\n/g, '\n');

const MAJOR = read('.nvmrc').trim();

test('.nvmrc holds one Node major version', () => {
  assert.match(MAJOR, /^\d+$/, '.nvmrc: a plain major version, e.g. 22');
});

test('the root engines and the lock file say the same Node', () => {
  assert.equal(JSON.parse(read('package.json')).engines?.node, `${MAJOR}.x`, 'package.json › engines.node');
  assert.equal(JSON.parse(read('package-lock.json')).packages?.['']?.engines?.node, `${MAJOR}.x`, 'package-lock.json › packages[""].engines.node');
});

test('every GitHub workflow sets up the same Node', () => {
  const dir = '.github/workflows';
  let seen = 0;
  for (const f of readdirSync(join(ROOT, dir)).filter((n) => /\.ya?ml$/.test(n))) {
    const text = read(`${dir}/${f}`);
    for (const m of text.matchAll(/node-version:\s*['"]?([^'"\s#]+)/g)) {
      seen++;
      assert.equal(m[1], MAJOR, `${dir}/${f}: node-version ${m[1]}`);
    }
    for (const m of text.matchAll(/node-version-file:\s*['"]?([^'"\s#]+)/g)) {
      seen++;
      assert.equal(m[1], '.nvmrc', `${dir}/${f}: node-version-file ${m[1]}`);
    }
  }
  assert.ok(seen > 0, 'no node-version found in the workflows');
});

test('every Dockerfile starts from the same Node', () => {
  const found: string[] = [];
  const walk = (rel: string) => {
    for (const e of readdirSync(join(ROOT, rel), { withFileTypes: true })) {
      if (e.name === 'node_modules' || e.name.startsWith('.') || e.name === 'dist') continue;
      const p = rel ? `${rel}/${e.name}` : e.name;
      if (e.isDirectory()) walk(p);
      else if (/Dockerfile/.test(e.name)) found.push(p);
    }
  };
  for (const top of ['apps', 'packages', 'scripts', 'deploy']) walk(top);
  // today: apps/server/Dockerfile, deploy/web.Dockerfile, deploy/spybrowser.Dockerfile
  assert.ok(found.length >= 3, `Dockerfiles found: ${found.join(', ')}`);
  for (const f of found) {
    for (const m of read(f).matchAll(/^FROM\s+node:([^\s]+)/gm)) {
      assert.match(m[1], new RegExp(`^${MAJOR}(-|$)`), `${f}: FROM node:${m[1]}`);
    }
  }
});
