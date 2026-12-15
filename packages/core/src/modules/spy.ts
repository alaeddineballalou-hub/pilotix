// AI Spy: the competitors' Facebook ads for the shop's own products (Algeria), with their creative, their site, their
// price, a score and Claude's reading. Each shop chooses where the ads come from:
//  - the Pilotix Chrome extension (free): the user's own Chrome opens the public Ad Library and hands the ads to
//    spy.ingest, one keyword at a time (Facebook refuses these pages to a server, never to a browser);
//  - « Recherche Pilotix » on Pilotix's server: Pilotix's own key (the control room's Pilot AI › Spy AI, platform/
//    spykey.ts: ScrapeCreators or SearchAPI.io, the other one as a backup), a shop never brings one, so many searches a
//    day per shop: spy.search on demand and the daily scan (spy.scan);
//  - on a server without the control room (a single shop), the shop's own ScrapeCreators or SearchAPI.io key.
// Facebook's official Ad Library API returns no Algerian shop ads (only political ads and ads shown in the EU).
// Ads are grouped (same page + same text = one creative, its copies added up) and scored from what the library shows:
// days online, copies, video, placements, other sellers. Never spend: Meta does not publish it for Algeria.
// Claude (the Dellal key, or the page's Claude in the preview) reads them: relevance, hook, angle, offer, and a brief.
// The browser preview has seeded ads (seeds/spy.ts) and no network.
import { z } from 'zod';
import { isoDateTime } from '../zodkit';
import { ADS_LIMITS, isSpyMarket, SPY_MARKET_DEFAULT, SPY_MARKETS, SPY_NICHE_OTHER, type SpyMarket, type SpyNiche } from '@pilotix/shared';
import { Db, iso, isoOrNull, num, numOrNull } from '../db';
import { bad, Ctx, notFound, proc, publicApi } from '../rpc';
import { getRaw, setRaw } from './admin';
import { AiRequest, AiResponse, aiKeyed, dellalSettings, PILOT_CHEAP_MODEL, pilotOn } from './dellal';
import { spyPlatformConfig, spyPlatformTools, spySearchesToday, takeSpySearch } from '../platform/spykey';
import { outsideMarket } from './spymarket';

// ---------------------------------------------------------------- settings and secrets
export const SPY_SOURCES = ['extension', 'pilotix', 'scrapecreators', 'searchapi'] as const;
export type SpySource = (typeof SPY_SOURCES)[number];
/** the tools that search on the server (Pilotix's key, or a single shop's own key) */
export type SpyPaidSource = 'scrapecreators' | 'searchapi';
/** the search runs on the server (« pilotix », or a single shop's own key), not in the person's Chrome */
export const isPaid = (s: SpySource): boolean => s !== 'extension';
const ownTool = (s: SpySource): s is SpyPaidSource => s === 'scrapecreators' || s === 'searchapi';

/** Secret keys (never returned by any action). */
export const SPY_SECRETS = { scrapecreators: 'secret_spy_scrapecreators', searchapi: 'secret_spy_searchapi' } as const;

export interface SpySettings {
  source: SpySource;
  /** server searches: scan the followed products every morning (each shop turns it on) */
  dailyScan: boolean;
  /** hour of the daily scan, Algeria time */
  scanHour: number;
  /** the shop's own pages or sites, one per line (their ads are marked « Vous ») */
  ownPages: string;
  /** most ads kept per keyword and search */
  maxPerKeyword: number;
  /**
   * the country AI Spy looks at (Algeria by default, 1 Dec 2026): Facebook's library is searched there, and an ad that
   * plainly sells to another country is left out of the searches and of the lists (spymarket.ts)
   */
  market: SpyMarket;
}
export const DEFAULT_SPY: SpySettings = { source: 'extension', dailyScan: false, scanHour: 6, ownPages: '', maxPerKeyword: 30, market: SPY_MARKET_DEFAULT };

export async function spySettings(db: Db): Promise<SpySettings> {
  const s = { ...DEFAULT_SPY, ...(await getRaw<Partial<SpySettings>>(db, 'spy', {})) };
  return isSpyMarket(s.market) ? s : { ...s, market: SPY_MARKET_DEFAULT };
}

/** An ad nobody sorted that plainly sells to another country than the shop's market: not shown (a person's sorting stays). */
const outside = (r: any, market: SpyMarket) =>
  !r.own && (r.tag === null || r.tag === undefined) && outsideMarket({ body: r.body, title: r.title, linkUrl: r.link_url, pageName: r.page_name }, market);
const spyKey = async (db: Db, s: SpyPaidSource) => (await getRaw<string>(db, SPY_SECRETS[s], '')) || '';

/**
 * Pilotix's server (the control room: ctx.t), or its preview in the browser (no server at all), which shows a shop of
 * Pilotix's server: there a shop never brings a search key of its own.
 */
const onPilotix = (ctx: Ctx) => !!ctx.t || !ctx.server;

/**
 * The settings as they apply here. On Pilotix's server a shop searches with Pilotix's key (« pilotix ») or the extension,
 * never with a key of its own (an old own key counts as « pilotix »); a single shop on its own server (no control room)
 * has no « pilotix »: its own key, or the extension.
 */
async function settingsHere(ctx: Ctx): Promise<SpySettings> {
  const s = await spySettings(ctx.db);
  if (onPilotix(ctx) && ownTool(s.source)) return { ...s, source: 'pilotix' };
  if (!onPilotix(ctx) && s.source === 'pilotix') return { ...s, source: 'extension' };
  return s;
}

type Tool = { tool: SpyPaidSource; key: string };
/** The tools of a server search, in order: Pilotix's (its main one, then the backup), or a single shop's own key. */
async function toolsOf(ctx: Ctx, s: SpySettings): Promise<Tool[]> {
  if (ctx.t) return s.source === 'pilotix' ? spyPlatformTools(ctx.t).catch(() => []) : [];
  if (onPilotix(ctx) || !ownTool(s.source)) return [];
  const key = await spyKey(ctx.db, s.source);
  return key ? [{ tool: s.source, key }] : [];
}

/** A made-up day on Pilotix's key, for the preview and the demo shop: they search nothing, they show how it looks. */
const PREVIEW_QUOTA = { used: 6, max: 20, ready: true };

/** Pilotix's key: this shop's searches today against its daily limit, and whether Pilotix's search is ready (null: no control room). */
async function quotaOf(ctx: Ctx): Promise<{ used: number; max: number; ready: boolean } | null> {
  // no server tools: the browser preview (even with its several shops), or the demo shop of a server
  if (!ctx.server) return PREVIEW_QUOTA;
  if (!ctx.t || !ctx.shop) return null;
  const c = await spyPlatformConfig(ctx.t).catch(() => null);
  if (!c) return null;
  const used = (await spySearchesToday(ctx.t, ctx.now(), ctx.shop.id)).searches;
  return { used, max: c.perShopDay, ready: c.enabled && (c.keys.scrapecreators || c.keys.searchapi) };
}

// ---------------------------------------------------------------- what the sources hand over
/** A page's profile photo kept by Pilotix (a small JPEG as a data URL): at most this many characters. */
export const PAGE_PIC_MAX = 40_000;

/** One ad as a source gives it (the extension, ScrapeCreators, SearchAPI.io all mirror Facebook's own library data). */
export const RawAdSchema = z.object({
  id: z.string().min(3).max(40),
  collationId: z.string().max(40).nullish(),
  copies: z.number().int().min(1).max(1000).nullish(),
  pageId: z.string().max(40).nullish(),
  pageName: z.string().max(200),
  pageUrl: z.string().max(500).nullish(),
  /** Unix seconds */
  startedAt: z.number().int().nullish(),
  active: z.boolean().nullish(),
  platforms: z.array(z.string().max(40)).max(12).nullish(),
  body: z.string().max(6000).nullish(),
  title: z.string().max(600).nullish(),
  linkUrl: z.string().max(3000).nullish(),
  cta: z.string().max(100).nullish(),
  isVideo: z.boolean().nullish(),
  mediaUrl: z.string().max(4000).nullish(),
  /** Facebook's link to the ad's video (its own servers, *.fbcdn.net): it stops working after some days */
  videoUrl: z.string().max(4000).nullish(),
  /** a small picture the extension already made (data:image/jpeg;base64,…) */
  media: z.string().max(600_000).nullish(),
  /** its page's likes as the library shows them (null: not given, or 0: a page with no count shown) */
  pageLikes: z.number().int().min(1).max(2_000_000_000).nullish(),
  /** Facebook's link to its page's profile photo (its own servers, *.fbcdn.net): it stops working after some days */
  pagePicUrl: z.string().max(4000).nullish(),
  /** a small copy of its page's profile photo the extension already made (data:image/jpeg;base64,…) */
  pagePic: z.string().max(PAGE_PIC_MAX).nullish(),
});
export type RawAd = z.infer<typeof RawAdSchema>;

const str = (v: unknown): string => (typeof v === 'string' ? v : v === null || v === undefined ? '' : String(v));

/** A link to a video on Facebook's own servers (https, *.fbcdn.net), else null: an ad's data never sends a player elsewhere. */
export function fbVideoUrl(v: unknown): string | null {
  const s = str(v).trim();
  if (s.length > 4000 || !/^https:\/\/[a-z0-9.-]+\.fbcdn\.net\//i.test(s)) return null;
  return s;
}

/** A link to a picture on Facebook's own servers (a page's profile photo), else null: the same rule as a video's link. */
export const fbPictureUrl = (v: unknown): string | null => fbVideoUrl(v);

/** A page's likes as the library gives them (a number, or digits); 0 or anything else: null (no count shown). */
export function likesOf(v: unknown): number | null {
  const n = typeof v === 'number' ? v : typeof v === 'string' && /^\d{1,10}$/.test(v.trim()) ? Number(v.trim()) : NaN;
  return Number.isInteger(n) && n >= 1 && n <= 2_000_000_000 ? n : null;
}

/** When Facebook's link to a file stops working: its « oe » part (seconds, written in hexadecimal); null when it has none. */
export function linkExpiry(url: string): number | null {
  const m = /[?&]oe=([0-9a-f]{6,10})(?:&|$)/i.exec(url);
  return m ? parseInt(m[1], 16) * 1000 : null;
}

/** Facebook's link still works for a while (an hour at least); a link with no date: for the 5 days after it was seen. */
export function linkFresh(url: string, seenAt: number | null, now: number): boolean {
  const end = linkExpiry(url);
  if (end !== null) return end > now + 3_600_000;
  return seenAt !== null && now - seenAt < 5 * 86_400_000;
}

/**
 * One item of Facebook's library data (as the Ad Library page, ScrapeCreators and SearchAPI.io give it: ad_archive_id,
 * collation_count, start_date, snapshot{ body, link_url, images, videos, cards… }) → RawAd. Also used by the extension.
 */
export function fromLibrary(r: any): RawAd | null {
  if (!r || typeof r !== 'object') return null;
  const id = str(r.ad_archive_id ?? r.adArchiveID ?? r.adArchiveId ?? r.id);
  if (!/^\d{5,30}$/.test(id)) return null;
  const s = r.snapshot ?? {};
  const cards: any[] = Array.isArray(s.cards) ? s.cards : [];
  const c0 = cards[0] ?? {};
  const img = (Array.isArray(s.images) ? s.images[0] : null) ?? {};
  const vid = (Array.isArray(s.videos) ? s.videos[0] : null) ?? {};
  const body = typeof s.body === 'string' ? s.body : str(s.body?.text ?? s.body?.markup?.__html ?? c0.body);
  const start = r.start_date ?? r.startDate ?? r.start_date_string;
  const startedAt = typeof start === 'number' ? Math.round(start > 1e12 ? start / 1000 : start) : start ? Math.round(Date.parse(String(start)) / 1000) || null : null;
  const plat = r.publisher_platform ?? r.publisherPlatform ?? r.publisher_platforms;
  const media = str(
    img.resized_image_url ?? img.original_image_url ?? c0.resized_image_url ?? c0.original_image_url ?? vid.video_preview_image_url ?? c0.video_preview_image_url ?? '',
  );
  const clean = (t: string) => (/\{\{[^}]+\}\}/.test(t) ? '' : t).slice(0, 6000);
  return {
    id,
    collationId: str(r.collation_id ?? r.collationID ?? '') || null,
    copies: Math.max(1, Math.min(1000, Math.round(num(r.collation_count ?? r.collationCount ?? 1)) || 1)),
    pageId: str(r.page_id ?? s.page_id ?? '') || null,
    pageName: str(s.page_name ?? r.page_name ?? r.pageName ?? '').slice(0, 200) || '—',
    pageUrl: str(s.page_profile_uri ?? '') || null,
    startedAt,
    active: r.is_active === undefined && r.isActive === undefined ? true : !!(r.is_active ?? r.isActive),
    platforms: Array.isArray(plat) ? plat.map((p: unknown) => str(p).toUpperCase()).slice(0, 12) : [],
    body: clean(body || str(c0.body)),
    title: clean(str(s.title ?? c0.title ?? '')).slice(0, 600) || null,
    linkUrl: str(s.link_url ?? c0.link_url ?? '').slice(0, 3000) || null,
    cta: str(s.cta_text ?? c0.cta_text ?? '').slice(0, 100) || null,
    isVideo: !!(vid.video_sd_url || vid.video_hd_url || c0.video_sd_url || c0.video_hd_url || /VIDEO/i.test(str(s.display_format))),
    mediaUrl: media.slice(0, 4000) || null,
    media: null,
    // the lighter file first (it starts faster on a phone, and a copy takes less room)
    videoUrl: fbVideoUrl(vid.video_sd_url) ?? fbVideoUrl(vid.video_hd_url) ?? fbVideoUrl(c0.video_sd_url) ?? fbVideoUrl(c0.video_hd_url),
    // its page as the library shows it: its likes and its profile photo
    pageLikes: likesOf(s.page_like_count ?? r.page_like_count),
    pagePicUrl: fbPictureUrl(s.page_profile_picture_url ?? r.page_profile_picture_url),
    pagePic: null,
  };
}

// ---------------------------------------------------------------- reading an ad
const norm = (t: string) =>
  t
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim()
    .slice(0, 140);
const hash = (t: string) => {
  let h = 5381;
  for (const ch of t) h = ((h * 33) ^ (ch.codePointAt(0) ?? 0)) >>> 0;
  return h.toString(36);
};
/** Same page + same text = the same creative (sellers duplicate one ad many times to scale it). */
export const groupKey = (a: Pick<RawAd, 'pageId' | 'pageName' | 'body' | 'title' | 'id'>) => `${a.pageId || norm(a.pageName)}#${hash(norm(a.body || a.title || a.id))}`;

/** Prices in DA written in a text: « 12900 دج », « 9,800 DA », « DZD4,400 », « 3 500 دج بدل 4 500 دج ». */
export function pricesIn(text: string): { price: number | null; old: number | null } {
  const t = text.replace(/[‎‏]/g, '');
  const vals: number[] = [];
  const val = (s: string) => Number(s.replace(/[\s.,  ]/g, ''));
  const after = /(\d{1,3}(?:[\s.,  ]\d{3})+|\d{3,6})(?:[.,]00)?\s*(?:دج|د\.ج|دينار|DZD|DA|Da|da)(?![a-zA-Z])/g;
  const before = /(?:DZD|دج)\s*(\d{1,3}(?:[\s.,  ]\d{3})+|\d{3,6})/g;
  for (const re of [after, before]) for (const m of t.matchAll(re)) vals.push(val(m[1]));
  const ok = [...new Set(vals.filter((v) => v >= 300 && v <= 400_000))];
  if (!ok.length) return { price: null, old: null };
  if (ok.length >= 2 && /(بدل|بدلا|عوض|au lieu|barr|بدلاً|avant|ancien prix|prix normal)/i.test(t)) return { price: Math.min(...ok), old: Math.max(...ok) };
  return { price: ok[0], old: null };
}

export type LinkType = 'site' | 'messenger' | 'whatsapp' | 'instagram' | 'page' | 'none';
const host = (u: string): string => {
  try {
    return new URL(u).hostname.replace(/^www\./, '').toLowerCase();
  } catch {
    return '';
  }
};
/** Where the ad sends the customer: a site, or a conversation (about half of Algerian ads have no site). */
export function linkTypeOf(url: string | null | undefined, cta: string | null | undefined): LinkType {
  const h = url ? host(url) : '';
  if (/(^|\.)(wa\.me|whatsapp\.com)$/.test(h) || /whatsapp/i.test(cta ?? '')) return 'whatsapp';
  if (/(^|\.)(m\.me|messenger\.com)$/.test(h) || (!h && /message/i.test(cta ?? ''))) return 'messenger';
  if (/(^|\.)instagram\.com$/.test(h) || /instagram/i.test(cta ?? '')) return 'instagram';
  if (/(^|\.)(facebook\.com|fb\.com|fb\.me)$/.test(h)) return 'page';
  if (h) return 'site';
  return 'none';
}
const BUILDERS: [RegExp, string][] = [
  [/(^|\.)dzbuild\.app$/, 'DZBuild'],
  [/(^|\.)ayor\.ai$/, 'Ayor'],
  [/(^|\.)tassyir\.io$/, 'Tassyir'],
  [/(^|\.)justsell\.store$/, 'JustSell'],
  [/(^|\.)myecomsite\.net$/, 'MyEcomSite'],
  [/(^|\.)foorweb\.store$/, 'Foorweb'],
  [/(^|\.)youcan\.(shop|store)$/, 'YouCan'],
  [/(^|\.)myshopify\.com$/, 'Shopify'],
  [/(^|\.)mylightfunnels\.com$/, 'LightFunnels'],
  [/(^|\.)hanotify\.store$/, 'Hanotify'],
  [/(^|\.)flexdz\.store$/, 'FlexDZ'],
  [/(^|\.)ecomanager\.dz$/, 'EcoManager'],
];
/** The shop builder, when its address tells it (the site check reads the page for the others). */
export const builderOf = (url: string | null | undefined): string | null => {
  const h = url ? host(url) : '';
  for (const [re, name] of BUILDERS) if (re.test(h)) return name;
  return null;
};

