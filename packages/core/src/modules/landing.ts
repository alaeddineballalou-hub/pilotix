// Landing pages: one public page per product, made in Pilotix (Landing pages), and everything that hangs on it:
// - the silent fake-order check of what the pages receive: a blocked customer sees the same thank-you screen as
//   everyone; the order waits in « Commandes bloquées » with its score and reasons, and can be restored in one click;
// - the other orders go straight to Commandes as « Nouvelle » (channel « Landing page », with the ad's UTM / ad set);
// - abandoned orders: what a customer typed (a valid phone first) is kept; with no order after a while it goes to
//   Commandes as « Nouvelle » by itself (the agents call; no message is sent to the customer), and is counted in
//   « Abandonnées » (an incomplete one, without wilaya, waits there for a person);
// - Meta: the page's pixel (PageView, ViewContent, InitiateCheckout in the browser) and the Conversions API from the
//   server: InitiateCheckout for an abandoned order, Lead for the form of a clean order (a borderline or blocked one:
//   once a person accepted it), Purchase only for a real order (received, confirmed or delivered, as chosen), never
//   for a blocked one; FakeOrder / Competitor for the browser behind an order an agent marked fake, or a blocked
//   order nobody restored in a day (two audiences the ads can leave out);
// - the products still without a page (menu badge, one-click page, automatic page for each new product).
import { sealString } from '../secretbox';
import { AD_KEY_SQL, algeriaDay, QUALITY_OPEN_DAYS, QUALITY_SQL } from './quality';
import {
  communeListOf,
  CONF_DONE_BAD,
  CONF_TODO,
  followProduct,
  hmacSha256Hex,
  isAppPage,
  isHexColor,
  LANDING_DEFAULT_COLOR,
  LANDING_DESC_IMAGES_MAX,
  LANDING_LIMITS,
  LANDING_MAX_QTY,
  landingDescriptionImageIds,
  LandingImage,
  landingMetaDescription,
  landingPreloadLink,
  landingPrice,
  LandingRender,
  LandingView,
  MARKETING_WATCH,
  normalizePhone,
  photoVersion,
  ProductHd,
  ProductPhotoSet,
  renderLanding,
  sha256Hex,
  SQL_CONF_CONFIRMED,
  SQL_FOLLOW_BACK,
  SQL_FOLLOW_DELIVERED,
  WHATSAPP_DEFAULT,
  whatsappNumber,
  WILAYAS,
  zeroBits,
} from '@pilotix/shared';
import { z } from 'zod';
import { getRaw, setRaw } from './admin';
import { checkPromo, promoSettings } from './promo';
import { Db, iso, isoOrNull, num, numOrNull } from '../db';
import { bad, Ctx, forbidden, notFound, proc, publicApi } from '../rpc';
import { autoSettings, clientHomeFees, getSetting, setSetting } from '../settings';
import { BOT_UA, FraudLevel, FraudReason, scoreOrder, verdictOf } from './fraud';
import { lookAlikeOf, trustOf } from './trust';
import { groupHtml, groupOf } from './landinggroups';
import { listOf, recordTest } from './landinglists';
import { LINK_USE, LinkUse, linkUseDb, pageLinks, readLinkUse } from './pagelinks';
import { runAttackTest } from './attacktest';
import { leadsByProduct } from './landingbyproduct';
import { checkPixels, listPixels, PixelList, pixelsJson, pixelsOf, pixelTestCode, pixelToken, readPixels } from './pixels';
import { campaignSettings, giveConsent } from './campaigns';
import { ABANDONED, ABANDONED_PURCHASE, AbandonedPurchase, abandonCutoff, abandonedPurchaseDb, addressTaken, PagePurchaseAt, PURCHASE_AT, purchaseAtDb, purchaseMoment, purchaseMomentOf, readPurchaseAt, APP_WORD, BLOCKED_FAKE_AFTER_MS, FAKE_EVENTS, freeLandingSlug, groupRowAt, keepFormerAddress, landingCounts, landingSettings, LandingSettings, landingStore, NOT_A_LEAD, pageRowAt, queueLead, queuePurchase, quickCreatePage, readAbandonedPurchase, STORE_RESERVED } from './landingquery';
import { sendInPreview } from './notify';
import { addEvent, createOrder, finishCreatedOrder, noOrderAccess } from './orders';
import { shareBlacklist } from './sharedblacklist';
import { ipPrefix } from '../net';
import { notAsked } from '../outside';
import { sharedReputation } from '../platform/reputation';
import { RESERVED } from './stockquery';
import { WORKED_ON } from './readiness';
import { HAND_URL_TAGS } from './pilotads';

const id = z.number().int().positive();

/** which events a screen asks for: the last N days, one platform, one page (0 = the events that have no page) */
const EventScope = {
  days: z.number().int().min(1).max(90).optional(),
  platform: z.enum(['all', 'meta', 'tiktok']).default('all'),
  landingId: z.number().int().min(0).optional(),
};
function eventWhere(now: number, i: { days?: number; platform: 'all' | 'meta' | 'tiktok'; landingId?: number }) {
  const sql: string[] = ['true'];
  const args: unknown[] = [];
  if (i.days) {
    // whole days, in Algiers time (UTC+1): today and the days before it
    const start = new Date(new Date(now + 3_600_000).toISOString().slice(0, 10) + 'T00:00:00Z').getTime() - 3_600_000 - (i.days - 1) * 86_400_000;
    args.push(new Date(start));
    sql.push(`e.at >= $${args.length}`);
  }
  if (i.platform === 'tiktok') sql.push(`e.platform = 'tiktok'`);
  if (i.platform === 'meta') sql.push(`e.platform <> 'tiktok'`);
  if (i.landingId !== undefined) {
    if (i.landingId === 0) sql.push('e.landing_id IS NULL');
    else {
      args.push(i.landingId);
      sql.push(`e.landing_id = $${args.length}`);
    }
  }
  return { sql: sql.join(' AND '), args };
}
const EVENT_KIND: Record<string, 'purchase' | 'lead' | 'checkout' | 'fake' | 'delivered'> = { Purchase: 'purchase', Lead: 'lead', InitiateCheckout: 'checkout', FakeOrder: 'fake', Competitor: 'fake', Delivered: 'delivered' };
const QUALITY_KEY = 'landing_event_quality';
const QUALITY_TTL_MS = 6 * 3_600_000;
export interface QualitySet {
  pixelId: string;
  name: string;
  pages: number;
  error: string | null;
  events: { name: string; score: number | null; coverage: number | null; keys: { id: string; pct: number }[] }[];
}
/** the demo's example (no Meta there) */
const QUALITY_DEMO: QualitySet['events'] = [
  { name: 'Purchase', score: 6.4, coverage: 92, keys: [{ id: 'phone', pct: 100 }, { id: 'ip_address', pct: 98 }, { id: 'fbp', pct: 81 }] },
  { name: 'Lead', score: 6.4, coverage: 90, keys: [{ id: 'phone', pct: 100 }, { id: 'ip_address', pct: 99 }, { id: 'fbp', pct: 83 }] },
  { name: 'InitiateCheckout', score: 6.1, coverage: 74, keys: [{ id: 'phone', pct: 88 }, { id: 'ip_address', pct: 99 }, { id: 'fbp', pct: 84 }] },
  { name: 'ViewContent', score: 4.6, coverage: null, keys: [{ id: 'ip_address', pct: 100 }, { id: 'fbp', pct: 79 }] },
  { name: 'Delivered', score: 7.1, coverage: null, keys: [{ id: 'phone', pct: 100 }, { id: 'ip_address', pct: 97 }] },
  { name: 'FakeOrder', score: 4.4, coverage: null, keys: [{ id: 'ip_address', pct: 100 }] },
];
const eventCard = (id: number, pg: any, series: { day: string; visits: number; purchase: number; lead: number; checkout: number; fake: number; delivered: number }[]) => ({
  id,
  slug: (pg?.slug as string | undefined) ?? null,
  title: (pg?.title as string | undefined) || (pg?.product as string | undefined) || null,
  product: (pg?.product as string | undefined) ?? null,
  active: pg ? !!pg.active : null,
  meta: false,
  tiktok: false,
  visits: 0,
  delivered: 0,
  purchase: 0,
  lead: 0,
  checkout: 0,
  fake: 0,
  sent: 0,
  skipped: 0,
  failed: 0,
  waiting: 0,
  /** its visits the server sent to Meta (PageView), and the ones that could not leave: apart from the events above */
  visitsSent: 0,
  visitsLost: 0,
  series,
});
/** A marketer-only account sees the leads and blocked orders as numbers, never who the customer is (name, phone). */
const PII_HIDDEN = '•••';
const needOrders = (ctx: Ctx) => {
  if (noOrderAccess(ctx)) throw forbidden('Réservé à la confirmation');
};
/** proof-of-work difficulty: ~8 000 hashes on average, well under a second on a cheap phone */
export const LANDING_POW_BITS = 13;
/** a page older than this is reloaded before ordering, in practice: its challenge then counts as missing */
const CHALLENGE_TTL = 6 * 3600_000;
/** the Conversions API token (Events Manager › the pixel › Settings); the ads token is used when it is empty */
export const LANDING_CAPI_SECRET = 'secret_landing_capi_token';
/** Cloudflare Turnstile's secret key (the site key is in the landing settings): it never leaves the server */
/** The landing pages' address in use on this server (their own once it answers, else the site's). */
const pagesUrlOf = (ctx: Ctx) => ctx.server?.pagesUrl?.() || ctx.server?.publicUrl || '';

export const LANDING_TURNSTILE_SECRET = 'secret_landing_turnstile';
/** the browser preview and the tests have no server: Meta events are only simulated */
const simulated = (ctx: Ctx) => !ctx.server;

export interface LandingRow {
  id: number;
  productId: number;
  productName: string;
  slug: string;
  active: boolean;
  title: string;
  color: string;
  price: number | null;
  oldPrice: number | null;
  description: string;
  variantLabel: string;
  fraudLevel: FraudLevel;
  pixelId: string;
  metaPixels: number[] | null;
  tiktokPixels: number[] | null;
  /** null: the WhatsApp button of Réglages; { on: false }: none; else this page's own */
  whatsapp: { on: boolean; number?: string; label?: string; message?: string } | null;
  stockMode: 'off' | 'hide';
  /** the address its links use: 'default' = as the boutique chose (Réglages › « Liens des pages »), else its own choice */
  linkUse: LinkUse;
  /** when its orders count as Meta's Purchase: 'default' = as the boutique chose (Réglages › Pixel Meta), else its own */
  purchaseAt: PagePurchaseAt;
  /** its abandoned orders count as Meta's Purchase: 'default' = as the boutique chose (Réglages › Pixel Meta), else its own choice */
  abandonedPurchase: AbandonedPurchase;
  views: number;
  orders: number;
  unique: number;
  uniqueSince: string | null;
  convOrders: number;
  conversion: number | null;
  blocked: number;
  abandoned: number;
  thumb: string | null;
  updatedAt: string;
}

/** what the editor's compressor did to a picture: the original's weight and size, each width's weight and quality score */
export interface LandingImageInfo {
  orig: number;
  ow: number;
  oh: number;
  bytes: { t160: number; w320?: number; w480: number; w720?: number; w960: number };
  /** structural similarity with the resized original (1 = identical) */
  ssim: { t160: number; w320?: number; w480: number; w720?: number; w960: number };
  preset: 'max' | 'balanced' | 'light';
}

/** a picture as the editor sees it: stored ones come back as data URLs; info: null for pictures from before the compressor */
export interface LandingImageRow {
  id: number | null;
  url: string | null;
  w: number;
  h: number;
  thumb: string;
  src: string;
  info?: LandingImageInfo | null;
  /** the variant (colour) it shows */
  v?: number | null;
}

/** a page's photo; v: the variant (colour) it shows, so picking that colour brings it to the top */
export type ImgRef = ({ id: number } | { url: string; w: number; h: number; srcset?: string; thumb?: string }) & { v?: number | null };

export const readImgs = (v: unknown): ImgRef[] => {
  const a = typeof v === 'string' ? JSON.parse(v) : v;
  return Array.isArray(a) ? a.filter((x) => x && (x.id || x.url)) : [];
};
const readJson = <T>(v: unknown): T | null => (typeof v === 'string' ? (JSON.parse(v) as T) : ((v as T) ?? null));
export const b64 = (s: string) => `data:image/webp;base64,${s}`;
const isoAt = (ms: number) => new Date(ms).toISOString();

export async function imageRows(db: Db, refs: ImgRef[], full: boolean): Promise<Map<number, any>> {
  const ids = refs.filter((r): r is { id: number } => 'id' in r).map((r) => r.id);
  if (!ids.length) return new Map();
  const rows = await db.query(`SELECT id, w, h, w720 IS NOT NULL AS has720, w320 IS NOT NULL AS has320, lqip, info ${full ? ', t160, w480, w960' : ''} FROM landing_images WHERE id = ANY($1)`, [ids]);
  return new Map(rows.map((r: any) => [num(r.id), r]));
}

async function listPages(db: Db, now: number, ids?: number[]): Promise<LandingRow[]> {
  const s = await landingSettings(db);
  const rows = await db.query(
    `SELECT l.*, p.name AS product_name,
       (SELECT count(*)::int FROM orders o WHERE o.landing_id = l.id) AS n_orders,
       -- the conversion rate: unique visitors (since the page counts them) and the orders since that same day
       (SELECT count(*)::int FROM landing_visits v WHERE v.landing_id = l.id) AS n_unique,
       (SELECT min(v.day) FROM landing_visits v WHERE v.landing_id = l.id) AS unique_since,
       (SELECT count(*)::int FROM orders o WHERE o.landing_id = l.id AND o.created_at >= (SELECT min(v.day) FROM landing_visits v WHERE v.landing_id = l.id)::timestamp - interval '1 hour') AS n_conv,
       (SELECT count(*)::int FROM landing_blocked b WHERE b.landing_id = l.id) AS n_blocked,
       (SELECT count(*)::int FROM landing_leads a WHERE a.landing_id = l.id AND ${ABANDONED('$1::timestamptz')}) AS n_abandoned
     FROM landing_pages l JOIN products p ON p.id = l.product_id ${ids ? 'WHERE l.id = ANY($2)' : ''} ORDER BY l.updated_at DESC`,
    ids ? [abandonCutoff(s, now), ids] : [abandonCutoff(s, now)],
  );
  // the first photo the page shows (its own, else its product's live one)
  const sets = await productPhotoSets(db, rows.map((r: any) => num(r.product_id)));
  const first = new Map<number, ImgRef | undefined>(rows.map((r: any) => [num(r.id), followedRefs(readImgs(r.images), num(r.product_id), sets.get(num(r.product_id)), null)[0]]));
  const firsts = [...first.values()].filter(Boolean) as ImgRef[];
  const thumbs = await db.query(`SELECT id, t160 FROM landing_images WHERE id = ANY($1)`, [firsts.filter((x): x is { id: number } => 'id' in x).map((x) => x.id)]);
  const T = new Map(thumbs.map((t: any) => [num(t.id), t.t160]));
  return rows.map((r: any) => {
    const f = first.get(num(r.id));
    return {
      id: num(r.id),
      productId: num(r.product_id),
      productName: r.product_name,
      slug: r.slug,
      active: !!r.active,
      title: r.title,
      color: r.color,
      price: numOrNull(r.price),
      oldPrice: numOrNull(r.old_price),
      description: r.description,
      variantLabel: r.variant_label,
      fraudLevel: r.fraud_level,
      pixelId: r.pixel_id ?? '',
      metaPixels: readPixels(r.meta_pixels),
      tiktokPixels: readPixels(r.tiktok_pixels),
      whatsapp: readJson<{ on: boolean; number?: string; label?: string; message?: string }>(r.whatsapp),
      stockMode: r.stock_mode === 'hide' ? 'hide' : 'off',
      linkUse: readLinkUse(r.link_use),
      purchaseAt: readPurchaseAt(r.purchase_at),
      abandonedPurchase: readAbandonedPurchase(r.abandoned_purchase),
      views: num(r.views),
      orders: num(r.n_orders),
      /** unique visitors (a browser once a day) since uniqueSince; conversion = convOrders ÷ unique (null: none yet) */
      unique: num(r.n_unique),
      uniqueSince: r.unique_since ? String(r.unique_since instanceof Date ? r.unique_since.toISOString().slice(0, 10) : r.unique_since).slice(0, 10) : null,
      convOrders: num(r.n_conv),
      conversion: num(r.n_unique) ? Math.round((num(r.n_conv) / num(r.n_unique)) * 1000) / 10 : null,
      blocked: num(r.n_blocked),
      abandoned: num(r.n_abandoned),
      thumb: !f ? null : 'url' in f ? f.url : T.has(f.id) ? b64(T.get(f.id)) : null,
      updatedAt: iso(r.updated_at),
    };
  });
}

/**
 * What a page needs from its product: price, variants (their own price, what is left in the depots), delivery prices,
 * shop name. Left = stock − what confirmed orders already promised (the same count as Produits › Stock).
 */
export async function productContext(db: Db, productId: number) {
  const p = (await db.query('SELECT id, name, price, active, fee_grid, is_service, fixed_price, photo, options FROM products WHERE id = $1', [productId]))[0];
  if (!p) throw notFound('Produit introuvable');
  const vars = await db.query(
    `WITH r AS (${RESERVED}),
       s AS (SELECT s.variant_id, sum(s.qty)::int AS qty FROM stock s JOIN warehouses wh ON wh.id = s.warehouse_id AND wh.active GROUP BY 1),
       rv AS (SELECT r.variant_id, sum(r.n)::int AS n FROM r JOIN warehouses wh ON wh.id = r.wid AND wh.active GROUP BY 1)
     SELECT v.id, v.title, v.title_ar, v.active, v.price, v.photo, v.fee_grid, COALESCE(s.qty, 0) - COALESCE(rv.n, 0) AS available
     FROM product_variants v LEFT JOIN s ON s.variant_id = v.id LEFT JOIN rv ON rv.variant_id = v.id
     WHERE v.product_id = $1 ORDER BY v.id`,
    [productId],
  );
  const service = !!p.is_service;
  const variants = vars
    .filter((v: any) => v.active && v.title !== '')
    .map((v: any) => ({ id: num(v.id), title: String(v.title), titleAr: String(v.title_ar ?? ''), price: numOrNull(v.price), available: service ? null : num(v.available), photo: (v.photo as string | null) || null }));
  // turned OFF in Produits: the page still lists them, as sold out (the owner's choice, 30 Nov 2026); never ordered
  const offVariants = vars
    .filter((v: any) => !v.active && v.title !== '')
    .map((v: any) => ({ id: num(v.id), title: String(v.title), titleAr: String(v.title_ar ?? '') }));
  // every variant OFF: nothing left to sell, the page says so (as when everything is sold out)
  const allOff = !variants.length && offVariants.length > 0;
  const plain = vars.find((v: any) => v.title === '');
  const fees = await clientHomeFees(db, p.fee_grid);
  // a size with its own delivery price list (Gestion › Prix de livraison, « par taille »): the page shows its prices
  // when the customer picks it, as the order will charge them
  const feeSets: Record<string, Record<number, number>> = {};
  const variantFee: Record<number, string> = {};
  for (const v of vars as any[]) {
    const g = (v.fee_grid as string | null) || null;
    if (!v.active || v.title === '' || !g || g === ((p.fee_grid as string | null) || null)) continue;
    feeSets[g] ??= await clientHomeFees(db, g);
    variantFee[num(v.id)] = g;
  }
  const shop = await getSetting(db, 'shop');
  const plainAvailable = service ? null : plain ? num(plain.available) : 0;
  const soldOut = !service && (variants.length ? variants.every((v) => (v.available ?? 1) <= 0) : (plainAvailable ?? 1) <= 0);
  return {
    name: String(p.name),
    price: num(p.price),
    photo: (p.photo as string | null) || null,
    active: !!p.active,
    fixedPrice: !!p.fixed_price,
    variants,
    offVariants,
    allOff,
    // the OFF variants' values listed too (greyed by the page) when they fit the options, else as before
    options: (offVariants.length ? splitOptions(p.options, [...variants, ...offVariants]) : null) ?? splitOptions(p.options, variants),
    plainVariantId: plain ? num(plain.id) : null,
    soldOut,
    fees,
    feeSets,
    variantFee,
    shopName: shop.name,
    shopLogo: pageLogo((await getSetting(db, 'logo')).url ?? null),
  };
}
type ProductCtx = Awaited<ReturnType<typeof productContext>>;

/**
 * The product's options (Taille, Couleur…) for the page: only when there are at least 2 and every variant is one of
 * their combinations (« M / Rouge »), so each option gets its own list. Else null: the page keeps one list of variants.
 */
export function splitOptions(raw: unknown, variants: { title: string }[]): { name: string; values: string[] }[] | null {
  const opts = (Array.isArray(raw) ? raw : [])
    .map((o: any) => ({ name: String(o?.name ?? '').trim(), values: (Array.isArray(o?.values) ? o.values : []).map((x: unknown) => String(x)) }))
    .filter((o) => o.name && o.values.length);
  if (opts.length < 2 || !variants.length) return null;
  const used = opts.map(() => new Set<string>());
  for (const v of variants) {
    const parts = v.title.split(' / ');
    if (parts.length !== opts.length || parts.some((x, k) => !opts[k].values.includes(x))) return null;
    parts.forEach((x, k) => used[k].add(x));
  }
  // only the values some variant uses, in the product's order; the name as the (Arabic) page says it
  return opts.map((o, k) => ({ name: pageOptionName(o.name), values: o.values.filter((x: string) => used[k].has(x)) }));
}

/** Option names the shops use (French, English…) as the Arabic page says them; any other name is shown as typed. */
const OPTION_AR: [RegExp, string][] = [
  [/^(taille|tailles|size|sizes|pointure|mesure|talla|المقاس|مقاس)$/, 'المقاس'],
  [/^(couleur|couleurs|color|colors|colour|colours|coloris|اللون|لون)$/, 'اللون'],
  [/^(genre|gender|sexe|sex|fille ?\/ ?garçon|garçon ?\/ ?fille)$/, 'الجنس'],
  [/^(modèle|modele|model|style|type)$/, 'الموديل'],
  [/^(âge|age)$/, 'العمر'],
  [/^(capacité|capacite|capacity|volume)$/, 'السعة'],
  [/^(poids|weight)$/, 'الوزن'],
  [/^(longueur|length)$/, 'الطول'],
  [/^(matière|matiere|material|tissu)$/, 'المادة'],
  [/^(parfum|goût|gout|flavor|flavour|saveur)$/, 'النكهة'],
];
export function pageOptionName(name: string): string {
  const k = name.trim().toLowerCase();
  return OPTION_AR.find(([re]) => re.test(k))?.[1] ?? name;
}

/** The boutique's logo on its pages: inside the page (no other request), when it is small enough. */
const pageLogo = (url: string | null) => (url && url.length <= 60_000 ? url : null);

/**
 * The owner's choice A (3 Dec 2026, « fix the price problem A »: a page kept 10 500 DA while its product's colours
 * were 9 800, the ad said 9 800): the product's price always wins. A colour's own price first, then the product's;
 * the page's own price only for a product that has no price.
 */
export const basePriceOf = (pagePrice: number | null, productPrice: number) => (productPrice > 0 ? productPrice : (pagePrice ?? 0));
/** The price of one piece: the variant's own price, else the product's (basePriceOf). */
export const unitPriceOf = (pagePrice: number | null, pc: Pick<ProductCtx, 'price' | 'variants'>, variantId: number | null) => {
  const v = pc.variants.find((x) => x.id === variantId)?.price;
  return v != null && v > 0 ? v : basePriceOf(pagePrice, pc.price);
};
/** The price a page shows before a colour is chosen: its cheapest colour, else the product's (basePriceOf). */
export const shownPriceOf = (pagePrice: number | null, pc: Pick<ProductCtx, 'price' | 'variants'>) =>
  pc.variants.length ? Math.min(...pc.variants.map((v) => unitPriceOf(pagePrice, pc, v.id))) : basePriceOf(pagePrice, pc.price);

/**
 * The variants as the page shows them: their price when it is not the page's, sold out ones marked (when asked), and
 * the ones turned OFF always marked sold out, each in its place in the product's order.
 */
function viewVariants(l: any, pc: ProductCtx, hide: boolean): LandingView['variants'] {
  const page = numOrNull(l.price);
  const shown = shownPriceOf(page, pc);
  const on = pc.variants.map((v) => {
    const price = unitPriceOf(page, pc, v.id);
    return { id: v.id, title: v.title, ...(v.titleAr ? { label: v.titleAr } : {}), ...(price !== shown ? { price } : {}), ...(hide && v.available !== null && v.available <= 0 ? { out: true } : {}) };
  });
  const off = pc.offVariants.map((v) => ({ id: v.id, title: v.title, ...(v.titleAr ? { label: v.titleAr } : {}), out: true }));
  return [...on, ...off].sort((a, b) => a.id - b.id);
}

// ---------------------------------------------------------------- challenge (signed; proves the page was served, and when)
async function secret(db: Db): Promise<string> {
  const r = (await db.query(`SELECT value FROM settings WHERE key = 'landing_secret'`))[0];
  if (r) return String(r.value);
  const bytes = new Uint8Array(24);
  globalThis.crypto.getRandomValues(bytes);
  const s = Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
  await db.query(`INSERT INTO settings (key, value) VALUES ('landing_secret', $1) ON CONFLICT (key) DO NOTHING`, [JSON.stringify(sealString(s))]);
  return secret(db);
}

export async function makeChallenge(db: Db, slug: string, now: number): Promise<string> {
  const rand = Math.random().toString(36).slice(2, 10);
  const body = `${now.toString(36)}.${rand}`;
  return `${body}.${hmacSha256Hex(await secret(db), `${body}.${slug}`).slice(0, 32)}`;
}

/** ms since the page was served, or null when the challenge is missing, forged, from another page or too old */
export async function checkChallenge(db: Db, ch: string, slug: string, now: number): Promise<number | null> {
  const m = ch.match(/^([0-9a-z]+)\.([0-9a-z]+)\.([0-9a-f]{32})$/);
  if (!m) return null;
  if (hmacSha256Hex(await secret(db), `${m[1]}.${m[2]}.${slug}`).slice(0, 32) !== m[3]) return null;
  const age = now - parseInt(m[1], 36);
  return age < -60_000 || age > CHALLENGE_TTL ? null : Math.max(0, age);
}

// ---------------------------------------------------------------- the public page
export interface HtmlOpts {
  mode: LandingRender['mode'];
  /** where the page sends the order, the abandoned-order data, and reads communes (live mode) */
  post: string;
  geo: string;
  lead?: string;
  /** base address of stored pictures ("…/api/lp/img/"); null = data URLs inside the page (Pilotix preview) */
  imgBase: string | null;
  /** the site's address ("https://pilotix.online"): the page's own address is site/<store>/<page> */
  site?: string;
  /** the page's own address when it is not site/<store>/<page> (a shop's own domain: https://myshop.com/<page>) */
  url?: string;
  /** opened from this group page (?g=<slug>): the « back to all the products » bar */
  group?: string;
  /**
   * where the page says it is in front of a person (live mode: « …/lp/<page>/seen »). Serving the page counts nothing:
   * the visit is counted when the page says so (pageSeen), so Facebook's pages loaded before the tap, robots and link
   * previews are no visits.
   */
  seen?: string;
  /** a team browser (Réglages › « Team et fournisseurs »: it sent a test; the server's cookie): no pixel, not counted */
  team?: boolean;
}

/** the photos of these products as their pages follow them (main photo, every variant's, on or off) */
export async function productPhotoSets(db: Db, productIds: number[]): Promise<Map<number, ProductPhotoSet>> {
  const ids = [...new Set(productIds)];
  const out = new Map<number, ProductPhotoSet>();
  if (!ids.length) return out;
  for (const r of await db.query('SELECT id, photo FROM products WHERE id = ANY($1)', [ids])) out.set(num(r.id), { photo: r.photo ?? null, variants: [] });
  // each one's first HD photo (Photos HD): the product's own (no variant), and each variant's
  const hd = new Map<string, ProductHd>();
  const hds = await db.query(`SELECT id, product_id, variant_id, key, w, h, thumb FROM product_photos WHERE product_id = ANY($1) AND kind = 'photo' ORDER BY position, id`, [ids]).catch(() => []);
  // a product whose photos are all a colour's / size's: its main photo is its first one (Produits › Photos, « photo
  // principale »: the main picture is that photo's small copy), shown sharp instead of the copy
  const first = new Map<number, ProductHd>();
  for (const r of hds) {
    const k = `${r.product_id}:${r.variant_id ?? ''}`;
    const one = r.thumb ? { id: num(r.id), tag: hdTag(r), thumb: String(r.thumb), w: num(r.w) || 960, h: num(r.h) || 1200 } : null;
    if (!one) continue;
    if (!hd.has(k)) hd.set(k, one);
    if (!first.has(num(r.product_id))) first.set(num(r.product_id), one);
  }
  for (const [pid, set] of out) set.hd = hd.get(`${pid}:`) ?? first.get(pid) ?? null;
  for (const v of await db.query('SELECT id, product_id, title, photo, active FROM product_variants WHERE product_id = ANY($1) ORDER BY id', [ids]))
    out.get(num(v.product_id))?.variants.push({ id: num(v.id), photo: v.photo ?? null, active: !!v.active, title: String(v.title ?? ''), hd: hd.get(`${v.product_id}:${v.id}`) ?? null });
  return out;
}

