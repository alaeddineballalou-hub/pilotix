// Confirmation statistics, the owner's rules (27 Nov 2026):
// - « Date de changement de statut » is the day the CONFIRMATION status changed, never the order's last change (an
//   order delivered today was counted as confirmed today);
// - Nouvelles › Statistiques: today only, live, no filters — volume, speed, result, right now, each agent; the store's
//   owner also gets each team side by side and the load per agent.
import assert from 'node:assert/strict';
import { before, test } from 'node:test';
import { CONF_CONFIRMED } from '@pilotix/shared';
import { call, Ctx, Db } from '../index';
import { EMAILS, setup } from './harness';

let db: Db;
let as: (email: string) => Promise<Ctx>;

before(async () => {
  ({ db, as } = await setup(300));
});

const at = async (email: string, now: number): Promise<Ctx> => ({ ...(await as(email)), now: () => now });

test('« changement de statut »: an order the courier touched today is not confirmed today', async () => {
  const now = Date.now();
  const ctx = await at(EMAILS.vendeur, now);
  const KF = { per: 'today', basis: 'updated' } as const;
  // an order confirmed long ago, with nothing in its confirmation history today
  const [old] = await db.query(
    `SELECT o.id FROM orders o WHERE o.conf_status = 'confirmed' AND NOT o.is_exchange
        AND NOT EXISTS (SELECT 1 FROM order_events e WHERE e.order_id = o.id AND e.kind = 'conf_status' AND e.at >= now() - interval '2 days')
      ORDER BY o.id LIMIT 1`,
  );
  assert.ok(old, 'the demo has an old confirmed order');
  const before0: any = await call('confirmation.period', ctx, KF);
  const ov0: any = await call('confirmation.overview', ctx, KF);
  // the depot and the courier move it today: its last change is today, its confirmation is not
  await db.query(`UPDATE orders SET follow_status = 'delivered', updated_at = now() WHERE id = $1`, [old.id]);
  const after0: any = await call('confirmation.period', ctx, KF);
  const ov1: any = await call('confirmation.overview', ctx, KF);
  assert.equal(after0.received, before0.received, 'a delivery never moves an order into today');
  assert.equal(after0.confirmed, before0.confirmed);
  assert.equal(JSON.stringify(ov1.confirmed), JSON.stringify(ov0.confirmed), 'Confirmées counts it on its confirmation day');
});

test('Nouvelles › Statistiques: today only, the team adds up its agents, a manager gets no team table', async () => {
  const now = Date.now();
  await assert.rejects(call('confirmation.nouvelles', await at(EMAILS.conf, now), {}), /Accès refusé/);
  for (const who of ['vendeur', 'manager'] as const) {
    const s: any = await call('confirmation.nouvelles', await at(EMAILS[who], now), {});
    for (const k of ['today', 'prev'] as const) {
      const x = s[k];
      assert.ok(x.under5 <= x.called && x.onTime <= x.called, `${who} ${k}: parts of the calls`);
      assert.ok(x.converted <= x.reached && x.reached <= x.called, `${who} ${k}: confirmed ⊂ reached ⊂ called`);
    }
    assert.ok(s.live.late <= s.live.waiting && s.live.noAgent <= s.live.waiting);
    // each agent's line: never more calls than the team's (the team line adds every call)
    const sumCalled = s.agents.reduce((n: number, a: any) => n + a.called, 0);
    assert.ok(sumCalled <= s.today.called, `${who}: agents add up to the team at most`);
    for (const a of s.agents) assert.ok(a.converted <= a.reached && a.reached <= a.called);
    if (who === 'manager') {
      assert.equal(s.director, false);
      assert.equal(s.teams, null, 'a manager never sees the other teams');
    } else {
      assert.equal(s.director, true);
      assert.ok(Array.isArray(s.teams));
      for (const t of s.teams) if (t.kind === 'agency') assert.equal(t.agents, null, "an agency's agents stay private");
    }
  }
  const owner: any = await call('confirmation.nouvelles', await at(EMAILS.vendeur, now), {});
  const mgr: any = await call('confirmation.nouvelles', await at(EMAILS.manager, now), {});
  assert.ok(mgr.today.called <= owner.today.called, 'a manager counts his team only');
  // « Toutes les équipes » adds the lines up; a store team has no « Non assignées » of its own
  assert.equal(owner.allTeams.called, owner.teams.reduce((n: number, r: any) => n + r.called, 0));
  assert.equal(owner.allTeams.received, owner.teams.reduce((n: number, r: any) => n + r.received, 0));
  // with « Sans équipe », the lines add up to the cards
  assert.equal(owner.allTeams.received, owner.today.received, 'Nouvelles: the teams add up to the new orders');
  assert.equal(owner.allTeams.called, owner.today.called, 'Nouvelles: the teams add up to the first calls');
  assert.equal(owner.allTeams.late, owner.live.late);
  assert.equal(owner.allTeams.unassigned, owner.live.noAgent);
  for (const r of owner.teams) if (r.kind === 'team') assert.equal(r.unassigned, null);
  // a team opened by the owner: its manager view (no team table), never more than all the teams
  const first = owner.teams.find((r: any) => r.kind === 'team');
  if (first) {
    const one: any = await call('confirmation.nouvelles', await at(EMAILS.vendeur, now), { team: first.key });
    assert.equal(one.director, false);
    assert.equal(one.teams, null);
    assert.equal(one.team.key, first.key);
    assert.ok(one.today.called <= owner.today.called);
  }
  // a manager cannot open another team
  const other: any = await call('confirmation.nouvelles', await at(EMAILS.manager, now), { team: 't999' });
  assert.equal(other.team, null);
});

