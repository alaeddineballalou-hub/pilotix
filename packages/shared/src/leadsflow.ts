// A service seller's leads (the owner, 21 Dec 2026), from the form to « Payé »: « we have steps leads qualify leads rdv
// negotiation done we have closed and loss ». The filter (his choice « 4 Score + agent filtre »): each lead gets a score
// from its answers to the boutique's filter questions — green goes straight to the closer, red goes out, orange is called
// by a filter agent, who asks what is missing (« À demander ») and decides. Each business starts with its own questions
// (Réglages: the boutique changes them). Shared by the server (modules/pipeline.ts) and the pages (pages/pipeline).
import { type Business } from './business';

/** Where a lead is: one page each (À filtrer, Qualifiés, RDV, Négociation, Terminé: « closed » = the person paid, « lost »). */
export const LEAD_STAGES = ['filtre', 'qualifie', 'rdv', 'nego', 'closed', 'lost'] as const;
export type LeadStage = (typeof LEAD_STAGES)[number];
/** In its step: not called yet, called (no answer, call back), or (À filtrer only) taken out: « Non qualifié ». */
export const LEAD_STATES = ['new', 'in_progress', 'unqualified'] as const;
export type LeadState = (typeof LEAD_STATES)[number];
/** Where it came from: a Meta lead form, added by hand in Pilotix, the boutique's website. */
export const LEAD_SOURCES = ['meta', 'manual', 'site'] as const;
export type LeadSource = (typeof LEAD_SOURCES)[number];
/** The score's colour: green = every answer and a high score (to the closer), red = cannot reach the bar (out). */
export const LEAD_COLORS = ['green', 'orange', 'red'] as const;
export type LeadColor = (typeof LEAD_COLORS)[number];

/** Each page's tabs (shared menu.ts › MENU_TABS) and what each one lists. */
export const LEAD_TABS = {
  filtre: { nouveaux: ['filtre', 'new'], encours: ['filtre', 'in_progress'], nonqualifies: ['filtre', 'unqualified'] },
  qualifies: { nouveaux: ['qualifie', 'new'], encours: ['qualifie', 'in_progress'] },
} as const satisfies Record<string, Record<string, readonly [LeadStage, LeadState]>>;

export const LEADS_LIMITS = {
  questions: 8,
  answers: 6,
  label: 90,
  short: 16,
  points: 100,
  script: 2000,
  name: 120,
  note: 500,
  reason: 200,
  /** « Pas de réponse » this many times: out (À filtrer: Non qualifié · Injoignable; Qualifiés: Perdu · Injoignable) */
  maxTries: 9,
  /** a list's page */
  page: 50,
  /** the day-before reminder's message (RDV › Réglages) */
  reminder: 600,
  /** what the person paid at the door, in DA */
  amount: 100_000_000,
  /** a negotiation's payment in this many parts at most (Négociation › Réglages) */
  maxParts: 6,
} as const;

/**
 * Négociation (Formation and École, part 4: the owner, 22 Dec 2026, design 1 « Liste »): what holds the person back.
 * The closer picks one when the person came and did not pay yet; « Perdu » keeps its own reasons.
 */
export const NEGO_OBJECTIONS = ['prix', 'famille', 'horaires', 'distance', 'reflexion', 'autre'] as const;
export type NegoObjection = (typeof NEGO_OBJECTIONS)[number];

/**
 * An agreed price paid in parts (« en 2 fois »): the first part, the one « Payé » marks at the door (the owner, 22 Dec
 * 2026: The Closer earns at the first payment). Parts are rounded down to 100 DA; the first takes what is left over
 * (25 000 in 3 = 8 400 + 8 300 + 8 300).
 */
export function firstPart(total: number, parts: number): number {
  const n = Math.max(1, Math.round(parts));
  const t = Math.max(0, Math.round(total));
  if (n === 1) return t;
  const rest = Math.floor(t / n / 100) * 100;
  return t - rest * (n - 1);
}

/**
 * « Payé » not marked this many days after « Venu »: the agent asks the person (the owner, 21 Dec 2026: « Both + alert »:
 * the client's staff marks it paid; if not within 2 days, the agent asks; if the answers differ, an alert).
 */
export const PAY_CHECK_DAYS = 2;