// ---------------------------------------------------------------- score
export interface ScorePart {
  key: 'days' | 'copies' | 'active' | 'video' | 'placements' | 'others';
  value: number;
  max: number;
  /** the raw number behind it (days, copies, placements, other sellers) */
  n: number;
}
/** A score from what the library shows (0–100): it ranks ads; it does not prove they are profitable. */
export function spyScore(a: { days: number; copies: number; active: boolean; isVideo: boolean; placements: number }, otherSellers: number): { total: number; parts: ScorePart[] } {
  const parts: ScorePart[] = [
    { key: 'days', value: Math.round((Math.min(a.days, 90) / 90) * 35), max: 35, n: a.days },
    { key: 'copies', value: Math.round(20 * Math.min(1, Math.log(1 + a.copies) / Math.log(14))), max: 20, n: a.copies },
    { key: 'active', value: a.active ? 10 : 0, max: 10, n: a.active ? 1 : 0 },
    { key: 'video', value: a.isVideo ? 10 : 0, max: 10, n: a.isVideo ? 1 : 0 },
    { key: 'placements', value: Math.round(10 * Math.min(1, Math.max(0, a.placements - 1) / 4)), max: 10, n: a.placements },
    { key: 'others', value: Math.round(15 * Math.min(1, otherSellers / 3)), max: 15, n: otherSellers },
  ];
  return { total: Math.min(100, parts.reduce((s, p) => s + p.value, 0)), parts };
}

// ---------------------------------------------------------------- types for the app
export interface SpyKeyword {
  q: string;
  lang: 'ar' | 'darija' | 'fr' | 'en' | 'price';
  /** active ads Facebook found in Algeria at the last search */
  count: number | null;
  at: string | null;
}
export interface SpyAi {
  hook: string;
  angle: string;
  offer: string;
  keep: string;
  weak: string;
  /** the AI thinks the ad sells another of the shop's products (its id): « Autre produit » is its guess */
  other?: number | null;
}
/**
 * Why Pilotix's server could not read a competitor's page: its « no robots » rule (robots.txt), a protection wall
 * against robots (Cloudflare's check, DDoS-Guard…), or the site did not answer. Pilotix never forces its way in.
 */
export type SpySiteBlock = 'robots' | 'wall' | 'down';
export interface SpySite {
  checkedAt: string;
  ok: boolean;
  /** why the last try failed (ok: false); the price and details of an earlier good reading stay */
  blocked?: SpySiteBlock | null;
  /** when the server last read the page itself (its price is from then) */
  readAt?: string | null;
  platform: string | null;
  title: string | null;
  price: number | null;
  oldPrice: number | null;
  whatsapp: boolean;
  /** number of wilayas in the order form (58 or 69), when the page has one */
  wilayas: number | null;
  stopdesk: boolean;
}
/** A competitor's price given by a person: typed by hand, or read by their own Chrome on the page they had open. */
export interface SpyManualPrice {
  price: number;
  oldPrice: number | null;
  at: string;
  via: 'hand' | 'chrome';
}
/** What a person's Chrome read on a competitor's page beyond its price (the extension's « Lire la page »). */
export interface SpyPageRead {
  at: string;
  /** the offers the page shows: packs, « 2 + 1 », a discount, a gift, free delivery… (short, in French) */
  offers: string[];
  /** its delivery price in DA: 0 = free, null = the page does not say */
  delivery: number | null;
  /** what it says about the delivery (time, wilayas, stop desk), in a few words */
  deliveryNote: string | null;
  /** why buy there, in its own words: a guarantee, the quality, payment on delivery, exchanges… (short, in French) */
  whyUs: string[];
  /** read by Claude (true) or by Pilotix's simple rules (false: no AI) */
  ai: boolean;
}
export interface SpyAd {
  gkey: string;
  adId: string;
  adIds: string[];
  source: string;
  pageKey: string;
  pageName: string;
  pageUrl: string | null;
  body: string;
  title: string | null;
  linkUrl: string | null;
  linkType: LinkType;
  platform: string | null;
  cta: string | null;
  platforms: string[];
  isVideo: boolean;
  media: string | null;
  /** where its video plays: Pilotix's own copy, else Facebook's link while it works (null: none, or it has expired) */
  video: string | null;
  /** Pilotix keeps its own copy of the video (an ad of a followed shop, or one a person tagged) */
  videoKept: boolean;
  copies: number;
  startedAt: string | null;
  firstSeen: string;
  lastSeen: string;
  days: number;
  active: boolean;
  own: boolean;
  keyword: string | null;
  price: number | null;
  oldPrice: number | null;
  relevant: boolean | null;
  same: boolean | null;
  ai: SpyAi | null;
  site: SpySite | null;
  /** the price a person gave for its site (AI Spy › the ad › « Taper le prix », or the extension) */
  manual: SpyManualPrice | null;
  /** its page's offers, delivery and promises, read by a person's Chrome (the extension's « Lire la page ») */
  pageRead: SpyPageRead | null;
  /**
   * its tag: 'same' (Identique), 'like' (Ressemble / Similaire), 'other' (Pas le même / Pas intéressé), 'nohave' (« On ne
   * l'a pas »: kept on its shop's page, on no product) or one of the shop's own tags ('t:…')
   */
  tag: string | null;
  /** who gave it: a person (kept), or the AI from its reading (null: not read yet) */
  tagBy: 'person' | 'ai' | null;
  /** its shop is a competitor of this product (or a page followed with the extension's « Suivre ») */
  followed: boolean;
  /** when a person sorted it in « Tous » (null: not yet) */
  sortedAt: string | null;
  /** what changed since Pilotix last saw it: its text, its link or its price (« Modifiée ») */
  changed: SpyChange | null;
  /** « Garder »: when a person saved it for this product (null: not saved) */
  keptAt: string | null;
  score: number;
  scoreParts: ScorePart[];
}
/** What changed in an ad since Pilotix last saw it: the shop edited it (« Modifiée »). */
export interface SpyChange {
  at: string;
  text?: boolean;
  link?: boolean;
  price?: { from: number | null; to: number | null };
}
/**
 * How a person sorts a new ad in « Tous » (the owner's 4 buttons, 30 Nov 2026):
 *  - 'same' Identique: this product; its shop becomes a competitor of this product
 *  - 'like' Similaire: close to this product, kept on it as « similaire »; its shop becomes a competitor of this product
 *  - 'move' Autre produit: one of the shop's other products (toProductId): the ad goes there, its shop becomes a
 *    competitor of that product
 *  - 'nohave' « On ne l'a pas »: a product the shop does not sell: the ad stays on its shop's page only (Par concurrent)
 *  - 'no' Pas intéressé: gone for good, even when its shop edits it later
 */
export const SPY_SORTS = ['same', 'like', 'move', 'nohave', 'no'] as const;
export type SpySort = (typeof SPY_SORTS)[number];
/** A shop that is a competitor of one product (each product has its own list). */
export interface SpyComp {
  pageKey: string;
  pageName: string;
  /** how it became one: sorted as Identique / Similaire / Autre produit, a page followed before, or added by hand */
  how: 'same' | 'like' | 'move' | 'follow' | 'manual';
  /** its ads for this product (not « Pas intéressé ») */
  ads: number;
  /** of them, still online */
  active: number;
  /** of them, new or edited in the last 7 days */
  fresh: number;
  since: string;
  /** its Facebook page's profile photo (Pilotix's copy) and likes; null: not known yet */
  pic: string | null;
  likes: number | null;
}
/** « Par concurrent » (30 Nov 2026): a shop that is a competitor of at least one product, or kept with « On ne l'a pas ». */
export interface SpyShop {
  pageKey: string;
  pageName: string;
  /** the products it is a competitor of */
  products: { id: number; name: string; how: SpyComp['how'] }[];
  /** its ads seen in AI Spy, all products together (each ad once; « Pas intéressé » ones apart) */
  online: number;
  stopped: number;
  /** days online of its oldest ad */
  oldest: number;
  /** its Facebook page's profile photo (Pilotix's copy) and likes; null: not known yet */
  pic: string | null;
  likes: number | null;
}
/**
 * A competitor's Facebook page as Pilotix last saw it in the library (the owner, 1 Dec 2026): its profile photo (Pilotix's
 * own small copy) and its likes. The lists of AI Spy carry them in `pages`, by page key, each page once.
 */
export interface SpyPageLook {
  /** Pilotix's copy of its profile photo (a data URL); null: none yet (its initials are shown) */
  pic: string | null;
  /** its likes as the library showed them; null: not known */
  likes: number | null;
}
export type SpyPageLooks = Record<string, SpyPageLook>;
/**
 * « Toutes ses pubs » (the owner, 1 Dec 2026): one of a competitor's ads as his Facebook page shows it now in the library,
 * read by the user's Chrome a moment ago (copies of one creative together). Nothing of it is kept: its picture and video
 * are Facebook's own links (fresh), shown while the panel is open.
 */
export interface SpyLiveAd {
  /** its first Facebook id (« Voir sur Facebook »), and every id of its copies */
  id: string;
  adIds: string[];
  copies: number;
  active: boolean;
  startedAt: string | null;
  /** days since it started */
  days: number;
  body: string;
  title: string | null;
  linkUrl: string | null;
  linkType: LinkType;
  platform: string | null;
  cta: string | null;
  platforms: string[];
  isVideo: boolean;
  /** Facebook's link to its picture and to its video (its own servers only) */
  picture: string | null;
  video: string | null;
  price: number | null;
  oldPrice: number | null;
  /** where AI Spy already has it: its product and how it is sorted (null: not in AI Spy) */
  inSpy: { productId: number; product: string; gkey: string; tag: string | null; tagBy: 'person' | 'ai' | null } | null;
}
/** One of a shop's ads, with the product it is on (« Par concurrent »). */
export interface SpyShopAd extends SpyAd {
  productId: number;
  product: string;
}
export interface SpyBrief {
  summary: string;
  hooks: { ar: string; fr: string }[];
  offer: string;
  page: string;
  at: string;
  demo: boolean;
}
export interface SpyProductRow {
  id: number;
  name: string;
  sku: string;
  price: number;
  cost: number;
  photo: string | null;
  orders30: number;
  ads: number;
  ownAds: number;
  watch: boolean;
  scannedAt: string | null;
  /** its niche: the one the shop chose, else the one Pilotix reads from its name */
  niche: string;
  /** the shop chose it (false: Pilotix's guess) */
  nicheSet: boolean;
}
export type SpyFinding =
  | { kind: 'scaling'; productId: number; product: string; gkey: string; page: string; copies: number; days: number; price: number | null }
  | { kind: 'longest'; productId: number; product: string; gkey: string; page: string; days: number }
  | { kind: 'yourBest'; productId: number; product: string; gkey: string; copies: number; days: number; price: number | null }
  | { kind: 'cheaper'; productId: number; product: string; gkey: string; page: string; price: number; yours: number }
  | { kind: 'noOwnAd'; productId: number; product: string; orders: number; competitors: number }
  | { kind: 'newcomer'; productId: number; product: string; gkey: string; page: string; creatives: number; days: number };

// ---------------------------------------------------------------- reading the stored ads
const DAY = 86_400_000;
const pageKeyOf = (r: { page_id?: unknown; page_name?: unknown }) => str(r.page_id) || `n:${norm(str(r.page_name))}`;

/** The three tags everyone has (the AI gives them too); a shop's own tags are 't:…'. */
export const SPY_TAGS = ['same', 'like', 'other'] as const;
/**
 * An ad sent to another of the shop's products (« Autre produit »): its row stays on the product it came from with this
 * tag, hidden everywhere (never in a list, a count, an alert or the AI's reading), so that the next search of that product
 * does not bring it back to « Tous ».
 */
const MOVED = 'moved';
/** A shop's own tag (AI Spy › Réglages › Mes tags). */
export interface SpyOwnTag {
  id: string;
  label: string;
}
const OWN_TAGS = 'spy_tags';
export const ownTags = async (db: Db) => (await getRaw<SpyOwnTag[]>(db, OWN_TAGS, [])).filter((t) => t && typeof t.id === 'string' && typeof t.label === 'string');

/** An ad's tag: a person's, else the AI's from its reading (not the same kind of product / the same / a close one). */
function tagOf(r: { tag?: unknown; relevant?: unknown; same?: unknown }): { tag: string | null; tagBy: 'person' | 'ai' | null } {
  if (typeof r.tag === 'string' && r.tag) return { tag: r.tag, tagBy: 'person' };
  const ai = r.relevant === false ? 'other' : r.same === true ? 'same' : r.same === false ? 'like' : null;
  return { tag: ai, tagBy: ai ? 'ai' : null };
}

/**
 * A person tags an ad: Identique and Ressemble keep it in the list (the same product, or a close one), Pas le même takes
 * it out of the list, the score and the brief (as « Pas pertinente »), an own tag keeps it in the list. The AI never
 * changes a person's tag.
 */
async function setTag(ctx: Ctx, productId: number, gkey: string, tag: string): Promise<void> {
  if (!(SPY_TAGS as readonly string[]).includes(tag) && !(await ownTags(ctx.db)).some((t) => t.id === tag)) throw bad('Tag inconnu');
  const relevant = tag === 'other' ? false : true;
  const same = tag === 'same' ? true : tag === 'like' ? false : null;
  const r = await ctx.db.query(
    `UPDATE spy_ads SET tag = $3, relevant = $4, same = CASE WHEN $5::boolean IS NULL THEN same ELSE $5::boolean END, sorted_at = $6, changed = NULL
     WHERE product_id = $1 AND gkey = $2 RETURNING gkey, page_id, page_name, own`,
    [productId, gkey, tag, relevant, same, new Date(ctx.now()).toISOString()],
  );
  if (!r.length) throw notFound('Pub introuvable');
  // sorted by a person (30 Nov 2026): Identique, Similaire or one of the shop's own tags make its shop a competitor of
  // this product, as the 4 buttons of « Tous » do
  if (tag !== 'other' && !r[0].own) await addComp(ctx, productId, pageKeyOf(r[0]), str(r[0].page_name), tag === 'same' || tag === 'like' ? tag : 'manual');
  await ctx.db.query(`UPDATE spy_watch SET brief = NULL WHERE product_id = $1`, [productId]);
}

/**
 * Where an ad's video plays: Pilotix's copy (the server's public address, /lp/spyvid/<key>.mp4), else Facebook's link while
 * it still works, else nothing (the page offers Facebook's library instead). The demo's videos (demo://…) come with the app.
 */
function videoOf(r: any, now: number, api: string): string | null {
  const copy = r.video_copy ? str(r.video_copy) : '';
  if (api && /^[a-f0-9]{24}$/.test(copy)) return `${api}/lp/spyvid/${copy}.mp4`;
  const url = r.video_url ? str(r.video_url) : '';
  if (url.startsWith('demo://')) return url;
  if (!fbVideoUrl(url)) return null;
  return linkFresh(url, r.video_at ? Date.parse(iso(r.video_at)) : null, now) ? url : null;
}

function rowToAd(r: any, now: number, followed: Set<string>, others: number, api = ''): SpyAd {
  const startedAt = isoOrNull(r.started_at);
  const firstSeen = iso(r.first_seen);
  const days = Math.max(0, Math.round((now - Date.parse(startedAt ?? firstSeen)) / DAY));
  const platforms: string[] = Array.isArray(r.platforms) ? r.platforms : [];
  const active = !!r.active;
  const isVideo = !!r.is_video;
  const copies = Math.max(1, num(r.copies));
  const pageKey = pageKeyOf(r);
  const sc = spyScore({ days, copies, active, isVideo, placements: Math.max(1, platforms.length) }, others);
  // the ad's own price (its text, Claude's reading, or the site read by the server); else the one a person gave
  const manual = (r.manual as SpyManualPrice | null) ?? null;
  const adPrice = numOrNull(r.price);
  return {
    gkey: str(r.gkey),
    adId: str(r.ad_id),
    adIds: Array.isArray(r.ad_ids) ? r.ad_ids : [],
    source: str(r.source),
    pageKey,
    pageName: str(r.page_name),
    pageUrl: r.page_url ?? null,
    body: str(r.body),
    title: r.title ?? null,
    linkUrl: r.link_url ?? null,
    linkType: (r.link_type ?? 'none') as LinkType,
    platform: r.platform ?? null,
    cta: r.cta ?? null,
    platforms,
    isVideo,
    media: r.media ?? null,
    video: isVideo ? videoOf(r, now, api) : null,
    videoKept: isVideo && !!r.video_copy,
    copies,
    startedAt,
    firstSeen,
    lastSeen: iso(r.last_seen),
    days,
    active,
    own: !!r.own,
    keyword: r.keyword ?? null,
    price: adPrice ?? manual?.price ?? null,
    oldPrice: adPrice !== null ? numOrNull(r.old_price) : manual?.oldPrice ?? numOrNull(r.old_price),
    relevant: r.relevant === null || r.relevant === undefined ? null : !!r.relevant,
    same: r.same === null || r.same === undefined ? null : !!r.same,
    ai: (r.ai as SpyAi | null) ?? null,
    site: (r.site as SpySite | null) ?? null,
    manual,
    pageRead: (r.page_read as SpyPageRead | null) ?? null,
    ...tagOf(r),
    followed: followed.has(pageKey),
    sortedAt: isoOrNull(r.sorted_at),
    changed: (r.changed as SpyChange | null) ?? null,
    keptAt: isoOrNull(r.kept_at),
    score: sc.total,
    scoreParts: sc.parts,
  };
}

