// Call recording, step 1: the phone check (the owner, 11 Dec 2026: « A and the app check »; shared callrec.ts).
//  - callrec.report: a person's phone, checked in the Pilotix app (Mon profil › Appels): ok / blocked and why / iPhone.
//    Saved in every space where he works (each of his boutiques, his agency), so each of their managers sees it.
//  - callrec.mine: his own phone's last check.
//  - callrec.team: the managers' list (Confirmation › Réglages › « Enregistrement des appels »): the administrators see
//    everyone who calls, a chef d'équipe himself and everyone under him (teamtree.ts), the same people Pilotix already
//    shows him. Never the seller (vendeur): the owner, 11 Dec 2026, « the one who is able to hear the recording only the
//    admin or chef manager or agent manager cuz the seller can not listen to it », then « hide it » for this list too.
//    Not done yet: « En attente ».
//  - callrec.ask: « Demander le test »: a line in the bell (and the phones) of the people asked, only among those, once
//    an hour per person.
// Nothing here carries a phone number or a file name.
//
// Call recording, step 2: the recordings (the owner, 11 Dec 2026: « Okk do step 2 now », then his answers: Cloudflare R2,
// 30 days, an agency's calls only for the agency, sent on any connection).
//  - The Pilotix Android app sends the phone's own recordings of the calls with the agent's own clients (callrec.clients:
//    the numbers of his orders — the ones he confirms, follows or has a SAV ticket for — still in his hands; the app
//    matches them on the phone, so no other call ever leaves it), in pieces (callrec.start / part / finish).
//  - Each recording lives in the space of the person who called, in Pilotix's private R2 bucket (photostore.ts), 30 days.
//    A confirmation agency's agents: in the agency's space (store_id: the seller's store), heard only there.
//  - Who listens: the administrator of the space (every call) and a chef d'équipe (his own and his team's, teamtree.ts);
//    never the seller (vendeur), never the agent himself. Each listen is written down (call_listens); only the
//    administrator reads that list (« Qui a écouté »).
//  - Off until the administrator turns it on (callrec.setOn); a call made before that is never taken. An agency's calls
//    also need the seller's own switch on: his clients are his.
//  - Kept 30 days: the server's hourly job deletes the older ones (callrec.purge), their files leave the bucket.
import {
  CALL_EXTS,
  CALL_MIME,
  CALLERS,
  CALLREC,
  CONF_DONE_BAD,
  FOLLOW_FINAL,
  isShopOwner,
  isSound,
  normalizePhone,
  PHONE_CHECK_LIMITS as L,
  PHONE_CHECK_ORDER,
  PHONE_CHECK_REASONS,
  PHONE_CHECK_STATUSES,
  type CallExt,
  type CallListenRow,
  type CallRecRow,
  type CallRecStart,
  type Language,
  type PhoneCheckRow,
  type Role,
} from '@pilotix/shared';
import { z } from 'zod';
import { Db, iso, num } from '../db';
import { deleteObjects, OBJECT_KEY, presign, putObject } from '../photostore';
import { membershipsOf } from '../platform/accounts';
import { bad, Ctx, forbidden, notFound, proc } from '../rpc';
import { getSetting, setSetting } from '../settings';
import { sellerWork } from './agencywork';
import { ringBell } from './bell';
import { photoStore } from './hdphotos';
import { daysAgo, hiddenPhones, overAtSql, overSql, PHONE_DAYS } from './oldphones';
import { personMail } from './ownerplace';
import { pushOnly } from './push';
import { treeOf } from './teamtree';

/**
 * A short text from the phone: one line, no control characters, cut to its limit (null when empty). A run of 6 digits
 * or more becomes « … »: a phone number never gets in this way (a recorder's folder per contact: « Call/0550123456/ »).
 */
const line = (max: number) =>
  z
    .string()
    .max(max * 2)
    .nullish()
    .transform((s) => {
      const v = (s ?? '').replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\d{6,}/g, '…').replace(/\s+/g, ' ').trim().slice(0, max);
      return v || null;
    });

const Report = z
  .object({
    status: z.enum(PHONE_CHECK_STATUSES),
    reason: z.enum(PHONE_CHECK_REASONS).nullish(),
    brand: line(L.brandMax),
    model: line(L.modelMax),
    os: line(L.osMax),
    // an Android package name (com.samsung.android.dialer): letters, digits, dots and _ only
    dialer: z.string().max(L.dialerMax).regex(/^[A-Za-z0-9._]*$/).nullish(),
    dialerName: line(L.dialerNameMax),
    appBuild: z.number().int().min(0).max(10_000_000).nullish(),
    folder: line(L.folderMax),
    ext: z.string().max(L.extMax).regex(/^[A-Za-z0-9]*$/).nullish(),
  })
  .superRefine((v, c) => {
    // blocked always says why; ok and iPhone never do
    if (v.status === 'blocked' && !v.reason) c.addIssue({ code: 'custom', message: 'reason' });
    if (v.status !== 'blocked' && v.reason) c.addIssue({ code: 'custom', message: 'reason' });
  });

/** Does this person call customers (his own roles, not what they include: a seller is not in the list)? */
const isCaller = (roles: readonly string[]) => roles.some((r) => (CALLERS as readonly string[]).includes(r));

