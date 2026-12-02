// D24 A (2 Dec 2026, ledger D22-a): no change to who can get a plan or to pay. The agency's agent plan form
// (Management › Plans de paiement › Plans des agents) says that a shop's dépôt agents are paid by Caisse › Paie.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';

const WEB = join(__dirname, '../../../../apps/web/src');
const FORM = readFileSync(join(WEB, 'pages/admin/AgencyPaymentPlans.tsx'), 'utf8');

test('D24 A: the agent plan form shows the dépôt line, in FR, EN and AR', () => {
  assert.match(FORM, /tab==='agent'&&<p className="agx-note">\{t\('admin\.agentPlanDepot'\)\}<\/p>/);
  for (const lang of ['fr', 'en', 'ar']) {
    const admin = JSON.parse(readFileSync(join(WEB, 'locales', lang, 'admin.json'), 'utf8'));
    const line: unknown = admin.agentPlanDepot;
    assert.equal(typeof line, 'string', `${lang}: admin.agentPlanDepot`);
    assert.ok((line as string).includes('Dépôt'), `${lang}: names the « Dépôt » plan of Paie`);
  }
});

test('D24 A: an agency agent plan still offers confirmation and suivi only (no dépôt plan)', () => {
  const select = FORM.match(/Type de plan Agent Pay[\s\S]*?<\/select>/)?.[0] ?? '';
  const options = [...select.matchAll(/<option value="([a-z]+)"/g)].map(m => m[1]);
  assert.deepEqual(options, ['confirmation', 'suivi']);
});