// ---------------------------------------------------------------- competitors, one list per product
/**
 * The pages followed before (spy_follow: one product each, 22 Nov 2026) become competitors of their product, once per
 * shop: in the app (each shop through its own connection), never in a database step, so no row can reach another shop.
 */
async function movedFollows(ctx: Ctx): Promise<void> {
  if (await getRaw<boolean>(ctx.db, 'spy_comp_moved', false)) return;
  await ctx.db.query(
    `INSERT INTO spy_comp (product_id, page_key, page_name, how, created_by, created_at)
     SELECT f.product_id, f.page_key, f.page_name, 'follow', f.created_by, f.created_at FROM spy_follow f JOIN products p ON p.id = f.product_id
     ON CONFLICT (product_id, page_key) DO NOTHING`,
  );
  await setRaw(ctx.db, 'spy_comp_moved', true, ctx.session?.profile?.id);
}

/** The shops that are competitors of one product (its own list: never another product's). */
async function followedKeys(ctx: Ctx, productId: number): Promise<Set<string>> {
  await movedFollows(ctx);
  return new Set((await ctx.db.query(`SELECT page_key FROM spy_comp WHERE product_id = $1`, [productId])).map((r: any) => str(r.page_key)));
}

/** Makes a shop a competitor of a product (kept as it was when it is one already). */
async function addComp(ctx: Ctx, productId: number, pageKey: string, pageName: string, how: SpyComp['how']): Promise<void> {
  await ctx.db.query(
    `INSERT INTO spy_comp (product_id, page_key, page_name, how, created_by) VALUES ($1, $2, $3, $4, $5)
     ON CONFLICT (product_id, page_key) DO UPDATE SET page_name = CASE WHEN EXCLUDED.page_name <> '' THEN EXCLUDED.page_name ELSE spy_comp.page_name END`,
    [productId, pageKey, pageName.slice(0, 200), how, ctx.session?.profile?.id ?? null],
  );
}

/** A product's competitors, with their ads for this product (never another product's). */
async function compsOf(ctx: Ctx, productId: number): Promise<SpyComp[]> {
  await movedFollows(ctx);
  const comps = await ctx.db.query(`SELECT page_key, page_name, how, created_at FROM spy_comp WHERE product_id = $1 ORDER BY created_at`, [productId]);
  if (!comps.length) return [];
  const week = new Date(ctx.now() - 7 * DAY).toISOString();
  const count = new Map<string, { ads: number; active: number; fresh: number; name: string }>();
  for (const r of await ctx.db.query(
    `SELECT page_id, page_name, active, first_seen, changed FROM spy_ads WHERE product_id = $1 AND NOT own AND relevant IS NOT FALSE`,
    [productId],
  )) {
    const k = pageKeyOf(r);
    const c = count.get(k) ?? { ads: 0, active: 0, fresh: 0, name: str(r.page_name) };
    c.ads++;
    if (r.active) c.active++;
    if (iso(r.first_seen) >= week || (r.changed?.at && str(r.changed.at) >= week)) c.fresh++;
    count.set(k, c);
  }
  const looks = await pageLooks(ctx.db, comps.map((r: any) => str(r.page_key)));
  return comps.map((r: any) => {
    const c = count.get(str(r.page_key));
    const look = looks.get(str(r.page_key));
    return {
      pageKey: str(r.page_key),
      pageName: str(r.page_name) || c?.name || '—',
      how: str(r.how) as SpyComp['how'],
      ads: c?.ads ?? 0,
      active: c?.active ?? 0,
      fresh: c?.fresh ?? 0,
      since: iso(r.created_at),
      pic: look?.pic ?? null,
      likes: look?.likes ?? null,
    };
  });
}

/**
 * « Tous » of a product: the ads of the shops that are not competitors of this product yet and that nobody sorted yet
 * (the shop's own ads apart), newest first: what a search brought, to sort with the 4 buttons.
 */
async function toSort(ctx: Ctx, productId: number): Promise<SpyAd[]> {
  const comps = await followedKeys(ctx, productId);
  // the competitors' ads left out before the limit (those known by their page's name only, after it)
  const compIds = [...comps].filter((k) => !k.startsWith('n:'));
  const rows = await ctx.db.query(
    `SELECT * FROM spy_ads WHERE product_id = $1 AND NOT own AND tag IS NULL AND (page_id IS NULL OR page_id = '' OR page_id <> ALL($2::text[]))
     ORDER BY first_seen DESC, last_seen DESC LIMIT 400`,
    [productId, compIds],
  );
  const now = ctx.now();
  const api = publicApi(ctx);
  const { market } = await spySettings(ctx.db);
  return rows
    .filter((r: any) => !comps.has(pageKeyOf(r)) && !outside(r, market))
    .map((r: any) => rowToAd(r, now, comps, 0, api))
    .sort((a: SpyAd, b: SpyAd) => Number(!!b.changed) - Number(!!a.changed) || Date.parse(b.firstSeen) - Date.parse(a.firstSeen) || b.score - a.score);
}

const SPY_AD_COLS =
  'gkey, ad_id, ad_ids, source, page_id, page_name, page_url, body, title, link_url, link_type, platform, cta, platforms, is_video, media, media_url, copies, started_at, first_seen, last_seen, active, own, keyword, price, old_price, ai, site, manual, page_read, video_url, video_at, video_copy, video_tries, kept_at';

/**
 * A person sorts ads of « Tous » (or of a competitor's tab) with the 4 buttons: Identique, Similaire, Autre produit (one of
 * the shop's other products, or « On ne l'a pas »), Pas intéressé. Several at once (« Pas intéressé » on many ads).
 */
export async function sortAds(ctx: Ctx, i: { productId: number; gkeys: string[]; as: SpySort; toProductId?: number | null }): Promise<{ sorted: number; moved: number }> {
  await productRow(ctx.db, i.productId, ctx.now());
  if (i.as === 'move') {
    if (!i.toProductId) throw bad('Choisissez le produit');
    if (i.toProductId === i.productId) throw bad('C’est déjà ce produit : choisissez « Identique »');
    await productRow(ctx.db, i.toProductId, ctx.now());
  }
  const rows = await ctx.db.query(`SELECT gkey, page_id, page_name FROM spy_ads WHERE product_id = $1 AND gkey = ANY($2) AND NOT own AND tag IS DISTINCT FROM '${MOVED}'`, [
    i.productId,
    i.gkeys,
  ]);
  if (!rows.length) throw notFound('Pub introuvable');
  const at = new Date(ctx.now()).toISOString();
  const gkeys = rows.map((r: any) => str(r.gkey));
  const shops = new Map<string, string>();
  for (const r of rows) shops.set(pageKeyOf(r), str(r.page_name));
  let moved = 0;
  if (i.as === 'same' || i.as === 'like') {
    await ctx.db.query(`UPDATE spy_ads SET tag = $3, relevant = true, same = $4, sorted_at = $5, changed = NULL WHERE product_id = $1 AND gkey = ANY($2)`, [i.productId, gkeys, i.as, i.as === 'same', at]);
    for (const [k, name] of shops) await addComp(ctx, i.productId, k, name, i.as);
  } else if (i.as === 'no') {
    await ctx.db.query(`UPDATE spy_ads SET tag = 'other', relevant = false, sorted_at = $3, changed = NULL WHERE product_id = $1 AND gkey = ANY($2)`, [i.productId, gkeys, at]);
  } else if (i.as === 'nohave') {
    await ctx.db.query(`UPDATE spy_ads SET tag = 'nohave', relevant = false, sorted_at = $3, changed = NULL WHERE product_id = $1 AND gkey = ANY($2)`, [i.productId, gkeys, at]);
    for (const [k, name] of shops)
      await ctx.db.query(`INSERT INTO spy_shop (page_key, page_name, created_by) VALUES ($1, $2, $3) ON CONFLICT (page_key) DO NOTHING`, [k, name.slice(0, 200), ctx.session?.profile?.id ?? null]);
  } else {
    // the ad goes to the product chosen (as Identique there, « Garder » kept), and leaves this one: it stays here hidden
    // (MOVED), so the next search of this product does not bring it back. All or nothing.
    const to = i.toProductId as number;
    await ctx.db.tx(async (tx) => {
      for (const g of gkeys) {
        await tx.query(
          `INSERT INTO spy_ads (product_id, ${SPY_AD_COLS}, relevant, same, tag, sorted_at)
           SELECT $3, ${SPY_AD_COLS}, true, true, 'same', $4::timestamptz FROM spy_ads WHERE product_id = $1 AND gkey = $2
           ON CONFLICT (product_id, gkey) DO UPDATE SET tag = 'same', relevant = true, same = true, sorted_at = EXCLUDED.sorted_at, changed = NULL,
             copies = GREATEST(spy_ads.copies, EXCLUDED.copies), last_seen = GREATEST(spy_ads.last_seen, EXCLUDED.last_seen), active = spy_ads.active OR EXCLUDED.active,
             kept_at = COALESCE(spy_ads.kept_at, EXCLUDED.kept_at)`,
          [i.productId, g, to, at],
        );
        await tx.query(`UPDATE spy_ads SET tag = '${MOVED}', relevant = false, same = NULL, sorted_at = $3, changed = NULL, kept_at = NULL WHERE product_id = $1 AND gkey = $2`, [
          i.productId,
          g,
          at,
        ]);
        moved++;
      }
      for (const [k, name] of shops) await addComp({ ...ctx, db: tx }, to, k, name, 'move');
    });
  }
  // the briefs read the lists again
  await ctx.db.query(`UPDATE spy_watch SET brief = NULL WHERE product_id = ANY($1)`, [[i.productId, ...(i.toProductId ? [i.toProductId] : [])]]);
  return { sorted: gkeys.length, moved };
}

/**
 * An ad kept on the wrong product from Facebook's library changes product (the bar's product menu, 1 Dec 2026): it stays
 * on the old product hidden (MOVED, so that product's next search does not bring it back), its shop stays a competitor
 * of the old product only while another of its ads is sorted there, and a follow made for the old product goes to the new.
 */
async function leaveProduct(ctx: Ctx, from: number, to: number, old: { gkey: unknown; page_id?: unknown; page_name?: unknown }): Promise<void> {
  const at = new Date(ctx.now()).toISOString();
  const pk = pageKeyOf(old);
  // all or nothing (asked again, the ad is MOVED already: nothing more happens)
  await ctx.db.tx(async (tx) => {
    await tx.query(`UPDATE spy_ads SET tag = '${MOVED}', relevant = false, same = NULL, sorted_at = $3, changed = NULL, kept_at = NULL WHERE product_id = $1 AND gkey = $2`, [from, str(old.gkey), at]);
    const sorted = await tx.query(`SELECT page_id, page_name FROM spy_ads WHERE product_id = $1 AND NOT own AND tag IS NOT NULL AND tag NOT IN ('other', 'nohave', '${MOVED}')`, [from]);
    if (!sorted.some((r: any) => pageKeyOf(r) === pk)) await tx.query(`DELETE FROM spy_comp WHERE product_id = $1 AND page_key = $2`, [from, pk]);
    const moved = await tx.query(`UPDATE spy_follow SET product_id = $3 WHERE page_key = $1 AND product_id = $2 RETURNING page_name`, [pk, from, to]);
    if (moved.length) await addComp({ ...ctx, db: tx }, to, pk, str(moved[0].page_name), 'manual');
    await tx.query(`UPDATE spy_watch SET brief = NULL WHERE product_id = ANY($1)`, [[from, to]]);
  });
}

/**
 * A shop is no longer a competitor of this product: its ads of this product go back to « Tous », to sort again (« Pas
 * intéressé » ones stay gone).
 */
async function removeComp(ctx: Ctx, productId: number, pageKey: string): Promise<void> {
  await ctx.db.query(`DELETE FROM spy_comp WHERE product_id = $1 AND page_key = $2`, [productId, pageKey]);
  const rows = await ctx.db.query(`SELECT gkey, page_id, page_name FROM spy_ads WHERE product_id = $1 AND NOT own AND (tag IS NULL OR tag NOT IN ('other', 'nohave', '${MOVED}'))`, [
    productId,
  ]);
  const back = rows.filter((r: any) => pageKeyOf(r) === pageKey).map((r: any) => str(r.gkey));
  // a person's sorting is undone (no guess left: the AI's was replaced by it); the AI's guess on ads nobody sorted stays
  if (back.length)
    await ctx.db.query(
      `UPDATE spy_ads SET relevant = CASE WHEN tag IS NULL THEN relevant ELSE NULL END, same = CASE WHEN tag IS NULL THEN same ELSE NULL END, tag = NULL, sorted_at = NULL
       WHERE product_id = $1 AND gkey = ANY($2)`,
      [productId, back],
    );
}

// ---------------------------------------------------------------- « Par concurrent »
/** How sure a row says where an ad belongs: a person's Identique, Similaire, own tag, « On ne l'a pas », then not sorted. */
const sortRank = (r: { tag?: unknown; sorted_at?: unknown }) =>
  r.tag === 'same' ? 0 : r.tag === 'like' ? 1 : typeof r.tag === 'string' && r.tag.startsWith('t:') ? 2 : r.tag === 'nohave' ? 3 : 4;

/** One shop's ads, all products together, each ad once (the row that says best where it belongs). */
async function shopAds(ctx: Ctx, pageKey: string): Promise<SpyShopAd[]> {
  await movedFollows(ctx);
  // a page's id finds its ads; a shop known by its page's name only: the ads with no page id, by their name below
  const byName = pageKey.startsWith('n:');
  const rows = await ctx.db.query(
    `SELECT a.*, p.name AS product_name FROM spy_ads a JOIN products p ON p.id = a.product_id
     WHERE NOT a.own AND (a.tag IS NULL OR a.tag NOT IN ('other', '${MOVED}')) AND ${byName ? "(a.page_id IS NULL OR a.page_id = '')" : 'a.page_id = $1'}
     ORDER BY a.last_seen DESC LIMIT 600`,
    byName ? [] : [pageKey],
  );
  const best = new Map<string, any>();
  for (const r of rows) {
    if (pageKeyOf(r) !== pageKey) continue;
    const b = best.get(str(r.gkey));
    if (!b || sortRank(r) < sortRank(b)) best.set(str(r.gkey), r);
  }
  const comps = await ctx.db.query(`SELECT product_id FROM spy_comp WHERE page_key = $1`, [pageKey]);
  const compOf = new Set(comps.map((c: any) => num(c.product_id)));
  const now = ctx.now();
  const api = publicApi(ctx);
  return [...best.values()]
    .map((r: any) => ({ ...rowToAd(r, now, compOf.has(num(r.product_id)) ? new Set([pageKey]) : new Set<string>(), 0, api), productId: num(r.product_id), product: str(r.product_name) }))
    .sort((a, b) => Number(b.active) - Number(a.active) || Date.parse(b.lastSeen) - Date.parse(a.lastSeen) || b.days - a.days);
}

/** The shops of « Par concurrent »: competitors of a product, or kept with « On ne l'a pas ». */
async function shopsList(ctx: Ctx): Promise<SpyShop[]> {
  await movedFollows(ctx);
  const shops = new Map<string, SpyShop>();
  const get = (key: string, name: string) => {
    let s = shops.get(key);
    if (!s) shops.set(key, (s = { pageKey: key, pageName: name, products: [], online: 0, stopped: 0, oldest: 0, pic: null, likes: null }));
    if (!s.pageName && name) s.pageName = name;
    return s;
  };
  for (const c of await ctx.db.query(
    `SELECT c.page_key, c.page_name, c.product_id, c.how, p.name AS product FROM spy_comp c JOIN products p ON p.id = c.product_id ORDER BY c.created_at`,
  ))
    get(str(c.page_key), str(c.page_name)).products.push({ id: num(c.product_id), name: str(c.product), how: str(c.how) as SpyComp['how'] });
  for (const k of await ctx.db.query(`SELECT page_key, page_name FROM spy_shop`)) get(str(k.page_key), str(k.page_name));
  if (!shops.size) return [];
  // its ads, each once (a creative found for two products is one ad)
  const now = ctx.now();
  const seen = new Set<string>();
  const ids = [...shops.keys()].filter((k) => !k.startsWith('n:'));
  const byName = ids.length < shops.size;
  for (const r of await ctx.db.query(
    `SELECT gkey, page_id, page_name, active, started_at, first_seen FROM spy_ads
     WHERE NOT own AND (tag IS NULL OR tag NOT IN ('other', '${MOVED}')) AND (page_id = ANY($1::text[])${byName ? " OR page_id IS NULL OR page_id = ''" : ''})`,
    [ids],
  )) {
    const s = shops.get(pageKeyOf(r));
    if (!s || seen.has(`${s.pageKey}|${str(r.gkey)}`)) continue;
    seen.add(`${s.pageKey}|${str(r.gkey)}`);
    if (r.active) s.online++;
    else s.stopped++;
    s.oldest = Math.max(s.oldest, Math.round((now - Date.parse(isoOrNull(r.started_at) ?? iso(r.first_seen))) / DAY));
  }
  for (const [key, look] of await pageLooks(ctx.db, [...shops.keys()])) {
    const s = shops.get(key);
    if (s) Object.assign(s, look);
  }
  return [...shops.values()].sort((a, b) => b.online - a.online || b.products.length - a.products.length || a.pageName.localeCompare(b.pageName));
}

