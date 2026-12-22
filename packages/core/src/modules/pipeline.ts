// « Leads »: a service seller's road till the person pays (the owner, 21 Dec 2026), in the place of orders. A lead comes
// from a Meta lead form (leads.ts › processLead), by hand, or later the website; its answers to the boutique's filter
// questions give it a score (shared leadsflow.ts): green goes straight to Qualifiés (the closer), red goes out (À filtrer
// › Non qualifiés), orange waits in À filtrer for the filter agent, who asks what is missing and decides. The closer
// calls the qualified leads and fixes the RDV during the call (a session of the training, or a day and an hour). RDV,
// Négociation and Terminé get their own actions in the next parts (the door, « Payé », the follow-ups).
// Everything changes in one transaction, the lead locked, and is written down (svc_lead_events: who, when, what).
// Its tables: migrations/171_svc_leads.ts. Its pages: apps/web/src/pages/pipeline.
import {
  algiersDayStart,
  type Business,
  businessOf,
  cleanAnswers,
  cleanLeadsSettings,
  defaultLeadsSettings,
  firstPlace,
  LEAD_TABS,
  type LeadColor,
  LEADS_LIMITS,
  type LeadSource,
  type LeadsSettings,
  type LeadStage,
  type LeadState,
  normalizePhone,
  scoreLead,
  sellsService,
  SHOP_MANAGERS,
} from '@pilotix/shared';
import { z } from 'zod';
import { type Db, iso, isoOrNull, num } from '../db';
import { bad, type Ctx, notFound, proc } from '../rpc';
import { isoDateTime } from '../zodkit';

const KEY = 'leadsflow';
const DAY = 86_400_000;
/** The steps a lead is « open » in (a second lead of the same number is refused there). */
const OPEN: readonly LeadStage[] = ['filtre', 'qualifie', 'rdv', 'nego'];

// ---------------------------------------------------------------- the boutique
/** The shop's kind of business; its Leads pages work for a service only. */
function serviceOf(ctx: Ctx): Business {
  const b = businessOf(ctx.shop?.business);
  if (!sellsService(b)) throw bad('Les Leads sont pour les boutiques qui vendent un service.');
  return b;
}

/** Réglages of the leads (À filtrer: the questions, the bars; Qualifiés: the script). */
export async function leadsSettings(db: Db, b: Business): Promise<LeadsSettings> {
  const r = (await db.query<{ value: unknown }>('SELECT value FROM settings WHERE key = $1', [KEY]))[0];
  return r ? cleanLeadsSettings(r.value, b) : defaultLeadsSettings(b);
}

async function saveSettings(db: Db, s: LeadsSettings, by: number) {
  await db.query(
    `INSERT INTO settings (key, value, updated_by) VALUES ($1, $2::jsonb, $3)
     ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = now(), updated_by = EXCLUDED.updated_by`,
    [KEY, JSON.stringify(s), by],
  );
}

// ---------------------------------------------------------------- what the pages read
export interface SvcLead {
  id: number;
  name: string;
  phone: string;
  source: LeadSource;
  /** the form's name, the ad's */
  sourceNote: string;
  /** question id → answer id */
  answers: Record<string, string>;
  /** what the person typed in the form */
  formAnswers: { label: string; value: string }[];
  /** with today's questions */
  score: number;
  color: LeadColor;
  /** the questions still to ask */
  missing: string[];
  stage: LeadStage;
  state: LeadState;
  tries: number;
  callAt: string | null;
  note: string;
  lostReason: string;
  /** who qualified it: a filter agent, or by itself (all green) */
  qualifiedBy: string | null;
  qualifiedAuto: boolean;
  qualifiedAt: string | null;
  /** who fixed the RDV */
  closer: string | null;
  rdvAt: string | null;
  rdvSession: { id: number; title: string; city: string; place: string; startsAt: string } | null;
  /** the last person who handled it */
  agent: string | null;
  stageAt: string;
  createdAt: string;
}

const LEAD_SQL = `SELECT l.*, qb.name AS qualified_name, cl.name AS closer_name, ag.name AS agent_name,
    s.title AS s_title, s.city AS s_city, s.place AS s_place, s.starts_at AS s_starts
  FROM svc_leads l
  LEFT JOIN profiles qb ON qb.id = l.qualified_by
  LEFT JOIN profiles cl ON cl.id = l.closer_id
  LEFT JOIN profiles ag ON ag.id = l.agent_id
  LEFT JOIN rdv_sessions s ON s.id = l.rdv_session_id`;