/** The places to save a person's check: this space, then each other space where he works (when the server can reach them). */
async function spacesOf(ctx: Ctx): Promise<{ db: Db; id: number }[]> {
  const here = { db: ctx.db, id: Number(ctx.session.profile.id) };
  if (!ctx.t || !ctx.shop) return [here];
  // (an agency's owner in his own store: his account there carries another e-mail, ownerplace.ts)
  const others = await membershipsOf(ctx.t, personMail(ctx.session.profile.email)).catch(() => []);
  const out = [here];
  for (const m of others) if (m.shopId !== ctx.shop.id) out.push({ db: ctx.t.shop(m.schema), id: m.profileId });
  return out;
}

async function save(db: Db, id: number, v: z.infer<typeof Report>) {
  await db.query(
    `INSERT INTO phone_checks (profile_id, status, reason, brand, model, os, dialer, dialer_name, app_build, folder, ext, checked_at)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11, now())
     ON CONFLICT (profile_id) DO UPDATE SET status = EXCLUDED.status, reason = EXCLUDED.reason, brand = EXCLUDED.brand,
       model = EXCLUDED.model, os = EXCLUDED.os, dialer = EXCLUDED.dialer, dialer_name = EXCLUDED.dialer_name,
       app_build = EXCLUDED.app_build, folder = EXCLUDED.folder, ext = EXCLUDED.ext, checked_at = now()`,
    [id, v.status, v.reason ?? null, v.brand, v.model, v.os, v.dialer || null, v.dialerName, v.appBuild ?? null, v.folder, v.ext || null],
  );
}

const toCheck = (r: any): PhoneCheckRow['check'] =>
  r && r.status
    ? { status: r.status, reason: r.reason ?? null, brand: r.brand ?? null, model: r.model ?? null, os: r.os ?? null, dialerName: r.dialer_name ?? null, at: iso(r.checked_at) }
    : null;

/**
 * The people this person may see in the list: an administrator everyone who calls, a chef d'équipe himself and
 * everyone under him; the space's own people only (an agency's agents are in its own space), active, not archived.
 * Anyone else, the seller (vendeur) too: nobody.
 */
async function visible(ctx: Ctx): Promise<{ id: number; name: string }[]> {
  const scope = await hearScope(ctx);
  if (!scope) return [];
  const rows = await ctx.db.query(
    `SELECT id, name, roles FROM profiles WHERE active AND archived_at IS NULL AND agency_id IS NULL AND NOT ('admin' = ANY(roles)) ORDER BY name, id`,
  );
  return rows
    .filter((r: any) => isCaller(r.roles ?? []) && (scope === 'all' || scope.has(num(r.id))))
    .map((r: any) => ({ id: num(r.id), name: String(r.name ?? '') }));
}

/**
 * Whose phones and calls this person sees in this space: everyone's (its administrator: a store's, an agency's chief),
 * his own and his team's (a chef d'équipe, his whole tree), nobody's (null: anyone else, the seller — vendeur — too:
 * the owner, 11 Dec 2026, « the seller can not listen to it »).
 */
async function hearScope(ctx: Ctx): Promise<'all' | Set<number> | null> {
  const s = ctx.session;
  if (s.isAdmin) return 'all';
  // the seller (vendeur) never, even one who is a chef d'équipe too
  if (isShopOwner(s) || !s.profile.roles.includes('agent_manager')) return null;
  return new Set(treeOf(await getSetting(ctx.db, 'teams'), Number(s.profile.id)));
}

const ASK: Record<Language, { title: string; body: string }> = {
  fr: { title: 'Test d’enregistrement des appels', body: 'Ouvrez Mon profil › Appels dans l’app Pilotix et faites le test (2 minutes).' },
  en: { title: 'Call recording test', body: 'Open My profile › Calls in the Pilotix app and do the test (2 minutes).' },
  ar: { title: 'اختبار تسجيل المكالمات', body: 'افتح ملفي › المكالمات في تطبيق Pilotix وقم بالاختبار (دقيقتان).' },
};

// ------------------------------------------------------------------------------------------------ step 2: the recordings

const Id = z.number().int().positive();
/** the people who call clients: who sends recordings (an administrator passes any role) */
const SENDERS: Role[] = ['confirmation', 'suivi', 'sav'];
const DAY_MS = 86_400_000;
const MIN_MS = 60_000;
/** a piece as base64 (4 characters for 3 bytes) */
const B64_PART = Math.ceil(CALLREC.partBytes / 3) * 4;

const b64Bytes = (b64: string) => Math.floor((b64.length * 3) / 4) - (b64.endsWith('==') ? 2 : b64.endsWith('=') ? 1 : 0);
const B64 = /^[A-Za-z0-9+/]*={0,2}$/;
const fromB64 = (b64: string): Uint8Array =>
  typeof Buffer !== 'undefined' ? new Uint8Array(Buffer.from(b64, 'base64')) : Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
function toB64(u: Uint8Array): string {
  if (typeof Buffer !== 'undefined') return Buffer.from(u).toString('base64');
  let s = '';
  for (let i = 0; i < u.length; i += 0x8000) s += String.fromCharCode(...u.subarray(i, i + 0x8000));
  return btoa(s);
}
const randomName = () => Array.from(globalThis.crypto.getRandomValues(new Uint8Array(12)), (b) => b.toString(16).padStart(2, '0')).join('');
const slugOf = (ctx: Ctx) =>
  String(ctx.shop?.slug ?? 'shop')
    .toLowerCase()
    .replace(/[^a-z0-9-]/g, '')
    .slice(0, 40) || 'shop';
const piecesOf = (bytes: number) => Math.max(1, Math.ceil(bytes / CALLREC.partBytes));
const pieceSize = (bytes: number, n: number) => (n < piecesOf(bytes) - 1 ? CALLREC.partBytes : bytes - CALLREC.partBytes * (piecesOf(bytes) - 1));

