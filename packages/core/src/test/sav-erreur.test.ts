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
import { MIGRATIONS } from '../db';
import { _test } from '../modules/faults';
import { EMAILS, setup } from './harness';

let db: Db;
let as: (email: string, server?: Ctx['server']) => Promise<Ctx>;
let pg: { exec: (sql: string) => Promise<unknown> };

before(async () => {
  ({ db, as, pg } = (await setup(300)) as any);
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

  // reopened at once, the old (broken) product still on its way to the depot
  const re: any = await call('sav.update', admin, { id: t.id, status: 'open', note: 'Toujours voilée' });
  assert.equal(re.status, 'open');
  assert.equal(re.exchangeOrderId, null, 'its finished parcel is let go');
  assert.ok(re.notes.some((n: any) => n.text.includes(`L’échange ${ex.order.ref} reste dans l’historique`)), 'the history keeps its ref');
  await call('sav.list', admin, { view: 'todo' });
  assert.equal(((await call('sav.get', admin, { id: t.id })) as any).ticket.status, 'open', 'it does not close again by itself');
  const again: any = await call('sav.exchange', admin, { id: t.id, kind: 'same', lines: [{ itemId: it.id, qty: 1 }] });
  assert.notEqual(again.order.id, ex.order.id, 'a new exchange');
  assert.equal(again.order.followStatus, 'to_prepare');
  // the depot scans the first parcel's old product: still a defect's, to the broken stock (the parcel keeps its link)
  const scan: any = await call('depot.scan', depot, { orderId: ex.order.id, code: '', mode: 'exchange' });
  assert.equal(scan.kind, 'ok', scan.why);
  assert.match(scan.why, /stock cassé/);
  const parcel: any = (await db.query('SELECT sav_ticket_id, sav_ex_kind FROM orders WHERE id = $1', [ex.order.id]))[0];
  assert.equal(Number(parcel.sav_ticket_id), t.id);
  assert.equal(parcel.sav_ex_kind, 'same');
  assert.equal(((await call('orders.get', admin, { id: ex.order.id })) as any).savRef, t.ref, 'the first parcel still says its ticket');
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
  // a new ticket of the same order has its own error (the owner's « 3 »); the admin's decision on the first stands
  const p: any = await call('sav.faultPreview', admin, { orderId, type: 'wrong', choice: 'other' });
  assert.equal(p.decided, false, 'a new ticket: its own line, not decided');
  const t2: any = await call('sav.create', admin, { orderId, type: 'wrong', details: 'et la couleur', fault: 'same' });
  const lines = await db.query('SELECT ticket_id, team, decided_at FROM order_faults WHERE order_id = $1 ORDER BY id', [orderId]);
  assert.equal(lines.length, 2, 'one line per ticket');
  assert.equal(Number(lines[0].ticket_id), t.id);
  assert.equal(lines[0].team, 'depot');
  assert.ok(lines[0].decided_at, 'the admin’s decision stands');
  assert.equal(Number(lines[1].ticket_id), t2.id);
  assert.equal(lines[1].team, 'confirmation');
});

test('one error per ticket (the owner’s « 3 »): two tickets of one order keep their own, the list and the ranking count both', async () => {
  const admin = await as(EMAILS.admin);
  const orderId = await anOrder();
  const it = await firstItem(admin, orderId);
  const a: any = await call('sav.create', admin, { orderId, type: 'missing', details: 'vis', fault: 'open', missing: [{ itemId: it.id, parts: [{ name: 'Vis', qty: 2 }] }] });
  const b: any = await call('sav.create', admin, { orderId, type: 'defect', details: 'ne s’allume plus', fault: 'not_working' });
  const ga: any = await call('sav.get', admin, { id: a.id });
  const gb: any = await call('sav.get', admin, { id: b.id });
  assert.equal(ga.fault.team, 'depot', 'the first keeps its own');
  assert.equal(ga.fault.choice, 'open');
  assert.equal(gb.fault.team, 'produit');
  // changing one never touches the other
  await call('sav.fault', admin, { id: b.id, choice: 'broken_transport' });
  assert.equal(((await call('sav.get', admin, { id: a.id })) as any).fault.team, 'depot');
  assert.equal(((await call('sav.get', admin, { id: b.id })) as any).fault.team, 'societe');
  const l: any = await call('sav.list', admin, { view: 'all', q: (await call('orders.get', admin, { id: orderId }) as any).ref });
  const teams = Object.fromEntries(l.rows.filter((r: any) => r.id === a.id || r.id === b.id).map((r: any) => [r.id, r.fault?.team]));
  assert.deepEqual(teams, { [a.id]: 'depot', [b.id]: 'societe' });
  const from = new Date(Date.now() - 3_600_000).toISOString();
  const to = new Date(Date.now() + 3_600_000).toISOString();
  const s: any = await call('faults.summary', admin, { from, to, moment: 'sav' });
  const n = Number((await db.query(`SELECT count(*)::int AS n FROM order_faults WHERE moment = 'sav' AND at >= $1 AND at < $2`, [from, to]))[0].n);
  assert.equal(s.returns, n, 'each ticket’s error counted');
  assert.ok(n >= 2);
  // the order's own line (a return, the Suivi's « Mauvaise quantité ») stays one per order, apart from the tickets'
  await db.query(`INSERT INTO order_faults (order_id, moment, reason, team, cost) VALUES ($1, 'return', 'other', 'unknown', 0) ON CONFLICT (order_id, (COALESCE(ticket_id, 0))) DO NOTHING`, [orderId]);
  await db.query(`INSERT INTO order_faults (order_id, moment, reason, team, cost) VALUES ($1, 'return', 'refused', 'client', 0) ON CONFLICT (order_id, (COALESCE(ticket_id, 0))) DO NOTHING`, [orderId]);
  assert.equal(Number((await db.query('SELECT count(*)::int AS n FROM order_faults WHERE order_id = $1 AND ticket_id IS NULL', [orderId]))[0].n), 1);
  const fo: any = await call('faults.forOrders', admin, { ids: [orderId] });
  assert.equal(fo[String(orderId)].moment, 'return', 'Commandes › Annulé shows the order’s own line');
});