function leadOf(r: any, s: LeadsSettings): SvcLead {
  const answers = cleanAnswers(r.answers, s);
  const sc = scoreLead(answers, s);
  const fa = Array.isArray(r.form_answers) ? r.form_answers : [];
  return {
    id: num(r.id),
    name: String(r.name ?? ''),
    phone: String(r.phone ?? ''),
    source: r.source,
    sourceNote: String(r.source_note ?? ''),
    answers,
    formAnswers: fa.slice(0, 20).map((a: any) => ({ label: String(a?.label || a?.key || '').slice(0, 200), value: String(a?.value ?? '').slice(0, 300) })),
    score: sc.score,
    color: sc.color,
    missing: sc.missing,
    stage: r.stage,
    state: r.state,
    tries: num(r.tries),
    callAt: isoOrNull(r.call_at),
    note: String(r.note ?? ''),
    lostReason: String(r.lost_reason ?? ''),
    qualifiedBy: r.qualified_name ? String(r.qualified_name) : null,
    qualifiedAuto: !!r.qualified_at && !r.qualified_by,
    qualifiedAt: isoOrNull(r.qualified_at),
    closer: r.closer_name ? String(r.closer_name) : null,
    rdvAt: isoOrNull(r.rdv_at),
    rdvSession: r.rdv_session_id && r.s_starts ? { id: num(r.rdv_session_id), title: String(r.s_title ?? ''), city: String(r.s_city ?? ''), place: String(r.s_place ?? ''), startsAt: iso(r.s_starts) } : null,
    agent: r.agent_name ? String(r.agent_name) : null,
    stageAt: iso(r.stage_at),
    createdAt: iso(r.created_at),
  };
}

/** Each page's tabs as conditions (À filtrer and Qualifiés: shared LEAD_TABS; the others: their step). */
function tabWhere(page: Page, tab: string, now: number, params: unknown[]): string | null {
  if (page === 'filtre' || page === 'qualifies') {
    const t = (LEAD_TABS[page] as Record<string, readonly [LeadStage, LeadState]>)[tab];
    return t ? `l.stage = $${params.push(t[0])} AND l.state = $${params.push(t[1])}` : null;
  }
  const tomorrow = new Date(algiersDayStart(now) + DAY).toISOString();
  switch (`${page}/${tab}`) {
    case 'rdvs/avenir':
      return `l.stage = 'rdv' AND l.rdv_at >= $${params.push(tomorrow)}`;
    // today's, and the days before not marked yet (« Venu » or « Absent »: the next part)
    case 'rdvs/aujourdhui':
      return `l.stage = 'rdv' AND l.rdv_at < $${params.push(tomorrow)}`;
    case 'nego/encours':
      return `l.stage = 'nego'`;
    case 'closes/closes':
      return `l.stage = 'closed'`;
    case 'closes/perdus':
      return `l.stage = 'lost'`;
    default:
      return null; // a tab of the next parts (Venus, Absents, Agenda, À relancer, Accord): empty for now
  }
}

const PAGES = ['filtre', 'qualifies', 'rdvs', 'nego', 'closes'] as const;
type Page = (typeof PAGES)[number];
const PAGE_TABS: Record<Page, readonly string[]> = {
  filtre: ['nouveaux', 'encours', 'nonqualifies'],
  qualifies: ['nouveaux', 'encours'],
  rdvs: ['avenir', 'aujourdhui', 'venus', 'absents'],
  nego: ['encours', 'relancer', 'accord'],
  closes: ['closes', 'perdus'],
};

function orderOf(page: Page, params: unknown[], now: number): string {
  if (page === 'filtre' || page === 'qualifies') {
    const at = `$${params.push(new Date(now).toISOString())}`;
    // a call back that is due first, then the newest (a lead called fast closes more), the later call backs last
    return `CASE WHEN l.call_at IS NOT NULL AND l.call_at <= ${at} THEN 0 WHEN l.call_at IS NULL THEN 1 ELSE 2 END, CASE WHEN l.call_at IS NOT NULL THEN l.call_at END, l.created_at DESC, l.id DESC`;
  }
  if (page === 'rdvs') return 'l.rdv_at, l.id';
  return 'l.stage_at DESC, l.id DESC';
}

// ---------------------------------------------------------------- writing
async function logEvent(db: Db, leadId: number, by: number | null, kind: string, data: Record<string, unknown> = {}) {
  await db.query('INSERT INTO svc_lead_events (lead_id, by_id, kind, data) VALUES ($1, $2, $3, $4::jsonb)', [leadId, by, kind, JSON.stringify(data)]);
}

/** One lead per number at a time in the shop: two forms (or two agents) sent together never make two leads of one person. */
async function lockPhone(tx: Db, ctx: Ctx, phone: string): Promise<void> {
  await tx.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [`svc-lead:${ctx.shop?.id ?? 0}:${phone}`]);
}

