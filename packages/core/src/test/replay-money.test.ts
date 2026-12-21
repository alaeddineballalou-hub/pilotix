// S-12f — twice in = money once, for the Caisse and pay actions. A form sent again because its first answer was lost
// (a cut, Cloudflare's 524), a double tap, two people pressing at the same moment: the money moves once.
//   - « Dépense » / « Entrée » and « Transfert » of a caisse moved the money again on each send: the form now sends a
//     one-use key (`once`, core › onceIn, as the depot forms of S-12e); the same key again gives back the first answer.
//   - An acompte paid by a second « Payer » that read the request before the first one was done was paid twice: the
//     request is read again under the person's lock.
//   - A caisse removed twice at the same moment moved its money twice: under the caisse's lock, checked again there.
//     A « Refuser » that read an acompte request while « Payer » was paying it marked the paid acompte « refusé »: under
//     the person's lock, only while still waiting.
//   - Already once, pinned here: money received from a company or a livreur (« Argent reçu », « Encaisser »), its
//     cancel, a caisse move cancelled, a courier payment's « Reçu », an acompte « Payer » sent again after it was
//     paid, a payment cancelled, two acompte asks at the same moment (the unique index pay_requests_one_pending, step
//     098). A pay « Payer » sent again finds nothing ready any more (its amount must equal what is ready; not tested here:
//     the demo's dates rarely have a period ready).
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { before, test } from 'node:test';
import { call, Ctx, Db } from '../index';
import { EMAILS, setup } from './harness';

let db: Db;
let as: (email: string) => Promise<Ctx>;
before(async () => {
  ({ db, as } = await setup(250));
});

const bal = async (ctx: Ctx, caisse: string) => ((await call('caisse.view', ctx, { caisse })) as any).balance as number;
const moveCount = async () => Number((await db.query('SELECT count(*)::int AS n FROM cash_moves'))[0].n);
const idOf = async (email: string) => Number((await db.query('SELECT id FROM profiles WHERE email = $1', [email]))[0].id);
/** Money in the main caisse, so the tests below never run short. */
const fill = async (admin: Ctx, amount = 1_000_000) => call('caisse.add', admin, { caisse: 'main', kind: 'income', amount, note: 'test' });

/**
 * The same session on a database that holds its first SQL matching `re` until `until` is settled: a call that has read
 * its data, then waits while another one does all its work — the « second click read before the first was done » case.
 */
function held(ctx: Ctx, re: RegExp, until: Promise<unknown>, seen?: { re: RegExp; then: () => void }): Ctx {
  let waited = false;
  const real = ctx.db;
  const proxy: Db = {
    async query(sql: string, params?: unknown[]) {
      if (!waited && re.test(sql)) {
        waited = true;
        await until.catch(() => undefined);
      }
      const out = await real.query(sql, params as any);
      if (seen?.re.test(sql)) seen.then();
      return out;
    },
    tx: (fn: (d: Db) => Promise<any>) => real.tx(fn),
  } as Db;
  return { ...ctx, db: proxy };
}

test('« Dépense » sent twice with its key, then a third time: money out once, the same answer', async () => {
  const admin = await as(EMAILS.admin);
  await fill(admin);
  const b0 = await bal(admin, 'main');
  const m0 = await moveCount();
  const input = { caisse: 'main' as const, kind: 'expense' as const, amount: 1200, category: 'fuel' as const, note: 'Essence', once: randomUUID() };
  const a: any = await call('caisse.add', admin, input);
  const b: any = await call('caisse.add', admin, input);
  const c: any = await call('caisse.add', admin, input);
  assert.deepEqual(b, a, 'the repeat gives back the first answer');
  assert.deepEqual(c, a);
  assert.equal(await bal(admin, 'main'), b0 - 1200, 'out once');
  assert.equal(await moveCount(), m0 + 1, 'one move');
});

test('« Entrée » sent twice at the same moment with its key: money in once', async () => {
  const admin = await as(EMAILS.admin);
  const b0 = await bal(admin, 'main');
  const input = { caisse: 'main' as const, kind: 'income' as const, amount: 700, note: null, once: randomUUID() };
  const both: any[] = await Promise.all([call('caisse.add', admin, input), call('caisse.add', admin, input)]);
  assert.deepEqual(both[0], both[1]);
  assert.equal(await bal(admin, 'main'), b0 + 700);
});

