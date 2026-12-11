// Landing pages, the parts other modules call (orders.ts for the menu counts and the Meta Purchase of a confirmed or
// delivered order, catalog.ts for the page made with a new product). Imports no other module of ./modules: no cycle.
import { CONF_DONE_BAD, isAbandonedCheckout, isAppPage, LANDING_DEFAULT_COLOR, landingSlug, CONF_CONFIRMED, FOLLOW_DELIVERED } from '@pilotix/shared';
import { Db, num } from '../db';
import { bad, notFound } from '../rpc';
import { getSetting, SettingsMap } from '../settings';
import { pixelsOf } from './pixels';
import { WORKED_ON } from './readiness';

export type LandingSettings = SettingsMap['landing'];
/** The shop's landing settings. « À la livraison » left on 1 Dec 2026: a shop saved with it reads « À la confirmation ». */
export async function landingSettings(db: Db): Promise<LandingSettings> {
  const s = await getSetting(db, 'landing');
  return (s.purchaseAt as string) === 'delivered' ? { ...s, purchaseAt: 'confirmed' } : s;
}

/** A lead is abandoned when nothing moved on its form for this long and the number did not order since. */
/** first parts of an address that belong to the app or its server: never a store's name */
export const STORE_RESERVED = ['api', 'live', 'assets', 'lp', 's', 'app', 'admin', 'www', 'static', 'img'];
/** A landing page or a group named like a page of the app (site/<boutique>/commandes is the app's « Commandes »). */
export const APP_WORD = 'Ce nom est celui d’une page de Pilotix (commandes, produits, suivi…) : choisissez-en un autre';
/** The store's part of the pages' public address (site/<store>/<page>): the one chosen in Réglages, else the shop's name. */
export async function landingStore(db: Db, s?: LandingSettings): Promise<string> {
  const chosen = String((s ?? (await landingSettings(db))).storeSlug ?? '').trim();
  if (chosen) return chosen;
  const made = landingSlug(String((await getSetting(db, 'shop')).name ?? '')).slice(0, 40).replace(/-+$/, '');
  return made === 'produit' || made.length < 2 || STORE_RESERVED.includes(made) ? 'boutique' : made;
}

/**
 * When an order of a landing page counts as Meta's Purchase (1 Dec 2026): « à la commande » or « à la confirmation »
 * (« à la livraison » is gone: the delivered parcel is its own « Delivered » event). Réglages › Pixel Meta holds the
 * shop's choice; a page may have its own (Landing pages › a page, like « Où vit cette page »): 'default' = the shop's.
 */
export const PURCHASE_AT = ['default', 'order', 'confirmed'] as const;
export type PagePurchaseAt = (typeof PURCHASE_AT)[number];
export const readPurchaseAt = (v: unknown): PagePurchaseAt => (v === 'order' || v === 'confirmed' ? v : 'default');
/** what the column landing_pages.purchase_at holds for a choice (NULL: as the shop chose) */
export const purchaseAtDb = (v: PagePurchaseAt): 'order' | 'confirmed' | null => (v === 'default' ? null : v);
/** the moment of a page: its own, else the shop's */
export function purchaseMoment(s: Pick<LandingSettings, 'purchaseAt'>, page: unknown): 'order' | 'confirmed' {
  const own = readPurchaseAt(page);
  return own === 'default' ? s.purchaseAt : own;
}
/** the moment of the page of this order (landing_id) */
export async function purchaseMomentOf(db: Db, s: Pick<LandingSettings, 'purchaseAt'>, landingId: unknown): Promise<'order' | 'confirmed'> {
  const page = landingId ? (await db.query('SELECT purchase_at FROM landing_pages WHERE id = $1', [landingId]))[0]?.purchase_at : null;
  return purchaseMoment(s, page);
}

/**
 * Abandoned orders and Meta (1 Dec 2026): does an order made from an abandoned form (the customer left his number
 * without sending it, `isAbandonedCheckout`) count as a Purchase? Réglages › Pixel Meta holds the shop's choice (the
 * switch in the chosen card, on by default); a page may have its own (Landing pages › a page › « Commandes abandonnées
 * et Meta »): 'default' = as the shop chose.
 */
export const ABANDONED_PURCHASE = ['default', 'count', 'skip'] as const;
export type AbandonedPurchase = (typeof ABANDONED_PURCHASE)[number];
export const readAbandonedPurchase = (v: unknown): AbandonedPurchase => (v === 'count' || v === 'skip' ? v : 'default');
/** what the column landing_pages.abandoned_purchase holds for a choice (NULL: as the shop chose) */
export const abandonedPurchaseDb = (v: AbandonedPurchase): 'count' | 'skip' | null => (v === 'default' ? null : v);
export function abandonedCounts(s: Pick<LandingSettings, 'abandonedPurchase'>, page: unknown): boolean {
  const own = readAbandonedPurchase(page);
  return own === 'default' ? s.abandonedPurchase !== false : own === 'count';
}