/** an HD photo's tag in its address: from its file's random name (or its small copy), so addresses cannot be guessed */
const hdTag = (r: { key?: unknown; thumb?: unknown }) => photoVersion(String(r.key || r.thumb || '')).slice(0, 12);
/** the widths the server makes of an HD photo for the pages */
export const HD_WIDTHS = [160, 480, 720, 960] as const;
/** the longest side of the JPEG copy Meta's and TikTok's catalogs download (they take no WebP): /lp/hd/<id>/meta-<tag>.jpg */
export const HD_CATALOG_SIDE = 1200;

/**
 * A page's photos as customers see them: its own ones, then its product's live photos (followProduct). On the server a
 * product photo kept in the shop (a `data:` picture) gets its own address, « …/lp/pp/<product>/<m|v<id>>-<version>.<ext> »
 * (the page stays light; a new photo is a new address); elsewhere (preview) the photo itself.
 */
export function followedRefs(refs: ImgRef[], productId: number, set: ProductPhotoSet | undefined, imgBase: string | null): ImgRef[] {
  if (!set) return refs;
  const f = followProduct(refs.map((r) => ('url' in r ? { url: r.url, v: r.v ?? null } : { id: r.id, v: r.v ?? null })), set);
  const base = imgBase && /\/img\/$/.test(imgBase) ? imgBase.slice(0, -'img/'.length) : null;
  const live = f.add.map((a): ImgRef => {
    // an HD photo: the server's light copies (the phone takes the width it needs)
    if (a.hd && base) {
      const at = (w: number) => `${base}hd/${a.hd!.id}/${w}-${a.hd!.tag}.webp`;
      const h = Math.round((a.hd.h / Math.max(1, a.hd.w)) * 960);
      return { url: at(720), w: 960, h, srcset: [480, 720, 960].map((w) => `${at(w)} ${w}w`).join(', '), thumb: at(160), v: a.v };
    }
    const m = /^data:image\/(png|jpeg|webp|gif);base64,/.exec(a.url);
    const url = base && m ? `${base}pp/${productId}/${a.key}-${photoVersion(a.url)}.${m[1] === 'jpeg' ? 'jpg' : m[1]}` : a.url;
    return { url, w: 960, h: 1200, v: a.v };
  });
  return [...f.keep.map((i) => refs[i]), ...live];
}

/**
 * a product's photo for /lp/pp/<product>/<m|v<id>>-<version>.<ext> (its bytes; null: none, not a picture of the shop, or
 * a product no landing page shows). Only `followedRefs` makes these addresses, always from a landing page's product (any
 * page, on or off: the shop's site, group pages and the Meta catalog list pages too), so a product on no page never
 * answers to someone counting numbers up (ledger P1-04b). Once a product's last page is deleted (or moved to another
 * product), old copies of that page lose its product photos: the page itself is gone, so this is accepted.
 */
export async function productPhotoFile(db: Db, productId: number, key: string): Promise<{ type: string; base64: string } | null> {
  if (!(await db.query('SELECT 1 FROM landing_pages WHERE product_id = $1 LIMIT 1', [productId])).length) return null;
  const r = key === 'm' ? (await db.query('SELECT photo FROM products WHERE id = $1', [productId]))[0] : /^v\d+$/.test(key) ? (await db.query('SELECT photo FROM product_variants WHERE id = $1 AND product_id = $2', [Number(key.slice(1)), productId]))[0] : null;
  const m = r?.photo ? /^data:(image\/(?:png|jpeg|webp|gif));base64,([A-Za-z0-9+/=]+)$/.exec(String(r.photo)) : null;
  return m ? { type: m[1], base64: m[2] } : null;
}

export function viewImages(refs: ImgRef[], rows: Map<number, any>, imgBase: string | null): LandingImage[] {
  const out: LandingImage[] = [];
  for (const r of refs) {
    const v = r.v ? { v: r.v } : {};
    if ('url' in r) out.push({ src: r.url, srcset: r.srcset ?? `${r.url} ${r.w || 960}w`, thumb: r.thumb ?? r.url, w: r.w || 960, h: r.h || 960, ...v });
    else {
      const x = rows.get(r.id);
      if (!x) continue;
      const at = (k: number) => `${imgBase}${r.id}/${k}.webp`;
      // phones (360 px at 2×) take the 720 width when the picture has one
      const srcset = [...(x.has320 ? [`${at(320)} 320w`] : []), `${at(480)} 480w`, ...(x.has720 ? [`${at(720)} 720w`] : []), `${at(960)} 960w`].join(', ');
      if (imgBase) out.push({ src: at(480), srcset, thumb: at(160), w: num(x.w), h: num(x.h), lqip: x.lqip ? b64(x.lqip) : undefined, ...v });
      else out.push({ src: b64(x.w480), srcset: `${b64(x.w480)} 480w`, thumb: b64(x.t160), w: num(x.w), h: num(x.h), ...v });
    }
  }
  return out;
}

/** The pictures placed in a description (its « [image:12] » lines) as the page shows them, by their number. */
/** « Pourquoi nous »: the shop's picture every landing page shows (Landing pages › Réglages), and its place. */
export async function whyView(db: Db, why: { imageId: number | null; first: boolean } | undefined, imgBase: string | null): Promise<{ why?: LandingImage; whyFirst?: boolean }> {
  if (!why?.imageId) return {};
  const refs: ImgRef[] = [{ id: why.imageId }];
  const one = viewImages(refs, await imageRows(db, refs, !imgBase), imgBase)[0];
  return one ? { why: one, whyFirst: !!why.first } : {};
}
export async function descriptionImages(db: Db, text: string, imgBase: string | null): Promise<Record<number, LandingImage>> {
  const refs: ImgRef[] = landingDescriptionImageIds(text).map((id) => ({ id }));
  const out: Record<number, LandingImage> = {};
  if (!refs.length) return out;
  const rows = await imageRows(db, refs, !imgBase);
  for (const r of refs) {
    const one = viewImages([r], rows, imgBase)[0];
    if (one && 'id' in r) out[r.id] = one;
  }
  return out;
}

/** a page view's id (14 letters and digits): its pixel events and the server's carry it */
export const randomId = () => Array.from(globalThis.crypto.getRandomValues(new Uint8Array(9)), (b) => b.toString(36).padStart(2, '0')).join('').slice(0, 14);

/** the page's own WhatsApp button, else the one of Réglages (null: no button) */
function whatsappOf(own: { on: boolean; number?: string; label?: string; message?: string } | null, shop: LandingSettings['whatsapp']) {
  const w = own ?? shop;
  if (!w?.on || !whatsappNumber(w.number ?? '')) return null;
  return { number: w.number ?? '', label: w.label || shop?.label || WHATSAPP_DEFAULT.label, message: w.message || shop?.message || WHATSAPP_DEFAULT.message };
}

export async function landingHtml(ctx: Ctx, slug: string, o: HtmlOpts): Promise<string> {
  return (await landingPage(ctx, slug, o)).html;
}

/** The page, and the `Link` header that starts its main photo early (null when the photos are inside the page). */
/**
 * The tab's icon of the shop's pages: « …/lp/icon/<version> » next to the pictures (the browser keeps it; a new logo is
 * a new version), the shop's logo or else Pilotix's. Preview (no pictures' address): none, the page puts the logo itself.
 */
export async function landingIconUrl(db: Db, imgBase: string | null): Promise<string | undefined> {
  if (!imgBase || !/\/img\/$/.test(imgBase)) return undefined;
  const l = await getSetting(db, 'logo');
  const v = l.url ? `l${(Date.parse(String(l.updatedAt ?? '')) || 0).toString(36)}` : 'pilotix';
  return `${imgBase.slice(0, -'img/'.length)}icon/${v}`;
}

export async function landingPage(ctx: Ctx, slug: string, o: HtmlOpts): Promise<{ html: string; link: string | null }> {
  // the page that has this address, or had it before (its old links keep working)
  const l = await pageRowAt(ctx.db, slug);
  // not a product's page: a group page (several products) at that address
  if (!l) return { html: await groupHtml(ctx, slug, o), link: null };
  if (!l.active && o.mode === 'live') throw notFound('Page introuvable');
  const pc = await productContext(ctx.db, num(l.product_id));
  if (!pc.active && o.mode === 'live') throw notFound('Page introuvable');
  // its own photos, then its product's live ones (a changed photo, a new variant's, an off variant's gone)
  const refs = followedRefs(readImgs(l.images), num(l.product_id), (await productPhotoSets(ctx.db, [num(l.product_id)])).get(num(l.product_id)), o.imgBase);
  // « épuisé » instead of the form: the page's own choice, or Pilot Automations' « Plus de stock → stop »
  const hide = l.stock_mode === 'hide' || (await autoSettings(ctx.db)).noStock.on;
  const s = await landingSettings(ctx.db);
  const pageUrl = o.url ?? (o.site ? `${o.site}/${await landingStore(ctx.db, s)}/${slug}` : '');
  const px = await pixelsOf(ctx.db, l, s.pixelId);
  const view: LandingView = {
    slug,
    title: l.title || pc.name,
    color: l.color,
    price: shownPriceOf(numOrNull(l.price), pc),
    oldPrice: numOrNull(l.old_price),
    description: l.description,
    descImages: await descriptionImages(ctx.db, String(l.description ?? ''), o.imgBase),
    ...(await whyView(ctx.db, s.why, o.imgBase)),
    variantLabel: l.variant_label || 'اللون',
    variants: viewVariants(l, pc, hide),
    ...(pc.options ? { options: pc.options } : {}),
    soldOut: (hide && pc.soldOut) || pc.allOff,
    images: viewImages(refs, await imageRows(ctx.db, refs, !o.imgBase), o.imgBase),
    fees: pc.fees,
    ...(Object.keys(pc.variantFee).length ? { feeSets: pc.feeSets, variantFee: pc.variantFee } : {}),
    shopName: pc.shopName,
    shopLogo: pc.shopLogo,
    // the pixel only on the real page: never in Pilotix (preview, demo), whose visits are not customers, nor for a team
    // browser (Réglages › « Team et fournisseurs »: what the team does on the pages is never sent to Meta or TikTok)
    pixelId: o.mode === 'live' && !o.team ? px.meta.join(',') : '',
    tiktokId: o.mode === 'live' && !o.team ? px.tiktok.join(',') : '',
    whatsapp: whatsappOf(readJson<{ on: boolean; number?: string; label?: string; message?: string }>(l.whatsapp), s.whatsapp),
    productId: num(l.product_id),
    // the shop's own Cloudflare keys, else the widget Pilotix keeps for the address the page is served at
    turnstileKey: o.mode === 'live' ? String(s.turnstileSiteKey ?? '').trim() || ((await ctx.server?.turnstileSite?.(hostOf(pageUrl || o.post))) ?? '') : '',
    // Marketing › Campagnes: the customer may ask for the shop's offers on WhatsApp
    waOptin: (await campaignSettings(ctx.db)).formOptin,
    // Referral › Code promo: the optional code field
    promo: (await promoSettings(ctx.db)).enabled,
  };
  // serving the page counts nothing (views, unique visitors, catalog results, the group's click): the page says when it
  // is in front of a person (pageSeen); a team browser gets no address to say it
  const group = o.group ? await groupOf(ctx.db, o.group, num(l.id), o.mode === 'live', false) : null;
  const html = renderLanding(view, {
    mode: o.mode,
    post: o.post,
    geo: o.geo,
    lead: o.lead ?? '',
    viewId: randomId(),
    challenge: await makeChallenge(ctx.db, slug, ctx.now()),
    bits: LANDING_POW_BITS,
    url: pageUrl || undefined,
    group: group ?? undefined,
    icon: await landingIconUrl(ctx.db, o.imgBase),
    seen: o.mode === 'live' && !o.team ? o.seen : undefined,
  });
  return { html, link: o.imgBase ? landingPreloadLink(view) : null };
}

/**
 * The shop in short (llmstxt.org's shape) — a title, one line about the shop, and a link to every live landing page with
 * its price and the start of its description. Served as /llms.txt for AI assistants until 3 Dec 2026, now never given
 * out (the owner: « I don't want any page to give information »; shared › pageshield.ts): the server reads only its
 * title line, the name on a shop's home.
 */
export async function landingLlms(db: Db, site: string, pagesBase?: string): Promise<string> {
  const base = pagesBase ?? `${site}/${await landingStore(db)}/`;
  const shop = await getSetting(db, 'shop');
  const rows = await db.query(
    `SELECT l.slug, COALESCE(NULLIF(l.title, ''), p.name) AS title, COALESCE(NULLIF(p.price, 0), l.price, 0) AS price, l.description
     FROM landing_pages l JOIN products p ON p.id = l.product_id WHERE l.active AND p.active ORDER BY l.id`,
  );
  const md = (t: string) => t.replace(/[\[\]\\]/g, (c) => `\\${c}`).replace(/\s+/g, ' ').trim();
  const name = md(String(shop.name || 'Boutique')) || 'Boutique';
  const lines = [`# ${name}`, '', `> ${name} — boutique en ligne en Algérie : livraison dans les 58 wilayas, paiement à la livraison.`, ''];
  if (rows.length) {
    lines.push('## Produits', '');
    for (const r of rows) {
      const about = md(landingMetaDescription({ title: String(r.title), price: num(r.price), description: r.description ?? '' }));
      lines.push(`- [${md(String(r.title))}](${base}${r.slug}): ${landingPrice(num(r.price))}${about ? ` — ${about}` : ''}`);
    }
    lines.push('');
  }
  return lines.join('\n');
}

/** communes of a wilaya for the page: [French name (kept on the order), Arabic name, its old Arabic name when the name
 *  changed a lot in 2026 (shown in brackets: the phone's own list cannot write it small)] */
export const landingCommunes = (wilayaId: number): string[][] =>
  communeListOf(wilayaId).map((c) => (c.before?.ar ? [c.fr, c.ar, c.before.ar] : [c.fr, c.ar]));

// ---------------------------------------------------------------- what a page sends
// `.optional()` before each `.transform`: Zod 4 refuses a missing field typed `z.any()`, Zod 3 gave it `undefined` (P1-06b2)
const str = (n: number) => z.any().optional().transform((v) => (v === null || v === undefined || typeof v === 'object' ? '' : String(v)).slice(0, n));
const int = (d: number | null) => z.any().optional().transform((v) => (v === null || v === undefined || v === '' || !isFinite(Number(v)) ? d : Math.trunc(Number(v))));
/**
 * the ad link's parameters (utm_*, fbclid, ad / ad set / campaign ids, a catalog ad's network): 14 keys at most, short
 * strings only, plus up to MAX_LOOSE numbers that look like Meta's ids under a name Pilotix does not know (Meta's own,
 * added to the link when the ad has no URL parameters of its own: withAdIds finds what they are)
 */
const UTM_KEYS = ['utm_source', 'utm_medium', 'utm_campaign', 'utm_term', 'utm_content', 'utm_id', 'fbclid', 'ttclid', 'gclid', 'ad_id', 'adset_id', 'campaign_id', 'placement', 'px_cat'];
/** a Meta campaign, ad set or ad id: a long number (today 18 digits, 120…) */
export const META_ID = /^\d{12,20}$/;
const MAX_LOOSE = 6;
const LOOSE_KEY = /^[A-Za-z][A-Za-z0-9_.-]{0,39}$/;
/**
 * Meta's own numbers when the ad has none of Pilotix's ids: Meta adds them to the link of an ad without URL parameters
 * (utm_campaign = the campaign, utm_term = the ad set, utm_content = the ad, as advertisers saw them; Meta AI, 21 Nov
 * 2026, could not say their names). Only numbers count, never a name; Pilotix's own ids always come first. The order
 * says it (px_ids 'meta'), so the shop sees Meta's numbers really arrive (Réglages › « Automatique sur vos pubs »).
 */
export function metaIdsOf(u: Record<string, string> | null): Record<string, string> | null {
  if (!u) return u;
  const out = { ...u };
  let got = false;
  const fill = (key: 'ad_id' | 'adset_id' | 'campaign_id', from: string) => {
    // an id of Pilotix's already there (a number) stays; an empty one or one Meta did not fill (« {{ad.id}} ») does not
    if (/^\d+$/.test(out[key] ?? '') || !META_ID.test(out[from] ?? '')) return;
    out[key] = out[from];
    got = true;
  };
  fill('ad_id', 'utm_content');
  fill('adset_id', 'utm_term');
  fill('campaign_id', 'utm_campaign');
  if (got) out.px_ids = 'meta';
  return out;
}
const utmOf = z.any().optional().transform((v): Record<string, string> | null => {
  if (!v || typeof v !== 'object' || Array.isArray(v)) return null;
  const out: Record<string, string> = {};
  for (const k of UTM_KEYS) {
    const x = (v as Record<string, unknown>)[k];
    if (typeof x === 'string' && x.trim()) out[k] = x.trim().slice(0, k === 'fbclid' || k === 'gclid' || k === 'ttclid' ? 500 : 200);
  }
  let loose = 0;
  for (const [k, x] of Object.entries(v as Record<string, unknown>)) {
    if (loose >= MAX_LOOSE) break;
    if (UTM_KEYS.includes(k) || k === 'px_ids' || !LOOSE_KEY.test(k) || typeof x !== 'string' || !META_ID.test(x.trim())) continue;
    out[k] = x.trim();
    loose++;
  }
  return Object.keys(out).length ? metaIdsOf(out) : null;
});

/** the keys whose numbers are already understood (the others may be Meta's own ids under a name Pilotix does not know) */
const UNDERSTOOD = new Set(['ad_id', 'adset_id', 'campaign_id', 'utm_content', 'utm_term', 'utm_campaign', 'fbclid', 'gclid', 'ttclid', 'px_ids']);

/**
 * The ad an order came from, completed from what Pilotix knows of the shop's ads (read from Meta every 15 minutes):
 * a number under a name Pilotix does not know that is one of the shop's ads, ad sets or campaigns; an ad's ad set; an
 * ad set's campaign. So an order finds its ad with any one of the three ids. Marked px_ids 'found' when it helped.
 */
export async function withAdIds(db: Db, u: Record<string, string> | null): Promise<Record<string, string> | null> {
  if (!u) return u;
  const out = { ...u };
  const ok = (v: string | undefined) => !!v && META_ID.test(v);
  // an id the link already carries (a number) is never replaced
  const has = (v: string | undefined) => !!v && /^\d+$/.test(v);
  let found = false;
  const first = async (sql: string, ids: string[]) => (ids.length ? ((await db.query(sql, [ids]))[0] ?? null) : null);
  const loose = [...new Set(Object.entries(out).filter(([k, v]) => !UNDERSTOOD.has(k) && ok(v)).map(([, v]) => v))];
  if (loose.length && !has(out.ad_id)) {
    const r = await first(`SELECT id FROM ads WHERE id = ANY($1::text[]) LIMIT 1`, loose);
    if (r) {
      out.ad_id = String(r.id);
      found = true;
    }
  }
  if (loose.length && !has(out.adset_id)) {
    const r = await first(`SELECT id FROM adsets WHERE id = ANY($1::text[]) LIMIT 1`, loose);
    if (r) {
      out.adset_id = String(r.id);
      found = true;
    }
  }
  if (loose.length && !has(out.campaign_id)) {
    const r = await first(`SELECT id FROM ad_campaigns WHERE id = ANY($1::text[]) LIMIT 1`, loose);
    if (r) {
      out.campaign_id = String(r.id);
      found = true;
    }
  }
  if (has(out.ad_id) && !has(out.adset_id)) {
    const r = await first(`SELECT adset_id FROM ads WHERE id = ANY($1::text[]) LIMIT 1`, [out.ad_id]);
    if (has(r?.adset_id ? String(r.adset_id) : '')) {
      out.adset_id = String(r.adset_id);
      found = true;
    }
  }
  if (has(out.adset_id) && !has(out.campaign_id)) {
    const r = await first(`SELECT campaign_id FROM adsets WHERE id = ANY($1::text[]) LIMIT 1`, [out.adset_id]);
    if (has(r?.campaign_id ? String(r.campaign_id) : '')) {
      out.campaign_id = String(r.campaign_id);
      found = true;
    }
  }
  if (found && !out.px_ids) out.px_ids = 'found';
  return out;
}
/** what the server knows of the visitor (never from the page itself) */
const Meta = z
  .object({ ip: str(64), ua: str(500), country: str(4), city: str(80), region: str(80), asn: str(16), fbp: str(200), fbc: str(600), url: str(500) })
  .partial()
  .default({});

/** Everything a page sends with an order. Lenient on purpose: a strange value is a signal for the score, not an error the sender sees. */
export const SubmitInput = z.object({
  slug: z.string().max(80),
  name: str(200),
  phone: str(40),
  wilaya: int(0),
  commune: str(120),
  variant: int(null),
  qty: int(1),
  /** one line per piece when the customer picked a variant for each (« M / Rouge » ×1, « L / Noir » ×1) */
  items: z
    .any()
    .optional()
    .transform((v) =>
      (Array.isArray(v) ? v.slice(0, 20) : [])
        .map((x: any) => ({ variant: Number.isFinite(Number(x?.variant)) ? Math.trunc(Number(x.variant)) : null, qty: Math.trunc(Number(x?.qty)) || 0 }))
        .filter((x: { qty: number }) => x.qty >= 1 && x.qty <= 99),
    ),
  hp: str(500),
  /** Referral › Code promo: the welcome code typed (optional) */
  promo: str(30),
  ch: str(200),
  pw: str(40),
  t: int(null),
  ki: int(null),
  wd: z.any().optional().transform((v) => v === true),
  /** how the visitor used the page: scroll depth 0–100, phone pasted, time zone, touch points (newer pages) */
  sc: int(null),
  ps: z.any().optional().transform((v) => v === true),
  tz: str(60),
  mt: int(null),
  /** Cloudflare Turnstile's token (when the shop turned it on), and the site key the page used */
  tt: str(2100),
  tk: str(100),
  fp: str(64),
  did: str(64),
  vid: str(40),
  utm: utmOf,
  fbp: str(200),
  fbc: str(600),
  /** TikTok's browser cookie (_ttp) */
  ttp: str(200),
  url: str(500),
  /** ticked « offers on WhatsApp » (Marketing › Campagnes) */
  wo: z.any().optional().transform((v) => v === true),
  meta: Meta,
});

/** What the page sends while the customer fills the form (a valid phone typed): the abandoned order, if no order follows. */
export const CaptureInput = SubmitInput.pick({ slug: true, name: true, phone: true, wilaya: true, commune: true, variant: true, qty: true, hp: true, ch: true, fp: true, did: true, vid: true, utm: true, fbp: true, fbc: true, ttp: true, url: true, meta: true });

/** What a page says when it is in front of a person (« …/lp/<page>/seen »). Lenient: a strange value counts nothing, never an error. */
export const SeenInput = z.object({
  slug: z.string().max(80),
  /** the page view's id (randomId): the server's PageView / ViewContent carry the browser pixel's ids */
  vid: str(40),
  /** a product page's challenge: proof that this server sent the page, less than 6 hours ago */
  ch: str(120),
  /** the page's address as the browser shows it (the ad link's fbclid, px_cat, the group it came from) */
  url: str(600),
  fbp: str(200),
  fbc: str(600),
  /** the browser's anonymous code (the server's cookie, none for robots): a unique visitor for the day */
  visitor: str(40),
  /** a team browser (Réglages › « Team et fournisseurs »; the server's cookie): counted nowhere */
  team: z.boolean().optional(),
  meta: Meta,
});
/** what the server knows of robots that run a page (BOT_UA) and Meta's own (they check an ad's page) */
const ROBOT_UA = /facebookexternalhit|facebot|meta-externalagent|bytespider/i;
/** the parameters of the page's address that a visit needs: the ad's click, a catalog ad's network, the group */
function seenParams(url: string): { fbclid: string | null; cat: 'meta' | 'tiktok' | null; group: string | null } {
  let p: URLSearchParams;
  try {
    p = new URL(url).searchParams;
  } catch {
    return { fbclid: null, cat: null, group: null };
  }
  const cat = p.get('px_cat');
  const g = p.get('g') ?? '';
  return { fbclid: (p.get('fbclid') ?? '').trim().slice(0, 500) || null, cat: cat === 'meta' || cat === 'tiktok' ? cat : null, group: /^[a-z0-9-]{2,60}$/.test(g) ? g : null };
}

/**
 * A page in front of a person: the page's script says it (live mode) when it shows, not hidden and not loaded in advance
 * (Facebook loads an ad's page before the tap; robots and link previews ask for pages too, and run no script). Then,
 * and only then: its views, its unique visitor of the day (conversion), a catalog ad's visit, a group's click, and the
 * visit sent to Meta by the server too (queueVisit). A team browser, a robot, a page offline or a product page whose
 * challenge this server did not make counts nothing.
 */
export async function pageSeen(ctx: Ctx, i: z.infer<typeof SeenInput>): Promise<{ counted: boolean; events: number }> {
  const none = { counted: false, events: 0 };
  const ua = i.meta.ua ?? '';
  if (i.team || !/^[0-9a-z]{8,20}$/.test(i.vid) || !ua || BOT_UA.test(ua) || ROBOT_UA.test(ua)) return none;
  const db = ctx.db;
  const now = ctx.now();
  const day = new Date(now + 3_600_000).toISOString().slice(0, 10);
  const q = seenParams(i.url);
  const visit = { vid: i.vid, url: i.url, ip: i.meta.ip ?? '', ua, fbp: i.meta.fbp || i.fbp, fbcCookie: i.meta.fbc ?? '', fbcSent: i.fbc, fbclid: q.fbclid };
  const l = await pageRowAt(db, i.slug);
  if (!l) {
    // a group page at that address (it has no form, so no challenge)
    const g = await groupRowAt(db, i.slug);
    if (!g || !g.active) return none;
    await db.query('UPDATE landing_groups SET views = views + 1 WHERE id = $1', [g.id]);
    return { counted: true, events: await queueVisit(ctx, g, { ...visit, slug: i.slug, landingId: null }) };
  }
  if (!l.active || (await checkChallenge(db, i.ch, i.slug, now)) === null) return none;
  await db.query('UPDATE landing_pages SET views = views + 1 WHERE id = $1', [l.id]);
  // a unique visitor: this browser once per page per day (in Algeria), for the conversion rate
  if (/^[a-z0-9]{12,40}$/.test(i.visitor)) await db.query('INSERT INTO landing_visits (landing_id, day, visitor) VALUES ($1, $2, $3) ON CONFLICT DO NOTHING', [l.id, day, i.visitor]);
  // from a catalog ad (its link carries ?px_cat=meta|tiktok): by day, product and network (Marketing › Catalogue › Résultats)
  if (q.cat)
    await db.query(
      `INSERT INTO catalog_visits (day, product_id, net, n) VALUES ($1, $2, $3, 1) ON CONFLICT (day, product_id, net) DO UPDATE SET n = catalog_visits.n + 1`,
      [day, num(l.product_id), q.cat],
    );
  // opened from a group (?g=<group>): a click of that group on this product
  if (q.group) await groupOf(db, q.group, num(l.id), true, true);
  const price = basePriceOf(numOrNull(l.price), num((await db.query('SELECT price FROM products WHERE id = $1', [l.product_id]))[0]?.price));
  return { counted: true, events: await queueVisit(ctx, l, { ...visit, slug: i.slug, landingId: num(l.id), productId: num(l.product_id), price }) };
}

export const arDigits = (s: string) => s.replace(/[٠-٩]/g, (c) => String(c.charCodeAt(0) - 0x660)).replace(/[۰-۹]/g, (c) => String(c.charCodeAt(0) - 0x6f0));
const plain = (s: string) => s.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/\b(province|wilaya|of)\b/g, '').replace(/[^a-z]/g, '');
const CITY_ALIAS: Record<string, number> = { algiers: 16, alger: 16, algeria: 16, oran: 31, wahran: 31, constantine: 25, annaba: 23, blida: 9, setif: 19, batna: 5, bejaia: 6, bougie: 6, tlemcen: 13, tiziouzou: 15, biskra: 7, ouargla: 30, djelfa: 17, chlef: 2, skikda: 21, jijel: 18, mostaganem: 27, boumerdes: 35, tipaza: 42, medea: 26, msila: 28, tiaret: 14, mascara: 29 };

