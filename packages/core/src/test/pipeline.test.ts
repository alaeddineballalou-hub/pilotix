// A service seller's Leads (the owner, 21 Dec 2026): the score of the filter (« 4 Score + agent filtre »: green straight
// to the closer, red out, orange called by the filter agent), the filter agent's and the closer's buttons, the RDV in a
// session or at an hour, the menu's numbers, a Meta form's lead becoming a lead (never an order), and a product seller
// that sees none of it. Part 3 (22 Dec 2026): the RDV's day — the reminder, the door (« Venu », « Absent », « Payé » by
// the boutique's own staff only), the check 2 days after « Venu » (« Il a payé » rings the owners), the sessions and the
// reminder's words in Réglages, the agenda.
import assert from 'node:assert/strict';
import { before, test } from 'node:test';
import { DEFAULT_REMINDER, defaultLeadsSettings, fillReminder, firstPart, reminderLang, scoreLead } from '@pilotix/shared';
import { call as rawCall, Ctx, Db } from '../index';
import { ingestLead } from '../modules/leads';
import { EMAILS, setup } from './harness';

const call = (name: string, ctx: Ctx, input: unknown) => rawCall(name, ctx, input) as Promise<any>;

/** The same people, in a boutique that sells a training (its kind of business is on the request, as on a server). */
const service = (c: Ctx): Ctx => ({ ...c, shop: { id: 7, slug: 'centre-nour', primary: false, features: null, locked: false, demo: false, maxUsers: null, maxDrivers: null, kind: 'store', business: 'formation' } });

let db: Db;
let admin: Ctx;
let vendeur: Ctx;
let samira: Ctx;
let rania: Ctx;
let karim: Ctx;
let shopAdmin: Ctx;

before(async () => {
  const s = await setup(20);
  db = s.db;
  shopAdmin = await s.as(EMAILS.admin);
  admin = service(shopAdmin);
  vendeur = service(await s.as(EMAILS.vendeur));
  samira = service(await s.as(EMAILS.conf));
  rania = service(await s.as(EMAILS.conf2));
  karim = service(await s.as(EMAILS.depot));
});

let phoneN = 0;
const ph = () => `0770${String(++phoneN).padStart(6, '0')}`;
const BEST = { dispo: 'oui', prix: 'oui', niveau: 'debutant', proche: 'proche' };

test('the score: green with every good answer, orange while answers are missing, red when it cannot reach the bar', () => {
  const s = defaultLeadsSettings('formation');
  assert.deepEqual(scoreLead(BEST, s), { score: 100, best: 100, missing: [], color: 'green' });
  assert.equal(scoreLead({ dispo: 'oui', prix: 'oui' }, s).color, 'orange');
  assert.deepEqual(scoreLead({ dispo: 'oui', prix: 'oui' }, s).missing, ['niveau', 'proche']);
  // a « no » to the date and the price: even the best answers to the rest stay under the red bar (40)
  assert.equal(scoreLead({ dispo: 'non', prix: 'non', niveau: 'avance', proche: 'loin' }, s).color, 'red');
  assert.equal(scoreLead({ dispo: 'non', prix: 'non' }, s).color, 'orange'); // 0 + 0 + 20 + 20 = 40: still worth a call
  assert.equal(scoreLead({ dispo: 'non', prix: 'non', niveau: 'avance' }, s).color, 'red'); // 10 + 20 at best
  // with every answer but under the green bar: orange (the filter agent decides)
  assert.equal(scoreLead({ dispo: 'avoir', prix: 'oui', niveau: 'moyen', proche: 'loin' }, s).color, 'orange');
  // a product seller has no questions; a boutique without questions: always orange
  assert.equal(defaultLeadsSettings('produits').questions.length, 0);
  assert.equal(scoreLead({}, { ...s, questions: [] }).color, 'orange');
});

test('a product seller has no Leads', async () => {
  await assert.rejects(call('pipeline.list', shopAdmin, { page: 'filtre', tab: 'nouveaux' }), /vendent un service/);
  const c = await call('orders.counts', shopAdmin, {});
  assert.equal('leads' in c, false);
});

test('a lead added by hand goes where its colour sends it; one open lead per number', async () => {
  await assert.rejects(call('pipeline.add', samira, { name: 'Amine', phone: '021 12', answers: {} }), /Numéro/);
  await assert.rejects(call('pipeline.add', samira, { name: 'A', phone: ph() }), /nom/);
  await assert.rejects(call('pipeline.add', karim, { name: 'Amine', phone: ph() }), /Accès refusé/);

  const green = await call('pipeline.add', samira, { name: 'Amine Bensaïd', phone: ph(), answers: BEST });
  assert.deepEqual([green.stage, green.state, green.color], ['qualifie', 'new', 'green']);
  assert.equal(green.lead.qualifiedAuto, true);

  const red = await call('pipeline.add', samira, { name: 'Karim Aït Ali', phone: ph(), answers: { dispo: 'non', prix: 'non', niveau: 'avance' } });
  assert.deepEqual([red.stage, red.state, red.color, red.lead.lostReason], ['filtre', 'unqualified', 'red', 'Score trop bas']);

  const p = ph();
  const orange = await call('pipeline.add', samira, { name: 'Lina Hamidi', phone: p, answers: { niveau: 'debutant' } });
  assert.deepEqual([orange.stage, orange.state, orange.color], ['filtre', 'new', 'orange']);
  assert.deepEqual(orange.lead.missing, ['dispo', 'prix', 'proche']);
  await assert.rejects(call('pipeline.add', samira, { name: 'Lina', phone: p.replace(/^0/, '+213 ') }), /déjà un lead en cours/);
  // a red one's number may come back (it is not open)
  const again = await call('pipeline.add', samira, { name: 'Karim', phone: red.lead.phone });
  assert.equal(again.stage, 'filtre');
});

