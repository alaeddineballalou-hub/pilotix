// The in-browser demo's service seller (the owner, 21 Dec 2026: Pilotix for service businesses): « Centre Nour », a
// training centre with its own account (a seller never mixes two kinds of business: shared business.ts), whose menu has
// « Leads » instead of « Commandes ». Its team: Sara filters the leads, Yanis is the closer, Lamia is at the door. Its
// leads are made by the real rules (modules/pipeline.ts › createLead: the score sends each one where it goes), then moved
// as a day of work would (calls, call backs, RDV in its sessions, reminders sent, who came, who paid at the door, a check
// after 2 days, an absent, a few lost). Built the first time one of its people logs in, with
// the platform's tables (as on a server). Safe to call again: it finds it. Only for the in-browser demo (its own
// database): never called on a server. Every name and number is invented.
import { cleanLeadsSettings, DEMO_SERVICE_ACCOUNTS, DEMO_SERVICE_TEAM, firstPart, type NegoObjection } from '@pilotix/shared';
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
  then?: { tries?: number; callIn?: number; qualified?: boolean; rdv?: Ses | 'today'; lost?: string; out?: string; note?: string; day?: Day; nego?: Nego };
}
/** The negotiation (part 4): why, the discount, the parts, the follow-up (minutes from now), the agreement (pay in days), paid. */
interface Nego {
  obj: NegoObjection;
  off: number;
  parts: number;
  follow?: number;
  note?: string;
  payIn?: number;
  paid?: boolean;
  /** asked whether they paid (the 2-day check), said not yet */
  asked?: boolean;
}
type Ses = 'past' | 'now' | 'next' | 'ses1' | 'ses2';
/** The RDV's day (part 3): the reminder sent, came (minutes after the start), paid at the door, what they said, absent. */
interface Day {
  reminded?: boolean;
  came?: number;
  paid?: number;
  said?: 'paid' | 'not_paid';
  absent?: boolean;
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
  // RDV › À venir: tomorrow's session (one reminder sent, two to send), the next sessions
  { name: 'Abdelkader Bensalem', ago: 3 * DAY, src: 'meta', a: { dispo: 'oui', prix: 'oui', niveau: 'debutant', proche: 'proche' }, then: { rdv: 'next', day: { reminded: true } } },
  { name: 'Hanane Mebarki', ago: 2 * DAY + 5 * 60 * MIN, src: 'meta', a: { dispo: 'oui', prix: 'oui', niveau: 'moyen', proche: 'proche' }, then: { rdv: 'next' } },
  { name: 'Zakaria Ouadah', ago: 2 * DAY, src: 'manual', a: { dispo: 'oui', prix: 'avoir', niveau: 'debutant', proche: 'proche' }, then: { qualified: true, rdv: 'next' } },
  { name: 'Mohamed Kherbouche', ago: 2 * DAY, src: 'meta', a: { dispo: 'oui', prix: 'oui', niveau: 'debutant', proche: 'proche' }, then: { rdv: 'ses1' } },
  { name: 'Selma Tahar', ago: 2 * DAY + 60 * MIN, src: 'meta', a: { dispo: 'oui', prix: 'oui', niveau: 'moyen', proche: 'proche' }, then: { rdv: 'ses1' } },
  { name: 'Ilyes Bouaziz', ago: 3 * DAY, src: 'manual', a: { dispo: 'oui', prix: 'avoir', niveau: 'avance', proche: 'proche' }, then: { qualified: true, rdv: 'ses2' } },
  // RDV › Aujourd'hui (the door): today's session — two paid at the door, one came, two still expected — and a visit
  { name: 'Yasmina Hadj', ago: 5 * DAY, src: 'meta', a: { dispo: 'oui', prix: 'oui', niveau: 'debutant', proche: 'proche' }, then: { rdv: 'now', day: { reminded: true, came: -12, paid: 18_000 } } },
  { name: 'Bilal Chaouch', ago: 4 * DAY + 3 * 60 * MIN, src: 'meta', a: { dispo: 'oui', prix: 'oui', niveau: 'moyen', proche: 'proche' }, then: { rdv: 'now', day: { reminded: true, came: -6, paid: 18_000 } } },
  { name: 'Kenza Aït Ouali', ago: 4 * DAY, src: 'manual', a: { dispo: 'oui', prix: 'avoir', niveau: 'debutant', proche: 'proche' }, then: { qualified: true, rdv: 'now', day: { reminded: true, came: 4 } } },
  { name: 'Mourad Slimani', ago: 3 * DAY + 6 * 60 * MIN, src: 'meta', a: { dispo: 'oui', prix: 'oui', niveau: 'avance', proche: 'proche' }, then: { rdv: 'now', day: { reminded: true } } },
  { name: 'Chahinez Bekkouche', ago: 3 * DAY + 2 * 60 * MIN, src: 'meta', a: { dispo: 'oui', prix: 'oui', niveau: 'debutant', proche: 'loin' }, then: { rdv: 'now' } },
  { name: 'Asma Belhadj', ago: 4 * DAY, src: 'meta', a: { dispo: 'oui', prix: 'oui', niveau: 'debutant', proche: 'proche' }, then: { rdv: 'today' } },
  // RDV › Venus and Absents: the session 3 days ago — not paid (the 2-day check is due), « Il a payé » with nothing
  // marked (the owner's alert), « Pas encore », one absent; two paid at the door (Terminé › Closés)
  { name: 'Omar Belkacem', ago: 8 * DAY, src: 'meta', a: { dispo: 'oui', prix: 'oui', niveau: 'moyen', proche: 'proche' }, then: { rdv: 'past', day: { reminded: true, came: 3 } } },
  { name: 'Nadia Ferroukhi', ago: 9 * DAY, src: 'meta', a: { dispo: 'oui', prix: 'oui', niveau: 'debutant', proche: 'proche' }, then: { rdv: 'past', day: { reminded: true, came: -4, said: 'paid' } } },
  { name: 'Lydia Boukhalfa', ago: 9 * DAY + 4 * 60 * MIN, src: 'manual', a: { dispo: 'oui', prix: 'avoir', niveau: 'debutant', proche: 'proche' }, then: { qualified: true, rdv: 'past', day: { reminded: true, came: 9, said: 'not_paid' } } },
  { name: 'Tarek Mansouri', ago: 10 * DAY, src: 'meta', a: { dispo: 'oui', prix: 'oui', niveau: 'avance', proche: 'loin' }, then: { rdv: 'past', day: { reminded: true, absent: true } } },
  { name: 'Farid Benamar', ago: 11 * DAY, src: 'meta', a: { dispo: 'oui', prix: 'oui', niveau: 'debutant', proche: 'proche' }, then: { rdv: 'past', day: { reminded: true, came: -9, paid: 25_000 } } },
  { name: 'Samia Lakhdari', ago: 12 * DAY, src: 'meta', a: { dispo: 'oui', prix: 'oui', niveau: 'moyen', proche: 'proche' }, then: { rdv: 'past', day: { reminded: true, came: -2, paid: 25_000 } } },
  // Négociation (part 4): came 3 days ago and thinking — the price, the family, the hours; two agreements to pay (one
  // late), one paid its first part
  { name: 'Imène Kaddour', ago: 9 * DAY, src: 'meta', a: { dispo: 'oui', prix: 'avoir', niveau: 'debutant', proche: 'proche' }, then: { rdv: 'past', day: { reminded: true, came: 1 }, nego: { obj: 'prix', off: 3_000, parts: 2, follow: 22 * 60, note: 'Attend sa paie le 25', asked: true } } },
  { name: 'Yacine Hamel', ago: 10 * DAY, src: 'meta', a: { dispo: 'oui', prix: 'oui', niveau: 'moyen', proche: 'loin' }, then: { rdv: 'past', day: { reminded: true, came: 5 }, nego: { obj: 'famille', off: 0, parts: 3, follow: -18 * 60, note: 'Doit en parler à sa famille' } } },
  { name: 'Rym Benyoucef', ago: 9 * DAY + 3 * 60 * MIN, src: 'manual', a: { dispo: 'avoir', prix: 'oui', niveau: 'debutant', proche: 'proche' }, then: { qualified: true, rdv: 'past', day: { reminded: true, came: -1 }, nego: { obj: 'horaires', off: 0, parts: 1, follow: 4 * 24 * 60, note: 'Veut la session du soir', asked: true } } },
  { name: 'Mounir Ghazi', ago: 11 * DAY, src: 'meta', a: { dispo: 'oui', prix: 'avoir', niveau: 'avance', proche: 'proche' }, then: { rdv: 'past', day: { reminded: true, came: 7 }, nego: { obj: 'prix', off: 2_000, parts: 2, payIn: 2 } } },
  { name: 'Aya Lounès', ago: 10 * DAY + 2 * 60 * MIN, src: 'meta', a: { dispo: 'oui', prix: 'oui', niveau: 'debutant', proche: 'proche' }, then: { rdv: 'past', day: { reminded: true, came: 2 }, nego: { obj: 'reflexion', off: 0, parts: 1, payIn: -1 } } },
  { name: 'Selim Benarbia', ago: 12 * DAY + 60 * MIN, src: 'meta', a: { dispo: 'oui', prix: 'avoir', niveau: 'moyen', proche: 'proche' }, then: { rdv: 'past', day: { reminded: true, came: -6 }, nego: { obj: 'prix', off: 2_000, parts: 2, payIn: 0, paid: true } } },
  // Terminé › Perdus
  { name: 'Nabil Zerrouki', ago: 5 * DAY, src: 'meta', a: { dispo: 'oui', prix: 'oui', niveau: 'moyen', proche: 'proche' }, then: { lost: 'A choisi ailleurs' } },
  { name: 'Houda Sahraoui', ago: 6 * DAY, src: 'meta', a: { dispo: 'oui', prix: 'avoir', niveau: 'debutant', proche: 'loin' }, then: { qualified: true, lost: 'Trop cher' } },
];