/** The number of an open lead (a second one of the same person is refused: they are already being called). */
async function openLeadOf(db: Db, phone: string): Promise<{ id: number; stage: LeadStage } | null> {
  const r = (
    await db.query(`SELECT id, stage FROM svc_leads WHERE phone = $1 AND stage = ANY($2) AND NOT (stage = 'filtre' AND state = 'unqualified') ORDER BY id DESC LIMIT 1`, [phone, OPEN])
  )[0];
  return r ? { id: num(r.id), stage: r.stage } : null;
}

export interface NewLead {
  name: string;
  phone: string;
  source: LeadSource;
  sourceNote?: string;
  metaLeadId?: number | null;
  answers?: Record<string, string>;
  formAnswers?: { label: string; value: string }[];
  note?: string;
  by: number | null;
}

/** Writes a lead where its colour sends it: green to Qualifiés (by itself), red out, orange to call. */
export async function createLead(db: Db, n: NewLead, s: LeadsSettings, now: number): Promise<{ id: number; stage: LeadStage; state: LeadState; color: LeadColor }> {
  const answers = cleanAnswers(n.answers ?? {}, s);
  const sc = scoreLead(answers, s);
  const place = firstPlace(sc.color);
  const at = new Date(now).toISOString();
  const r = (
    await db.query(
      `INSERT INTO svc_leads (name, phone, source, source_note, meta_lead_id, answers, form_answers, score, color, stage, state, note, lost_reason,
         qualified_at, agent_id, stage_at, created_at, updated_at)
       VALUES ($1, $2, $3, $4, $5, $6::jsonb, $7::jsonb, $8, $9, $10, $11, $12, $13, $14, $15, $16, $16, $16) RETURNING id`,
      [
        n.name.slice(0, LEADS_LIMITS.name),
        n.phone,
        n.source,
        (n.sourceNote ?? '').slice(0, 200),
        n.metaLeadId ?? null,
        JSON.stringify(answers),
        JSON.stringify((n.formAnswers ?? []).slice(0, 20)),
        sc.score,
        sc.color,
        place.stage,
        place.state,
        (n.note ?? '').slice(0, LEADS_LIMITS.note),
        sc.color === 'red' ? 'Score trop bas' : '',
        sc.color === 'green' ? at : null,
        n.by,
        at,
      ],
    )
  )[0];
  const id = num(r.id);
  await logEvent(db, id, n.by, 'created', { source: n.source, score: sc.score, color: sc.color, stage: place.stage, state: place.state });
  return { id, ...place, color: sc.color };
}

type Change = { sql: string; params: unknown[]; event: [string, Record<string, unknown>]; answers?: Record<string, string> };
/** Each change of a lead: locked, checked against where it must be, saved with its score, written down. */
async function change(ctx: Ctx, id: number, ok: (r: any) => string | null, set: (r: any, s: LeadsSettings, me: number, at: string, tx: Db) => Change | Promise<Change>): Promise<SvcLead> {
  const b = serviceOf(ctx);
  const s = await leadsSettings(ctx.db, b);
  const me = ctx.session.profile.id;
  const at = new Date(ctx.now()).toISOString();
  await ctx.db.tx(async (tx) => {
    const r = (await tx.query('SELECT * FROM svc_leads WHERE id = $1 FOR UPDATE', [id]))[0];
    if (!r) throw notFound('Lead introuvable');
    const why = ok(r);
    if (why) throw bad(why);
    const c = await set(r, s, me, at, tx);
    const answers = c.answers ?? cleanAnswers(r.answers, s);
    const sc = scoreLead(answers, s);
    const sets = [c.sql, 'answers = $2::jsonb', 'score = $3', 'color = $4', 'agent_id = $5', 'updated_at = $6'].filter(Boolean).join(', ');
    await tx.query(`UPDATE svc_leads SET ${sets} WHERE id = $1`, [
      id,
      JSON.stringify(answers),
      sc.score,
      sc.color,
      me,
      at,
      ...c.params,
    ]);
    await logEvent(tx, id, me, c.event[0], c.event[1]);
  });
  ctx.emit({ type: 'lead', id });
  return leadOf((await ctx.db.query(`${LEAD_SQL} WHERE l.id = $1`, [id]))[0], s);
}

const MOVED = 'Ce lead a déjà changé : la liste se met à jour';
const rdvChange = (me: number, rdvAt: string, sessionId: number | null, at: string): Change => ({
  sql: `stage = 'rdv', state = 'new', tries = 0, call_at = NULL, closer_id = $7, rdv_at = $8, rdv_session_id = $9, stage_at = $10`,
  params: [me, rdvAt, sessionId, at],
  event: ['rdv', { at: rdvAt, sessionId }],
});
const inStep = (r: any, step: 'filtre' | 'qualifies') => (step === 'filtre' ? r.stage === 'filtre' && r.state !== 'unqualified' : r.stage === 'qualifie');