/** The switch of a space (Confirmation › Réglages › « Enregistrement des appels »), and since when it is on (ms). */
async function recOn(db: Db): Promise<{ on: boolean; since: number }> {
  const s = await getSetting(db, 'callrec');
  const t = s?.on && s.since ? Date.parse(s.since) : NaN;
  return { on: !!s?.on, since: Number.isFinite(t) ? t : 0 };
}

/**
 * An agency: the sellers whose calls this person may reach — those he works for now (sellerWork: an ended link, or a
 * seller only another chef works for, never). A store: null, its own calls only (12 Dec 2026, the check of the
 * recordings: a chef could reach his team's calls on another seller's orders by asking Pilotix directly).
 */
async function sellersOfMe(ctx: Ctx): Promise<Set<number> | null> {
  if (ctx.shop?.kind !== 'agency') return null;
  return new Set((await sellerWork(ctx)).map((w) => Number(w.L.info.store.id)));
}

/** One place where the person's clients are: his own store (him there), or a seller his agency works for (him there). */
interface Place {
  db: Db;
  me: number;
  /** the seller's store (an agency's person), null in a store */
  storeId: number | null;
  /** calls before this (ms) are never taken: the latest of the switches */
  since: number;
}

/**
 * Where this person's own clients are. In an agency: each seller he works for whose own switch is on too (his clients
 * are the seller's), `only` that one. In a store: the store.
 */
async function placesOf(ctx: Ctx, since: number, only?: number): Promise<Place[]> {
  if (ctx.shop?.kind !== 'agency') return [{ db: ctx.db, me: Number(ctx.session.profile.id), storeId: null, since }];
  const out: Place[] = [];
  for (const w of await sellerWork(ctx, only)) {
    const db = ctx.t!.shop(w.L.storeSchema);
    const theirs = await recOn(db).catch(() => ({ on: false, since: 0 }));
    if (!theirs.on) continue;
    out.push({ db, me: w.profileId, storeId: Number(w.L.info.store.id), since: Math.max(since, theirs.since) });
  }
  return out;
}

/** An order of the person: the ones he confirms or follows, or has a SAV ticket for, whose customer he may still call. */
interface Mine {
  id: number;
  ref: string;
  createdAt: number;
  /** still going (or its SAV ticket open) */
  open: boolean;
  phones: string[];
}

/**
 * His orders in one place: came in the last 60 days, and whose customer's number he still sees (oldphones.ts: not over
 * for more than 3 days, or a SAV ticket still open) — the same clients as his lists. `orderId`: that one only.
 */
async function mineIn(ctx: Ctx, p: Place, orderId?: number): Promise<Mine[]> {
  const one = orderId ? ' AND o.id = $7' : '';
  const rows = await p.db.query(
    `SELECT o.id, o.ref, o.created_at, o.phone, o.phone2, NULL::text AS kphone,
            (NOT (o.conf_status = ANY($4::text[])) AND (o.follow_status IS NULL OR NOT (o.follow_status = ANY($5::text[])))) AS open
       FROM orders o
      WHERE (o.agent_id = $1 OR o.follow_agent_id = $1) AND o.created_at >= $2::timestamptz
        AND NOT (${overSql('o')} AND ${overAtSql('o')} <= $3::timestamptz)${one}
     UNION ALL
     SELECT o.id, o.ref, o.created_at, o.phone, o.phone2, k.phone AS kphone, (k.status IN ('open', 'progress')) AS open
       FROM complaints k JOIN orders o ON o.id = k.order_id
      WHERE k.assigned_to = $1 AND k.created_at >= $2::timestamptz
        AND (k.status IN ('open', 'progress') OR (k.status = 'resolved' AND k.satisfaction IS NULL AND k.sat_tries < 3 AND k.resolved_at >= $6::timestamptz))${one}`,
    [p.me, daysAgo(ctx, CALLREC.clientDays), daysAgo(ctx, PHONE_DAYS), CONF_DONE_BAD, FOLLOW_FINAL, daysAgo(ctx, 30), ...(orderId ? [orderId] : [])],
  );
  const byId = new Map<number, Mine>();
  for (const r of rows as any[]) {
    const id = num(r.id);
    const m = byId.get(id) ?? { id, ref: String(r.ref ?? ''), createdAt: new Date(r.created_at).getTime(), open: false, phones: [] };
    m.open ||= !!r.open;
    for (const x of [r.phone, r.phone2, r.kphone]) {
      const n = x ? normalizePhone(String(x)) : null;
      if (n && !m.phones.includes(n)) m.phones.push(n);
    }
    byId.set(id, m);
  }
  const out = [...byId.values()];
  // the last word: a number the old-phones rule hides now is nobody's client any more (oldphones.ts)
  const hidden = await hiddenPhones({ ...ctx, db: p.db }, [...new Set(out.flatMap((m) => m.phones))]);
  if (hidden.size) for (const m of out) m.phones = m.phones.filter((n) => !hidden.has(n));
  return out.filter((m) => m.phones.length);
}

type Pick = { place: Place; order: Mine };

/**
 * The order a call with this number is about, among the person's own clients: the one whose call button he pressed just
 * before it (15 minutes before to 2 minutes after its start), else his newest order still going, else his newest one.
 * A client calling back goes the same way (no button pressed).
 */