export const abandonCutoff = (s: Pick<LandingSettings, 'abandonAfterMin'>, now: number) => new Date(now - Math.max(5, num(s.abandonAfterMin) || 20) * 60_000).toISOString();

// ---------------------------------------------------------------- former addresses (landing_old_slugs)
// A page's or a group's address may change: the ads and links already out keep opening it, and a form opened before
// the change still sends its order. A former address stays with its page (no other page or group may take it).

/** The page at this address: the one that has it now, else the one that had it before. */
export async function pageRowAt(db: Db, slug: string, onlyActive = false): Promise<any | null> {
  const on = onlyActive ? ' AND l.active' : '';
  return (
    (await db.query(`SELECT l.* FROM landing_pages l WHERE l.slug = $1${on}`, [slug]))[0] ??
    (await db.query(`SELECT l.* FROM landing_old_slugs o JOIN landing_pages l ON l.id = o.page_id WHERE o.slug = $1${on}`, [slug]))[0] ??
    null
  );
}

/** The group page at this address, now or before. */
export async function groupRowAt(db: Db, slug: string): Promise<any | null> {
  return (
    (await db.query('SELECT * FROM landing_groups WHERE slug = $1', [slug]))[0] ??
    (await db.query('SELECT g.* FROM landing_old_slugs o JOIN landing_groups g ON g.id = o.group_id WHERE o.slug = $1', [slug]))[0] ??
    null
  );
}

/** Who has this address: a page or a group, now or as a former address (null: free). */
export async function addressOwner(db: Db, slug: string): Promise<{ page: number | null; group: number | null; former: boolean } | null> {
  const p = (await db.query('SELECT id FROM landing_pages WHERE slug = $1', [slug]))[0];
  if (p) return { page: num(p.id), group: null, former: false };
  const g = (await db.query('SELECT id FROM landing_groups WHERE slug = $1', [slug]))[0];
  if (g) return { page: null, group: num(g.id), former: false };
  const o = (await db.query('SELECT page_id, group_id FROM landing_old_slugs WHERE slug = $1', [slug]))[0];
  if (o) return { page: o.page_id == null ? null : num(o.page_id), group: o.group_id == null ? null : num(o.group_id), former: true };
  return null;
}

/** The refusal when this address belongs to another page or group (null: this one may take it). */
export async function addressTaken(db: Db, slug: string, me: { page?: number; group?: number }): Promise<string | null> {
  const o = await addressOwner(db, slug);
  if (!o || (o.page !== null && o.page === me.page) || (o.group !== null && o.group === me.group)) return null;
  if (o.former) return `L’adresse « ${slug} » est l’ancienne adresse ${o.group !== null ? 'd’un groupe' : 'd’une autre landing page'} : ses anciens liens y mènent encore, choisissez-en une autre`;
  return o.group !== null ? `L’adresse « ${slug} » est déjà prise par un groupe` : `L’adresse « ${slug} » est déjà prise par une landing page`;
}

/** A page's or a group's address changed: the old one keeps leading to it; the new one is not a former one anymore. */
export async function keepFormerAddress(db: Db, who: { page: number } | { group: number }, oldSlug: string, newSlug: string): Promise<void> {
  if (!oldSlug || oldSlug === newSlug) return;
  const [page, group] = 'page' in who ? [who.page, null] : [null, who.group];
  await db.query('DELETE FROM landing_old_slugs WHERE slug = $1', [newSlug]);
  await db.query(
    `INSERT INTO landing_old_slugs (slug, page_id, group_id) VALUES ($1, $2, $3)
     ON CONFLICT (slug) DO UPDATE SET page_id = EXCLUDED.page_id, group_id = EXCLUDED.group_id, created_at = now()`,
    [oldSlug, page, group],
  );
}

/** SQL: lead `a` is an abandoned order now ($cut = abandonCutoff): no order of this number for this product around it. */
export const ABANDONED = (cut: string) =>
  `(a.status = 'abandoned' OR (a.status = 'open' AND a.last_at < ${cut}))
   AND NOT EXISTS (SELECT 1 FROM orders o JOIN order_items oi ON oi.order_id = o.id WHERE o.phone = a.phone AND oi.product_id = a.product_id AND o.created_at >= a.at - interval '24 hours')`;