test('an employee’s own caisse: the same expense sent twice with its key is out once', async () => {
  const karim = await as(EMAILS.depot);
  const key = `u${await idOf(EMAILS.depot)}`;
  const b0 = await bal(karim, key);
  const input = { caisse: key as 'main', kind: 'expense' as const, amount: 300, category: 'packing' as const, note: null, once: randomUUID() };
  await call('caisse.add', karim, input);
  await call('caisse.add', karim, input);
  assert.equal(await bal(karim, key), b0 - 300);
});

test('without a key, or with a new key, each send is its own move (as before: two real expenses)', async () => {
  const admin = await as(EMAILS.admin);
  const b0 = await bal(admin, 'main');
  const input = { caisse: 'main' as const, kind: 'expense' as const, amount: 100, category: 'other' as const, note: null };
  await call('caisse.add', admin, input);
  await call('caisse.add', admin, input);
  await call('caisse.add', admin, { ...input, once: randomUUID() });
  await call('caisse.add', admin, { ...input, once: randomUUID() });
  assert.equal(await bal(admin, 'main'), b0 - 400);
});

test('a key used for one action or person is refused to another', async () => {
  const admin = await as(EMAILS.admin);
  const karim = await as(EMAILS.depot);
  const once = randomUUID();
  await call('caisse.add', admin, { caisse: 'main', kind: 'income', amount: 50, note: null, once });
  await assert.rejects(call('caisse.transfer', admin, { from: 'main', to: 'bank', amount: 50, once }), /déjà été utilisée/);
  const own = `u${await idOf(EMAILS.depot)}`;
  await assert.rejects(call('caisse.add', karim, { caisse: own as 'main', kind: 'income', amount: 50, note: null, once }), /déjà été utilisée/);
});

test('« Transfert » sent twice with its key: moved once (both sides), the same answer', async () => {
  const admin = await as(EMAILS.admin);
  await fill(admin, 5000);
  const m0 = await bal(admin, 'main');
  const k0 = await bal(admin, 'bank');
  const n0 = await moveCount();
  const input = { from: 'main' as const, to: 'bank' as const, amount: 2500, note: 'Banque', once: randomUUID() };
  const a: any = await call('caisse.transfer', admin, input);
  const b: any = await call('caisse.transfer', admin, input);
  assert.deepEqual(b, a);
  assert.equal(await bal(admin, 'main'), m0 - 2500);
  assert.equal(await bal(admin, 'bank'), k0 + 2500);
  assert.equal(await moveCount(), n0 + 2, 'one transfer = two sides');
});

test('« Transfert » sent again after the caisse was emptied: the first answer, never « Solde insuffisant »', async () => {
  const admin = await as(EMAILS.admin);
  const karim = await as(EMAILS.depot);
  const key = `u${await idOf(EMAILS.depot)}`;
  // the employee's caisse holds exactly 900 DA; he hands it all to the main caisse
  const have = await bal(karim, key);
  if (have > 0) await call('caisse.transfer', karim, { from: key as 'main', to: 'main', amount: have });
  if (have < 0) await call('caisse.add', karim, { caisse: key as 'main', kind: 'income', amount: -have, note: null });
  await call('caisse.add', karim, { caisse: key as 'main', kind: 'income', amount: 900, note: null });
  const main0 = await bal(admin, 'main');
  const input = { from: key as 'main', to: 'main' as const, amount: 900, note: null, once: randomUUID() };
  const a: any = await call('caisse.transfer', karim, input);
  const b: any = await call('caisse.transfer', karim, input);
  assert.deepEqual(b, a);
  assert.equal(await bal(karim, key), 0);
  assert.equal(await bal(admin, 'main'), main0 + 900);
});

test('« Transfert » sent twice at the same moment with its key: moved once', async () => {
  const admin = await as(EMAILS.admin);
  await fill(admin, 3000);
  const m0 = await bal(admin, 'main');
  const input = { from: 'main' as const, to: 'bank' as const, amount: 1000, note: null, once: randomUUID() };
  const r = await Promise.allSettled([call('caisse.transfer', admin, input), call('caisse.transfer', admin, input)]);
  assert.ok(r.some((x) => x.status === 'fulfilled'));
  // the second either waits for the first's answer or is told the caisse is busy: never a second move
  for (const x of r) if (x.status === 'rejected') assert.match(String(x.reason?.message ?? x.reason), /en cours/);
  assert.equal(await bal(admin, 'main'), m0 - 1000);
  // sent again afterwards: the first answer
  assert.deepEqual(await call('caisse.transfer', admin, input), { ok: true });
  assert.equal(await bal(admin, 'main'), m0 - 1000);
});

