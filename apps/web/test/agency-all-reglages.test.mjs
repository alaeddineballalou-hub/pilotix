// A confirmation agency's « Tous les vendeurs » Confirmation must offer a chef d'équipe his Réglages gear, like the
// one-seller screen does. 10 Dec 2026, the owner as Moh-streameur (THE CLOSER, Agent manager): « where is the
// affectation ?? » — on « Tous les vendeurs » the bar had no « Réglages », so « Affectation de mon équipe » could only be
// reached by picking one seller first. This test reads AllConfirmation (pages/agency/work.tsx): every tab bar it shows
// gets the gear (`end`), and the gear's page is the Confirmation settings with the team card only.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';

const FILE = fileURLToPath(new URL('../src/pages/agency/work.tsx', import.meta.url));
const sf = ts.createSourceFile(FILE, readFileSync(FILE, 'utf8'), ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);

const fnNamed = (name) => {
  let found = null;
  const walk = (n) => {
    if (ts.isFunctionDeclaration(n) && n.name?.text === name) found = n;
    else ts.forEachChild(n, walk);
  };
  walk(sf);
  return found;
};

/** the JSX elements of this tag inside a node, with their attributes' names */
const jsxOf = (node, tag) => {
  const out = [];
  const walk = (n) => {
    if ((ts.isJsxSelfClosingElement(n) || ts.isJsxOpeningElement(n)) && n.tagName.getText(sf) === tag)
      out.push(n.attributes.properties.filter(ts.isJsxAttribute).map((a) => [a.name.getText(sf), a.initializer]));
    ts.forEachChild(n, walk);
  };
  walk(node);
  return out;
};

test('« Tous les vendeurs »: every Confirmation tab bar carries the Réglages gear', () => {
  const fn = fnNamed('AllConfirmation');
  assert.ok(fn, 'AllConfirmation is in pages/agency/work.tsx');
  const bars = jsxOf(fn, 'StageBar');
  assert.ok(bars.length > 0, 'AllConfirmation shows a tab bar');
  for (const attrs of bars) assert.ok(attrs.some(([k]) => k === 'end'), 'a StageBar of AllConfirmation without its Réglages gear (end)');
});

test('the gear opens the Confirmation settings with « Affectation de mon équipe » only', () => {
  const fn = fnNamed('AllConfirmation');
  const pages = jsxOf(fn, 'ConfSettings');
  assert.equal(pages.length, 1, 'AllConfirmation opens ConfSettings for #/confirmation/reglages');
  assert.ok(pages[0].some(([k, v]) => k === 'teamOnly' && v === undefined), 'only the team card there: <ConfSettings teamOnly />');
});

test('the gear is a chef d’équipe’s, and never on a store’s « Toutes les boutiques » (scope)', () => {
  let cfg = null;
  const walk = (n) => {
    if (ts.isVariableDeclaration(n) && n.name.getText(sf) === 'cfg') cfg = n.initializer?.getText(sf) ?? '';
    else ts.forEachChild(n, walk);
  };
  walk(fnNamed('AllConfirmation'));
  assert.ok(cfg, 'AllConfirmation decides its gear in `cfg`');
  for (const part of ['!scope', 'isChef(session)', "tabOn('confirmation', 'reglages')"]) assert.ok(cfg.includes(part), `the gear's rule keeps ${part}`);
});