/** The menu's landing numbers: blocked orders and abandoned orders to handle, products on sale or « À faire » without a page. */
export async function landingCounts(db: Db, now: number): Promise<{ blocked: number; abandoned: number; noPage: number }> {
  const s = await landingSettings(db);
  const r = (
    await db.query(
      `SELECT (SELECT count(*)::int FROM landing_blocked WHERE status = 'blocked') AS blocked,
              (SELECT count(*)::int FROM landing_leads a WHERE ${ABANDONED('$1::timestamptz')}) AS abandoned,
              (SELECT count(*)::int FROM products p WHERE ${WORKED_ON('p')} AND NOT p.is_service AND NOT (p.id = ANY($2::bigint[]))
                 AND NOT EXISTS (SELECT 1 FROM landing_pages l WHERE l.product_id = p.id)) AS no_page`,
      [abandonCutoff(s, now), s.ignored ?? []],
    )
  )[0];
  return { blocked: num(r?.blocked), abandoned: num(r?.abandoned), noPage: num(r?.no_page) };
}

/**
 * Inside the caller's transaction (or a transaction of its own when there is none, e.g. a landing submit): a problem
 * here never undoes the order's own change.
 */
async function guarded(db: Db, fn: (db: Db) => Promise<unknown>) {
  await db.tx(async (tx) => {
    await tx.query('SAVEPOINT px_landing');
    try {
      await fn(tx);
      await tx.query('RELEASE SAVEPOINT px_landing');
    } catch {
      await tx.query('ROLLBACK TO SAVEPOINT px_landing');
      await tx.query('RELEASE SAVEPOINT px_landing');
    }
  });
}

/** Meta refuses a whole request when one of its events is older than this (7 days, its rule): see orderAt. */
const META_KEEPS_MS = 7 * 86_400_000;

/**
 * When Meta counts an order's Purchase (and a Lead that waited for a person): the moment the order came in, so a sale
 * falls on the day of its order (the day its ad was paid, the day the shop counts it), not on the day an agent
 * confirmed it (the owner's choice, 22 Nov 2026). It still leaves only once confirmed. An order more than 6 days old
 * is dated now: Meta takes 7 days, and the last one is kept for a late send or a retry. TikTok keeps the moment the
 * event is queued (its rule for past times was not checked).
 */
export function orderAt(createdAt: unknown, now: number): string {
  const t = createdAt == null ? NaN : new Date(createdAt as string).getTime();
  return new Date(Number.isFinite(t) && t <= now && now - t < META_KEEPS_MS - 86_400_000 ? t : now).toISOString();
}

/**
 * Queues the Meta « Purchase » of an order that came from a landing page (sent by the server's job through the
 * Conversions API). Never for an exchange or an order already marked fake / duplicate / wrong number / cancelled; once
 * per order (its event id is the order's reference, the same Meta would see from any other source). Meta's is dated
 * when the order came in (orderAt); it leaves now.
 */
export async function queuePurchase(db: Db, s: LandingSettings, orderId: number, now: number, metaOnly = false): Promise<void> {
  await db.tx(async (db) => {
    const o = (
      await db.query(
        `SELECT o.id, o.ref, o.total, o.landing_id, o.conf_status, o.is_exchange, o.created_at, o.source, l.pixel_id, l.meta_pixels, l.tiktok_pixels, l.abandoned_purchase
         FROM orders o LEFT JOIN landing_pages l ON l.id = o.landing_id WHERE o.id = $1`,
        [orderId],
      )
    )[0];
    if (!o || !o.landing_id || o.is_exchange || (CONF_DONE_BAD as string[]).includes(o.conf_status)) return;
    // an order made from an abandoned form: never a Purchase (Meta, TikTok) when its page, else the shop, says so —
    // not when Pilotix adds it, nor when an agent confirms it
    if (isAbandonedCheckout(o.source) && !abandonedCounts(s, o.abandoned_purchase)) return;
    // the page's Meta pixel and TikTok pixel (TikTok's « CompletePayment »)
    const px = await pixelsOf(db, o, s.pixelId);
    const sendAt = new Date(now).toISOString();
    const metaAt = orderAt(o.created_at, now);
    // A replaced abandoned order keeps its original Meta event and dataset.
    const existing = await db.query(
      `SELECT 1 FROM meta_events WHERE order_id = $1 AND platform = 'meta' AND event_name = 'Purchase' LIMIT 1`, [orderId],
    );
    const meta = existing.length ? [] : px.meta.map((x) => ['meta', x] as const);
    const tiktok = metaOnly ? [] : px.tiktok.map((x) => ['tiktok', x] as const);
    for (const [platform, pixel] of [...meta, ...tiktok])
      if (pixel)
        await db.query(
          `INSERT INTO meta_events (pixel_id, event_name, event_id, order_id, landing_id, value, at, send_after, platform) VALUES ($1,'Purchase',$2,$3,$4,$5,$6,$7,$8)
           ON CONFLICT (pixel_id, event_name, event_id) DO NOTHING`,
          [pixel, `purchase-${o.ref}`, o.id, o.landing_id, num(o.total), platform === 'meta' ? metaAt : sendAt, sendAt, platform],
        );
  });
}

