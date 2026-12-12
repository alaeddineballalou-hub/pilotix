// SAV, 12 Dec 2026. The owner: « CHECK EVRYTHING IN SAV ANY BUGS ANY PROBLEMS AND PUT A STYTEM TO DECLARE ERRORS IF ITS
// FROM DEPO CONFIRMATION SOCIETE DE LIVRAISON OR FOURNISEUR », then « YES FIX THE BUG AND I CHOOSE 2 AND 5 »:
//  - the bug: a ticket reopened by hand after its exchange was delivered closed again by itself the next time a SAV
//    page was read, and no new exchange could be made;
//  - « Erreur de qui ? » (design 2 + 5): one question when the ticket is made, by its problem; Pilotix decides the team
//    and the person with the rules (faults.ts › decide); the ticket and the list show it, a name only where allowed.
import assert from 'node:assert/strict';
import { before, test } from 'node:test';
import { savFaultChoiceOf, savFaultPlan, SAV_FAULT_ASK, SAV_FAULT_CHOICES } from '@pilotix/shared';
import { call, Ctx, Db } from '../index';
import { _test } from '../modules/faults';
import { EMAILS, setup } from './harness';

let db: Db;
let as: (email: string, server?: Ctx['server']) => Promise<Ctx>;

before(async () => {
  ({ db, as } = await setup(300));
});

const used = new Set<number>();
/** a delivered order (not a ticket parcel) with no ticket yet, not used by another test here; `followedBy`: an order
 *  this Suivi agent follows (she sees its ticket) */
async function anOrder(followedBy?: string) {
  const r = (
    await db.query(
      `SELECT o.id FROM orders o
         JOIN LATERAL (SELECT i.variant_id, i.variant_title FROM order_items i WHERE i.order_id = o.id ORDER BY i.id LIMIT 1) f ON true
        WHERE NOT o.is_exchange AND o.follow_status = 'delivered' AND f.variant_id IS NOT NULL AND f.variant_title <> '' AND NOT (o.id = ANY($1))
          AND NOT EXISTS (SELECT 1 FROM complaints k WHERE k.order_id = o.id) AND NOT EXISTS (SELECT 1 FROM order_faults f WHERE f.order_id = o.id)
          AND ($2::text IS NULL OR o.follow_agent_id = (SELECT p.id FROM profiles p WHERE p.email = $2))
        ORDER BY o.id LIMIT 1`,
      [[...used], followedBy ?? null],
    )
  )[0];
  assert.ok(r, 'the demo has a delivered order');
  used.add(Number(r.id));
  return Number(r.id);
}
const firstItem = async (admin: Ctx, orderId: number) => ((await call('orders.get', admin, { id: orderId })) as any).items[0];
const lineOf = async (orderId: number) => (await db.query('SELECT * FROM order_faults WHERE order_id = $1', [orderId]))[0];
const factsOf = async (orderId: number) => (await _test.loadFacts(db, [orderId])).get(orderId)!;

test('the bug: reopened by hand after its exchange was delivered, the ticket stays open and a new exchange can be made', async () => {
  const admin = await as(EMAILS.admin);
  const depot = await as(EMAILS.depot);
  const orderId = await anOrder();
  const it = await firstItem(admin, orderId);
  const t: any = await call('sav.create', admin, { orderId, type: 'defect', details: 'Roue voilée', fault: 'not_working' });
  const ex: any = await call('sav.exchange', admin, { id: t.id, kind: 'same', lines: [{ itemId: it.id, qty: 1 }] });
  await db.query(`UPDATE orders SET follow_status = 'delivered' WHERE id = $1`, [ex.order.id]);
  await call('sav.list', admin, { view: 'todo' }); // a SAV page read: the ticket follows its delivered parcel
  assert.equal(((await call('sav.get', admin, { id: t.id })) as any).ticket.status, 'resolved');

  // the old (broken) product is still on its way to the depot: its scan needs the link (broken stock, the exchanged line)
  await assert.rejects(call('sav.update', admin, { id: t.id, status: 'open' }), /pas encore revenu au dépôt/);
  const scan: any = await call('depot.scan', depot, { orderId: ex.order.id, code: '', mode: 'exchange' });
  assert.notEqual(scan.kind, 'bad', scan.why);
  const broken = await db.query(`SELECT 1 FROM stock_movements WHERE note = $1`, [`Échange ${ex.order.ref} : ancien produit reçu au dépôt`]);
  assert.ok(broken.length, 'the old product came back');

  const re: any = await call('sav.update', admin, { id: t.id, status: 'open', note: 'Toujours voilée' });
  assert.equal(re.status, 'open');
  assert.equal(re.exchangeOrderId, null, 'its finished parcel is let go');
  assert.ok(re.notes.some((n: any) => n.text.includes(`L’échange ${ex.order.ref} reste dans l’historique`)), 'the history keeps its ref');
  await call('sav.list', admin, { view: 'todo' });
  assert.equal(((await call('sav.get', admin, { id: t.id })) as any).ticket.status, 'open', 'it does not close again by itself');
  const again: any = await call('sav.exchange', admin, { id: t.id, kind: 'same', lines: [{ itemId: it.id, qty: 1 }] });
  assert.notEqual(again.order.id, ex.order.id, 'a new exchange');
  assert.equal(again.order.followStatus, 'to_prepare');
  // a parcel still on its way is never let go: the ticket cannot be closed by hand while it goes (unchanged)
  await assert.rejects(call('sav.update', admin, { id: t.id, status: 'resolved' }), /encore en cours/);
});

