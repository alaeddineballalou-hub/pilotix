// Pilot AI in the control room: Pilotix's own AI key (shops never bring one), the nightly budget, the daily limit of
// the live answers (every shop together) and the test share. The learning itself is in modules/pilotlearn.ts; this file
// only keeps its settings on the platform.
import type { Tenancy } from './tenancy';
import { sealPlatformSetting } from '../secretbox';

export interface PilotConfig {
  /** Dellal answers with Pilotix's key, learns every night and uses the coach's lesson book */
  enabled: boolean;
  /** the most the nightly learning may spend (US dollars, Message Batches prices) */
  maxUsd: number;
  /** the share of new chats that try a new lesson book (0.05–0.5) */
  share: number;
  /** the shops whose chats teach Dellal (chosen in the control room only; their terms say it) */
  shops: number[];
  /**
   * the most Pilotix's key may spend on live answers in one day, every shop together (US dollars, Algeria's day; 0 = no
   * limit). Reached: the AI rests until midnight (Dellal answers with its simple rules) and the owner gets an e-mail.
   */
  dayUsd: number;
}
export const PILOT_DEFAULTS: PilotConfig = { enabled: false, maxUsd: 0.15, share: 0.2, shops: [], dayUsd: 3 };
const DAY_MAX = 200;

/** The key is its own row, never part of what the control room's screens read. */
const KEY_ROW = 'pilot_key';
const CONF_ROW = 'pilot';
const json = (v: unknown): any => (typeof v === 'string' ? JSON.parse(v) : v);

export async function pilotConfig(t: Tenancy): Promise<PilotConfig & { hasKey: boolean }> {
  const rows = await t.platform.query<{ key: string; value: unknown }>('SELECT key, value FROM platform.settings WHERE key = ANY($1)', [[CONF_ROW, KEY_ROW]]);
  const conf = rows.find((r) => r.key === CONF_ROW);
  const key = rows.find((r) => r.key === KEY_ROW);
  const c = { ...PILOT_DEFAULTS, ...(conf ? json(conf.value) : {}) } as PilotConfig;
  const shops = [...new Set((Array.isArray(c.shops) ? c.shops : []).map(Number).filter((n) => Number.isInteger(n) && n > 0))].sort((a, b) => a - b);
  const day = Number(c.dayUsd);
  return {
    enabled: !!c.enabled,
    maxUsd: Number(c.maxUsd) || 0,
    share: Number(c.share) || PILOT_DEFAULTS.share,
    shops,
    dayUsd: Number.isFinite(day) ? Math.min(Math.max(day, 0), DAY_MAX) : PILOT_DEFAULTS.dayUsd,
    hasKey: !!(key && String(json(key.value)?.key || '').trim()),
  };
}

/** What Pilotix's key spent on live answers today (Algeria's day), every shop together, in USD. Studio photo ›
 *  Atelier's Higgsfield pictures and videos are not in it: they have their own limit (atelierToday). */
export async function pilotSpentToday(t: Tenancy): Promise<number> {
  const r = await t.platform
    .query<{ usd: unknown }>(
      `SELECT coalesce(sum(usd), 0) AS usd FROM platform.ai_usage WHERE payer = 'pilotix' AND day = (now() AT TIME ZONE 'Africa/Algiers')::date AND model NOT LIKE 'higgsfield:%'`,
    )
    .catch(() => [{ usd: 0 }]);
  return Number(r[0]?.usd) || 0;
}

/** Today's spend against the daily limit: rest = the AI rests until midnight (the limit is reached). */
export async function pilotToday(t: Tenancy, c?: PilotConfig): Promise<{ usd: number; dayUsd: number; rest: boolean }> {
  const conf = c ?? (await pilotConfig(t));
  const usd = await pilotSpentToday(t);
  return { usd, dayUsd: conf.dayUsd, rest: conf.dayUsd > 0 && usd >= conf.dayUsd };
}