test('the filter agent: answers, no answer three times = Injoignable, back to call, « Qualifié · au closer »', async () => {
  const l = (await call('pipeline.add', samira, { name: 'Walid Touati', phone: ph() })).lead;
  let x = await call('pipeline.answer', samira, { id: l.id, question: 'dispo', answer: 'oui' });
  assert.equal(x.score, 30);
  await assert.rejects(call('pipeline.answer', samira, { id: l.id, question: 'dispo', answer: 'peut-etre' }), /n’existe plus/);
  x = await call('pipeline.answer', samira, { id: l.id, question: 'dispo', answer: null });
  assert.equal(x.score, 0);
  x = await call('pipeline.call', samira, { id: l.id, step: 'filtre', result: 'no_answer' });
  assert.deepEqual([x.state, x.tries], ['in_progress', 1]);
  await assert.rejects(call('pipeline.call', samira, { id: l.id, step: 'filtre', result: 'callback', callAt: new Date(Date.now() - 60_000).toISOString() }), /quand rappeler/);
  x = await call('pipeline.call', samira, { id: l.id, step: 'filtre', result: 'no_answer' });
  x = await call('pipeline.call', samira, { id: l.id, step: 'filtre', result: 'no_answer' });
  assert.deepEqual([x.stage, x.state, x.lostReason], ['filtre', 'unqualified', 'Injoignable']);
  await assert.rejects(call('pipeline.qualify', samira, { id: l.id }), /déjà changé/);
  x = await call('pipeline.reopen', samira, { id: l.id, from: 'nonqualifies' });
  assert.deepEqual([x.state, x.tries, x.lostReason], ['new', 0, '']);
  x = await call('pipeline.qualify', rania, { id: l.id });
  assert.deepEqual([x.stage, x.state, x.qualifiedAuto], ['qualifie', 'new', false]);
  assert.ok(x.qualifiedBy);
  // written down, in order
  const g = await call('pipeline.get', samira, { id: l.id });
  assert.deepEqual(
    g.events.map((e: any) => e.kind),
    ['created', 'answer', 'answer', 'no_answer', 'no_answer', 'unqualified', 'reopened', 'qualified'],
  );
});

test('the lists: each tab its leads, a call back that is due first, a name or a number to find', async () => {
  const a = (await call('pipeline.add', samira, { name: 'Imane Chérif', phone: ph() })).lead;
  const b = (await call('pipeline.add', samira, { name: 'Nesrine Bouzid', phone: ph() })).lead;
  await call('pipeline.call', samira, { id: a.id, step: 'filtre', result: 'callback', callAt: new Date(Date.now() + 3_600_000).toISOString() });
  // its call back is due now
  await db.query(`UPDATE svc_leads SET call_at = now() - interval '5 minutes' WHERE id = $1`, [a.id]);
  const encours = await call('pipeline.list', samira, { page: 'filtre', tab: 'encours' });
  assert.equal(encours.rows[0].id, a.id);
  const nouveaux = await call('pipeline.list', samira, { page: 'filtre', tab: 'nouveaux' });
  assert.ok(nouveaux.rows.some((r: any) => r.id === b.id));
  assert.equal(nouveaux.counts.nouveaux, nouveaux.total);
  const found = await call('pipeline.list', samira, { page: 'filtre', tab: 'nouveaux', q: 'nesrine' });
  assert.deepEqual(found.rows.map((r: any) => r.id), [b.id]);
  const byPhone = await call('pipeline.list', samira, { page: 'filtre', tab: 'nouveaux', q: b.phone.slice(-6) });
  assert.deepEqual(byPhone.rows.map((r: any) => r.id), [b.id]);
  // the menu: À filtrer counts the new ones and the due call back
  const c = await call('orders.counts', samira, {});
  assert.equal(c.leads.filtre, nouveaux.counts.nouveaux + 1);
});

