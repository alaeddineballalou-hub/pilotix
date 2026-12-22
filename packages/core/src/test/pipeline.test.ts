// A service seller's Leads (the owner, 21 Dec 2026): the score of the filter (« 4 Score + agent filtre »: green straight
// to the closer, red out, orange called by the filter agent), the filter agent's and the closer's buttons, the RDV in a
// session or at an hour, the menu's numbers, a Meta form's lead becoming a lead (never an order), and a product seller
// that sees none of it.
import assert from 'node:assert/strict';
import { before, test } from 'node:test';
import { defaultLeadsSettings, scoreLead } from '@pilotix/shared';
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

test('the Accueil: how many wait at each step, the new ones by the colour they came with', async () => {
  const h = await call('pipeline.home', samira, { days: 7 });
  assert.ok(h.steps.filtre > 0 && h.steps.qualifie >= 0 && h.steps.rdv >= 1 && h.steps.lost >= 1);
  assert.equal(h.arrived.all, h.arrived.green + h.arrived.orange + h.arrived.red);
  assert.ok(h.arrived.green >= 4 && h.arrived.red >= 1);
});