test('the customer’s photo with the answer (the owner’s « 4 »): kept on the ticket, sent once, never in the list', async () => {
  const admin = await as(EMAILS.admin);
  const orderId = await anOrder();
  const photo = 'data:image/jpeg;base64,/9j/4AAQSkZJRgABAQ==';
  const t: any = await call('sav.create', admin, { orderId, type: 'defect', details: 'cassé', fault: 'broken_packed', faultPhoto: photo });
  const g: any = await call('sav.get', admin, { id: t.id });
  assert.equal(g.fault.photo, photo);
  assert.equal(g.fault.hasPhoto, true);
  const l: any = await call('sav.list', admin, { view: 'all', q: t.ref });
  const row = l.rows.find((r: any) => r.id === t.id);
  assert.equal(row.fault.hasPhoto, true);
  assert.equal(row.fault.photo, undefined, 'the list never carries the photo');
  // another answer without a photo keeps it; a new photo replaces it
  await call('sav.fault', admin, { id: t.id, choice: 'broken_transport' });
  assert.equal(((await call('sav.get', admin, { id: t.id })) as any).fault.photo, photo);
  const photo2 = 'data:image/jpeg;base64,/9j/4AAQSkZJRgACAg==';
  const r: any = await call('sav.fault', admin, { id: t.id, choice: 'broken_transport', photo: photo2 });
  assert.equal(r.fault.photo, photo2);
  await assert.rejects(call('sav.create', admin, { orderId, type: 'defect', details: 'x', fault: 'not_working', faultPhoto: 'javascript:alert(1)' }));
  // only a real picture: its data checked to the end, not only its start
  await assert.rejects(call('sav.create', admin, { orderId, type: 'defect', details: 'x', fault: 'not_working', faultPhoto: 'data:image/jpeg;base64,/9j/"><script>' }));
  await assert.rejects(call('sav.fault', admin, { id: t.id, choice: 'broken_transport', photo: 'data:image/png;base64,AAAA\nBBBB' }));
  // no photo: the ticket is made all the same (it never blocks the call)
  const n: any = await call('sav.create', admin, { orderId, type: 'wrong', details: 'y', fault: 'same' });
  assert.equal(((await call('sav.get', admin, { id: n.id })) as any).fault.hasPhoto, false);
});

test('« Rouvrir le ticket » after the satisfaction call: the depot’s scan of the old product still knows what comes back', async () => {
  const admin = await as(EMAILS.admin);
  const depot = await as(EMAILS.depot);
  const orderId = await anOrder();
  const it = await firstItem(admin, orderId);
  const t: any = await call('sav.create', admin, { orderId, type: 'defect', details: 'roue', fault: 'not_working' });
  const ex: any = await call('sav.exchange', admin, { id: t.id, kind: 'same', lines: [{ itemId: it.id, qty: 1 }] });
  await db.query(`UPDATE orders SET follow_status = 'delivered' WHERE id = $1`, [ex.order.id]);
  await call('sav.list', admin, { view: 'todo' });
  await call('sav.rate', admin, { id: t.id, satisfaction: 1, satisfactionNote: 'toujours cassé', reopen: true });
  assert.equal(((await call('sav.get', admin, { id: t.id })) as any).ticket.exchangeOrderId, null, 'the ticket lets the parcel go');
  const scan: any = await call('depot.scan', depot, { orderId: ex.order.id, code: '', mode: 'exchange' });
  assert.equal(scan.kind, 'ok', scan.why);
  assert.match(scan.why, /stock cassé/, 'a defect’s old product: to the broken stock, never sold again');
});