async function orderOfCall(ctx: Ctx, places: Place[], phone: string, at: number, dir: 'out' | 'in'): Promise<Pick | null> {
  const picks: Pick[] = [];
  for (const place of places) {
    if (at < place.since) continue;
    // never a call made before the order came (a friend who orders two days later)
    for (const order of await mineIn(ctx, place)) if (order.phones.includes(phone) && at >= order.createdAt - 2 * MIN_MS) picks.push({ place, order });
  }
  if (!picks.length) return null;
  if (dir === 'out') {
    let best: Pick | null = null;
    let gap = Infinity;
    for (const place of places) {
      const ids = picks.filter((x) => x.place === place).map((x) => x.order.id);
      if (!ids.length) continue;
      const taps = await place.db.query(
        `SELECT order_id, at FROM order_events WHERE kind = 'call' AND user_id = $1 AND order_id = ANY($2::bigint[]) AND at BETWEEN $3::timestamptz AND $4::timestamptz`,
        [place.me, ids, iso(at - CALLREC.tapBeforeMin * MIN_MS), iso(at + CALLREC.tapAfterMin * MIN_MS)],
      );
      for (const e of taps as any[]) {
        const g = Math.abs(new Date(e.at).getTime() - at);
        if (g < gap) {
          gap = g;
          best = picks.find((x) => x.place === place && x.order.id === num(e.order_id)) ?? best;
        }
      }
    }
    if (best) return best;
  }
  return [...picks].sort((a, b) => Number(b.order.open) - Number(a.order.open) || b.order.createdAt - a.order.createdAt || b.order.id - a.order.id)[0];
}

/** The pieces of a recording already here. */
const piecesHere = async (db: Db, id: number) => (await db.query('SELECT n FROM call_recording_parts WHERE recording_id = $1 ORDER BY n', [id])).map((r: any) => num(r.n));

/** A recording of this person still arriving (or already kept), by its id. */
async function myRec(ctx: Ctx, id: number): Promise<{ id: number; bytes: number; ext: CallExt; status: string; started: number }> {
  const r = (await ctx.db.query('SELECT id, bytes, ext, status, started_at FROM call_recordings WHERE id = $1 AND profile_id = $2', [id, Number(ctx.session.profile.id)]))[0];
  if (!r) throw notFound('Enregistrement inconnu');
  return { id: num(r.id), bytes: num(r.bytes), ext: r.ext as CallExt, status: String(r.status), started: new Date(r.started_at).getTime() };
}

/** Where the recordings go: Pilotix's bucket (a server whose bucket is not set refuses them), or the preview's database. */
async function recStore(ctx: Ctx) {
  const s = await photoStore(ctx);
  // the server's own problem (an error 500, not a refusal): the app sends again later, nothing is left
  if (s.kind === 'off') throw new Error('Le stockage des enregistrements n’est pas encore activé sur ce serveur : Pilotix doit d’abord le configurer (Plateforme › Santé › Stockage des photos).');
  return s;
}

/**
 * The whole recording, checked, goes to the bucket (or stays here in the preview); its pieces are removed. Its name in
 * the bucket is written here first: a server stopped right after the file reached the bucket leaves it named, so the
 * hourly purge still finds it; sent again (or twice at once), the same name, the same file — never one left behind.
 */
async function keep(ctx: Ctx, r: { id: number; ext: CallExt; started: number }, bytes: Uint8Array): Promise<void> {
  if (!isSound(bytes)) {
    await ctx.db.query('DELETE FROM call_recordings WHERE id = $1', [r.id]);
    throw bad('Ce fichier n’est pas un enregistrement d’appel.');
  }
  const s = await recStore(ctx);
  if (s.kind === 'r2') {
    const month = new Date(r.started).toISOString().slice(0, 7);
    const fresh = `callrec/${slugOf(ctx)}/${month}/${r.id}-${randomName()}.${r.ext}`;
    if (!OBJECT_KEY.test(fresh)) throw bad('Nom d’enregistrement invalide');
    const named = await ctx.db.query(`UPDATE call_recordings SET store = 'r2', key = coalesce(key, $2) WHERE id = $1 AND status = 'uploading' RETURNING key`, [r.id, fresh]);
    // already kept (the same call finished twice at once): nothing to do
    if (!named.length) return;
    const key = String(named[0].key);
    try {
      await putObject(s.conf, key, bytes, CALL_MIME[r.ext]);
    } catch (e: any) {
      // the bucket did not answer: the server's problem (500), the app sends it again later
      throw new Error(`L’enregistrement n’a pas pu être gardé : ${String(e?.message ?? e).slice(0, 200)}`);
    }
    await ctx.db.query(`UPDATE call_recordings SET status = 'ready', data = NULL WHERE id = $1 AND status = 'uploading'`, [r.id]);
  } else if (!(await ctx.db.query(`UPDATE call_recordings SET status = 'ready', store = 'local', key = NULL, data = $2 WHERE id = $1 AND status = 'uploading' RETURNING id`, [r.id, toB64(bytes)])).length) return;
  await ctx.db.query('DELETE FROM call_recording_parts WHERE recording_id = $1', [r.id]);
}

/** One run of the purge takes the bucket's files for this long at most (ms): the next hour goes on. */
const PURGE_MS = 120_000;

/**
 * Recordings older than 30 days (and sends stuck for 2 days) leave the bucket and Pilotix; the listens after a year.
 * What is not in the bucket (the preview's, a send that never reached it, its pieces with it) goes at once, the bucket
 * answering or not. The bucket's files 200 at a time, in no fixed order (one the bucket keeps refusing never holds up
 * the others), until none is due or 2 minutes went by: a busy day's files never pile up past their 30 days (12 Dec 2026,
 * the check of the recordings).
 */
