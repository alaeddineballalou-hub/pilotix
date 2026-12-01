// AI Spy, one product at a time (30 Nov 2026): the niches Pilotix gives a product from its name, used by core (nicheOf,
// the rules that read a name) and by the page (each niche in the reader's language). A niche the shop writes itself is
// kept as written; « Autres » is last.
export const SPY_NICHES = ['Poussettes', 'Sommeil', 'Repas', 'Bain & soins', 'Portage & sorties', 'Sécurité', 'Vêtements', 'Éveil & jouets', 'Beauté', 'Cuisine & maison', 'Électronique', 'Autres'] as const;
export type SpyNiche = (typeof SPY_NICHES)[number];
/** a product whose name says nothing Pilotix knows */
export const SPY_NICHE_OTHER: SpyNiche = 'Autres';

/**
 * The market AI Spy looks at (owner, 1 Dec 2026: « only the Algerian market, skip the ads that do not target Algeria,
 * and we choose it in AI Spy »): Facebook's library is searched in that country, and an ad that plainly sells to another
 * country is left out. Algeria by default; the page names each country in the reader's language.
 */
export const SPY_MARKETS = ['DZ', 'MA', 'TN', 'EG', 'SA', 'AE', 'FR'] as const;
export type SpyMarket = (typeof SPY_MARKETS)[number];
export const SPY_MARKET_DEFAULT: SpyMarket = 'DZ';
export const isSpyMarket = (v: unknown): v is SpyMarket => typeof v === 'string' && (SPY_MARKETS as readonly string[]).includes(v);

/**
 * One ad as the extension hands it to the page, kept inside spy.ingest's limits (core's RawAdSchema): a field too long is
 * cut or dropped, so one odd field never makes the whole keyword refused. Every field of the extension's ad is passed on
 * (1 Dec 2026: the video's link and the page's likes and photo were left out here, so they never reached Pilotix).
 */
export interface SpyRawAdClean {
  id: string;
  collationId: string | null;
  copies: number | null;
  pageId: string | null;
  pageName: string;
  pageUrl: string | null;
  startedAt: number | null;
  active: boolean | null;
  platforms: string[] | null;
  body: string | null;
  title: string | null;
  linkUrl: string | null;
  cta: string | null;
  isVideo: boolean | null;
  mediaUrl: string | null;
  media: string | null;
  videoUrl: string | null;
  pageLikes: number | null;
  pagePicUrl: string | null;
  pagePic: string | null;
}
/** The longest picture of a page that is passed on (core: PAGE_PIC_MAX). */
export const SPY_PAGE_PIC_MAX = 40_000;

export function cleanRawAd(a: Record<string, unknown>): SpyRawAdClean | null {
  const cut = (s: unknown, max: number): string | null => (typeof s === 'string' ? s.slice(0, max) : null);
  const num = (x: unknown) => (typeof x === 'number' && isFinite(x) ? x : null);
  const id = String(a.id ?? '').trim();
  if (id.length < 3 || id.length > 40) return null;
  const copies = num(a.copies);
  const started = num(a.startedAt);
  const likes = num(a.pageLikes);
  return {
    id,
    collationId: cut(a.collationId, 40),
    copies: copies === null ? null : Math.max(1, Math.min(1000, Math.round(copies))),
    pageId: cut(a.pageId, 40),
    pageName: (typeof a.pageName === 'string' && a.pageName ? a.pageName : '—').slice(0, 200),
    pageUrl: cut(a.pageUrl, 500),
    startedAt: started === null ? null : Math.round(started),
    active: typeof a.active === 'boolean' ? a.active : null,
    platforms: Array.isArray(a.platforms) ? a.platforms.slice(0, 12).map((p) => String(p).slice(0, 40)) : null,
    body: cut(a.body, 6000),
    title: cut(a.title, 600),
    linkUrl: cut(a.linkUrl, 3000),
    cta: cut(a.cta, 100),
    isVideo: typeof a.isVideo === 'boolean' ? a.isVideo : null,
    mediaUrl: cut(a.mediaUrl, 4000),
    media: typeof a.media === 'string' && a.media.length <= 600_000 ? a.media : null,
    // a link longer than RawAdSchema allows is no link (a cut one would not play)
    videoUrl: typeof a.videoUrl === 'string' && a.videoUrl.length <= 4000 ? a.videoUrl : null,
    pageLikes: likes !== null && Number.isInteger(likes) && likes >= 1 && likes <= 2_000_000_000 ? likes : null,
    pagePicUrl: typeof a.pagePicUrl === 'string' && a.pagePicUrl.length <= 4000 ? a.pagePicUrl : null,
    pagePic: typeof a.pagePic === 'string' && a.pagePic.length <= SPY_PAGE_PIC_MAX ? a.pagePic : null,
  };
}