/** Server only: Pilotix's key for a live answer, unless today's limit is reached (null: off, no key, or resting). */
export async function pilotLiveKey(t: Tenancy): Promise<string | null> {
  const c = await pilotConfig(t);
  if (!c.enabled || !c.hasKey || (await pilotToday(t, c)).rest) return null;
  return pilotKey(t);
}

/**
 * The daily limit was just reached and nobody heard it today: true once a day (the server then e-mails the owner and the
 * managers). The day is written atomically, so two answers at the same second send one e-mail.
 */
export async function takePilotRestAlert(t: Tenancy): Promise<{ usd: number; dayUsd: number } | null> {
  const c = await pilotConfig(t);
  if (!c.enabled || !c.hasKey) return null;
  const today = await pilotToday(t, c);
  if (!today.rest) return null;
  const r = await t.platform.query(
    `INSERT INTO platform.settings (key, value) VALUES ('pilot_rest_alert', jsonb_build_object('day', (now() AT TIME ZONE 'Africa/Algiers')::date::text))
     ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = now()
       WHERE platform.settings.value->>'day' IS DISTINCT FROM EXCLUDED.value->>'day'
     RETURNING key`,
  );
  return r.length ? { usd: today.usd, dayUsd: today.dayUsd } : null;
}

/** Server only: Pilotix's AI key when Pilot AI is on (null: off, or no key yet). */
export async function pilotKey(t: Tenancy): Promise<string | null> {
  const c = await pilotConfig(t);
  if (!c.enabled || !c.hasKey) return null;
  const r = (await t.platform.query<{ value: unknown }>('SELECT value FROM platform.settings WHERE key = $1', [KEY_ROW]))[0];
  return (r && String(json(r.value)?.key || '').trim()) || null;
}

/** Saves the settings; `key`: a new key, null to remove it, undefined to keep it. */
export async function savePilotConfig(t: Tenancy, c: Omit<PilotConfig, 'shops' | 'dayUsd'> & { shops?: number[]; dayUsd?: number }, key?: string | null): Promise<void> {
  const before = c.shops === undefined || c.dayUsd === undefined ? await pilotConfig(t) : null;
  const clean: PilotConfig = {
    enabled: !!c.enabled,
    maxUsd: Math.min(Math.max(Number(c.maxUsd) || 0, 0), 5),
    share: Math.min(Math.max(Number(c.share) || PILOT_DEFAULTS.share, 0.05), 0.5),
    shops: c.shops ?? before!.shops,
    dayUsd: c.dayUsd === undefined ? before!.dayUsd : Math.min(Math.max(Number(c.dayUsd) || 0, 0), DAY_MAX),
  };
  const up = `INSERT INTO platform.settings (key, value) VALUES ($1, $2) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = now()`;
  await t.platform.query(up, [CONF_ROW, JSON.stringify(clean)]);
  if (key === null) await t.platform.query('DELETE FROM platform.settings WHERE key = $1', [KEY_ROW]);
  else if (typeof key === 'string' && key.trim()) await t.platform.query(up, [KEY_ROW, JSON.stringify(sealPlatformSetting(KEY_ROW, { key: key.trim() }))]);
}

// ---------------------------------------------------------------- voice notes (Google Gemini writes them as text)
/**
 * Customers' voice notes: Claude cannot listen, so Google Gemini writes each one as text, the way the customer writes
 * (Darija in Latin letters with 3/7/9, or Arabic letters), before Dellal reads it. Pilotix's own Google key (shops never
 * bring one); what it costs is counted for the shop with its Dellal answers, and inside the same daily limit.
 */
export interface VoiceConfig {
  enabled: boolean;
  /** the Gemini model (an alias like gemini-flash-latest follows Google's newest Flash) */
  model: string;
}
export const VOICE_DEFAULTS: VoiceConfig = { enabled: false, model: 'gemini-flash-latest' };
const VOICE_ROW = 'pilot_voice';
const VOICE_KEY_ROW = 'pilot_voice_key';
export const VOICE_MODEL = /^[a-z0-9][a-z0-9.\-]{2,59}$/;