// ---------------------------------------------------------------- niches
/**
 * The niche of a product from its name, when the shop did not choose one (the owner, 30 Nov 2026: « Autre produit » lists
 * the shop's products by niche). Simple words in French, Arabic and darija; anything else is « Autres ».
 */
const NICHE_RULES: [SpyNiche, RegExp][] = [
  ['Poussettes', /poussette|landau|stroller|عرب[ةه]|كروس/i],
  ['Sommeil', /\blits?\b|berceau|matelas|couverture|veilleuse|gigoteuse|سرير/i],
  ['Repas', /chaise haute|biberon|gourde|st[ée]rilisateur|bavoir|assiette|t[ée]tine|رضاع|كرسي/i],
  ['Bain & soins', /baignoire|\bbain\b|thermom|soin|couche|lingette|بانيو/i],
  ['Portage & sorties', /porte[- ]?b[ée]b[ée]|[ée]charpe|sac à langer|organisateur|حامل/i],
  ['Sécurité', /barri[eè]re|si[eè]ge auto|cache[- ]prise|babyphone/i],
  ['Vêtements', /\bbod(y|ies)\b|ensemble|pyjama|chaussette|bonnet|robe|t-?shirt|pantalon|veste/i],
  ['Éveil & jouets', /tapis d.?[ée]veil|jouet|[ée]veil|hochet|peluche|puzzle|ألعاب/i],
  ['Beauté', /cr[eè]me|s[ée]rum|parfum|maquillage|shampo|cheveux|ongles?|rouge à l[eè]vres/i],
  ['Cuisine & maison', /cuisine|po[eê]le|mixeur|blender|casserole|rangement|lampe/i],
  ['Électronique', /[ée]couteur|montre|chargeur|c[âa]ble|enceinte|t[ée]l[ée]phone|cam[ée]ra|smart/i],
];
export const NICHE_OTHER = SPY_NICHE_OTHER;
export function nicheOf(name: string): string {
  for (const [n, re] of NICHE_RULES) if (re.test(name)) return n;
  return NICHE_OTHER;
}

/** A product's stored ads (not the ones marked « pas pertinente »), with their score. */
async function productAds(ctx: Ctx, productId: number, opts: { hidden?: boolean } = {}): Promise<SpyAd[]> {
  const rows = await ctx.db.query(
    `SELECT * FROM spy_ads WHERE product_id = $1 ${opts.hidden ? `AND tag IS DISTINCT FROM '${MOVED}'` : 'AND relevant IS NOT FALSE'} ORDER BY last_seen DESC LIMIT 400`,
    [productId],
  ).then(async (all) => {
    if (opts.hidden) return all;
    // an ad of another country found before the market was chosen: out of the lists, the score and the AI's reading
    const { market } = await spySettings(ctx.db);
    return all.filter((r: any) => !outside(r, market));
  });
  const now = ctx.now();
  const followed = await followedKeys(ctx, productId);
  const api = publicApi(ctx);
  // other sellers: competitors' pages with an ad online for 30 days or more, for this product
  const longPages = new Set<string>();
  for (const r of rows) {
    if (r.own || r.relevant === false) continue;
    const start = Date.parse(isoOrNull(r.started_at) ?? iso(r.first_seen));
    if (now - start >= 30 * DAY) longPages.add(pageKeyOf(r));
  }
  return rows
    .map((r: any) => {
      const others = longPages.size - (longPages.has(pageKeyOf(r)) ? 1 : 0);
      return rowToAd(r, now, followed, others, api);
    })
    .sort((a, b) => b.score - a.score || b.days - a.days);
}

async function productRow(db: Db, id: number, now: number): Promise<SpyProductRow> {
  const r = (
    await db.query(
      `SELECT p.id, p.name, p.sku, p.price, p.cost, p.photo,
              (SELECT count(DISTINCT i.order_id) FROM order_items i JOIN orders o ON o.id = i.order_id WHERE i.product_id = p.id AND o.created_at >= $2) AS orders30,
              (SELECT count(*) FROM spy_ads a WHERE a.product_id = p.id AND a.relevant IS NOT FALSE AND NOT a.own) AS ads,
              (SELECT count(*) FROM spy_ads a WHERE a.product_id = p.id AND a.own AND a.active) AS own_ads,
              w.watch, w.scanned_at, w.niche
       FROM products p LEFT JOIN spy_watch w ON w.product_id = p.id WHERE p.id = $1`,
      [id, new Date(now - 30 * DAY).toISOString()],
    )
  )[0];
  if (!r) throw notFound('Produit introuvable');
  return toProductRow(r);
}
const toProductRow = (r: any): SpyProductRow => ({
  id: num(r.id),
  name: str(r.name),
  sku: str(r.sku),
  price: num(r.price),
  cost: num(r.cost),
  photo: r.photo ?? null,
  orders30: num(r.orders30),
  ads: num(r.ads),
  ownAds: num(r.own_ads),
  watch: r.watch === null || r.watch === undefined ? true : !!r.watch,
  scannedAt: isoOrNull(r.scanned_at),
  niche: (typeof r.niche === 'string' && r.niche.trim()) || nicheOf(str(r.name)),
  nicheSet: typeof r.niche === 'string' && !!r.niche.trim(),
});

async function keywordsOf(db: Db, productId: number): Promise<SpyKeyword[]> {
  const r = (await db.query(`SELECT keywords FROM spy_watch WHERE product_id = $1`, [productId]))[0];
  return Array.isArray(r?.keywords) ? (r.keywords as SpyKeyword[]) : [];
}
async function saveKeywords(db: Db, productId: number, list: SpyKeyword[]) {
  await db.query(`INSERT INTO spy_watch (product_id, keywords) VALUES ($1, $2) ON CONFLICT (product_id) DO UPDATE SET keywords = EXCLUDED.keywords`, [productId, JSON.stringify(list)]);
}

// ---------------------------------------------------------------- storing ads
interface Ingested {
  added: number;
  updated: number;
  gkeys: string[];
  /** left out: they plainly sell to another country than the shop's market (a search only) */
  skipped: number;
}

/** The shop's own pages and sites (Réglages), and the landing pages' address. */
function ownMatcher(s: SpySettings, publicUrl?: string) {
  const lines = s.ownPages
    .split('\n')
    .map((l) => l.trim().toLowerCase())
    .filter(Boolean);
  const own = new Set(lines.map((l) => host(l.startsWith('http') ? l : `https://${l}`) || l));
  const pub = publicUrl ? host(publicUrl) : '';
  return (a: RawAd) => {
    const name = a.pageName.trim().toLowerCase();
    const h = a.linkUrl ? host(a.linkUrl) : '';
    return lines.includes(name) || (!!h && (own.has(h) || [...own].some((o) => o.includes('.') && h.endsWith(`.${o}`)) || (!!pub && h === pub)));
  };
}

/**
 * Stores a search's ads for a product: copies of one creative are grouped, the oldest start date and the highest copy
 * count are kept, new creatives of followed pages and price changes become alerts. Facebook's picture links expire after
 * a few days: the picture the extension made (or the server downloaded) is kept with the ad.
 */
export async function ingestAds(ctx: Ctx, productId: number, source: string, keyword: string | null, raw: RawAd[]): Promise<Ingested> {
  const s = await spySettings(ctx.db);
  const isOwn = ownMatcher(s, ctx.server?.publicUrl);
  // a search keeps the ads of the shop's market only (Algeria by default): one that plainly sells to another country is
  // left out. An ad a person keeps from Facebook's library itself (the extension's bar) is never left out: they chose it.
  const all = raw.slice(0, 400);
  const list = source === 'library' ? all : all.filter((a) => isOwn(a) || !outsideMarket(a, s.market));
  const groups = new Map<string, { ad: RawAd; ids: string[]; copies: number; start: number | null; media: string | null; video: string | null }>();
  for (const a of list) {
    const k = groupKey(a);
    const g = groups.get(k);
    const start = a.startedAt ?? null;
    const video = fbVideoUrl(a.videoUrl);
    if (!g) groups.set(k, { ad: a, ids: [a.id], copies: a.copies ?? 1, start, media: a.media ?? null, video });
    else {
      g.video = g.video ?? video;
      if (!g.ids.includes(a.id)) {
        g.ids.push(a.id);
        g.copies += a.copies ?? 1;
      }
      if (start !== null && (g.start === null || start < g.start)) {
        g.start = start;
        g.ad = { ...a, media: a.media ?? g.ad.media };
      }
      g.media = g.media ?? a.media ?? null;
    }
  }
  const followed = await followedKeys(ctx, productId);
  const now = new Date(ctx.now()).toISOString();
  const out: Ingested = { added: 0, updated: 0, gkeys: [], skipped: all.length - list.length };
  // each Facebook id of this search belongs to one creative (its text)
  const groupOfId = new Map<string, string>();
  for (const [k, g] of groups) for (const id of g.ids) groupOfId.set(id, k);
  const batchKeys = [...groups.keys()];
  for (const [newKey, g] of groups) {
    const a = g.ad;
    const text = `${a.body ?? ''}\n${a.title ?? ''}`;
    const pr = pricesIn(text);
    const linkType = linkTypeOf(a.linkUrl, a.cta);
    const COLS = 'gkey, price, copies, ad_ids, body, title, link_url, tag';
    const same = (await ctx.db.query(`SELECT ${COLS} FROM spy_ads WHERE product_id = $1 AND gkey = $2`, [productId, newKey]))[0];
    // one of its Facebook ids is already here under another text: the shop edited that ad (« Modifiée »): the same row.
    // Not a row this search finds as it is (another copy kept the old text: two ads now), nor one this search took already.
    const edited = same
      ? null
      : (
          await ctx.db.query(`SELECT ${COLS} FROM spy_ads WHERE product_id = $1 AND (ad_id = ANY($2::text[]) OR ad_ids && $2::text[]) AND gkey <> ALL($3::text[]) LIMIT 1`, [
            productId,
            g.ids,
            [...batchKeys, ...out.gkeys],
          ])
        )[0];
    const prev = same ?? edited;
    const gkey = prev ? str(prev.gkey) : newKey;
    const pageKey = a.pageId || `n:${norm(a.pageName)}`;
    // its Facebook ids: the ones it had (but those this search finds under another text: another ad now) and this search's
    const had = (Array.isArray(prev?.ad_ids) ? (prev.ad_ids as string[]) : []).filter((x) => (groupOfId.get(x) ?? newKey) === newKey);
    const ids = [...new Set([...had, ...g.ids])].slice(0, 60);
    await ctx.db.query(
      `INSERT INTO spy_ads (product_id, gkey, ad_id, ad_ids, source, page_id, page_name, page_url, body, title, link_url, link_type, platform, cta, platforms,
                            is_video, media, media_url, copies, started_at, first_seen, last_seen, active, own, keyword, price, old_price, video_url, video_at)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,$21,true,$22,$23,$24,$25,$26,CASE WHEN $26::text IS NULL THEN NULL ELSE $21::timestamptz END)
       ON CONFLICT (product_id, gkey) DO UPDATE SET
         ad_id = EXCLUDED.ad_id, ad_ids = EXCLUDED.ad_ids, source = EXCLUDED.source, page_url = COALESCE(EXCLUDED.page_url, spy_ads.page_url),
         body = EXCLUDED.body, title = EXCLUDED.title, link_url = EXCLUDED.link_url, link_type = EXCLUDED.link_type,
         platform = COALESCE(EXCLUDED.platform, spy_ads.platform), cta = EXCLUDED.cta, platforms = EXCLUDED.platforms, is_video = EXCLUDED.is_video,
         media = COALESCE(EXCLUDED.media, spy_ads.media), media_url = COALESCE(EXCLUDED.media_url, spy_ads.media_url),
         copies = GREATEST(EXCLUDED.copies, spy_ads.copies), started_at = LEAST(COALESCE(EXCLUDED.started_at, spy_ads.started_at), COALESCE(spy_ads.started_at, EXCLUDED.started_at)),
         last_seen = EXCLUDED.last_seen, active = true, own = EXCLUDED.own,
         price = COALESCE(EXCLUDED.price, spy_ads.price), old_price = COALESCE(EXCLUDED.old_price, spy_ads.old_price),
         -- Facebook's newest link to the video (a new link: the copy may be tried again)
         video_tries = CASE WHEN EXCLUDED.video_url IS NULL OR EXCLUDED.video_url = spy_ads.video_url THEN spy_ads.video_tries ELSE 0 END,
         video_url = COALESCE(EXCLUDED.video_url, spy_ads.video_url), video_at = COALESCE(EXCLUDED.video_at, spy_ads.video_at)`,
      [
        productId,
        gkey,
        a.id,
        ids,
        source,
        a.pageId ?? null,
        a.pageName,
        a.pageUrl ?? null,
        (a.body ?? '').slice(0, 6000),
        a.title ?? null,
        a.linkUrl ?? null,
        linkType,
        builderOf(a.linkUrl),
        a.cta ?? null,
        a.platforms ?? [],
        !!a.isVideo,
        g.media,
        a.mediaUrl ?? null,
        Math.max(g.copies, ids.length),
        g.start ? new Date(g.start * 1000).toISOString() : null,
        now,
        isOwn(a),
        keyword,
        pr.price,
        pr.old,
        g.video,
      ],
    );
    out.gkeys.push(gkey);
    // an ad sent to another product (« Autre produit ») stays here hidden: no « Modifiée », no alert here
    const movedAway = prev?.tag === MOVED;
    if (prev && !movedAway) {
      // what the shop changed since the last time: its text, its link, its price
      const change: SpyChange = { at: now };
      if (edited && (str(prev.body) !== (a.body ?? '').slice(0, 6000) || str(prev.title) !== str(a.title))) change.text = true;
      if (prev.link_url && a.linkUrl && str(prev.link_url) !== a.linkUrl) change.link = true;
      if (pr.price && prev.price && num(prev.price) !== pr.price) change.price = { from: num(prev.price), to: pr.price };
      if (change.text || change.link || change.price) await ctx.db.query(`UPDATE spy_ads SET changed = $3 WHERE product_id = $1 AND gkey = $2`, [productId, gkey, JSON.stringify(change)]);
    }
    if (!prev) {
      out.added++;
      if (followed.has(pageKey)) await event(ctx.db, 'new_ad', a.pageName, productId, gkey, { price: pr.price });
    } else {
      out.updated++;
      if (!movedAway && followed.has(pageKey) && pr.price && prev.price && num(prev.price) !== pr.price)
        await event(ctx.db, 'price', a.pageName, productId, gkey, { from: num(prev.price), to: pr.price });
    }
  }
  await savePages(ctx, raw);
  return out;
}

/** A picture Pilotix keeps for a page: a small JPEG, PNG, WebP or GIF as a data URL, within PAGE_PIC_MAX. */
export const isPagePic = (v: unknown): v is string =>
  typeof v === 'string' && v.length <= PAGE_PIC_MAX && /^data:image\/(jpeg|png|webp|gif);base64,[A-Za-z0-9+/]+={0,2}$/.test(v);

/**
 * Each page of a search as the library showed it (the owner, 1 Dec 2026: the competitors' profile photos, and their
 * likes next to the name): its likes, Facebook's link to its profile photo, and the small copy of that photo the
 * extension made (when none came, the server downloads it after the search: enrich). A page keeps what it had when a
 * search brings nothing new about it.
 */
async function savePages(ctx: Ctx, raw: RawAd[]): Promise<void> {
  const pages = new Map<string, { name: string; likes: number | null; picUrl: string | null; pic: string | null }>();
  for (const a of raw.slice(0, 400)) {
    const key = (a.pageId || `n:${norm(a.pageName)}`).slice(0, 200);
    if (key === 'n:') continue;
    const p = pages.get(key) ?? { name: a.pageName === '—' ? '' : a.pageName, likes: null, picUrl: null, pic: null };
    p.likes = p.likes ?? likesOf(a.pageLikes);
    p.picUrl = p.picUrl ?? fbPictureUrl(a.pagePicUrl);
    p.pic = p.pic ?? (isPagePic(a.pagePic) ? a.pagePic : null);
    pages.set(key, p);
  }
  const now = new Date(ctx.now()).toISOString();
  for (const [key, p] of pages) {
    if (p.likes === null && !p.picUrl && !p.pic) continue;
    await ctx.db.query(
      `INSERT INTO spy_page (page_key, page_name, pic, pic_at, pic_url, likes, seen_at)
       VALUES ($1, $2, $3, CASE WHEN $3::text IS NULL THEN NULL ELSE $6::timestamptz END, $4, $5, $6)
       ON CONFLICT (page_key) DO UPDATE SET
         page_name = CASE WHEN EXCLUDED.page_name <> '' THEN EXCLUDED.page_name ELSE spy_page.page_name END,
         pic = COALESCE(EXCLUDED.pic, spy_page.pic), pic_at = COALESCE(EXCLUDED.pic_at, spy_page.pic_at),
         pic_url = COALESCE(EXCLUDED.pic_url, spy_page.pic_url), likes = COALESCE(EXCLUDED.likes, spy_page.likes),
         seen_at = EXCLUDED.seen_at`,
      [key, p.name.slice(0, 200), p.pic, p.picUrl, p.likes, now],
    );
  }
}