/** Centre Nour's team, its sessions (3 days ago, today, tomorrow, the next two), and a day of leads. */
async function seedLeads(t: Tenancy, shop: Shop, hash: string, now: number) {
  const db = t.shop(shop.schema);
  const people: Record<string, number> = {};
  const who: Record<string, string> = { nourfiltre: 'sara', nourcloser: 'yanis', nourporte: 'porte' };
  for (const p of DEMO_SERVICE_TEAM.filter((x) => x.slug === shop.slug))
    people[who[p.key]!] = num((await db.query('INSERT INTO profiles (name, email, password_hash, roles, language) VALUES ($1, $2, $3, $4, $5) RETURNING id', [p.name, p.email, hash, [...p.roles], 'fr']))[0].id);
  const at = (ms: number) => new Date(ms).toISOString();
  // the training's sessions: a day at 09:00 in Algiers (08:00 UTC)
  const day = (n: number, hour = 8) => {
    const d = new Date(now + n * DAY + 3_600_000);
    return `${d.toISOString().slice(0, 10)}T${String(hour).padStart(2, '0')}:00:00.000Z`;
  };
  const ses = async (n: number, seats: number, what: { title: string; place: string; price: number; hour?: number; hours?: number }) =>
    num(
      (
        await db.query(`INSERT INTO rdv_sessions (title, city, place, starts_at, ends_at, seats, price) VALUES ($1, 'Alger', $2, $3, $4, $5, $6) RETURNING id`, [
          what.title,
          what.place,
          day(n, what.hour),
          new Date(Date.parse(day(n, what.hour)) + (what.hours ?? 7) * 3_600_000).toISOString(),
          seats,
          what.price,
        ])
      )[0].id,
    );
  const ecom = { title: 'E-commerce de zéro', place: 'Hydra, salle 2', price: 25_000 };
  const sessions: Record<Ses, number> = {
    past: await ses(-3, 20, ecom),
    now: await ses(0, 15, { title: 'Facebook Ads pour débutants', place: 'Hydra, salle 1', price: 18_000, hours: 6 }),
    next: await ses(1, 20, { title: 'Créer sa boutique Shopify', place: 'Hydra, salle 2', price: 20_000, hour: 9, hours: 5 }),
    ses1: await ses(12, 20, ecom),
    ses2: await ses(47, 30, ecom),
  };
  const s = cleanLeadsSettings({ ...(await leadsSettings(db, 'formation')), nego: { maxDiscount: 5_000, maxParts: 3 } }, 'formation');
  await db.query(`INSERT INTO settings (key, value) VALUES ('leadsflow', $1::jsonb) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value`, [JSON.stringify(s)]);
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
    if (th.rdv && th.day) await rdvDay(db, id, th.day, { now, created, people, ev });
    if (th.nego) await negoDay(db, id, th.nego, { now, created, people, ev });
    if (th.lost) {
      const w = step(3 * 60 * MIN);
      await db.query(`UPDATE svc_leads SET stage = 'lost', state = 'new', lost_reason = $2, stage_at = $3, agent_id = $4 WHERE id = $1`, [id, th.lost, w, people.yanis]);
      await ev('lost', w, people.yanis, { reason: th.lost });
    }
  }
}