export async function voiceConfig(t: Tenancy): Promise<VoiceConfig & { hasKey: boolean }> {
  const rows = await t.platform.query<{ key: string; value: unknown }>('SELECT key, value FROM platform.settings WHERE key = ANY($1)', [[VOICE_ROW, VOICE_KEY_ROW]]);
  const conf = rows.find((r) => r.key === VOICE_ROW);
  const key = rows.find((r) => r.key === VOICE_KEY_ROW);
  const c = { ...VOICE_DEFAULTS, ...(conf ? json(conf.value) : {}) } as VoiceConfig;
  return { enabled: !!c.enabled, model: VOICE_MODEL.test(String(c.model)) ? String(c.model) : VOICE_DEFAULTS.model, hasKey: !!(key && String(json(key.value)?.key || '').trim()) };
}

/** Saves the voice settings; `key`: a new Google key, null to remove it, undefined to keep it. */
export async function saveVoiceConfig(t: Tenancy, c: VoiceConfig, key?: string | null): Promise<void> {
  const up = `INSERT INTO platform.settings (key, value) VALUES ($1, $2) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = now()`;
  await t.platform.query(up, [VOICE_ROW, JSON.stringify({ enabled: !!c.enabled, model: VOICE_MODEL.test(String(c.model)) ? String(c.model) : VOICE_DEFAULTS.model })]);
  if (key === null) await t.platform.query('DELETE FROM platform.settings WHERE key = $1', [VOICE_KEY_ROW]);
  else if (typeof key === 'string' && key.trim()) await t.platform.query(up, [VOICE_KEY_ROW, JSON.stringify(sealPlatformSetting(VOICE_KEY_ROW, { key: key.trim() }))]);
}

/**
 * Server only: the Google key and model for a voice note, when voice notes are on and Pilot AI is not resting (the daily
 * limit counts them too). null: off, no key, or resting.
 */
export async function voiceKey(t: Tenancy): Promise<{ key: string; model: string } | null> {
  const v = await voiceConfig(t);
  if (!v.enabled || !v.hasKey) return null;
  if ((await pilotToday(t)).rest) return null;
  const r = (await t.platform.query<{ value: unknown }>('SELECT value FROM platform.settings WHERE key = $1', [VOICE_KEY_ROW]))[0];
  const key = (r && String(json(r.value)?.key || '').trim()) || null;
  return key ? { key, model: v.model } : null;
}

/** Voice notes written today (Algeria's day), every shop together: how many, and what they cost. */
export async function voiceToday(t: Tenancy): Promise<{ calls: number; usd: number }> {
  const r = await t.platform
    .query<{ calls: unknown; usd: unknown }>(`SELECT coalesce(sum(calls), 0) AS calls, coalesce(sum(usd), 0) AS usd FROM platform.ai_usage WHERE model LIKE 'gemini:%' AND day = (now() AT TIME ZONE 'Africa/Algiers')::date`)
    .catch(() => [{ calls: 0, usd: 0 }]);
  return { calls: Number(r[0]?.calls) || 0, usd: Number(r[0]?.usd) || 0 };
}

/** The coach's morning note: how many lessons wait for an answer, how many came since `since` (tonight), the first five. */
export async function pilotCoachDigest(t: Tenancy, since?: Date): Promise<{ waiting: number; fresh: number; lessons: { topic: string; text: string }[] }> {
  const [n, top] = await Promise.all([
    t.platform.query<{ waiting: unknown; fresh: unknown }>(
      `SELECT count(*)::int AS waiting, count(*) FILTER (WHERE created_at >= $1)::int AS fresh FROM platform.pilot_lessons WHERE status = 'candidate'`,
      [(since ?? new Date()).toISOString()],
    ),
    t.platform.query<{ topic: string; text: string }>(`SELECT topic, text FROM platform.pilot_lessons WHERE status = 'candidate' ORDER BY prio DESC, id DESC LIMIT 5`),
  ]);
  return { waiting: Number(n[0]?.waiting) || 0, fresh: since ? Number(n[0]?.fresh) || 0 : 0, lessons: top.map((r) => ({ topic: String(r.topic), text: String(r.text) })) };
}