/** What the person said when the agent asked (RDV › Venus): they paid (an alert if the staff did not mark it), not yet. */
export const PAY_SAID = ['paid', 'not_paid'] as const;
export type PaySaid = (typeof PAY_SAID)[number];

export interface LeadAnswerDef {
  id: string;
  label: string;
  /** its points in the score (a « no »: 0) */
  points: number;
}
export interface LeadQuestion {
  id: string;
  /** asked on the phone (« Disponible pour la prochaine session ? ») */
  label: string;
  /** the column's title in À filtrer (« Dispo ») */
  short: string;
  answers: LeadAnswerDef[];
}
/** Réglages of the leads (settings 'leadsflow'). */
export interface LeadsSettings {
  questions: LeadQuestion[];
  /** with every answer, a score this high or more: green, to the closer by itself */
  green: number;
  /** when even the best answers to what is missing cannot reach this: red, out by itself */
  red: number;
  /** « Pas de réponse » this many times: out (Injoignable) */
  maxTries: number;
  /** the closer's call script (Qualifiés › Réglages) */
  script: string;
  /** the day-before reminder sent on WhatsApp (RDV › Réglages): {prenom}, {boutique}, {rdv}, {jour}, {heure}, {lieu} */
  reminder: string;
  /** Négociation › Réglages: the most a closer may take off the price (DA; 0 = no discount), and the most parts */
  nego: { maxDiscount: number; maxParts: number };
}

/** The reminder's message before a boutique writes its own. */
export const DEFAULT_REMINDER = 'Bonjour {prenom}, c’est {boutique}. Petit rappel de votre rendez-vous : {rdv}. Si vous ne pouvez pas venir, répondez-nous ici. À bientôt !';

/** The language of the boutique's reminder (its own words, whatever the screen's language): Arabic letters, English, else French. */
export type ReminderLang = 'fr' | 'ar' | 'en';
export const reminderLang = (tpl: string): ReminderLang =>
  /[\u0600-\u06FF]/.test(tpl) ? 'ar' : /\b(hello|hi|your|appointment|reminder|see you)\b/i.test(tpl) ? 'en' : 'fr';
const AT: Record<ReminderLang, string> = { fr: 'à', en: 'at', ar: 'على الساعة' };

/** The reminder's words with the person's RDV in them (a word the boutique did not use is left out; no « {x} » stays). */
export function fillReminder(tpl: string, v: { prenom: string; boutique: string; jour: string; heure: string; lieu: string; session: string }, lang: ReminderLang = reminderLang(tpl)): string {
  const when = [v.jour, v.jour && v.heure ? AT[lang] : '', v.heure].filter(Boolean).join(' ');
  const rdv = [when, v.session, v.lieu].filter(Boolean).join(' — ');
  const all: Record<string, string> = { ...v, rdv };
  return (tpl.trim() || DEFAULT_REMINDER)
    .replace(/\{(\w+)\}/g, (m, k: string) => (k in all ? all[k] : m))
    .replace(/\{\w+\}/g, '')
    .replace(/[ \t]{2,}/g, ' ')
    .trim();
}

const yes = (pts: number, mid: number, label = 'Oui', midLabel = 'À voir', no = 'Non'): LeadAnswerDef[] => [
  { id: 'oui', label, points: pts },
  { id: 'avoir', label: midLabel, points: mid },
  { id: 'non', label: no, points: 0 },
];
const near = (label: string): LeadQuestion => ({
  id: 'proche',
  label,
  short: 'Distance',
  answers: [
    { id: 'proche', label: 'Oui, proche', points: 20 },
    { id: 'loin', label: 'Loin', points: 5 },
  ],
});