test('the closer: a session with a free seat (never one too many), or a day and an hour; « Perdu »; back', async () => {
  const day = new Date(Date.now() + 10 * 86_400_000);
  const ses = (await db.query(`INSERT INTO rdv_sessions (title, city, place, starts_at, seats) VALUES ('E-commerce de zéro', 'Alger', 'Hydra', $1, 1) RETURNING id`, [day.toISOString()]))[0];
  const sessions = (await call('pipeline.sessions', samira, {})).sessions;
  assert.deepEqual(
    sessions.filter((s: any) => s.id === Number(ses.id)).map((s: any) => s.free),
    [1],
  );
  const one = (await call('pipeline.add', samira, { name: 'Sofiane Rahmani', phone: ph(), answers: BEST })).lead;
  const two = (await call('pipeline.add', samira, { name: 'Meriem Kaci', phone: ph(), answers: BEST })).lead;
  await assert.rejects(call('pipeline.book', karim, { id: one.id, sessionId: Number(ses.id) }), /Accès refusé/);
  let x = await call('pipeline.book', rania, { id: one.id, sessionId: Number(ses.id) });
  assert.deepEqual([x.stage, x.rdvSession?.id, x.rdvAt], ['rdv', Number(ses.id), day.toISOString()]);
  assert.ok(x.closer);
  await assert.rejects(call('pipeline.book', rania, { id: two.id, sessionId: Number(ses.id) }), /complète/);
  // a closed session takes no RDV, even by its number
  const shut = (await db.query(`INSERT INTO rdv_sessions (title, city, place, starts_at, seats, open) VALUES ('Fermée', 'Alger', 'Hydra', $1, 9, false) RETURNING id`, [day.toISOString()]))[0];
  assert.ok(!(await call('pipeline.sessions', samira, {})).sessions.some((s: any) => s.id === Number(shut.id)));
  await assert.rejects(call('pipeline.book', rania, { id: two.id, sessionId: Number(shut.id) }), /fermée/);
  await assert.rejects(call('pipeline.book', rania, { id: two.id, at: new Date(Date.now() - 1000).toISOString() }), /déjà passé/);
  const at = new Date(Date.now() + 2 * 86_400_000).toISOString();
  x = await call('pipeline.book', rania, { id: two.id, at });
  assert.deepEqual([x.stage, x.rdvSession, x.rdvAt], ['rdv', null, at]);
  const avenir = await call('pipeline.list', rania, { page: 'rdvs', tab: 'avenir' });
  assert.ok([one.id, two.id].every((i) => avenir.rows.some((r: any) => r.id === i)));
  x = await call('pipeline.lose', rania, { id: two.id, reason: 'Trop loin' });
  assert.deepEqual([x.stage, x.lostReason], ['lost', 'Trop loin']);
  const perdus = await call('pipeline.list', rania, { page: 'closes', tab: 'perdus' });
  assert.ok(perdus.rows.some((r: any) => r.id === two.id));
  x = await call('pipeline.reopen', rania, { id: two.id, from: 'perdus' });
  assert.deepEqual([x.stage, x.state, x.lostReason], ['qualifie', 'new', '']);
  // a qualified lead that never answers: Perdu · Injoignable
  for (let k = 0; k < 3; k++) x = await call('pipeline.call', rania, { id: two.id, step: 'qualifies', result: 'no_answer' });
  assert.deepEqual([x.stage, x.lostReason], ['lost', 'Injoignable']);
});

test('Réglages: only who may change them; the open leads take the new score', async () => {
  const s = (await call('pipeline.settings', samira, {})).settings;
  // a plain agent: Réglages is the managers' tab
  await assert.rejects(call('pipeline.filterSave', samira, { questions: s.questions, green: 60, red: 30, maxTries: 3 }), /Accès refusé/);
  await assert.rejects(call('pipeline.filterSave', vendeur, { questions: s.questions, green: 30, red: 60, maxTries: 3 }), /sous la barre verte/);
  const l = (await call('pipeline.add', samira, { name: 'Rania Saadi', phone: ph(), answers: { dispo: 'oui', prix: 'oui', niveau: 'debutant', proche: 'loin' } })).lead;
  assert.equal(l.score, 85);
  // the distance question is gone: the lead's score drops its answer
  const saved = await call('pipeline.filterSave', vendeur, { questions: s.questions.filter((q: any) => q.id !== 'proche'), green: 60, red: 30, maxTries: 2 });
  assert.deepEqual(
    saved.settings.questions.map((q: any) => q.id),
    ['dispo', 'prix', 'niveau'],
  );
  const g = await call('pipeline.get', samira, { id: l.id });
  assert.equal(g.lead.score, 80);
  assert.equal(g.lead.answers.proche, undefined);
  await call('pipeline.scriptSave', vendeur, { script: 'Bonjour, je vous appelle de la part du Centre Nour…' });
  const after = (await call('pipeline.settings', samira, {})).settings;
  assert.equal(after.maxTries, 2);
  assert.match(after.script, /Centre Nour/);
  // back as they were for the other tests
  await call('pipeline.filterSave', vendeur, { questions: s.questions, green: 70, red: 40, maxTries: 3 });
});