/**
 * Server only: Pilotix's own Google key (the one voice notes use), for the other Gemini tools (Studio photo), whether
 * voice notes are on or not. null: no key, or Pilot AI is resting (the daily limit).
 */
export async function googleKey(t: Tenancy): Promise<string | null> {
  if ((await pilotToday(t)).rest) return null;
  const r = (await t.platform.query<{ value: unknown }>('SELECT value FROM platform.settings WHERE key = $1', [VOICE_KEY_ROW]))[0];
  return (r && String(json(r.value)?.key || '').trim()) || null;
}

// ---------------------------------------------------------------- OpenAI (ChatGPT): Pilotix's own key, for the tools that
// use it (Studio photo with an OpenAI image model). Kept sealed, never sent back to a page.
const OPENAI_KEY_ROW = 'openai_key';
/** An OpenAI key: « sk-… » (project keys « sk-proj-… » too). */
export const OPENAI_KEY_RE = /^sk-[A-Za-z0-9_-]{20,}$/;
/** A Google key: the old « AIza… » ones and the new « AQ.… » ones that AI Studio gives now. */
export const GOOGLE_KEY_RE = /^(AIza[0-9A-Za-z_-]{30,}|AQ\.[0-9A-Za-z_.-]{20,})$/;

export async function openaiState(t: Tenancy): Promise<{ hasKey: boolean }> {
  const r = (await t.platform.query<{ value: unknown }>('SELECT value FROM platform.settings WHERE key = $1', [OPENAI_KEY_ROW]))[0];
  return { hasKey: !!(r && String(json(r.value)?.key || '').trim()) };
}

/** `key`: a new key, or null to remove it. */
export async function saveOpenaiKey(t: Tenancy, key: string | null): Promise<void> {
  if (key === null) {
    await t.platform.query('DELETE FROM platform.settings WHERE key = $1', [OPENAI_KEY_ROW]);
    return;
  }
  await t.platform.query(
    `INSERT INTO platform.settings (key, value) VALUES ($1, $2) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = now()`,
    [OPENAI_KEY_ROW, JSON.stringify(sealPlatformSetting(OPENAI_KEY_ROW, { key: key.trim() }))],
  );
}

// ---------------------------------------------------------------- Higgsfield: Pilotix's own key (an ID and a secret, from
// console.higgsfield.ai › API keys), for Studio photo › Atelier (the owner's choice, 22 Dec 2026: « Higgsfield for
// everything », paid by the shops with Pilotix credits in DA). Kept sealed, never sent back to a page.
const HIGGSFIELD_KEY_ROW = 'higgsfield_key';
/** One half of a Higgsfield key (its ID or its secret): letters, digits and dashes, as the console gives them. */
export const HIGGSFIELD_PART_RE = /^[A-Za-z0-9_-]{8,200}$/;

export async function higgsfieldState(t: Tenancy): Promise<{ hasKey: boolean }> {
  const r = (await t.platform.query<{ value: unknown }>('SELECT value FROM platform.settings WHERE key = $1', [HIGGSFIELD_KEY_ROW]))[0];
  const v = r ? json(r.value) : null;
  return { hasKey: !!(v && String(v.id || '').trim() && String(v.secret || '').trim()) };
}

/** `key`: a new key, or null to remove it. */
export async function saveHiggsfieldKey(t: Tenancy, key: { id: string; secret: string } | null): Promise<void> {
  if (key === null) {
    await t.platform.query('DELETE FROM platform.settings WHERE key = $1', [HIGGSFIELD_KEY_ROW]);
    return;
  }
  await t.platform.query(
    `INSERT INTO platform.settings (key, value) VALUES ($1, $2) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = now()`,
    [HIGGSFIELD_KEY_ROW, JSON.stringify(sealPlatformSetting(HIGGSFIELD_KEY_ROW, { id: key.id.trim(), secret: key.secret.trim() }))],
  );
}