/** Each business's first questions: the best answers make 100. The boutique changes them in Réglages. */
const QUESTIONS: Record<Exclude<Business, 'produits'>, LeadQuestion[]> = {
  formation: [
    { id: 'dispo', label: 'Disponible pour la prochaine session ?', short: 'Dispo', answers: yes(30, 10, 'Oui', 'Pas sûr') },
    { id: 'prix', label: 'D’accord avec le prix de la formation ?', short: 'Prix', answers: yes(30, 10, 'Oui', 'À voir', 'Trop cher') },
    {
      id: 'niveau',
      label: 'Son niveau ?',
      short: 'Niveau',
      answers: [
        { id: 'debutant', label: 'Débutant', points: 20 },
        { id: 'moyen', label: 'Moyen', points: 20 },
        { id: 'avance', label: 'Avancé', points: 10 },
      ],
    },
    near('Peut venir au centre ?'),
  ],
  ecole: [
    {
      id: 'quand',
      label: 'Inscription pour quand ?',
      short: 'Quand',
      answers: [
        { id: 'rentree', label: 'Cette rentrée', points: 30 },
        { id: 'plustard', label: 'Plus tard', points: 10 },
        { id: 'prix', label: 'Juste le prix', points: 0 },
      ],
    },
    { id: 'prix', label: 'D’accord avec les frais de l’école ?', short: 'Prix', answers: yes(30, 10, 'Oui', 'À voir', 'Trop cher') },
    { id: 'classe', label: 'L’âge ou le niveau va avec la classe ?', short: 'Classe', answers: yes(20, 10, 'Oui', 'Pas sûr') },
    near('Habite près de l’école ?'),
  ],
  cabinet: [
    {
      id: 'quand',
      label: 'Rendez-vous pour quand ?',
      short: 'Quand',
      answers: [
        { id: 'semaine', label: 'Cette semaine', points: 30 },
        { id: 'mois', label: 'Ce mois', points: 20 },
        { id: 'question', label: 'Juste une question', points: 0 },
      ],
    },
    { id: 'prix', label: 'D’accord avec le prix de la consultation ?', short: 'Prix', answers: yes(30, 10, 'Oui', 'À voir', 'Trop cher') },
    { id: 'motif', label: 'Le motif va avec le cabinet ?', short: 'Motif', answers: yes(20, 10, 'Oui', 'Pas sûr') },
    near('Peut venir au cabinet ?'),
  ],
  salon: [
    {
      id: 'quand',
      label: 'Rendez-vous pour quand ?',
      short: 'Quand',
      answers: [
        { id: 'semaine', label: 'Cette semaine', points: 30 },
        { id: 'plustard', label: 'Plus tard', points: 15 },
        { id: 'prix', label: 'Juste le prix', points: 0 },
      ],
    },
    { id: 'prix', label: 'D’accord avec le prix ?', short: 'Prix', answers: yes(30, 10, 'Oui', 'À voir', 'Trop cher') },
    { id: 'service', label: 'Le service est fait au salon ?', short: 'Service', answers: yes(20, 10, 'Oui', 'Pas sûr') },
    near('Peut venir au salon ?'),
  ],
};

/** A boutique's first Réglages (a product seller has none: its leads are orders). */
export function defaultLeadsSettings(b: Business): LeadsSettings {
  const qs = b === 'produits' ? [] : QUESTIONS[b];
  // no discount until the owner allows one; payment in up to 3 parts
  return { questions: qs.map((q) => ({ ...q, answers: q.answers.map((a) => ({ ...a })) })), green: 70, red: 40, maxTries: 3, script: '', reminder: DEFAULT_REMINDER, nego: { maxDiscount: 0, maxParts: 3 } };
}

const clip = (v: unknown, max: number) => String(v ?? '').replace(/\s+/g, ' ').trim().slice(0, max);
const int = (v: unknown, min: number, max: number, dflt: number) => {
  const n = Math.round(Number(v));
  return Number.isFinite(n) ? Math.min(max, Math.max(min, n)) : dflt;
};
const idOf = (v: unknown, taken: Set<string>, base: string) => {
  let id = clip(v, 24)
    .toLowerCase()
    .replace(/[^a-z0-9_-]/g, '');
  if (!id || taken.has(id)) {
    let k = taken.size + 1;
    while (taken.has(`${base}${k}`)) k++;
    id = `${base}${k}`;
  }
  taken.add(id);
  return id;
};

