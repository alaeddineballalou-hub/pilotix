// The in-browser demo's service seller (the owner, 21 Dec 2026: Pilotix for service businesses): « Centre Nour », a
// training centre with its own account (a seller never mixes two kinds of business: shared business.ts), whose menu has
// « Leads » instead of « Commandes ». Its team: Sara filters the leads, Yanis is the closer. Its leads are made by the
// real rules (modules/pipeline.ts › createLead: the score sends each one where it goes), then moved as a day of work
// would (calls, call backs, RDV in its next sessions, a few lost). Built the first time one of its people logs in, with
// the platform's tables (as on a server). Safe to call again: it finds it. Only for the in-browser demo (its own
// database): never called on a server. Every name and number is invented.
import { DEMO_SERVICE_ACCOUNTS, DEMO_SERVICE_TEAM } from '@pilotix/shared';
import { num } from './db';
import { createLead, leadsSettings } from './modules/pipeline';
import { loadShop, migrateAll, provisionShop, type Shop } from './platform/shops';
import type { Tenancy } from './platform/tenancy';

const DAY = 86_400_000;
const MIN = 60_000;

/** The demo's service sellers' boutiques (made once), in DEMO_SERVICE_ACCOUNTS' order. */
export async function seedDemoServices(t: Tenancy, opts: { now?: number } = {}): Promise<Shop[]> {
  const now = opts.now ?? Date.now();
  await migrateAll(t);
  // every demo person has the demo password (the store's own hash, made once)
  const hash = (await t.shop('public').query(`SELECT password_hash FROM profiles WHERE email = 'admin@demo.pilotix.dz'`))[0]?.password_hash as string | undefined;
  if (!hash) throw new Error('demo: seed the store first');
  const out: Shop[] = [];
  for (const who of DEMO_SERVICE_ACCOUNTS) {
    const known = (await t.platform.query('SELECT id FROM platform.shops WHERE slug = $1', [who.slug]))[0];
    if (known) {
      out.push((await loadShop(t, { id: Number(known.id) }))!);
      continue;
    }
    const s = await provisionShop(t, { name: who.shop, slug: who.slug, kind: 'store', business: who.business, planId: null, trialDays: 0, owner: { name: who.name, email: who.email, language: 'fr' }, passwordHash: hash, verified: true, now });
    // like the demo's other boutiques: it never expires, with every menu (the demo store's plan)
    await t.platform.query('UPDATE platform.shops SET never_expires = true, plan_id = (SELECT plan_id FROM platform.shops WHERE primary_shop), created_at = $2 WHERE id = $1', [s.id, new Date(now - 30 * DAY).toISOString()]);
    const shop = (await loadShop(t, { id: s.id }))!;
    await seedLeads(t, shop, hash, now);
    out.push(shop);
  }
  return out;
}

type Ans = Record<string, string>;
/** A lead of the demo: who, where from, how long ago, its answers, then what happened to it. */
interface DemoLead {
  name: string;
  ago: number;
  src: 'meta' | 'manual';
  a: Ans;
  /** what the team did since: calls without an answer, a call back, qualified by Sara, an RDV, lost */
  then?: { tries?: number; callIn?: number; qualified?: boolean; rdv?: 'ses1' | 'ses2' | 'today'; lost?: string; out?: string; note?: string };
}