/** wilaya of the IP from the host's geolocation headers (city or region), when it can be told */
export function ipWilaya(city: string, region: string): number | null {
  for (const raw of [city, region]) {
    const k = plain(raw || '');
    if (!k) continue;
    if (CITY_ALIAS[k]) return CITY_ALIAS[k];
    const i = WILAYAS.findIndex((w) => plain(w) === k);
    if (i >= 0) return i + 1;
  }
  return null;
}

/** an Algerian mobile number (05/06/07 + 8 digits) as typed, in Western or Arabic digits; null otherwise */
export const mobileOf = (raw: string): string | null => {
  const d = arDigits(raw).replace(/[^\d+]/g, '').replace(/^(\+|00)213/, '0');
  return /^0?[567]\d{8}$/.test(d) ? normalizePhone(d) : null;
};

/** the ad set an order came from: the ad link's adset_id (Meta's {{adset.id}}) */
const adsetOf = (utm: Record<string, string> | null) => (utm?.adset_id && /^\d{5,30}$/.test(utm.adset_id) ? utm.adset_id : null);

/** Meta's click id: the _fbc cookie, else made from the ad link's fbclid (fb.1.<ms>.<fbclid>). */
const fbcOf = (cookie: string, sent: string, utm: Record<string, string> | null, now: number) => cookie || sent || (utm?.fbclid ? `fb.1.${now}.${utm.fbclid}` : '');

export async function phoneHistory(db: Db, phone: string | null, look?: { name: string; wilayaId: number | null; commune: string; device: string | null }) {
  if (!phone) return { blacklisted: false, orders: 0, delivered: 0, returned: 0, cancelled: 0 };
  const c = (await db.query('SELECT id, blacklisted, blacklist_auto, delivered FROM customers WHERE phone = $1', [phone]))[0];
  // worked out live (not the stored count): the parcels refused since the last delivered one
  const refusals = c ? (await trustOf(db, num(c.id))).refusals : 0;
  // a number that never received a parcel and looks like a refuser
  const lookAlike = !!look && !c?.blacklisted && !num(c?.delivered) && !!(await lookAlikeOf(db, { phone, ...look }));
  const h = (
    await db.query(
      `SELECT count(*)::int AS n,
         count(*) FILTER (WHERE follow_status IN (${SQL_FOLLOW_DELIVERED}))::int AS d,
         count(*) FILTER (WHERE follow_status IN (${SQL_FOLLOW_BACK}))::int AS r,
         count(*) FILTER (WHERE conf_status = ANY($2))::int AS c
       FROM sales WHERE phone = $1`,
      [phone, CONF_DONE_BAD],
    )
  )[0];
  return {
    blacklisted: !!c?.blacklisted, orders: num(h?.n), delivered: num(h?.d), returned: num(h?.r), cancelled: num(h?.c),
    blacklistAuto: !!c?.blacklist_auto, refusals, lookAlike,
  };
}

export async function recentCounts(db: Db, a: { phone: string | null; productId: number; ip: string; device: string; now: number }) {
  const t = (ms: number) => isoAt(a.now - ms);
  const H = 3600_000;
  const r = (
    await db.query(
      `SELECT
         (SELECT count(*)::int FROM landing_submits WHERE $1::text IS NOT NULL AND phone = $1 AND at > $4) AS phone24h,
         (SELECT count(*)::int FROM landing_submits WHERE $1::text IS NOT NULL AND phone = $1 AND product_id = $2 AND verdict = 'block' AND at > $4)
           + (SELECT count(*)::int FROM sales o WHERE $1::text IS NOT NULL AND o.phone = $1 AND o.created_at > $4 AND EXISTS (SELECT 1 FROM order_items i WHERE i.order_id = o.id AND i.product_id = $2)
                AND NOT EXISTS (SELECT 1 FROM landing_leads x WHERE x.order_id = o.id AND x.auto_order)) AS dup,
         (SELECT count(*)::int FROM landing_submits WHERE $3 <> '' AND (ip = $3 OR ($8 <> '' AND ip LIKE $8 || '%')) AND at > $5) AS ip10m,
         (SELECT count(*)::int FROM landing_submits WHERE $3 <> '' AND (ip = $3 OR ($8 <> '' AND ip LIKE $8 || '%')) AND at > $6) AS ip1h,
         (SELECT count(*)::int FROM landing_submits WHERE fp = $7 AND at > $6) AS dev1h`,
      [a.phone, a.productId, a.ip, t(24 * H), t(10 * 60_000), t(H), a.device, ipPrefix(a.ip)],
    )
  )[0];
  return { phone24h: num(r.phone24h), phoneSameProduct24h: num(r.dup), ip10m: num(r.ip10m), ip1h: num(r.ip1h), device1h: num(r.dev1h) };
}

/** the device marks agents left (« fausse commande », « concurrent »): fraud_marks */
export async function deviceMarks(db: Db, device: string, fphash: string | null, phone: string | null, now: number): Promise<{ competitor: boolean; fake30d: number; victimDevices: number }> {
  // a mark follows the device key AND the browser fingerprint: a new stored id (cleared / private browser) is still caught
  const same = `(value = $1 AND $1 <> '') OR ($4::text IS NOT NULL AND fphash = $4)`;
  const r = (
    await db.query(
      `SELECT bool_or(reason = 'competitor' AND (${same})) AS c, count(*) FILTER (WHERE reason = 'fake' AND (${same}) AND at > $2)::int AS f,
              count(DISTINCT device) FILTER (WHERE $3::text IS NOT NULL AND phone = $3)::int AS v
       FROM fraud_marks WHERE kind = 'device' AND NOT lifted AND ((${same}) OR ($3::text IS NOT NULL AND phone = $3))`,
      [device, isoAt(now - 30 * 86_400_000), phone, fphash],
    )
  )[0];
  return { competitor: !!r?.c, fake30d: num(r?.f), victimDevices: num(r?.v) };
}

/** a full name as compared: lower case, single spaces; '' when it is not at least two words (a first name alone says nothing) */
const fullName = (n: string) => {
  const x = n.trim().toLowerCase().replace(/\s+/g, ' ');
  return x.split(' ').length >= 2 && x.length >= 5 ? x : '';
};

/**
 * The competitor's hands: other numbers from this device, numbers that differ only in their last two digits, one full
 * name for many numbers, a sudden wave of one product in one wilaya, many brand-new devices behind one address.
 */
export async function handCounts(db: Db, a: { phone: string | null; productId: number; ip: string; device: string; fphash: string | null; name: string; wilayaId: number; now: number }) {
  const t = (ms: number) => isoAt(a.now - ms);
  const H = 3600_000;
  const name = fullName(a.name);
  const r = (
    await db.query(
      `SELECT
         (SELECT count(DISTINCT phone)::int FROM landing_submits WHERE $2 <> '' AND fp = $2 AND phone IS NOT NULL AND phone IS DISTINCT FROM $1 AND at > $4) AS dn1,
         (SELECT count(DISTINCT phone)::int FROM landing_submits WHERE $2 <> '' AND fp = $2 AND phone IS NOT NULL AND phone IS DISTINCT FROM $1 AND at > $5) AS dn24,
         (SELECT count(DISTINCT phone)::int FROM landing_submits WHERE $14::text IS NOT NULL AND fphash = $14 AND phone IS NOT NULL AND phone IS DISTINCT FROM $1 AND at > $4) AS dnf1,
         (SELECT count(DISTINCT phone)::int FROM landing_submits WHERE $14::text IS NOT NULL AND fphash = $14 AND phone IS NOT NULL AND phone IS DISTINCT FROM $1 AND at > $5) AS dnf24,
         (SELECT count(DISTINCT phone)::int FROM landing_submits WHERE $1::text IS NOT NULL AND left(phone, 8) = left($1, 8) AND phone <> $1 AND at > $5) AS near,
         (SELECT count(*)::int FROM landing_submits WHERE $1::text IS NOT NULL AND left(phone, 8) = left($1, 8) AND phone <> $1 AND at > $5 AND ((fp = $2 AND $2 <> '') OR (ip = $3 AND $3 <> ''))) AS near_src,
         (SELECT count(DISTINCT phone)::int FROM (
            SELECT phone FROM sales WHERE $6 <> '' AND lower(customer_name) = $6 AND wilaya_id = $7 AND created_at > $8
            UNION ALL SELECT phone FROM landing_blocked WHERE $6 <> '' AND lower(customer_name) = $6 AND wilaya_id = $7 AND at > $8) x
          WHERE phone IS DISTINCT FROM $1) AS names,
         (SELECT count(DISTINCT fp)::int FROM landing_submits s WHERE $3 <> '' AND s.ip = $3 AND s.at > $9 AND s.fp <> $2
            AND NOT EXISTS (SELECT 1 FROM landing_submits p WHERE p.fp = s.fp AND p.at <= $9)) AS rain,
         (SELECT count(*)::int FROM landing_submits s WHERE s.product_id = $10 AND s.at > $11
            AND EXISTS (SELECT 1 FROM sales o WHERE o.id = s.order_id AND o.wilaya_id = $7)) AS wave_now,
         (SELECT count(*)::int FROM sales o WHERE o.wilaya_id = $7 AND o.channel = 'landing' AND o.created_at > $12 AND o.created_at <= $13
            AND EXISTS (SELECT 1 FROM order_items i WHERE i.order_id = o.id AND i.product_id = $10)) AS wave_week`,
      [a.phone, a.device, a.ip, t(H), t(24 * H), name, a.wilayaId || 0, t(7 * 24 * H), t(10 * 60_000), a.productId, t(30 * 60_000), t(7 * 24 * H), t(H), a.fphash],
    )
  )[0];
  // the usual pace of this product in this wilaya: orders per half hour over the last week (the last hour aside)
  const usual = num(r.wave_week) / (7 * 48 - 2);
  const waveNow = num(r.wave_now);
  return {
    deviceNumbers1h: num(r.dn1),
    deviceNumbers24h: num(r.dn24),
    deviceNumbersFp1h: num(r.dnf1),
    deviceNumbersFp24h: num(r.dnf24),
    nearPhones24h: num(r.near),
    nearSameSource: num(r.near_src) > 0,
    nameOtherPhones7d: num(r.names),
    wilayaWave: waveNow >= 10 && waveNow >= 3 * Math.max(usual, 2),
    newDevicesIp10m: num(r.rain),
  };
}

/** the usual biggest quantity of a product (the 95th percentile of its last 90 days), when it has 20 orders or more */
async function usualQty(db: Db, productId: number, now: number): Promise<number | null> {
  const r = (
    await db.query(
      `SELECT count(*)::int AS n, percentile_disc(0.95) WITHIN GROUP (ORDER BY i.qty) AS q
       FROM order_items i JOIN sales o ON o.id = i.order_id WHERE i.product_id = $1 AND o.created_at > $2`,
      [productId, isoAt(now - 90 * 86_400_000)],
    )
  )[0];
  return num(r?.n) >= 20 ? Math.max(1, num(r.q)) : null;
}

/** the host of an address ('' when it is not one) */
const hostOf = (u: string) => {
  try {
    return new URL(u).hostname;
  } catch {
    return '';
  }
};

/**
 * Cloudflare Turnstile: 'off' when there is nothing to check with (no keys, the server cannot ask Cloudflare, the page
 * could not load Cloudflare's script on a slow line), else what Cloudflare says. The shop's own keys first; otherwise
 * the widget Pilotix keeps for every shop (the page says which site key it used).
 */
async function turnstileOf(ctx: Ctx, token: string, siteKey: string, ip: string): Promise<'ok' | 'fail' | 'off'> {
  if (!token) return 'off';
  const s = await landingSettings(ctx.db);
  const own = String(s.turnstileSiteKey ?? '').trim();
  if (own && (!siteKey || siteKey === own)) {
    const verify = ctx.server?.turnstile;
    const key = String((await ctx.db.query(`SELECT value FROM settings WHERE key = $1`, [LANDING_TURNSTILE_SECRET]))[0]?.value ?? '');
    if (!verify || !key) return 'off';
    const ok = await verify(key, token, ip).catch(() => null);
    return ok === null ? 'off' : ok ? 'ok' : 'fail';
  }
  const check = ctx.server?.turnstileCheck;
  if (!siteKey || !check) return 'off';
  const ok = await check(siteKey, token, ip).catch(() => null);
  return ok === null ? 'off' : ok ? 'ok' : 'fail';
}

/** they came from an ad: Meta's click id or the ad link's parameters */
const fromAdOf = (utm: Record<string, string> | null, fbc: string) =>
  !!(fbc || utm?.fbclid || utm?.ad_id || utm?.adset_id || utm?.gclid || utm?.ttclid || /^(facebook|fb|ig|instagram|msg|messenger|an|th|threads|meta|tiktok)$/i.test(utm?.utm_source ?? ''));

// Known data-center / hosting / VPN networks (ASN). A real COD customer orders from a phone carrier or home ISP, never
// from these. Cloudflare must pass the visitor's ASN in the header X-Visitor-ASN (a free Transform Rule: set it to
// ip.src.asnum). Without that header this list does nothing — the signal is simply off, nothing breaks.
const HOSTING_ASNS = new Set<number>([
  16509, 14618, 8987, // Amazon AWS
  15169, 396982, 19527, // Google Cloud
  8075, 8068, 8069, // Microsoft Azure
  16276, 35540, // OVH
  14061, // DigitalOcean
  24940, 213230, // Hetzner
  63949, 48429, // Akamai / Linode
  20473, // Vultr / Choopa
  9009, 51852, // M247
  51167, // Contabo
  45102, 37963, 132203, // Alibaba / Tencent
  199524, 60068, 9009, // G-Core / CDN77 / M247
]);
/** true when the visitor's network is a known data-center / VPN (server-detected; the page cannot fake it) */
function isHostingAsn(asn?: string): boolean {
  const n = Number(String(asn ?? '').replace(/[^0-9]/g, ''));
  return !!n && HOSTING_ASNS.has(n);
}

/** The ad an order came from: its ad set, else its ad, else the campaign name of the link; null when not from an ad. */
export const campaignOf = (utm: Record<string, string> | null | undefined): string | null => utm?.adset_id || utm?.ad_id || utm?.utm_campaign || null;

/**
 * Learns from deliveries, per ad set: of this ad set's orders of the last 7 days that agents finished (confirmed,
 * cancelled, fake…), how many were found fake or a wrong number. A wave of fake orders through one ad shows here, even
 * when each order, alone, looks like a real customer (real names, real numbers). null: not from an ad.
 */
export async function campaignCounts(db: Db, campaign: string | null, now: number): Promise<{ decided: number; fake: number } | null> {
  if (!campaign) return null;
  const r = (
    await db.query(
      `SELECT count(*) FILTER (WHERE o.conf_status IN ('confirmed','no_stock','cancelled','duplicate','wrong_number','fake'))::int AS decided,
              count(*) FILTER (WHERE o.conf_status IN ('fake','wrong_number'))::int AS fake
         FROM landing_submits s JOIN orders o ON o.id = s.order_id
        WHERE s.order_id IS NOT NULL AND s.at > $2
          AND COALESCE(NULLIF(s.utm->>'adset_id', ''), NULLIF(s.utm->>'ad_id', ''), NULLIF(s.utm->>'utm_campaign', '')) = $1`,
      [campaign, isoAt(now - 7 * 86_400_000)],
    )
  )[0];
  return { decided: num(r?.decided), fake: num(r?.fake) };
}

/** French labels of the reasons, for an order's internal note (the app shows its own translated labels). */
export const FRAUD_LABELS_FR: Record<string, string> = {
  honeypot: 'champ piège rempli', phone_invalid: 'téléphone invalide', phone_repeat: 'téléphone répétitif', phone_sequence: 'téléphone en suite', phone_pattern: 'téléphone à motif (0660606060)',
  name_link: 'lien dans le nom', name_digits: 'chiffres dans le nom', name_short: 'nom trop court', name_repeat: 'lettres répétées', name_keyboard: 'nom tapé au hasard',
  name_gibberish: 'nom incohérent', no_challenge: 'page non chargée normalement', too_fast: 'envoyé en moins de 3 s', fast: 'envoyé très vite', pow_missing: 'preuve JavaScript absente',
  pow_bad: 'preuve JavaScript fausse', pow_replay: 'preuve déjà utilisée', no_typing: 'aucune saisie au clavier', ua_empty: 'navigateur inconnu', ua_bot: 'robot / navigateur automatisé',
  webdriver: 'navigateur piloté', duplicate: 'même produit déjà commandé (24 h)', phone_burst: 'beaucoup de commandes de ce numéro', ip_burst: 'rafale depuis la même adresse IP',
  ip_many: 'beaucoup de commandes de la même IP', device_burst: 'rafale depuis le même appareil', blacklisted: 'numéro en liste noire', returns_many: 'refuse souvent ses colis',
  returns_some: 'déjà un colis retourné', cancels_many: 'commandes souvent annulées', good_customer: 'bon client (livré)', qty_high: 'quantité très élevée', qty_some: 'quantité élevée',
  ip_abroad: 'IP hors d’Algérie', ip_wilaya: 'IP d’une autre wilaya', form_invalid: 'formulaire incomplet', recent_block: 'numéro bloqué comme faux (24 h)',
  turnstile_fail: 'Cloudflare : robot', no_turnstile: 'contrôle Cloudflare non effectué', ip_hosting: 'réseau data-center / VPN (pas un client réel)', returns_serial: 'plusieurs colis refusés, aucun livré',
  shared_bad: 'réseau Pilotix : signalé par 2 autres vendeurs ou plus', campaign_bad: 'pub attaquée : la plupart de ses commandes récentes étaient fausses', mask_touch: 'téléphone sans écran tactile (masque)', mask_tz: 'fuseau horaire étranger', device_numbers: 'plusieurs numéros depuis le même appareil',
  device_two: 'deux numéros depuis le même appareil', device_numbers_fp: 'plusieurs numéros depuis le même appareil (même empreinte)', name_junk: 'nom bidon (test, azerty…)', name_oneword: 'un seul mot comme nom', phone_near: 'numéros presque identiques', name_reused: 'même nom, numéros différents', wilaya_wave: 'vague de commandes dans cette wilaya',
  device_rain: 'beaucoup de nouveaux appareils, même adresse', device_competitor: 'appareil marqué « concurrent »', device_fake_again: 'appareil déjà 2 fois en fausse commande',
  device_fake: 'appareil déjà en fausse commande', phone_victim: 'numéro utilisé dans de fausses commandes (vérifiez que c’est bien lui)', no_browse: 'directement au formulaire', read_page: 'a lu la page', phone_pasted: 'numéro collé', from_ad: 'vient de la pub',
  not_from_ad: 'ne vient pas de la pub', qty_unusual: 'quantité inhabituelle', merged: 'commande renvoyée : fusionnée',
  refused_once: 'a déjà refusé un colis', refused_twice: 'a refusé 2 colis (stop-desk uniquement)', refuser_blocked: 'refuse ses colis (liste noire automatique)',
  looks_like: 'ressemble à un client qui refuse ses colis',
  supplier: 'numéro d’un fournisseur (Landing pages › Réglages)',
};
export const reasonsText = (rs: FraudReason[]) => rs.filter((r) => r.points > 0).map((r) => FRAUD_LABELS_FR[r.code] ?? r.code).join(', ');

/** An order of this number for this lead's product, in the last 24 h before the lead or after it: not an abandoned order. */
const ORDERED = (a: string) =>
  `EXISTS (SELECT 1 FROM orders o JOIN order_items oi ON oi.order_id = o.id WHERE o.phone = ${a}.phone AND oi.product_id = ${a}.product_id AND o.created_at >= ${a}.at - interval '24 hours')`;

/**
 * The customer ordered (or was blocked as fake): what they typed on this page is closed — by number, and by page view
 * or device (a number corrected while typing leaves no stray lead) — and a fake one's Meta event is dropped.
 */
async function closeLeads(db: Db, k: { phone: string; landingId: number; viewId: string; device: string }, status: 'converted' | 'blocked', orderId: number | null, cut: string) {
  const leads = await db.query(
    `UPDATE landing_leads SET status = $2, order_id = COALESCE($3, order_id), handled_at = now(),
       abandoned_at = COALESCE(abandoned_at, CASE WHEN last_at < $4::timestamptz THEN last_at END)
     WHERE status IN ('open','abandoned') AND (phone = $1 OR (landing_id = $5 AND (($6 <> '' AND view_id = $6) OR device = $7))) RETURNING id`,
    [k.phone, status, orderId, cut, k.landingId, k.viewId, k.device],
  );
  const ids = leads.map((r: any) => num(r.id));
  if (!ids.length) return;
  // a blocked (fake) submit is not even a start of checkout for Meta
  if (status === 'blocked') await db.query(`UPDATE meta_events SET status = 'skipped', error = 'Commande bloquée (fausse)' WHERE lead_id = ANY($1) AND status = 'queued'`, [ids]);
}

/**
 * The customer validated the page after an abandoned order was added. While the draft is still in confirmation,
 * mark it as a duplicate and attach its lead to the customer's completed order.
 */
async function replaceAbandonedOrder(db: Db, phone: string, productId: number, newOrderId: number, newRef: string, now: number) {
  const old = await db.query(
    // (still waiting to be called — new, or called without an answer yet — never one confirmed or cancelled)
    `SELECT o.id, o.conf_status FROM orders o
     WHERE o.phone = $1 AND o.conf_status IN ('new', 'to_check', 'no_answer', 'busy', 'callback', 'postponed') AND o.follow_status IS NULL AND o.id <> $3 AND o.created_at > $4 AND o.source LIKE '% · abandonnée'
       AND EXISTS (SELECT 1 FROM order_items i WHERE i.order_id = o.id AND i.product_id = $2)`,
    [phone, productId, newOrderId, isoAt(now - 86_400_000)],
  );
  for (const r of old) {
    const was = String(r.conf_status);
    const done = await db.query(`UPDATE orders SET conf_status = 'duplicate', locked_by = NULL, locked_until = NULL, updated_at = now(), version = version + 1 WHERE id = $1 AND conf_status = $2 RETURNING id`, [r.id, was]);
    if (!done.length) continue;
    await addEvent(db, num(r.id), null, 'conf_status', was, 'duplicate', `Le client a validé lui-même la commande ${newRef}`);
    await db.query(`UPDATE landing_leads SET order_id = $2 WHERE order_id = $1`, [r.id, newOrderId]);
    await db.query(
      `UPDATE meta_events SET order_id = $2 WHERE order_id = $1 AND platform = 'meta' AND event_name = 'Purchase'`,
      [r.id, newOrderId],
    );
  }
}

/** signals that point to a competitor's team: the agent asks a check question and ships after a second call */
export const TEAM_CODES = ['device_two', 'device_burst', 'phone_near', 'name_reused', 'wilaya_wave', 'device_rain', 'device_fake', 'no_browse', 'phone_pasted', 'qty_unusual'];

/** the note of a borderline order: the score and why, and what the agent does about it */
function reviewNote(r: { score: number; reasons: FraudReason[] }): string {
  const lines = [`⚠ Landing page : score anti-fraude ${r.score}/100 — ${reasonsText(r.reasons)}`];
  if (r.reasons.some((x) => x.points > 0 && TEAM_CODES.includes(x.code)))
    lines.push('🕵️ Peut-être un concurrent : demandez la wilaya et un repère près de chez lui ; n’expédiez qu’après un 2e appel le lendemain.');
  return lines.join('\n');
}

/**
 * The same customer has another order of a different product, still to call, from the last 48 h: both orders say so,
 * so one agent confirms them in one call and the depot can ship them in one parcel.
 */
async function linkSameCustomer(db: Db, phone: string, orderId: number, ref: string, now: number) {
  const others = await db.query(
    `SELECT id, ref FROM orders WHERE phone = $1 AND id <> $2 AND created_at > $3 AND conf_status = ANY($4) AND follow_status IS NULL AND NOT is_exchange ORDER BY id`,
    [phone, orderId, isoAt(now - 48 * 3600_000), CONF_TODO],
  );
  if (!others.length) return;
  const refs = others.map((o: any) => String(o.ref));
  const mine = `🧩 Même client : aussi ${refs.join(', ')} — confirmez-les dans le même appel, un seul colis si possible.`;
  await db.query(`UPDATE orders SET internal_note = concat_ws(E'\n', NULLIF(internal_note, ''), $2::text) WHERE id = $1`, [orderId, mine]);
  for (const o of others)
    await db.query(`UPDATE orders SET internal_note = concat_ws(E'\n', NULLIF(internal_note, ''), $2::text), updated_at = now(), version = version + 1 WHERE id = $1`, [
      o.id,
      `🧩 Même client : aussi ${ref} (nouvelle commande) — un seul appel, un seul colis si possible.`,
    ]);
}

export async function submitOrder(ctx: Ctx, i: z.infer<typeof SubmitInput>): Promise<{ ok: true; team?: true }> {
  const result = await ctx.db.tx((db) => recordSubmission(ctx, db, i));
  if (result.team) return { ok: true, team: true };
  const order = result.order;
  if (order) await finishCreatedOrder(ctx, order);
  ctx.emit({ type: 'orders', ...(order ? { id: order.id, data: { created: { ref: order.ref, channel: 'landing', agency: order.confAgencyId ?? null } } } : {}) });
  await afterChange(ctx);
  return { ok: true };
}