export async function purgeRecordings(ctx: Ctx): Promise<{ removed: number; left: number }> {
  const old = daysAgo(ctx, CALLREC.keepDays);
  const stuck = daysAgo(ctx, 2);
  const due = `(started_at < $1::timestamptz OR (status = 'uploading' AND created_at < $2::timestamptz))`;
  const inBucket = `coalesce(store, '') = 'r2' AND key IS NOT NULL`;
  const here = await ctx.db.query(`DELETE FROM call_recordings WHERE ${due} AND NOT (${inBucket}) RETURNING id`, [old, stuck]);
  const t0 = Date.now();
  let removed = here.length;
  let left = 0;
  let s: Awaited<ReturnType<typeof photoStore>> | null = null;
  for (;;) {
    const rows = (await ctx.db.query(`SELECT id, key FROM call_recordings WHERE ${due} AND ${inBucket} ORDER BY random() LIMIT 200`, [old, stuck])) as any[];
    left = rows.length;
    if (!rows.length) break;
    s ??= await photoStore(ctx);
    // no bucket here now: they stay listed, the next run tries again
    if (s.kind !== 'r2') break;
    // one at a time; the bucket failing 3 times in a row: the next hour goes on (a file it did not take away stays listed)
    const gone: number[] = [];
    let fails = 0;
    for (const r of rows) {
      if ((await deleteObjects(s.conf, [String(r.key)]).catch(() => [] as string[])).length) {
        gone.push(num(r.id));
        fails = 0;
      } else if (++fails >= 3) break;
    }
    if (gone.length) await ctx.db.query('DELETE FROM call_recordings WHERE id = ANY($1::bigint[])', [gone]);
    removed += gone.length;
    left = rows.length - gone.length;
    if (gone.length < rows.length || Date.now() - t0 > PURGE_MS) break;
  }
  await ctx.db.query('DELETE FROM call_listens WHERE at < $1::timestamptz', [daysAgo(ctx, CALLREC.listensKeepDays)]);
  return { removed, left };
}

const Start = z
  .object({
    /** the Android app: the number of the call (the phone's calls list) */
    phone: z.string().max(40).optional(),
    /** added by hand on an order (an iPhone, a computer): that order */
    orderId: Id.optional(),
    /** an agency's person: the seller's store of that order */
    sellerId: Id.optional(),
    /** the call's start (ms), its length, who called whom */
    at: z.number().int().positive(),
    seconds: z.number().int().min(0).max(6 * 3600),
    dir: z.enum(['out', 'in']),
    ext: z.enum(CALL_EXTS),
    bytes: z.number().int().min(1).max(CALLREC.maxBytes),
    source: z.enum(['android', 'upload']),
    /** the whole file, base64, when it fits in one piece */
    data: z.string().max(B64_PART + 4).optional(),
    /** how far the phone's clock is from Pilotix's (ms, Pilotix's minus the phone's), as the app measured it */
    skew: z.number().int().min(-30 * DAY_MS).max(30 * DAY_MS).optional(),
  })
  .superRefine((v, c) => {
    if (!v.phone === !v.orderId) c.addIssue({ code: 'custom', message: 'phone or orderId' });
    if (v.data !== undefined && v.bytes > CALLREC.partBytes) c.addIssue({ code: 'custom', message: 'data' });
  });

