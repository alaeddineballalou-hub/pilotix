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

// 9 Dec 2026, the owner: « include the pay plans for agent and our users, it should be created for each role » — an
// agency plan now pays each of its jobs (shared/pay.ts › AGENCY_PAY_TASKS); still never a dépôt plan.
test('D24 A: an agency agent plan offers the agency\'s jobs, never a dépôt plan', () => {
  const list = FORM.match(/const TASKS:[\s\S]*?\];/)?.[0] ?? '';
  const jobs = [...list.matchAll(/\['([a-z_]+)',/g)].map(m => m[1]);
  assert.deepEqual(jobs, ['directeur', 'client_manager', 'superviseur', 'confirmation', 'suivi', 'sav', 'reclamation']);
  assert.ok(!jobs.includes('depot'));
});
