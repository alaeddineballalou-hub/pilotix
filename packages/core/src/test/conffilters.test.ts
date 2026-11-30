// Confirmation › « Filtres » (the owner, 30 Nov 2026). With « Toutes les boutiques », the list never loads one
// boutique's agents and products (each boutique has its own ids), so its own « Agent » and « Produit » fields had
// nothing to pick — while the same filters, each boutique's, stood in a second bar above the list. Now the list's
// « Filtres » holds the boutiques' own fields, and there is no second bar. « Score client » is no filter there. On a
// phone, its fields were drawn on each other (Wilaya under Agent, Équipe under Produit…): one per line now.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';

const WEB = join(__dirname, '..', '..', '..', '..', 'apps/web/src');
const read = (f: string) => readFileSync(join(WEB, f), 'utf-8');
/** the text of `export function <name>` up to its closing brace at the start of a line */
function fn(src: string, name: string): string {
  const at = src.indexOf(`export function ${name}(`);
  assert.notEqual(at, -1, `${name} not found`);
  return src.slice(at, src.indexOf('\n}\n', at));
}

test('« Toutes les boutiques » › Confirmation: the list’s « Filtres » lists every boutique’s agents, teams and products', () => {
  const conf = read('pages/confirmation/index.tsx');
  // (why: one boutique's lists are not loaded over several boutiques)
  assert.match(conf, /useRpc\('confirmation\.meta', \{\}, \{ enabled: !combined/);
  assert.match(conf, /useRpc\('confirmation\.catalog', \{\}, \{ enabled: !combined/);
  // so the « Filtres » panel shows the boutiques' own fields in place of one boutique's
  assert.match(conf, /combined\?\.filters \? \(\s*(\/\/[^\n]*\n\s*)?combined\.filters\.fields\(\[[^\]]*'agent'[^\]]*'team'[^\]]*'product'/);
  // the boutiques' page gives them, and nothing else stands over the list but the boutiques' chips
  const all = fn(read('pages/boutiques/all.tsx'), 'BoutiquesConfirmation');
  assert.match(all, /filters: \{ fields: \(show\) => <AllFields f=\{f\} set=\{set\} show=\{show\} \/>, count: allCount\(f\), clear \}/);
  assert.doesNotMatch(all, /<AllBar/, 'a second filter bar over the Confirmation list');
  // and the list of every boutique passes them on
  assert.match(fn(read('pages/agency/work.tsx'), 'AllConfirmation'), /filters: scope\?\.filters/);
});

test('Confirmation › « Filtres » on a phone: one field per line (the bar’s two columns put them on each other)', () => {
  const css = read('styles/legacy.css');
  assert.match(css, /@media \(max-width: 760px\) \{ \.filters\.qpanel \{ grid-template-columns: minmax\(0, 1fr\); \} \}/);
});

test('« Agent » of every list reads the owner’s rule (filters.options › agentFilter, agentfilter.test.ts), never the whole team', () => {
  const ui = read('ui/filters.tsx');
  assert.match(ui, /const af = o\.agentFilter;\s*if \(!af\) return null;/);
  assert.match(ui, /const picks = useAgentPicks\(kind, value\);/);
  assert.match(read('layout/AllBoutiques.tsx'), /b\.options\.agentFilter\?\.agents/);
  // Confirmation's own « Agent » is the shared one (it read the whole team from confirmation.meta)
  const conf = read('pages/confirmation/index.tsx');
  assert.match(conf, /<AgentFilter\s+kind="conf"/);
  assert.doesNotMatch(conf, /meta\.data\?\.agents\.map/);
  // the seller's agency line asks each list for the orders given to it
  assert.match(read('pages/orders/shared.ts'), /out\.confAgencyId = agencyPick\(f\.agent\)/);
  assert.match(read('pages/suivi/index.tsx'), /x\.followAgencyId = agencyPick\(f\.fagent\)/);
  assert.match(read('pages/sav/filters.tsx'), /agencyId: agencyPick\(f\.agent\)/);
  assert.match(conf, /confAgencyId: agencyPick\(v\)/);
  // Terminé (cards) and Suivi › Réclamation read the same choices (they read the whole confirmation team)
  for (const f of ['pages/orders/PhoneDone.tsx', 'pages/suivi/Reclamation.tsx']) {
    const src = read(f);
    assert.match(src, /const agents = useAgentPicks\('conf', f\.agent\);/, f);
    assert.doesNotMatch(src, /useRpc\('users\.list', \{ role: 'confirmation' \}/, f);
    assert.match(src, /confAgencyId/, f);
  }
});

test('Confirmation › « Filtres »: no « Score client »', () => {
  const conf = read('pages/confirmation/index.tsx');
  assert.doesNotMatch(conf, /clients\.score\.filterShort|level: \(e\.target\.value/);
  assert.doesNotMatch(conf, /CLIENT_LEVELS/);
});