/**
 * Queues the Meta « Purchase » of an order taken in a Messenger, Instagram or WhatsApp chat (Conversions API for
 * Business Messaging: the chat's dataset, the customer's PSID / IGSID, or for WhatsApp the « Click to WhatsApp » ad's
 * click id). Same rules as a landing page's: never for an exchange or an order marked fake / duplicate / wrong number /
 * cancelled; once per order (Meta does not deduplicate chat events). Its « pixel » is the Page (messenger:<page id>),
 * the Instagram account (instagram:<ig id>) or the WhatsApp Business account (whatsapp:<waba id>) that took the chat.
 * A WhatsApp chat counts only when it came from a « Click to WhatsApp » ad (its click id is kept: Meta has no other way
 * to tie the sale to an ad). Dated when the order came in (orderAt); it leaves now.
 */
export async function queueChatPurchase(db: Db, orderId: number, now: number): Promise<void> {
  await guarded(db, async (db) => {
    const o = (
      await db.query(
        `SELECT o.id, o.ref, o.total, o.conf_status, o.is_exchange, o.landing_id, o.created_at, c.channel, c.external_id, c.account_id, c.ctwa_clid
         FROM orders o JOIN conversations c ON c.id = o.conversation_id WHERE o.id = $1`,
        [orderId],
      )
    )[0];
    if (!o || o.landing_id || o.is_exchange || (CONF_DONE_BAD as string[]).includes(o.conf_status)) return;
    if (!chatCounts(o)) return;
    const target = await chatTarget(db, o.channel, o.account_id);
    if (!target) return;
    await db.query(
      `INSERT INTO meta_events (pixel_id, event_name, event_id, order_id, value, at, send_after, platform) VALUES ($1,'Purchase',$2,$3,$4,$5,$6,'chat')
       ON CONFLICT (pixel_id, event_name, event_id) DO NOTHING`,
      [target, `chat-purchase-${o.ref}`, o.id, num(o.total), orderAt(o.created_at, now), new Date(now).toISOString()],
    );
  });
}

/**
 * The other events of an order taken in a Messenger, Instagram or WhatsApp chat (WhatsApp: one that came from a « Click
 * to WhatsApp » ad), the same a landing page's order sends: « Lead »
 * when the order is taken (the customer gave his number: a page's form sent), « Delivered » when the parcel reached
 * him. Kept under the page's names here; Meta's names for a chat (LeadSubmitted, OrderDelivered: Conversions API for
 * Business Messaging takes a fixed list) are put when it is sent (landing › buildChatEvent). Once per order. A fake
 * order has no event of its own in a chat: Meta's list has none, and its Lead / Purchase are simply never sent.
 */
export async function queueChatEvent(db: Db, orderId: number, name: 'Lead' | 'Delivered', now: number): Promise<void> {
  await guarded(db, async (db) => {
    const o = (
      await db.query(
        `SELECT o.id, o.ref, o.total, o.conf_status, o.is_exchange, o.landing_id, c.channel, c.external_id, c.account_id, c.ctwa_clid
         FROM orders o JOIN conversations c ON c.id = o.conversation_id WHERE o.id = $1`,
        [orderId],
      )
    )[0];
    if (!o || o.landing_id || o.is_exchange) return;
    if ((name === 'Lead' ? NOT_A_LEAD : (CONF_DONE_BAD as string[])).includes(o.conf_status)) return;
    if (!chatCounts(o)) return;
    const target = await chatTarget(db, o.channel, o.account_id);
    if (!target) return;
    const at = new Date(now).toISOString();
    await db.query(
      `INSERT INTO meta_events (pixel_id, event_name, event_id, order_id, value, at, send_after, platform) VALUES ($1,$2,$3,$4,$5,$6,$6,'chat')
       ON CONFLICT (pixel_id, event_name, event_id) DO NOTHING`,
      [target, name, `chat-${name === 'Lead' ? 'lead' : 'delivered'}-${o.ref}`, o.id, num(o.total), at],
    );
  });
}