// ---------------------------------------------------------------- the menu, the Accueil
/** The menu's numbers: À filtrer and Qualifiés still to call (not called yet, or a call back that is due). */
export async function leadsMenuCounts(ctx: Ctx): Promise<{ filtre: number; qualifies: number } | undefined> {
  if (!sellsService(businessOf(ctx.shop?.business))) return undefined;
  const r = (
    await ctx.db.query(
      `SELECT count(*) FILTER (WHERE stage = 'filtre' AND (state = 'new' OR (state = 'in_progress' AND call_at <= $1)))::int AS filtre,
              count(*) FILTER (WHERE stage = 'qualifie' AND (state = 'new' OR (state = 'in_progress' AND call_at <= $1)))::int AS qualifies
         FROM svc_leads WHERE stage IN ('filtre', 'qualifie')`,
      [new Date(ctx.now()).toISOString()],
    )
  )[0];
  return { filtre: num(r?.filtre), qualifies: num(r?.qualifies) };
}

// ---------------------------------------------------------------- the actions
const id = z.number().int().positive();
const answerMap = z.record(z.string().max(24), z.string().max(24));
const QuestionIn = z.object({
  id: z.string().max(24).optional(),
  label: z.string().max(LEADS_LIMITS.label),
  short: z.string().max(LEADS_LIMITS.short).optional(),
  answers: z.array(z.object({ id: z.string().max(24).optional(), label: z.string().max(LEADS_LIMITS.label), points: z.number().int().min(0).max(LEADS_LIMITS.points) })).max(LEADS_LIMITS.answers),
});