test('a caisse move cancelled twice: the money comes back once', async () => {
  const admin = await as(EMAILS.admin);
  const b0 = await bal(admin, 'main');
  const r: any = await call('caisse.add', admin, { caisse: 'main', kind: 'expense', amount: 450, category: 'rent', note: null, once: randomUUID() });
  assert.equal(await bal(admin, 'main'), b0 - 450);
  await Promise.allSettled([call('caisse.cancel', admin, { id: r.id }), call('caisse.cancel', admin, { id: r.id })]);
  await assert.rejects(call('caisse.cancel', admin, { id: r.id }), /Déjà annulé/);
  assert.equal(await bal(admin, 'main'), b0);
});

test('« Argent reçu » from a company sent twice, and at the same moment: one versement, the caisse up once', async () => {
  const admin = await as(EMAILS.admin);
  const due: any = await call('cash.due', admin, {});
  const g = due.groups.find((x: any) => !x.livreurId && x.orders.length >= 2);
  assert.ok(g, 'the demo has money owed by a company');
  const [one, two] = g.orders;
  const h0 = Number((await db.query('SELECT count(*)::int AS n FROM cash_handovers'))[0].n);
  const b0 = await bal(admin, 'main');
  await call('cash.receive', admin, { ids: [one.id] });
  await assert.rejects(call('cash.receive', admin, { ids: [one.id] }), /déjà encaissée/);
  assert.equal(await bal(admin, 'main'), b0 + one.net);
  const both = await Promise.allSettled([call('cash.receive', admin, { ids: [two.id] }), call('cash.receive', admin, { ids: [two.id] })]);
  assert.equal(both.filter((x) => x.status === 'fulfilled').length, 1, 'one of the two is taken');
  assert.equal(await bal(admin, 'main'), b0 + one.net + two.net);
  assert.equal(Number((await db.query('SELECT count(*)::int AS n FROM cash_handovers'))[0].n), h0 + 2);
});

test('a versement cancelled twice, and at the same moment: the money comes out once', async () => {
  const admin = await as(EMAILS.admin);
  const due: any = await call('cash.due', admin, {});
  const one = due.groups.find((x: any) => !x.livreurId && x.orders.length)?.orders[0];
  assert.ok(one);
  const b0 = await bal(admin, 'main');
  const r: any = await call('cash.receive', admin, { ids: [one.id] });
  await Promise.allSettled([call('cash.cancel', admin, { handoverId: r.handovers[0] }), call('cash.cancel', admin, { handoverId: r.handovers[0] })]);
  await assert.rejects(call('cash.cancel', admin, { handoverId: r.handovers[0] }), /déjà annulé/);
  assert.equal(await bal(admin, 'main'), b0);
  assert.equal((await db.query('SELECT cashed FROM orders WHERE id = $1', [one.id]))[0].cashed, false);
});

test('« Encaisser » a livreur’s parcels twice: his money in once', async () => {
  const admin = await as(EMAILS.admin);
  const lv = await idOf(EMAILS.livreur);
  // one of his parcels, delivered and not cashed (the demo's livreur: made so here when he has none)
  let o = (await db.query(`SELECT id FROM orders WHERE livreur_id = $1 AND follow_status = 'delivered' AND NOT cashed ORDER BY id LIMIT 1`, [lv]))[0];
  if (!o) {
    o = (await db.query(`SELECT id FROM orders WHERE follow_status = 'delivered' AND NOT cashed AND livreur_id IS NULL ORDER BY id DESC LIMIT 1`))[0];
    await db.query('UPDATE orders SET livreur_id = $2, company_id = NULL WHERE id = $1', [o.id, lv]);
  }
  const id = Number(o.id);
  const h0 = Number((await db.query('SELECT count(*)::int AS n FROM cash_handovers WHERE livreur_id = $1', [lv]))[0].n);
  await call('cash.livreurCollect', admin, { livreurId: lv, ids: [id] });
  await assert.rejects(call('cash.livreurCollect', admin, { livreurId: lv, ids: [id] }), /déjà encaissée/);
  assert.equal(Number((await db.query('SELECT count(*)::int AS n FROM cash_handovers WHERE livreur_id = $1', [lv]))[0].n), h0 + 1);
});