const FORM = 'Formulaire « Formation e-commerce de zéro »';
const LEADS: DemoLead[] = [
  // À filtrer › Nouveaux: orange, answers missing (the Meta form asked two questions)
  { name: 'Amine Bensaïd', ago: 4 * MIN, src: 'meta', a: { dispo: 'oui', proche: 'proche' } },
  { name: 'Lina Hamidi', ago: 12 * MIN, src: 'meta', a: { niveau: 'debutant' } },
  { name: 'Yacine Merabet', ago: 31 * MIN, src: 'meta', a: { dispo: 'oui', prix: 'oui', niveau: 'moyen' } },
  { name: 'Nesrine Bouzid', ago: 48 * MIN, src: 'meta', a: { prix: 'avoir' } },
  { name: 'Hamza Ould Ali', ago: 95 * MIN, src: 'manual', a: {} },
  // À filtrer › En cours: called, no answer; a call back
  { name: 'Walid Touati', ago: 3 * 60 * MIN, src: 'meta', a: { dispo: 'oui', niveau: 'avance' }, then: { tries: 2 } },
  { name: 'Imane Chérif', ago: 20 * 60 * MIN, src: 'meta', a: { proche: 'loin' }, then: { tries: 1, callIn: 90 * MIN, note: 'Rappeler après 18 h, elle travaille' } },
  { name: 'Karima Saïdi', ago: 26 * 60 * MIN, src: 'meta', a: { dispo: 'avoir' }, then: { tries: 1, callIn: -15 * MIN } },
  // Non qualifiés: red by itself, unreachable, not qualified on the call
  { name: 'Karim Aït Ali', ago: 5 * 60 * MIN, src: 'meta', a: { dispo: 'non', prix: 'non', niveau: 'avance' } },
  { name: 'Sofia Mekki', ago: 2 * DAY, src: 'meta', a: { niveau: 'moyen' }, then: { tries: 3, out: 'Injoignable' } },
  { name: 'Reda Bouras', ago: 3 * DAY, src: 'manual', a: { dispo: 'oui' }, then: { out: 'Cherche une formation en ligne' } },
  // Qualifiés › Nouveaux: all green by itself, or qualified by Sara on the phone
  { name: 'Hichem Lounis', ago: 40 * MIN, src: 'meta', a: { dispo: 'oui', prix: 'oui', niveau: 'debutant', proche: 'proche' } },
  { name: 'Rania Saadi', ago: 70 * MIN, src: 'meta', a: { dispo: 'oui', prix: 'oui', niveau: 'avance', proche: 'proche' }, then: { qualified: true } },
  { name: 'Sofiane Rahmani', ago: 2 * 60 * MIN, src: 'meta', a: { dispo: 'oui', prix: 'oui', niveau: 'moyen', proche: 'proche' } },
  { name: 'Meriem Kaci', ago: 4 * 60 * MIN, src: 'manual', a: { dispo: 'oui', prix: 'avoir', niveau: 'debutant', proche: 'proche' }, then: { qualified: true, note: 'Veut payer en deux fois' } },
  // Qualifiés › En cours: the closer called, no answer, a call back
  { name: 'Anis Ferhat', ago: DAY, src: 'meta', a: { dispo: 'oui', prix: 'oui', niveau: 'debutant', proche: 'proche' }, then: { tries: 1 } },
  { name: 'Djamila Rahal', ago: DAY + 3 * 60 * MIN, src: 'meta', a: { dispo: 'oui', prix: 'oui', niveau: 'moyen', proche: 'loin' }, then: { qualified: true, tries: 1, callIn: 3 * 60 * MIN } },
  // RDV: in the next sessions, one today
  { name: 'Mohamed Kherbouche', ago: 2 * DAY, src: 'meta', a: { dispo: 'oui', prix: 'oui', niveau: 'debutant', proche: 'proche' }, then: { rdv: 'ses1' } },
  { name: 'Selma Tahar', ago: 2 * DAY + 60 * MIN, src: 'meta', a: { dispo: 'oui', prix: 'oui', niveau: 'moyen', proche: 'proche' }, then: { rdv: 'ses1' } },
  { name: 'Ilyes Bouaziz', ago: 3 * DAY, src: 'manual', a: { dispo: 'oui', prix: 'avoir', niveau: 'avance', proche: 'proche' }, then: { qualified: true, rdv: 'ses2' } },
  { name: 'Asma Belhadj', ago: 4 * DAY, src: 'meta', a: { dispo: 'oui', prix: 'oui', niveau: 'debutant', proche: 'proche' }, then: { rdv: 'today' } },
  // Terminé › Perdus
  { name: 'Nabil Zerrouki', ago: 5 * DAY, src: 'meta', a: { dispo: 'oui', prix: 'oui', niveau: 'moyen', proche: 'proche' }, then: { lost: 'A choisi ailleurs' } },
  { name: 'Houda Sahraoui', ago: 6 * DAY, src: 'meta', a: { dispo: 'oui', prix: 'avoir', niveau: 'debutant', proche: 'loin' }, then: { qualified: true, lost: 'Trop cher' } },
];

