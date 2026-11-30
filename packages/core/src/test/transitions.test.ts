// One place for the order-status transitions (ledger C-03b, 30 Nov 2026). Who may set which status and the from→to rules
// of a delivery step live in @pilotix/shared (`FOLLOW_BY_ROLE`, `FOLLOW_MOVES`, `canSetFollow`, `canSetConf`); `setFollow`,
// `followBlock`, `livreurFix` and « ↶ Annuler » read them. This file pins the answers as they were before the move, so a
// change of a rule is a deliberate change of this file too (behavior for merchants stays the same).
import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  canSetConf,
  canSetFollow,
  CONF_MOVES,
  CONF_NEEDS_DATE,
  CONF_NEEDS_REASON,
  CONF_STATUSES,
  type ConfStatus,
  FOLLOW_BY_ROLE,
  FOLLOW_DEPOT_STEPS,
  FOLLOW_MOVES,
  FOLLOW_STATUSES,
  type FollowStatus,
  type Role,
  SQL_CONF_OPEN_FOLLOW,
} from '@pilotix/shared';
import { confBlock, followBlock, livreurFix } from '../modules/orders';

const same = (a: readonly string[], b: string[]) => assert.deepEqual([...a].sort(), [...b].sort());

test('who may set which delivery status keeps its answers', () => {
  same(FOLLOW_BY_ROLE.depot ?? [], ['to_prepare', 'prepared', 'shipped', 'returned']);
  same(FOLLOW_BY_ROLE.livreur ?? [], ['out_for_delivery', 'delivered', 'failed', 'returning']);
  for (const s of FOLLOW_STATUSES) {
    assert.equal(canSetFollow(['admin'], s), true, `admin ${s}`);
    assert.equal(canSetFollow(['suivi'], s), true, `suivi ${s}`);
    assert.equal(canSetFollow(['depot'], s), ['to_prepare', 'prepared', 'shipped', 'returned'].includes(s), `depot ${s}`);
    assert.equal(canSetFollow(['livreur'], s), ['out_for_delivery', 'delivered', 'failed', 'returning'].includes(s), `livreur ${s}`);
    assert.equal(canSetFollow(['confirmation'], s), false, `confirmation ${s}`);
  }
  assert.equal(canSetConf(['admin']), true);
  assert.equal(canSetConf(['confirmation']), true);
  for (const r of ['suivi', 'depot', 'livreur'] as Role[]) assert.equal(canSetConf([r]), false, r);
});

test('the from→to table keeps its values', () => {
  same(FOLLOW_MOVES.unconfirmedTo, ['cancelled']);
  same(FOLLOW_MOVES.depotReceivesFrom, ['shipped', 'returning', 'failed', 'alert', 'in_exchange']);
  same(FOLLOW_MOVES.livreurScanFrom, ['to_prepare', 'prepared', 'shipped']);
  same(FOLLOW_MOVES.leftDepotNotTo, ['to_prepare', 'prepared']);
  same(FOLLOW_MOVES.cashedDeliveredTo, ['exchanged']);
  same(FOLLOW_MOVES.livreurFixTo, ['failed', 'returning', 'alert']);
  same(FOLLOW_MOVES.reopenFinalFreely, ['cancelled']);
  // « ↶ Annuler »: the depot's own steps (its managers undo them) = what the depot may set + « Annulée » (a named variant)
  same(FOLLOW_DEPOT_STEPS, ['to_prepare', 'prepared', 'shipped', 'returned', 'cancelled']);
  for (const list of Object.values(FOLLOW_MOVES)) for (const s of list) assert.ok((FOLLOW_STATUSES as readonly string[]).includes(s), s);
  assert.ok(CONF_STATUSES.length > 0);
});

const ctx = (roles: Role[], id = 7) => ({ session: { roles, isAdmin: roles.includes('admin'), profile: { id } } }) as any;
const order = (o: Partial<{ follow_status: FollowStatus | null; cashed: boolean; shipped_at: string | null; livreur_id: number | null }>) => ({
  ref: 'CMD-1', follow_status: 'shipped', cashed: false, shipped_at: null, livreur_id: null, ...o,
});