/** What Pilotix knows of some pages (their profile photo and likes), by page key: a page it knows nothing of is left out. */
export async function pageLooks(db: Db, keys: string[]): Promise<Map<string, SpyPageLook>> {
  const out = new Map<string, SpyPageLook>();
  const want = [...new Set(keys.filter((k) => k && k !== 'n:'))].slice(0, 500);
  if (!want.length) return out;
  const rows = await db.query(`SELECT page_key, pic, likes FROM spy_page WHERE page_key = ANY($1::text[]) AND (pic IS NOT NULL OR likes IS NOT NULL)`, [want]);
  // a picture is checked when it is kept (savePages, pagePhotos); the demo's are drawn in SVG (seeds/spy.ts)
  for (const r of rows) out.set(str(r.page_key), { pic: typeof r.pic === 'string' && r.pic.startsWith('data:image/') ? r.pic : null, likes: numOrNull(r.likes) });
  return out;
}
/** The `pages` of a list of ads: each of their pages once, by page key (a page Pilotix knows nothing of is left out). */
async function looksOf(ctx: Ctx, ads: { pageKey: string }[]): Promise<SpyPageLooks> {
  return Object.fromEntries(await pageLooks(ctx.db, ads.map((a) => a.pageKey)));
}

/**
 * « Toutes ses pubs »: the ads the extension just read on one Facebook page, as AI Spy shows them (copies of one creative
 * together, running ones first, newest first), each with where AI Spy already has it. Reads the shop's ads, writes nothing.
 */
export async function liveAds(ctx: Ctx, pageKey: string, raw: RawAd[]): Promise<SpyLiveAd[]> {
  const now = ctx.now();
  const groups = new Map<string, { a: RawAd; ids: string[]; copies: number; start: number | null; active: boolean; picture: string | null; video: string | null }>();
  for (const a of raw.slice(0, 120)) {
    if (a.pageId !== pageKey) continue; // another page's ad in the answer: never shown as his
    const k = groupKey(a);
    const g = groups.get(k);
    const start = a.startedAt ?? null;
    const picture = fbPictureUrl(a.mediaUrl);
    const video = fbVideoUrl(a.videoUrl);
    if (!g) {
      groups.set(k, { a, ids: [a.id], copies: a.copies ?? 1, start, active: a.active !== false, picture, video });
      continue;
    }
    if (!g.ids.includes(a.id)) {
      g.ids.push(a.id);
      g.copies += a.copies ?? 1;
    }
    if (start !== null && (g.start === null || start < g.start)) g.start = start;
    g.active = g.active || a.active !== false;
    g.picture = g.picture ?? picture;
    g.video = g.video ?? video;
  }
  // where AI Spy has them (by Facebook id): a row a person sorted first, then the newest
  const known = new Map<string, any>();
  const rows = await ctx.db.query(
    `SELECT a.gkey, a.ad_id, a.ad_ids, a.product_id, a.tag, a.relevant, a.same, p.name AS product
     FROM spy_ads a JOIN products p ON p.id = a.product_id
     WHERE a.page_id = $1 AND NOT a.own AND a.tag IS DISTINCT FROM '${MOVED}'
     ORDER BY (a.tag IS NOT NULL) DESC, a.last_seen DESC`,
    [pageKey],
  );
  for (const r of rows) for (const id of [str(r.ad_id), ...((r.ad_ids as string[] | null) ?? [])]) if (id && !known.has(id)) known.set(id, r);
  return [...groups.values()]
    .map(({ a, ids, copies, start, active, picture, video }) => {
      const pr = pricesIn(`${a.body ?? ''}\n${a.title ?? ''}`);
      const hit = ids.map((id) => known.get(id)).find(Boolean);
      return {
        id: ids[0],
        adIds: ids.slice(0, 60),
        copies: Math.max(copies, ids.length),
        active,
        startedAt: start ? new Date(start * 1000).toISOString() : null,
        days: start ? Math.max(0, Math.round((now - start * 1000) / DAY)) : 0,
        body: (a.body ?? '').slice(0, 6000),
        title: a.title ?? null,
        linkUrl: a.linkUrl ?? null,
        linkType: linkTypeOf(a.linkUrl, a.cta),
        platform: builderOf(a.linkUrl),
        cta: a.cta ?? null,
        platforms: a.platforms ?? [],
        isVideo: !!a.isVideo,
        picture,
        video,
        price: pr.price,
        oldPrice: pr.old,
        inSpy: hit ? { productId: num(hit.product_id), product: str(hit.product), gkey: str(hit.gkey), ...tagOf(hit) } : null,
      };
    })
    .sort((x, y) => Number(y.active) - Number(x.active) || (y.startedAt ?? '').localeCompare(x.startedAt ?? ''));
}

async function event(db: Db, kind: 'new_ad' | 'stopped' | 'price', page: string, productId: number, gkey: string, data: unknown) {
  await db.query(`INSERT INTO spy_events (kind, page_name, product_id, gkey, data) VALUES ($1, $2, $3, $4, $5)`, [kind, page, productId, gkey, JSON.stringify(data ?? {})]);
}

/** After a full search of a product: what was not seen again has stopped (Facebook drops stopped Algerian ads). */
async function finishSearch(ctx: Ctx, productId: number, since: string): Promise<{ stopped: number }> {
  const gone = await ctx.db.query(`UPDATE spy_ads SET active = false WHERE product_id = $1 AND active AND last_seen < $2 RETURNING gkey, page_id, page_name, tag`, [productId, since]);
  const followed = await followedKeys(ctx, productId);
  for (const g of gone) if (g.tag !== MOVED && followed.has(pageKeyOf(g))) await event(ctx.db, 'stopped', str(g.page_name), productId, str(g.gkey), {});
  await ctx.db.query(
    `INSERT INTO spy_watch (product_id, scanned_at) VALUES ($1, $2) ON CONFLICT (product_id) DO UPDATE SET scanned_at = EXCLUDED.scanned_at`,
    [productId, new Date(ctx.now()).toISOString()],
  );
  return { stopped: gone.length };
}

// ---------------------------------------------------------------- videos
/**
 * No more copies of the competitors' videos on the server (the owner, 1 Dec 2026, his choice 3 of 3: « no need to save it
 * on our server »): their videos play from Facebook's links while they work, and a competitor's profile clicked in AI
 * Spy reads all his ads again (fresh links). The scheduled job ('spy-videos') still runs and copies nothing; the copies
 * made before keep playing until the owner decides what to do with them. Before (to bring back: revert this change): the
 * ads of each product's competitors, the ads a person sorted or tagged and the ones saved (« Garder ») were copied while
 * Facebook's link worked, 3 tries per link, through ctx.server.spyVideo.
 */
async function keepVideos(_ctx: Ctx): Promise<{ kept: number; failed: number }> {
  return { kept: 0, failed: 0 };
}

// ---------------------------------------------------------------- Claude
/** Claude's answer through the same path as Dellal (the page's Claude in the preview, the Dellal key on the server). */
async function ask(ctx: Ctx, system: string, user: string, maxTokens: number): Promise<string | null> {
  const inPage = !ctx.server?.dellal && ctx.dellalAi ? ctx.dellalAi : null;
  const keyed = await aiKeyed(ctx);
  if (!inPage && !keyed) return null;
  const s = await dellalSettings(ctx.db);
  // Pilotix's key pays: Haiku, whatever the shop chose (about 20 × cheaper); the shop's own key: the shop's model
  const pilot = !inPage && (await pilotOn(ctx));
  const req: AiRequest = { model: pilot ? PILOT_CHEAP_MODEL : s.model, system, messages: [{ role: 'user', content: user }], tools: [], max_tokens: maxTokens, feature: 'spy', pilot };
  const res: AiResponse = inPage ? ((await inPage({ ...req, runTool: async () => ({}) })) as AiResponse) : ((await ctx.server!.dellal!('complete', req, ctx)) as AiResponse);
  return res.content
    .map((b) => (b.type === 'text' ? b.text : ''))
    .join('')
    .trim();
}
const aiOn = async (ctx: Ctx) => (!ctx.server?.dellal && !!ctx.dellalAi) || (await aiKeyed(ctx));