test('a courier payment’s « Reçu » twice, and at the same moment: in the caisse once', async () => {
  const admin = await as(EMAILS.admin);
  const zr = Number((await db.query(`SELECT id FROM delivery_companies WHERE kind = 'zr' LIMIT 1`))[0].id);
  await db.query('DELETE FROM courier_balances WHERE company_id = $1', [zr]);
  const v: any = await call('caisse.pay', admin, { companyId: zr });
  const wait = v.payments.find((p: any) => !p.done);
  assert.ok(wait, 'a payment waits at the office');
  const b0 = await bal(admin, 'bank');
  const both = await Promise.allSettled([call('caisse.payReceive', admin, { id: wait.id, into: 'bank' }), call('caisse.payReceive', admin, { id: wait.id, into: 'bank' })]);
  assert.equal(both.filter((x) => x.status === 'fulfilled').length, 1);
  await assert.rejects(call('caisse.payReceive', admin, { id: wait.id, into: 'bank' }), /déjà/);
  assert.equal(await bal(admin, 'bank'), b0 + wait.amount);
});

/** A pending acompte request of `email`, written as the app writes it (the ask itself is tested below). */
const pendingAsk = async (email: string, amount: number) => {
  const pid = await idOf(email);
  await db.query(`UPDATE pay_requests SET status = 'cancelled' WHERE profile_id = $1 AND status = 'pending'`, [pid]);
  return Number((await db.query('INSERT INTO pay_requests (profile_id, amount, note, asked_at) VALUES ($1,$2,NULL,now()) RETURNING id', [pid, amount]))[0].id);
};
const payments = async (requestId: number) => Number((await db.query(`SELECT count(*)::int AS n FROM pay_payments WHERE request_id = $1 AND status <> 'cancelled'`, [requestId]))[0].n);

test('an acompte « Payer » sent twice: paid once', async () => {
  const admin = await as(EMAILS.admin);
  await fill(admin);
  const req = await pendingAsk(EMAILS.conf, 800);
  const b0 = await bal(admin, 'main');
  await call('pay.pay', admin, { kind: 'acompte', requestId: req, caisse: 'main', amount: 800 });
  await assert.rejects(call('pay.pay', admin, { kind: 'acompte', requestId: req, caisse: 'main', amount: 800 }), /plus en attente/);
  assert.equal(await payments(req), 1);
  assert.equal(await bal(admin, 'main'), b0 - 800);
});

test('an acompte « Payer » that read the request while the first one was paying it: paid once', async () => {
  const admin = await as(EMAILS.admin);
  await fill(admin);
  const req = await pendingAsk(EMAILS.conf2, 600);
  const b0 = await bal(admin, 'main');
  const input = { kind: 'acompte' as const, requestId: req, caisse: 'main' as const, amount: 600 };
  // the first click pays; the second has read the request « waiting » and takes the person's lock only after the first
  let first!: Promise<unknown>;
  const second = (async () => {
    const late = held(admin, /INSERT INTO action_locks/, new Promise((ok) => setTimeout(ok, 0)).then(() => first));
    return call('pay.pay', late, input);
  })();
  first = call('pay.pay', admin, input);
  const r = await Promise.allSettled([first, second]);
  assert.equal(r[0].status, 'fulfilled', 'the first click pays');
  assert.equal(r[1].status, 'rejected', 'the second pays nothing');
  assert.match(String((r[1] as PromiseRejectedResult).reason?.message), /plus en attente/);
  assert.equal(await payments(req), 1, 'one payment');
  assert.equal(await bal(admin, 'main'), b0 - 600, 'the caisse paid once');
});

test('a payment cancelled twice, and at the same moment: the money comes back once', async () => {
  const admin = await as(EMAILS.admin);
  await fill(admin);
  const req = await pendingAsk(EMAILS.suivi, 400);
  const b0 = await bal(admin, 'main');
  const p: any = await call('pay.pay', admin, { kind: 'acompte', requestId: req, caisse: 'main', amount: 400 });
  await Promise.allSettled([call('pay.cancel', admin, { paymentId: p.id }), call('pay.cancel', admin, { paymentId: p.id })]);
  await assert.rejects(call('pay.cancel', admin, { paymentId: p.id }), /introuvable/);
  assert.equal(await bal(admin, 'main'), b0, 'the money is back once');
  assert.equal((await db.query('SELECT status FROM pay_requests WHERE id = $1', [req]))[0].status, 'pending', 'the request waits again, once');
});