test('En cours › Statistiques: the parts add up, every order is on one line, an agency is one line (the demo’s orders)', async () => {
  const now = Date.now();
  const add = (xs: number[]) => xs.reduce((s, x) => s + x, 0);
  await assert.rejects(call('confirmation.enCours', await at(EMAILS.conf, now), {}), /Accès refusé/);
  for (const who of ['vendeur', 'manager'] as const) {
    const ctx = await at(EMAILS[who], now);
    const s: any = await call('confirmation.enCours', ctx, {});
    const d: any = await call('confirmation.enCoursDays', ctx, {});
    for (const x of [s.live, ...s.lines]) {
      assert.equal(x.wait + add(x.ages), x.inProgress, `${who}: waits for its time, or one of the 4 ages`);
      assert.equal(x.called + x.left, add(x.ages), `${who}: called today or still to call`);
    }
    for (const x of [d.sum, ...d.lines]) {
      assert.equal(x.saved + x.lost + x.pending, x.entered, `${who}: saved + lost + waiting = entered`);
      // an order reached in En cours took its first call and one more at least
      assert.equal(x.at[0] ?? 0, 0, `${who}: nobody is reached in En cours at the first call`);
    }
    // the lines add up to the cards
    for (const k of ['inProgress', 'wait', 'old', 'oldValue', 'called', 'left'] as const) assert.equal(add(s.lines.map((l: any) => l[k])), s.live[k], `${who} ${k}`);
    for (const a of [0, 1, 2, 3]) for (const k of ['ages', 'ageValue'] as const) assert.equal(add(s.lines.map((l: any) => l[k][a])), s.live[k][a], `${who} ${k} ${a}`);
    for (const k of ['entered', 'saved', 'lost', 'pending', 'never'] as const) assert.equal(add(d.lines.map((l: any) => l[k])), d.sum[k], `${who} ${k}`);
    assert.ok(s.live.inProgress > 0 && d.sum.entered > 0);
    // « À appeler en premier »: of those still to call
    assert.ok(s.first.length === Math.min(3, s.live.left));
    assert.equal(s.director, who === 'vendeur');
    for (const l of [...s.lines, ...d.lines]) {
      if (who === 'manager') assert.ok(l.kind !== 'agency' && l.team === null, 'a manager never sees the other teams');
      if (l.kind === 'agency') assert.ok(l.id === undefined && l.team === null, 'an agency’s agents stay private');
    }
    if (who === 'vendeur') {
      const t = s.lines.find((l: any) => l.team)?.team;
      assert.ok(t, 'the owner reads which team each agent is in');
      const one: any = await call('confirmation.enCours', ctx, { team: t.key });
      assert.deepEqual([one.director, one.team], [false, t]);
      assert.ok(one.live.inProgress <= s.live.inProgress);
    }
  }
});

