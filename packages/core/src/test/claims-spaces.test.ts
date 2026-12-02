// Each part its own réclamations (the owner, 30 Nov 2026: « in Suivi we do only réclamations related to Suivi — the
// dépôt's alone, the Suivi's alone, the encaissement's in Caisse alone »): Suivi › Réclamation lists and counts only the
// delivery problems, Dépôt › Réclamation the returns and the parcels damaged or lost, Caisse › Réclamation the money not
// paid yet; a réclamation made in ZR's app goes to its part by its category.
import assert from 'node:assert/strict';
import { before, test } from 'node:test';
import { CLAIM_REASONS, CLAIM_SPACE, CLAIM_SPACES, claimReasonsOf, claimSpaceOf } from '@pilotix/shared';
import { call, Ctx, Db } from '../index';
import { reasonOfCategory } from '../modules/suivi';
import { EMAILS, setup } from './harness';

let db: Db;
let as: (email: string, server?: Ctx['server']) => Promise<Ctx>;

before(async () => {
  ({ db, as } = await setup(300));
});

test('every problem belongs to one part, and each part has its own', () => {
  for (const r of CLAIM_REASONS) assert.ok(CLAIM_SPACES.includes(CLAIM_SPACE[r]), r);
  // « delivpaid »: « Livré mais annulé » (the owner, 2 Dec 2026)
  assert.deepEqual(claimReasonsOf('suivi'), ['relivrer', 'late', 'nocall', 'fakedeliv', 'fakeret', 'delivpaid', 'address', 'other']);
  assert.deepEqual(claimReasonsOf('depot'), ['noreturn', 'damaged', 'lost']);
  assert.deepEqual(claimReasonsOf('caisse'), ['money']);
  // an unknown problem (an old one): the Suivi, like « Autre »
  assert.equal(claimSpaceOf('whatever'), 'suivi');
});

test('ZR’s categories go to their part: « Colis perdu » and « Demande de retour » the Dépôt, « Accélération d’encaissement » the Caisse', () => {
  assert.equal(reasonOfCategory('Colis perdu'), 'lost');
  assert.equal(reasonOfCategory('Demande de retour'), 'noreturn');
  assert.equal(reasonOfCategory('Colis endommagé'), 'damaged');
  assert.equal(reasonOfCategory('Accélération d’encaissement'), 'money');
  assert.equal(reasonOfCategory('Retard de livraison'), 'late');
  assert.equal(reasonOfCategory('Relancer un colis'), 'relivrer');
  assert.equal(reasonOfCategory('Annulation de la commande'), 'other');
  for (const c of ['Colis perdu', 'Demande de retour', 'Colis endommagé']) assert.equal(claimSpaceOf(reasonOfCategory(c)), 'depot', c);
  assert.equal(claimSpaceOf(reasonOfCategory('Accélération d’encaissement')), 'caisse');
});

test('Suivi, Dépôt and Caisse each list and count only their own réclamations', async () => {
  const admin = await as(EMAILS.admin);
  const suivi = await as(EMAILS.suivi);
  // three parcels on the road with a company without a réclamation API (nothing leaves the test)
  const co = Number((await db.query(`INSERT INTO delivery_companies (name, kind, active, config) VALUES ('Test manual', 'manual', true, '{}') RETURNING id`))[0].id);
  const ids = (await db.query(`SELECT o.id FROM orders o WHERE o.shipped_at IS NOT NULL AND NOT EXISTS (SELECT 1 FROM claims c WHERE c.order_id = o.id) ORDER BY o.id LIMIT 3`)).map((r: any) => Number(r.id));
  assert.equal(ids.length, 3);
  for (const id of ids) await db.query(`UPDATE orders SET company_id = $2, livreur_id = NULL, follow_status = 'out_for_delivery', tracking = $3 WHERE id = $1`, [id, co, `SP-${id}`]);
  const count = async () => Number(((await call('suivi.counts', suivi, {})) as any).claims);
  const before = await count();
  const make = (orderId: number, reason: string) => call('suivi.claimCreate', admin, { orderId, reason, details: '', message: 'Bonjour…', viaApi: false } as any) as Promise<any>;
  const late = await make(ids[0], 'late');
  const back = await make(ids[1], 'noreturn');
  const money = await make(ids[2], 'money');
  const listed = async (space?: 'suivi' | 'depot' | 'caisse') =>
    ((await call('suivi.claims', admin, { status: 'open', pageSize: 500, ...(space ? { space } : {}) })) as any).rows.map((c: any) => c.id).filter((id: number) => [late.id, back.id, money.id].includes(id));
  assert.deepEqual(await listed('suivi'), [late.id], 'Suivi: the delivery problem only');
  assert.deepEqual(await listed('depot'), [back.id], 'Dépôt: the return not given back');
  assert.deepEqual(await listed('caisse'), [money.id], 'Caisse: the money not paid yet');
  assert.deepEqual((await listed()).sort(), [late.id, back.id, money.id].sort(), 'no part: every one (an order’s réclamations)');
  // the counts of each list are its own too
  const open = async (space: 'suivi' | 'depot' | 'caisse') => ((await call('suivi.claims', admin, { status: 'open', space, pageSize: 1 })) as any).counts.open;
  assert.equal(await open('caisse'), Number((await db.query(`SELECT count(*)::int n FROM claims WHERE reason = 'money' AND status NOT IN ('resolved','lost')`))[0].n));
  // the Suivi row's number: only the Suivi's réclamation is added
  assert.equal(await count(), before + 1);
});