test('a Meta form’s lead becomes a lead (never an order), its answers read from the form', async () => {
  await db.query(`INSERT INTO lead_forms (form_id, page_id, name, questions) VALUES ('svc-1', '', 'Formation e-commerce', '[]') ON CONFLICT DO NOTHING`);
  const orders = Number((await db.query('SELECT count(*)::int AS n FROM orders'))[0].n);
  const p = ph();
  const r = await ingestLead(admin, {
    id: '990001',
    formId: 'svc-1',
    fieldData: [
      { name: 'full_name', values: ['Hichem Lounis'] },
      { name: 'phone_number', values: [`+213${p.slice(1)}`] },
      { name: 'disponible_pour_la_prochaine_session_?', values: ['Oui'] },
      { name: 'd’accord_avec_le_prix_de_la_formation_?', values: ['oui'] },
      { name: 'son_niveau_?', values: ['Débutant'] },
      { name: 'peut_venir_au_centre_?', values: ['Oui, proche'] },
    ],
  });
  assert.equal(r?.status, 'created');
  assert.equal(Number((await db.query('SELECT count(*)::int AS n FROM orders'))[0].n), orders);
  const m = (await db.query('SELECT svc_lead_id FROM leads WHERE id = $1', [r!.leadId]))[0];
  const g = await call('pipeline.get', samira, { id: Number(m.svc_lead_id) });
  assert.deepEqual([g.lead.source, g.lead.stage, g.lead.color, g.lead.score], ['meta', 'qualifie', 'green', 100]);
  assert.match(g.lead.sourceNote, /Formation e-commerce/);
  // the same person again from the form: kept as a duplicate of the open lead
  const dup = await ingestLead(admin, { id: '990002', formId: 'svc-1', fieldData: [{ name: 'full_name', values: ['Hichem'] }, { name: 'phone_number', values: [p] }] });
  assert.equal(dup?.status, 'dup');
  // a number Pilotix cannot read: waits on Formulaires (to fix)
  const bad = await ingestLead(admin, { id: '990003', formId: 'svc-1', fieldData: [{ name: 'full_name', values: ['Sans numéro'] }, { name: 'phone_number', values: ['12'] }] });
  assert.equal(bad?.status, 'fix');
});

test('a new lead from a Meta form tells the open screens, once, when it is saved (R-14)', async () => {
  await db.query(`INSERT INTO lead_forms (form_id, page_id, name, questions) VALUES ('svc-live', '', 'Formation live', '[]') ON CONFLICT DO NOTHING`);
  const heard: { type: string; id?: number; inTx: boolean }[] = [];
  let open = 0;
  const watched: Db = {
    query: (sql, params) => db.query(sql, params),
    tx: async (fn) => {
      open++;
      try {
        return await db.tx(fn);
      } finally {
        open--;
      }
    },
  };
  const ctx: Ctx = { ...admin, db: watched, emit: (e) => heard.push({ type: e.type, id: e.id, inTx: open > 0 }) };
  const send = (id: string, phone: string) =>
    ingestLead(ctx, { id, formId: 'svc-live', fieldData: [{ name: 'full_name', values: ['Meriem Live'] }, { name: 'phone_number', values: [phone] }] });
  const p = ph();
  const r = await send('990101', p);
  assert.equal(r?.status, 'created');
  const made = Number((await db.query('SELECT svc_lead_id FROM leads WHERE id = $1', [r!.leadId]))[0].svc_lead_id);
  assert.deepEqual(heard, [{ type: 'lead', id: made, inTx: false }], 'one update, for this lead, after the transaction');
  // Meta sends the same lead again, the same person fills the form again, a number nobody can read: no new lead to show
  heard.length = 0;
  assert.equal(await send('990101', p), null);
  assert.equal((await send('990102', p))?.status, 'dup');
  assert.equal((await send('990103', '12'))?.status, 'fix');
  assert.deepEqual(heard, []);
});

test('the Accueil: how many wait at each step, the new ones by the colour they came with', async () => {
  const h = await call('pipeline.home', samira, { days: 7 });
  assert.ok(h.steps.filtre > 0 && h.steps.qualifie >= 0 && h.steps.rdv >= 1 && h.steps.lost >= 1);
  assert.equal(h.arrived.all, h.arrived.green + h.arrived.orange + h.arrived.red);
  assert.ok(h.arrived.green >= 4 && h.arrived.red >= 1);
});

// ---------------------------------------------------------------- part 3: the RDV's day
const DAYMS = 86_400_000;
/** A qualified lead booked at a day and an hour, then moved to `rdvAt` (as if that day came). */
async function booked(name: string, rdvAt: string) {
  const l = (await call('pipeline.add', samira, { name, phone: ph(), answers: BEST })).lead;
  await call('pipeline.book', rania, { id: l.id, at: new Date(Date.now() + 2 * DAYMS).toISOString() });
  await db.query('UPDATE svc_leads SET rdv_at = $2 WHERE id = $1', [l.id, rdvAt]);
  return l as { id: number; phone: string; name: string };
}