/**
 * A chat whose orders Meta can hear about: Messenger and Instagram (the customer's PSID / IGSID), and WhatsApp only when
 * the chat came from a « Click to WhatsApp » ad (Meta's click id, ctwa_clid: without it Meta cannot tie the sale to an ad).
 */
const chatCounts = (o: { channel: unknown; external_id: unknown; ctwa_clid?: unknown }): boolean =>
  !!o.external_id && (o.channel === 'messenger' || o.channel === 'instagram' || (o.channel === 'whatsapp' && !!String(o.ctwa_clid ?? '').trim()));

/**
 * The Page or the Instagram account a chat came to: the conversation's own, else the one linked in Pilot Message. A
 * WhatsApp chat: the shop's WhatsApp Business account (the one « Connecter WhatsApp » linked; its number's id, which the
 * conversation keeps, is not what Meta's dataset is made from).
 */
async function chatTarget(db: Db, channel: string, accountId: unknown): Promise<string | null> {
  if (channel === 'whatsapp') {
    const n = (await db.query(`SELECT value FROM settings WHERE key = 'notify'`))[0]?.value ?? {};
    const v = typeof n === 'string' ? JSON.parse(n) : n;
    const waba = String(v?.wabaId ?? '').trim();
    return /^\d{5,30}$/.test(waba) ? `whatsapp:${waba}` : null;
  }
  const own = String(accountId ?? '').trim();
  let id = /^\d{5,30}$/.test(own) ? own : '';
  if (!id) {
    const s = (await db.query(`SELECT value FROM settings WHERE key = 'dellal'`))[0]?.value ?? {};
    const v = typeof s === 'string' ? JSON.parse(s) : s;
    id = String((channel === 'messenger' ? v.messengerPageId : v.instagramId || v.instagramLoginId) ?? '').trim();
  }
  return /^\d{5,30}$/.test(id) ? `${channel}:${id}` : null;
}

/** An order that is not a real person's (Meta's « Lead » never counts it; a cancelled order was still a real one). */
export const NOT_A_LEAD = ['fake', 'duplicate', 'wrong_number'];

/**
 * Queues the Meta « Lead » of an order whose form was sent from a landing page: at once for a clean order, and for a
 * borderline or blocked one only when a person accepted it (the agent who confirms it, the one who restores it). Never
 * for an abandoned order (its form was never sent: InitiateCheckout says it), an exchange, or an order marked fake /
 * duplicate / wrong number. Meta only, once per order.
 */
export async function queueLead(db: Db, s: LandingSettings, orderId: number, now: number): Promise<void> {
  await guarded(db, async (db) => {
    const o = (
      await db.query(
        `SELECT o.id, o.ref, o.total, o.landing_id, o.conf_status, o.is_exchange, o.created_at, o.source, l.pixel_id, l.meta_pixels, l.tiktok_pixels,
           (SELECT MIN(x.at) FROM landing_submits x WHERE x.order_id = o.id) AS submitted_at
         FROM orders o LEFT JOIN landing_pages l ON l.id = o.landing_id WHERE o.id = $1`,
        [orderId],
      )
    )[0];
    if (!o || !o.landing_id || !o.submitted_at || o.is_exchange || NOT_A_LEAD.includes(o.conf_status)) return;
    // Meta's: when the form came in (orderAt), also for a borderline one that waited for the agent's confirmation
    const sendAt = new Date(now).toISOString();
    const metaAt = orderAt(String(o.source).endsWith(' · abandonnée') ? o.submitted_at : o.created_at, now);
    // the page's Meta pixels and TikTok pixels (TikTok's « SubmitForm »)
    const px = await pixelsOf(db, o, s.pixelId);
    for (const [platform, pixel] of [...px.meta.map((x) => ['meta', x] as const), ...px.tiktok.map((x) => ['tiktok', x] as const)])
      if (pixel)
        await db.query(
          `INSERT INTO meta_events (pixel_id, event_name, event_id, order_id, landing_id, value, at, send_after, platform) VALUES ($1,'Lead',$2,$3,$4,$5,$6,$7,$8)
           ON CONFLICT (pixel_id, event_name, event_id) DO NOTHING`,
          [pixel, `lead-${o.ref}`, o.id, o.landing_id, num(o.total), platform === 'meta' ? metaAt : sendAt, sendAt, platform],
        );
  });
}

