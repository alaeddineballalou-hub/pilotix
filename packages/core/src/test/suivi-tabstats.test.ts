// Suivi › each tab's own statistics (the owner, 1 Dec 2026): counted by the alert's day; « Sauvé » only once delivered
// (Relivrer, Modifier or a swap); « Ratée » an alert nobody touched that went back; an agent sees only his own line; the
// money (« Argent sauvé ») only for the seller, never for an agent.
import assert from 'node:assert/strict';
import { before, test } from 'node:test';
import { call, Ctx, Db } from '../index';
import type { SuiviNums } from '../modules/suiviTabStats';
import { EMAILS, setup } from './harness';

let db: Db;
let as: (email: string) => Promise<Ctx>;
let owner: Ctx;
let agent: Ctx;
let agentId: number;
const used = new Set<number>();

before(async () => {
  ({ db, as } = await setup(120));
  owner = await as(EMAILS.vendeur);
  agent = await as(EMAILS.suivi);
  agentId = Number(agent.session.profile.id);
  // a clean slate: no other alert in the period
  await db.query(`DELETE FROM order_events WHERE kind = 'follow_status' AND to_value = 'alert'`);
  await db.query(`DELETE FROM claims`);
});

/** an order of the shop, given to the suivi agent, its alert `hoursAgo` hours ago */
async function alert(hoursAgo: number, status = 'alert'): Promise<number> {
  const zr = Number((await db.query(`SELECT id FROM delivery_companies WHERE kind = 'zr' ORDER BY id LIMIT 1`))[0].id);
  const r = (await db.query(`SELECT id FROM orders WHERE conf_status = 'confirmed' AND NOT is_exchange AND NOT (id = ANY($1)) ORDER BY id LIMIT 1`, [[...used]]))[0];
  const id = Number(r.id);
  used.add(id);
  await db.query(`UPDATE orders SET follow_status = $2, follow_agent_id = $3, follow_agency_id = NULL, company_id = $4, shipped_at = now() - interval '3 days' WHERE id = $1`, [id, status, agentId, zr]);
  await db.query(`DELETE FROM order_events WHERE order_id = $1 AND kind IN ('call','suivi_motif','follow_status')`, [id]);
  await db.query(`INSERT INTO order_events (order_id, user_id, kind, from_value, to_value, at) VALUES ($1, NULL, 'follow_status', 'out_for_delivery', 'alert', now() - ($2 || ' hours')::interval)`, [id, String(hoursAgo)]);
  return id;
}
const ev = (id: number, user: number | null, kind: string, from: string | null, to: string, minutesAfterAlert: number, hoursAgo: number) =>
  db.query(`INSERT INTO order_events (order_id, user_id, kind, from_value, to_value, at) VALUES ($1, $2, $3, $4, $5, now() - ($6 || ' hours')::interval + ($7 || ' minutes')::interval)`, [
    id, user, kind, from, to, String(hoursAgo), String(minutesAfterAlert),
  ]);
const nums = async (ctx: Ctx, tab: string) => {
  const r: any = await call('suivi.tabStats', ctx, { tab, per: 'today' });
  const all = (r.lines as { n: SuiviNums }[]).reduce(
    (s, l) => {
      for (const k of Object.keys(l.n) as (keyof SuiviNums)[]) (s as any)[k] = Array.isArray(l.n[k]) ? [...((s as any)[k] ?? []), ...(l.n[k] as number[])] : ((s as any)[k] ?? 0) + (l.n[k] as number);
      return s;
    },
    {} as Partial<SuiviNums>,
  );
  return { r, n: all as SuiviNums };
};

test('Nouvelles, En cours, Sauvé: called in time, decided, saved only once delivered, « Ratée » when nobody called', async () => {
  // 1: called 10 min after its alert (no answer), then « Relivrer », then delivered → Sauvé (Relivrer)
  const a = await alert(5, 'delivered');
  await ev(a, agentId, 'call', null, 'no_answer', 10, 5);
  await ev(a, agentId, 'follow_status', 'alert', 'shipped', 40, 5);
  await ev(a, null, 'follow_status', 'shipped', 'delivered', 120, 5);
  // 2: nobody touched it and it went back → Ratée
  const b = await alert(4, 'returning');
  await ev(b, null, 'follow_status', 'alert', 'returning', 200, 4);
  // 3: still waiting, nobody called yet
  await alert(1);
  // 4: called (reached) then « Perdu » by the client → Annuler, swappable
  const d = await alert(3, 'returning');
  await ev(d, agentId, 'suivi_motif', 'lost', 'client_cancel', 30, 3);
  const N = (await nums(owner, 'alertes_new')).n;
  assert.equal(N.received, 4);
  assert.equal(N.waiting, 1, 'one alert nobody called yet');
  assert.equal(N.missed, 1, 'one went back without a call');
  assert.equal(N.onTime, 1, 'the default clock is 15 min: 10 minutes in time, 30 minutes late');
  assert.equal(N.firstMin.length, 2);
  const E = (await nums(owner, 'alertes_encours')).n;
  assert.equal(E.relivrer, 1);
  assert.equal(E.annuler, 1);
  assert.equal(E.modifier, 0);
  const S = await nums(owner, 'traites');
  assert.equal(S.n.saved, 1);
  assert.equal(S.n.savedRelivrer, 1);
  // En cours › « Délai courier »: the réclamation of « Relivrer » 35 min after the alert, back on the road at 40 min
  await db.query(`INSERT INTO claims (order_id, company_id, reason, message, created_by, created_at) VALUES ($1, NULL, 'relivrer', 'x', $2, now() - interval '5 hours' + interval '35 minutes')`, [a, agentId]);
  const C = (await nums(owner, 'alertes_encours')).r;
  assert.equal(C.courier.length, 1);
  assert.equal(Math.round(C.courier[0].min[0]), 5, 'five minutes from the réclamation to the road');
  assert.ok(S.r.money, 'the seller sees the money');
  const W = (await nums(owner, 'swap')).n;
  assert.equal(W.swappable, 1);
  assert.equal(W.swapMissed, 1, 'cancelled, gone back, never swapped');
});

test('an agent sees only his own line, never the money', async () => {
  const S = await nums(agent, 'traites');
  assert.equal(S.r.money, null);
  for (const l of S.r.lines) assert.equal(l.key, `agent:${agentId}`);
});