test('two acompte asks at the same moment, both reading « no request waiting »: one request waiting', async () => {
  const admin = await as(EMAILS.admin);
  // a monthly pay from the 1st, acomptes up to 100 000 DA from the 1st; a person who has earned something this month
  await call('pay.settings', admin, { calendar: { every: 'month', day: 1 }, acompte: { max: 100000, fromDay: 1 } });
  const board: any = await call('pay.board', admin, {});
  let who: { ctx: Ctx; id: number; room: number } | null = null;
  for (const p of board.people) {
    const email = (await db.query('SELECT email FROM profiles WHERE id = $1', [p.id]))[0]?.email;
    if (!email) continue;
    await db.query(`UPDATE pay_requests SET status = 'cancelled' WHERE profile_id = $1 AND status = 'pending'`, [p.id]);
    const ctx = await as(email).catch(() => null);
    if (!ctx) continue;
    const mine: any = await call('pay.mine', ctx, {}).catch(() => null);
    if (mine?.acompte?.available >= 2) {
      who = { ctx, id: p.id, room: mine.acompte.available };
      break;
    }
  }
  assert.ok(who, 'someone on the demo has earned something this month');
  // both asks read « no request waiting » before either writes: the first writes only once the second has looked (or
  // is done), the second only once the first is done
  let first!: Promise<unknown>;
  let looked!: () => void;
  const secondLooked = new Promise<void>((ok) => (looked = ok));
  const second = (async () => {
    const late = held(who!.ctx, /INSERT INTO pay_requests/, new Promise((ok) => setTimeout(ok, 0)).then(() => first), { re: /FROM pay_requests WHERE profile_id = \$1 AND status = 'pending'/, then: () => looked() });
    return call('pay.ask', late, { amount: 1 });
  })();
  first = call('pay.ask', held(who.ctx, /INSERT INTO pay_requests/, Promise.race([secondLooked, second.catch(() => undefined)])), { amount: 1 });
  await Promise.allSettled([first, second]);
  const waiting = Number((await db.query(`SELECT count(*)::int AS n FROM pay_requests WHERE profile_id = $1 AND status = 'pending'`, [who.id]))[0].n);
  assert.equal(waiting, 1, 'one request waiting, never two');
});

test('a caisse removed twice at the same moment, its money moved to main: moved once', async () => {
  const admin = await as(EMAILS.admin);
  const made: any = await call('caisse.create', admin, { name: `Coffre ${randomUUID().slice(0, 6)}`, kind: 'cash' });
  const key = made.key ?? `c${made.id}`;
  await call('caisse.add', admin, { caisse: key, kind: 'income', amount: 5000, note: null });
  const m0 = await bal(admin, 'main');
  const r = await Promise.allSettled([call('caisse.remove', admin, { key, moveTo: 'main' }), call('caisse.remove', admin, { key, moveTo: 'main' })]);
  assert.equal(r.filter((x) => x.status === 'fulfilled').length, 1, 'one remove is done');
  assert.equal(await bal(admin, 'main'), m0 + 5000, 'its money in main once');
  const left = Number((await db.query(`SELECT COALESCE(sum(amount), 0)::bigint AS v FROM cash_moves WHERE caisse = $1 AND cancelled_at IS NULL`, [key]))[0].v);
  assert.equal(left, 0, 'the removed caisse is empty, never below zero');
  // sent again afterwards: the caisse is gone, nothing moves
  await assert.rejects(call('caisse.remove', admin, { key, moveTo: 'main' }));
  assert.equal(await bal(admin, 'main'), m0 + 5000);
});

test('« Refuser » that read the acompte request while « Payer » was paying it: the payment stays, never « refusé »', async () => {
  const admin = await as(EMAILS.admin);
  await fill(admin);
  const req = await pendingAsk(EMAILS.manager, 500);
  let first!: Promise<unknown>;
  const refuse = (async () => {
    const late = held(admin, /INSERT INTO action_locks/, new Promise((ok) => setTimeout(ok, 0)).then(() => first));
    return call('pay.refuse', late, { requestId: req });
  })();
  first = call('pay.pay', admin, { kind: 'acompte', requestId: req, caisse: 'main', amount: 500 });
  const r = await Promise.allSettled([first, refuse]);
  assert.equal(r[0].status, 'fulfilled');
  assert.equal(r[1].status, 'rejected', 'the refusal finds it paid');
  assert.equal((await db.query('SELECT status FROM pay_requests WHERE id = $1', [req]))[0].status, 'paid');
  assert.equal(await payments(req), 1);
});
