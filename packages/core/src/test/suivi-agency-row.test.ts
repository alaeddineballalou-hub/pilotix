// One Suivi row for everyone, the agency's (the owner, 30 Nov 2026): Nouvelles alertes › Alertes en cours › Commandes
// sauvées › Réclamation. Its Réclamation shows which ones the « Relivrer » button made, filters by team in the seller's
// view, and puts every seller's réclamations in one list on an agency's « Tous les vendeurs »; a parcel sent back with
// « Relivrer » says where its réclamation stands at the company (ZR's own words) while on the road.
import assert from 'node:assert/strict';
import { before, test } from 'node:test';
import { call, Ctx, Db, setSetting } from '../index';
import { FANOUT } from '../modules/fanout';
import { EMAILS, setup } from './harness';

let db: Db;
let as: (email: string, server?: Ctx['server']) => Promise<Ctx>;
let suivi: Ctx;

before(async () => {
  ({ db, as } = await setup(240));
  suivi = await as(EMAILS.suivi);
});

const used: number[] = [];
/** a ZR parcel on the road that just became an alert, followed by the suivi agent */
async function freshAlert(): Promise<number> {
  const co = Number((await db.query(`SELECT id FROM delivery_companies WHERE kind = 'zr' LIMIT 1`))[0].id);
  const o = (await db.query(`SELECT id FROM sales o WHERE follow_status IN ('shipped','out_for_delivery','failed') AND shipped_at IS NOT NULL AND locked_by IS NULL AND NOT (id = ANY($1))
       AND NOT EXISTS (SELECT 1 FROM claims c WHERE c.order_id = o.id) ORDER BY id LIMIT 1`, [used]))[0];
  const id = Number(o.id);
  used.push(id);
  await db.query(`UPDATE orders SET follow_status = 'alert', sub_status = NULL, follow_agent_id = $2, company_id = $3, tracking = coalesce(tracking, 'ZR-ROW-' || id) WHERE id = $1`, [id, suivi.session.profile.id, co]);
  await db.query(
    `INSERT INTO order_events (order_id, user_id, kind, from_value, to_value, note, at)
     VALUES ($1, NULL, 'follow_status', 'shipped', 'alert', 'ZR : Sortie en livraison · Ne répond pas 2', now() - interval '1 second')`,
    [id],
  );
  return id;
}
const claimsOf = async (ctx: Ctx, input: Record<string, unknown> = {}) => ((await call('suivi.claims', ctx, { status: 'all', pageSize: 500, ...input })) as any).rows as any[];

test('« Relivrer »: its réclamation is marked « Relivrer » (with the motif chosen); one made by hand is not', async () => {
  const id = await freshAlert();
  await call('suivi.callResult', suivi, { id, result: 'no_answer' });
  const motifs: any = await call('suivi.motifs', suivi, {});
  const m = motifs.resolved.find((x: any) => x.on && !x.date);
  const r: any = await call('suivi.resolve', suivi, { id, outcome: 'resolved', motif: m.key, relance: true });
  assert.equal(r.claimError, null);
  assert.ok(r.claim, 'the company is asked to deliver again');
  const mine = (await claimsOf(suivi)).find((c) => c.id === r.claim.id);
  assert.equal(mine.byRelivrer, true);
  assert.equal(mine.reason, 'relivrer');
  assert.match(mine.details, new RegExp(m.fr));

  const other = await freshAlert();
  const hand: any = await call('suivi.claimCreate', suivi, { orderId: other, reason: 'relivrer', message: 'Merci de relivrer', viaApi: false });
  assert.equal((await claimsOf(suivi)).find((c) => c.id === hand.id).byRelivrer, false, 'made with « Réclamation », by hand');
});

test('« Relivrer »: on the road its line says where its réclamation stands (ZR’s own words); delivered, a « Commande sauvée »', async () => {
  const id = await freshAlert();
  const motifs: any = await call('suivi.motifs', suivi, {});
  const m = motifs.resolved.find((x: any) => x.on && !x.date);
  await call('suivi.resolve', suivi, { id, outcome: 'resolved', motif: m.key, relance: true });
  // back on the road: not saved yet (the owner, 30 Nov 2026: « only the alerts treated by the team and delivered »)
  const sauvees = async () => (await call('suivi.list', suivi, { tab: 'traites', pageSize: 500 })) as any;
  assert.ok(!(await sauvees()).rows.some((x: any) => x.id === id), 'on the road: not in « Commandes sauvées »');
  const ref = (await db.query('SELECT ref FROM orders WHERE id = $1', [id]))[0].ref;
  const road: any = await call('suivi.list', suivi, { tab: 'enlivraison', q: ref });
  const c = road.extra[id].claim;
  assert.equal(c.reason, 'relivrer');
  // (the demo company answers as ZR does when a réclamation arrives)
  assert.equal(c.extStatus, 'En attente de traitement');
  assert.ok(c.company);
  // delivered: saved by the one who pressed « Relivrer », in the row's number too
  await db.query(`UPDATE orders SET follow_status = 'delivered', sub_status = NULL, delivered_at = now() WHERE id = $1`, [id]);
  await db.query(`INSERT INTO order_events (order_id, user_id, kind, from_value, to_value, note, at) VALUES ($1, NULL, 'follow_status', 'out_for_delivery', 'delivered', 'ZR : Livré', now())`, [id]);
  const l = await sauvees();
  assert.ok(l.rows.some((x: any) => x.id === id), 'delivered: in « Commandes sauvées »');
  assert.equal(l.extra[id].savedHow, 'relivrer');
  assert.equal(l.extra[id].savedBy, suivi.session.profile.name);
  assert.equal(((await call('suivi.counts', suivi, {})) as any).traites, l.total, 'the row’s number is the list’s');
});