test('Confirmées › Statistiques: taux (pending counted), the table adds up to the cards, one agent → per product', async () => {
  const now = Date.now();
  const KF30 = { per: '30', basis: 'updated' } as const;
  await assert.rejects(call('confirmation.confirmees', await at(EMAILS.conf, now), KF30), /Accès refusé/);
  for (const who of ['vendeur', 'manager'] as const) {
    const ctx = await at(EMAILS[who], now);
    const s: any = await call('confirmation.confirmees', ctx, KF30);
    const x = s.sum;
    assert.ok(x.qualified <= x.leads && x.confirmed <= x.qualified && x.upsell <= x.confirmed, `${who}: confirmed ⊂ qualified ⊂ leads`);
    assert.ok(x.delivered <= x.shipped && x.shipped <= x.confirmed, `${who}: delivered ⊂ shipped ⊂ confirmed`);
    // « Annulées » and « En cours » (28 Nov 2026): every lead is confirmed, cancelled, a fake or still in progress — « Fake »
    // is its own number, never inside « Annulées » (the owner, 2 Dec 2026: « ANULER DO NOT CONTIN FAKE ORDER »)
    assert.equal(x.confirmed + x.cancelled + x.fake + x.pending, x.leads, `${who}: confirmées + annulées + fake + en cours = leads`);
    for (const r of s.table) assert.equal(r.confirmed + r.cancelled + r.fake + r.pending, r.leads, `${who}: a line adds up too (${r.key})`);
    // per agent (per team for the owner): every lead in one line, so the lines add up to the cards
    for (const k of ['leads', 'carts', 'qualified', 'confirmed', 'cancelled', 'pending', 'delivered'] as const)
      assert.equal(s.table.reduce((n: number, r: any) => n + r[k], 0), x[k], `${who}: the lines add up (${k})`);
    assert.equal(s.director, who === 'vendeur');
    const real = s.reasons.reduce((n: number, r: any) => n + r.n, 0);
    assert.ok(real <= x.qualified - x.confirmed, `${who}: the reasons are real clients' only`);
    const one = s.agents[0];
    if (one) {
      const a: any = await call('confirmation.confirmees', ctx, { ...KF30, agent: one.id });
      assert.equal(a.by, 'product', 'one agent: the table per product');
      assert.ok(a.sum.leads <= x.leads);
    }
    const p: any = await call('confirmation.confirmees', ctx, { ...KF30, by: 'product' });
    assert.equal(p.by, 'product');
    for (const r of p.table) assert.ok(r.leads <= x.leads);
  }
  const mgr: any = await call('confirmation.confirmees', await at(EMAILS.manager, now), KF30);
  const owner: any = await call('confirmation.confirmees', await at(EMAILS.vendeur, now), KF30);
  assert.ok(mgr.sum.leads <= owner.sum.leads, 'a manager counts his team only');
  assert.equal(mgr.teams, null);
  const team = owner.teams.find((t: any) => t.kind === 'team');
  if (team) {
    const tv: any = await call('confirmation.confirmees', await at(EMAILS.vendeur, now), { ...KF30, team: team.key });
    assert.equal(tv.director, false);
    assert.equal(tv.team.key, team.key);
    assert.ok(tv.sum.leads <= owner.sum.leads);
  }
});