export const pipelineProcs = {
  /** Réglages of the leads (the questions everyone's pages show, the bars, the script). */
  'pipeline.settings': proc(['confirmation', 'vendeur'], z.object({}), async (ctx) => {
    const b = serviceOf(ctx);
    return { business: b, settings: await leadsSettings(ctx.db, b) };
  }),

  /** À filtrer › Réglages: the questions, their answers' points, the two bars, the calls before « Injoignable ». */
  'pipeline.filterSave': proc(
    [...SHOP_MANAGERS],
    z.object({ questions: z.array(QuestionIn).max(LEADS_LIMITS.questions), green: z.number().int().min(1).max(1000), red: z.number().int().min(0).max(1000), maxTries: z.number().int().min(1).max(LEADS_LIMITS.maxTries) }),
    async (ctx, i) => {
      const b = serviceOf(ctx);
      if (i.red > i.green) throw bad('La barre rouge doit être sous la barre verte');
      const old = await leadsSettings(ctx.db, b);
      const s = cleanLeadsSettings({ ...old, ...i }, b);
      if (i.questions.length && s.questions.length < i.questions.length) throw bad('Chaque question a besoin d’un titre et d’au moins 2 réponses');
      await saveSettings(ctx.db, s, ctx.session.profile.id);
      // the leads still open take the new questions' score (none moves: the agents decide)
      const open = await ctx.db.query(`SELECT id, answers FROM svc_leads WHERE stage = ANY($1)`, [OPEN]);
      for (const r of open) {
        const answers = cleanAnswers(r.answers, s);
        const sc = scoreLead(answers, s);
        await ctx.db.query('UPDATE svc_leads SET answers = $2::jsonb, score = $3, color = $4 WHERE id = $1', [r.id, JSON.stringify(answers), sc.score, sc.color]);
      }
      ctx.emit({ type: 'settings', data: { key: KEY } });
      return { settings: s };
    },
  ),

  /** Qualifiés › Réglages: what the closer says on the phone. */
  'pipeline.scriptSave': proc([...SHOP_MANAGERS], z.object({ script: z.string().max(LEADS_LIMITS.script) }), async (ctx, i) => {
    const b = serviceOf(ctx);
    const s = { ...(await leadsSettings(ctx.db, b)), script: i.script };
    await saveSettings(ctx.db, s, ctx.session.profile.id);
    ctx.emit({ type: 'settings', data: { key: KEY } });
    return { settings: s };
  }),

  /** One tab of a page (a name or a number to find), and every tab's number. */
  'pipeline.list': proc(
    ['confirmation', 'vendeur'],
    z.object({ page: z.enum(PAGES), tab: z.string().max(20), q: z.string().max(80).optional(), offset: z.number().int().min(0).max(100_000).optional() }),
    async (ctx, i) => {
      const b = serviceOf(ctx);
      const s = await leadsSettings(ctx.db, b);
      const now = ctx.now();
      // every tab's number (the bar), before the search
      const counts: Record<string, number> = {};
      for (const tab of PAGE_TABS[i.page]) {
        const p: unknown[] = [];
        const w = tabWhere(i.page, tab, now, p);
        counts[tab] = w ? num((await ctx.db.query(`SELECT count(*)::int AS n FROM svc_leads l WHERE ${w}`, p))[0]?.n) : 0;
      }
      const params: unknown[] = [];
      const where = tabWhere(i.page, i.tab, now, params);
      if (!where) return { rows: [] as SvcLead[], counts, total: 0 };
      const parts = [where];
      const q = (i.q ?? '').trim();
      if (q) {
        const digits = q.replace(/\D/g, '');
        const ors = [`l.name ILIKE $${params.push(`%${q.replace(/[%_\\]/g, (c) => `\\${c}`)}%`)}`];
        if (digits.length >= 3) ors.push(`l.phone LIKE $${params.push(`%${digits.replace(/^213/, '')}%`)}`);
        parts.push(`(${ors.join(' OR ')})`);
      }
      const total = q ? num((await ctx.db.query(`SELECT count(*)::int AS n FROM svc_leads l WHERE ${parts.join(' AND ')}`, params))[0]?.n) : (counts[i.tab] ?? 0);
      const order = orderOf(i.page, params, now);
      const rows = await ctx.db.query(`${LEAD_SQL} WHERE ${parts.join(' AND ')} ORDER BY ${order} LIMIT ${LEADS_LIMITS.page} OFFSET $${params.push(i.offset ?? 0)}`, params);
      return { rows: rows.map((r: any) => leadOf(r, s)), counts, total };
    },
  ),

  /** One lead and what happened to it (who did what, when). */
  'pipeline.get': proc(['confirmation', 'vendeur'], z.object({ id }), async (ctx, i) => {
    const b = serviceOf(ctx);
    const s = await leadsSettings(ctx.db, b);
    const r = (await ctx.db.query(`${LEAD_SQL} WHERE l.id = $1`, [i.id]))[0];
    if (!r) throw notFound('Lead introuvable');
    const events = await ctx.db.query(`SELECT e.at, e.kind, e.data, p.name AS by_name FROM svc_lead_events e LEFT JOIN profiles p ON p.id = e.by_id WHERE e.lead_id = $1 ORDER BY e.at, e.id`, [i.id]);
    return { lead: leadOf(r, s), events: events.map((e: any) => ({ at: iso(e.at), kind: String(e.kind), by: e.by_name ? String(e.by_name) : null, data: e.data ?? {} })) };
  }),

  /** A lead taken by the team (a call, a visit, a message): its answers, if known, already give its place. */
  'pipeline.add': proc(
    ['confirmation', 'vendeur'],
    z.object({ name: z.string().max(LEADS_LIMITS.name), phone: z.string().max(30), answers: answerMap.optional(), note: z.string().max(LEADS_LIMITS.note).optional() }),
    async (ctx, i) => {
      const b = serviceOf(ctx);
      const name = i.name.replace(/\s+/g, ' ').trim();
      if (name.length < 2) throw bad('Écrivez le nom de la personne');
      const phone = normalizePhone(i.phone);
      if (!phone) throw bad('Numéro de téléphone algérien attendu (05, 06, 07 ou un fixe)');
      const s = await leadsSettings(ctx.db, b);
      const made = await ctx.db.tx(async (tx) => {
        await lockPhone(tx, ctx, phone);
        const open = await openLeadOf(tx, phone);
        if (open) throw bad('Ce numéro a déjà un lead en cours');
        return createLead(tx, { name, phone, source: 'manual', answers: i.answers, note: i.note, by: ctx.session.profile.id }, s, ctx.now());
      });
      ctx.emit({ type: 'lead', id: made.id });
      return { ...made, lead: leadOf((await ctx.db.query(`${LEAD_SQL} WHERE l.id = $1`, [made.id]))[0], s) };
    },
  ),

  /** An answer given on the phone (or taken back: null). The score follows; the agent decides where the lead goes. */
  'pipeline.answer': proc(['confirmation', 'vendeur'], z.object({ id, question: z.string().max(24), answer: z.string().max(24).nullable() }), async (ctx, i) =>
    change(
      ctx,
      i.id,
      (r) => (r.stage === 'filtre' || r.stage === 'qualifie' ? null : MOVED),
      (r, s) => {
        const q = s.questions.find((x) => x.id === i.question);
        if (!q) throw bad('Cette question n’existe plus : la page se met à jour');
        if (i.answer !== null && !q.answers.some((a) => a.id === i.answer)) throw bad('Cette réponse n’existe plus : la page se met à jour');
        const answers = { ...cleanAnswers(r.answers, s) };
        if (i.answer === null) delete answers[q.id];
        else answers[q.id] = i.answer;
        return { sql: '', params: [], answers, event: ['answer', { question: q.id, answer: i.answer }] };
      },
    ),
  ),

  /** A call without an answer (the last try takes it out: Injoignable), or « Rappeler à… ». */
  'pipeline.call': proc(
    ['confirmation', 'vendeur'],
    z.object({ id, step: z.enum(['filtre', 'qualifies']), result: z.enum(['no_answer', 'callback']), callAt: isoDateTime().optional() }),
    async (ctx, i) => {
      if (i.result === 'callback' && (!i.callAt || Date.parse(i.callAt) <= ctx.now())) throw bad('Choisissez quand rappeler');
      return change(
        ctx,
        i.id,
        (r) => (inStep(r, i.step) ? null : MOVED),
        (r, s, _me, at) => {
          if (i.result === 'callback') return { sql: `state = 'in_progress', call_at = $7`, params: [i.callAt], event: ['callback', { at: i.callAt }] };
          const tries = num(r.tries) + 1;
          if (tries < s.maxTries) return { sql: `state = 'in_progress', tries = $7, call_at = NULL`, params: [tries], event: ['no_answer', { tries }] };
          // the last try: À filtrer › Non qualifiés, or (a qualified lead) Terminé › Perdus
          return i.step === 'filtre'
            ? { sql: `state = 'unqualified', tries = $7, call_at = NULL, lost_reason = 'Injoignable'`, params: [tries], event: ['unqualified', { reason: 'Injoignable', tries }] }
            : { sql: `stage = 'lost', state = 'new', tries = $7, call_at = NULL, lost_reason = 'Injoignable', stage_at = $8`, params: [tries, at], event: ['lost', { reason: 'Injoignable', tries }] };
        },
      );
    },
  ),

  /** « Qualifié · au closer »: the filter agent sends it to Qualifiés. */
  'pipeline.qualify': proc(['confirmation', 'vendeur'], z.object({ id }), async (ctx, i) =>
    change(
      ctx,
      i.id,
      (r) => (inStep(r, 'filtre') ? null : MOVED),
      (_r, _s, me, at) => ({
        sql: `stage = 'qualifie', state = 'new', tries = 0, call_at = NULL, qualified_by = $7, qualified_at = $8, stage_at = $8`,
        params: [me, at],
        event: ['qualified', {}],
      }),
    ),
  ),

  /** « Non qualifié », with why: out of À filtrer (kept in its tab). */
  'pipeline.unqualify': proc(['confirmation', 'vendeur'], z.object({ id, reason: z.string().max(LEADS_LIMITS.reason) }), async (ctx, i) => {
    const reason = i.reason.trim() || 'Non qualifié';
    return change(
      ctx,
      i.id,
      (r) => (inStep(r, 'filtre') ? null : MOVED),
      () => ({ sql: `state = 'unqualified', call_at = NULL, lost_reason = $7`, params: [reason], event: ['unqualified', { reason }] }),
    );
  }),

  /** Back to call: a « Non qualifié » to À filtrer, a « Perdu » to Qualifiés. */
  'pipeline.reopen': proc(['confirmation', 'vendeur'], z.object({ id, from: z.enum(['nonqualifies', 'perdus']) }), async (ctx, i) => {
    const phone = (await ctx.db.query('SELECT phone FROM svc_leads WHERE id = $1', [i.id]))[0]?.phone;
    const open = phone ? await openLeadOf(ctx.db, String(phone)) : null;
    if (open && open.id !== i.id) throw bad('Ce numéro a déjà un autre lead en cours');
    return change(
      ctx,
      i.id,
      (r) => ((i.from === 'nonqualifies' ? r.stage === 'filtre' && r.state === 'unqualified' : r.stage === 'lost') ? null : MOVED),
      (_r, _s, _me, at) =>
        i.from === 'nonqualifies'
          ? { sql: `state = 'new', tries = 0, call_at = NULL, lost_reason = ''`, params: [], event: ['reopened', { to: 'filtre' }] }
          : { sql: `stage = 'qualifie', state = 'new', tries = 0, call_at = NULL, lost_reason = '', stage_at = $7`, params: [at], event: ['reopened', { to: 'qualifie' }] },
    );
  }),

  /** « Fixer le RDV » during the call: a session of the training (a seat must be free), or a day and an hour. */
  'pipeline.book': proc(['confirmation', 'vendeur'], z.object({ id, sessionId: id.optional(), at: isoDateTime().optional() }), async (ctx, i) => {
    const now = ctx.now();
    if (!i.sessionId) {
      if (!i.at) throw bad('Choisissez une session, ou un jour et une heure');
      const t = Date.parse(i.at);
      if (t <= now) throw bad('Ce rendez-vous est déjà passé');
      if (t > now + 366 * DAY) throw bad('Un rendez-vous dans plus d’un an : vérifiez la date');
    }
    return change(
      ctx,
      i.id,
      (r) => (r.stage === 'qualifie' ? null : MOVED),
      async (_r, _s, me, at, tx) => {
        if (i.sessionId) {
          // the session locked: two closers never take its last seat together
          await tx.query('SELECT id FROM rdv_sessions WHERE id = $1 FOR UPDATE', [i.sessionId]);
          const s = await sessionSeats(tx, now, { id: i.sessionId, except: i.id });
          if (!s) throw notFound('Session introuvable, fermée ou passée');
          if (s.free <= 0) throw bad('Cette session est complète');
          return rdvChange(me, s.startsAt, i.sessionId, at);
        }
        return rdvChange(me, new Date(Date.parse(i.at!)).toISOString(), null, at);
      },
    );
  }),

  /** « Perdu », with why (a qualified lead, an RDV, a negotiation): Terminé › Perdus. */
  'pipeline.lose': proc(['confirmation', 'vendeur'], z.object({ id, reason: z.string().max(LEADS_LIMITS.reason) }), async (ctx, i) => {
    const reason = i.reason.trim() || 'Perdu';
    return change(
      ctx,
      i.id,
      (r) => (['qualifie', 'rdv', 'nego'].includes(r.stage) ? null : MOVED),
      (_r, _s, _me, at) => ({ sql: `stage = 'lost', state = 'new', call_at = NULL, lost_reason = $7, stage_at = $8`, params: [reason, at], event: ['lost', { reason }] }),
    );
  }),

  /** What the person said (kept on the lead, for the next one who calls). */
  'pipeline.note': proc(['confirmation', 'vendeur'], z.object({ id, note: z.string().max(LEADS_LIMITS.note) }), async (ctx, i) =>
    change(
      ctx,
      i.id,
      () => null,
      () => ({ sql: 'note = $7', params: [i.note.trim()], event: ['note', {}] }),
    ),
  ),

  /** The sessions the closer can book (the training's next ones, with their free seats). */
  'pipeline.sessions': proc(['confirmation', 'vendeur'], z.object({}), async (ctx) => {
    serviceOf(ctx);
    return { sessions: await sessionSeats(ctx.db, ctx.now()) };
  }),

  /** The Accueil of a service seller: how many leads wait at each step, the new ones by colour, this month's closed and lost. */
  'pipeline.home': proc(null, z.object({ days: z.number().int().min(1).max(90).optional() }), async (ctx, i) => {
    serviceOf(ctx);
    const now = ctx.now();
    const since = new Date(algiersDayStart(now) - ((i.days ?? 7) - 1) * DAY).toISOString();
    const at = new Date(now).toISOString();
    const r = (
      await ctx.db.query(
        `SELECT count(*) FILTER (WHERE stage = 'filtre' AND state <> 'unqualified')::int AS filtre,
                count(*) FILTER (WHERE stage = 'filtre' AND state <> 'unqualified' AND (state = 'new' OR call_at <= $2))::int AS filtre_now,
                count(*) FILTER (WHERE stage = 'qualifie')::int AS qualifie,
                count(*) FILTER (WHERE stage = 'qualifie' AND (state = 'new' OR call_at <= $2))::int AS qualifie_now,
                count(*) FILTER (WHERE stage = 'rdv')::int AS rdv,
                count(*) FILTER (WHERE stage = 'nego')::int AS nego,
                count(*) FILTER (WHERE stage = 'closed' AND stage_at >= $1)::int AS closed,
                count(*) FILTER (WHERE stage = 'lost' AND stage_at >= $1)::int AS lost
           FROM svc_leads`,
        [since, at],
      )
    )[0];
    // the leads of the period by the colour they came with (their first line: « created »)
    const c = (
      await ctx.db.query(
        `SELECT count(*)::int AS n, count(*) FILTER (WHERE data->>'color' = 'green')::int AS green, count(*) FILTER (WHERE data->>'color' = 'red')::int AS red
           FROM svc_lead_events WHERE kind = 'created' AND at >= $1`,
        [since],
      )
    )[0];
    const newAll = num(c?.n);
    const green = num(c?.green);
    const red = num(c?.red);
    return {
      since,
      steps: { filtre: num(r?.filtre), qualifie: num(r?.qualifie), rdv: num(r?.rdv), nego: num(r?.nego), closed: num(r?.closed), lost: num(r?.lost) },
      toCall: { filtre: num(r?.filtre_now), qualifie: num(r?.qualifie_now) },
      // the leads of the period by the colour they came with: green (to the closer by itself), red (out), orange (called)
      arrived: { all: newAll, green, red, orange: Math.max(0, newAll - green - red) },
    };
  }),
};