test('a parts ticket reopened after its parts were delivered: let go at once (nothing comes back), its parcel still refused at the depot', async () => {
  const admin = await as(EMAILS.admin);
  const depot = await as(EMAILS.depot);
  const orderId = await anOrder();
  const it = await firstItem(admin, orderId);
  const t: any = await call('sav.create', admin, { orderId, type: 'missing', details: 'vis', fault: 'open', missing: [{ itemId: it.id, parts: [{ name: 'Vis', qty: 4 }] }] });
  assert.ok(t.exchangeOrderId, 'its parts left for the depot');
  await db.query(`UPDATE orders SET follow_status = 'delivered' WHERE id = $1`, [t.exchangeOrderId]);
  await call('sav.list', admin, { view: 'todo' });
  const re: any = await call('sav.update', admin, { id: t.id, status: 'open' });
  assert.equal(re.exchangeOrderId, null);
  const before = (await db.query(`SELECT count(*)::int AS n FROM stock_movements WHERE order_id = $1`, [orderId]))[0].n;
  const scan: any = await call('depot.scan', depot, { orderId: t.exchangeOrderId, code: '', mode: 'exchange' });
  assert.equal(scan.kind, 'bad', 'parts: nothing comes back, even with no ticket pointing to the parcel');
  assert.match(scan.why, /pièces/i);
  assert.equal((await db.query(`SELECT count(*)::int AS n FROM stock_movements WHERE order_id = $1`, [orderId]))[0].n, before, 'no stock moved');
});

test('each problem asks one question; every answer has its rule (shared)', () => {
  assert.equal(SAV_FAULT_ASK.missing, 'sealed');
  assert.equal(SAV_FAULT_ASK.wrong, 'matches');
  assert.equal(SAV_FAULT_ASK.defect, 'defect');
  assert.equal(SAV_FAULT_ASK.other, 'who');
  assert.equal(SAV_FAULT_ASK.help, null, 'help with assembly: nobody’s error, nothing asked');
  assert.equal(savFaultPlan('help', 'depot'), null);
  assert.equal(savFaultPlan('missing', 'same'), null, 'an answer of another question');
  for (const [type, ask] of Object.entries(SAV_FAULT_ASK)) {
    if (!ask) continue;
    for (const c of [...SAV_FAULT_CHOICES[ask], 'unknown'] as const) {
      const p = savFaultPlan(type, c);
      assert.ok(p, `${type} › ${c}`);
      // the answer is found again from the line it writes (ticked when changed on the ticket)
      const team = p.team ?? 'depot';
      assert.equal(savFaultChoiceOf(type, { reason: p.reason, team, answers: p.answers }), c, `${type} › ${c}`);
    }
  }
});

test('the rules: what he got is what the order says → Confirmation (the depot if it changed the article after); else Dépôt', () => {
  const f: any = { variant: 'Gris', confirmer: 11, preparer: 21, last: {} };
  assert.deepEqual(_test.decide('wrong_variant', f, { matches: true }), { team: 'confirmation', personId: 11, personLabel: null });
  assert.deepEqual(_test.decide('wrong_variant', f, { matches: false }), { team: 'depot', personId: 21, personLabel: null });
  const changed: any = { ...f, last: { items: { user: 22, depot: true, at: 5 } } };
  assert.deepEqual(_test.decide('wrong_variant', changed, { matches: true }), { team: 'depot', personId: 22, personLabel: null });
  assert.equal(_test.decide('wrong_variant', f, {}).team, 'unknown', 'no answer: still to say');
  assert.equal(_test.decide('wrong_variant', f, { variant: 'gris' }).team, 'confirmation', 'the colour typed (Suivi, Annulé) still works');
});