test('Confirmées › Statistiques: the « Fake » column, and every number opens the very orders it counts (2 Dec 2026)', async () => {
  const now = Date.now();
  const KF30 = { per: '30', basis: 'updated' } as const;
  await assert.rejects(call('confirmation.confirmeesOrders', await at(EMAILS.conf, now), { ...KF30, set: 'leads' }), /Accès refusé/);
  const SETS = ['entered', 'leads', 'qualified', 'confirmed', 'cancelled', 'fake', 'pending', 'bad', 'notConfirmed', 'upsell', 'notDelivered', 'notFinal', 'final'] as const;
  // a rate opens what pulls it down (the owner's « a »): Qualité, Taux conf., Taux livr., Taux final — Upsell opens its own
  // orders, the confirmed WITH an upsell (the owner, 21 Dec 2026: « here we show order with upsell not sans upsell »)
  const want = (r: any, set: (typeof SETS)[number]) =>
    ({ entered: r.leads + r.carts, bad: r.leads - r.qualified, notConfirmed: r.qualified - r.confirmed, upsell: r.upsell, notDelivered: r.shipped - r.delivered, notFinal: r.qualified - r.delivered, final: r.qualified } as Record<string, number>)[set] ?? r[set];
  let upsellSeen = 0;
  for (const who of ['vendeur', 'manager'] as const) {
    const ctx = await at(EMAILS[who], now);
    for (const by of ['people', 'product'] as const) {
      const s: any = await call('confirmation.confirmees', ctx, { ...KF30, by });
      const x = s.sum;
      // Terminé › Annulé's « Fake »: a bad lead (never a real client's no), counted apart from « Annulées » since 2 Dec 2026
      assert.ok(x.fake <= x.leads - x.qualified, `${who}: a fake is a bad lead`);
      if (by === 'people') assert.equal(s.table.reduce((n: number, r: any) => n + r.fake, 0), x.fake, `${who}: the lines' fakes add up`);
      for (const line of [...s.table.slice(0, 2), { key: 'all', ...x }]) {
        for (const set of SETS) {
          const o: any = await call('confirmation.confirmeesOrders', ctx, { ...KF30, by, line: line.key, set, limit: 5 });
          assert.equal(o.total, want(line, set), `${who} ${by} ${line.key} ${set}: the list is the number`);
          if (set !== 'upsell') assert.equal(o.boxes.reduce((n: number, b: any) => n + b.n, 0), o.total, `${who} ${line.key} ${set}: its boxes add up`);
          else assert.deepEqual(o.boxes, [], 'no boxes behind Upsell');
          assert.equal(o.rows.length, Math.min(5, o.total));
          if (set !== 'upsell') for (const r of o.rows) assert.ok(o.boxes.some((b: any) => b.k === r.kind), `${set}: each order is in one of the boxes`);
          // Upsell: every order it opens is a confirmed one WITH an upsell, never one without (21 Dec 2026)
          if (set === 'upsell' && o.rows.length) {
            const ids = o.rows.map((r: any) => r.id);
            const without = await db.query(`SELECT id FROM orders WHERE id = ANY($1) AND NOT COALESCE(has_upsell, false)`, [ids]);
            assert.deepEqual(without, [], `${who} ${line.key}: Upsell opens only orders with an upsell`);
            for (const r of o.rows) assert.ok((CONF_CONFIRMED as string[]).includes(r.confStatus), `${who} ${line.key}: Upsell opens confirmed orders`);
            upsellSeen += o.rows.length;
          }
          if (set === 'cancelled' || set === 'fake') for (const r of o.rows) assert.ok(r.lost?.type, 'a lost order says why');
          if (set === 'fake') for (const r of o.rows) assert.equal(r.lost.type, 'fake');
          // « Annulées »: a real client's no, no answer, a cart or a duplicate — never a fake (the owner, 2 Dec 2026)
          if (set === 'cancelled') for (const r of o.rows) assert.notEqual(r.lost.type, 'fake', `${who} ${line.key}: no fake in « Annulées »`);
          if (set === 'cancelled') assert.ok(!o.boxes.some((b: any) => b.k === 'fake'), 'no « Fake » box in « Annulées »');
          if (set === 'pending' || set === 'confirmed' || set === 'upsell' || set === 'notDelivered') for (const r of o.rows) assert.equal(r.lost, null);
          if (set === 'bad') for (const r of o.rows) assert.ok(['fake', 'noAnswer', 'duplicate'].includes(r.lost?.type), 'a bad lead is a fake, a no-answer or a duplicate');
          // Taux final's bubble (8 Dec 2026): every clean lead, its « Livré » box is the table's delivered
          if (set === 'final') assert.equal(o.boxes.find((b: any) => b.k === 'delivered')?.n ?? 0, line.delivered, `${who} ${line.key}: Livré is the delivered`);
          // several boxes at once (Taux final's « Annulé »): their orders together
          if (set === 'final' && o.boxes.length > 1) {
            const two = o.boxes.slice(0, 2);
            const both: any = await call('confirmation.confirmeesOrders', ctx, { ...KF30, by, line: line.key, set, kind: two.map((b: any) => b.k).join(','), limit: 100 });
            assert.equal(both.count, two[0].n + two[1].n);
          }
          // a box (« Client annule », « Fake »…): only its orders, as many as it says
          const b = o.boxes[0];
          if (b) {
            const only: any = await call('confirmation.confirmeesOrders', ctx, { ...KF30, by, line: line.key, set, kind: b.k, limit: 100 });
            assert.equal(only.count, b.n);
            assert.ok(only.rows.every((r: any) => r.kind === b.k));
          }
        }
      }
    }
    // « Voir plus » reaches the whole list (the reviewer's note: no stop at 300)
    const whole: any = await call('confirmation.confirmeesOrders', ctx, { ...KF30, set: 'leads', limit: 2000 });
    assert.equal(whole.rows.length, Math.min(2000, whole.total));
    // the next page: newest first, never the same order twice
    const p1: any = await call('confirmation.confirmeesOrders', ctx, { ...KF30, set: 'leads', limit: 5 });
    const p2: any = await call('confirmation.confirmeesOrders', ctx, { ...KF30, set: 'leads', limit: 5, offset: 5 });
    const ids = [...p1.rows, ...p2.rows].map((r: any) => r.id);
    assert.equal(new Set(ids).size, ids.length);
    const at2 = [...p1.rows, ...p2.rows].map((r: any) => Date.parse(r.at));
    assert.ok(at2.every((v, k) => k === 0 || v <= at2[k - 1]), 'newest first');
  }
  // (the demo has confirmed orders with an upsell: the Upsell check above really looked at some)
  assert.ok(upsellSeen > 0, 'Upsell opened some orders');
});