test('followBlock keeps its answers', () => {
  const admin = ctx(['admin']);
  const suivi = ctx(['suivi']);
  const depot = ctx(['depot']);
  const livreur = ctx(['livreur'], 7);
  // no status yet, or the same status: always allowed
  assert.equal(followBlock(depot, order({ follow_status: null }), 'to_prepare', false), null);
  assert.equal(followBlock(depot, order({ follow_status: 'delivered', cashed: true }), 'delivered', false), null);
  // a cashed « Livrée » only becomes « Échangée » (the final rule still asks the office and a reason)
  assert.match(followBlock(admin, order({ follow_status: 'delivered', cashed: true }), 'returned', true)!, /déjà encaissée/);
  assert.equal(followBlock(admin, order({ follow_status: 'delivered', cashed: true }), 'exchanged', true), null);
  assert.match(followBlock(admin, order({ follow_status: 'delivered', cashed: true }), 'exchanged', false)!, /indiquez la raison/);
  // the livreur corrects his own « Livrée », not cashed, with a reason
  for (const to of ['failed', 'returning', 'alert'] as FollowStatus[]) {
    const cur = order({ follow_status: 'delivered', livreur_id: 7 });
    assert.equal(livreurFix(livreur, cur, to), true, to);
    assert.equal(followBlock(livreur, cur, to, true), null, to);
    assert.match(followBlock(livreur, cur, to, false)!, /indiquez pourquoi/, to);
  }
  assert.equal(livreurFix(livreur, order({ follow_status: 'delivered', livreur_id: 8 }), 'failed'), false);
  assert.equal(livreurFix(livreur, order({ follow_status: 'delivered', livreur_id: 7, cashed: true }), 'failed'), false);
  assert.equal(livreurFix(livreur, order({ follow_status: 'delivered', livreur_id: 7 }), 'returned'), false);
  assert.equal(livreurFix(depot, order({ follow_status: 'delivered', livreur_id: 7 }), 'failed'), false);
  // a final status (not « Annulée ») is changed only by the office, with a reason
  for (const from of ['delivered', 'returned', 'exchanged', 'lost'] as FollowStatus[]) {
    assert.match(followBlock(depot, order({ follow_status: from }), 'shipped', true)!, /seul le suivi/, from);
    assert.match(followBlock(suivi, order({ follow_status: from }), 'shipped', false)!, /indiquez la raison/, from);
    assert.equal(followBlock(suivi, order({ follow_status: from }), 'shipped', true), null, from);
  }
  assert.equal(followBlock(depot, order({ follow_status: 'cancelled' }), 'to_prepare', false), null);
  // a parcel that left the depot never goes back to « À préparer » / « Préparée » (admin only)
  for (const to of ['to_prepare', 'prepared'] as FollowStatus[]) {
    assert.match(followBlock(suivi, order({ follow_status: 'shipped', shipped_at: '2026-11-30' }), to, true)!, /déjà partie du dépôt/, to);
    assert.equal(followBlock(admin, order({ follow_status: 'shipped', shipped_at: '2026-11-30' }), to, false), null, to);
    assert.equal(followBlock(depot, order({ follow_status: 'shipped', shipped_at: null }), to, false), null, to);
  }
  assert.equal(followBlock(suivi, order({ follow_status: 'shipped', shipped_at: '2026-11-30' }), 'returning', false), null);
});

// C-03e: the from→to rules of a confirmation change (`CONF_MOVES`, read by `setConf` and `confBlock`).
test('the confirmation moves table keeps its values', () => {
  same(CONF_MOVES.openFollow, ['to_prepare', 'prepared', 'cancelled']);
  same(CONF_MOVES.shippedTo, ['confirmed']);
  same(CONF_MOVES.firstCallFrom, ['new', 'to_check']);
  same(CONF_MOVES.needsDate, ['callback', 'postponed']);
  same(CONF_MOVES.needsReason, ['cancelled', 'fake', 'wrong_number']);
  assert.equal(CONF_MOVES.needsDate, CONF_NEEDS_DATE);
  assert.equal(CONF_MOVES.needsReason, CONF_NEEDS_REASON);
  assert.equal(SQL_CONF_OPEN_FOLLOW, "'to_prepare','prepared','cancelled'");
  for (const s of CONF_MOVES.openFollow) assert.ok((FOLLOW_STATUSES as readonly string[]).includes(s), s);
  for (const k of ['shippedTo', 'firstCallFrom', 'needsDate', 'needsReason'] as const)
    for (const s of CONF_MOVES[k]) assert.ok((CONF_STATUSES as readonly string[]).includes(s), `${k} ${s}`);
});

test('confBlock gives the same answer as the rule written in setConf before C-03e', () => {
  // the rule as it was typed in setConf: a delivery status other than these three only lets « Confirmée » through
  const before = (follow: string | null, to: ConfStatus) => !!follow && !['to_prepare', 'prepared', 'cancelled'].includes(follow) && to !== 'confirmed';
  for (const follow of [null, undefined, ...FOLLOW_STATUSES])
    for (const to of CONF_STATUSES) {
      const why = confBlock(follow, to);
      assert.equal(why !== null, before(follow ?? null, to), `${follow} → ${to}`);
      if (why) assert.equal(why, 'Commande déjà expédiée : changez plutôt le statut de livraison');
    }
});
