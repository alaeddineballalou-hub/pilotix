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