test('Réclamation by team (the seller’s view): the réclamations its people made or on the parcels they follow', async () => {
  const nadia = suivi.session.profile.id;
  const samira = Number((await db.query(`SELECT id FROM profiles WHERE email = $1`, [EMAILS.conf]))[0].id);
  await setSetting(db, 'teams', [
    { id: 't-suivi', name: 'Équipe Suivi', managerId: null, agentIds: [nadia] },
    { id: 't-conf', name: 'Équipe Confirmation', managerId: null, agentIds: [samira] },
  ]);
  const admin = await as(EMAILS.admin);
  const all = await claimsOf(admin);
  const suiviTeam = await claimsOf(admin, { teamId: 't-suivi' });
  assert.ok(suiviTeam.length > 0);
  assert.ok(suiviTeam.every((c) => c.createdBy === nadia || c.followAgentId === nadia));
  assert.ok(suiviTeam.length <= all.length);
  const confTeam = await claimsOf(admin, { teamId: 't-conf' });
  assert.ok(confTeam.every((c) => c.createdBy === samira || c.followAgentId === samira));
  assert.ok(!confTeam.some((c) => c.createdBy === nadia && c.followAgentId === nadia), 'not the other team’s');
  assert.deepEqual(await claimsOf(admin, { teamId: 'nobody' }), [], 'an unknown team matches nobody');
});

test('« Tous les vendeurs »: every seller’s réclamations in one list, each with its seller, the filters’ numbers added up', () => {
  const part = (id: number, name: string, rows: any[], counts: Record<string, number>) => ({ seller: { id, name }, out: { rows, total: rows.length, counts } });
  const parts = [
    part(1, 'Baby Joy', [{ id: 7, createdAt: '2026-11-30T14:41:00Z' }, { id: 6, createdAt: '2026-11-30T12:58:00Z' }], { open: 2, todo: 0, all: 9 }),
    part(2, 'Maison', [{ id: 7, createdAt: '2026-11-30T13:30:00Z' }], { open: 1, todo: 1, all: 4 }),
  ];
  const fan = FANOUT['suivi.claims'];
  const out = fan.merge(parts, { status: 'open', page: 1, pageSize: 100 });
  assert.deepEqual(out.rows.map((r: any) => `${r.seller.name}:${r.id}`), ['Baby Joy:7', 'Maison:7', 'Baby Joy:6'], 'the newest first, the same id kept apart by its seller');
  assert.equal(out.total, 3);
  assert.deepEqual(out.counts, { open: 3, todo: 1, all: 13 });
  assert.deepEqual(out.bySeller, [{ id: 1, name: 'Baby Joy', counts: { open: 2, todo: 0, all: 9 } }, { id: 2, name: 'Maison', counts: { open: 1, todo: 1, all: 4 } }], 'each seller’s own numbers, for the « Vendeur » filter');
  // « À relancer », « Réponse reçue », « Manager »: the oldest first
  assert.deepEqual(fan.merge(parts, { status: 'todo', page: 1, pageSize: 100 }).rows.map((r: any) => r.createdAt)[0], '2026-11-30T12:58:00Z');
  // each shop is asked enough rows for the page
  assert.equal(fan.input!({ status: 'open', page: 2, pageSize: 100 }).pageSize, 200);
  // its companies keep their seller (the same company has its own id in each shop)
  const contacts = FANOUT['suivi.contacts'].merge(
    [
      { seller: { id: 1, name: 'Baby Joy' }, out: { shopName: 'Baby Joy', companies: [{ id: 3, name: 'ZR', api: true }], livreurs: [] } },
      { seller: { id: 2, name: 'Maison' }, out: { shopName: 'Maison', companies: [{ id: 3, name: 'Yalidine', api: false }], livreurs: [{ id: 9, name: 'Lamine' }] } },
    ],
    {},
  );
  assert.deepEqual(contacts.companies.map((c: any) => `${c.seller.id}:${c.name}`), ['1:ZR', '2:Yalidine']);
  assert.equal(contacts.livreurs[0].seller.name, 'Maison');
});