/** The training's sessions to come with their free seats (bookings of the Rendez-vous module and RDV of the leads). */
async function sessionSeats(db: Db, now: number): Promise<SessionSeats[]>;
async function sessionSeats(db: Db, now: number, one: { id: number; except: number }): Promise<SessionSeats | null>;
async function sessionSeats(db: Db, now: number, one?: { id: number; except: number }): Promise<SessionSeats[] | SessionSeats | null> {
  const params: unknown[] = [new Date(now).toISOString(), ['new', 'no_answer', 'callback', 'confirmed', 'present']];
  // a closed session takes no new RDV, even by its number
  const where = ['s.archived_at IS NULL', 's.starts_at > $1', 's.open'];
  if (one) where.push(`s.id = $${params.push(one.id)}`);
  const except = `$${params.push(one?.except ?? 0)}`;
  const rows = await db.query(
    `SELECT s.id, s.title, s.city, s.place, s.starts_at, s.seats,
            coalesce((SELECT sum(b.seats) FROM rdv_bookings b WHERE b.session_id = s.id AND b.status = ANY($2)), 0)::int
              + (SELECT count(*) FROM svc_leads l WHERE l.rdv_session_id = s.id AND l.stage IN ('rdv', 'nego', 'closed') AND l.id <> ${except})::int AS held
       FROM rdv_sessions s WHERE ${where.join(' AND ')} ORDER BY s.starts_at LIMIT 12`,
    params,
  );
  const out = rows.map((r: any) => ({ id: num(r.id), title: String(r.title ?? ''), city: String(r.city ?? ''), place: String(r.place ?? ''), startsAt: iso(r.starts_at), seats: num(r.seats), free: Math.max(0, num(r.seats) - num(r.held)) }));
  return one ? (out[0] ?? null) : out;
}
export interface SessionSeats {
  id: number;
  title: string;
  city: string;
  place: string;
  startsAt: string;
  seats: number;
  free: number;
}