test('Confirmées › Statistiques: « Leads » is every lead that entered, abandoned carts too; no rate moves (24 Dec 2026)', async () => {
  // the owner: « leads here should show the real number as marketing the one leads entered all of them », then his
  // « choice A »: lead quality, fake and the taux stay on the orders without the carts not confirmed
  const now = Date.now();
  const KF = { per: '30', basis: 'created' } as const;
  const ctx = await at(EMAILS.vendeur, now);
  const s0: any = await call('confirmation.confirmees', ctx, KF);
  const entered = async () => (await call('confirmation.confirmeesOrders', ctx, { ...KF, set: 'entered', limit: 2000 })) as any;
  const all0 = await entered();
  assert.equal(all0.total, s0.sum.leads + s0.sum.carts, 'the list is the number');
  const pick = async (status: string) => {
    const [o] = await db.query(
      `SELECT id FROM orders WHERE conf_status = $1 AND NOT is_exchange AND came IS DISTINCT FROM 'abandoned' AND came IS DISTINCT FROM 'recovered'
          AND created_at >= now() - interval '20 days' AND created_at < now() - interval '1 hour' ORDER BY id LIMIT 1`,
      [status],
    );
    assert.ok(o, `the demo has a recent order ${status}`);
    return Number(o.id);
  };
  // three orders become carts: one cancelled and one still to call (left out of the rates), one confirmed (kept)
  const lost = await pick('cancelled');
  const wait = await pick('no_answer');
  const conf = await pick('confirmed');
  await db.query(`UPDATE orders SET came = 'abandoned' WHERE id = ANY($1)`, [[lost, wait, conf]]);
  const s1: any = await call('confirmation.confirmees', ctx, KF);
  assert.equal(s1.sum.carts, s0.sum.carts + 2, 'the two not confirmed are carts');
  assert.equal(s1.sum.leads, s0.sum.leads - 2, 'the rates leave them out');
  assert.equal(s1.sum.confirmed, s0.sum.confirmed, 'a confirmed cart is an order the team saved');
  assert.equal(s1.sum.leads + s1.sum.carts, s0.sum.leads + s0.sum.carts, 'every lead that entered is still counted');
  const all1 = await entered();
  assert.equal(all1.total, all0.total);
  assert.equal(all1.boxes.find((b: any) => b.k === 'cart')?.n, s1.sum.carts, 'the carts have their own box');
  for (const id of [lost, wait]) assert.equal(all1.rows.find((r: any) => r.id === id)?.kind, 'cart');
  assert.equal(all1.rows.find((r: any) => r.id === conf)?.kind, 'confirmed');
  // … and in no other number
  for (const set of ['leads', 'qualified', 'cancelled', 'pending', 'fake', 'bad', 'notConfirmed', 'final'] as const) {
    const o: any = await call('confirmation.confirmeesOrders', ctx, { ...KF, set, limit: 2000 });
    assert.ok(!o.rows.some((r: any) => r.id === lost || r.id === wait), `${set}: no cart that is not confirmed`);
  }
});
