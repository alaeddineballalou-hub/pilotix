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
import { CALLERS, PHONE_CHECK_LIMITS as L, PHONE_CHECK_ORDER, PHONE_CHECK_REASONS, PHONE_CHECK_STATUSES, type Language, type PhoneCheckRow } from '@pilotix/shared';
import { z } from 'zod';
import { Db, iso, num } from '../db';
import { membershipsOf } from '../platform/accounts';
import { bad, Ctx, proc } from '../rpc';
import { getSetting } from '../settings';
import { ringBell } from './bell';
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
  const others = await membershipsOf(ctx.t, ctx.session.profile.email).catch(() => []);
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
  const s = ctx.session;
  // the administrators (a store's, an agency's chief): everyone; the seller (vendeur) alone: nobody (11 Dec 2026)
  const all = s.isAdmin;
  const chef = !all && s.profile.roles.includes('agent_manager');
  if (!all && !chef) return [];
  const rows = await ctx.db.query(
    `SELECT id, name, roles FROM profiles WHERE active AND archived_at IS NULL AND agency_id IS NULL AND NOT ('admin' = ANY(roles)) ORDER BY name, id`,
  );
  const tree = chef ? new Set(treeOf(await getSetting(ctx.db, 'teams'), Number(s.profile.id))) : null;
  return rows
    .filter((r: any) => isCaller(r.roles ?? []) && (!tree || tree.has(num(r.id))))
    .map((r: any) => ({ id: num(r.id), name: String(r.name ?? '') }));
}

const ASK: Record<Language, { title: string; body: string }> = {
  fr: { title: 'Test d’enregistrement des appels', body: 'Ouvrez Mon profil › Appels dans l’app Pilotix et faites le test (2 minutes).' },
  en: { title: 'Call recording test', body: 'Open My profile › Calls in the Pilotix app and do the test (2 minutes).' },
  ar: { title: 'اختبار تسجيل المكالمات', body: 'افتح ملفي › المكالمات في تطبيق Pilotix وقم بالاختبار (دقيقتان).' },
};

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
};