async function recordSubmission(ctx: Ctx, db: Db, i: z.infer<typeof SubmitInput>) {
  // the ad it came from, its three ids whichever ones the link carried
  i.utm = await withAdIds(db, i.utm);
  // a page opened before its address changed still sends its order (its former address leads to it)
  const l = await pageRowAt(db, i.slug, true);
  if (!l) throw notFound('Page introuvable');
  const productId = num(l.product_id);
  const pc = await productContext(db, productId);
  const s = await landingSettings(db);
  const now = ctx.now();
  const phoneRaw = arDigits(i.phone);
  const phone = mobileOf(i.phone);
  if (phone) await db.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [`landing-lead:${phone}:${productId}`]);
  const wilayaId = i.wilaya && i.wilaya >= 1 && i.wilaya <= 69 ? i.wilaya : 0;
  // the pieces: one variant each when the page sent them (the same variant twice is one line ×2), else the old way
  const asked = pc.variants.length && i.items?.length ? i.items : [{ variant: i.variant, qty: i.qty ?? 1 }];
  // at most LANDING_MAX_QTY pieces in one order (the owner, 4 Dec 2026): the page cannot ask for more; a page opened before
  // the rule, or a hand-made request, keeps the first ones, in the order the customer picked them
  let room = LANDING_MAX_QTY;
  const kept = asked
    .map((x) => {
      const q = Math.max(0, Math.min(x.qty, room));
      room -= q;
      return { ...x, qty: q };
    })
    .filter((x, k) => x.qty >= 1 || k === 0);
  const pieces: { variant: (typeof pc.variants)[number] | null; qty: number }[] = [];
  for (const x of kept) {
    const v = pc.variants.find((y) => y.id === x.variant) ?? null;
    const same = pieces.find((p) => p.variant?.id === v?.id && !!v);
    if (same) same.qty += x.qty;
    else pieces.push({ variant: v, qty: x.qty });
  }
  const qty = Math.max(1, Math.min(LANDING_MAX_QTY, pieces.reduce((n, p) => n + p.qty, 0)));
  const variant = pieces[0]?.variant ?? null;
  const ip = i.meta.ip ?? '';
  const device = i.did ? `d:${i.did}` : `f:${i.fp}:${ip}`;
  // the stable device fingerprint (survives a cleared or private browser), kept apart from the device key above
  const fphash = i.fp ? i.fp.slice(0, 24) : null;
  // Réglages › « Team et fournisseurs »: a team number's order is a test — never blocked, never an order, nothing sent
  // to Meta, counted nowhere (Protection › « Tests de l'équipe »); a supplier's is blocked further down
  const list = await listOf(db, phone);
  if (list === 'team' && phone) {
    await recordTest(
      db,
      {
        landingId: num(l.id),
        productId,
        variantId: variant?.id ?? (pc.variants.length ? null : pc.plainVariantId),
        qty,
        unitPrice: unitPriceOf(numOrNull(l.price), pc, variant?.id ?? null),
        name: i.name.trim().replace(/\s+/g, ' '),
        phone,
        wilayaId: wilayaId || null,
        commune: i.commune.trim(),
        fromAd: fromAdOf(i.utm, i.meta.fbc || i.fbc),
      },
      now,
    );
    // what they typed before is no abandoned order either (and its start of checkout is never sent)
    await closeLeads(db, { phone, landingId: num(l.id), viewId: i.vid, device }, 'blocked', null, abandonCutoff(s, now));
    return { team: true };
  }
  const servedMs = await checkChallenge(db, i.ch, i.slug, now);
  let pow: 'ok' | 'missing' | 'bad' | 'replay' = 'missing';
  if (i.pw && servedMs !== null) {
    pow = zeroBits(sha256Hex(`${i.ch}:${i.pw}`)) >= LANDING_POW_BITS ? 'ok' : 'bad';
    if (pow === 'ok') {
      const used = await db.query('SELECT phone FROM landing_submits WHERE challenge = $1', [i.ch]);
      // S-12a: the very same send again (a double tap, a slow network sending again: same proof, same number, waited
      // for under the customer's lock above) is the first one, already taken: nothing more, the same answer. Another
      // number on a used proof stays a replay (blocked).
      if (phone && used.some((r: any) => r.phone === phone)) return { order: undefined };
      if (used.length) pow = 'replay';
    }
  } else if (i.pw) pow = 'bad';

  // Confirmation must not change the decision to keep or replace an abandoned order mid-submit.
  if (phone) await db.query(
    `SELECT o.id FROM orders o WHERE o.phone = $1 AND o.created_at > $3 AND o.source LIKE '% · abandonnée'
       AND EXISTS (SELECT 1 FROM order_items i WHERE i.order_id = o.id AND i.product_id = $2)
       ORDER BY o.id FOR UPDATE`,
    [phone, productId, isoAt(now - 86_400_000)],
  );

  // the same customer sent this product again within 48 h and the first order is still waiting for its call: it is one
  // order, not two (the « duplicate » signal does not count then; an agent asks which quantity they want)
  const mergeInto = phone
    ? (
        await db.query(
          `SELECT o.id, o.ref, o.source, i.qty, i.variant_id FROM orders o JOIN order_items i ON i.order_id = o.id AND i.product_id = $2
           WHERE o.phone = $1 AND NOT o.is_exchange AND (
             (o.created_at > $3 AND o.conf_status = ANY($4) AND o.follow_status IS NULL AND COALESCE(o.source, '') NOT LIKE '% · abandonnée')
             OR (o.created_at > $5 AND o.source LIKE '% · abandonnée' AND NOT (o.conf_status = ANY($6))
                 AND (o.follow_status IS NOT NULL OR NOT (o.conf_status = ANY($4))))
           )
           ORDER BY o.id DESC LIMIT 1`,
          [phone, productId, isoAt(now - 48 * 3600_000), CONF_TODO, isoAt(now - 86_400_000), CONF_DONE_BAD],
        )
      )[0] ?? null
    : null;

  const result = scoreOrder(
    {
      name: i.name,
      phoneRaw,
      phone,
      qty,
      honeypot: i.hp,
      servedMs,
      clientMs: i.t,
      inputs: i.ki,
      pow,
      userAgent: i.meta.ua ?? '',
      webdriver: i.wd,
      recent: { ...(await recentCounts(db, { phone, productId, ip, device, now })), ...(await handCounts(db, { phone, productId, ip, device, fphash, name: i.name, wilayaId, now })) },
      history: await phoneHistory(db, phone, { name: i.name, wilayaId: wilayaId || null, commune: i.commune, device: device || null }),
      ipCountry: i.meta.country ? i.meta.country.toUpperCase() : null,
      ipWilaya: ipWilaya(i.meta.city ?? '', i.meta.region ?? ''),
      wilayaId,
      marks: await deviceMarks(db, device, fphash, phone, now),
      qtyUsual: await usualQty(db, productId, now),
      turnstile: await turnstileOf(ctx, i.tt, i.tk, ip),
      // the visitor's network is a data-center / VPN (server-seen ASN, cannot be faked by the page)
      hosting: isHostingAsn(i.meta.asn),
      // Pilotix manages Turnstile for every shop: if the robot check did not run here, that is itself a small warning
      turnstileExpected: !!ctx.server?.turnstile,
      // le réseau Pilotix: how many OTHER sellers ended badly with this number or this device (2 needed to count)
      shared: await sharedReputation(ctx, { phone, fphash }),
      // this ad set's recent orders, as the agents found them
      campaign: await campaignCounts(db, campaignOf(i.utm), now),
      behavior:
        i.sc === null
          ? null
          : { scroll: Math.max(0, Math.min(100, i.sc)), pasted: i.ps, tz: i.tz, touch: i.mt, fromAd: fromAdOf(i.utm, i.meta.fbc || i.fbc) },
    },
    (['relaxed', 'normal', 'strict'].includes(l.fraud_level) ? l.fraud_level : 'normal') as FraudLevel,
  );
  // a form the page itself would never send (no wilaya, no commune, no variant when there are some, a variant turned
  // OFF, every variant OFF: the page shows them sold out): a script.
  // A variant sold out since the page opened is still a real customer: it is ordered (the agent sets « sans stock »).
  if (!wilayaId || !i.commune.trim() || (pc.variants.length && pieces.some((p) => !p.variant)) || pc.allOff) {
    result.reasons.unshift({ code: 'form_invalid', points: 100 });
    result.score = 100;
    result.verdict = 'block';
  }
  // Réglages › « Fournisseurs »: a supplier's order is blocked whatever the rest says (the page still says « merci »)
  if (list === 'supplier') {
    result.reasons.unshift({ code: 'supplier', points: 100 });
    result.score = 100;
    result.verdict = 'block';
  }
  if (mergeInto && result.verdict !== 'block' && result.reasons.some((r) => r.code === 'duplicate')) {
    result.reasons = result.reasons.filter((r) => r.code !== 'duplicate');
    result.score = Math.max(0, Math.min(100, result.reasons.reduce((n, r) => n + r.points, 0)));
    result.verdict = verdictOf(result.score, false, result.reasons, (['relaxed', 'normal', 'strict'].includes(l.fraud_level) ? l.fraud_level : 'normal') as FraudLevel);
  }
  const unitPrice = unitPriceOf(numOrNull(l.price), pc, variant?.id ?? null);
  const variantId = variant?.id ?? (pc.variants.length ? null : pc.plainVariantId);
  const name = i.name.trim().replace(/\s+/g, ' ').slice(0, 120);
  const fbc = fbcOf(i.meta.fbc ?? '', i.fbc, i.utm, now);
  const fbp = i.meta.fbp || i.fbp;
  const keys = { phone: phone ?? '', landingId: num(l.id), viewId: i.vid, device };

  let orderId: number | null = null;
  let blockedId: number | null = null;
  let order: Awaited<ReturnType<typeof createOrder>> | undefined;
  let merged = false;
  if (result.verdict === 'block') {
    blockedId = num(
      (
        await db.query(
          `INSERT INTO landing_blocked (landing_id, product_id, variant_id, qty, unit_price, customer_name, phone, wilaya_id, commune, score, reasons, ip, user_agent, fp, utm, at)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16) RETURNING id`,
          [l.id, productId, variantId, qty, unitPrice, name, phone ?? phoneRaw.slice(0, 20), wilayaId || null, i.commune.trim(), result.score, JSON.stringify(result.reasons), ip || null,
            (i.meta.ua ?? '').slice(0, 300) || null, device, i.utm ? JSON.stringify(i.utm) : null, isoAt(now)],
        )
      )[0].id,
    );
    await closeLeads(db, keys, 'blocked', null, abandonCutoff(s, now));
  } else if (mergeInto) {
    // sent again: the first order stays the only one; what changed is written on it for the agent
    orderId = num(mergeInto.id);
    merged = true;
    const changes = [
      num(mergeInto.qty) !== qty ? `quantité ${qty} (avant ${num(mergeInto.qty)})` : '',
      pieces.length > 1
        ? `variantes ${pieces.map((p) => `${p.variant?.title ?? '—'} ×${p.qty}`).join(', ')}`
        : (numOrNull(mergeInto.variant_id) ?? null) !== (variantId ?? null) ? `variante ${variant?.title ?? '—'}` : '',
    ].filter(Boolean);
    const note = `🔁 Le client a renvoyé la commande depuis la landing page${changes.length ? ` avec ${changes.join(', ')} : demandez-lui laquelle il veut` : ' (même commande)'}.`;
    await db.query(`UPDATE orders SET internal_note = concat_ws(E'\n', NULLIF(internal_note, ''), $2::text), updated_at = now(), version = version + 1 WHERE id = $1`, [orderId, note]);
    await addEvent(db, orderId, null, 'note', null, null, note);
    await closeLeads(db, keys, 'converted', orderId, abandonCutoff(s, now));
  } else {
    // borderline orders go to « Nouvelle » too, with the reasons in the note (the agent sees them before calling)
    const review = result.verdict === 'review';
    const o = await createOrder(
      ctx,
      {
        customerName: name.length >= 2 ? name : 'Client',
        phone: phone!,
        wilayaId,
        commune: i.commune.trim(),
        address: '',
        isStopdesk: false,
        channel: 'landing',
        source: `Landing · ${i.slug}`.slice(0, 120),
        utm: i.utm,
        items:
          pieces.length > 1
            ? pieces.map((p) => ({ productId, variantId: p.variant!.id, qty: p.qty, unitPrice: unitPriceOf(numOrNull(l.price), pc, p.variant!.id) }))
            : [{ productId, variantId, qty, unitPrice }],
        discount: 0,
        ...(i.promo ? { promoCode: i.promo } : {}),
        confirm: false,
        isExchange: false,
        internalNote: review ? reviewNote(result) : null,
      },
      db,
      { landingId: num(l.id), adsetId: adsetOf(i.utm), device: device || null, promoSoft: true, came: 'form' },
    );
    orderId = o.id;
    order = o;
    await closeLeads(db, keys, 'converted', o.id, abandonCutoff(s, now));
    await replaceAbandonedOrder(db, phone!, productId, o.id, o.ref, now);
    await linkSameCustomer(db, phone!, o.id, o.ref, now);
  }
  await db.query(
    `INSERT INTO landing_submits (landing_id, product_id, phone, ip, fp, challenge, verdict, score, order_id, blocked_id, at, ua, fbp, fbc, url, utm, reasons, merged, ttp, fphash)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20)`,
    [l.id, productId, phone, ip || null, device, servedMs !== null ? i.ch : null, result.verdict, result.score, orderId, blockedId, isoAt(now),
      (i.meta.ua ?? '').slice(0, 500) || null, fbp || null, fbc || null, (i.meta.url || i.url || '').slice(0, 500) || null, i.utm ? JSON.stringify(i.utm) : null,
      JSON.stringify(result.reasons), merged, i.ttp || null, fphash],
  );
  // the box « offers on WhatsApp » ticked, with an order taken (Marketing › Campagnes)
  if (i.wo && orderId && phone) await giveConsent(db, phone, 'form', isoAt(now));
  // Meta counts an accepted order at intake. The blocked branch never assigns an order id.
  // Keep TikTok's existing timing for orders sent to fraud review.
  if (orderId && !merged && purchaseMoment(s, l.purchase_at) === 'order') await queuePurchase(db, s, orderId, now, result.verdict !== 'allow');
  // Meta Lead: the form of a clear order, at once (a borderline one waits for the agent who confirms it)
  if (orderId && (!merged || String(mergeInto?.source).endsWith(' · abandonnée')) && result.verdict === 'allow') await queueLead(db, s, orderId, now);
  return { order };
}

export const OptinInput = z.object({ slug: z.string().min(2).max(60), ch: z.string().max(80), phone: z.string().max(30) });

/**
 * « Offers on WhatsApp » ticked on the thank-you screen, after the order. Consent only when this very page view (its
 * challenge) made an accepted order for this phone in the last hour; else nothing, with the same answer.
 */
export async function optinAfterOrder(ctx: Ctx, i: z.infer<typeof OptinInput>, now = Date.now()): Promise<{ ok: true }> {
  const phone = mobileOf(i.phone);
  if (!phone || !i.ch) return { ok: true };
  const hit = await ctx.db.query(
    `SELECT 1 FROM landing_submits s JOIN landing_pages l ON l.id = s.landing_id
     WHERE l.slug = $1 AND s.challenge = $2 AND s.phone = $3 AND s.order_id IS NOT NULL AND s.at > $4 LIMIT 1`,
    [i.slug, i.ch, phone, isoAt(now - 3_600_000)],
  );
  if (hit.length) await giveConsent(ctx.db, phone, 'form', isoAt(now));
  return { ok: true };
}

/** A number blocked as fake in the last day: what it types is not an abandoned order either. */
const recentlyBlocked = async (db: Db, phone: string, now: number) =>
  (
    await db.query(
      `SELECT 1 FROM landing_blocked WHERE phone = $1 AND status <> 'restored' AND at > $2
       UNION ALL SELECT 1 FROM landing_submits WHERE phone = $1 AND verdict = 'block' AND blocked_id IS NULL AND at > $2 LIMIT 1`,
      [phone, isoAt(now - 86_400_000)],
    )
  ).length > 0;

/**
 * What a customer typed, saved while they fill the form: their abandoned order if they leave without ordering. Cheap
 * on purpose (the page sends it after each pause): the page's signed challenge is required, a number blocked or that
 * already ordered this product is ignored, and one page view (or device) keeps one lead (a corrected digit updates it).
 */
export async function captureLead(ctx: Ctx, i: z.infer<typeof CaptureInput>): Promise<{ ok: true }> {
  const db = ctx.db;
  i.utm = await withAdIds(db, i.utm);
  const phone = mobileOf(i.phone);
  const ua = i.meta.ua ?? '';
  // robots are not customers: no abandoned order, no Meta event (and the answer is the same: nothing to learn)
  if (!phone || i.hp.trim() || BOT_UA.test(ua) || !ua.trim()) return { ok: true };
  const now = ctx.now();
  const at = await pageRowAt(db, i.slug, true);
  const l = at ? (await db.query('SELECT l.id, l.product_id, l.price, l.pixel_id, l.meta_pixels, l.tiktok_pixels, p.price AS p_price FROM landing_pages l JOIN products p ON p.id = l.product_id WHERE l.id = $1', [at.id]))[0] : null;
  if (!l || (await checkChallenge(db, i.ch, i.slug, now)) === null) return { ok: true };
  // a team number (it tests the page) or a supplier's (Réglages › « Team et fournisseurs »): never an abandoned order
  if (await listOf(db, phone)) return { ok: true };
  // blocked as fake, or already ordered this product (any channel) in the last day: not an abandoned order
  if (await recentlyBlocked(db, phone, now)) return { ok: true };
  if ((await db.query(`SELECT 1 FROM orders o JOIN order_items oi ON oi.order_id = o.id WHERE o.phone = $1 AND oi.product_id = $2 AND o.created_at > $3 LIMIT 1`, [phone, l.product_id, isoAt(now - 86_400_000)])).length)
    return { ok: true };
  const ip = i.meta.ip ?? '';
  const device = i.did ? `d:${i.did}` : `f:${i.fp}:${ip}`;
  const vars = await db.query(`SELECT id, title, price, active FROM product_variants WHERE product_id = $1 ORDER BY id`, [l.product_id]);
  const named = vars.filter((v: any) => v.active && v.title !== '');
  const variant = named.find((v: any) => num(v.id) === i.variant) ?? null;
  // a product without variants keeps its stock on its plain variant (as a submitted order does)
  const variantId = variant ? num(variant.id) : named.length ? null : numOrNull(vars.find((v: any) => v.active && v.title === '')?.id);
  const vPrice = numOrNull(variant?.price);
  const unitPrice = vPrice != null && vPrice > 0 ? vPrice : basePriceOf(numOrNull(l.price), num(l.p_price));
  const name = i.name.trim().replace(/\s+/g, ' ').slice(0, 120);
  const wilayaId = i.wilaya && i.wilaya >= 1 && i.wilaya <= 69 ? i.wilaya : null;
  const qty = Math.max(1, Math.min(LANDING_MAX_QTY, i.qty ?? 1));
  const fbc = fbcOf(i.meta.fbc ?? '', i.fbc, i.utm, now);
  const fbp = i.meta.fbp || i.fbp;
  const had = (
    await db.query(
      `SELECT id FROM landing_leads WHERE landing_id = $1 AND status IN ('open','abandoned') AND last_at > $2 AND (($3 <> '' AND view_id = $3) OR phone = $4) ORDER BY id DESC LIMIT 1`,
      [l.id, isoAt(now - 86_400_000), i.vid, phone],
    )
  )[0];
  if (had) {
    // the page sends the whole form each time: what it shows now replaces what was there (wilaya changed → its commune too)
    await db.query(
      `UPDATE landing_leads SET last_at = $2, status = 'open', phone = $3, customer_name = $4, wilaya_id = $5, commune = $6, variant_id = $7, qty = $8, unit_price = $9,
         fbp = COALESCE(NULLIF($10, ''), fbp), fbc = COALESCE(NULLIF($11, ''), fbc), utm = COALESCE($12, utm) WHERE id = $1 AND status IN ('open','abandoned')`,
      [had.id, isoAt(now), phone, name, wilayaId, i.commune.trim(), variantId, qty, unitPrice, fbp, fbc, i.utm ? JSON.stringify(i.utm) : null],
    );
    return { ok: true };
  }
  // a flood from one device or address is not 20 customers
  const flood = (
    await db.query(
      `SELECT (SELECT count(*) FROM landing_leads WHERE device = $1 AND at > $3) + (SELECT count(*) FROM landing_leads WHERE $2 <> '' AND (ip = $2 OR ($4 <> '' AND ip LIKE $4 || '%')) AND at > $3) AS n`,
      [device, ip, isoAt(now - 3600_000), ipPrefix(ip)],
    )
  )[0];
  if (num(flood?.n) >= 20) return { ok: true };
  const leadId = num(
    (
      await db.query(
        `INSERT INTO landing_leads (at, last_at, landing_id, product_id, variant_id, qty, unit_price, customer_name, phone, wilaya_id, commune, device, ip, ua, fbp, fbc, url, utm, view_id, ttp, fphash)
         VALUES ($1,$1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20) RETURNING id`,
        [isoAt(now), l.id, l.product_id, variantId, qty, unitPrice, name, phone, wilayaId, i.commune.trim(), device, ip || null, ua.slice(0, 500), fbp || null, fbc || null,
          (i.meta.url || i.url || '').slice(0, 500) || null, i.utm ? JSON.stringify(i.utm) : null, i.vid || null, i.ttp || null, i.fp ? i.fp.slice(0, 24) : null],
      )
    )[0].id,
  );
  // Meta: the customer started to order (the browser pixel sends the same event id: counted once). Sent a few minutes
  // later, so the event of a submit found fake meanwhile is dropped.
  const s = await landingSettings(db);
  const px = await pixelsOf(db, l, s.pixelId);
  for (const [platform, pixel] of [...px.meta.map((x) => ['meta', x] as const), ...px.tiktok.map((x) => ['tiktok', x] as const)])
    if (pixel)
      await db.query(
        `INSERT INTO meta_events (pixel_id, event_name, event_id, lead_id, landing_id, value, at, send_after, platform) VALUES ($1,'InitiateCheckout',$2,$3,$4,$5,$6,$7,$8)
         ON CONFLICT (pixel_id, event_name, event_id) DO NOTHING`,
        [pixel, i.vid ? `ic-${i.vid}` : `ic-lead-${leadId}`, leadId, l.id, unitPrice * qty, isoAt(now), isoAt(now + 3 * 60_000), platform],
      );
  return { ok: true };
}

/**
 * Is an abandoned order real? The same check as a submitted order, on what is known of it (no timing or proof of
 * work: the lead already carried the page's signed challenge). A number blocked as fake in the last day: blocked.
 */
async function leadVerdict(db: Db, a: any, now: number) {
  const l = (await db.query(`SELECT fraud_level FROM landing_pages WHERE id = $1`, [a.landing_id]))[0];
  const phone = String(a.phone);
  const r = scoreOrder(
    {
      // On a partial checkout the customer can leave before typing a name.
      name: String(a.customer_name ?? '').trim() || null,
      phoneRaw: phone,
      phone,
      qty: Math.max(1, num(a.qty)),
      honeypot: '',
      servedMs: 60_000,
      clientMs: null,
      inputs: null,
      pow: 'ok',
      userAgent: String(a.ua ?? ''),
      webdriver: false,
      recent: {
        ...(await recentCounts(db, { phone, productId: num(a.product_id), ip: String(a.ip ?? ''), device: String(a.device ?? ''), now })),
        ...(await handCounts(db, { phone, productId: num(a.product_id), ip: String(a.ip ?? ''), device: String(a.device ?? ''), fphash: a.fphash ? String(a.fphash) : null, name: String(a.customer_name ?? ''), wilayaId: num(a.wilaya_id), now })),
      },
      history: await phoneHistory(db, phone, { name: String(a.customer_name ?? ''), wilayaId: numOrNull(a.wilaya_id), commune: String(a.commune ?? ''), device: a.device ? String(a.device) : null }),
      ipCountry: null,
      ipWilaya: null,
      wilayaId: num(a.wilaya_id),
      marks: await deviceMarks(db, String(a.device ?? ''), a.fphash ? String(a.fphash) : null, phone, now),
    },
    (['relaxed', 'normal', 'strict'].includes(l?.fraud_level) ? l.fraud_level : 'normal') as FraudLevel,
  );
  if (await recentlyBlocked(db, phone, now)) {
    r.reasons.unshift({ code: 'recent_block', points: 100 });
    r.score = 100;
    r.verdict = 'block';
  }
  return r;
}

/** An abandoned order becomes a real one (Commandes › Nouvelle), inside the caller's transaction: by Pilotix or by a person. */
async function convertLead(ctx: Ctx, db: Db, a: any, auto: boolean, warn: string | null = null, eligibleForPurchase = false) {
  const phone = normalizePhone(a.phone);
  if (!phone) throw bad('Numéro de téléphone algérien invalide');
  const productId = num(a.product_id);
  if (!productId) throw bad('Produit de la landing page introuvable');
  // We already hold the lead row. Let a concurrent submit holding the customer lock proceed.
  const [lock] = await db.query('SELECT pg_try_advisory_xact_lock(hashtextextended($1, 0)) AS locked', [`landing-lead:${phone}:${productId}`]);
  if (!lock.locked) throw bad('Une commande est en cours pour ce client. Réessayez.');
  const existing = (await db.query(
    `SELECT o.id, o.ref FROM orders o WHERE o.phone = $1 AND o.created_at >= $3::timestamptz - interval '24 hours'
       AND EXISTS (SELECT 1 FROM order_items i WHERE i.order_id = o.id AND i.product_id = $2)
       ORDER BY o.id DESC LIMIT 1`,
    [phone, productId, a.at],
  ))[0];
  if (existing) {
    await db.query(`UPDATE landing_leads SET status = 'converted', order_id = $2, handled_at = now(), note = NULL WHERE id = $1`, [a.id, existing.id]);
    return { id: num(existing.id), ref: String(existing.ref), created: false };
  }
  const page = a.landing_id ? (await db.query('SELECT slug, purchase_at FROM landing_pages WHERE id = $1', [a.landing_id]))[0] : null;
  const slug = page?.slug ?? null;
  const utm = readJson<Record<string, string>>(a.utm);
  const chosen = a.variant_id ? (await db.query('SELECT id FROM product_variants WHERE id = $1 AND product_id = $2', [a.variant_id, productId]))[0] : null;
  const o = await createOrder(
    ctx,
    {
      customerName: String(a.customer_name ?? '').trim(),
      phone,
      wilayaId: numOrNull(a.wilaya_id),
      commune: a.commune ?? '',
      address: '',
      isStopdesk: false,
      channel: 'landing',
      source: `${slug ? `Landing · ${slug}` : 'Landing'} · abandonnée`,
      utm,
      items: [{ productId, variantId: numOrNull(chosen?.id), qty: Math.max(1, num(a.qty)), unitPrice: num(a.unit_price) }],
      discount: 0,
      confirm: false,
      isExchange: false,
      internalNote: ['Commande abandonnée : le client a laissé son numéro sans valider. Appelez-le pour confirmer.', warn].filter(Boolean).join('\n'),
    },
    db,
    // no « we received your order » message: the customer did not send it, the agents call
    { landingId: numOrNull(a.landing_id), adsetId: adsetOf(utm), silent: true, abandoned: true, device: a.device ? String(a.device) : null, came: auto ? 'abandoned' : 'recovered' },
  );
  await db.query(
    `UPDATE landing_leads SET status = 'converted', order_id = $2, auto_order = $3, handled_by = $4, handled_at = now(), abandoned_at = COALESCE(abandoned_at, last_at), note = NULL WHERE id = $1`,
    [a.id, o.id, auto, auto ? null : ctx.session.profile.id],
  );
  if (eligibleForPurchase) {
    const settings = await landingSettings(db);
    if (purchaseMoment(settings, page?.purchase_at) === 'order') await queuePurchase(db, settings, o.id, ctx.now(), true);
  }
  return { id: o.id, ref: o.ref, created: true };
}

/**
 * Every minute on the server (in the preview: when the lists are read). A lead whose number ordered this product
 * (any channel, in the day before or after) is closed. Then, one at a time and each in its own transaction (two runs
 * never take the same lead; a failure never leaves a lead half done), a lead with no news for the chosen time is
 * checked like an order: fake → « Commandes bloquées »; otherwise an order in Commandes › Nouvelle (borderline: with
 * the reasons in its note).
 */
export async function sweepAbandoned(ctx: Ctx): Promise<{ abandoned: number; ordered: number; blocked: number }> {
  const db = ctx.db;
  const s = await landingSettings(db);
  const now = ctx.now();
  const cut = abandonCutoff(s, now);
  await db.query(
    `UPDATE landing_leads a SET status = 'converted', handled_at = now(),
       order_id = (SELECT o.id FROM orders o JOIN order_items oi ON oi.order_id = o.id WHERE o.phone = a.phone AND oi.product_id = a.product_id AND o.created_at >= a.at - interval '24 hours' ORDER BY o.id DESC LIMIT 1),
       abandoned_at = COALESCE(a.abandoned_at, CASE WHEN a.last_at < $1::timestamptz
         AND EXISTS (SELECT 1 FROM orders o JOIN order_items oi ON oi.order_id = o.id WHERE o.phone = a.phone AND oi.product_id = a.product_id AND o.created_at >= a.last_at) THEN a.last_at END)
     WHERE a.status IN ('open','abandoned') AND ${ORDERED('a')}`,
    [cut],
  );
  const out = { abandoned: 0, ordered: 0, blocked: 0 };
  const retryBefore = isoAt(now - 5 * 60_000);
  for (let k = 0; k < 200; k++) {
    const r = await db.tx(async (tx) => {
      const a = (await tx.query(
        `SELECT * FROM landing_leads
         WHERE (status = 'open' AND last_at < $1)
            OR (status = 'abandoned' AND (handled_at IS NULL OR handled_at <= $2))
         ORDER BY id LIMIT 1 FOR UPDATE SKIP LOCKED`,
        [cut, retryBefore],
      ))[0];
      if (!a) return null;
      const v = await leadVerdict(tx, a, now);
      if (v.verdict === 'block') {
        await tx.query(
          `INSERT INTO landing_blocked (landing_id, product_id, variant_id, qty, unit_price, customer_name, phone, wilaya_id, commune, score, reasons, ip, user_agent, fp, utm, at)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16)`,
          [a.landing_id, a.product_id, a.variant_id, a.qty, a.unit_price, a.customer_name, a.phone, a.wilaya_id, a.commune, v.score, JSON.stringify(v.reasons), a.ip, a.ua, a.device, a.utm ? JSON.stringify(readJson(a.utm)) : null, isoAt(now)],
        );
        await tx.query(`UPDATE landing_leads SET status = 'blocked', abandoned_at = $2, note = $3 WHERE id = $1`, [a.id, isoAt(now), reasonsText(v.reasons)]);
        await tx.query(`UPDATE meta_events SET status = 'skipped', error = 'Commande abandonnée bloquée (fausse)' WHERE lead_id = $1 AND status = 'queued'`, [a.id]);
        return 'blocked';
      }
      const warn = v.verdict === 'review' ? reviewNote(v) : null;
      await tx.query('SAVEPOINT px_lead');
      try {
        const order = await convertLead(ctx, tx, a, true, warn, true);
        await tx.query('RELEASE SAVEPOINT px_lead');
        return order.created ? 'ordered' : 'linked';
      } catch (e: any) {
        // Keep the reason visible and retry later, so a failed row cannot monopolize the batch.
        await tx.query('ROLLBACK TO SAVEPOINT px_lead');
        await tx.query(`UPDATE landing_leads SET status = 'abandoned', abandoned_at = COALESCE(abandoned_at, $2), handled_at = $2, note = $3 WHERE id = $1`, [a.id, isoAt(now), String(e?.message ?? e).slice(0, 300)]);
        return 'abandoned';
      }
    });
    if (!r) break;
    if (r !== 'linked') out[r]++;
  }
  if (out.abandoned + out.ordered + out.blocked) ctx.emit({ type: 'orders' });
  return out;
}