/** The first JSON value in a text (Claude sometimes wraps it in words or ``` fences). */
export function jsonIn<T>(text: string | null): T | null {
  if (!text) return null;
  const t = text.replace(/```(?:json)?/g, '');
  for (const [open, close] of [
    ['[', ']'],
    ['{', '}'],
  ] as const) {
    const a = t.indexOf(open);
    const b = t.lastIndexOf(close);
    if (a >= 0 && b > a) {
      try {
        return JSON.parse(t.slice(a, b + 1)) as T;
      } catch {
        /* try the other kind */
      }
    }
  }
  return null;
}

const ANALYST = `Tu es analyste de publicités e-commerce en Algérie (vente avec paiement à la livraison, prix en DA, textes en arabe, darija et français).
On te donne le produit d'une boutique et des pubs Facebook de concurrents trouvées par mot-clé.
Réponds UNIQUEMENT avec un tableau JSON, un objet par pub, dans le même ordre :
[{"id":"…","relevant":true|false,"same":true|false,"other":12|null,"hook":"…","angle":"…","offer":"…","keep":"…","weak":"…","price":12900|null}]
- relevant : la pub vend-elle ce type de produit ? (false si elle parle d'autre chose : autre produit, recrutement, catalogue sans rapport)
- same : même produit ou presque (même usage, même gamme) ; false si c'est un produit proche mais différent
- other : si la pub vend plutôt un AUTRE produit de la boutique (liste « Autres produits de la boutique »), son id ; sinon null
- hook (l'accroche), angle (l'argument principal), offer (prix, cadeau, livraison), keep (ce que la boutique peut reprendre), weak (le point faible) : une phrase courte en français simple, sans emoji
- price : le prix en DA lu dans la pub, sinon null
Ne parle jamais de dépenses publicitaires : Facebook ne les publie pas pour l'Algérie.`;

/** Claude reads the ads not read yet (relevance, same product or not, hook, angle, offer…), 10 at a time. */
async function analyze(ctx: Ctx, productId: number, max = 30): Promise<{ analyzed: number; demo: boolean }> {
  if (!(await aiOn(ctx))) return { analyzed: 0, demo: true };
  const p = await productRow(ctx.db, productId, ctx.now());
  const todo = await ctx.db.query(
    `SELECT gkey, page_name, body, title, cta, link_url, price, own FROM spy_ads WHERE product_id = $1 AND ai IS NULL AND relevant IS NOT FALSE ORDER BY copies DESC, started_at LIMIT $2`,
    [productId, max],
  );
  // the shop's other products: an ad may sell one of them (« Autre produit »)
  const others = (await ctx.db.query(`SELECT id, name FROM products WHERE id <> $1 AND active AND NOT is_service ORDER BY name LIMIT 80`, [productId])).map((r: any) => ({ id: num(r.id), nom: str(r.name) }));
  const otherIds = new Set(others.map((o: { id: number }) => o.id));
  let done = 0;
  for (let i = 0; i < todo.length; i += 10) {
    const batch = todo.slice(i, i + 10);
    const user = `Produit de la boutique : « ${p.name} », vendu ${p.price} DA.\nAutres produits de la boutique : ${JSON.stringify(others)}\n\nPubs :\n${JSON.stringify(
      batch.map((r: any) => ({ id: str(r.gkey), page: str(r.page_name), texte: `${str(r.title)}\n${str(r.body)}`.trim().slice(0, 900), bouton: r.cta, lien: r.link_url, prix_lu: numOrNull(r.price), notre_pub: !!r.own })),
    )}`;
    const out = jsonIn<any[]>(await ask(ctx, ANALYST, user, 2500));
    if (!Array.isArray(out)) continue;
    for (const o of out) {
      const g = batch.find((r: any) => str(r.gkey) === str(o?.id));
      if (!g) continue;
      const other = Number(o.other);
      const ai: SpyAi = {
        hook: str(o.hook).slice(0, 300),
        angle: str(o.angle).slice(0, 300),
        offer: str(o.offer).slice(0, 300),
        keep: str(o.keep).slice(0, 400),
        weak: str(o.weak).slice(0, 400),
        other: !g.own && otherIds.has(other) ? other : null,
      };
      const price = Number.isFinite(Number(o.price)) && Number(o.price) >= 300 ? Math.round(Number(o.price)) : null;
      // a person's tag stays as they put it
      await ctx.db.query(`UPDATE spy_ads SET ai = $3, relevant = CASE WHEN tag IS NULL THEN $4 ELSE relevant END, same = CASE WHEN tag IS NULL THEN $5 ELSE same END, price = COALESCE(price, $6) WHERE product_id = $1 AND gkey = $2`, [
        productId,
        str(g.gkey),
        JSON.stringify(ai),
        g.own ? true : o.relevant !== false,
        !!o.same,
        price,
      ]);
      done++;
    }
  }
  return { analyzed: done, demo: false };
}

const STRATEGIST = `Tu conseilles une boutique algérienne (paiement à la livraison) face à ses concurrents sur Facebook.
On te donne son produit (prix, coût d'achat, commandes) et les pubs des concurrents (jours en ligne, copies, prix, texte), et les siennes.
Réponds UNIQUEMENT avec un objet JSON :
{"summary":"…","hooks":[{"ar":"…","fr":"…"},{"ar":"…","fr":"…"},{"ar":"…","fr":"…"}],"offer":"…","page":"…"}
- summary : 2 à 3 phrases simples en français avec les vrais chiffres (qui pousse le plus, depuis combien de jours, à quel prix, la position de la boutique)
- hooks : 3 accroches de pub en darija algérienne (écriture arabe, mots algériens, pas de dialecte d'un autre pays), chacune avec son idée en français
- offer : conseil de prix et d'offre qui garde une marge au-dessus du coût d'achat
- page : un conseil pour la page de commande (formulaire, 69 wilayas, preuves, packs)
Jamais de dépenses publicitaires inventées : Facebook ne les publie pas pour l'Algérie.`;

/** Rule-based brief when no AI is set (numbers only). */
function plainBrief(p: SpyProductRow, ads: SpyAd[], now: number): SpyBrief {
  const comp = ads.filter((a) => !a.own);
  const pages = new Set(comp.map((a) => a.pageKey)).size;
  const top = comp[0];
  const prices = comp.filter((a) => a.same !== false && a.price).map((a) => a.price as number);
  const parts = [`${pages} concurrent(s) trouvé(s) pour « ${p.name} ».`];
  if (top) parts.push(`La pub la plus forte : ${top.pageName}, ${top.days} jours en ligne, ${top.copies} copie(s)${top.price ? `, ${top.price} DA` : ''}.`);
  if (prices.length) parts.push(`Prix vus : ${Math.min(...prices)} à ${Math.max(...prices)} DA ; vous : ${p.price} DA.`);
  return { summary: parts.join(' '), hooks: [], offer: '', page: '', at: new Date(now).toISOString(), demo: true };
}

async function makeBrief(ctx: Ctx, productId: number): Promise<SpyBrief> {
  const p = await productRow(ctx.db, productId, ctx.now());
  const ads = await productAds(ctx, productId);
  if (!(await aiOn(ctx)) || !ads.length) return plainBrief(p, ads, ctx.now());
  const list = ads.slice(0, 14).map((a) => ({
    page: a.pageName,
    nous: a.own,
    jours: a.days,
    copies: a.copies,
    prix: a.price,
    meme_produit: a.same,
    site: a.linkType === 'site' ? a.platform ?? 'site' : a.linkType,
    texte: a.body.slice(0, 400),
  }));
  const user = `Produit : « ${p.name} » — prix ${p.price} DA, coût d'achat ${p.cost} DA, ${p.orders30} commandes en 30 jours.\n\nPubs :\n${JSON.stringify(list)}`;
  const o = jsonIn<any>(await ask(ctx, STRATEGIST, user, 1600));
  if (!o || typeof o !== 'object') return plainBrief(p, ads, ctx.now());
  const hooks = Array.isArray(o.hooks) ? o.hooks.slice(0, 3).map((h: any) => ({ ar: str(h?.ar).slice(0, 240), fr: str(h?.fr).slice(0, 240) })) : [];
  return { summary: str(o.summary).slice(0, 900), hooks, offer: str(o.offer).slice(0, 500), page: str(o.page).slice(0, 500), at: new Date(ctx.now()).toISOString(), demo: false };
}

const KEYWORDER = `Tu prépares des recherches dans la bibliothèque publicitaire de Facebook (pays : Algérie) pour trouver les concurrents d'un produit.
Facebook ne traduit pas les mots-clés : il faut chaque langue. Réponds UNIQUEMENT avec un tableau JSON de 5 à 8 objets :
[{"q":"…","lang":"ar"|"darija"|"fr"|"en"|"price"}]
- les noms que les vendeurs algériens écrivent vraiment dans leurs pubs : arabe, darija (écriture arabe), français, parfois anglais
- courts (1 à 3 mots), sans emoji, sans taille ni couleur
- jamais une phrase de livraison seule (« الدفع عند الاستلام », « livraison 58 wilayas ») : elle trouverait tous les produits du pays
- "price" : le prix de la boutique écrit comme les vendeurs (ex. « 4950 دج »)`;

/** Keywords from the product name when no AI is set. */
function plainKeywords(p: SpyProductRow): SpyKeyword[] {
  const base = p.name
    .toLowerCase()
    .replace(/\b\d+\s*(p|pouces?|cm|ml|kg|g)\b/gi, ' ')
    .replace(/[^\p{L}\s]/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  const words = base.split(' ').filter((w) => w.length > 2);
  const list: SpyKeyword[] = [];
  if (base) list.push({ q: base.split(' ').slice(0, 3).join(' '), lang: 'fr', count: null, at: null });
  if (words.length > 1) list.push({ q: words[0], lang: 'fr', count: null, at: null });
  if (p.price) list.push({ q: `${p.price} دج`, lang: 'price', count: null, at: null });
  return list;
}

async function suggestKeywords(ctx: Ctx, productId: number): Promise<SpyKeyword[]> {
  const p = await productRow(ctx.db, productId, ctx.now());
  let list: SpyKeyword[] | null = null;
  if (await aiOn(ctx)) {
    const o = jsonIn<any[]>(await ask(ctx, KEYWORDER, `Produit : « ${p.name} » (référence ${p.sku}), prix ${p.price} DA.`, 600));
    if (Array.isArray(o)) {
      const langs = ['ar', 'darija', 'fr', 'en', 'price'] as const;
      list = o
        .map((k: any) => ({ q: str(k?.q).trim().slice(0, 60), lang: (langs as readonly string[]).includes(k?.lang) ? (k.lang as SpyKeyword['lang']) : 'fr', count: null, at: null }))
        .filter((k) => k.q.length >= 2)
        .slice(0, 8);
    }
  }
  if (!list?.length) list = plainKeywords(p);
  const seen = new Set<string>();
  list = list.filter((k) => !seen.has(k.q.toLowerCase()) && !!seen.add(k.q.toLowerCase()));
  await saveKeywords(ctx.db, productId, list);
  return list;
}

// ---------------------------------------------------------------- the server's sources
export interface SpySearchResult {
  count: number | null;
  ads: RawAd[];
}
/** Server-only (ServerHooks.spy): the paid sources, pictures and competitors' sites. Missing in the browser preview. */
export type SpyServer = {
  (action: 'search', args: { source: SpyPaidSource; key: string; query: string; country: string; max: number }, ctx: Ctx): Promise<SpySearchResult>;
  (action: 'media', args: { url: string }, ctx: Ctx): Promise<string | null>;
  (action: 'site', args: { url: string }, ctx: Ctx): Promise<SpySite>;
};
const spyOf = (ctx: Ctx) => ctx.server?.spy as unknown as SpyServer | undefined;

/** Downloads missing pictures and reads competitors' sites (prices, builder, form) for a product's new ads. */
async function enrich(ctx: Ctx, productId: number): Promise<void> {
  const spy = spyOf(ctx);
  if (!spy) return;
  const noMedia = await ctx.db.query(
    `SELECT gkey, media_url FROM spy_ads WHERE product_id = $1 AND media IS NULL AND media_url IS NOT NULL AND active AND tag IS DISTINCT FROM '${MOVED}' ORDER BY copies DESC LIMIT 40`,
    [productId],
  );
  for (const r of noMedia) {
    const m = await spy('media', { url: str(r.media_url) }, ctx).catch(() => null);
    if (m) await ctx.db.query(`UPDATE spy_ads SET media = $3 WHERE product_id = $1 AND gkey = $2`, [productId, str(r.gkey), m]);
  }
  // the pages' profile photos no search brought a copy of (the server's searches; an extension that did not make one),
  // or whose copy is a week old (a shop changes its photo), while Facebook's link still works
  await pagePhotos(ctx, spy);
  const sites = await ctx.db.query(
    `SELECT gkey, link_url FROM spy_ads WHERE product_id = $1 AND link_type = 'site' AND active AND tag IS DISTINCT FROM '${MOVED}' AND (site IS NULL OR (site->>'checkedAt')::timestamptz < $2) ORDER BY copies DESC LIMIT 15`,
    [productId, new Date(ctx.now() - 7 * DAY).toISOString()],
  );
  // one try per site and per round: a site whose protection wall turned the server away is not asked again for the
  // other ads of this round (and again only a week later, like every site): Pilotix never forces its way in
  const walled = new Map<string, SpySite>();
  for (const r of sites) {
    const h = host(str(r.link_url));
    const known = h ? walled.get(h) : undefined;
    const site = known ? { ...known, checkedAt: new Date(ctx.now()).toISOString() } : await spy('site', { url: str(r.link_url) }, ctx).catch(() => null);
    if (!site) continue;
    if (h && !site.ok && site.blocked === 'wall') walled.set(h, site);
    if (site.ok) {
      await ctx.db.query(`UPDATE spy_ads SET site = $3, platform = COALESCE($4, platform), price = COALESCE(price, $5), old_price = COALESCE(old_price, $6) WHERE product_id = $1 AND gkey = $2`, [
        productId,
        str(r.gkey),
        JSON.stringify({ ...site, blocked: null, readAt: site.checkedAt }),
        site.platform,
        site.price,
        site.oldPrice,
      ]);
      continue;
    }
    // not read this time: why and when; an earlier good reading (its price, its order form) stays, with its date
    await ctx.db.query(
      `UPDATE spy_ads SET site = CASE
         WHEN site IS NOT NULL AND (site->>'readAt' IS NOT NULL OR COALESCE((site->>'ok')::boolean, false))
           THEN site || jsonb_build_object('checkedAt', $4::text, 'ok', false, 'blocked', $5::text, 'readAt', COALESCE(site->>'readAt', site->>'checkedAt'))
         ELSE $3::jsonb END
       WHERE product_id = $1 AND gkey = $2`,
      [productId, str(r.gkey), JSON.stringify({ ...site, readAt: null }), site.checkedAt, site.blocked ?? 'down'],
    );
  }
}

/**
 * The server's copies of the pages' profile photos (enrich): at most 20 a round, newest pages first; a picture too big for
 * PAGE_PIC_MAX is left out, and after 3 failures in a row the round stops (Facebook does not answer: the next search tries).
 */
async function pagePhotos(ctx: Ctx, spy: SpyServer): Promise<void> {
  const now = ctx.now();
  const rows = await ctx.db.query(
    `SELECT page_key, pic_url, seen_at FROM spy_page WHERE pic_url IS NOT NULL AND (pic IS NULL OR pic_at < $1) AND seen_at > $2 ORDER BY seen_at DESC LIMIT 20`,
    [new Date(now - 7 * DAY).toISOString(), new Date(now - 5 * DAY).toISOString()],
  );
  let fails = 0;
  for (const r of rows) {
    if (fails >= 3) break;
    const url = str(r.pic_url);
    if (!linkFresh(url, Date.parse(iso(r.seen_at)), now)) continue;
    const pic = await spy('media', { url }, ctx).catch(() => null);
    if (!isPagePic(pic)) {
      fails++;
      continue;
    }
    fails = 0;
    await ctx.db.query(`UPDATE spy_page SET pic = $2, pic_at = $3 WHERE page_key = $1`, [str(r.page_key), pic, new Date(now).toISOString()]);
  }
}

/** A shop page as one key: its host without « www. » and its path without the last « / » (no query, no #). */
export function sitePageKey(u: string | null | undefined): string | null {
  if (!u) return null;
  try {
    const x = new URL(u);
    if (x.protocol !== 'https:' && x.protocol !== 'http:') return null;
    const h = x.hostname.replace(/^www\./, '').toLowerCase();
    return h ? `${h}${x.pathname.replace(/\/+$/, '')}` : null;
  } catch {
    return null;
  }
}

const PriceInput = z.number().int().min(100).max(10_000_000);
const SitePriceInput = z.object({
  via: z.enum(['hand', 'chrome']),
  // the ad on screen: the one to change (by hand), or the one to use when the page's address matches no ad (Chrome)
  productId: z.number().int().positive().optional(),
  gkey: z.string().min(1).max(200).optional(),
  // Chrome: the address of the page the person had open
  url: z.string().max(2000).optional(),
  // null: the price typed by hand is taken back (Chrome: the page shows no price in DA, only its text is read)
  price: PriceInput.nullable(),
  oldPrice: PriceInput.nullable().default(null),
  // Chrome (« Lire la page »): the text the page shows, for its offers, delivery and promises
  page: z.object({ text: z.string().max(8000) }).optional(),
});

const PAGE_READER = `Tu lis la page d'un produit sur le site d'une boutique algérienne concurrente (paiement à la livraison).
Réponds UNIQUEMENT avec un objet JSON :
{"offers":["…"],"delivery":400,"deliveryNote":"…","whyUs":["…"]}
- offers : les offres que la page montre (packs, 2 achetés = 1 offert, réduction, cadeau, livraison offerte…), 4 au plus, très courtes, en français
- delivery : le prix de la livraison en DA écrit sur la page (0 si elle est gratuite, null si la page ne le dit pas)
- deliveryNote : ce que la page dit de la livraison en quelques mots (délai, wilayas, bureau / stop desk), ou null
- whyUs : pourquoi acheter chez eux selon la page (garantie, qualité, paiement à la livraison, échange…), 4 au plus, très courts, en français
Rien d'inventé : seulement ce qui est écrit sur la page. Une liste vide quand la page ne dit rien.`;

const OFFER_WORDS = /(offre|promo|réduction|reduction|remise|solde|cadeau|offert|gratuit|pack|عرض|عروض|تخفيض|تخفيضات|هدية|مجانا|مجاني|مجانًا|بروموسيون|\d\s*\+\s*\d|-\s*\d{1,2}\s*%|\d{1,2}\s*%\s*(?:de\s+)?(?:réduction|remise|off))/i;
const WHY_WORDS = /(garantie|garanti|qualité|qualite|original|authentique|paiement à la livraison|payez à la livraison|à la réception|échange|echange|remboursement|satisfait|ضمان|مضمون|جودة|أصلي|اصلي|الدفع عند الاستلام|الدفع عند التسليم|الدفع بعد|استبدال|تبديل|إرجاع|ارجاع|استرجاع)/i;
const DELIVERY_WORDS = /(livraison|livré|livre|expédition|توصيل|التوصيل|الشحن|شحن)/i;
const FREE_WORDS = /(gratuite?|offerte?|free|مجاني|مجانا|مجانًا|بالمجان)/i;

/** The page's offers, delivery and promises by simple rules (no AI): the short lines that name them. */
export function pageRules(text: string): Omit<SpyPageRead, 'at' | 'ai'> {
  const lines = String(text ?? '')
    .split(/\n+/)
    .map((l) => l.replace(/\s+/g, ' ').trim())
    .filter((l) => l.length >= 3 && l.length <= 160);
  const pick = (re: RegExp, not?: RegExp) => [...new Set(lines.filter((l) => re.test(l) && !(not && not.test(l))))].slice(0, 4).map((l) => l.slice(0, 120));
  let delivery: number | null = null;
  let deliveryNote: string | null = null;
  for (const l of lines) {
    if (!DELIVERY_WORDS.test(l)) continue;
    if (FREE_WORDS.test(l)) {
      delivery = 0;
      deliveryNote = l.slice(0, 120);
      break;
    }
    const m = /(\d{3,4})\s*(?:دج|د\.ج|DZD|DA|Da|da)(?![a-zA-Z])/.exec(l);
    if (m && Number(m[1]) >= 100 && Number(m[1]) <= 3000) {
      delivery = Number(m[1]);
      deliveryNote = l.slice(0, 120);
      break;
    }
    deliveryNote ??= l.slice(0, 120);
  }
  return { offers: pick(OFFER_WORDS, DELIVERY_WORDS), delivery, deliveryNote, whyUs: pick(WHY_WORDS) };
}

const shortList = (v: unknown) =>
  (Array.isArray(v) ? v : [])
    .map((x) => str(x).replace(/\s+/g, ' ').trim())
    .filter(Boolean)
    .slice(0, 4)
    .map((x) => x.slice(0, 120));

/** « Lire la page »: Claude reads the page's offers, delivery and promises (Haiku when Pilotix pays); the rules without AI. */
async function readPage(ctx: Ctx, text: string, title: string | null): Promise<SpyPageRead> {
  const at = new Date(ctx.now()).toISOString();
  if (await aiOn(ctx)) {
    const out = jsonIn<any>(await ask(ctx, PAGE_READER, `${title ? `Titre : ${title}\n\n` : ''}Page :\n${text.slice(0, 8000)}`, 600).catch(() => null));
    if (out && typeof out === 'object' && !Array.isArray(out)) {
      const d = out.delivery === null || out.delivery === undefined || out.delivery === '' ? null : Number(out.delivery);
      return {
        at,
        offers: shortList(out.offers),
        delivery: d !== null && Number.isFinite(d) && d >= 0 && d <= 5000 ? Math.round(d) : null,
        deliveryNote: out.deliveryNote ? str(out.deliveryNote).slice(0, 120) : null,
        whyUs: shortList(out.whyUs),
        ai: true,
      };
    }
  }
  return { at, ...pageRules(text), ai: false };
}

/**
 * A competitor's price given by a person (the server could not read the site, or the person checked it): typed by
 * hand on an ad, or read by their own Chrome on the page they had open. It goes on every ad that sends to the same
 * page (other creatives, other products), and the server's later readings never overwrite it.
 */
async function sitePrice(ctx: Ctx, i: z.output<typeof SitePriceInput>): Promise<{ saved: number; read: SpyPageRead | null }> {
  const chosen =
    i.productId && i.gkey ? ((await ctx.db.query(`SELECT product_id, gkey, link_url FROM spy_ads WHERE product_id = $1 AND gkey = $2`, [i.productId, i.gkey]))[0] ?? null) : null;
  if (i.via === 'hand' && !chosen) throw notFound('Pub introuvable');
  const key = i.via === 'hand' ? sitePageKey(chosen.link_url) : sitePageKey(i.url);
  if (i.via === 'chrome' && !key) throw bad('Adresse de la page invalide');
  const text = i.via === 'chrome' ? (i.page?.text ?? '').trim() : '';
  if (i.via === 'chrome' && i.price === null && !text) throw bad('Prix manquant');
  let match: { product_id: unknown; gkey: unknown }[] = [];
  if (key) {
    const siteHost = key.split('/')[0];
    const rows = await ctx.db.query(`SELECT product_id, gkey, link_url FROM spy_ads WHERE link_type = 'site' AND NOT own AND link_url ILIKE $1`, [`%${siteHost}%`]);
    match = rows.filter((r: any) => sitePageKey(r.link_url) === key);
    // Chrome on another address of the same shop (a redirect, a short link): the ad on screen, when it is that shop's
    const chosenKey = sitePageKey(chosen?.link_url);
    if (!match.length && i.via === 'chrome' && chosenKey && chosenKey.split('/')[0] === siteHost) match = rows.filter((r: any) => sitePageKey(r.link_url) === chosenKey);
  }
  if (!match.length && i.via === 'hand') match = [chosen];
  const manual: SpyManualPrice | null =
    i.price === null ? null : { price: i.price, oldPrice: i.oldPrice !== null && i.oldPrice > i.price ? i.oldPrice : null, at: new Date(ctx.now()).toISOString(), via: i.via };
  // Chrome with no price in DA on the page: its price stays as it was, only what the page says is read
  if (i.via === 'hand' || manual) for (const m of match) await ctx.db.query(`UPDATE spy_ads SET manual = $3 WHERE product_id = $1 AND gkey = $2`, [m.product_id, m.gkey, manual ? JSON.stringify(manual) : null]);
  // what the page says (« Lire la page »): read once, only when it is the page of an ad here
  const read = text && match.length ? await readPage(ctx, text, null) : null;
  if (read) for (const m of match) await ctx.db.query(`UPDATE spy_ads SET page_read = $3 WHERE product_id = $1 AND gkey = $2`, [m.product_id, m.gkey, JSON.stringify(read)]);
  return { saved: match.length, read };
}

/** One keyword with the first tool that answers: Pilotix's backup takes over when its main tool fails. */
async function searchOne(spy: SpyServer, tools: Tool[], a: { query: string; max: number; country: SpyMarket }, ctx: Ctx): Promise<SpySearchResult & { tool: SpyPaidSource }> {
  let last: unknown = null;
  for (const t of tools) {
    try {
      return { ...(await spy('search', { source: t.tool, key: t.key, query: a.query, country: a.country, max: a.max }, ctx)), tool: t.tool };
    } catch (e) {
      last = e;
    }
  }
  throw last instanceof Error ? last : bad('Recherche indisponible');
}

export interface SpyPaidResult {
  keywords: number;
  found: number;
  added: number;
  stopped: number;
  analyzed: number;
  /** Pilotix's key: the shop's daily limit stopped the search before its last keyword (null: no limit here) */
  limited: boolean;
  /** ads left out: they plainly sell to another country than the shop's market */
  skipped: number;
  quota: { used: number; max: number } | null;
}

/**
 * Searches a product's keywords on the server (Pilotix's key, or a single shop's own key), stores the ads, then
 * pictures, sites and Claude. On Pilotix's key each keyword counts in the shop's daily limit: once it is reached the
 * search stops there, keeps what it found, and marks nothing « arrêtée » (the other keywords were not looked at).
 */
async function searchPaid(ctx: Ctx, productId: number): Promise<SpyPaidResult> {
  const s = await settingsHere(ctx);
  if (!isPaid(s.source)) throw bad('La source est l’extension Chrome : la recherche se fait depuis votre navigateur.');
  const spy = spyOf(ctx);
  if (!spy) throw bad('Recherche indisponible sur ce serveur');
  const tools = await toolsOf(ctx, s);
  if (!tools.length) throw bad(ctx.t ? 'La recherche Pilotix n’est pas encore prête : utilisez l’extension Chrome en attendant.' : 'Ajoutez la clé de la source dans AI Spy › Réglages.');
  const conf = ctx.t ? await spyPlatformConfig(ctx.t) : null;
  if (conf && !ctx.shop) throw bad('Recherche indisponible sur ce serveur');
  // one search on Pilotix's key, if today's limit allows it (a single shop's own key counts nothing)
  const take = async () => !conf || (await takeSpySearch(ctx.t!, ctx.shop!.id, conf.perShopDay, ctx.now()));
  let kws = await keywordsOf(ctx.db, productId);
  if (!kws.length) kws = await suggestKeywords(ctx, productId);
  const since = new Date(ctx.now()).toISOString();
  let found = 0;
  let added = 0;
  let skipped = 0;
  let limited = false;
  const done: SpyKeyword[] = [];
  for (const k of kws.slice(0, 10)) {
    if (!(await take())) {
      limited = true;
      break;
    }
    const r = await searchOne(spy, tools, { query: k.q, max: s.maxPerKeyword, country: s.market }, ctx);
    const ing = await ingestAds(ctx, productId, r.tool, k.q, r.ads);
    found += r.ads.length - ing.skipped;
    added += ing.added;
    skipped += ing.skipped;
    done.push({ ...k, count: r.count ?? r.ads.length, at: since });
  }
  const quota = conf && ctx.shop ? { used: (await spySearchesToday(ctx.t!, ctx.now(), ctx.shop.id)).searches, max: conf.perShopDay } : null;
  if (!done.length) return { keywords: 0, found: 0, added: 0, stopped: 0, analyzed: 0, limited, skipped, quota };
  // each searched keyword gets its new count; the others stay as they were, in their place
  await saveKeywords(ctx.db, productId, kws.map((k) => done.find((d) => d.q.toLowerCase() === k.q.toLowerCase()) ?? k));
  const fin = limited ? { stopped: 0 } : await finishSearch(ctx, productId, since);
  await enrich(ctx, productId);
  const an = await analyze(ctx, productId);
  await ctx.db.query(`UPDATE spy_watch SET brief = NULL WHERE product_id = $1`, [productId]);
  return { keywords: done.length, found, added, stopped: fin.stopped, analyzed: an.analyzed, limited, skipped, quota };
}

// ---------------------------------------------------------------- findings (all products)
async function findings(ctx: Ctx): Promise<SpyFinding[]> {
  const prods = await ctx.db.query(`SELECT DISTINCT product_id FROM spy_ads`);
  const out: SpyFinding[] = [];
  const rows: { p: SpyProductRow; ads: SpyAd[] }[] = [];
  for (const r of prods) {
    const p = await productRow(ctx.db, num(r.product_id), ctx.now());
    rows.push({ p, ads: await productAds(ctx, p.id) });
  }
  const comp = rows.flatMap(({ p, ads }) => ads.filter((a) => !a.own && a.active).map((a) => ({ p, a })));
  // a competitor pushing hard right now: many copies of one creative in a few weeks
  const scaling = comp.filter(({ a }) => a.copies >= 5 && a.days <= 30).sort((x, y) => y.a.copies - x.a.copies)[0];
  if (scaling) out.push({ kind: 'scaling', productId: scaling.p.id, product: scaling.p.name, gkey: scaling.a.gkey, page: scaling.a.pageName, copies: scaling.a.copies, days: scaling.a.days, price: scaling.a.price });
  const longest = comp.filter(({ a }) => a.days >= 60).sort((x, y) => y.a.days - x.a.days)[0];
  if (longest) out.push({ kind: 'longest', productId: longest.p.id, product: longest.p.name, gkey: longest.a.gkey, page: longest.a.pageName, days: longest.a.days });
  const own = rows.flatMap(({ p, ads }) => ads.filter((a) => a.own && a.active).map((a) => ({ p, a }))).sort((x, y) => y.a.copies - x.a.copies)[0];
  if (own) out.push({ kind: 'yourBest', productId: own.p.id, product: own.p.name, gkey: own.a.gkey, copies: own.a.copies, days: own.a.days, price: own.a.price });
  const cheaper = comp.filter(({ p, a }) => a.same === true && a.price && p.price && a.price < p.price * 0.85).sort((x, y) => (x.a.price as number) / x.p.price - (y.a.price as number) / y.p.price)[0];
  if (cheaper) out.push({ kind: 'cheaper', productId: cheaper.p.id, product: cheaper.p.name, gkey: cheaper.a.gkey, page: cheaper.a.pageName, price: cheaper.a.price as number, yours: cheaper.p.price });
  const noOwn = rows.filter(({ p, ads }) => p.orders30 > 0 && !ads.some((a) => a.own && a.active) && ads.some((a) => !a.own)).sort((x, y) => y.p.orders30 - x.p.orders30)[0];
  if (noOwn) out.push({ kind: 'noOwnAd', productId: noOwn.p.id, product: noOwn.p.name, orders: noOwn.p.orders30, competitors: new Set(noOwn.ads.filter((a) => !a.own).map((a) => a.pageKey)).size });
  // a new seller: several creatives started in the last 3 days
  const byPage = new Map<string, { p: SpyProductRow; a: SpyAd; n: number }>();
  for (const x of comp.filter(({ a }) => a.days <= 3)) {
    const k = `${x.p.id}|${x.a.pageKey}`;
    const v = byPage.get(k);
    byPage.set(k, v ? { ...v, n: v.n + 1 } : { ...x, n: 1 });
  }
  const fresh = [...byPage.values()].filter((v) => v.n >= 2).sort((x, y) => y.n - x.n)[0];
  if (fresh) out.push({ kind: 'newcomer', productId: fresh.p.id, product: fresh.p.name, gkey: fresh.a.gkey, page: fresh.a.pageName, creatives: fresh.n, days: fresh.a.days });
  return out;
}

// ---------------------------------------------------------------- daily scan (paid sources, server)
/** Algeria's hour now (UTC+1, no daylight saving). */
const dzHour = (now: number) => new Date(now + 3_600_000).getUTCHours();
const dzDay = (now: number) => new Date(now + 3_600_000).toISOString().slice(0, 10);

async function scan(ctx: Ctx): Promise<{ ran: boolean; why?: string; products?: number }> {
  const s = await settingsHere(ctx);
  if (!isPaid(s.source) || !s.dailyScan) return { ran: false, why: 'off' };
  if (!ctx.server?.spy || !(await toolsOf(ctx, s)).length) return { ran: false, why: 'no source' };
  const now = ctx.now();
  if (dzHour(now) < s.scanHour) return { ran: false, why: 'too early' };
  if ((await getRaw<string>(ctx.db, 'spy_last_scan', '')) === dzDay(now)) return { ran: false, why: 'done today' };
  await setRaw(ctx.db, 'spy_last_scan', dzDay(now));
  const list = await ctx.db.query(`SELECT product_id FROM spy_watch WHERE watch AND jsonb_array_length(keywords) > 0 ORDER BY scanned_at NULLS FIRST LIMIT 12`);
  let n = 0;
  for (const r of list) {
    try {
      const res = await searchPaid(ctx, num(r.product_id));
      if (res.keywords) n++;
      // Pilotix's key: today's searches are used up, the other products wait for tomorrow (searched first then)
      if (res.limited) break;
    } catch {
      /* one product's failure (no credits, a refused key) never stops the others */
    }
  }
  return { ran: true, products: n };
}

/**
 * One real search in Algeria with a tool and its key, nothing stored and counted for no shop (a single shop's settings
 * test, the control room's « Tester »). Without the server's sources (the preview) it says where the test happens.
 */
export async function spyTryKey(ctx: Ctx, tool: SpyPaidSource, key: string, query: string): Promise<{ ok: boolean; count: number; sample: { page: string; text: string }[]; message: string }> {
  const spy = spyOf(ctx);
  if (!spy) return { ok: false, count: 0, sample: [], message: 'Aperçu : le test se fait sur votre serveur Pilotix.' };
  const r = await spy('search', { source: tool, key, query, country: 'DZ', max: 10 }, ctx);
  return { ok: r.ads.length > 0, count: r.count ?? r.ads.length, sample: r.ads.slice(0, 3).map((a) => ({ page: a.pageName, text: (a.body ?? '').slice(0, 120) })), message: '' };
}

// ---------------------------------------------------------------- procedures
const id = z.number().int().positive();
const KeywordInput = z.object({ q: z.string().trim().min(ADS_LIMITS.spyKeywordMin).max(ADS_LIMITS.spyKeywordMax), lang: z.enum(['ar', 'darija', 'fr', 'en', 'price']) });
const SettingsInput = z.object({
  source: z.enum(SPY_SOURCES),
  dailyScan: z.boolean(),
  scanHour: z.number().int().min(0).max(23),
  ownPages: z.string().max(ADS_LIMITS.spyOwnPagesMax),
  maxPerKeyword: z.number().int().min(ADS_LIMITS.spyPerKeywordMin).max(ADS_LIMITS.spyPerKeywordMax).default(30),
  market: z.enum(SPY_MARKETS).default(SPY_MARKET_DEFAULT),
  /** a new key ('' = keep the stored one, null = remove it) */
  keys: z.object({ scrapecreators: z.string().max(400).nullish(), searchapi: z.string().max(400).nullish() }).default({}),
});

export const spyProcs = {
  /** The shop's products, best sellers first, with what AI Spy has on each. */
  'spy.products': proc(['marketer'], z.object({}), async (ctx) => {
    const rows = await ctx.db.query(
      `SELECT p.id, p.name, p.sku, p.price, p.cost, p.photo,
              (SELECT count(DISTINCT i.order_id) FROM order_items i JOIN orders o ON o.id = i.order_id WHERE i.product_id = p.id AND o.created_at >= $1) AS orders30,
              (SELECT count(*) FROM spy_ads a WHERE a.product_id = p.id AND a.relevant IS NOT FALSE AND NOT a.own) AS ads,
              (SELECT count(*) FROM spy_ads a WHERE a.product_id = p.id AND a.own AND a.active) AS own_ads,
              w.watch, w.scanned_at, w.niche
       FROM products p LEFT JOIN spy_watch w ON w.product_id = p.id
       WHERE p.active AND NOT p.is_service
       ORDER BY orders30 DESC, p.name LIMIT 300`,
      [new Date(ctx.now() - 30 * DAY).toISOString()],
    );
    return rows.map(toProductRow);
  }),

  /** Everything AI Spy shows for one product. */
  'spy.view': proc(['marketer'], z.object({ productId: id }), async (ctx, { productId }) => {
    const s = await settingsHere(ctx);
    const product = await productRow(ctx.db, productId, ctx.now());
    const w = (await ctx.db.query(`SELECT brief FROM spy_watch WHERE product_id = $1`, [productId]))[0];
    const events = await ctx.db.query(`SELECT id, at, kind, page_name, gkey, data FROM spy_events WHERE product_id = $1 ORDER BY at DESC LIMIT 20`, [productId]);
    const quota = await quotaOf(ctx);
    const ads = await productAds(ctx, productId);
    return {
      product,
      keywords: await keywordsOf(ctx.db, productId),
      ads,
      /** the profile photo and likes of the pages of these ads, each page once */
      pages: await looksOf(ctx, ads),
      brief: (w?.brief as SpyBrief | null) ?? null,
      events: events.map((e: any) => ({ id: num(e.id), at: iso(e.at), kind: str(e.kind) as 'new_ad' | 'stopped' | 'price', page: str(e.page_name), gkey: e.gkey ?? null, data: e.data ?? {} })),
      source: s.source,
      /** the country searched (the extension's search in the person's Chrome too) */
      market: s.market,
      /** the search can run: Pilotix's search is ready, or the shop's own key is there (the extension: always) */
      hasKey: s.source === 'pilotix' ? !!quota?.ready : isPaid(s.source) ? (await toolsOf(ctx, s)).length > 0 : true,
      /** Pilotix's key: this shop's searches today and its daily limit (null: no control room) */
      quota,
      ai: await aiOn(ctx),
      platform: !!ctx.t,
      demo: !ctx.server,
    };
  }),

  /** What the last scans found, all products together (shown at the top of AI Spy). */
  'spy.findings': proc(['marketer'], z.object({}), (ctx) => findings(ctx)),

  /** The ads marked « pas pertinente » (to bring one back). */
  'spy.hidden': proc(['marketer'], z.object({ productId: id }), async (ctx, { productId }) =>
    (await productAds(ctx, productId, { hidden: true })).filter((a) => a.relevant === false && a.tag !== 'nohave' && a.tag !== MOVED),
  ),

  /** A product's competitors (its own list, never another product's), and how many new ads wait in « Tous ». */
  'spy.comps': proc(['marketer'], z.object({ productId: id }), async (ctx, { productId }) => {
    await productRow(ctx.db, productId, ctx.now());
    return { comps: await compsOf(ctx, productId), tous: (await toSort(ctx, productId)).length };
  }),

  /** « Tous »: the ads of the shops that are not competitors of this product yet, still to sort (newest first). */
  'spy.tous': proc(['marketer'], z.object({ productId: id }), async (ctx, { productId }) => {
    await productRow(ctx.db, productId, ctx.now());
    const ads = await toSort(ctx, productId);
    return { ads, pages: await looksOf(ctx, ads) };
  }),

  /** The 4 buttons: Identique, Similaire, Autre produit (a product, or « On ne l'a pas »), Pas intéressé; many at once. */
  'spy.sort': proc(
    ['marketer'],
    z.object({ productId: id, gkeys: z.array(z.string().min(1).max(200)).min(1).max(200), as: z.enum(SPY_SORTS), toProductId: id.nullable().optional() }),
    (ctx, i) => sortAds(ctx, i),
  ),

  /** « Garder »: a person saves an ad for this product (or not any more). Its video is not copied (1 Dec 2026). */
  'spy.keep': proc(['marketer'], z.object({ productId: id, gkey: z.string().min(1).max(200), on: z.boolean() }), async (ctx, i) => {
    const r = await ctx.db.query(`UPDATE spy_ads SET kept_at = $3 WHERE product_id = $1 AND gkey = $2 AND NOT own RETURNING kept_at`, [
      i.productId,
      i.gkey,
      i.on ? new Date(ctx.now()).toISOString() : null,
    ]);
    if (!r.length) throw notFound('Pub introuvable');
    return { keptAt: isoOrNull(r[0].kept_at) };
  }),

  /** « Par concurrent »: the shops that are competitors of a product (or kept with « On ne l'a pas »), all products together. */
  'spy.shops': proc(['marketer'], z.object({}), async (ctx) => shopsList(ctx)),

  /** « Par concurrent »: all of one shop's ads, running and stopped, each with the product it is on and how it is sorted. */
  'spy.shop': proc(['marketer'], z.object({ pageKey: z.string().min(1).max(200) }), async (ctx, { pageKey }) => {
    const ads = await shopAds(ctx, pageKey);
    return { ads, pages: await looksOf(ctx, ads) };
  }),

  /**
   * « Toutes ses pubs » (1 Dec 2026): a competitor's ads the user's Chrome just read on his Facebook page (the extension),
   * shaped like AI Spy shows them, with where AI Spy has each one. Nothing is written: closing the panel forgets them.
   */
  'spy.shopLive': proc(['marketer'], z.object({ pageKey: z.string().regex(/^\d{5,30}$/), ads: z.array(RawAdSchema).max(120) }), async (ctx, i) => ({
    ads: await liveAds(ctx, i.pageKey, i.ads),
  })),

  /** « Retirer de ce produit »: the shop is no longer a competitor of this product; its ads go back to « Tous ». */
  'spy.compRemove': proc(['marketer'], z.object({ productId: id, pageKey: z.string().min(1).max(200) }), async (ctx, i) => {
    await removeComp(ctx, i.productId, i.pageKey);
    return { ok: true };
  }),

  /** A product's niche as the shop chooses it (null: Pilotix puts it in a niche from its name again). */
  'spy.niche': proc(['marketer'], z.object({ productId: id, niche: z.string().trim().min(1).max(ADS_LIMITS.spyNicheMax).nullable() }), async (ctx, i) => {
    await productRow(ctx.db, i.productId, ctx.now());
    await ctx.db.query(`INSERT INTO spy_watch (product_id, niche) VALUES ($1, $2) ON CONFLICT (product_id) DO UPDATE SET niche = EXCLUDED.niche`, [i.productId, i.niche]);
    return productRow(ctx.db, i.productId, ctx.now());
  }),

  'spy.keywords.save': proc(['marketer'], z.object({ productId: id, keywords: z.array(KeywordInput).max(ADS_LIMITS.spyKeywordsMax) }), async (ctx, i) => {
    const old = await keywordsOf(ctx.db, i.productId);
    const seen = new Set<string>();
    const list: SpyKeyword[] = i.keywords
      .filter((k) => !seen.has(k.q.toLowerCase()) && !!seen.add(k.q.toLowerCase()))
      .map((k) => old.find((o) => o.q.toLowerCase() === k.q.toLowerCase()) ?? { ...k, count: null, at: null });
    await saveKeywords(ctx.db, i.productId, list);
    return list;
  }),

  /** Keywords prepared by Claude (or from the product name without AI). */
  'spy.keywords.suggest': proc(['marketer'], z.object({ productId: id }), (ctx, { productId }) => suggestKeywords(ctx, productId)),

  /** Server search (Pilotix's key, or a single shop's own key): the product's keywords now. */
  'spy.search': proc(['marketer'], z.object({ productId: id }), async (ctx, { productId }) => {
    const r = await searchPaid(ctx, productId);
    if (r.limited && !r.keywords) throw bad(`Limite du jour atteinte (${r.quota?.max ?? 0} recherches par jour) : la recherche Pilotix reprend demain. L’extension Chrome, elle, n’a pas de limite.`);
    return r;
  }),

  /** Extension: the ads of one keyword, read by the user's Chrome in Facebook's Ad Library. */
  'spy.ingest': proc(['marketer'], z.object({ productId: id, keyword: z.string().trim().min(1).max(60), count: z.number().int().min(0).nullable(), ads: z.array(RawAdSchema).max(200) }), async (ctx, i) => {
    await productRow(ctx.db, i.productId, ctx.now());
    const r = await ingestAds(ctx, i.productId, 'extension', i.keyword, i.ads);
    const list = await keywordsOf(ctx.db, i.productId);
    const at = new Date(ctx.now()).toISOString();
    const k = list.find((x) => x.q.toLowerCase() === i.keyword.toLowerCase());
    await saveKeywords(ctx.db, i.productId, k ? list.map((x) => (x === k ? { ...x, count: i.count ?? i.ads.length, at } : x)) : [...list, { q: i.keyword, lang: 'fr', count: i.count ?? i.ads.length, at }]);
    return { added: r.added, updated: r.updated, skipped: r.skipped };
  }),

  /** Extension: the search of every keyword is over (what was not seen again has stopped; pictures, sites and Claude). */
  'spy.finish': proc(['marketer'], z.object({ productId: id, since: isoDateTime() }), async (ctx, i) => {
    const fin = await finishSearch(ctx, i.productId, i.since);
    await enrich(ctx, i.productId);
    await ctx.db.query(`UPDATE spy_watch SET brief = NULL WHERE product_id = $1`, [i.productId]);
    return fin;
  }),

  /** Claude reads the ads not read yet. */
  'spy.analyze': proc(['marketer'], z.object({ productId: id }), (ctx, { productId }) => analyze(ctx, productId)),

  /** « Comment battre la concurrence »: kept until the next search, unless asked again. */
  'spy.brief': proc(['marketer'], z.object({ productId: id, refresh: z.boolean().default(false) }), async (ctx, i) => {
    const w = (await ctx.db.query(`SELECT brief FROM spy_watch WHERE product_id = $1`, [i.productId]))[0];
    if (w?.brief && !i.refresh) return w.brief as SpyBrief;
    const b = await makeBrief(ctx, i.productId);
    await ctx.db.query(
      `INSERT INTO spy_watch (product_id, brief, brief_at) VALUES ($1, $2, $3) ON CONFLICT (product_id) DO UPDATE SET brief = EXCLUDED.brief, brief_at = EXCLUDED.brief_at`,
      [i.productId, JSON.stringify(b), b.at],
    );
    return b;
  }),

  /** « Pas pertinente » (or back): the ad leaves the list, the score and the brief. */
  'spy.hide': proc(['marketer'], z.object({ productId: id, gkey: z.string().max(200), hidden: z.boolean() }), async (ctx, i) => {
    // « Pas pertinente » is the tag « Pas le même »; brought back, the ad is in the list again with no tag of a person
    await ctx.db.query(`UPDATE spy_ads SET relevant = $3, tag = CASE WHEN $3 THEN NULL ELSE 'other' END, sorted_at = CASE WHEN $3 THEN NULL ELSE $4::timestamptz END WHERE product_id = $1 AND gkey = $2`, [
      i.productId,
      i.gkey,
      !i.hidden,
      new Date(ctx.now()).toISOString(),
    ]);
    await ctx.db.query(`UPDATE spy_watch SET brief = NULL WHERE product_id = $1`, [i.productId]);
    return { ok: true };
  }),

  // a competitor's price given by a person: typed by hand on an ad, or read by their Chrome (the extension's « Lire la
  // page », with the page's offers, delivery and promises)
  'spy.sitePrice': proc(['marketer'], SitePriceInput, (ctx, i) => sitePrice(ctx, i)),

  /** A person tags an ad (Identique, Ressemble, Pas le même, or one of the shop's own tags). */
  'spy.tag': proc(['marketer'], z.object({ productId: id, gkey: z.string().min(1).max(200), tag: z.string().min(1).max(40) }), async (ctx, i) => {
    await setTag(ctx, i.productId, i.gkey, i.tag);
    return { ok: true };
  }),

  /** The shop's own tags. */
  'spy.tags': proc(['marketer'], z.object({}), async (ctx) => ({ tags: await ownTags(ctx.db) })),

  /** AI Spy › Réglages › Mes tags: the list as written (12 at most); an ad whose tag is taken out gets the AI's again. */
  'spy.tagsSave': proc(['marketer'], z.object({ tags: z.array(z.object({ id: z.string().max(40).optional(), label: z.string().trim().min(1).max(ADS_LIMITS.spyTagMax) })).max(ADS_LIMITS.spyTagsMax) }), async (ctx, i) => {
    const before = await ownTags(ctx.db);
    const seen = new Set<string>();
    const tags: SpyOwnTag[] = [];
    for (const t of i.tags) {
      const key = t.label.toLowerCase();
      if (seen.has(key)) continue;
      seen.add(key);
      const id = t.id && before.some((b) => b.id === t.id) ? t.id : `t:${Date.now().toString(36)}${tags.length.toString(36)}`;
      tags.push({ id, label: t.label });
    }
    await setRaw(ctx.db, OWN_TAGS, tags, ctx.session.profile.id);
    const gone = before.filter((b) => !tags.some((t) => t.id === b.id)).map((b) => b.id);
    if (gone.length) await ctx.db.query(`UPDATE spy_ads SET tag = NULL WHERE tag = ANY($1)`, [gone]);
    return { tags };
  }),

  /**
   * Facebook's ad library with the Pilotix extension: for the ads on screen, the products to choose from, the shop's own
   * tags, the ads already in AI Spy (their product and tag) and the pages followed.
   */
  'spy.libraryInfo': proc(['marketer'], z.object({ adIds: z.array(z.string().min(3).max(40)).max(120) }), async (ctx, i) => {
    const products = (
      await ctx.db.query(
        `SELECT p.id, p.name, (SELECT count(DISTINCT it.order_id) FROM order_items it JOIN orders o ON o.id = it.order_id WHERE it.product_id = p.id AND o.created_at >= $1) AS n
         FROM products p WHERE p.active AND NOT p.is_service ORDER BY n DESC, p.name LIMIT 200`,
        [new Date(ctx.now() - 30 * DAY).toISOString()],
      )
    ).map((r: any) => ({ id: num(r.id), name: str(r.name) }));
    const rows = i.adIds.length
      ? await ctx.db.query(
          `SELECT a.product_id, a.gkey, a.ad_id, a.ad_ids, a.page_id, a.page_name, a.tag, a.relevant, a.same, p.name AS product FROM spy_ads a JOIN products p ON p.id = a.product_id
           WHERE (a.ad_ids && $1::text[] OR a.ad_id = ANY($1)) AND a.tag IS DISTINCT FROM '${MOVED}'`,
          [i.adIds],
        )
      : [];
    const ads: { adId: string; productId: number; product: string; gkey: string; pageKey: string; tag: string | null; tagBy: 'person' | 'ai' | null }[] = [];
    for (const r of rows)
      for (const adId of i.adIds.filter((x) => x === str(r.ad_id) || (Array.isArray(r.ad_ids) && r.ad_ids.includes(x))))
        ads.push({ adId, productId: num(r.product_id), product: str(r.product), gkey: str(r.gkey), pageKey: pageKeyOf(r), ...tagOf(r) });
    // the pages followed, by key (an ad kept here) and by name (an ad not kept yet: the library shows its page's name)
    await movedFollows(ctx);
    const followed = (await ctx.db.query(`SELECT page_key, page_name FROM spy_follow UNION SELECT page_key, page_name FROM spy_comp`)).map((r: any) => ({ key: str(r.page_key), name: str(r.page_name) }));
    return { products, tags: await ownTags(ctx.db), ads, followed };
  }),

  /**
   * One ad of Facebook's ad library kept in AI Spy from the library itself (the extension's buttons): for the product
   * chosen, with the person's tag (else the AI reads it now, when the shop has AI), and its page followed when asked.
   * With fromProductId (1 Dec 2026: the bar's product menu on an ad already kept): the ad changes product, as « Autre
   * produit » does in AI Spy: kept on the new one with the tag chosen, hidden on the old one (MOVED).
   */
  'spy.libraryAd': proc(
    ['marketer'],
    z.object({ productId: id, ad: RawAdSchema, tag: z.string().min(1).max(40).nullable().default(null), follow: z.boolean().optional(), fromProductId: id.nullable().optional() }),
    async (ctx, i) => {
      await productRow(ctx.db, i.productId, ctx.now());
      // the ad on the product it leaves, read before anything changes (none: it is simply kept on the new product)
      const from = i.fromProductId && i.fromProductId !== i.productId ? i.fromProductId : null;
      const old = from
        ? ((
            await ctx.db.query(
              `SELECT gkey, page_id, page_name FROM spy_ads WHERE product_id = $1 AND (ad_id = $2 OR ad_ids && ARRAY[$2]::text[]) AND NOT own AND tag IS DISTINCT FROM '${MOVED}' LIMIT 1`,
              [from, i.ad.id],
            )
          )[0] ?? null)
        : null;
      const r = await ingestAds(ctx, i.productId, 'library', null, [i.ad]);
      const gkey = r.gkeys[0];
      if (!gkey) throw bad('Pub illisible');
      const pageKey = i.ad.pageId || `n:${norm(i.ad.pageName)}`;
      // no longer followed first, so the tag given now stays
      if (i.follow === false) {
        await ctx.db.query(`DELETE FROM spy_follow WHERE page_key = $1`, [pageKey]);
        await removeComp(ctx, i.productId, pageKey);
      }
      if (i.tag) await setTag(ctx, i.productId, gkey, i.tag);
      else {
        // kept for this product from the library: an ad sent to another product before comes back to its « Tous »
        await ctx.db.query(`UPDATE spy_ads SET tag = NULL, relevant = NULL, same = NULL, sorted_at = NULL WHERE product_id = $1 AND gkey = $2 AND tag = '${MOVED}'`, [i.productId, gkey]);
        await analyze(ctx, i.productId, 5);
      }
      if (i.follow === true)
        await ctx.db.query(
          `INSERT INTO spy_follow (page_key, page_name, product_id, created_by) VALUES ($1, $2, $3, $4) ON CONFLICT (page_key) DO UPDATE SET page_name = EXCLUDED.page_name`,
          [pageKey, i.ad.pageName, i.productId, ctx.session.profile.id],
        );
      // a page followed from the library is a competitor of the product chosen there (each product its own list)
      if (i.follow === true) await addComp(ctx, i.productId, pageKey, i.ad.pageName, 'manual');
      if (from && old) await leaveProduct(ctx, from, i.productId, old);
      const row = (await ctx.db.query(`SELECT tag, relevant, same FROM spy_ads WHERE product_id = $1 AND gkey = $2`, [i.productId, gkey]))[0];
      return { gkey, pageKey, added: r.added > 0, ...tagOf(row ?? {}), followed: (await followedKeys(ctx, i.productId)).has(pageKey), moved: !!(from && old) };
    },
  ),

  /** Follow a competitor's page: alerts for its new ads, stopped ads and price changes. */
  'spy.follow': proc(['marketer'], z.object({ pageKey: z.string().min(1).max(200), pageName: z.string().max(200), productId: id.nullable(), on: z.boolean() }), async (ctx, i) => {
    if (i.productId && !(await ctx.db.query(`SELECT 1 FROM products WHERE id = $1`, [i.productId])).length) throw notFound('Produit introuvable');
    if (i.on) {
      await ctx.db.query(
        `INSERT INTO spy_follow (page_key, page_name, product_id, created_by) VALUES ($1, $2, $3, $4) ON CONFLICT (page_key) DO UPDATE SET page_name = EXCLUDED.page_name`,
        [i.pageKey, i.pageName, i.productId, ctx.session.profile.id],
      );
      // a competitor of that product only (each product its own list)
      if (i.productId) await addComp(ctx, i.productId, i.pageKey, i.pageName, 'manual');
    } else {
      await ctx.db.query(`DELETE FROM spy_follow WHERE page_key = $1`, [i.pageKey]);
      if (i.productId) await removeComp(ctx, i.productId, i.pageKey);
    }
    return { ok: true };
  }),

  'spy.followed': proc(['marketer'], z.object({ productId: id.optional() }), async (ctx, i) => {
    const rows = await ctx.db.query(
      `SELECT f.page_key, f.page_name, f.product_id, p.name AS product, (SELECT max(at) FROM spy_events e WHERE e.page_name = f.page_name) AS last_event
       FROM spy_follow f LEFT JOIN products p ON p.id = f.product_id ORDER BY f.created_at DESC`,
    );
    const active = new Map<string, number>();
    for (const a of await ctx.db.query(`SELECT page_id, page_name FROM spy_ads WHERE active AND NOT own AND relevant IS NOT FALSE`)) active.set(pageKeyOf(a), (active.get(pageKeyOf(a)) ?? 0) + 1);
    // one product's alerts (each product its own competitors), or all of them
    const events = await ctx.db.query(
      `SELECT e.id, e.at, e.kind, e.page_name, e.product_id, e.gkey, e.data, p.name AS product FROM spy_events e LEFT JOIN products p ON p.id = e.product_id
       ${i.productId ? 'WHERE e.product_id = $1' : ''} ORDER BY e.at DESC LIMIT 30`,
      i.productId ? [i.productId] : [],
    );
    return {
      pages: rows.map((r: any) => ({ pageKey: str(r.page_key), pageName: str(r.page_name), productId: numOrNull(r.product_id), product: r.product ?? null, activeAds: active.get(str(r.page_key)) ?? 0, lastEvent: isoOrNull(r.last_event) })),
      events: events.map((e: any) => ({
        id: num(e.id),
        at: iso(e.at),
        kind: str(e.kind) as 'new_ad' | 'stopped' | 'price',
        page: str(e.page_name),
        productId: numOrNull(e.product_id),
        product: e.product ?? null,
        gkey: e.gkey ?? null,
        data: (e.data ?? {}) as { price?: number; from?: number; to?: number },
      })),
    };
  }),

  'spy.settings.get': proc(['marketer'], z.object({}), async (ctx) => {
    const s = await settingsHere(ctx);
    return {
      settings: s,
      // Pilotix's server (and its preview): shops have no key of their own (Pilotix's, set in the control room)
      keys: onPilotix(ctx) ? { scrapecreators: false, searchapi: false } : { scrapecreators: !!(await spyKey(ctx.db, 'scrapecreators')), searchapi: !!(await spyKey(ctx.db, 'searchapi')) },
      /** Pilotix's key: ready or not, this shop's searches today and its daily limit (null: no control room) */
      pilotix: await quotaOf(ctx),
      ai: await aiOn(ctx),
      /** Pilotix's server or its preview: « Recherche Pilotix » or the extension, no key boxes */
      platform: onPilotix(ctx),
      lastScan: (await getRaw<string>(ctx.db, 'spy_last_scan', '')) || null,
      demo: !ctx.server,
    };
  }),

  'spy.settings.save': proc([], SettingsInput, async (ctx, i) => {
    const { keys, ...s } = i;
    // Pilotix's server (and its preview): Pilotix's key or the extension, a shop never brings a key (any key sent is ignored)
    if (onPilotix(ctx)) {
      await setRaw(ctx.db, 'spy', { ...s, source: s.source === 'extension' ? 'extension' : 'pilotix' }, ctx.session.profile.id);
      return { ok: true };
    }
    if (s.source === 'pilotix') throw bad('« Recherche Pilotix » n’existe que sur le serveur de Pilotix : choisissez l’extension ou une clé.');
    await setRaw(ctx.db, 'spy', s, ctx.session.profile.id);
    for (const k of ['scrapecreators', 'searchapi'] as const) {
      const v = keys[k];
      if (v === null) await setRaw(ctx.db, SPY_SECRETS[k], '', ctx.session.profile.id);
      else if (v && v.trim()) await setRaw(ctx.db, SPY_SECRETS[k], v.trim(), ctx.session.profile.id);
    }
    return { ok: true };
  }),

  /** One real search in Algeria with a single shop's own key (the stored one, or the one being typed). */
  'spy.settings.test': proc([], z.object({ source: z.enum(['scrapecreators', 'searchapi']), key: z.string().max(400).optional(), query: z.string().trim().min(2).max(60).default('poussette') }), async (ctx, i) => {
    if (onPilotix(ctx)) return { ok: false, count: 0, sample: [] as { page: string; text: string }[], message: 'La clé de recherche est celle de Pilotix (salle de contrôle) : rien à tester ici.' };
    const key = i.key?.trim() || (await spyKey(ctx.db, i.source));
    if (!key) throw bad('Ajoutez d’abord la clé.');
    return spyTryKey(ctx, i.source, key, i.query);
  }),

  /** Include a product in the daily scan (or not). */
  'spy.watch': proc(['marketer'], z.object({ productId: id, on: z.boolean() }), async (ctx, i) => {
    await ctx.db.query(`INSERT INTO spy_watch (product_id, watch) VALUES ($1, $2) ON CONFLICT (product_id) DO UPDATE SET watch = EXCLUDED.watch`, [i.productId, i.on]);
    return { ok: true };
  }),

  /** The daily scan (scheduled job, every hour: it runs once a day after the chosen hour). */
  'spy.scan': proc([], z.object({}), (ctx) => scan(ctx)),

  /** Copies of the videos of followed shops and tagged ads, while Facebook's links work (scheduled job). */
  'spy.videos': proc([], z.object({}), (ctx) => keepVideos(ctx)),
};