test('the RDV’s day: the reminder, the door (« Venu », « Absent », « Payé »), and only the boutique’s staff marks « Payé »', async () => {
  const now = new Date().toISOString();
  const a = await booked('Yasmina Hadj', now);
  const b = await booked('Tarek Mansouri', now);
  const c = await booked('Bilal Chaouch', now);
  // the reminder: the one who calls (never the door)
  await assert.rejects(call('pipeline.reminded', karim, { id: a.id }), /Accès refusé/);
  let x = await call('pipeline.reminded', rania, { id: a.id });
  assert.ok(x.remindedAt);
  // the door sees today's people, and finds one by a piece of the name or the number
  let door = await call('pipeline.door', karim, {});
  assert.ok([a.id, b.id, c.id].every((i) => door.today.some((r: any) => r.id === i)));
  door = await call('pipeline.door', karim, { q: 'yasmina' });
  assert.deepEqual(door.found.map((r: any) => r.id).filter((i: number) => i === a.id), [a.id]);
  door = await call('pipeline.door', karim, { q: b.phone.slice(-6) });
  assert.ok(door.found.some((r: any) => r.id === b.id));
  // « Venu »: RDV › Venus, no longer « Aujourd'hui »
  x = await call('pipeline.came', karim, { id: a.id });
  assert.ok(x.cameAt && !x.paidAt);
  const venus = await call('pipeline.list', rania, { page: 'rdvs', tab: 'venus' });
  assert.ok(venus.rows.some((r: any) => r.id === a.id));
  const today = await call('pipeline.list', rania, { page: 'rdvs', tab: 'aujourdhui' });
  assert.ok(!today.rows.some((r: any) => r.id === a.id) && today.rows.some((r: any) => r.id === b.id));
  await assert.rejects(call('pipeline.came', karim, { id: a.id }), /déjà|liste/i);
  // « Payé »: the boutique's own staff only — never an agent who calls, never an agency's agent
  await assert.rejects(call('pipeline.paid', rania, { id: a.id, amount: 25_000 }), /Accès refusé/);
  await db.query('UPDATE profiles SET agency_id = 99 WHERE id = $1', [karim.session.profile.id]);
  try {
    await assert.rejects(call('pipeline.paid', karim, { id: a.id, amount: 25_000 }), /pas par une agence/);
  } finally {
    await db.query('UPDATE profiles SET agency_id = NULL WHERE id = $1', [karim.session.profile.id]);
  }
  await assert.rejects(call('pipeline.paid', karim, { id: a.id, amount: 0 }));
  x = await call('pipeline.paid', karim, { id: a.id, amount: 25_000 });
  assert.deepEqual([x.stage, x.paidAmount, x.paidBy, !!x.cameAt], ['closed', 25_000, karim.session.profile.name, true]);
  await assert.rejects(call('pipeline.paid', karim, { id: a.id, amount: 25_000 }), /Déjà payé/);
  const closes = await call('pipeline.list', vendeur, { page: 'closes', tab: 'closes' });
  assert.ok(closes.rows.some((r: any) => r.id === a.id));
  // « Payé » straight at the door: the person came too
  x = await call('pipeline.paid', vendeur, { id: c.id, amount: 18_000 });
  assert.deepEqual([x.stage, !!x.cameAt], ['closed', true]);
  // « Absent »: RDV › Absents; another RDV puts them back to come, the absence forgotten
  x = await call('pipeline.absent', karim, { id: b.id });
  assert.ok(x.absentAt && !x.cameAt);
  const absents = await call('pipeline.list', rania, { page: 'rdvs', tab: 'absents' });
  assert.ok(absents.rows.some((r: any) => r.id === b.id));
  x = await call('pipeline.book', rania, { id: b.id, at: new Date(Date.now() + 3 * DAYMS).toISOString() });
  assert.deepEqual([x.stage, x.absentAt, x.cameAt], ['rdv', null, null]);
  const avenir = await call('pipeline.list', rania, { page: 'rdvs', tab: 'avenir' });
  assert.ok(avenir.rows.some((r: any) => r.id === b.id));
  // the Accueil counts what was paid
  const h = await call('pipeline.home', vendeur, { days: 1 });
  assert.ok(h.paid >= 43_000);
});

test('2 days after « Venu » with nothing paid, the agent asks; « Il a payé » rings the boutique’s owners', async () => {
  const then = new Date(Date.now() - 3 * DAYMS).toISOString();
  const d = await booked('Omar Belkacem', then);
  await call('pipeline.came', karim, { id: d.id });
  await db.query('UPDATE svc_leads SET came_at = $2 WHERE id = $1', [d.id, then]);
  const one = (rows: any[]) => rows.find((r) => r.id === d.id);
  assert.equal(one((await call('pipeline.list', rania, { page: 'rdvs', tab: 'venus' })).rows).payCheckDue, true);
  // the menu shows it to who calls, not to the door
  const forAgent = (await call('orders.counts', rania, {})).leads.rdvs;
  const forDoor = (await call('orders.counts', karim, {})).leads.rdvs;
  assert.ok(forAgent > forDoor);
  await assert.rejects(call('pipeline.paySaid', karim, { id: d.id, said: 'paid' }), /Accès refusé/);
  let x = await call('pipeline.paySaid', rania, { id: d.id, said: 'not_paid' });
  assert.deepEqual([x.paySaid, x.payCheckDue], ['not_paid', false]);
  const before = Number((await db.query(`SELECT count(*)::int AS n FROM inbox WHERE tag = $1`, [`svc-pay-${d.id}`]))[0].n);
  assert.equal(before, 0);
  x = await call('pipeline.paySaid', rania, { id: d.id, said: 'paid' });
  assert.equal(x.paySaid, 'paid');
  const rung = await db.query(`SELECT i.profile_id, i.important, p.roles, p.agency_id FROM inbox i JOIN profiles p ON p.id = i.profile_id WHERE i.tag = $1`, [`svc-pay-${d.id}`]);
  assert.ok(rung.length >= 1);
  assert.ok(rung.every((r: any) => r.important && r.agency_id === null && (r.roles.includes('admin') || r.roles.includes('vendeur'))));
  // « Payé » afterwards closes it; what was said cannot be changed then
  await call('pipeline.paid', karim, { id: d.id, amount: 25_000 });
  await assert.rejects(call('pipeline.paySaid', rania, { id: d.id, said: 'not_paid' }));
});