/**
 * Server only: Pilotix's Higgsfield key (null: none). Never stopped by a daily limit here: a new picture or video is
 * refused before its credits are taken when the Atelier's day is full (atelierToday), while the checks of videos
 * already asked always go on (the auditor, 24 Dec 2026: a resting key had made a video being made look « failed »).
 */
export async function higgsfieldKey(t: Tenancy): Promise<{ id: string; secret: string } | null> {
  const r = (await t.platform.query<{ value: unknown }>('SELECT value FROM platform.settings WHERE key = $1', [HIGGSFIELD_KEY_ROW]))[0];
  const v = r ? json(r.value) : null;
  const id = String(v?.id || '').trim();
  const secret = String(v?.secret || '').trim();
  return id && secret ? { id, secret } : null;
}

// ---------------------------------------------------------------- the Atelier's own daily limit
/**
 * The most Pilotix's Higgsfield key may spend in one day for Studio photo › Atelier, every shop together (US dollars,
 * Algeria's day; 0 = no limit): its own limit, apart from Pilot AI's (the owner, 24 Dec 2026: « Separate limit for the
 * Atelier », 100 $ a day). Pictures and videos never stop Dellal, and Dellal never stops them.
 */
export const ATELIER_DAY_DEFAULT = 100;
const ATELIER_DAY_MAX = 1000;
const ATELIER_ROW = 'higgsfield';

export async function atelierConfig(t: Tenancy): Promise<{ dayUsd: number }> {
  const r = (await t.platform.query<{ value: unknown }>('SELECT value FROM platform.settings WHERE key = $1', [ATELIER_ROW]))[0];
  const day = Number(r ? json(r.value)?.dayUsd : ATELIER_DAY_DEFAULT);
  return { dayUsd: Number.isFinite(day) ? Math.min(Math.max(day, 0), ATELIER_DAY_MAX) : ATELIER_DAY_DEFAULT };
}

export async function saveAtelierConfig(t: Tenancy, c: { dayUsd: number }): Promise<{ dayUsd: number }> {
  const dayUsd = Math.min(Math.max(Number(c.dayUsd) || 0, 0), ATELIER_DAY_MAX);
  await t.platform.query(
    `INSERT INTO platform.settings (key, value) VALUES ($1, $2) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = now()`,
    [ATELIER_ROW, JSON.stringify({ dayUsd })],
  );
  return { dayUsd };
}

/** What Pilotix's Higgsfield key spent today (Algeria's day) for the Atelier, every shop together, in USD. */
export async function atelierSpentToday(t: Tenancy): Promise<number> {
  const r = await t.platform.query<{ usd: unknown }>(
    `SELECT coalesce(sum(usd), 0) AS usd FROM platform.ai_usage WHERE payer = 'pilotix' AND day = (now() AT TIME ZONE 'Africa/Algiers')::date AND model LIKE 'higgsfield:%'`,
  );
  return Number(r[0]?.usd) || 0;
}

/** Today's Atelier spend against its limit: rest = no new picture or video until midnight (their checks go on). */
export async function atelierToday(t: Tenancy): Promise<{ usd: number; dayUsd: number; rest: boolean }> {
  const [c, usd] = await Promise.all([atelierConfig(t), atelierSpentToday(t)]);
  return { usd, dayUsd: c.dayUsd, rest: c.dayUsd > 0 && usd >= c.dayUsd };
}

/** Server only: Pilotix's OpenAI key. null: none, or Pilot AI is resting (the daily limit). */
export async function openaiKey(t: Tenancy): Promise<string | null> {
  if ((await pilotToday(t)).rest) return null;
  const r = (await t.platform.query<{ value: unknown }>('SELECT value FROM platform.settings WHERE key = $1', [OPENAI_KEY_ROW]))[0];
  return (r && String(json(r.value)?.key || '').trim()) || null;
}