test('« Erreur de qui ? » at the call: the ticket is born with its error, Pilotix names the team and the person', async () => {
  const admin = await as(EMAILS.admin);
  const orderId = await anOrder();
  const it = await firstItem(admin, orderId);
  const f = await factsOf(orderId);
  // what the call shows before the ticket is made
  const pre: any = await call('sav.faultPreview', admin, { orderId, type: 'missing', choice: 'open' });
  assert.equal(pre.team, 'depot');
  assert.equal(pre.decided, false);
  const t: any = await call('sav.create', admin, { orderId, type: 'missing', details: 'guidon', fault: 'open', missing: [{ itemId: it.id, parts: [{ name: 'Guidon', qty: 1 }] }] });
  const line = await lineOf(orderId);
  assert.equal(line.moment, 'sav');
  assert.equal(line.reason, 'missing_part');
  assert.equal(line.team, 'depot', 'the box was not sealed by the factory: the depot opened it');
  assert.equal(line.person_id === null ? null : Number(line.person_id), f.preparer, 'who prepared the order');
  assert.equal(Number(line.ticket_id), t.id);
  assert.equal(Number(line.cost), 0, 'after delivery: no return fee');
  assert.ok(t.notes.some((n: any) => n.text === 'Erreur de qui ? Dépôt'), 'the history says the team, never the name');
  // the ticket and the list show it to the admin, with the name
  const g: any = await call('sav.get', admin, { id: t.id });
  assert.equal(g.fault.team, 'depot');
  assert.equal(g.fault.choice, 'open');
  assert.equal(g.fault.decided, false);
  if (f.preparer) assert.ok(g.fault.who, 'the admin sees who');
  const l: any = await call('sav.list', admin, { view: 'all', q: t.ref });
  assert.equal(l.rows.find((r: any) => r.id === t.id).fault.team, 'depot');
});

test('who sees the name: the admin every one; an agent of another team the team only', async () => {
  const admin = await as(EMAILS.admin);
  // an order the Suivi agent follows (she opens its ticket), the article not what the order says: the depot's
  const orderId = await anOrder(EMAILS.suivi);
  const f = await factsOf(orderId);
  const t: any = await call('sav.create', admin, { orderId, type: 'wrong', details: 'bleu au lieu de gris', fault: 'other' });
  const ga: any = await call('sav.get', admin, { id: t.id });
  assert.equal(ga.fault.team, 'depot');
  if (f.preparer) assert.ok(ga.fault.who, 'the admin sees who prepared it');
  const nadia = await as(EMAILS.suivi);
  const gn: any = await call('sav.get', nadia, { id: t.id });
  assert.equal(gn.fault.team, 'depot');
  assert.equal(gn.fault.who, null, 'never the name of another team');
  if (f.preparer) assert.equal(gn.fault.hidden, true);
  const pn: any = await call('sav.faultPreview', nadia, { orderId, type: 'wrong', choice: 'other' });
  assert.equal(pn.team, 'depot');
  assert.equal(pn.who, null);
  const ln: any = await call('sav.list', nadia, { view: 'all', q: t.ref });
  const row = ln.rows.find((r: any) => r.id === t.id);
  assert.equal(row.fault.team, 'depot');
  assert.equal(row.fault.who, null);
});

test('every question gives its team: sealed box → Fournisseur, same as the order → Confirmation, broken in transport → Société de livraison', async () => {
  const admin = await as(EMAILS.admin);
  const cases: [string, string, string][] = [
    ['missing', 'sealed', 'produit'],
    ['wrong', 'same', 'confirmation'],
    ['wrong', 'other', 'depot'],
    ['defect', 'not_working', 'produit'],
    ['defect', 'broken_packed', 'depot'],
    ['defect', 'broken_transport', 'societe'],
    ['other', 'societe', 'societe'],
    ['exchange', 'client', 'client'],
    ['refund', 'unknown', 'unknown'],
  ];
  for (const [type, choice, team] of cases) {
    const orderId = await anOrder();
    const it = await firstItem(admin, orderId);
    const f = await factsOf(orderId);
    const extra = type === 'missing' ? { missing: [{ itemId: it.id, parts: [{ name: 'Vis', qty: 2 }] }] } : {};
    const pre: any = await call('sav.faultPreview', admin, { orderId, type, choice });
    assert.equal(pre.team, team, `${type} › ${choice}: the preview`);
    await call('sav.create', admin, { orderId, type, details: `${type} ${choice}`, fault: choice, ...extra });
    const line = await lineOf(orderId);
    assert.equal(line.team, team, `${type} › ${choice}`);
    if (team === 'produit') assert.equal(line.person_label, f.product, 'the product, to claim from its supplier');
    if (team === 'societe') assert.equal(line.person_label, f.courier, 'the delivery company');
    if (team === 'confirmation') assert.equal(line.person_id === null ? null : Number(line.person_id), f.confirmer, 'who confirmed it');
  }
});