test('RDV › Réglages: the sessions (never fewer seats than taken; the RDV follow a new day), the reminder’s words; the owners only', async () => {
  const date = new Date(Date.now() + 20 * DAYMS).toISOString().slice(0, 10);
  const ses = { title: 'Facebook Ads pour débutants', city: 'Alger', place: 'Hydra, salle 1', date, start: '09:00', end: '15:00', seats: 2, price: 18_000, open: true };
  await assert.rejects(call('pipeline.sessionSave', samira, ses), /Accès refusé/);
  await assert.rejects(call('pipeline.sessionSave', admin, { ...ses, start: '09:00', end: '08:00' }), /fin/);
  const made = (await call('pipeline.sessionSave', admin, ses)).session;
  assert.deepEqual([made.title, made.seats, made.price, made.held], [ses.title, 2, 18_000, 0]);
  assert.ok((await call('pipeline.sessionsAll', admin, {})).sessions.some((s: any) => s.id === made.id));
  const one = (await call('pipeline.add', samira, { name: 'Hanane Mebarki', phone: ph(), answers: BEST })).lead;
  const two = (await call('pipeline.add', samira, { name: 'Zakaria Ouadah', phone: ph(), answers: BEST })).lead;
  await call('pipeline.book', rania, { id: one.id, sessionId: made.id });
  await call('pipeline.book', rania, { id: two.id, sessionId: made.id });
  await assert.rejects(call('pipeline.sessionSave', admin, { ...ses, id: made.id, seats: 1 }), /déjà prises/);
  // another day: its RDV follow (and the door reads the session's price)
  const later = new Date(Date.now() + 21 * DAYMS).toISOString().slice(0, 10);
  const moved = (await call('pipeline.sessionSave', admin, { ...ses, id: made.id, date: later })).session;
  const l = (await call('pipeline.list', rania, { page: 'rdvs', tab: 'avenir' })).rows.find((r: any) => r.id === one.id);
  assert.equal(l.rdvAt, moved.startsAt);
  assert.equal(l.price, 18_000);
  // the agenda of that week has the session and its people
  const ag = await call('pipeline.agenda', karim, { from: later });
  assert.equal(ag.sessions.find((s: any) => s.id === made.id)?.held, 2);
  assert.ok([one.id, two.id].every((i) => ag.rdv.some((r: any) => r.id === i && r.state === 'waiting')));
  // put away when someone took it (its RDV stay); gone when nobody did
  assert.equal((await call('pipeline.sessionArchive', admin, { id: made.id })).archived, true);
  assert.ok(!(await call('pipeline.sessions', samira, {})).sessions.some((s: any) => s.id === made.id));
  const empty = (await call('pipeline.sessionSave', admin, { ...ses, title: 'Vide' })).session;
  assert.equal((await call('pipeline.sessionArchive', admin, { id: empty.id })).archived, false);
  assert.equal(Number((await db.query('SELECT count(*)::int AS n FROM rdv_sessions WHERE id = $1', [empty.id]))[0].n), 0);
  // the reminder's words: the owners change them
  await assert.rejects(call('pipeline.reminderSave', samira, { reminder: 'x' }), /Accès refusé/);
  const r = await call('pipeline.reminderSave', admin, { reminder: 'Salam {prenom}, rendez-vous {rdv}.' });
  assert.equal(r.settings.reminder, 'Salam {prenom}, rendez-vous {rdv}.');
  assert.equal((await call('pipeline.settings', samira, {})).settings.reminder, 'Salam {prenom}, rendez-vous {rdv}.');
});

test('the reminder’s words: the RDV in the message’s own language, a word not used left out', () => {
  const v = { prenom: 'Rania', boutique: 'Centre Nour', jour: 'demain', heure: '10:00', lieu: 'Alger, Hydra', session: 'E-commerce de zéro' };
  assert.equal(reminderLang(DEFAULT_REMINDER), 'fr');
  assert.match(fillReminder(DEFAULT_REMINDER, v), /Bonjour Rania, c’est Centre Nour\. .*: demain à 10:00 — E-commerce de zéro — Alger, Hydra\./);
  const ar = 'السلام عليكم {prenom}، موعدك {rdv}. {inconnu}';
  assert.equal(reminderLang(ar), 'ar');
  assert.equal(fillReminder(ar, { ...v, jour: 'غدًا' }), 'السلام عليكم Rania، موعدك غدًا على الساعة 10:00 — E-commerce de zéro — Alger, Hydra.');
  // a day and an hour (no session): no empty « — »; an unknown word is taken out
  assert.equal(fillReminder('{rdv}', { ...v, session: '', lieu: '' }), 'demain à 10:00');
  assert.equal(fillReminder('', { ...v, heure: '' }).includes('demain — E-commerce'), true);
});