test('the database steps: a parcel linked before 164 gets its ticket, kind and return lines; 165 keeps one line per order without a ticket', async () => {
  const admin = await as(EMAILS.admin);
  const orderId = await anOrder();
  const it = await firstItem(admin, orderId);
  const t: any = await call('sav.create', admin, { orderId, type: 'wrong', details: 'bleu', fault: 'other' });
  const ex: any = await call('sav.exchange', admin, { id: t.id, kind: 'same', lines: [{ itemId: it.id, qty: 1 }] });
  // as before the step: only the ticket points to its parcel
  await db.query('UPDATE orders SET sav_ticket_id = NULL, sav_ex_kind = NULL, sav_ex_back = NULL WHERE id = $1', [ex.order.id]);
  const m164 = MIGRATIONS.find(([name]) => name === '164_exchange_tickets')![1];
  const m165 = MIGRATIONS.find(([name]) => name === '165_fault_per_ticket')![1];
  await pg.exec(m164);
  await pg.exec(m164); // once more: nothing changes
  const o = (await db.query('SELECT sav_ticket_id, sav_ex_kind, sav_ex_back FROM orders WHERE id = $1', [ex.order.id]))[0];
  assert.equal(Number(o.sav_ticket_id), t.id);
  assert.equal(o.sav_ex_kind, 'same');
  assert.deepEqual(o.sav_ex_back, (await db.query('SELECT exchange_back FROM complaints WHERE id = $1', [t.id]))[0].exchange_back);
  // a parcel its ticket let go before 164 (« Rouvrir le ticket »): found again by its note and its first order
  await db.query('UPDATE orders SET sav_ticket_id = NULL, sav_ex_kind = NULL, sav_ex_back = NULL WHERE id = $1', [ex.order.id]);
  await db.query('UPDATE complaints SET exchange_order_id = NULL WHERE id = $1', [t.id]);
  await pg.exec(m164);
  const again = (await db.query('SELECT sav_ticket_id, sav_ex_kind, sav_ex_back FROM orders WHERE id = $1', [ex.order.id]))[0];
  assert.equal(Number(again.sav_ticket_id), t.id, 'its ticket again');
  assert.equal(again.sav_ex_kind, null, 'its kind unknown: the ticket’s may be another parcel’s');
  assert.equal(again.sav_ex_back, null);
  // its ticket made another exchange since: the old parcel gets its ticket, its kind stays unknown, the new one keeps
  // its own
  await db.query('UPDATE complaints SET exchange_order_id = NULL WHERE id = $1', [t.id]);
  const ex2: any = await call('sav.exchange', admin, { id: t.id, kind: 'same', lines: [{ itemId: it.id, qty: 1 }] });
  await db.query('UPDATE orders SET sav_ticket_id = NULL, sav_ex_kind = NULL, sav_ex_back = NULL WHERE id = $1', [ex.order.id]);
  await pg.exec(m164);
  const old = (await db.query('SELECT sav_ticket_id, sav_ex_kind, sav_ex_back FROM orders WHERE id = $1', [ex.order.id]))[0];
  assert.equal(Number(old.sav_ticket_id), t.id);
  assert.equal(old.sav_ex_kind, null, 'unknown for the old one');
  assert.equal(old.sav_ex_back, null);
  const neu = (await db.query('SELECT sav_ticket_id, sav_ex_kind FROM orders WHERE id = $1', [ex2.order.id]))[0];
  assert.equal(Number(neu.sav_ticket_id), t.id);
  assert.equal(neu.sav_ex_kind, 'same', 'the new parcel keeps its own');
  await pg.exec(m165); // safe twice
  await assert.rejects(
    db.query(`INSERT INTO order_faults (order_id, moment, reason, team, cost) VALUES ($1, 'return', 'other', 'unknown', 0), ($1, 'return', 'refused', 'client', 0)`, [ex.order.id]),
    'two lines of one order without a ticket: refused',
  );
});


test('a parcel that came back with a SAV ticket’s line still gets its own line, and the returns count it once', async () => {
  const admin = await as(EMAILS.admin);
  const r = (await db.query(`SELECT o.id FROM orders o WHERE NOT o.is_exchange AND o.follow_status = 'returned' ORDER BY o.id DESC LIMIT 1`))[0];
  assert.ok(r, 'the demo has a returned parcel');
  const orderId = Number(r.id);
  await db.query('DELETE FROM order_faults WHERE order_id = $1', [orderId]);
  await db.query(`INSERT INTO order_faults (order_id, moment, reason, team, ticket_id, cost) VALUES ($1, 'sav', 'missing_part', 'depot', 987654, 0)`, [orderId]);
  const shownLine: any = (await call('faults.forOrders', admin, { ids: [orderId] }))[String(orderId)];
  assert.notEqual(shownLine.moment, 'sav', 'the return shows its own line, not the ticket’s');
  const lines = await db.query('SELECT moment, ticket_id FROM order_faults WHERE order_id = $1 ORDER BY id', [orderId]);
  assert.equal(lines.length, 2);
  assert.equal(lines.filter((l: any) => l.ticket_id === null).length, 1, 'one line of its own');
  await call('faults.forOrders', admin, { ids: [orderId] }); // read again: nothing more
  assert.equal(Number((await db.query('SELECT count(*)::int AS n FROM order_faults WHERE order_id = $1', [orderId]))[0].n), 2);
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