/** The negotiation of one person who came: the offer, the follow-up, the agreement, its first part paid at the door. */
async function negoDay(
  db: ReturnType<Tenancy['shop']>,
  id: number,
  n: Nego,
  c: { now: number; created: number; people: Record<string, number>; ev: (kind: string, when: string, by: number | null, data?: Record<string, unknown>) => Promise<unknown> },
) {
  const at = (ms: number) => new Date(Math.max(c.created + MIN, Math.min(c.now - MIN, ms))).toISOString();
  const r = (await db.query('SELECT l.came_at, s.price FROM svc_leads l LEFT JOIN rdv_sessions s ON s.id = l.rdv_session_id WHERE l.id = $1', [id]))[0];
  const price = num(r.price) || 25_000;
  const offer = price - n.off;
  const w = at(new Date(r.came_at).getTime() + 60 * MIN);
  const callAt = n.follow === undefined ? null : new Date(c.now + n.follow * MIN).toISOString();
  await db.query(`UPDATE svc_leads SET stage = 'nego', state = 'new', nego_at = $2, stage_at = $2, objection = $3, offer_price = $4, offer_parts = $5, call_at = $6, note = $7, offer_base = $8 WHERE id = $1`, [
    id,
    w,
    n.obj,
    offer,
    n.parts,
    callAt,
    n.note ?? '',
    price,
  ]);
  await c.ev('nego', w, c.people.yanis, { objection: n.obj, price, discount: n.off, parts: n.parts, callAt });
  if (n.asked) {
    await db.query('UPDATE svc_leads SET pay_said = $2, pay_said_at = $3, pay_said_by = $4 WHERE id = $1', [id, 'not_paid', w, c.people.yanis]);
    await c.ev('pay_said', w, c.people.yanis, { said: 'not_paid' });
  }
  if (n.payIn === undefined) return;
  // the day they pay, in Algiers (00:00 UTC+1)
  const payOn = new Date(`${new Date(c.now + n.payIn * DAY + 3_600_000).toISOString().slice(0, 10)}T00:00:00+01:00`).toISOString();
  const a = at(new Date(r.came_at).getTime() + DAY);
  await db.query('UPDATE svc_leads SET accord_at = $2, pay_on = $3, call_at = NULL WHERE id = $1', [id, a, payOn]);
  await c.ev('accord', a, c.people.yanis, { payOn: payOn.slice(0, 10) });
  if (!n.paid) return;
  const p = at(c.now - 90 * MIN);
  const amount = firstPart(offer, n.parts);
  await db.query(`UPDATE svc_leads SET stage = 'closed', state = 'new', paid_at = $2, paid_by = $3, paid_amount = $4, stage_at = $2 WHERE id = $1`, [id, p, c.people.porte, amount]);
  await c.ev('paid', p, c.people.porte, { amount });
}