test('the review’s cases: a new RDV forgets the old answer; « Absent » on the day; a moved session is reminded again; the gap is the owners’', async () => {
  // came, « Pas encore », lost, taken back, booked again: asked again 2 days after the new « Venu »
  const then = new Date(Date.now() - 3 * DAYMS).toISOString();
  const e = await booked('Lydia Boukhalfa', then);
  await call('pipeline.came', karim, { id: e.id });
  await call('pipeline.paySaid', rania, { id: e.id, said: 'not_paid' });
  await call('pipeline.lose', rania, { id: e.id, reason: 'Trop cher' });
  await call('pipeline.reopen', rania, { id: e.id, from: 'perdus' });
  let x = await call('pipeline.book', rania, { id: e.id, at: new Date(Date.now() + 2 * DAYMS).toISOString() });
  assert.deepEqual([x.paySaid, x.cameAt, x.absentAt], [null, null, null]);
  await db.query('UPDATE svc_leads SET rdv_at = $2 WHERE id = $1', [e.id, then]);
  await call('pipeline.came', karim, { id: e.id });
  await db.query('UPDATE svc_leads SET came_at = $2 WHERE id = $1', [e.id, then]);
  assert.equal((await call('pipeline.list', rania, { page: 'rdvs', tab: 'venus' })).rows.find((r: any) => r.id === e.id).payCheckDue, true);
  // « Absent » waits for the RDV's day
  const f = (await call('pipeline.add', samira, { name: 'Tarek Mansouri', phone: ph(), answers: BEST })).lead;
  await call('pipeline.book', rania, { id: f.id, at: new Date(Date.now() + 3 * DAYMS).toISOString() });
  await assert.rejects(call('pipeline.absent', karim, { id: f.id }), /pas encore arrivé/);
  // a session moved to another day: its people are reminded again, nobody stays absent
  const date = new Date(Date.now() + 30 * DAYMS).toISOString().slice(0, 10);
  const ses = (await call('pipeline.sessionSave', admin, { title: 'Créer sa boutique Shopify', city: 'Alger', place: 'Hydra, salle 2', date, start: '10:00', end: '', seats: 5, price: 20_000, open: true })).session;
  const g = (await call('pipeline.add', samira, { name: 'Hanane Mebarki', phone: ph(), answers: BEST })).lead;
  await call('pipeline.book', rania, { id: g.id, sessionId: ses.id });
  await call('pipeline.reminded', rania, { id: g.id });
  await call('pipeline.sessionSave', admin, { title: 'Créer sa boutique Shopify (salle 1)', city: 'Alger', place: 'Hydra, salle 1', date, start: '10:00', end: '', seats: 5, price: 20_000, open: true, id: ses.id });
  let row = (await call('pipeline.list', rania, { page: 'rdvs', tab: 'avenir' })).rows.find((r: any) => r.id === g.id);
  assert.ok(row.remindedAt, 'the same day: the reminder sent stays');
  const later = new Date(Date.now() + 37 * DAYMS).toISOString().slice(0, 10);
  await call('pipeline.sessionSave', admin, { title: 'Créer sa boutique Shopify', city: 'Alger', place: 'Hydra, salle 2', date: later, start: '10:00', end: '', seats: 5, price: 20_000, open: true, id: ses.id });
  row = (await call('pipeline.list', rania, { page: 'rdvs', tab: 'avenir' })).rows.find((r: any) => r.id === g.id);
  assert.equal(row.remindedAt, null);
  // « Il a payé » with nothing marked: an agent can neither turn it into « Pas encore » nor close it « Perdu »; the seller can
  await call('pipeline.paySaid', rania, { id: e.id, said: 'paid' });
  await assert.rejects(call('pipeline.paySaid', rania, { id: e.id, said: 'not_paid' }), /propriétaire/);
  await assert.rejects(call('pipeline.lose', rania, { id: e.id, reason: 'x' }), /propriétaire/);
  x = await call('pipeline.paySaid', vendeur, { id: e.id, said: 'not_paid' });
  assert.equal(x.paySaid, 'not_paid');
  // the money received: the owners' Accueil only
  assert.equal((await call('pipeline.home', rania, { days: 7 })).paid, null);
  assert.equal(typeof (await call('pipeline.home', vendeur, { days: 7 })).paid, 'number');
});