/** An agent who clicked « fausse » by mistake puts it right first: Meta is told only after this long. */
export const FAKE_EVENT_DELAY_MS = 10 * 60_000;
/** A blocked order is told to Meta as fake once it stayed blocked this long (nobody restored it). */
export const BLOCKED_FAKE_AFTER_MS = 24 * 3600_000;
/** Meta's names: who gave a fake order, and who did it as a competitor (two audiences the ads leave out). */
export const FAKE_EVENTS = ['FakeOrder', 'Competitor'] as const;

/**
 * An agent marked a landing-page order fake: « FakeOrder » (« Competitor » when the reason says so) is queued for
 * Meta, a few minutes later. It names the browser that sent the order, never the phone typed in the form (a fake
 * order often carries a stranger's number). Marked again after a correction, it is queued again.
 */
async function queueFake(db: Db, s: LandingSettings, orderId: number, reason: string | null, now: number) {
  await guarded(db, async (db) => {
    const o = (await db.query(`SELECT o.id, o.ref, o.landing_id, l.pixel_id, l.meta_pixels, l.tiktok_pixels FROM orders o LEFT JOIN landing_pages l ON l.id = o.landing_id WHERE o.id = $1`, [orderId]))[0];
    if (!o?.landing_id) return;
    const name = isCompetitorReason(reason) ? 'Competitor' : 'FakeOrder';
    // Meta and TikTok (custom events there): each is told only when it can recognise the browser (decided when it is sent)
    const px = await pixelsOf(db, o, s.pixelId);
    for (const [platform, pixel] of [...px.meta.map((x) => ['meta', x] as const), ...px.tiktok.map((x) => ['tiktok', x] as const)])
      if (pixel)
        await db.query(
          `INSERT INTO meta_events (pixel_id, event_name, event_id, order_id, landing_id, at, send_after, platform) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)
           ON CONFLICT (pixel_id, event_name, event_id) DO UPDATE SET status = 'queued', error = NULL, attempts = 0, at = EXCLUDED.at, send_after = EXCLUDED.send_after
             WHERE meta_events.status = 'skipped'`,
          [pixel, name, `${name === 'Competitor' ? 'competitor' : 'fake'}-${o.ref}`, o.id, o.landing_id, new Date(now).toISOString(), new Date(now + FAKE_EVENT_DELAY_MS).toISOString(), platform],
        );
  });
}

/** Not fake after all: what Meta was not told yet is never sent. */
async function dropFake(db: Db, orderId: number) {
  await guarded(db, (db) =>
    db.query(`UPDATE meta_events SET status = 'skipped', error = 'Plus marquée fausse', claimed_at = NULL WHERE order_id = $1 AND event_name = ANY($2) AND status = 'queued'`, [orderId, [...FAKE_EVENTS]]),
  );
}

const CONFIRMED: string[] = [...CONF_CONFIRMED];
const DELIVERED: string[] = [...FOLLOW_DELIVERED];

/** the agent's reason says « concurrent » (the 🕵️ chip, or typed in French, English or Arabic) */
export const isCompetitorReason = (reason: string | null | undefined) => /🕵|concurren|competitor|منافس/i.test(String(reason ?? ''));

/**
 * An agent found a landing-page order fake: the device that sent it is marked (its next orders are put to review, the
 * second time in 30 days or once « concurrent » they are blocked). The phone number is noted too, but not punished:
 * it may belong to someone who never ordered (a fake order with a stranger's number).
 */
async function markFake(db: Db, orderId: number, reason: string | null, userId: number | null) {
  await guarded(db, async (db) => {
    const src = (
      await db.query(
        `SELECT o.phone,
           COALESCE((SELECT fp FROM landing_submits WHERE order_id = o.id ORDER BY id DESC LIMIT 1), (SELECT device FROM landing_leads WHERE order_id = o.id ORDER BY id DESC LIMIT 1)) AS device,
           COALESCE((SELECT fphash FROM landing_submits WHERE order_id = o.id ORDER BY id DESC LIMIT 1), (SELECT fphash FROM landing_leads WHERE order_id = o.id ORDER BY id DESC LIMIT 1)) AS fphash
         FROM orders o WHERE o.id = $1`,
        [orderId],
      )
    )[0];
    if (!src?.device) return;
    if ((await db.query(`SELECT 1 FROM fraud_marks WHERE order_id = $1 AND NOT lifted LIMIT 1`, [orderId])).length) return;
    // the mark carries the device key AND the browser fingerprint, so a cleared / private browser is still caught
    await db.query(`INSERT INTO fraud_marks (kind, value, reason, device, fphash, phone, order_id, by_user) VALUES ('device', $1, $2, $1, $3, $4, $5, $6)`, [
      src.device,
      isCompetitorReason(reason) ? 'competitor' : 'fake',
      src.fphash ?? null,
      src.phone ?? null,
      orderId,
      userId,
    ]);
  });
}

