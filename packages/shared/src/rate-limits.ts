// Rate limits (ledger S-04): how many requests one visitor may send before Pilotix stops doing what they ask. One place:
// change them here only. The server counts them in Redis (`apps/server/src/ratelimit.ts`), so every copy of the server
// shares the same counters and an update (a restart) does not start them again from zero; Redis away: counted in that
// copy's memory, as before.
//
// A visitor is an address (an IPv6 /64 block is one visitor: `core.ipNet`). A window starts at the visitor's first
// request and lasts `windowMs`; above `max` in it, the request is refused.

export interface RateLimit {
  /** requests allowed in one window */
  max: number;
  /** the window, ms, from the first request counted */
  windowMs: number;
}

const TEN_MIN = 10 * 60_000;

/**
 * The public doors of the landing pages, the website and the phones' notifications (`apps/server/src/api.ts`), per
 * address over 10 minutes. Above the limit the visitor gets the same answer as usual and nothing is done (a fraudster must not be able to tell). The numbers are the ones
 * live since the landing pages opened: no customer or office has been seen reaching them.
 */
export const LANDING_RATE_LIMITS = {
  /** an order from a page (`POST lp/:slug/order`) */
  order: { max: 30, windowMs: TEN_MIN },
  /** a booking from the website's Sessions block (`POST site/book`) */
  book: { max: 12, windowMs: TEN_MIN },
  /** Referral › Code promo: the page's « code » field checked (`POST lp/:slug/code`) */
  code: { max: 20, windowMs: TEN_MIN },
  /** « Offers on WhatsApp » ticked on the thank-you screen (`POST lp/:slug/optin`) */
  optin: { max: 30, windowMs: TEN_MIN },
  /** an unfinished form, the abandoned order (`POST lp/:slug/lead`) */
  lead: { max: 120, windowMs: TEN_MIN },
  /** a page seen, its counters (`POST lp/:slug/seen`) */
  seen: { max: 600, windowMs: TEN_MIN },
  /** a phone says a notification reached it (`POST push/ack/:code`) */
  ack: { max: 120, windowMs: TEN_MIN },
} as const satisfies Record<string, RateLimit>;

export type LandingRateKind = keyof typeof LANDING_RATE_LIMITS;

/**
 * The public pages, their pictures and the webhooks (S-04c), over 10 minutes. Above the limit the server answers 429
 * « Trop de requêtes » and does nothing else (`apps/server/src/ratelimit.ts › guardPublicDoors`).
 *
 * Starting numbers, far above normal use, to stop a flood, not a visitor: one page view is one page request and the
 * pictures Cloudflare does not already keep (they are cached a year). Customers on a mobile network often share one
 * address, so a page allows 2× the « page seen » door above. Tuned later from the counts per route of S-15b.
 */
export const DOOR_RATE_LIMITS = {
  /** a public page per address: a landing page, a shop's site or own domain, a short link, the legal / app / pro pages */
  page: { max: 1200, windowMs: TEN_MIN },
  /** a landing page's picture or video (`lp/hd|pp|icon|img|vid|spyvid|pic|dp|ph/…`) per address (a video asks in pieces) */
  picture: { max: 6000, windowMs: TEN_MIN },
  /**
   * a webhook (`hooks/…`: Meta, TikTok, couriers, SMS, stores, cron) per key — its address (the shop and the door, e.g.
   * one courier company) — and per sender address, so a stranger flooding a shop's webhook never blocks the real sender
   */
  webhook: { max: 6000, windowMs: TEN_MIN },
  /** and every webhook together per sender address, checked first: changing the address it calls never escapes the limit */
  webhookSender: { max: 20000, windowMs: TEN_MIN },
} as const satisfies Record<string, RateLimit>;

export type DoorRateKind = keyof typeof DOOR_RATE_LIMITS;

/**
 * The app's own actions per person (S-04e): every request a logged-in account of a shop sends (its screens, the
 * extension, the phone app, the shop's MCP connector), counted per account and shop over 10 minutes. Above the limit the
 * server answers 429 with a plain message (`apps/server/src/ratelimit.ts › TOO_MANY_ACTIONS`) and does nothing else; the
 * session stays open.
 *
 * Meant for a screen stuck in a loop, never for a person at work: 6000 in 10 minutes is 10 requests every second for
 * 10 minutes without a pause. A busy agent's screens ask every 15–60 s (all their refreshes together: well under 200
 * in 10 minutes), each click is one request, and a bulk action (ship, print, confirm a selection) is one request for
 * the whole selection; a loop on a screen sends far more (one each render: dozens a second). Starting number, to be
 * tuned from the counts per route of S-15b.
 */
export const USER_RATE_LIMITS = {
  actions: { max: 6000, windowMs: TEN_MIN },
} as const satisfies Record<string, RateLimit>;