// ---------------------------------------------------------------- a Meta lead form's lead
const plain = (s: string) =>
  String(s ?? '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[_\-’'?!.:,;()«»"]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
const near = (a: string, b: string) => !!a && !!b && (a === b || (a.length >= 4 && b.includes(a)) || (b.length >= 4 && a.includes(b)));

/**
 * The form's answers given to the filter questions: a question of the form written like one of Réglages (its words,
 * accents and case aside), and an answer like one of its answers. What is not found stays « À demander ».
 */
export function answersFromForm(form: { key: string; label: string; value: string }[], s: LeadsSettings): Record<string, string> {
  const out: Record<string, string> = {};
  for (const q of s.questions) {
    const ql = plain(q.label);
    const qs = plain(q.short);
    const f = form.find((x) => {
      const l = plain(x.label || x.key);
      return near(ql, l) || (qs.length >= 4 && l.includes(qs));
    });
    if (!f) continue;
    const v = plain(f.value);
    const a = q.answers.find((x) => plain(x.label) === v) ?? q.answers.find((x) => near(plain(x.label), v));
    if (a) out[q.id] = a.id;
  }
  return out;
}

/** Turns a stored Meta lead of a service seller into a lead (instead of an order); null: it waits (its number). */
export async function leadFromMeta(
  ctx: Ctx,
  row: any,
  form: any,
): Promise<{ status: 'created'; svcLeadId: number } | { status: 'fix'; problem: 'phone' } | { status: 'dup'; svcLeadId: number }> {
  const b = businessOf(ctx.shop?.business);
  const s = await leadsSettings(ctx.db, b);
  const phone = normalizePhone(String(row.phone ?? ''));
  if (!phone) return { status: 'fix', problem: 'phone' };
  const formAnswers = (Array.isArray(row.answers) ? row.answers : []).map((a: any) => ({ key: String(a?.key ?? ''), label: String(a?.label ?? ''), value: String(a?.value ?? '') }));
  return ctx.db.tx(async (tx) => {
    await lockPhone(tx, ctx, phone);
    const open = await openLeadOf(tx, phone);
    if (open) return { status: 'dup' as const, svcLeadId: open.id };
    const name = String(row.customer_name ?? '').trim();
    const made = await createLead(
      tx,
      {
        name: name.length >= 2 ? name : 'Lead',
        phone,
        source: 'meta',
        sourceNote: `Formulaire « ${String(form?.name || 'Meta')} »${row.ad_name ? ` · pub « ${row.ad_name} »` : ''}`,
        metaLeadId: num(row.id),
        answers: answersFromForm(formAnswers, s),
        formAnswers: formAnswers.map((a: { key: string; label: string; value: string }) => ({ label: a.label || a.key, value: a.value })),
        note: row.note ? String(row.note) : '',
        by: null,
      },
      s,
      ctx.now(),
    );
    return { status: 'created' as const, svcLeadId: made.id };
  });
}