/** An agent said it was not fake after all (the order is back to a normal status): its mark is lifted. */
async function liftMark(db: Db, orderId: number) {
  await db.query(`UPDATE fraud_marks SET lifted = true WHERE order_id = $1 AND NOT lifted`, [orderId]);
}

/** « Purchase at order »: the sale was already reported; a « Confirmed » event (for the reports) says a person confirmed it. */
async function queueConfirmed(db: Db, s: LandingSettings, orderId: number, now: number) {
  await guarded(db, async (db) => {
    const o = (await db.query(`SELECT o.id, o.ref, o.total, o.landing_id, l.pixel_id, l.meta_pixels, l.tiktok_pixels FROM orders o LEFT JOIN landing_pages l ON l.id = o.landing_id WHERE o.id = $1`, [orderId]))[0];
    // Meta only (TikTok has no such event)
    const pixels = o ? (await pixelsOf(db, o, s.pixelId)).meta : [];
    if (!o?.landing_id) return;
    const at = new Date(now).toISOString();
    for (const pixel of pixels)
      await db.query(
        `INSERT INTO meta_events (pixel_id, event_name, event_id, order_id, landing_id, value, at, send_after) VALUES ($1,'Confirmed',$2,$3,$4,$5,$6,$6)
         ON CONFLICT (pixel_id, event_name, event_id) DO NOTHING`,
        [pixel, `confirmed-${o.ref}`, o.id, o.landing_id, num(o.total), at],
      );
  });
}

/**
 * setConf: an agent confirmed an order from a landing page (Purchase « at confirmation », the default, or « at order »;
 * the Lead of an order that waited for a person), or marked it fake (the device's mark; FakeOrder / Competitor).
 */
export async function onLandingConf(
  db: Db,
  s: LandingSettings,
  row: { id: number; landing_id?: unknown; conversation_id?: unknown; is_exchange?: boolean },
  from: string | null,
  to: string,
  now: number,
  reason: string | null = null,
  userId: number | null = null,
) {
  if (row.is_exchange) return;
  // an order taken in a chat (Messenger, Instagram, WhatsApp from an ad): its Purchase at the moment the shop chose for its pages
  if (!row.landing_id && row.conversation_id) {
    if (CONFIRMED.includes(to) && !CONFIRMED.includes(String(from))) await queueChatPurchase(db, num(row.id), now);
    return;
  }
  if (!row.landing_id) return;
  if (to === 'fake' && from !== 'fake') {
    await markFake(db, num(row.id), reason, userId);
    await queueFake(db, s, num(row.id), reason, now);
  } else if (from === 'fake' && to !== 'fake') {
    await liftMark(db, num(row.id));
    await dropFake(db, num(row.id));
  }
  const confirmed = CONFIRMED.includes(to) && !CONFIRMED.includes(String(from));
  // « Lead »: a clean order's left when its form arrived; a borderline one counts now that a person accepted it
  if (confirmed) await queueLead(db, s, num(row.id), now);
  // « at order » (the page's moment, else the shop's): an accepted landing order already queued its Meta Purchase when
  // created (queuePurchase is once per order); a « Confirmed » event says a person confirmed it
  if (confirmed) {
    await queuePurchase(db, s, num(row.id), now);
    if ((await purchaseMomentOf(db, s, row.landing_id)) === 'order') await queueConfirmed(db, s, num(row.id), now);
  }
}

/**
 * « Delivered »: the parcel of an order from a landing page reached its customer (the real sale of a cash-on-delivery
 * shop). An event of its own beside Purchase, for audiences and reports; Meta and TikTok (a custom event there), once
 * per order and pixel. (Purchase « à la livraison » is gone since 1 Dec 2026: Purchase leaves at the order or the
 * confirmation, the delivered parcel is always this event.)
 */
async function queueDelivered(db: Db, s: LandingSettings, orderId: number, now: number) {
  await guarded(db, async (db) => {
    const o = (await db.query(`SELECT o.id, o.ref, o.total, o.landing_id, o.is_exchange, l.pixel_id, l.meta_pixels, l.tiktok_pixels FROM orders o LEFT JOIN landing_pages l ON l.id = o.landing_id WHERE o.id = $1`, [orderId]))[0];
    if (!o?.landing_id || o.is_exchange) return;
    const at = new Date(now).toISOString();
    const px = await pixelsOf(db, o, s.pixelId);
    for (const [platform, pixel] of [...px.meta.map((x) => ['meta', x] as const), ...px.tiktok.map((x) => ['tiktok', x] as const)])
      if (pixel)
        await db.query(
          `INSERT INTO meta_events (pixel_id, event_name, event_id, order_id, landing_id, value, at, send_after, platform) VALUES ($1,'Delivered',$2,$3,$4,$5,$6,$6,$7)
           ON CONFLICT (pixel_id, event_name, event_id) DO NOTHING`,
          [pixel, `delivered-${o.ref}`, o.id, o.landing_id, num(o.total), at, platform],
        );
  });
}