// ---------------------------------------------------------------- Meta Conversions API (the outbox)
const sha = (v: string | null | undefined) => {
  const x = String(v ?? '').trim().toLowerCase();
  return x ? sha256Hex(x) : null;
};
/** a typed name, not the « Client » placeholder of an order whose customer typed none */
const realName = (n: string | null | undefined) => {
  const x = String(n ?? '').trim();
  return x.length >= 2 && !/^client$/i.test(x) ? x : '';
};
/** Meta's user data: hashed phone (213…), names, commune, wilaya, country and customer id; IP, browser and cookies as they are. */
function userData(r: { phone: string; name: string; commune?: string | null; wilaya?: number | null; customerId?: number | null; ip?: string | null; ua?: string | null; fbp?: string | null; fbc?: string | null }) {
  const words = realName(r.name).split(/\s+/).filter(Boolean);
  const u: Record<string, unknown> = { ph: [sha256Hex(`213${r.phone.replace(/^0/, '')}`)], country: [sha256Hex('dz')] };
  const fn = sha(words[0]);
  const ln = sha(words.slice(1).join(' '));
  if (fn) u.fn = [fn];
  if (ln) u.ln = [ln];
  const ct = sha((r.commune ?? '').replace(/[^\p{L}]/gu, ''));
  if (ct) u.ct = [ct];
  if (r.wilaya) u.st = [sha(String(r.wilaya).padStart(2, '0'))];
  if (r.customerId) u.external_id = [sha(String(r.customerId))];
  if (r.ip) u.client_ip_address = r.ip;
  if (r.ua) u.client_user_agent = r.ua;
  if (r.fbp) u.fbp = r.fbp;
  if (r.fbc) u.fbc = r.fbc;
  return u;
}

/** Meta keeps events of the last 7 days only. */
const META_MAX_AGE = 7 * 86_400;

/**
 * When an order's event happened (the confirmation, the form, the delivery: its outbox row's « at »), in Unix seconds,
 * never after `nowS`. Meta and TikTok count an event on the day of its event_time, not the day it reaches them: one
 * that leaves late (the server or Meta down, a key missing, a retry) still counts on the day it happened.
 */
const happenedS = (e: { at: unknown }, nowS: number): number => {
  const t = Math.floor(Date.parse(iso(e.at)) / 1000);
  return Number.isFinite(t) ? Math.min(t, nowS) : nowS;
};

/** The event Meta receives (and the ones that go with it: a visit's ViewContent), or why it is not sent anymore. */
async function buildEvent(db: Db, e: any, api: string, publicUrl: string, now: number): Promise<{ event?: Record<string, unknown>; more?: Record<string, unknown>[]; skip?: string }> {
  const b = await buildMetaEvent(db, e, api, publicUrl, now);
  if (e.platform !== 'tiktok' || !b.event) return b;
  return b.tt ? { event: b.tt } : { skip: 'TikTok : pas d’événement de ce type' };
}

/** What the server keeps of a visit until it is sent (meta_events.payload): then it is wiped. */
interface VisitPayload {
  ip: string;
  ua: string;
  fbp: string;
  fbc: string;
  /** the page's address in the browser, or '' (then the page's own) */
  url: string;
  slug: string;
  /** a product page: its product and price (its ViewContent) */
  pid?: number;
  price?: number;
}

/**
 * A visit leaves the server 10 minutes after it happened (its event_time stays the visit's). Meta keeps the first copy
 * of an event it gets, and favours the browser's when both arrive within 5 minutes of each other (Conversions API ›
 * Server Event Parameters, event_id): the pixel's copy — the one Meta counts in « landing page views » — then wins
 * whenever it leaves within about a quarter of an hour; the server's only fills in a visit the pixel never sent.
 */
export const VISIT_SEND_DELAY_MS = 10 * 60_000;

/** The shop's Conversions API token (Landing pages › Réglages), else its Meta ads key; '' for none. */
async function capiShopToken(db: Db): Promise<string> {
  const v = async (key: string) => String((await db.query(`SELECT value FROM settings WHERE key = $1`, [key]))[0]?.value ?? '');
  return (await v(LANDING_CAPI_SECRET)) || (await v('secret_meta_token'));
}

/**
 * A page in front of a person Meta can recognise (its Meta cookie, or the click on one of its ads): « PageView » — and
 * « ViewContent » on a product's page — from the server too, with the browser pixel's ids (pv-/vc-<view>): Meta counts
 * each once, and gets the visit even when the person leaves before the pixel loads (it waits for the photos). A browser
 * Meta cannot recognise is not sent (an IP alone is shared by a whole neighbourhood: the pixel tells it if it loads);
 * nor to a pixel the shop has no token for (nothing would leave). One outbox row per pixel, leaving VISIT_SEND_DELAY_MS
 * after the visit; it holds the browser's data until it is sent.
 */