test('the negotiation: « Négocier » after the RDV, the offer within the owner’s limits, « Accord », the first part paid', async () => {
  // the owner allows up to 3 000 DA off, in up to 3 parts; an agent cannot change that
  await assert.rejects(call('pipeline.negoSave', samira, { maxDiscount: 3000, maxParts: 3 }), /Accès refusé/);
  assert.deepEqual((await call('pipeline.negoSave', admin, { maxDiscount: 3000, maxParts: 3 })).settings.nego, { maxDiscount: 3000, maxParts: 3 });
  // a session at 25 000 DA, a person booked on it
  const date = new Date(Date.now() + 15 * DAYMS).toISOString().slice(0, 10);
  const ses = (await call('pipeline.sessionSave', admin, { title: 'E-commerce de zéro', city: 'Alger', place: 'Hydra', date, start: '09:00', end: '', seats: 10, price: 25_000, open: true })).session;
  const l = (await call('pipeline.add', samira, { name: 'Imène Kaddour', phone: ph(), answers: BEST })).lead;
  await call('pipeline.book', rania, { id: l.id, sessionId: ses.id });
  // not before the person came
  await assert.rejects(call('pipeline.negotiate', rania, { id: l.id, objection: 'prix', discount: 0, parts: 1, callAt: null }), /changé/);
  await db.query('UPDATE svc_leads SET rdv_at = $2 WHERE id = $1', [l.id, new Date().toISOString()]);
  await call('pipeline.came', karim, { id: l.id });
  // the owner's limits; the door never negotiates
  await assert.rejects(call('pipeline.negotiate', rania, { id: l.id, objection: 'prix', discount: 5000, parts: 2, callAt: null }), /3000 DA/);
  await assert.rejects(call('pipeline.negotiate', rania, { id: l.id, objection: 'prix', discount: 0, parts: 4, callAt: null }), /3 fois/);
  await assert.rejects(call('pipeline.negotiate', karim, { id: l.id, objection: 'prix', discount: 0, parts: 1, callAt: null }), /Accès refusé/);
  // the session's price, never another; the offer's first part is what the door asks for
  const tomorrow = new Date(Date.now() + DAYMS).toISOString();
  let x = await call('pipeline.negotiate', rania, { id: l.id, objection: 'prix', price: 1000, discount: 3000, parts: 2, callAt: tomorrow, note: 'Attend sa paie' });
  assert.deepEqual([x.stage, x.objection, x.offer, x.callAt, x.note, x.due], ['nego', 'prix', { price: 22_000, base: 25_000, parts: 2, first: 11_000 }, tomorrow, 'Attend sa paie', 11_000]);
  assert.ok((await call('pipeline.list', rania, { page: 'nego', tab: 'encours' })).rows.some((r: any) => r.id === l.id));
  // still on today's door (the RDV was today), with the first part to ask for
  assert.equal((await call('pipeline.door', karim, {})).today.find((r: any) => r.id === l.id)?.due, 11_000);
  // 2 days after the RDV with nothing asked, the 2-day check goes on in Négociation too (no agreement yet)
  await db.query('UPDATE svc_leads SET came_at = $2 WHERE id = $1', [l.id, new Date(Date.now() - 3 * DAYMS).toISOString()]);
  assert.equal((await call('pipeline.list', rania, { page: 'nego', tab: 'encours' })).rows.find((r: any) => r.id === l.id)?.payCheckDue, true);
  assert.ok((await call('orders.counts', rania, {})).leads.nego >= 1);
  // what the person says about paying can be noted before any agreement too
  assert.equal((await call('pipeline.paySaid', rania, { id: l.id, said: 'not_paid' })).paySaid, 'not_paid');
  assert.equal((await call('pipeline.list', rania, { page: 'nego', tab: 'encours' })).rows.find((r: any) => r.id === l.id)?.payCheckDue, false);
  // a second offer keeps the price before the discount (never a discount on a discount)
  x = await call('pipeline.negotiate', rania, { id: l.id, objection: 'famille', discount: 2000, parts: 2, callAt: tomorrow });
  assert.deepEqual([x.objection, x.offer.price, x.offer.base], ['famille', 23_000, 25_000]);
  x = await call('pipeline.negotiate', rania, { id: l.id, objection: 'prix', discount: 3000, parts: 2, callAt: tomorrow });
  assert.deepEqual(x.offer, { price: 22_000, base: 25_000, parts: 2, first: 11_000 });
  // a follow-up due: À relancer, and the menu counts it
  await db.query('UPDATE svc_leads SET call_at = $2 WHERE id = $1', [l.id, new Date(Date.now() - 60_000).toISOString()]);
  assert.ok((await call('pipeline.list', rania, { page: 'nego', tab: 'relancer' })).rows.some((r: any) => r.id === l.id));
  assert.ok((await call('orders.counts', rania, {})).leads.nego >= 1);
  // « Accord »: the day they pay the first part (never a day gone)
  await assert.rejects(call('pipeline.accord', rania, { id: l.id, payOn: '2020-01-01' }), /passé/);
  const payOn = new Date(Date.now() + 2 * DAYMS + 3_600_000).toISOString().slice(0, 10);
  x = await call('pipeline.accord', rania, { id: l.id, payOn });
  assert.ok(x.accordAt);
  assert.equal(x.callAt, null);
  assert.ok((await call('pipeline.list', rania, { page: 'nego', tab: 'accord' })).rows.some((r: any) => r.id === l.id));
  // « Il a payé » with nothing marked: the owners settle it first, « Accord » included (the review, 22 Dec 2026)
  await call('pipeline.paySaid', rania, { id: l.id, said: 'paid' });
  await assert.rejects(call('pipeline.accord', rania, { id: l.id, payOn }), /propriétaire/);
  await assert.rejects(call('pipeline.negotiate', rania, { id: l.id, objection: 'prix', discount: 0, parts: 1, callAt: null }), /propriétaire/);
  assert.ok((await call('pipeline.accord', vendeur, { id: l.id, payOn })).accordAt);
  // « Payé » at the door: the first part closes it (the owner, 22 Dec 2026: The Closer earns at the first payment)
  x = await call('pipeline.paid', karim, { id: l.id, amount: 11_000 });
  assert.deepEqual([x.stage, x.paidAmount, x.offer.price, x.offer.parts], ['closed', 11_000, 22_000, 2]);
  // a business without a negotiation (a salon) says so
  const salon = { ...rania, shop: { ...rania.shop!, business: 'salon' as const } };
  await assert.rejects(call('pipeline.negotiate', salon, { id: l.id, objection: 'prix', discount: 0, parts: 1, callAt: null }), /formations et les écoles/);
});

test('an agreed price in parts: the first part takes what is left over', () => {
  assert.equal(firstPart(22_000, 2), 11_000);
  assert.equal(firstPart(25_000, 3), 8_400);
  assert.equal(firstPart(25_000, 1), 25_000);
  assert.equal(firstPart(18_050, 2), 9_050);
});