export const callrecProcs = {
  /** My phone's check, from the Pilotix app: saved in every space where I work (the list shows only the people who call). */
  'callrec.report': proc(['confirmation', 'suivi', 'sav'], Report, async (ctx, i) => {
    const spaces = await spacesOf(ctx);
    let saved = 0;
    for (const [k, sp] of spaces.entries()) {
      // this space always; another space that refuses (closed, being moved) never stops the others
      if (k === 0) await save(sp.db, sp.id, i);
      else if (!(await save(sp.db, sp.id, i).then(() => true, () => false))) continue;
      saved++;
    }
    return { ok: true, spaces: saved };
  }),

  /** My phone's last check here (null: not done). */
  'callrec.mine': proc(['confirmation', 'suivi', 'sav'], z.object({}), async (ctx) => {
    const r = (await ctx.db.query('SELECT * FROM phone_checks WHERE profile_id = $1', [Number(ctx.session.profile.id)]))[0];
    return { check: toCheck(r) };
  }),

  /** The managers' list: each person they see, with his phone's last check (null: « En attente »), the problems first. */
  'callrec.team': proc(['agent_manager'], z.object({}), async (ctx): Promise<{ rows: PhoneCheckRow[] }> => {
    const people = await visible(ctx);
    if (!people.length) return { rows: [] };
    const checks = new Map<number, any>();
    for (const r of await ctx.db.query('SELECT * FROM phone_checks WHERE profile_id = ANY($1)', [people.map((p) => p.id)])) checks.set(num(r.profile_id), r);
    const rows = people.map((p) => ({ id: p.id, name: p.name, check: toCheck(checks.get(p.id)) }));
    const rank = (r: PhoneCheckRow) => PHONE_CHECK_ORDER[r.check?.status ?? 'pending'];
    rows.sort((a, b) => rank(a) - rank(b) || a.name.localeCompare(b.name, 'fr') || a.id - b.id);
    return { rows };
  }),

  /** « Demander le test »: a line in the bell of each person asked (and his phone), only among the people this manager sees. */
  'callrec.ask': proc(['agent_manager'], z.object({ ids: z.array(z.number().int().positive()).min(1).max(L.askMax) }), async (ctx, i) => {
    const mine = new Set((await visible(ctx)).map((p) => p.id));
    const ids = [...new Set(i.ids)];
    if (ids.some((id) => !mine.has(id))) throw bad('Personne hors de votre équipe');
    // once an hour per person: asking again before rings nobody twice (the bell's line and the phone)
    const recent = new Set(
      (await ctx.db.query(`SELECT DISTINCT profile_id FROM inbox WHERE tag = 'callrec-ask' AND profile_id = ANY($1) AND created_at > now() - interval '1 hour'`, [ids])).map((r: any) => num(r.profile_id)),
    );
    const fresh = ids.filter((id) => !recent.has(id));
    const rung = fresh.length ? await ringBell(ctx, fresh, (lang) => ({ kind: 'info', ...ASK[lang], url: '#/profil/appels' }), { tag: 'callrec-ask' }) : [];
    for (const r of rung) await pushOnly(ctx, [r.id], { title: r.line.title, body: r.line.body, url: r.line.url, tag: 'callrec-ask' }).catch(() => 0);
    return { asked: rung.length, already: ids.length - fresh.length };
  }),
  // ---------------------------------------------------------------------------------------------- step 2: recordings

  /**
   * The Android app: is recording on here, since when, and the numbers of my own clients (it keeps only the calls with
   * them, on the phone itself). An agency's person: his clients at each seller whose own switch is on.
   */
  'callrec.clients': proc(SENDERS, z.object({}), async (ctx) => {
    const here = await recOn(ctx.db);
    // only the people who call clients by their own roles: never the seller (vendeur) by the roles his includes
    // now: Pilotix's clock (ms), for the app to see how far the phone's is (a phone set minutes ahead or behind)
    if (!here.on || !isCaller(ctx.session.profile.roles)) return { on: false, since: null as string | null, phones: [] as string[], now: ctx.now() };
    const phones = new Set<string>();
    for (const p of await placesOf(ctx, here.since)) for (const m of await mineIn(ctx, p)) for (const n of m.phones) phones.add(n);
    return { on: true, since: here.since ? iso(here.since) : null, phones: [...phones].sort(), now: ctx.now() };
  }),

  /**
   * A call's recording starts its way: its order is found (my own client — the call button I pressed just before, else
   * the newest order still going), and the file comes whole (`data`) or in pieces (callrec.part, then callrec.finish).
   * Sent again after a cut: the same call answers what it already has.
   */
  'callrec.start': proc(SENDERS, Start, async (ctx, i): Promise<CallRecStart> => {
    const skip = (why: NonNullable<CallRecStart['skip']>): CallRecStart => ({ id: null, done: false, have: [], skip: why });
    if (ctx.server && ctx.shop?.demo) throw bad('Pas dans la boutique démo');
    const here = await recOn(ctx.db);
    if (!here.on) return skip('off');
    if (!isCaller(ctx.session.profile.roles)) throw forbidden('Réservé aux personnes qui appellent les clients');
    const now = ctx.now();
    // a phone whose clock is minutes off (12 Dec 2026): its calls keep their real time; the phone's own time of the call
    // (phone_at) still names it, so the same call sent again is found again
    const phoneAt = i.at;
    const at = i.skew !== undefined && Math.abs(i.skew) > CALLREC.clockSlackMs ? i.at + i.skew : i.at;
    if (at > now + 5 * MIN_MS || at < now - 7 * DAY_MS) return skip('old');
    if (at < here.since) return skip('before');
    const me = Number(ctx.session.profile.id);
    let bytes: Uint8Array | null = null;
    if (i.data !== undefined) {
      const data = i.data.replace(/\s+/g, '');
      if (!B64.test(data) || b64Bytes(data) !== i.bytes) throw bad('Fichier abîmé : il sera renvoyé');
      bytes = fromB64(data);
    }
    const had = (
      await ctx.db.query(
        `SELECT id, status, bytes FROM call_recordings WHERE profile_id = $1 AND (phone_at = $2::timestamptz OR (phone_at IS NULL AND started_at = $2::timestamptz))`,
        [me, iso(phoneAt)],
      )
    )[0];
    if (had) {
      const id = num(had.id);
      if (had.status === 'ready') return { id, done: true, have: [], skip: null };
      // the same call sent again with another size (the phone's list was wrong): it starts over
      if (num(had.bytes) !== i.bytes) {
        const day = (await ctx.db.query(`SELECT coalesce(sum(bytes), 0)::bigint AS b FROM call_recordings WHERE profile_id = $1 AND created_at >= $2::timestamptz`, [me, iso(now - DAY_MS)]))[0];
        if (num(day?.b) - num(had.bytes) + i.bytes > CALLREC.bytesPerDay) throw bad(`${Math.round(CALLREC.bytesPerDay / 1_000_000)} Mo d’enregistrements par jour au plus`);
        await ctx.db.query(`UPDATE call_recordings SET bytes = $2, ext = $3 WHERE id = $1 AND status = 'uploading'`, [id, i.bytes, i.ext]);
        await ctx.db.query('DELETE FROM call_recording_parts WHERE recording_id = $1', [id]);
      }
      // sent again whole (the first time was cut before it was kept): kept now
      if (bytes) {
        await keep(ctx, { id, ext: i.ext, started: at }, bytes);
        return { id, done: true, have: [], skip: null };
      }
      return { id, done: false, have: await piecesHere(ctx.db, id), skip: null };
    }
    if (ctx.shop?.kind === 'agency' && i.orderId && !i.sellerId) throw bad('Choisissez le vendeur de cette commande');
    const places = await placesOf(ctx, here.since, i.orderId ? i.sellerId : undefined);
    let pick: Pick | null = null;
    if (i.phone) {
      const phone = normalizePhone(i.phone);
      if (phone) pick = await orderOfCall(ctx, places, phone, at, i.dir);
    } else {
      for (const place of places) {
        if (at < place.since) continue;
        const order = (await mineIn(ctx, place, i.orderId))[0];
        if (order && at >= order.createdAt - 2 * MIN_MS) pick = { place, order };
      }
    }
    if (!pick) return skip('notClient');
    await recStore(ctx);
    // a day's limits per person (500 calls, 400 MB), the ones still arriving counted
    const today = (await ctx.db.query(`SELECT count(*)::int AS n, coalesce(sum(bytes), 0)::bigint AS b FROM call_recordings WHERE profile_id = $1 AND created_at >= $2::timestamptz`, [me, iso(now - DAY_MS)]))[0];
    if (num(today?.n) >= CALLREC.perDay) throw bad(`${CALLREC.perDay} enregistrements par jour au plus`);
    if (num(today?.b) + i.bytes > CALLREC.bytesPerDay) throw bad(`${Math.round(CALLREC.bytesPerDay / 1_000_000)} Mo d’enregistrements par jour au plus`);
    const row = (await ctx.db.query(
      `INSERT INTO call_recordings (profile_id, store_id, order_id, order_ref, direction, started_at, phone_at, seconds, bytes, ext, source)
       VALUES ($1, $2, $3, $4, $5, $6::timestamptz, $7::timestamptz, $8, $9, $10, $11) RETURNING id`,
      [me, pick.place.storeId, pick.order.id, pick.order.ref, i.dir, iso(at), iso(phoneAt), i.seconds, i.bytes, i.ext, i.source],
    ))[0];
    const id = num(row.id);
    if (bytes) {
      await keep(ctx, { id, ext: i.ext, started: at }, bytes);
      return { id, done: true, have: [], skip: null };
    }
    return { id, done: false, have: [], skip: null };
  }),

  /** One piece of a long recording (2 MB, base64), in any order; one already here is fine. */
  'callrec.part': proc(SENDERS, z.object({ id: Id, n: z.number().int().min(0).max(99), data: z.string().min(4).max(B64_PART + 4) }), async (ctx, i) => {
    const r = await myRec(ctx, i.id);
    if (r.status === 'ready') return { have: [] as number[], done: true };
    if (i.n >= piecesOf(r.bytes)) throw bad('Morceau inconnu');
    const data = i.data.replace(/\s+/g, '');
    if (!B64.test(data) || b64Bytes(data) !== pieceSize(r.bytes, i.n)) throw bad('Morceau abîmé : il sera renvoyé');
    await ctx.db.query('INSERT INTO call_recording_parts (recording_id, n, data) VALUES ($1, $2, $3) ON CONFLICT (recording_id, n) DO UPDATE SET data = EXCLUDED.data', [r.id, i.n, data]);
    return { have: await piecesHere(ctx.db, r.id), done: false };
  }),

  /** Every piece is here: the recording is put together, checked and kept. */
  'callrec.finish': proc(SENDERS, z.object({ id: Id }), async (ctx, i) => {
    const r = await myRec(ctx, i.id);
    if (r.status === 'ready') return { done: true };
    const parts = (await ctx.db.query('SELECT n, data FROM call_recording_parts WHERE recording_id = $1 ORDER BY n', [r.id])) as any[];
    if (parts.length !== piecesOf(r.bytes) || parts.some((p, k) => num(p.n) !== k)) throw bad('Des morceaux manquent : ils seront renvoyés');
    const bytes = new Uint8Array(r.bytes);
    let at = 0;
    for (const p of parts) {
      const b = fromB64(String(p.data));
      if (at + b.length > r.bytes) throw bad('Morceaux abîmés : ils seront renvoyés');
      bytes.set(b, at);
      at += b.length;
    }
    if (at !== r.bytes) throw bad('Morceaux abîmés : ils seront renvoyés');
    await keep(ctx, r, bytes);
    return { done: true };
  }),

  /**
   * The recordings of an order's calls, for the people who listen: the administrator every one, a chef d'équipe his
   * team's (and his own). An agency: the calls of its people on that seller's order (`sellerId`), only in its space.
   */
  'callrec.forOrder': proc(['agent_manager'], z.object({ orderId: Id, sellerId: Id.optional() }), async (ctx, i): Promise<{ rows: CallRecRow[] }> => {
    const scope = await hearScope(ctx);
    if (!scope) return { rows: [] };
    const agency = ctx.shop?.kind === 'agency';
    if (agency && !i.sellerId) throw bad('Choisissez le vendeur de cette commande');
    // an agency: only a seller this person works for now
    if (agency && !(await sellersOfMe(ctx))!.has(i.sellerId!)) return { rows: [] };
    const rows = (await ctx.db.query(
      `SELECT r.id, r.profile_id, r.direction, r.started_at, r.seconds, r.source, r.ext, p.name
         FROM call_recordings r LEFT JOIN profiles p ON p.id = r.profile_id
        WHERE r.order_id = $1 AND r.store_id IS NOT DISTINCT FROM $2::integer AND r.status = 'ready' AND r.started_at >= $3::timestamptz
        ORDER BY r.started_at DESC, r.id DESC LIMIT 100`,
      [i.orderId, agency ? i.sellerId : null, daysAgo(ctx, CALLREC.keepDays)],
    )) as any[];
    return {
      rows: rows
        .filter((r) => scope === 'all' || scope.has(num(r.profile_id)))
        .map((r) => ({
          id: num(r.id),
          agent: String(r.name ?? ''),
          dir: r.direction === 'in' ? 'in' : 'out',
          at: iso(r.started_at),
          seconds: num(r.seconds),
          source: r.source === 'upload' ? 'upload' : 'android',
          ext: (CALL_EXTS as readonly string[]).includes(r.ext) ? (r.ext as CallExt) : 'm4a',
        })),
    };
  }),

  /** Listen to one call: a link for 15 minutes (the bucket; the preview: the file itself). Written down: who, when. */
  'callrec.listen': proc(['agent_manager'], z.object({ id: Id }), async (ctx, i) => {
    const scope = await hearScope(ctx);
    if (!scope) throw forbidden();
    const r = (await ctx.db.query(`SELECT * FROM call_recordings WHERE id = $1 AND status = 'ready' AND started_at >= $2::timestamptz`, [i.id, daysAgo(ctx, CALLREC.keepDays)]))[0];
    if (!r || (scope !== 'all' && !scope.has(num(r.profile_id)))) throw notFound('Enregistrement introuvable');
    // an agency: only the calls on the orders of a seller this person works for now
    const sellers = await sellersOfMe(ctx);
    if (sellers && !(r.store_id != null && sellers.has(num(r.store_id)))) throw notFound('Enregistrement introuvable');
    const ext = (CALL_EXTS as readonly string[]).includes(r.ext) ? (r.ext as CallExt) : 'm4a';
    let url: string;
    if (r.store === 'r2' && r.key) {
      const s = await photoStore(ctx);
      if (s.kind !== 'r2') throw bad('Le stockage des enregistrements ne répond pas : réessayez');
      url = await presign(s.conf, 'GET', String(r.key), CALLREC.listenSeconds, new Date(ctx.now()));
    } else if (r.store === 'local' && r.data) url = `data:${CALL_MIME[ext]};base64,${String(r.data)}`;
    else throw notFound('Enregistrement introuvable');
    await ctx.db.query(
      `INSERT INTO call_listens (recording_id, profile_id, agent_id, store_id, order_id, order_ref, call_at) VALUES ($1, $2, $3, $4, $5, $6, $7)`,
      [num(r.id), Number(ctx.session.profile.id), num(r.profile_id), r.store_id ?? null, num(r.order_id), String(r.order_ref ?? ''), r.started_at],
    );
    return { url, mime: CALL_MIME[ext], ext };
  }),

  /** « Qui a écouté » (the administrator only): the last listens, newest first. */
  'callrec.listens': proc([], z.object({}), async (ctx): Promise<{ rows: CallListenRow[] }> => {
    const rows = (await ctx.db.query(
      `SELECT l.at, l.order_ref, l.call_at, w.name AS who, a.name AS agent
         FROM call_listens l LEFT JOIN profiles w ON w.id = l.profile_id LEFT JOIN profiles a ON a.id = l.agent_id
        ORDER BY l.at DESC, l.id DESC LIMIT 200`,
    )) as any[];
    return { rows: rows.map((r) => ({ at: iso(r.at), who: String(r.who ?? ''), agent: String(r.agent ?? ''), orderRef: String(r.order_ref ?? ''), callAt: iso(r.call_at) })) };
  }),

  /** The card of Confirmation › Réglages: on or off since when, where the files go, how many are kept (what I may hear). */
  'callrec.state': proc(['agent_manager'], z.object({}), async (ctx) => {
    const scope = await hearScope(ctx);
    const st = await recOn(ctx.db);
    const s = await photoStore(ctx);
    const ids = scope instanceof Set ? [...scope] : null;
    const sellers = scope ? await sellersOfMe(ctx) : null;
    const where = ["status = 'ready'", 'started_at >= $1::timestamptz'];
    const args: unknown[] = [daysAgo(ctx, CALLREC.keepDays)];
    if (ids) where.push(`profile_id = ANY($${args.push(ids)}::bigint[])`);
    if (sellers) where.push(`store_id = ANY($${args.push([...sellers])}::integer[])`);
    const kept = scope ? num((await ctx.db.query(`SELECT count(*)::int AS n FROM call_recordings WHERE ${where.join(' AND ')}`, args))[0]?.n) : 0;
    return { on: st.on, since: st.on && st.since ? iso(st.since) : null, storage: s.kind, kept, keepDays: CALLREC.keepDays, admin: ctx.session.isAdmin };
  }),

  /** On or off (the administrator only). Turned on: from now — a call made before is never taken. */
  'callrec.setOn': proc([], z.object({ on: z.boolean() }), async (ctx, i) => {
    if (i.on && (await photoStore(ctx)).kind === 'off') throw bad('Le stockage des enregistrements n’est pas encore activé sur ce serveur : Pilotix doit d’abord le configurer.');
    const cur = await getSetting(ctx.db, 'callrec');
    const since = i.on ? (cur?.on && cur.since ? cur.since : new Date(ctx.now()).toISOString()) : null;
    await setSetting(ctx.db, 'callrec', { on: i.on, since }, Number(ctx.session.profile.id));
    return { on: i.on, since };
  }),

  /** The server's hourly job (and the administrator): the recordings older than 30 days are deleted. */
  'callrec.purge': proc([], z.object({}), async (ctx) => purgeRecordings(ctx)),
};