/** setFollow: an order from a landing page was delivered: its own « Delivered » event (never a Purchase). */
export async function onLandingFollow(db: Db, s: LandingSettings, row: { id: number; landing_id?: unknown; conversation_id?: unknown; is_exchange?: boolean }, from: string | null, to: string, now: number) {
  if (row.is_exchange || !(DELIVERED.includes(to) && !DELIVERED.includes(String(from)))) return;
  if (row.landing_id) await queueDelivered(db, s, num(row.id), now);
  // an order taken in a chat (Messenger, Instagram, WhatsApp from an ad): the same « Delivered » (Meta's OrderDelivered)
  else if (row.conversation_id) await queueChatEvent(db, num(row.id), 'Delivered', now);
}

/** A free page address from a name (or the SKU when the name has no Latin letters, e.g. an Arabic name). */
export async function freeLandingSlug(db: Db, name: string, sku = '', selfId?: number): Promise<string> {
  let base = landingSlug(name);
  if (base === 'produit' && sku) base = landingSlug(sku);
  for (let k = 0; k < 100; k++) {
    const s = k ? `${base}-${k + 1}` : base;
    // a word of the app's own pages (site/<boutique>/commandes opens the app): the next one
    if (isAppPage(s)) continue;
    // free, or this page's own (now or before); never another page's or a group's, even a former one
    const o = await addressOwner(db, s);
    if (!o || (selfId !== undefined && o.page === selfId)) return s;
  }
  return `${base}-${Date.now().toString(36)}`;
}

/** Quantity offers as the page's first lines (« 2 قطع بـ 18000 دج »). */
const packLines = (packs: unknown): string => {
  const a = (typeof packs === 'string' ? JSON.parse(packs) : packs) as { qty: number; price: number }[] | null;
  if (!Array.isArray(a) || !a.length) return '';
  return ['# عروض خاصة', ...a.map((p) => `- ${num(p.qty)} قطع بـ **${num(p.price)} دج** فقط`)].join('\n');
};

/**
 * One click: a page for a product, from what Pilotix knows of it (name, photo, quantity offers; variants, price and
 * delivery prices are read live). Returns the product's existing page instead when it has one.
 */
export async function quickCreatePage(db: Db, productId: number, userId: number | null): Promise<{ id: number; created: boolean }> {
  const had = (await db.query('SELECT id FROM landing_pages WHERE product_id = $1 ORDER BY id LIMIT 1', [productId]))[0];
  if (had) return { id: num(had.id), created: false };
  const p = (await db.query('SELECT name, sku, photo, packs, is_service FROM products WHERE id = $1', [productId]))[0];
  if (!p) throw notFound('Produit introuvable');
  if (p.is_service) throw bad('Un service n’a pas de landing page');
  const slug = await freeLandingSlug(db, String(p.name), String(p.sku ?? ''));
  // the product's main photo first, then each variant's own photo (once each)
  const vs = await db.query(`SELECT id, photo FROM product_variants WHERE product_id = $1 AND photo IS NOT NULL AND active AND title <> '' ORDER BY id`, [productId]);
  const ok = (x: unknown) => /^(https?:|data:image\/)/.test(String(x ?? ''));
  // each photo once; a variant's photo remembers its variant (picking that colour on the page shows it)
  const images: { url: string; w: number; h: number; v?: number }[] = ok(p.photo) ? [{ url: String(p.photo), w: 960, h: 1200 }] : [];
  for (const v of vs) {
    if (!ok(v.photo)) continue;
    const had = images.find((x) => x.url === String(v.photo));
    if (had) had.v ??= num(v.id);
    else images.push({ url: String(v.photo), w: 960, h: 1200, v: num(v.id) });
  }
  images.splice(12);
  const r = (
    await db.query(
      `INSERT INTO landing_pages (product_id, slug, title, color, description, images, created_by) VALUES ($1,$2,'',$3,$4,$5,$6) RETURNING id`,
      [productId, slug, LANDING_DEFAULT_COLOR, packLines(p.packs), JSON.stringify(images), userId],
    )
  )[0];
  return { id: num(r.id), created: true };
}