/** Centre Nour's team, its next two sessions, and a day of leads. */
async function seedLeads(t: Tenancy, shop: Shop, hash: string, now: number) {
  const db = t.shop(shop.schema);
  const people: Record<string, number> = {};
  for (const p of DEMO_SERVICE_TEAM.filter((x) => x.slug === shop.slug))
    people[p.key === 'nourfiltre' ? 'sara' : 'yanis'] = num((await db.query('INSERT INTO profiles (name, email, password_hash, roles, language) VALUES ($1, $2, $3, $4, $5) RETURNING id', [p.name, p.email, hash, [...p.roles], 'fr']))[0].id);
  const at = (ms: number) => new Date(ms).toISOString();
  // its next two sessions (the training's dates: 09:00 in Algiers)
  const day = (n: number) => {
    const d = new Date(now + n * DAY + 3_600_000);
    return `${d.toISOString().slice(0, 10)}T08:00:00.000Z`;
  };
  const ses = async (n: number, seats: number) =>
    num(
      (
        await db.query(`INSERT INTO rdv_sessions (title, city, place, starts_at, ends_at, seats, price) VALUES ('E-commerce de zéro', 'Alger', 'Hydra, salle 2', $1, $2, $3, 25000) RETURNING id`, [
          day(n),
          new Date(Date.parse(day(n)) + 7 * 3_600_000).toISOString(),
          seats,
        ])
      )[0].id,
    );
  const sessions = { ses1: await ses(12, 20), ses2: await ses(47, 30) };
  const s = await leadsSettings(db, 'formation');
  let n = 0;
  for (const l of LEADS) {
    n++;
    const created = now - l.ago;
    const phone = `07${String(70_000_000 + n * 1_234_567).slice(0, 8)}`;
    const fa = l.src === 'meta' ? s.questions.filter((q) => l.a[q.id]).map((q) => ({ label: q.label, value: q.answers.find((x) => x.id === l.a[q.id])!.label })) : [];
    const made = await createLead(db, { name: l.name, phone, source: l.src, sourceNote: l.src === 'meta' ? FORM : '', answers: l.a, formAnswers: fa, note: l.then?.note ?? '', by: l.src === 'manual' ? people.sara : null }, s, created);
    const id = made.id;
    // the line « created » and the lead itself, at the hour it came
    await db.query('UPDATE svc_leads SET created_at = $2::timestamptz, updated_at = $2::timestamptz, stage_at = $2::timestamptz, qualified_at = CASE WHEN qualified_at IS NULL THEN NULL ELSE $2::timestamptz END WHERE id = $1', [id, at(created)]);
    await db.query(`UPDATE svc_lead_events SET at = $2 WHERE lead_id = $1 AND kind = 'created'`, [id, at(created)]);
    const th = l.then;
    if (!th) continue;
    const step = (ms: number) => at(Math.min(now - MIN, created + ms));
    const ev = (kind: string, when: string, by: number | null, data: Record<string, unknown> = {}) => db.query('INSERT INTO svc_lead_events (lead_id, at, by_id, kind, data) VALUES ($1, $2, $3, $4, $5)', [id, when, by, kind, JSON.stringify(data)]);
    if (th.qualified) {
      const w = step(20 * MIN);
      await db.query(`UPDATE svc_leads SET stage = 'qualifie', state = 'new', qualified_by = $2, qualified_at = $3, stage_at = $3, agent_id = $2 WHERE id = $1`, [id, people.sara, w]);
      await ev('qualified', w, people.sara);
    }
    if (th.out) {
      const w = step(2 * 60 * MIN);
      await db.query(`UPDATE svc_leads SET state = 'unqualified', tries = $2, lost_reason = $3, agent_id = $4 WHERE id = $1`, [id, th.tries ?? 0, th.out, people.sara]);
      await ev('unqualified', w, people.sara, { reason: th.out });
      continue;
    }
    const row = (await db.query('SELECT stage FROM svc_leads WHERE id = $1', [id]))[0];
    const caller = row.stage === 'qualifie' ? people.yanis : people.sara;
    if (th.tries) {
      for (let k = 1; k <= th.tries; k++) await ev('no_answer', step(k * 35 * MIN), caller, { tries: k });
      await db.query(`UPDATE svc_leads SET state = 'in_progress', tries = $2, agent_id = $3 WHERE id = $1`, [id, th.tries, caller]);
    }
    if (th.callIn !== undefined) {
      await db.query(`UPDATE svc_leads SET state = 'in_progress', call_at = $2 WHERE id = $1`, [id, at(now + th.callIn)]);
      await ev('callback', step(40 * MIN), caller, { at: at(now + th.callIn) });
    }
    if (th.rdv) {
      const w = step(60 * MIN);
      const sid = th.rdv === 'today' ? null : sessions[th.rdv];
      const rdvAt = th.rdv === 'today' ? `${new Date(now + 3_600_000).toISOString().slice(0, 10)}T14:00:00.000Z` : (await db.query('SELECT starts_at FROM rdv_sessions WHERE id = $1', [sid]))[0].starts_at;
      await db.query(`UPDATE svc_leads SET stage = 'rdv', state = 'new', closer_id = $2, rdv_at = $3, rdv_session_id = $4, stage_at = $5, agent_id = $2 WHERE id = $1`, [id, people.yanis, rdvAt, sid, w]);
      await ev('rdv', w, people.yanis, { at: rdvAt, sessionId: sid });
    }
    if (th.lost) {
      const w = step(3 * 60 * MIN);
      await db.query(`UPDATE svc_leads SET stage = 'lost', state = 'new', lost_reason = $2, stage_at = $3, agent_id = $4 WHERE id = $1`, [id, th.lost, w, people.yanis]);
      await ev('lost', w, people.yanis, { reason: th.lost });
    }
  }
}
