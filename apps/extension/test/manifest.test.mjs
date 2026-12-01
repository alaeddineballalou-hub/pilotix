// Pilotix extension: manifest.json as the Chrome Web Store takes it (the owner's choice, 1 Dec 2026: Pilotix on the store,
// « Non répertoriée », so Chrome updates it by itself). Run: node apps/extension/test/manifest.test.mjs
// The store refuses a package whose name or description is too long, and a file the manifest names must be in the zip.
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { test } from 'node:test';

const dir = new URL('../', import.meta.url);
const m = JSON.parse(readFileSync(new URL('manifest.json', dir), 'utf8'));
const has = (p) => existsSync(new URL(p, dir));

test('name, description and version fit the Chrome Web Store', () => {
  assert.equal(m.manifest_version, 3);
  assert.ok(m.name.length <= 75, `name: ${m.name.length} characters, 75 at most`);
  assert.ok(m.description.length <= 132, `description: ${m.description.length} characters, 132 at most (the store's summary)`);
  assert.match(m.version, /^\d+(\.\d+){0,3}$/, 'one to four numbers with dots');
  assert.equal(m.version, JSON.parse(readFileSync(new URL('package.json', dir), 'utf8')).version, 'package.json says the same version');
});

test('every file the manifest names is in the folder (the zip is this folder)', () => {
  const files = [
    m.background.service_worker,
    m.action.default_popup,
    ...Object.values(m.icons),
    ...Object.values(m.action.default_icon),
    ...m.content_scripts.flatMap((c) => [...(c.js ?? []), ...(c.css ?? [])]),
    ...m.web_accessible_resources.flatMap((w) => w.resources),
  ];
  for (const f of files) assert.ok(has(f), `${f} is missing`);
  assert.ok(m.icons['128'], 'a 128 px icon: the store shows it');
});

test('no code from elsewhere: extension pages run only their own scripts', () => {
  assert.equal(m.content_security_policy.extension_pages, "script-src 'self'; object-src 'self'");
});