/** The RDV's day for one person: the reminder the day before, came, what they said when asked, absent, paid at the door. */
async function rdvDay(
  db: ReturnType<Tenancy['shop']>,
  id: number,
  d: Day,
  c: { now: number; created: number; people: Record<string, number>; ev: (kind: string, when: string, by: number | null, data?: Record<string, unknown>) => Promise<unknown> },
) {
  const at = (ms: number) => new Date(Math.max(c.created + MIN, Math.min(c.now - MIN, ms))).toISOString();
  const start = new Date((await db.query('SELECT rdv_at FROM svc_leads WHERE id = $1', [id]))[0].rdv_at).getTime();
  if (d.reminded) {
    const w = at(start - 20 * 60 * MIN);
    await db.query('UPDATE svc_leads SET reminded_at = $2, reminded_by = $3 WHERE id = $1', [id, w, c.people.yanis]);
    await c.ev('reminded', w, c.people.yanis);
  }
  if (d.absent) {
    const w = at(start + 2 * 60 * MIN);
    await db.query('UPDATE svc_leads SET absent_at = $2 WHERE id = $1', [id, w]);
    await c.ev('absent', w, c.people.porte);
  }
  if (d.came === undefined) return;
  const came = at(start + d.came * MIN);
  await db.query('UPDATE svc_leads SET came_at = $2, came_by = $3 WHERE id = $1', [id, came, c.people.porte]);
  await c.ev('came', came, c.people.porte);
  if (d.said) {
    // asked 2 days after (the check is due then), today at the latest
    const w = at(start + 2 * DAY + 3 * 60 * MIN);
    await db.query('UPDATE svc_leads SET pay_said = $2, pay_said_at = $3, pay_said_by = $4 WHERE id = $1', [id, d.said, w, c.people.yanis]);
    await c.ev('pay_said', w, c.people.yanis, { said: d.said });
  }
  if (d.paid) {
    const w = at(Date.parse(came) + 4 * MIN);
    await db.query(`UPDATE svc_leads SET stage = 'closed', state = 'new', paid_at = $2, paid_by = $3, paid_amount = $4, stage_at = $2 WHERE id = $1`, [id, w, c.people.porte, d.paid]);
    await c.ev('paid', w, c.people.porte, { amount: d.paid });
  }
}