async function queueVisit(
  ctx: Ctx,
  row: { pixel_id?: unknown; meta_pixels?: unknown; tiktok_pixels?: unknown },
  v: { vid: string; slug: string; landingId: number | null; url: string; ip: string; ua: string; fbp: string; fbcCookie: string; fbcSent: string; fbclid: string | null; productId?: number; price?: number },
): Promise<number> {
  const db = ctx.db;
  const now = ctx.now();
  const fbc = fbcOf(v.fbcCookie, v.fbcSent, v.fbclid ? { fbclid: v.fbclid } : null, now).slice(0, 600);
  const fbp = v.fbp.slice(0, 200);
  if (!v.ua || (!fbp && !fbc)) return 0;
  const pixels = (await pixelsOf(db, row, (await landingSettings(db)).pixelId)).meta;
  if (!pixels.length) return 0;
  const shopToken = await capiShopToken(db);
  const payload: VisitPayload = {
    ip: v.ip.slice(0, 64),
    ua: v.ua.slice(0, 500),
    fbp,
    fbc,
    url: /^https?:\/\/[^\s"<>]+$/.test(v.url) ? v.url.slice(0, 600) : '',
    slug: v.slug,
    ...(v.productId ? { pid: v.productId, price: Math.max(0, Math.round(v.price ?? 0)) } : {}),
  };
  let n = 0;
  for (const pixel of pixels) {
    if (!shopToken && !(await pixelToken(db, 'meta', pixel))) continue;
    const r = await db.query(
      `INSERT INTO meta_events (pixel_id, event_name, event_id, landing_id, value, at, send_after, platform, payload) VALUES ($1,'PageView',$2,$3,$4,$5,$6,'meta',$7)
       ON CONFLICT (pixel_id, event_name, event_id) DO NOTHING RETURNING id`,
      [pixel, `pv-${v.vid}`, v.landingId, payload.price ?? null, isoAt(now), isoAt(now + VISIT_SEND_DELAY_MS), JSON.stringify(payload)],
    );
    n += r.length;
  }
  return n;
}

/** A visit as Meta receives it: its PageView, and its ViewContent on a product's page (the browser pixel's ids and data). */
function buildVisitEvent(e: any, sourceUrl: (slug: string | null, url: string | null) => string, nowS: number): { event?: Record<string, unknown>; more?: Record<string, unknown>[]; skip?: string } {
  const p = readJson<VisitPayload>(e.payload);
  if (!p?.ua) return { skip: 'Navigateur inconnu' };
  const t = Math.floor(Date.parse(iso(e.at)) / 1000);
  if (nowS - t > META_MAX_AGE - 3600) return { skip: 'Plus de 7 jours : Meta ne l’accepte plus' };
  const common = {
    event_time: Math.min(t, nowS),
    action_source: 'website',
    event_source_url: sourceUrl(p.slug || null, p.url || null),
    user_data: { client_user_agent: p.ua, ...(p.ip ? { client_ip_address: p.ip } : {}), ...(p.fbp ? { fbp: p.fbp } : {}), ...(p.fbc ? { fbc: p.fbc } : {}) },
  };
  const vid = String(e.event_id).replace(/^pv-/, '');
  return {
    event: { event_name: 'PageView', event_id: e.event_id, ...common },
    more: p.pid ? [{ event_name: 'ViewContent', event_id: `vc-${vid}`, ...common, custom_data: { content_ids: [String(p.pid)], content_type: 'product_group', value: num(p.price), currency: 'DZD' } }] : [],
  };
}

/** TikTok's names for the events (Events API 2.0) */
// « Lead » is TikTok's standard form event (SubmitForm, its name before TikTok renamed it; still accepted); « Delivered »
// has no standard event there: a custom one, which TikTok shows in its reports
const TIKTOK_EVENT: Record<string, string> = { Purchase: 'CompletePayment', InitiateCheckout: 'InitiateCheckout', Lead: 'SubmitForm', Delivered: 'Delivered' };

/** The same event for TikTok's Events API (phone in E.164, hashed; its click id and browser cookie when known). */
function tiktokEvent(
  name: string,
  r: { time: number; eventId: string; phone: string; customerId?: number | null; ip?: string | null; ua?: string | null; ttp?: string | null; ttclid?: string | null; url: string; value: number; orderId?: string; contents: { id: string; quantity: number; item_price: number }[] },
): Record<string, unknown> | undefined {
  const event = TIKTOK_EVENT[name];
  if (!event) return undefined;
  const user: Record<string, unknown> = { phone: sha256Hex(`+213${r.phone.replace(/^0/, '')}`) };
  if (r.customerId) user.external_id = sha256Hex(String(r.customerId));
  if (r.ip) user.ip = r.ip;
  if (r.ua) user.user_agent = r.ua;
  if (r.ttp) user.ttp = r.ttp;
  if (r.ttclid) user.ttclid = r.ttclid;
  return {
    event,
    event_time: r.time,
    event_id: r.eventId,
    user,
    page: { url: r.url },
    properties: {
      currency: 'DZD',
      value: r.value,
      // the content id is the product: every colour / size of it in the TikTok catalog (item_group_id)
      content_type: 'product_group',
      contents: r.contents.map((x) => ({ content_id: x.id, quantity: x.quantity, price: x.item_price })),
      ...(r.orderId ? { order_id: r.orderId } : {}),
    },
  };
}

/**
 * The Purchase of an order taken in a Messenger / Instagram chat (Conversions API for Business Messaging): who bought is
 * the chat itself (the Page and the customer's PSID, or the Instagram account and the IGSID), never a phone or a name.
 */
async function buildChatEvent(db: Db, e: any, nowS: number): Promise<{ event?: Record<string, unknown>; skip?: string }> {
  const o = (
    await db.query(`SELECT o.ref, o.total, o.conf_status, c.channel, c.external_id, c.ctwa_clid FROM orders o LEFT JOIN conversations c ON c.id = o.conversation_id WHERE o.id = $1`, [e.order_id])
  )[0];
  if (!o) return { skip: 'Commande supprimée' };
  // a chat's Lead: any order of a real person (a cancelled one was still a lead); its Purchase and Delivered: a kept order
  const lead = e.event_name === 'Lead';
  if (lead ? NOT_A_LEAD.includes(o.conf_status) : (CONF_DONE_BAD as string[]).includes(o.conf_status)) return { skip: lead ? 'Commande fausse ou en double : pas de Lead' : `Commande annulée ou fausse : pas de ${e.event_name}` };
  const [channel, accountId] = String(e.pixel_id).split(':');
  if (!o.external_id || o.channel !== channel) return { skip: 'Conversation introuvable' };
  // WhatsApp: Meta ties the sale to its ad only by the « Click to WhatsApp » ad's click id
  const clid = String(o.ctwa_clid ?? '').trim();
  if (channel === 'whatsapp' && !clid) return { skip: 'Ce chat WhatsApp ne vient pas d’une pub : Meta ne peut pas le compter' };
  // dated when it happened, not when it leaves
  const t = happenedS(e, nowS);
  if (nowS - t > META_MAX_AGE - 3600) return { skip: 'Plus de 7 jours : Meta ne l’accepte plus' };
  return {
    event: {
      // Meta's names for a chat (its fixed list): LeadSubmitted, Purchase, OrderDelivered
      event_name: lead ? 'LeadSubmitted' : e.event_name === 'Delivered' ? 'OrderDelivered' : 'Purchase',
      event_time: t,
      event_id: e.event_id,
      action_source: 'business_messaging',
      messaging_channel: channel,
      user_data:
        channel === 'whatsapp'
          ? { whatsapp_business_account_id: accountId, ctwa_clid: clid }
          : channel === 'instagram'
            ? { instagram_business_account_id: accountId, ig_sid: String(o.external_id) }
            : { page_id: accountId, page_scoped_user_id: String(o.external_id) },
      custom_data: { currency: 'DZD', value: num(o.total), order_id: o.ref },
    },
  };
}

async function buildMetaEvent(db: Db, e: any, api: string, publicUrl: string, now: number): Promise<{ event?: Record<string, unknown>; more?: Record<string, unknown>[]; tt?: Record<string, unknown>; skip?: string }> {
  const sourceUrl = (slug: string | null, url: string | null) => url || (slug && api ? `${api}/lp/${slug}` : publicUrl || 'https://pilotix.app');
  const nowS = Math.floor(now / 1000);
  if (e.platform === 'chat') return buildChatEvent(db, e, nowS);
  if (e.event_name === 'PageView') return buildVisitEvent(e, sourceUrl, nowS);
  if ((FAKE_EVENTS as readonly string[]).includes(e.event_name)) return buildFakeEvent(db, e, sourceUrl, nowS);
  if (e.event_name === 'Purchase' || e.event_name === 'Confirmed' || e.event_name === 'Lead' || e.event_name === 'Delivered') {
    // the browser's data comes from the customer's submit, or from what they typed (an abandoned order)
    const o = (
      await db.query(
        `SELECT o.*, l.slug, COALESCE(s.ip, a.ip) AS v_ip, COALESCE(s.ua, a.ua) AS v_ua, COALESCE(s.fbp, a.fbp) AS v_fbp, COALESCE(s.fbc, a.fbc) AS v_fbc, COALESCE(s.ttp, a.ttp) AS v_ttp,
           COALESCE(s.url, a.url) AS v_url, a.customer_name AS a_name,
           (SELECT json_agg(json_build_object('id', i.product_id, 'quantity', i.qty, 'item_price', i.unit_price)) FROM order_items i WHERE i.order_id = o.id) AS items
         FROM meta_events m JOIN orders o ON o.id = m.order_id LEFT JOIN landing_pages l ON l.id = m.landing_id
         LEFT JOIN LATERAL (SELECT * FROM landing_submits x WHERE x.order_id = o.id AND x.landing_id = m.landing_id
           AND (m.event_name <> 'Purchase' OR m.event_id = 'purchase-' || o.ref) ORDER BY x.id DESC LIMIT 1) s ON true
         LEFT JOIN LATERAL (SELECT * FROM landing_leads y WHERE y.order_id = o.id AND y.landing_id = m.landing_id
           ORDER BY y.id DESC LIMIT 1) a ON true
         WHERE m.id = $1`,
        [e.id],
      )
    )[0];
    if (!o) return { skip: 'Commande supprimée' };
    // an order found fake, a duplicate, a wrong number or cancelled before the event left: never a sale; a Lead is the
    // form a real person sent (a cancelled order was still one)
    if (e.event_name === 'Lead') {
      if (NOT_A_LEAD.includes(o.conf_status)) return { skip: 'Commande fausse, en double ou mauvais numéro : pas de Lead' };
    } else if ((CONF_DONE_BAD as string[]).includes(o.conf_status)) return { skip: 'Commande annulée ou fausse : pas de Purchase' };
    // dated when it happened (the confirmation, the form, the delivery), not when it leaves
    const t = happenedS(e, nowS);
    if (nowS - t > META_MAX_AGE - 3600) return { skip: 'Plus de 7 jours : Meta ne l’accepte plus' };
    const items = (readJson<any[]>(o.items) ?? []).map((x) => ({ id: String(x.id), quantity: num(x.quantity), item_price: num(x.item_price) }));
    // a website event needs the browser; without it (an old order) the sale is reported as confirmed by Pilotix itself
    const web = !!o.v_ua;
    return {
      event: {
        event_name: e.event_name,
        event_time: t,
        event_id: e.event_id,
        action_source: web ? 'website' : 'system_generated',
        ...(web ? { event_source_url: sourceUrl(o.slug, o.v_url) } : {}),
        user_data: userData({ phone: o.phone, name: realName(o.customer_name) || o.a_name || '', commune: o.commune, wilaya: num(o.wilaya_id), customerId: num(o.customer_id), ip: o.v_ip, ua: o.v_ua, fbp: o.v_fbp, fbc: o.v_fbc }),
        custom_data: { currency: 'DZD', value: num(o.total), order_id: o.ref, content_type: 'product_group', content_ids: items.map((x) => x.id), contents: items, num_items: items.reduce((n, x) => n + x.quantity, 0) },
      },
      tt: tiktokEvent(e.event_name, {
        time: t, eventId: e.event_id, phone: o.phone, customerId: num(o.customer_id), ip: o.v_ip, ua: o.v_ua, ttp: o.v_ttp, ttclid: readJson<Record<string, string>>(o.utm)?.ttclid ?? null,
        url: sourceUrl(o.slug, o.v_url), value: num(o.total), orderId: o.ref, contents: items,
      }),
    };
  }
  const a = (await db.query(`SELECT a.*, l.slug FROM landing_leads a LEFT JOIN landing_pages l ON l.id = a.landing_id WHERE a.id = $1`, [e.lead_id]))[0];
  if (!a) return { skip: 'Commande abandonnée supprimée' };
  if (['blocked', 'dismissed'].includes(a.status)) return { skip: 'Commande bloquée ou rejetée' };
  const t = Math.floor(Date.parse(iso(a.at)) / 1000);
  if (nowS - t > META_MAX_AGE - 3600) return { skip: 'Plus de 7 jours : Meta ne l’accepte plus' };
  if (!a.ua) return { skip: 'Navigateur inconnu' };
  return {
    event: {
      event_name: 'InitiateCheckout',
      event_time: Math.min(t, nowS),
      event_id: e.event_id,
      action_source: 'website',
      event_source_url: sourceUrl(a.slug, a.url),
      user_data: userData({ phone: a.phone, name: a.customer_name, commune: a.commune, wilaya: numOrNull(a.wilaya_id), ip: a.ip, ua: a.ua, fbp: a.fbp, fbc: a.fbc }),
      custom_data: { currency: 'DZD', value: num(e.value), content_type: 'product_group', content_ids: [String(a.product_id)], num_items: Math.max(1, num(a.qty)) },
    },
    tt: tiktokEvent('InitiateCheckout', {
      time: Math.min(t, nowS), eventId: e.event_id, phone: a.phone, ip: a.ip, ua: a.ua, ttp: a.ttp, ttclid: readJson<Record<string, string>>(a.utm)?.ttclid ?? null,
      url: sourceUrl(a.slug, a.url), value: num(e.value), contents: [{ id: String(a.product_id), quantity: Math.max(1, num(a.qty)), item_price: num(a.unit_price) }],
    }),
  };
}

/**
 * « FakeOrder » / « Competitor »: Meta is told the browser that sent the order (its Meta cookie, the ad it clicked, its
 * IP and user agent), never the phone, the name or the place typed in the form: a fake order often carries a
 * stranger's number, and that person must not lose the shop's ads. A browser Meta cannot recognise (no cookie and no ad
 * click: a script, a pixel that never ran) is not sent: an IP alone is shared by a whole neighbourhood.
 */
async function buildFakeEvent(db: Db, e: any, sourceUrl: (slug: string | null, url: string | null) => string, nowS: number): Promise<{ event?: Record<string, unknown>; tt?: Record<string, unknown>; skip?: string }> {
  let b: any = null;
  if (e.order_id) {
    b = (
      await db.query(
        `SELECT o.conf_status, o.utm, l.slug, COALESCE(s.ip, a.ip) AS ip, COALESCE(s.ua, a.ua) AS ua, COALESCE(s.fbp, a.fbp) AS fbp, COALESCE(s.fbc, a.fbc) AS fbc, COALESCE(s.ttp, a.ttp) AS ttp, COALESCE(s.url, a.url) AS url,
           (SELECT i.product_id FROM order_items i WHERE i.order_id = o.id ORDER BY i.id LIMIT 1) AS product_id
         FROM orders o LEFT JOIN landing_pages l ON l.id = o.landing_id
         LEFT JOIN LATERAL (SELECT * FROM landing_submits x WHERE x.order_id = o.id ORDER BY x.id DESC LIMIT 1) s ON true
         LEFT JOIN LATERAL (SELECT * FROM landing_leads y WHERE y.order_id = o.id ORDER BY y.id DESC LIMIT 1) a ON true
         WHERE o.id = $1`,
        [e.order_id],
      )
    )[0];
    if (!b) return { skip: 'Commande supprimée' };
    if (b.conf_status !== 'fake') return { skip: 'Plus marquée fausse' };
  } else if (e.blocked_id) {
    b = (await db.query(`SELECT k.status, k.product_id, k.utm, k.at AS happened, l.slug, ${BLOCKED_BROWSER} FROM landing_blocked k LEFT JOIN landing_pages l ON l.id = k.landing_id ${BLOCKED_FROM} WHERE k.id = $1`, [e.blocked_id]))[0];
    if (!b) return { skip: 'Commande bloquée supprimée' };
    if (b.status === 'restored') return { skip: 'Commande restaurée' };
  } else return { skip: 'Commande introuvable' };
  // when it happened: the agent's mark, or the moment the order was blocked (a day before its event was queued)
  const t = Math.floor(Date.parse(iso(b.happened ?? e.at)) / 1000);
  if (nowS - t > META_MAX_AGE - 3600) return { skip: 'Plus de 7 jours : Meta ne l’accepte plus' };
  if (e.platform === 'tiktok') {
    // TikTok: the same rule with its own cookie (_ttp) or the click on one of its ads (ttclid); never the phone typed
    const ttclid = readJson<Record<string, string>>(b.utm)?.ttclid || null;
    if (!b.ua || (!b.ttp && !ttclid)) return { skip: 'Navigateur que TikTok ne reconnaît pas (ni cookie, ni clic sur une pub)' };
    const tt = {
      event: e.event_name,
      event_time: Math.min(t, nowS),
      event_id: e.event_id,
      user: { user_agent: b.ua, ...(b.ip ? { ip: b.ip } : {}), ...(b.ttp ? { ttp: b.ttp } : {}), ...(ttclid ? { ttclid } : {}) },
      page: { url: sourceUrl(b.slug, b.url) },
      properties: b.product_id ? { content_type: 'product_group', contents: [{ content_id: String(b.product_id) }] } : {},
    };
    return { event: tt, tt };
  }
  if (!b.ua || (!b.fbp && !b.fbc)) return { skip: 'Navigateur que Meta ne reconnaît pas (ni cookie, ni clic sur une pub)' };
  return {
    event: {
      event_name: e.event_name,
      event_time: Math.min(t, nowS),
      event_id: e.event_id,
      action_source: 'website',
      event_source_url: sourceUrl(b.slug, b.url),
      user_data: { client_user_agent: b.ua, ...(b.ip ? { client_ip_address: b.ip } : {}), ...(b.fbp ? { fbp: b.fbp } : {}), ...(b.fbc ? { fbc: b.fbc } : {}) },
      custom_data: b.product_id ? { content_type: 'product_group', content_ids: [String(b.product_id)] } : {},
    },
  };
}

/** A blocked order's browser: what its form sent, else (an abandoned order blocked) what its lead kept. */
const BLOCKED_FROM = `
  LEFT JOIN LATERAL (SELECT * FROM landing_submits x WHERE x.blocked_id = k.id ORDER BY x.id DESC LIMIT 1) sb ON true
  LEFT JOIN LATERAL (SELECT * FROM landing_leads y WHERE sb.id IS NULL AND y.status = 'blocked' AND y.landing_id = k.landing_id AND y.phone = k.phone ORDER BY y.id DESC LIMIT 1) ld ON true`;
const BLOCKED_BROWSER = `COALESCE(sb.ip, ld.ip, k.ip) AS ip, COALESCE(sb.ua, ld.ua, k.user_agent) AS ua, COALESCE(sb.fbp, ld.fbp) AS fbp, COALESCE(sb.fbc, ld.fbc) AS fbc, COALESCE(sb.ttp, ld.ttp) AS ttp, COALESCE(sb.url, ld.url) AS url`;

/**
 * Blocked orders nobody restored in a day: the browser behind each is told to Meta as « FakeOrder » (« Competitor »
 * when it was blocked as a device an agent had marked « concurrent »), dated when it was blocked. Each blocked order
 * is looked at once (meta_at); one whose browser Meta cannot recognise (a script: no cookie, no ad click) gets no
 * event. Meta takes the last 7 days only: older ones are left alone.
 */
export async function sweepBlockedFakes(ctx: Ctx): Promise<number> {
  const db = ctx.db;
  const now = ctx.now();
  const rows = await db.query(
    `SELECT k.id, k.at, k.landing_id, k.reasons, k.utm, l.pixel_id, l.meta_pixels, l.tiktok_pixels, ${BLOCKED_BROWSER}
     FROM landing_blocked k LEFT JOIN landing_pages l ON l.id = k.landing_id ${BLOCKED_FROM}
     WHERE k.meta_at IS NULL AND k.status <> 'restored' AND k.at < $1 AND k.at > $2 ORDER BY k.id LIMIT 500`,
    [isoAt(now - BLOCKED_FAKE_AFTER_MS), isoAt(now - (META_MAX_AGE - 6 * 3600) * 1000)],
  );
  if (!rows.length) return 0;
  const s = await landingSettings(db);
  let queued = 0;
  for (const k of rows) {
    // each platform is told only a browser it can recognise: Meta by its cookie or ad click, TikTok by its own
    const forMeta = !!(k.fbp || k.fbc);
    const forTiktok = !!(k.ttp || readJson<Record<string, string>>(k.utm)?.ttclid);
    if (k.landing_id && k.ua && (forMeta || forTiktok)) {
      const name = (readJson<FraudReason[]>(k.reasons) ?? []).some((r) => r.code === 'device_competitor') ? 'Competitor' : 'FakeOrder';
      const px = await pixelsOf(db, k, s.pixelId);
      for (const [platform, pixel] of [...(forMeta ? px.meta.map((x) => ['meta', x] as const) : []), ...(forTiktok ? px.tiktok.map((x) => ['tiktok', x] as const) : [])]) {
        if (!pixel) continue;
        await db.query(
          `INSERT INTO meta_events (pixel_id, event_name, event_id, blocked_id, landing_id, at, send_after, platform) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)
           ON CONFLICT (pixel_id, event_name, event_id) DO NOTHING`,
          [pixel, name, `${name === 'Competitor' ? 'competitor' : 'fake'}-blocked-${k.id}`, k.id, k.landing_id, isoAt(now), isoAt(now), platform],
        );
        queued++;
      }
    }
    await db.query(`UPDATE landing_blocked SET meta_at = $2 WHERE id = $1`, [k.id, isoAt(now)]);
  }
  return queued;
}

/** Meta's answer to a request, sorted: wait (no token, token refused, limits, network) or a real error of these events. */
const uncertainCapi = 'Reçu CAPI incertain';
const uncertainSince = (error: unknown): number => {
  const timestamp = String(error ?? '').match(/^Reçu CAPI incertain \[(\d+)\]/)?.[1];
  return timestamp ? Number(timestamp) : 0;
};
const metaWait = (msg: string) => /jeton|token|limite|injoignable|réessayez/i.test(msg);

/**
 * Sends the Meta events that are due (the server's job every minute; sales first). In the preview they are only marked
 * « simulé ». Nothing is lost: without a token, with a token refused, or while Meta limits or is unreachable, events
 * wait (sent once a token is saved, see landing.settings.save). An error about the events themselves is isolated (a
 * batch Meta refuses is sent again one event at a time), tried again later, and failed only after 6 tries. The pages'
 * visits (PageView, with its ViewContent) go after every other event, and the browser's data they hold is wiped once
 * they are sent or skipped.
 */
export async function sendMetaEvents(ctx: Ctx, limit = 300): Promise<{ sent: number; failed: number; skipped: number; waiting: number }> {
  const db = ctx.db;
  const now = ctx.now();
  await db.query(`UPDATE meta_events SET status = 'queued', claimed_at = NULL WHERE status = 'sending' AND claimed_at < $1`, [isoAt(now - 10 * 60_000)]);
  const claimed = await db.query(
    `UPDATE meta_events SET status = 'sending', claimed_at = $1 WHERE status = 'queued' AND id IN (
       SELECT id FROM meta_events WHERE status = 'queued' AND send_after <= $1 ORDER BY (event_name = 'Purchase') DESC, (event_name = 'PageView'), send_after, id LIMIT $2 FOR UPDATE SKIP LOCKED)
     RETURNING *`,
    [isoAt(now), limit],
  );
  const out = { sent: 0, failed: 0, skipped: 0, waiting: 0 };
  if (!claimed.length) return out;
  const shopToken = await capiShopToken(db);
  // by platform and pixel: « meta|123… », « tiktok|CQ… »; a row may carry two events (a visit: PageView + ViewContent)
  const byPixel = new Map<string, { row: any; events: Record<string, unknown>[] }[]>();
  for (const e of claimed) {
    const b = await buildEvent(db, e, publicApi(ctx), ctx.server?.publicUrl ?? '', now);
    if (!b.event) {
      const skipped = await db.query(`UPDATE meta_events SET status = 'skipped', error = $2, claimed_at = NULL, payload = NULL WHERE id = $1 AND status = 'sending' AND claimed_at = $3 RETURNING id`, [e.id, b.skip, isoAt(now)]);
      out.skipped += skipped.length;
      continue;
    }
    const k = `${e.platform === 'tiktok' || e.platform === 'chat' ? e.platform : 'meta'}|${e.pixel_id}`;
    if (!byPixel.has(k)) byPixel.set(k, []);
    byPixel.get(k)!.push({ row: e, events: [b.event, ...(b.more ?? [])] });
  }
  const wait = async (ids: number[], why: string, minutes: number, claimedAt = isoAt(now), preserveUncertain = true) => {
    const queued = await db.query(
      `UPDATE meta_events SET status = 'queued', error = CASE WHEN $6 AND error LIKE $4 THEN error ELSE $2 END, claimed_at = NULL, send_after = $3
       WHERE id = ANY($1) AND status = 'sending' AND claimed_at = $5 RETURNING id`,
      [ids, why, isoAt(ctx.now() + minutes * 60_000), `${uncertainCapi}%`, claimedAt, preserveUncertain],
    );
    out.waiting += queued.length;
  };
  const send = async (key: string, token: string, list: { row: any; events: Record<string, unknown>[] }[]): Promise<void> => {
    const initialIds = list.map((x) => num(x.row.id));
    const [platform, pixelId] = key.split('|');
    const claimedAt = isoAt(ctx.now());
    const renewed = await db.query(
      `UPDATE meta_events SET claimed_at = $3 WHERE id = ANY($1) AND status = 'sending' AND claimed_at = $2 RETURNING id`,
      [initialIds, isoAt(now), claimedAt],
    );
    const owned = new Set(renewed.map((row) => num(row.id)));
    list = list.filter(({ row }) => owned.has(num(row.id)));
    if (!list.length) return;
    const purchaseIds = list.filter(({ row }) => row.event_name === 'Purchase').map(({ row }) => num(row.id));
    if (purchaseIds.length) {
      const rejected = await db.query(
        `UPDATE meta_events e SET status = 'skipped', error = 'Commande annulée, supprimée ou fausse : pas de Purchase', claimed_at = NULL, payload = NULL
         WHERE e.id = ANY($1) AND e.status = 'sending' AND e.claimed_at = $3
           AND NOT EXISTS (SELECT 1 FROM orders o WHERE o.id = e.order_id AND NOT o.is_exchange AND NOT (o.conf_status = ANY($2)))
         RETURNING e.id`, [purchaseIds, CONF_DONE_BAD, claimedAt],
      );
      const rejectedIds = new Set(rejected.map((row) => num(row.id)));
      out.skipped += rejectedIds.size;
      list = list.filter(({ row }) => !rejectedIds.has(num(row.id)));
      if (!list.length) return;
    }
    const ids = list.map(({ row }) => num(row.id));
    const events = list.flatMap((x) => x.events);
    const firstAttempt = uncertainSince(list[0].row.error);
    const marker = `${uncertainCapi} [${firstAttempt || ctx.now()}]`;
    if (platform === 'meta') {
      await db.query(`UPDATE meta_events SET error = $2 WHERE id = ANY($1) AND status = 'sending' AND claimed_at = $3`, [ids, `${marker} : envoi en cours`, claimedAt]);
    }
    try {
      if (platform === 'chat') await ctx.server!.meta('chatCapi', { target: pixelId, token, events }, ctx);
      else if (platform === 'tiktok') await ctx.server!.meta('tiktok', { pixelCode: pixelId, token, events, testEventCode: (await pixelTestCode(db, 'tiktok', pixelId)) || undefined }, ctx);
      else {
        const receipt = await ctx.server!.meta('capi', { pixelId, token, events }, ctx) as { received?: unknown; trace?: unknown } | null;
        const trace = typeof receipt?.trace === 'string' && /^[A-Za-z0-9_-]{1,160}$/.test(receipt.trace) ? receipt.trace : null;
        if (receipt?.received !== events.length || !trace) {
          const received = typeof receipt?.received === 'number' && Number.isSafeInteger(receipt.received) && receipt.received >= 0 ? receipt.received : '?';
          throw new Error(`${uncertainCapi} : ${received}/${events.length} · trace ${trace ?? 'absente'}`);
        }
      }
    } catch (err: any) {
      const msg = String(err?.message ?? err ?? 'Erreur Meta').slice(0, 300);
      // the service is known to be down and was not asked (S-14c): no try is counted, and a receipt still uncertain stays so
      if (notAsked(err)) return wait(ids, msg, 5, claimedAt, !!firstAttempt);
      if (platform === 'meta' && (firstAttempt || msg.startsWith(uncertainCapi))) {
        // The response cannot identify accepted rows. Keep their ids and retry separately on the next run.
        const updated = await db.query(
          `UPDATE meta_events SET attempts = attempts + 1, error = $2, claimed_at = NULL,
             status = CASE WHEN attempts >= 5 THEN 'failed' ELSE 'queued' END, send_after = $3
           WHERE id = ANY($1) AND status = 'sending' AND claimed_at = $4 RETURNING id`,
          [ids, `${marker} : ${msg.replace(/^(Reçu CAPI incertain)\s*:\s*/, '')}`.slice(0, 300), isoAt(ctx.now() + 10 * 60_000), claimedAt],
        );
        out.failed += updated.length;
        return;
      }
      if (metaWait(msg)) {
        // Meta explicitly refused the initial request before accepting any events.
        return wait(ids, msg, /jeton|token/i.test(msg) ? 60 : 15, claimedAt, false);
      }
      // one bad event must not hold the others: the batch is sent again one by one
      if (list.length > 1) {
        // Release this batch back to its original claim before isolating an explicitly rejected row.
        await db.query(`UPDATE meta_events SET claimed_at = $3 WHERE id = ANY($1) AND status = 'sending' AND claimed_at = $2`, [ids, claimedAt, isoAt(now)]);
        for (const x of list) await send(key, token, [x]);
        return;
      }
      const tries = num(list[0].row.attempts) + 1;
      const updated = await db.query(
        `UPDATE meta_events SET attempts = $2, error = $3, claimed_at = NULL, status = CASE WHEN $2 >= 6 THEN 'failed' ELSE 'queued' END, send_after = $4
         WHERE id = $1 AND status = 'sending' AND claimed_at = $5 RETURNING id`,
        [ids[0], tries, msg, isoAt(ctx.now() + Math.min(24 * 60, 10 * 2 ** (tries - 1)) * 60_000), claimedAt],
      );
      out.failed += updated.length;
      return;
    }
    const sent = await db.query(`UPDATE meta_events SET status = 'sent', sent_at = now(), error = NULL, claimed_at = NULL, payload = NULL WHERE id = ANY($1) AND status = 'sending' AND claimed_at = $2 RETURNING id`, [ids, claimedAt]);
    out.sent += sent.length;
  };
  for (const [key, list] of byPixel) {
    const ids = list.map((x) => num(x.row.id));
    const [platform, pixelId] = key.split('|');
    if (simulated(ctx)) {
      const sent = await db.query(`UPDATE meta_events SET status = 'simulated', sent_at = now(), error = NULL, claimed_at = NULL, payload = NULL WHERE id = ANY($1) AND status = 'sending' AND claimed_at = $2 RETURNING id`, [ids, isoAt(now)]);
      out.sent += sent.length;
      continue;
    }
    // a chat's Purchase (Conversions API for Business Messaging): the shop's ads key first (« Publicité Meta », or a Meta
    // Ads key pasted in Pilot AI › Comptes, carries page_events / instagram_manage_events with the pixels), else the
    // Page's key (Meta's two doors: « Facebook et Instagram » asks for the content rights only)
    if (platform === 'chat') {
      const adsKey = String((await db.query(`SELECT value FROM settings WHERE key = 'secret_meta_token'`))[0]?.value ?? '');
      // a WhatsApp chat: the key « Connecter WhatsApp » gave (it reaches the WhatsApp Business account; Meta asks it for
      // whatsapp_business_manage_events), else the ads key
      if (pixelId.startsWith('whatsapp:')) {
        const waToken = String((await db.query(`SELECT value FROM settings WHERE key = 'secret_dellal_wa_token'`))[0]?.value ?? '');
        const token = waToken || adsKey;
        if (!token) await wait(ids, 'Clé WhatsApp manquante : connectez WhatsApp (Pilot AI › Comptes)', 30);
        else await send(key, token, list);
        continue;
      }
      const pageToken = String((await db.query(`SELECT value FROM settings WHERE key = 'secret_dellal_page_token'`))[0]?.value ?? '');
      const token = adsKey || pageToken;
      if (!token) await wait(ids, 'Clé Meta manquante : liez « Publicité Meta » ou la page (Pilot AI › Comptes)', 30);
      else await send(key, token, list);
      continue;
    }
    // the pixel's own token, else (Meta) the shop's Conversions API token
    const token = (await pixelToken(db, platform === 'tiktok' ? 'tiktok' : 'meta', pixelId)) || (platform === 'tiktok' ? '' : shopToken);
    if (!token) {
      await wait(ids, platform === 'tiktok' ? 'Jeton TikTok Events API manquant (Landing pages › Réglages › Pixels)' : 'Jeton Conversions API manquant (Landing pages › Réglages)', 30);
      continue;
    }
    const fresh = list.filter(({ row }) => platform !== 'meta' || !String(row.error ?? '').startsWith(uncertainCapi));
    if (fresh.length) await send(key, token, fresh);
    for (const item of list) {
      if (platform !== 'meta' || !String(item.row.error ?? '').startsWith(uncertainCapi)) continue;
      if (uncertainSince(item.row.error) >= ctx.now() - 24 * 3600_000) await send(key, token, [item]);
      else {
        const expired = await db.query(`UPDATE meta_events SET status = 'failed', claimed_at = NULL WHERE id = $1 AND status = 'sending' AND claimed_at = $2 RETURNING id`, [item.row.id, isoAt(now)]);
        out.failed += expired.length;
      }
    }
  }
  return out;
}

/** Events that could not leave (no token, token refused, failed): sent again, if Meta still takes them (7 days). */
async function requeueMetaEvents(db: Db, now: number) {
  const r = await db.query(
    `UPDATE meta_events SET status = 'queued', attempts = 0, send_after = $1, claimed_at = NULL
     WHERE (status = 'failed' OR (status = 'queued' AND error IS NOT NULL)) AND at > $2 AND COALESCE(error, '') NOT LIKE $3 RETURNING id`,
    [isoAt(now), isoAt(now - (META_MAX_AGE - 3600) * 1000), `${uncertainCapi}%`],
  );
  return r.length;
}

/** How long the pages' visits sent to Meta stay counted in Landing pages › Événements (the 30 days it shows, and a margin). */
export const VISIT_EVENTS_KEPT_DAYS = 35;

/**
 * The pages' visits in the outbox (one per visit and pixel: many) are not kept forever: the browser's data of one that
 * could not leave goes after 8 days (Meta takes 7), the row itself after VISIT_EVENTS_KEPT_DAYS. A little each run.
 */
async function pruneVisitEvents(db: Db, now: number) {
  await db.query(`UPDATE meta_events SET payload = NULL WHERE id IN (SELECT id FROM meta_events WHERE event_name = 'PageView' AND payload IS NOT NULL AND at < $1 LIMIT 2000)`, [
    isoAt(now - 8 * 86_400_000),
  ]);
  await db.query(`DELETE FROM meta_events WHERE id IN (SELECT id FROM meta_events WHERE event_name = 'PageView' AND at < $1 LIMIT 2000)`, [isoAt(now - VISIT_EVENTS_KEPT_DAYS * 86_400_000)]);
}

/** The landing pages' background work: abandoned orders, blocked orders nobody restored (fake for Meta), then Meta events. */
export async function landingRun(ctx: Ctx) {
  const abandoned = await sweepAbandoned(ctx);
  const fakes = await sweepBlockedFakes(ctx).catch(() => 0);
  const meta = await sendMetaEvents(ctx);
  await pruneVisitEvents(ctx.db, ctx.now()).catch(() => null);
  return { abandoned, fakes, meta };
}

/** In the preview nothing runs in the background: the work is done when its lists are read, and after a change. */
async function afterChange(ctx: Ctx) {
  if (!simulated(ctx)) return;
  await landingRun(ctx).catch(() => null);
  await sendInPreview(ctx);
}

// ---------------------------------------------------------------- editing
const ImgInput = z.union([z.object({ id, v: id.nullable().optional() }), z.object({ url: z.string().trim().url().max(12_000), w: z.number().int().min(1).max(10000), h: z.number().int().min(1).max(10000), v: id.nullable().optional() })]);
const PixelId = z.string().trim().max(20).regex(/^\d*$/, 'Pixel Meta : des chiffres (Events Manager › Sources de données)');
export const PageInput = z.object({
  id: id.optional(),
  productId: id,
  slug: z
    .string()
    .trim()
    .min(2)
    .max(60)
    .regex(/^[a-z0-9]+(-[a-z0-9]+)*$/, 'Adresse : lettres minuscules, chiffres et tirets')
    // site/<boutique>/<page>: a word of the app's own pages (site/<boutique>/commandes) opens the app, not the landing page
    .refine((v) => !isAppPage(v), APP_WORD),
  active: z.boolean().default(true),
  title: z.string().trim().max(200).default(''),
  color: z.string().refine(isHexColor, 'Couleur invalide').default(LANDING_DEFAULT_COLOR),
  price: z.number().int().min(0).max(100_000_000).nullable().default(null),
  oldPrice: z.number().int().min(0).max(100_000_000).nullable().default(null),
  description: z.string().max(8000).default(''),
  variantLabel: z.string().trim().max(40).default('اللون'),
  fraudLevel: z.enum(['relaxed', 'normal', 'strict']).default('normal'),
  pixelId: PixelId.default(''),
  /** the Meta / TikTok pixels of this page: null = the default one, [] = none (Réglages › Pixels) */
  metaPixels: PixelList,
  tiktokPixels: PixelList,
  /** the thank-you screen's WhatsApp button: null = as in Réglages, { on: false } = none, else this page's own */
  whatsapp: z
    .object({ on: z.boolean(), number: z.string().trim().max(30).default(''), label: z.string().trim().max(LANDING_LIMITS.waLabelMax).default(''), message: z.string().trim().max(LANDING_LIMITS.waMessageMax).default('') })
    .refine((w) => !w.on || !!whatsappNumber(w.number), { message: 'Numéro WhatsApp invalide (ex. 0661234567 ou +213661234567)' })
    .nullable()
    .default(null),
  stockMode: z.enum(['off', 'hide']).default('off'),
  /** the address its links use (« Où vit cette page »): 'default' = as the boutique chose */
  linkUse: z.enum(LINK_USE).default('default'),
  /** when its orders count as Meta's Purchase: 'default' = as the boutique chose */
  purchaseAt: z.enum(PURCHASE_AT).default('default'),
  /** its abandoned orders as Meta's Purchase (« Commandes abandonnées et Meta »): 'default' = as the boutique chose */
  abandonedPurchase: z.enum(ABANDONED_PURCHASE).default('default'),
  images: z.array(ImgInput).max(12).default([]),
});

const SettingsInput = z.object({
  pixelId: PixelId,
  testEventCode: z.string().trim().max(40).regex(/^[A-Za-z0-9]*$/, 'Code de test : lettres et chiffres (TEST12345)'),
  /** « à la livraison » left on 1 Dec 2026: a page of the app from before that still sends it saves « à la confirmation » */
  purchaseAt: z.preprocess((v) => (v === 'delivered' ? 'confirmed' : v), z.enum(['order', 'confirmed'])),
  /** an order made from an abandoned form counts as a Purchase (« à la commande », « à la confirmation »); absent: unchanged */
  abandonedPurchase: z.boolean().optional(),
  abandonAfterMin: z.number().int().min(LANDING_LIMITS.abandonAfterMinMin).max(LANDING_LIMITS.abandonAfterMinMax),
  autoCreate: z.boolean(),
  /** the store's part of the pages' address; '' = made from the shop's name */
  storeSlug: z
    .string()
    .trim()
    .toLowerCase()
    .max(LANDING_LIMITS.storeSlugMax)
    .regex(/^([a-z0-9][a-z0-9-]*[a-z0-9])?$/, 'Nom de la boutique dans le lien : lettres latines, chiffres et tirets (ex. ma-boutique)')
    .refine((v) => !STORE_RESERVED.includes(v), 'Ce nom est réservé, choisissez-en un autre')
    .default(''),
  /** the Conversions API token: a value replaces, '' keeps, null removes (admins only) */
  capiToken: z.string().max(600).nullable().default(''),
  /** Cloudflare Turnstile: the site key (public, on the pages) and the secret key (a value replaces, '' keeps, null removes; admins only) */
  turnstileSiteKey: z.string().trim().max(100).regex(/^([0-9A-Za-z_-]{10,100})?$/, 'Clé de site Cloudflare invalide').default(''),
  turnstileSecret: z.string().max(200).nullable().default(''),
  /** the WhatsApp button of the thank-you screen ({nom}, {produit}, {quantite}, {total}, {telephone}, {wilaya}, {commune}) */
  whatsapp: z
    .object({
      on: z.boolean(),
      number: z.string().trim().max(30),
      label: z.string().trim().max(LANDING_LIMITS.waLabelMax),
      message: z.string().trim().max(LANDING_LIMITS.waMessageMax),
    })
    .refine((w) => !w.on || !!whatsappNumber(w.number), { message: 'Numéro WhatsApp invalide (ex. 0661234567 ou +213661234567)' })
    .default({ on: false, number: '', label: '', message: '' }),
});

const B64 = (max: number) => z.string().max(max).regex(/^[A-Za-z0-9+/=]+$/, 'Image invalide');
const Bytes = z.number().int().min(0).max(200_000_000);
const Ssim = z.number().min(0).max(1);
const ImageInfo = z.object({
  orig: Bytes,
  ow: z.number().int().min(1).max(100_000),
  oh: z.number().int().min(1).max(100_000),
  bytes: z.object({ t160: Bytes, w320: Bytes.optional(), w480: Bytes, w720: Bytes.optional(), w960: Bytes }),
  ssim: z.object({ t160: Ssim, w320: Ssim.optional(), w480: Ssim, w720: Ssim.optional(), w960: Ssim }),
  preset: z.enum(['max', 'balanced', 'light']),
});
const LEAD_STATUS = ['abandoned', 'converted', 'dismissed', 'all'] as const;

export const landingProcs = {
  'landing.list': proc(['marketer'], z.object({}), (ctx) => listPages(ctx.db, ctx.now())),

  'landing.get': proc(['marketer'], z.object({ id }), async (ctx, { id }) => {
    const l = (await ctx.db.query('SELECT images, description FROM landing_pages WHERE id = $1', [id]))[0];
    if (!l) throw notFound('Page introuvable');
    const refs = readImgs(l.images);
    const rows = await imageRows(ctx.db, refs, true);
    // the pictures inside the description (« [image:12] »): what the editor shows of each
    const dIds = landingDescriptionImageIds(String(l.description ?? ''));
    const dRows = await imageRows(ctx.db, dIds.map((x) => ({ id: x })), true);
    const descImages: LandingImageRow[] = dIds.flatMap((x): LandingImageRow[] => {
      const r = dRows.get(x);
      return r ? [{ id: x, url: null, w: num(r.w), h: num(r.h), thumb: b64(r.t160), src: b64(r.w480) }] : [];
    });
    const images: LandingImageRow[] = refs.flatMap((r): LandingImageRow[] => {
      const v = r.v ?? null;
      if ('url' in r) return [{ id: null, url: r.url, w: r.w, h: r.h, thumb: r.url, src: r.url, v }];
      const x = rows.get(r.id);
      return x ? [{ id: r.id, url: null, w: num(x.w), h: num(x.h), thumb: b64(x.t160), src: b64(x.w480), info: readJson<LandingImageInfo>(x.info), v }] : [];
    });
    return { ...(await listPages(ctx.db, ctx.now(), [id]))[0], images, descImages };
  }),

  /** price, variants (own price, stock), delivery prices and shop name of a product (the editor's preview) */
  'landing.context': proc(['marketer'], z.object({ productId: id }), async (ctx, { productId }) => {
    const pc = await productContext(ctx.db, productId);
    const set = (await productPhotoSets(ctx.db, [productId])).get(productId);
    return {
      // the product's photos the page follows (with their HD photo: the editor shows its 320 px copy)
      photos: set ?? { photo: null, hd: null, variants: [] },
      name: pc.name, price: pc.price, photo: pc.photo, fixedPrice: pc.fixedPrice, variants: pc.variants, soldOut: pc.soldOut, fees: pc.fees, feeSets: pc.feeSets, variantFee: pc.variantFee, shopName: pc.shopName, shopLogo: pc.shopLogo, bits: LANDING_POW_BITS,
      // the variants turned OFF: the preview lists them sold out, as the page does; all OFF: the page says sold out
      offVariants: pc.offVariants, allOff: pc.allOff };
  }),

  'landing.freeSlug': proc(['marketer'], z.object({ name: z.string().max(200), sku: z.string().max(120).optional(), id: id.optional() }), async (ctx, i) => ({
    slug: await freeLandingSlug(ctx.db, i.name, i.sku ?? '', i.id),
  })),

  'landing.save': proc(['marketer'], PageInput, async (ctx, i) => {
    // another page's or a group's address, now or before (its old links lead there): not this one's
    const taken = await addressTaken(ctx.db, i.slug, { page: i.id });
    if (taken) throw bad(taken);
    const before = i.id ? ((await ctx.db.query('SELECT slug FROM landing_pages WHERE id = $1', [i.id]))[0]?.slug as string | undefined) : undefined;
    if (!(await ctx.db.query('SELECT 1 FROM products WHERE id = $1', [i.productId])).length) throw notFound('Produit introuvable');
    if (landingDescriptionImageIds(i.description).length > LANDING_DESC_IMAGES_MAX) throw bad(`${LANDING_DESC_IMAGES_MAX} images au plus dans la description`);
    await checkPixels(ctx.db, 'meta', i.metaPixels);
    await checkPixels(ctx.db, 'tiktok', i.tiktokPixels);
    const vals = [i.productId, i.slug, i.active, i.title, i.color.toLowerCase(), i.price, i.oldPrice, i.description, i.variantLabel || 'اللون', i.fraudLevel, JSON.stringify(i.images), i.pixelId, i.stockMode, pixelsJson(i.metaPixels), pixelsJson(i.tiktokPixels), i.whatsapp ? JSON.stringify(i.whatsapp) : null, linkUseDb(i.linkUse), abandonedPurchaseDb(i.abandonedPurchase), purchaseAtDb(i.purchaseAt)];
    let pid: number;
    if (i.id) {
      const r = await ctx.db.query(
        `UPDATE landing_pages SET product_id=$2, slug=$3, active=$4, title=$5, color=$6, price=$7, old_price=$8, description=$9, variant_label=$10, fraud_level=$11, images=$12,
           pixel_id=$13, stock_mode=$14, meta_pixels=$15, tiktok_pixels=$16, whatsapp=$17, link_use=$18, abandoned_purchase=$19, purchase_at=$20, updated_at=now() WHERE id=$1 RETURNING id`,
        [i.id, ...vals],
      );
      if (!r.length) throw notFound('Page introuvable');
      pid = i.id;
      // a new address: the old one keeps opening this page (the ads already running, the links already shared)
      if (before) await keepFormerAddress(ctx.db, { page: pid }, before, i.slug);
    } else {
      pid = num(
        (
          await ctx.db.query(
            `INSERT INTO landing_pages (product_id, slug, active, title, color, price, old_price, description, variant_label, fraud_level, images, pixel_id, stock_mode, meta_pixels, tiktok_pixels, whatsapp, link_use, abandoned_purchase, purchase_at, created_by)
             VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20) RETURNING id`,
            [...vals, ctx.session.profile.id],
          )
        )[0].id,
      );
    }
    ctx.emit({ type: 'stock' });
    return (await listPages(ctx.db, ctx.now(), [pid]))[0];
  }),

  /** A copy of a page (same product, photos, text, prices, pixels…), « (copie) » in its name, a new free address, offline. */
  'landing.duplicate': proc(['marketer'], z.object({ id }), async (ctx, { id }) => {
    const src = (await ctx.db.query('SELECT slug, title FROM landing_pages WHERE id = $1', [id]))[0];
    if (!src) throw notFound('Page introuvable');
    const slug = await freeLandingSlug(ctx.db, String(src.slug));
    const title = `${String(src.title ?? '').slice(0, 180)} (copie)`.trim();
    const r = await ctx.db.query(
      `INSERT INTO landing_pages (product_id, slug, active, title, color, price, old_price, description, variant_label, fraud_level, images, pixel_id, stock_mode, meta_pixels, tiktok_pixels, whatsapp, meta_pixel_ref, tiktok_pixel_ref, link_use, abandoned_purchase, purchase_at, created_by)
       SELECT product_id, $2, false, $3, color, price, old_price, description, variant_label, fraud_level, images, pixel_id, stock_mode, meta_pixels, tiktok_pixels, whatsapp, meta_pixel_ref, tiktok_pixel_ref, link_use, abandoned_purchase, purchase_at, $4
         FROM landing_pages WHERE id = $1 RETURNING id`,
      [id, slug, title, ctx.session.profile.id],
    );
    const pid = num(r[0].id);
    ctx.emit({ type: 'stock' });
    return (await listPages(ctx.db, ctx.now(), [pid]))[0];
  }),

  'landing.remove': proc(['marketer'], z.object({ id }), async (ctx, { id }) => {
    await ctx.db.query('DELETE FROM landing_pages WHERE id = $1', [id]);
    await ctx.db.query('DELETE FROM landing_visits WHERE landing_id = $1', [id]);
    ctx.emit({ type: 'stock' });
    return { ok: true };
  }),

  /**
   * a picture already compressed by the editor (WebP, or JPEG where the browser cannot write WebP, base64): 160 / 480 /
   * 960 px wide, the 720 width and the tiny placeholder when the compressor made them, and what it did (info)
   */
  'landing.addImage': proc(
    ['marketer'],
    z.object({
      w: z.number().int().min(1).max(10000),
      h: z.number().int().min(1).max(10000),
      t160: B64(60_000),
      w320: B64(200_000).optional(),
      w480: B64(400_000),
      w720: B64(800_000).optional(),
      w960: B64(1_200_000),
      lqip: B64(4_000).optional(),
      info: ImageInfo.optional(),
    }),
    async (ctx, i) => {
      const r = (
        await ctx.db.query('INSERT INTO landing_images (w, h, t160, w480, w720, w960, lqip, info, created_by, w320) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) RETURNING id', [
          i.w,
          i.h,
          i.t160,
          i.w480,
          i.w720 ?? null,
          i.w960,
          i.lqip ?? null,
          i.info ? JSON.stringify(i.info) : null,
          ctx.session.profile.id,
          i.w320 ?? null,
        ])
      )[0];
      return { id: num(r.id), url: null, w: i.w, h: i.h, thumb: b64(i.t160), src: b64(i.w480), info: i.info ?? null } satisfies LandingImageRow;
    },
  ),

  /** the 320 width of a picture stored before it existed (made by the editor from the 480 file); kept only once */
  'landing.addW320': proc(['marketer'], z.object({ id, w320: B64(200_000), bytes: Bytes, ssim: Ssim }), async (ctx, i) => {
    const r = await ctx.db.query(
      `UPDATE landing_images SET w320 = $2,
         info = CASE WHEN info IS NULL THEN NULL ELSE jsonb_set(jsonb_set(info, '{bytes,w320}', to_jsonb($3::int)), '{ssim,w320}', to_jsonb($4::float8)) END
       WHERE id = $1 AND w320 IS NULL RETURNING info`,
      [i.id, i.w320, i.bytes, i.ssim],
    );
    return { ok: r.length > 0, info: r[0] ? readJson<LandingImageInfo>(r[0].info) : null };
  }),

  /** products a page can be made for (with their SKU, for an address when the name is in Arabic): those on sale, and
   *  those « À faire » (a page is one of the things they wait for) */
  'landing.products': proc(['marketer'], z.object({}), async (ctx) =>
    (await ctx.db.query(`SELECT id, name, sku, price FROM products p WHERE ${WORKED_ON('p')} AND NOT is_service ORDER BY lower(name)`)).map((r: any) => ({
      id: num(r.id),
      name: String(r.name),
      sku: String(r.sku ?? ''),
      price: num(r.price),
    })),
  ),

  /** the saved page as the customer sees it, inside Pilotix (the order goes to the window around it) */
  'landing.preview': proc(['marketer'], z.object({ slug: z.string().max(80), group: z.string().max(80).optional() }), async (ctx, i) => ({
    html: await landingHtml(ctx, i.slug, { mode: 'parent', post: '', geo: '', lead: 'parent', imgBase: null, group: i.group }),
  })),

  // ---------------------------------------------------------------- products without a page
  /** products on sale or « À faire » (not services) with no page yet, newest first, except those set aside */
  'landing.missing': proc(['marketer'], z.object({}), async (ctx) => {
    const s = await landingSettings(ctx.db);
    const rows = await ctx.db.query(
      `SELECT p.id, p.name, p.sku, p.price, p.photo, p.created_at,
         (SELECT COALESCE(sum(st.qty), 0)::int FROM stock st JOIN product_variants v ON v.id = st.variant_id WHERE v.product_id = p.id) AS stock
       FROM products p WHERE ${WORKED_ON('p')} AND NOT p.is_service AND NOT (p.id = ANY($1::bigint[]))
         AND NOT EXISTS (SELECT 1 FROM landing_pages l WHERE l.product_id = p.id)
       ORDER BY p.created_at DESC, p.id DESC LIMIT 100`,
      [s.ignored ?? []],
    );
    return rows.map((r: any) => ({ id: num(r.id), name: String(r.name), sku: String(r.sku ?? ''), price: num(r.price), photo: r.photo ?? null, stock: num(r.stock), createdAt: iso(r.created_at) }));
  }),

  /** One click: a page for a product from what Pilotix knows of it (the product's page when it already has one). */
  'landing.quickCreate': proc(['marketer'], z.object({ productId: id }), async (ctx, i) => {
    const r = await quickCreatePage(ctx.db, i.productId, ctx.session.profile.id);
    ctx.emit({ type: 'stock' });
    return { ...r, page: (await listPages(ctx.db, ctx.now(), [r.id]))[0] };
  }),

  /** A product that will never get a page (an accessory…): no alert for it any more (or again). */
  'landing.ignore': proc(['marketer'], z.object({ productId: id, on: z.boolean() }), async (ctx, i) => {
    const s = await landingSettings(ctx.db);
    const set = new Set((s.ignored ?? []).map(Number));
    if (i.on) set.add(i.productId);
    else set.delete(i.productId);
    await setSetting(ctx.db, 'landing', { ...s, ignored: [...set] }, ctx.session.profile.id);
    ctx.emit({ type: 'stock' });
    return { ok: true };
  }),

  /** For Produits & stock: the pages of each product (the depot sees which products have none). */
  'landing.coverage': proc(['depot', 'marketer'], z.object({}), async (ctx) => {
    const s = await landingSettings(ctx.db);
    const rows = await ctx.db.query(`SELECT product_id, count(*)::int AS n, count(*) FILTER (WHERE active)::int AS live, min(id) AS first_id FROM landing_pages GROUP BY product_id`);
    return { pages: rows.map((r: any) => ({ productId: num(r.product_id), pages: num(r.n), live: num(r.live), firstId: num(r.first_id) })), ignored: (s.ignored ?? []).map(Number) };
  }),

  // ---------------------------------------------------------------- settings: Meta pixel, abandoned orders, automations
  'landing.settings.get': proc(['marketer'], z.object({}), async (ctx) => {
    const s = await landingSettings(ctx.db);
    const own = !!String((await ctx.db.query(`SELECT value FROM settings WHERE key = $1`, [LANDING_CAPI_SECRET]))[0]?.value ?? '');
    const ads = !!String((await ctx.db.query(`SELECT value FROM settings WHERE key = 'secret_meta_token'`))[0]?.value ?? '');
    return {
      settings: {
        pixelId: s.pixelId, testEventCode: s.testEventCode, purchaseAt: s.purchaseAt, abandonedPurchase: s.abandonedPurchase !== false, abandonAfterMin: s.abandonAfterMin, autoCreate: s.autoCreate, storeSlug: s.storeSlug ?? '', turnstileSiteKey: s.turnstileSiteKey ?? '',
        whatsapp: s.whatsapp ?? { on: false, number: '', label: WHATSAPP_DEFAULT.label, message: WHATSAPP_DEFAULT.message },
      },
      /** Cloudflare Turnstile's secret key is saved (it never leaves the server either) */
      turnstile: !!String((await ctx.db.query(`SELECT value FROM settings WHERE key = $1`, [LANDING_TURNSTILE_SECRET]))[0]?.value ?? ''),
      /** Pilotix keeps a Cloudflare widget for the pages' address: protected with nothing to do */
      turnstileAuto: !!(pagesUrlOf(ctx) && (await ctx.server?.turnstileSite?.(hostOf(pagesUrlOf(ctx))))),
      /** the store's part of the address in use (the chosen one, else made from the shop's name) */
      store: await landingStore(ctx.db, s),
      /** where the pages are: their own address (https://go.<domain>), or the site's ('' : the app's own server) */
      pagesUrl: ctx.server?.pagesUrl?.() ?? '',
      /** a shop of a multi-shop server: its link name was chosen when it was made and never changes (its webhooks use it too) */
      storeFixed: !!ctx.shop,
      /** the token itself never leaves the server */
      capi: { own, ads },
      /** products set aside (« Pas de page »): they can get their alert back */
      ignored: (await ctx.db.query(`SELECT id, name FROM products WHERE id = ANY($1::bigint[]) ORDER BY lower(name)`, [s.ignored ?? []])).map((r: any) => ({ id: num(r.id), name: String(r.name) })),
      demo: simulated(ctx),
      /** what to paste in the ad's « URL parameters » (Meta fills the {{…}}): the same Pilotix adds to a new ad made by hand */
      urlParams: HAND_URL_TAGS,
      /** the same for TikTok (its « URL parameters » / tracking: TikTok fills the __…__; an ad group is « adset », an ad « ad ») */
      tiktokUrlParams: 'utm_source=tiktok&utm_medium=paid&utm_campaign=__CAMPAIGN_NAME__&utm_content=__CID_NAME__&campaign_id=__CAMPAIGN_ID__&adset_id=__AID__&ad_id=__CID__&placement=__PLACEMENT__',
    };
  }),

  /**
   * « Pourquoi nous »: one picture for the whole shop (stored like a description picture: landing.addImage), shown on
   * every landing page before or after the product's description. imageId null takes it off every page.
   */
  'landing.why.get': proc(['marketer'], z.object({}), async (ctx) => {
    const w = (await landingSettings(ctx.db)).why ?? { imageId: null, first: false };
    const row = w.imageId ? (await ctx.db.query(`SELECT id, w, h, t160, w480 FROM landing_images WHERE id = $1`, [w.imageId]))[0] : null;
    return { imageId: row ? num(row.id) : null, first: !!w.first, image: row ? { id: num(row.id), w: num(row.w), h: num(row.h), thumb: `data:image/webp;base64,${row.t160}`, src: `data:image/webp;base64,${row.w480}` } : null, pages: num((await ctx.db.query(`SELECT count(*) AS n FROM landing_pages WHERE active`))[0]?.n) };
  }),
  'landing.why.save': proc(['marketer'], z.object({ imageId: id.nullable(), first: z.boolean() }), async (ctx, i) => {
    if (i.imageId && !(await ctx.db.query(`SELECT 1 FROM landing_images WHERE id = $1`, [i.imageId])).length) throw bad('Image introuvable : envoyez-la de nouveau.');
    await setSetting(ctx.db, 'landing', { ...(await landingSettings(ctx.db)), why: { imageId: i.imageId, first: i.first } }, ctx.session.profile.id);
    ctx.emit({ type: 'settings' });
    return { ok: true };
  }),

  'landing.settings.save': proc(['marketer'], SettingsInput, async (ctx, i) => {
    const { capiToken, turnstileSecret, ...rest } = i;
    // a page of the app from before the switch (no field): the shop's choice stays as it is
    if (rest.abandonedPurchase === undefined) delete rest.abandonedPurchase;
    if (capiToken !== '' && !ctx.session.isAdmin) throw forbidden('Seul l’administrateur modifie le jeton Meta');
    if (turnstileSecret !== '' && !ctx.session.isAdmin) throw forbidden('Seul l’administrateur modifie la clé secrète Cloudflare');
    const cur = await landingSettings(ctx.db);
    // the store's part of the links: on the platform, the shop's name there, chosen once and never changed (shop #1's
    // too); a server with a single shop chooses its own
    if (ctx.shop) rest.storeSlug = ctx.shop.slug;
    else if (rest.storeSlug && rest.storeSlug !== cur.storeSlug && (await ctx.server?.storeTaken?.(rest.storeSlug)))
      throw bad('Ce nom est déjà pris par une autre boutique Pilotix, choisissez-en un autre');
    await setSetting(ctx.db, 'landing', { ...cur, ...rest }, ctx.session.profile.id);
    if (turnstileSecret === null) await ctx.db.query(`DELETE FROM settings WHERE key = $1`, [LANDING_TURNSTILE_SECRET]);
    else if (turnstileSecret.trim())
      await ctx.db.query(
        `INSERT INTO settings (key, value, updated_by) VALUES ($1,$2,$3) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = now(), updated_by = EXCLUDED.updated_by`,
        [LANDING_TURNSTILE_SECRET, JSON.stringify(sealString(turnstileSecret.trim())), ctx.session.profile.id],
      );
    if (capiToken === null) await ctx.db.query(`DELETE FROM settings WHERE key = $1`, [LANDING_CAPI_SECRET]);
    else if (capiToken.trim()) {
      await ctx.db.query(
        `INSERT INTO settings (key, value, updated_by) VALUES ($1,$2,$3) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = now(), updated_by = EXCLUDED.updated_by`,
        [LANDING_CAPI_SECRET, JSON.stringify(sealString(capiToken.trim())), ctx.session.profile.id],
      );
      // what waited for a token (or failed with the old one) leaves now
      await requeueMetaEvents(ctx.db, ctx.now());
    }
    ctx.emit({ type: 'settings' });
    return { ok: true };
  }),

  /** « Renvoyer »: events that could not leave are tried again (the ones Meta still takes: 7 days). */
  'landing.retryEvents': proc(['marketer'], z.object({}), async (ctx) => {
    const n = await requeueMetaEvents(ctx.db, ctx.now());
    await afterChange(ctx);
    return { requeued: n };
  }),

  /** What was sent to Meta (or not, and why), newest first. */
  'landing.events': proc(['marketer'], z.object({ limit: z.number().int().min(1).max(200).default(60), ...EventScope }), async (ctx, i) => {
    await afterChange(ctx);
    const hide = noOrderAccess(ctx);
    const w = eventWhere(ctx.now(), i);
    const rows = await ctx.db.query(
      `SELECT e.*, o.ref, o.customer_name AS o_name, a.customer_name AS a_name, a.phone AS a_phone, k.customer_name AS k_name, l.slug
       FROM meta_events e LEFT JOIN orders o ON o.id = e.order_id LEFT JOIN landing_leads a ON a.id = e.lead_id LEFT JOIN landing_blocked k ON k.id = e.blocked_id
         LEFT JOIN landing_pages l ON l.id = e.landing_id
       WHERE ${w.sql} AND e.event_name <> 'PageView'
       ORDER BY e.at DESC, e.id DESC LIMIT ${i.limit}`,
      w.args,
    );
    // the pages' visits (PageView, one per visit) are counted on the page cards, not listed one by one
    const k = (await ctx.db.query(`SELECT status, count(*)::int AS n FROM meta_events WHERE at > now() - interval '30 days' AND event_name <> 'PageView' GROUP BY 1`)).reduce(
      (m: Record<string, number>, r: any) => ({ ...m, [r.status]: num(r.n) }),
      {},
    );
    return {
      counts: k as Record<string, number>,
      rows: rows.map((r: any) => ({
        id: num(r.id),
        at: iso(r.at),
        sentAt: isoOrNull(r.sent_at),
        name: r.event_name as 'Purchase' | 'InitiateCheckout' | 'Confirmed' | 'Lead' | 'Delivered' | 'FakeOrder' | 'Competitor',
        pixelId: r.pixel_id,
        status: r.status as 'queued' | 'sending' | 'sent' | 'failed' | 'skipped' | 'simulated',
        error: r.error ?? null,
        value: numOrNull(r.value),
        orderId: numOrNull(r.order_id),
        ref: r.ref ?? null,
        customer: hide ? (r.o_name ?? r.a_name ?? r.k_name ? PII_HIDDEN : null) : r.o_name ?? r.a_name ?? r.k_name ?? null,
        phone: hide ? (r.a_phone ? PII_HIDDEN : null) : r.a_phone ?? null,
        slug: r.slug ?? null,
        platform: (r.platform === 'tiktok' ? 'tiktok' : 'meta') as 'meta' | 'tiktok',
      })),
    };
  }),

  /** Landing pages › Événements: what the server sent, page by page (one card per page), over the last days. */
  'landing.eventStats': proc(['marketer'], z.object(EventScope), async (ctx, i) => {
    const days = i.days ?? 14;
    const w = eventWhere(ctx.now(), { ...i, days });
    const rows = await ctx.db.query(
      `SELECT coalesce(e.landing_id, 0) AS lid, e.platform, e.event_name, e.status, to_char(e.at + interval '1 hour', 'YYYY-MM-DD') AS d, count(*)::int AS n
       FROM meta_events e WHERE ${w.sql} GROUP BY 1, 2, 3, 4, 5`,
      w.args,
    );
    // the pages' own visitors (one per device and day; robots are not counted): the top of the funnel, whatever the platform
    const dayList = Array.from({ length: days }, (_, k) => new Date(ctx.now() + 3_600_000 - (days - 1 - k) * 86_400_000).toISOString().slice(0, 10));
    const visits = i.landingId === 0 ? [] : await ctx.db.query(
      `SELECT landing_id AS lid, to_char(day, 'YYYY-MM-DD') AS d, count(*)::int AS n FROM landing_visits WHERE day >= $1 ${i.landingId ? 'AND landing_id = $2' : ''} GROUP BY 1, 2`,
      i.landingId ? [dayList[0], i.landingId] : [dayList[0]],
    );
    const ids = [...new Set([...rows, ...visits].map((r: any) => num(r.lid)).filter(Boolean))];
    const pages = ids.length
      ? await ctx.db.query(`SELECT l.id, l.slug, l.title, l.active, p.name AS product FROM landing_pages l LEFT JOIN products p ON p.id = l.product_id WHERE l.id = ANY($1)`, [ids])
      : [];
    const blank = () => ({ visits: 0, purchase: 0, lead: 0, checkout: 0, fake: 0, delivered: 0 });
    const out = new Map<number, ReturnType<typeof eventCard>>();
    const cardOf = (lid: number) => {
      let c = out.get(lid);
      if (!c) {
        const pg = (pages as any[]).find((x) => num(x.id) === lid);
        c = eventCard(lid, pg, dayList.map((day) => ({ day, ...blank() })));
        out.set(lid, c);
      }
      return c;
    };
    for (const v of visits as any[]) {
      // a removed page's visits are not shown (its events are: they were sent)
      if (!(pages as any[]).some((x) => num(x.id) === num(v.lid))) continue;
      const c = cardOf(num(v.lid));
      c.visits += num(v.n);
      const s = c.series.find((x) => x.day === v.d);
      if (s) s.visits += num(v.n);
    }
    for (const r of rows as any[]) {
      // the visits the server sent (one per visit: many): counted apart, so « % sent » and the warnings stay about the
      // orders' events; a group page's (no page card) are not shown
      if (r.event_name === 'PageView') {
        if (!num(r.lid)) continue;
        const c = cardOf(num(r.lid));
        c.meta = true;
        if (r.status === 'sent' || r.status === 'simulated') c.visitsSent += num(r.n);
        else if (r.status === 'failed' || r.status === 'skipped') c.visitsLost += num(r.n);
        continue;
      }
      const c = cardOf(num(r.lid));
      const n = num(r.n);
      const kind = EVENT_KIND[r.event_name as string];
      if (r.platform === 'tiktok') c.tiktok = true;
      else c.meta = true;
      if (r.status === 'sent' || r.status === 'simulated') {
        c.sent += n;
        if (kind) {
          c[kind] += n;
          const s = c.series.find((x) => x.day === r.d);
          if (s) s[kind] += n;
        }
      } else if (r.status === 'skipped') c.skipped += n;
      else if (r.status === 'failed') c.failed += n;
      else c.waiting += n;
    }
    const cards = [...out.values()].sort((a, b) => b.sent + b.skipped + b.failed - (a.sent + a.skipped + a.failed) || b.visits - a.visits || a.id - b.id);
    return { days, cards };
  }),

  /**
   * Landing pages › Événements: what Meta says of each Meta pixel (dataset): the match quality of its events (0–10)
   * and how many browser events the server also sent. Asked from Meta at most once every 6 hours (kept in the
   * settings), or at once with `refresh`. A pixel Meta refuses says why. In the demo: an example, said as such.
   */
  'landing.eventQuality': proc(['marketer'], z.object({ refresh: z.boolean().default(false) }), async (ctx, i) => {
    const pixels = (await listPixels(ctx.db)).filter((p) => p.platform === 'meta');
    const kept = await getRaw<{ at: number; sets: QualitySet[] } | null>(ctx.db, QUALITY_KEY, null);
    const same = kept && kept.sets.length === pixels.length && kept.sets.every((x) => pixels.some((p) => p.pixelId === x.pixelId));
    if (kept && same && !i.refresh && ctx.now() - kept.at < QUALITY_TTL_MS) return { at: new Date(kept.at).toISOString(), demo: !ctx.server, sets: kept.sets };
    const sets: QualitySet[] = [];
    for (const p of pixels) {
      const base = { pixelId: p.pixelId, name: p.name, pages: p.pages };
      if (!ctx.server) {
        sets.push({ ...base, error: null, events: QUALITY_DEMO });
        continue;
      }
      try {
        const r = (await ctx.server.meta('quality', { pixelId: p.pixelId, token: await pixelToken(ctx.db, 'meta', p.pixelId) }, ctx)) as { events: QualitySet['events'] };
        sets.push({ ...base, error: null, events: r.events });
      } catch (e) {
        sets.push({ ...base, error: e instanceof Error ? e.message.slice(0, 300) : 'Meta n’a pas répondu', events: [] });
      }
    }
    await setRaw(ctx.db, QUALITY_KEY, { at: ctx.now(), sets });
    return { at: new Date(ctx.now()).toISOString(), demo: !ctx.server, sets };
  }),

  // ---------------------------------------------------------------- public side (the server calls these as the system)
  'landing.html': proc(
    [],
    z.object({ slug: z.string().max(80), mode: z.enum(['live', 'parent', 'preview']), post: z.string().max(500).default(''), geo: z.string().max(500).default(''), lead: z.string().max(500).default(''), imgBase: z.string().max(500).nullable().default(null), site: z.string().max(500).optional(), url: z.string().max(600).optional(), group: z.string().max(80).optional(), seen: z.string().max(600).optional(), team: z.boolean().optional() }),
    async (ctx, i) => landingPage(ctx, i.slug, i),
  ),
  /** A page (or a group page) in front of a person (« …/lp/<page>/seen »): the visit is counted, and told to Meta. */
  'landing.seen': proc([], SeenInput, (ctx, i) => pageSeen(ctx, i)),

  'landing.llms': proc([], z.object({ site: z.string().max(500), pagesBase: z.string().max(500).optional() }), async (ctx, i) => ({ text: await landingLlms(ctx.db, i.site, i.pagesBase) })),
  /**
   * The links shown in Pilotix: the store's part of the pages' address (site/<store>/<page>), the address they live at
   * (go.<domain> once it answers; '' in the demo) and `prefix`, what every page link starts with now: the boutique's own
   * domain or <pagesUrl>/<store>/ (Réglages › « Liens des pages »: modules/pagelinks.ts). `sample`: a page, for examples.
   * `ownPrefix` / `pilotixPrefix`: each address's start, for a page or a group with its own choice (`ownPrefix`: '' while
   * the domain is not ready or does not reach the server; its links then use `pilotixPrefix`, as prefixFor does).
   */
  'landing.store': proc(null, z.object({}), async (ctx) => {
    const l = await pageLinks(ctx);
    const sample = (await ctx.db.query(`SELECT slug FROM landing_pages WHERE active ORDER BY id DESC LIMIT 1`).catch(() => [] as any[]))[0]?.slug;
    return {
      store: l.store, pagesUrl: ctx.server?.pagesUrl?.() ?? '', prefix: l.prefix, choice: l.choice, own: l.own, usesOwn: l.usesOwn,
      ownPrefix: l.ownPrefix, pilotixPrefix: l.pilotixPrefix, sample: sample ? String(sample) : null,
    };
  }),

  /**
   * An HD photo's light copy for the pages (/lp/hd/<id>/<width>-<tag>.webp): made once by the server (WebP, at most that
   * width) and kept; null: no such photo (or the tag is wrong). `w: 'meta'`: its JPEG copy for Meta's and TikTok's
   * catalogs (/lp/hd/<id>/meta-<tag>.jpg), made when asked (they download it once, Cloudflare keeps it); null too when
   * the server cannot make it (never its small copy: a catalog would refuse it).
   */
  'landing.hdPhoto': proc([], z.object({ id, w: z.union([z.literal('meta'), z.number().int().refine((w) => (HD_WIDTHS as readonly number[]).includes(w))]), tag: z.string().regex(/^[a-z0-9]{1,12}$/) }), async (ctx, i) => {
    const r = (await ctx.db.query(`SELECT id, store, key, data, thumb FROM product_photos WHERE id = $1 AND kind = 'photo'`, [i.id]))[0];
    if (!r || hdTag(r) !== i.tag) return null;
    if (i.w === 'meta') {
      const jpg: any = ctx.server?.dellal ? await ctx.server.dellal('landingHd', { key: r.store === 'r2' ? r.key : null, data: r.store === 'local' ? r.data : null, width: HD_CATALOG_SIDE, jpeg: true }, ctx).catch(() => null) : null;
      return jpg?.base64 ? { type: 'image/jpeg', base64: String(jpg.base64) } : null;
    }
    const have = (await ctx.db.query('SELECT webp FROM landing_hd WHERE photo_id = $1 AND width = $2', [i.id, i.w]))[0];
    if (have) return { type: 'image/webp', base64: String(have.webp) };
    const made: any = ctx.server?.dellal ? await ctx.server.dellal('landingHd', { key: r.store === 'r2' ? r.key : null, data: r.store === 'local' ? r.data : null, width: i.w }, ctx).catch(() => null) : null;
    if (!made?.base64) {
      // no server to make it (the browser preview): its 320 px copy
      const t = /^data:(image\/(?:jpeg|png|webp));base64,(.+)$/.exec(String(r.thumb ?? ''));
      return t ? { type: t[1], base64: t[2] } : null;
    }
    await ctx.db.query('INSERT INTO landing_hd (photo_id, width, webp) VALUES ($1, $2, $3) ON CONFLICT (photo_id, width) DO NOTHING', [i.id, i.w, made.base64]);
    return { type: 'image/webp', base64: String(made.base64) };
  }),

  /** a product's photo for its pages (/lp/pp/<product>/<m|v<id>>-<version>.<ext>); null: none */
  'landing.productPhoto': proc([], z.object({ productId: id, key: z.string().regex(/^(m|v\d{1,12})$/) }), async (ctx, i) => productPhotoFile(ctx.db, i.productId, i.key)),

  /** the shop's logo for the pages' tab icon (/lp/icon/<version>); null: the server sends Pilotix's icon */
  'landing.icon': proc([], z.object({}), async (ctx) => {
    const u = (await getSetting(ctx.db, 'logo')).url ?? null;
    const m = u ? /^data:(image\/(?:png|jpeg|webp|svg\+xml));base64,([A-Za-z0-9+/=]+)$/.exec(u) : null;
    return m ? { type: m[1], base64: m[2] } : null;
  }),

  'landing.image': proc([], z.object({ id, size: z.enum(['160', '320', '480', '720', '960']) }), async (ctx, i) => {
    // a picture from before the compressor has no 720 width: the 960 one instead (and no 320: the 480 one)
    const col = i.size === '160' ? 't160' : i.size === '320' ? 'COALESCE(w320, w480)' : i.size === '480' ? 'w480' : i.size === '720' ? 'COALESCE(w720, w960)' : 'w960';
    const r = (await ctx.db.query(`SELECT ${col} AS b FROM landing_images WHERE id = $1`, [i.id]))[0];
    if (!r) throw notFound('Image introuvable');
    return { base64: String(r.b) };
  }),

  'landing.submit': proc([], SubmitInput, (ctx, i) => submitOrder(ctx, i)),
  /** The page's « code » field (public, through the server): does it work for these products, and what it takes off. */
  'landing.code': proc(null, z.object({ slug: z.string().max(80), code: z.string().max(30), total: z.number().int().min(0).max(100_000_000) }), async (ctx, i) => {
    if (!(await promoSettings(ctx.db)).enabled) return { ok: false, reason: 'unknown' };
    const r = await checkPromo(ctx.db, i.code, i.total, ctx.now());
    // a code still waiting for its person to follow the page is « unknown » to the page
    if (!r.ok) return { ok: false, reason: r.reason === 'waiting' ? 'unknown' : r.reason, ...(r.reason === 'small' ? { min: r.minOrder } : {}) };
    return { ok: true, code: r.code, pct: r.pct, amount: r.amount, min: r.minOrder, discount: r.discount };
  }),
  'landing.optin': proc([], OptinInput, (ctx, i) => optinAfterOrder(ctx, i)),
  'landing.capture': proc([], CaptureInput, async (ctx, i) => {
    const r = await captureLead(ctx, i);
    return r;
  }),
  /** the server's job (every minute) and the cron hook */
  'landing.run': proc([], z.object({}), (ctx) => landingRun(ctx)),

  // ---------------------------------------------------------------- « Commandes bloquées » and « Abandonnées »
  'landing.counts': proc([...MARKETING_WATCH], z.object({}), async (ctx) => {
    await afterChange(ctx);
    return landingCounts(ctx.db, ctx.now());
  }),

  'landing.blocked': proc(
    [...MARKETING_WATCH],
    z.object({ status: z.enum(['blocked', 'restored', 'dismissed', 'all']).default('blocked'), q: z.string().max(100).optional(), page: z.number().int().min(1).default(1), pageSize: z.number().int().min(1).max(200).default(50) }),
    async (ctx, f) => {
      const params: unknown[] = [];
      const where: string[] = [];
      if (f.status !== 'all') where.push(`b.status = $${params.push(f.status)}`);
      const q = f.q?.trim();
      const hide = noOrderAccess(ctx);
      if (q && !hide) where.push(`(b.customer_name ILIKE '%' || $${params.push(q)} || '%' OR b.phone LIKE '%' || $${params.push(q.replace(/\D/g, '') || q)} || '%')`);
      const W = where.length ? `WHERE ${where.join(' AND ')}` : '';
      const total = num((await ctx.db.query(`SELECT count(*)::int AS n FROM landing_blocked b ${W}`, params))[0]?.n);
      const stats = (
        await ctx.db.query(
          `SELECT count(*) FILTER (WHERE status = 'blocked')::int AS blocked, count(*) FILTER (WHERE status = 'restored')::int AS restored,
                  count(*) FILTER (WHERE status = 'dismissed')::int AS dismissed, count(*) FILTER (WHERE at > now() - interval '7 days')::int AS week,
                  (SELECT count(*)::int FROM landing_submits WHERE at > now() - interval '7 days') AS submits
           FROM landing_blocked`,
        )
      )[0];
      const rows = await ctx.db.query(
        `SELECT b.*, l.slug, p.name AS product_name, v.title AS variant_title, h.name AS handled_name, o.ref AS order_ref
         FROM landing_blocked b LEFT JOIN landing_pages l ON l.id = b.landing_id LEFT JOIN products p ON p.id = b.product_id
         LEFT JOIN product_variants v ON v.id = b.variant_id LEFT JOIN profiles h ON h.id = b.handled_by LEFT JOIN orders o ON o.id = b.order_id
         ${W} ORDER BY b.at DESC LIMIT $${params.push(f.pageSize)} OFFSET $${params.push((f.page - 1) * f.pageSize)}`,
        params,
      );
      return {
        total,
        page: f.page,
        pageSize: f.pageSize,
        stats: { blocked: num(stats?.blocked), restored: num(stats?.restored), dismissed: num(stats?.dismissed), week: num(stats?.week), submits: num(stats?.submits) },
        rows: rows.map((r: any) => ({
          id: num(r.id),
          at: iso(r.at),
          slug: r.slug ?? null,
          productName: r.product_name ?? '—',
          variantTitle: r.variant_title || '',
          qty: num(r.qty),
          unitPrice: num(r.unit_price),
          customerName: hide ? PII_HIDDEN : r.customer_name,
          phone: hide ? PII_HIDDEN : r.phone,
          wilayaId: numOrNull(r.wilaya_id),
          commune: r.commune,
          score: num(r.score),
          reasons: (readJson<FraudReason[]>(r.reasons) ?? []) as FraudReason[],
          ip: r.ip ?? null,
          userAgent: r.user_agent ?? null,
          status: r.status as 'blocked' | 'restored' | 'dismissed',
          orderId: numOrNull(r.order_id),
          orderRef: r.order_ref ?? null,
          handledBy: r.handled_name ?? null,
          handledAt: isoOrNull(r.handled_at),
          utm: readJson<Record<string, string>>(r.utm),
        })),
      };
    },
  ),

  /**
   * « Protection »: what the fake-order check did over a period — orders received, passed, put to review, blocked,
   * merged (sent again); day by day; the reasons that weigh most; per page; the attacks (one device sending many
   * numbers, numbers in a row) and the devices agents marked. Marketer-only accounts see no customer.
   */
  'landing.protection': proc([...MARKETING_WATCH], z.object({ days: z.number().int().min(1).max(90).default(7) }), async (ctx, i) => {
    const db = ctx.db;
    const now = ctx.now();
    const from = isoAt(now - i.days * 86_400_000);
    const hide = noOrderAccess(ctx);
    const t = (
      await db.query(
        `SELECT count(*)::int AS submits,
                count(*) FILTER (WHERE verdict = 'allow' AND NOT merged)::int AS allowed,
                count(*) FILTER (WHERE verdict = 'review' AND NOT merged)::int AS review,
                count(*) FILTER (WHERE verdict = 'block')::int AS blocked,
                count(*) FILTER (WHERE merged)::int AS merged,
                count(DISTINCT order_id) FILTER (WHERE verdict <> 'block' AND NOT merged AND EXISTS (
                  SELECT 1 FROM orders o WHERE o.id = landing_submits.order_id AND (o.conf_status IN (${SQL_CONF_CONFIRMED}) OR o.follow_status IN (${SQL_FOLLOW_DELIVERED}))))::int AS confirmed
         FROM landing_submits WHERE at > $1`,
        [from],
      )
    )[0];
    const handled = (
      await db.query(
        `SELECT count(*) FILTER (WHERE status = 'restored')::int AS restored, count(*) FILTER (WHERE status = 'blocked')::int AS waiting,
                (SELECT count(*)::int FROM fraud_marks WHERE at > $1 AND NOT lifted) AS marked,
                (SELECT count(*)::int FROM fraud_marks WHERE at > $1 AND NOT lifted AND reason = 'competitor') AS competitor
         FROM landing_blocked WHERE at > $1`,
        [from],
      )
    )[0];
    // day by day (Algiers time)
    const days = await db.query(
      `SELECT to_char(at AT TIME ZONE 'Africa/Algiers', 'YYYY-MM-DD') AS day,
              count(*) FILTER (WHERE verdict = 'allow')::int AS allowed, count(*) FILTER (WHERE verdict = 'review')::int AS review, count(*) FILTER (WHERE verdict = 'block')::int AS blocked
       FROM landing_submits WHERE at > $1 GROUP BY 1 ORDER BY 1`,
      [from],
    );
    // the hours the blocked ones came at (attacks often come at night, when nobody watches)
    const hours = await db.query(
      `SELECT extract(hour FROM at AT TIME ZONE 'Africa/Algiers')::int AS h, count(*)::int AS n FROM landing_submits WHERE at > $1 AND verdict = 'block' GROUP BY 1`,
      [from],
    );
    // the reasons: blocked orders (their list keeps them) and the ones put to review (kept on the submit since 043)
    const reasons = await db.query(
      `SELECT r->>'code' AS code, count(*) FILTER (WHERE x.kind = 'block')::int AS blocked, count(*) FILTER (WHERE x.kind = 'review')::int AS review
       FROM (SELECT 'block' AS kind, reasons FROM landing_blocked WHERE at > $1
             UNION ALL SELECT 'review', reasons FROM landing_submits WHERE at > $1 AND verdict = 'review' AND reasons IS NOT NULL) x,
            jsonb_array_elements(x.reasons) r
       WHERE (r->>'points')::int > 0 GROUP BY 1 ORDER BY count(*) DESC LIMIT 12`,
      [from],
    );
    const pages = await db.query(
      `SELECT l.slug, COALESCE(NULLIF(l.title, ''), p.name) AS title, count(*)::int AS submits,
              count(*) FILTER (WHERE s.verdict = 'review')::int AS review, count(*) FILTER (WHERE s.verdict = 'block')::int AS blocked
       FROM landing_submits s JOIN landing_pages l ON l.id = s.landing_id LEFT JOIN products p ON p.id = l.product_id
       WHERE s.at > $1 GROUP BY 1, 2 ORDER BY count(*) FILTER (WHERE s.verdict = 'block') DESC, count(*) DESC LIMIT 10`,
      [from],
    );
    // attacks: one device that sent 3 numbers or more, or 3 orders or more held back; and numbers in a row (same first 8 digits)
    const devices = await db.query(
      `SELECT s.fp AS key, count(*)::int AS n, count(DISTINCT s.phone)::int AS phones, count(*) FILTER (WHERE s.verdict = 'block')::int AS blocked,
              count(*) FILTER (WHERE s.verdict = 'review')::int AS review, min(s.at) AS first, max(s.at) AS last,
              array_agg(DISTINCT s.phone) FILTER (WHERE s.phone IS NOT NULL) AS list, array_agg(DISTINCT l.slug) FILTER (WHERE l.slug IS NOT NULL) AS slugs,
              (SELECT bool_or(m.reason = 'competitor') FROM fraud_marks m WHERE m.kind = 'device' AND m.value = s.fp AND NOT m.lifted) AS competitor,
              (SELECT count(*)::int FROM fraud_marks m WHERE m.kind = 'device' AND m.value = s.fp AND NOT m.lifted AND m.reason = 'fake') AS fakes
       FROM landing_submits s LEFT JOIN landing_pages l ON l.id = s.landing_id
       WHERE s.at > $1 AND s.fp IS NOT NULL AND s.fp <> ''
       GROUP BY s.fp HAVING count(DISTINCT s.phone) >= 3 OR count(*) FILTER (WHERE s.verdict <> 'allow') >= 3
       ORDER BY count(*) FILTER (WHERE s.verdict <> 'allow') DESC, count(*) DESC LIMIT 12`,
      [from],
    );
    const rows = await db.query(
      `SELECT left(s.phone, 8) AS key, count(*)::int AS n, count(DISTINCT s.phone)::int AS phones, count(*) FILTER (WHERE s.verdict = 'block')::int AS blocked,
              count(*) FILTER (WHERE s.verdict = 'review')::int AS review, min(s.at) AS first, max(s.at) AS last, array_agg(DISTINCT s.phone) AS list,
              array_agg(DISTINCT l.slug) FILTER (WHERE l.slug IS NOT NULL) AS slugs
       FROM landing_submits s LEFT JOIN landing_pages l ON l.id = s.landing_id
       WHERE s.at > $1 AND s.phone IS NOT NULL GROUP BY 1 HAVING count(DISTINCT s.phone) >= 3 ORDER BY count(DISTINCT s.phone) DESC LIMIT 6`,
      [from],
    );
    const marks = await db.query(
      `SELECT m.id, m.at, m.reason, m.value, m.phone, o.ref, o.id AS order_id, u.name AS by_name
       FROM fraud_marks m LEFT JOIN orders o ON o.id = m.order_id LEFT JOIN profiles u ON u.id = m.by_user
       WHERE NOT m.lifted ORDER BY m.at DESC LIMIT 12`,
    );
    // the buyers' quality: every day of the period (and the period before, for the trend), then each ad
    const today = algeriaDay(now);
    const dayAt = (k: number) => algeriaDay(now - k * 86_400_000);
    const fromDay = dayAt(i.days - 1);
    const prevDay = dayAt(2 * i.days - 1);
    const doneDay = dayAt(QUALITY_OPEN_DAYS); // the last finished day
    const qDays = await db.query(
      `SELECT to_char(s.at AT TIME ZONE 'Africa/Algiers', 'YYYY-MM-DD') AS day, ${QUALITY_SQL}
         FROM landing_submits s LEFT JOIN orders o ON o.id = s.order_id
        WHERE s.at > $1 GROUP BY 1`,
      [isoAt(now - (2 * i.days + 1) * 86_400_000)],
    );
    const qBy = new Map(qDays.map((r: any) => [String(r.day), { buyers: num(r.buyers), good: num(r.good), bad: num(r.bad) }]));
    const qualityDays = Array.from({ length: i.days }, (_, k) => {
      const day = dayAt(i.days - 1 - k);
      return { day, ...(qBy.get(day) ?? { buyers: 0, good: 0, bad: 0 }) };
    });
    const qPrev = { buyers: 0, good: 0, bad: 0 };
    for (const [day, c] of qBy) if (day >= prevDay && day < fromDay) (qPrev.buyers += c.buyers), (qPrev.good += c.good), (qPrev.bad += c.bad);
    // each ad: its orders of the period, its buyers' quality on the finished days, and the same before (the trend)
    const adRows = await db.query(
      `SELECT ${AD_KEY_SQL} AS k,
              to_char(s.at AT TIME ZONE 'Africa/Algiers', 'YYYY-MM-DD') >= $2 AS cur,
              to_char(s.at AT TIME ZONE 'Africa/Algiers', 'YYYY-MM-DD') <= $3 AS done,
              count(*)::int AS orders, ${QUALITY_SQL},
              max(COALESCE(NULLIF(s.utm->>'utm_campaign', ''), NULLIF(o.utm->>'utm_campaign', ''))) AS campaign
         FROM landing_submits s LEFT JOIN orders o ON o.id = s.order_id
        WHERE s.at > $1 AND to_char(s.at AT TIME ZONE 'Africa/Algiers', 'YYYY-MM-DD') >= $4
        GROUP BY 1, 2, 3`,
      [isoAt(now - (2 * i.days + 1) * 86_400_000), fromDay, doneDay, prevDay],
    );
    const ads = new Map<string, { key: string | null; campaign: string | null; orders: number; buyers: number; good: number; bad: number; prev: { buyers: number; good: number; bad: number } }>();
    for (const r of adRows) {
      const key = r.k ? String(r.k) : null;
      const id = key ?? '';
      const a = ads.get(id) ?? { key, campaign: null, orders: 0, buyers: 0, good: 0, bad: 0, prev: { buyers: 0, good: 0, bad: 0 } };
      if (r.campaign && !a.campaign) a.campaign = String(r.campaign);
      if (r.cur) {
        a.orders += num(r.orders);
        if (r.done) (a.buyers += num(r.buyers)), (a.good += num(r.good)), (a.bad += num(r.bad));
      } else (a.prev.buyers += num(r.buyers)), (a.prev.good += num(r.good)), (a.prev.bad += num(r.bad));
      ads.set(id, a);
    }
    const keys = [...ads.values()].map((a) => a.key).filter((k): k is string => !!k);
    const adNames = new Map<string, { name: string; campaign: string | null }>();
    if (keys.length) {
      for (const r of await db.query(`SELECT id, name, campaign FROM adsets WHERE id = ANY($1::text[])`, [keys])) adNames.set(String(r.id), { name: String(r.name), campaign: r.campaign ?? null });
      for (const r of await db.query(`SELECT a.id, a.name, s.name AS adset FROM ads a LEFT JOIN adsets s ON s.id = a.adset_id WHERE a.id = ANY($1::text[])`, [keys]))
        if (!adNames.has(String(r.id))) adNames.set(String(r.id), { name: String(r.adset ?? r.name), campaign: null });
    }
    const adList = [...ads.values()]
      .filter((a) => a.orders > 0)
      .sort((x, y) => Number(!x.key) - Number(!y.key) || y.orders - x.orders)
      .slice(0, 13)
      .map((a) => ({ ...a, name: a.key ? adNames.get(a.key)?.name ?? a.key : null, campaign: (a.key && adNames.get(a.key)?.campaign) || a.campaign }));
    const short = (k: string) => (k.length > 12 ? `${k.slice(0, 4)}…${k.slice(-5)}` : k);
    const mask = (p: string) => (hide ? PII_HIDDEN : p);
    const attack = (r: any, kind: 'device' | 'numbers') => ({
      kind,
      key: String(r.key),
      label: kind === 'device' ? short(String(r.key)) : `${String(r.key).slice(0, 4)} ${String(r.key).slice(4, 6)} ${String(r.key).slice(6, 8)} ••`,
      orders: num(r.n),
      phones: num(r.phones),
      blocked: num(r.blocked),
      review: num(r.review),
      first: iso(r.first),
      last: iso(r.last),
      sample: ((r.list as string[] | null) ?? []).slice(0, 4).map(mask),
      pages: ((r.slugs as string[] | null) ?? []).slice(0, 3),
      competitor: !!r.competitor,
      fakes: num(r.fakes),
    });
    const submits = num(t?.submits);
    return {
      days: i.days,
      totals: {
        submits,
        allowed: num(t?.allowed),
        review: num(t?.review),
        blocked: num(t?.blocked),
        merged: num(t?.merged),
        /** real orders confirmed by an agent (or delivered) */
        confirmed: num(t?.confirmed),
        restored: num(handled?.restored),
        waiting: num(handled?.waiting),
        marked: num(handled?.marked),
        competitor: num(handled?.competitor),
      },
      series: days.map((r: any) => ({ day: String(r.day), allowed: num(r.allowed), review: num(r.review), blocked: num(r.blocked) })),
      /** the buyers' quality day by day (every day of the period), and the period before (null: no orders then) */
      quality: { today, days: qualityDays, previous: qPrev.buyers ? qPrev : null },
      /** each ad (its ad set, else its ad or the campaign of the link; key null: orders not from an ad), the most orders first */
      ads: adList,
      hours: Array.from({ length: 24 }, (_, h) => num(hours.find((r: any) => num(r.h) === h)?.n)),
      reasons: reasons.map((r: any) => ({ code: String(r.code), blocked: num(r.blocked), review: num(r.review) })),
      pages: pages.map((r: any) => ({ slug: String(r.slug), title: String(r.title ?? r.slug), submits: num(r.submits), review: num(r.review), blocked: num(r.blocked) })),
      attacks: [...devices.map((r: any) => attack(r, 'device')), ...rows.map((r: any) => attack(r, 'numbers'))].sort((a, b) => b.blocked + b.review - (a.blocked + a.review) || b.orders - a.orders),
      marks: marks.map((r: any) => ({
        id: num(r.id),
        at: iso(r.at),
        reason: r.reason as 'fake' | 'competitor',
        device: short(String(r.value)),
        phone: r.phone ? mask(String(r.phone)) : null,
        orderId: numOrNull(r.order_id),
        orderRef: r.ref ?? null,
        by: r.by_name ?? null,
      })),
    };
  }),

  /** From « Protection »: a device seen attacking is marked « concurrent » by hand (all its next orders blocked), or freed again. */
  'landing.attackTest': proc(
    ['marketer'],
    z.object({ slug: z.string().max(80).optional(), level: z.enum(['relaxed', 'normal', 'strict']).optional(), turnstile: z.enum(['auto', 'on', 'off']).default('auto') }),
    (ctx, i) => runAttackTest(ctx, i.slug ?? null, (i.level ?? null) as any, i.turnstile),
  ),

  'landing.markDevice': proc([...MARKETING_WATCH], z.object({ device: z.string().min(1).max(200), on: z.boolean() }), async (ctx, i) => {
    if (i.on) {
      const had = (await ctx.db.query(`SELECT 1 FROM fraud_marks WHERE kind = 'device' AND value = $1 AND reason = 'competitor' AND NOT lifted LIMIT 1`, [i.device])).length;
      if (!had) await ctx.db.query(`INSERT INTO fraud_marks (kind, value, reason, device, by_user) VALUES ('device', $1, 'competitor', $1, $2)`, [i.device, ctx.session.profile.id]);
    } else await ctx.db.query(`UPDATE fraud_marks SET lifted = true WHERE kind = 'device' AND value = $1 AND NOT lifted`, [i.device]);
    return { ok: true, on: i.on };
  }),

  /** a real customer after all: the order is created as if it had passed (« Nouvelle », to confirm by phone), once */
  'landing.restore': proc([...MARKETING_WATCH], z.object({ id }), async (ctx, { id }) => {
    needOrders(ctx);
    const o = await ctx.db.tx(async (tx) => {
      const b = (await tx.query('SELECT * FROM landing_blocked WHERE id = $1 FOR UPDATE', [id]))[0];
      if (!b) throw notFound('Commande bloquée introuvable');
      if (b.status === 'restored') throw bad('Déjà restaurée');
      const phone = normalizePhone(b.phone);
      if (!phone) throw bad('Numéro de téléphone algérien invalide : impossible de créer la commande');
      if (!b.wilaya_id) throw bad('Wilaya manquante : impossible de créer la commande');
      const slug = b.landing_id ? (await tx.query('SELECT slug FROM landing_pages WHERE id = $1', [b.landing_id]))[0]?.slug : null;
      const utm = readJson<Record<string, string>>(b.utm);
      const order = await createOrder(
        ctx,
        {
          customerName: String(b.customer_name).length >= 2 ? b.customer_name : 'Client',
          phone,
          wilayaId: num(b.wilaya_id),
          commune: b.commune,
          address: '',
          isStopdesk: false,
          channel: 'landing',
          source: slug ? `Landing · ${slug}` : 'Landing',
          utm,
          items: [{ productId: num(b.product_id), variantId: numOrNull(b.variant_id), qty: num(b.qty), unitPrice: num(b.unit_price) }],
          discount: 0,
          confirm: false,
          isExchange: false,
          internalNote: `Restaurée depuis « Commandes bloquées » (score ${num(b.score)}/100)`,
        },
        tx,
        // its page, and the person who let it through
        { landingId: numOrNull(b.landing_id), adsetId: adsetOf(utm), by: `Page de vente${slug ? ` « ${slug} »` : ''} · restaurée par ${ctx.session.profile.name}`, came: 'restored' },
      );
      await tx.query(`UPDATE landing_blocked SET status = 'restored', order_id = $2, handled_by = $3, handled_at = now() WHERE id = $1`, [id, order.id, ctx.session.profile.id]);
      await tx.query('UPDATE landing_submits SET order_id = $2 WHERE blocked_id = $1', [id, order.id]);
      // a person decided it is real: with « Purchase when received », it counts now; its form is a Lead; and the fake
      // event Meta was not told yet never leaves
      const s = await landingSettings(tx);
      if ((await purchaseMomentOf(tx, s, b.landing_id)) === 'order') await queuePurchase(tx, s, order.id, ctx.now());
      await queueLead(tx, s, order.id, ctx.now());
      await tx.query(`UPDATE meta_events SET status = 'skipped', error = 'Commande restaurée', claimed_at = NULL WHERE blocked_id = $1 AND status = 'queued'`, [id]);
      return order;
    });
    ctx.emit({ type: 'orders' });
    await afterChange(ctx);
    return { ok: true, orderId: o.id, ref: o.ref };
  }),

  /** really fake: kept out of the list (and the number blacklisted when asked) */
  'landing.dismiss': proc([...MARKETING_WATCH], z.object({ id, blacklist: z.boolean().default(false) }), async (ctx, i) => {
    if (i.blacklist) needOrders(ctx);
    const b = (await ctx.db.query(`UPDATE landing_blocked SET status = 'dismissed', handled_by = $2, handled_at = now() WHERE id = $1 AND status = 'blocked' RETURNING phone, customer_name, wilaya_id`, [i.id, ctx.session.profile.id]))[0];
    if (!b) throw notFound('Commande bloquée introuvable');
    const phone = normalizePhone(b.phone);
    let shared: string[] = [];
    if (i.blacklist && phone) {
      await ctx.db.query(
        `INSERT INTO customers (phone, name, wilaya_id, blacklisted, blacklist_reason) VALUES ($1,$2,$3,true,'Fausse commande (landing page)')
         ON CONFLICT (phone) DO UPDATE SET blacklisted = true, blacklist_auto = false, blacklist_shop = NULL,
           blacklist_reason = COALESCE(CASE WHEN customers.blacklisted AND NOT customers.blacklist_auto AND customers.blacklist_shop IS NULL THEN customers.blacklist_reason END, 'Fausse commande (landing page)')`,
        [phone, b.customer_name || 'Client', b.wilaya_id],
      );
      // the owner's other boutiques follow (« Liste noire partagée »)
      shared = await shareBlacklist(ctx, [{ phone, name: String(b.customer_name || 'Client'), wilayaId: b.wilaya_id === null || b.wilaya_id === undefined ? null : Number(b.wilaya_id) }], true, 'Fausse commande (landing page)');
    }
    ctx.emit({ type: 'orders' });
    return { ok: true, shared };
  }),

  /** « Abandonnées »: the numbers that did not order (to call), the ones turned into orders, the ones set aside. */
  'landing.leads': proc(
    [...MARKETING_WATCH],
    z.object({ status: z.enum(LEAD_STATUS).default('abandoned'), q: z.string().max(100).optional(), page: z.number().int().min(1).default(1), pageSize: z.number().int().min(1).max(200).default(50) }),
    async (ctx, f) => {
      await afterChange(ctx);
      const s = await landingSettings(ctx.db);
      const cut = abandonCutoff(s, ctx.now());
      // $1 (the cutoff) is in every branch: a parameter bound but unused is an error for PostgreSQL
      const params: unknown[] = [cut];
      const where: string[] = [`a.status <> 'blocked'`];
      if (f.status === 'abandoned') where.push(ABANDONED('$1::timestamptz'));
      else if (f.status === 'converted') where.push(`a.status = 'converted' AND a.abandoned_at IS NOT NULL AND $1::timestamptz IS NOT NULL`);
      else if (f.status === 'dismissed') where.push(`a.status = 'dismissed' AND $1::timestamptz IS NOT NULL`);
      else where.push(`(a.abandoned_at IS NOT NULL OR a.status = 'dismissed' OR (a.status = 'open' AND a.last_at < $1::timestamptz))`);
      const q = f.q?.trim();
      const hide = noOrderAccess(ctx);
      if (q && !hide) where.push(`(a.customer_name ILIKE '%' || $${params.push(q)} || '%' OR a.phone LIKE '%' || $${params.push(q.replace(/\D/g, '') || q)} || '%')`);
      const W = `WHERE ${where.join(' AND ')}`;
      const total = num((await ctx.db.query(`SELECT count(*)::int AS n FROM landing_leads a ${W}`, params))[0]?.n);
      const stats = (
        await ctx.db.query(
          `SELECT count(*) FILTER (WHERE ${ABANDONED('$1::timestamptz')})::int AS abandoned,
                  count(*) FILTER (WHERE a.status = 'converted' AND a.abandoned_at IS NOT NULL)::int AS converted,
                  count(*) FILTER (WHERE a.status = 'converted' AND a.abandoned_at IS NOT NULL AND NOT a.auto_order AND a.handled_by IS NULL)::int AS recovered,
                  count(*) FILTER (WHERE a.status = 'dismissed')::int AS dismissed,
                  COALESCE(sum(a.unit_price * a.qty) FILTER (WHERE ${ABANDONED('$1::timestamptz')}), 0)::int AS value
           FROM landing_leads a WHERE a.status <> 'blocked'`,
          [cut],
        )
      )[0];
      // what the abandoned carts became once orders (`came`: carts.ts): every one counts here, with the money they brought
      const won = (
        await ctx.db.query(
          `SELECT count(*)::int AS orders,
                  count(*) FILTER (WHERE conf_status IN (${SQL_CONF_CONFIRMED}))::int AS confirmed,
                  COALESCE(sum(total) FILTER (WHERE conf_status IN (${SQL_CONF_CONFIRMED})), 0)::bigint AS confirmed_value,
                  count(*) FILTER (WHERE follow_status IN (${SQL_FOLLOW_DELIVERED}))::int AS delivered,
                  COALESCE(sum(total) FILTER (WHERE follow_status IN (${SQL_FOLLOW_DELIVERED})), 0)::bigint AS delivered_value
           FROM sales WHERE came IN ('abandoned','recovered')`,
        )
      )[0];
      const byProduct = await leadsByProduct(ctx.db, cut);
      const rows = await ctx.db.query(
        `SELECT a.*, l.slug, p.name AS product_name, v.title AS variant_title, h.name AS handled_name, o.ref AS order_ref
         FROM landing_leads a LEFT JOIN landing_pages l ON l.id = a.landing_id LEFT JOIN products p ON p.id = a.product_id
         LEFT JOIN product_variants v ON v.id = a.variant_id LEFT JOIN profiles h ON h.id = a.handled_by LEFT JOIN orders o ON o.id = a.order_id
         ${W} ORDER BY a.last_at DESC LIMIT $${params.push(f.pageSize)} OFFSET $${params.push((f.page - 1) * f.pageSize)}`,
        params,
      );
      return {
        total,
        page: f.page,
        pageSize: f.pageSize,
        abandonAfterMin: s.abandonAfterMin,
        stats: {
          abandoned: num(stats?.abandoned),
          converted: num(stats?.converted),
          recovered: num(stats?.recovered),
          dismissed: num(stats?.dismissed),
          value: num(stats?.value),
          /** the carts that became orders, confirmed (any later state), delivered: how many and how much */
          orders: num(won?.orders),
          confirmed: num(won?.confirmed),
          confirmedValue: num(won?.confirmed_value),
          delivered: num(won?.delivered),
          deliveredValue: num(won?.delivered_value),
        },
        /** « Par produit » (the owner's choice 5, 2 Dec 2026): the same numbers as the cards, one line per product */
        byProduct,
        rows: rows.map((r: any) => ({
          id: num(r.id),
          at: iso(r.at),
          lastAt: iso(r.last_at),
          slug: r.slug ?? null,
          productId: numOrNull(r.product_id),
          variantId: numOrNull(r.variant_id),
          productName: r.product_name ?? '—',
          variantTitle: r.variant_title || '',
          qty: num(r.qty),
          unitPrice: num(r.unit_price),
          customerName: hide ? PII_HIDDEN : r.customer_name,
          phone: hide ? PII_HIDDEN : r.phone,
          wilayaId: numOrNull(r.wilaya_id),
          commune: r.commune,
          status: (r.status === 'open' ? 'abandoned' : r.status) as 'abandoned' | 'converted' | 'dismissed',
          auto: !!r.auto_order,
          orderId: numOrNull(r.order_id),
          orderRef: r.order_ref ?? null,
          handledBy: r.handled_name ?? null,
          note: (r.note ?? null) as string | null,
          utm: readJson<Record<string, string>>(r.utm),
        })),
      };
    },
  ),

  /**
   * Add a draft to « Nouvelle » without messaging the customer. The agent can supply delivery details later.
   */
  'landing.convertLead': proc(
    [...MARKETING_WATCH],
    z.object({ id, wilayaId: z.number().int().min(1).max(69).optional(), commune: z.string().trim().max(120).optional() }),
    async (ctx, i) => {
      needOrders(ctx);
      const o = await ctx.db.tx(async (tx) => {
        const a = (await tx.query(`SELECT * FROM landing_leads WHERE id = $1 FOR UPDATE`, [i.id]))[0];
        if (!a) throw notFound('Commande abandonnée introuvable');
        if (a.status === 'converted' && a.order_id) {
          const order = (await tx.query('SELECT id, ref FROM orders WHERE id = $1', [a.order_id]))[0];
          if (order) return { id: num(order.id), ref: String(order.ref) };
        }
        if (!['open', 'abandoned', 'dismissed'].includes(a.status)) throw bad(a.status === 'converted' ? 'Déjà dans les commandes' : 'Commande abandonnée bloquée comme fausse');
        if (i.wilayaId) Object.assign(a, { wilaya_id: i.wilayaId, commune: i.commune ?? '' });
        const verdict = await leadVerdict(tx, a, ctx.now());
        return convertLead(ctx, tx, a, false, null, verdict.verdict !== 'block');
      });
      ctx.emit({ type: 'orders' });
      await afterChange(ctx);
      return { ok: true, orderId: o.id, ref: o.ref };
    },
  ),

  /** Not interested / wrong number: out of the list. */
  'landing.dismissLead': proc([...MARKETING_WATCH], z.object({ id }), async (ctx, { id }) => {
    const r = await ctx.db.query(`UPDATE landing_leads SET status = 'dismissed', handled_by = $2, handled_at = now() WHERE id = $1 AND status IN ('open','abandoned') RETURNING id`, [id, ctx.session.profile.id]);
    if (!r.length) throw notFound('Commande abandonnée introuvable');
    await ctx.db.query(`UPDATE meta_events SET status = 'skipped', error = 'Écartée par une personne' WHERE lead_id = $1 AND status = 'queued'`, [id]);
    ctx.emit({ type: 'orders' });
    return { ok: true };
  }),
};