/** What is saved, made safe: at most 8 questions of 2 to 6 answers, labels cut, points 0–100, the bars in order. */
export function cleanLeadsSettings(v: unknown, b: Business): LeadsSettings {
  const d = defaultLeadsSettings(b);
  if (!v || typeof v !== 'object') return d;
  const o = v as Record<string, unknown>;
  const qIds = new Set<string>();
  const questions: LeadQuestion[] = Array.isArray(o.questions)
    ? o.questions.slice(0, LEADS_LIMITS.questions).flatMap((raw) => {
        const q = (raw ?? {}) as Record<string, unknown>;
        const label = clip(q.label, LEADS_LIMITS.label);
        const aIds = new Set<string>();
        const answers = (Array.isArray(q.answers) ? q.answers : [])
          .slice(0, LEADS_LIMITS.answers)
          .map((a: any) => ({ label: clip(a?.label, LEADS_LIMITS.label), points: int(a?.points, 0, LEADS_LIMITS.points, 0), raw: a }))
          .filter((a) => a.label)
          .map((a) => ({ id: idOf(a.raw?.id, aIds, 'r'), label: a.label, points: a.points }));
        if (!label || answers.length < 2) return [];
        return [{ id: idOf(q.id, qIds, 'q'), label, short: clip(q.short, LEADS_LIMITS.short) || label.slice(0, LEADS_LIMITS.short), answers }];
      })
    : d.questions;
  const green = int(o.green, 1, 1000, d.green);
  const red = Math.min(int(o.red, 0, 1000, d.red), green);
  const reminder = String(o.reminder ?? '').trim().slice(0, LEADS_LIMITS.reminder);
  const ng = (o.nego ?? {}) as Record<string, unknown>;
  const nego = { maxDiscount: int(ng.maxDiscount, 0, LEADS_LIMITS.amount, d.nego.maxDiscount), maxParts: int(ng.maxParts, 1, LEADS_LIMITS.maxParts, d.nego.maxParts) };
  return { questions, green, red, maxTries: int(o.maxTries, 1, LEADS_LIMITS.maxTries, d.maxTries), script: String(o.script ?? '').slice(0, LEADS_LIMITS.script), reminder: reminder || d.reminder, nego };
}

/** A lead's answers (question id → answer id) kept to the questions and answers that exist. */
export function cleanAnswers(v: unknown, s: LeadsSettings): Record<string, string> {
  const out: Record<string, string> = {};
  if (!v || typeof v !== 'object') return out;
  for (const q of s.questions) {
    const a = (v as Record<string, unknown>)[q.id];
    if (typeof a === 'string' && q.answers.some((x) => x.id === a)) out[q.id] = a;
  }
  return out;
}

export interface LeadScore {
  score: number;
  /** the score with the best answers to what is missing */
  best: number;
  /** the questions still to ask (« À demander ») */
  missing: string[];
  color: LeadColor;
}

/**
 * The score: the points of the answers given. Red when even the best answers to the missing questions stay under the
 * red bar; green with every answer and the green bar reached; orange otherwise (the filter agent calls). A boutique
 * without questions: orange (the agent decides).
 */
export function scoreLead(answers: Record<string, string>, s: LeadsSettings): LeadScore {
  let score = 0;
  let best = 0;
  const missing: string[] = [];
  for (const q of s.questions) {
    const a = q.answers.find((x) => x.id === answers[q.id]);
    const top = Math.max(0, ...q.answers.map((x) => x.points));
    if (a) {
      score += a.points;
      best += a.points;
    } else {
      missing.push(q.id);
      best += top;
    }
  }
  const color: LeadColor = !s.questions.length ? 'orange' : best < s.red ? 'red' : !missing.length && score >= s.green ? 'green' : 'orange';
  return { score, best, missing, color };
}

/** An answer's look: a good one (half its question's best points or more), a no (0), or in between. */
export function answerTone(q: LeadQuestion, answerId: string | undefined): 'ok' | 'mid' | 'no' | 'ask' {
  const a = q.answers.find((x) => x.id === answerId);
  if (!a) return 'ask';
  const top = Math.max(0, ...q.answers.map((x) => x.points));
  return a.points <= 0 ? 'no' : a.points * 2 >= top ? 'ok' : 'mid';
}

/** Where a new lead goes from its colour: green to the closer, red out of À filtrer, orange to call. */
export function firstPlace(color: LeadColor): { stage: LeadStage; state: LeadState } {
  return color === 'green' ? { stage: 'qualifie', state: 'new' } : color === 'red' ? { stage: 'filtre', state: 'unqualified' } : { stage: 'filtre', state: 'new' };
}