test('nothing asked: help with assembly, no order, an older screen; the ticket is made all the same', async () => {
  const admin = await as(EMAILS.admin);
  const a = await anOrder();
  const h: any = await call('sav.create', admin, { orderId: a, type: 'help', details: 'montage', fault: 'depot' });
  assert.equal(await lineOf(a), undefined, 'help: nobody’s error');
  assert.equal(((await call('sav.get', admin, { id: h.id })) as any).fault, null);
  const b = await anOrder();
  const o: any = await call('sav.create', admin, { orderId: b, type: 'defect', details: 'écran d’hier' });
  assert.equal(await lineOf(b), undefined, 'no answer sent: answered later on the ticket');
  assert.equal(o.status, 'open');
  const n: any = await call('sav.create', admin, { customerName: 'Sans commande', phone: '0550123456', type: 'other', details: 'x', fault: 'depot' });
  assert.equal(n.orderId, null);
});

test('changed on the ticket until the admin decides; then his decision stands, a new ticket changes nothing', async () => {
  const admin = await as(EMAILS.admin);
  const orderId = await anOrder();
  const t: any = await call('sav.create', admin, { orderId, type: 'defect', details: 'cassé', fault: 'unknown' });
  assert.equal((await lineOf(orderId)).team, 'unknown', '« Je ne sais pas »: À préciser');
  const r: any = await call('sav.fault', admin, { id: t.id, choice: 'broken_transport' });
  assert.equal(r.team, 'societe');
  assert.equal(r.fault.choice, 'broken_transport');
  await assert.rejects(call('sav.fault', admin, { id: t.id, choice: 'same' }), /Rien à dire/, 'an answer of another question');
  const g: any = await call('sav.get', admin, { id: t.id });
  assert.ok(g.ticket.notes.some((n: any) => n.text === 'Erreur de qui ? Société de livraison'));
  // the admin decides: Dépôt
  const line = await lineOf(orderId);
  await call('faults.decide', admin, { id: Number(line.id), action: 'team', team: 'depot' });
  await assert.rejects(call('sav.fault', admin, { id: t.id, choice: 'not_working' }), /déjà décidé/);
  const p: any = await call('sav.faultPreview', admin, { orderId, type: 'defect', choice: 'not_working' });
  assert.equal(p.decided, true, 'the call says it changes nothing');
  await call('sav.create', admin, { orderId, type: 'wrong', details: 'et la couleur', fault: 'other' });
  const after = await lineOf(orderId);
  assert.equal(after.team, 'depot');
  assert.ok(after.decided_at, 'the admin’s decision stands');
});

test('SAV › Statistiques: « Erreurs SAV par équipe » counts the errors said on the tickets of the period', async () => {
  const admin = await as(EMAILS.admin);
  const from = new Date(Date.now() - 86_400_000).toISOString();
  const to = new Date(Date.now() + 86_400_000).toISOString();
  const s: any = await call('faults.summary', admin, { from, to, moment: 'sav' });
  assert.equal(s.scope, 'all');
  assert.equal(s.moment, 'sav');
  const lines = (await db.query(`SELECT team FROM order_faults WHERE moment = 'sav' AND at >= $1 AND at < $2`, [from, to])).map((r: any) => r.team as string);
  assert.equal(s.returns, lines.length, 'every SAV error of the period');
  for (const x of s.teams) assert.equal(x.n, lines.filter((t) => t === x.team).length, x.team);
  assert.equal(s.client.n, lines.filter((t) => t === 'client').length);
  assert.ok(s.teams.find((x: any) => x.team === 'produit').n >= 2, 'the sealed box and the product that does not work');
  // the returns card is unchanged
  const r: any = await call('faults.summary', admin, { from, to });
  assert.equal(r.moment, 'return');
  // an agent sees no ranking
  assert.equal(((await call('faults.summary', await as(EMAILS.suivi), { from, to, moment: 'sav' })) as any).scope, 'mine');
});
