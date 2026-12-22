// S-14a: an outside service that is down is not called for a while, instead of making everybody wait 25 s for nothing.
//
//   closed (normal) → FAILS calls in a row without an answer, inside WINDOW_MS → open: no call for OPEN_MS
//   open → after OPEN_MS, ONE call goes through (the test call), the others still stop
//   the test call answered → closed · not answered → open again for OPEN_MS
//
// « No answer »: a cut, a timeout, or a gateway saying the service behind it is away (502, 503, 504, Cloudflare's 52x).
// Any other answer, a refusal included, means the service is up: the count starts again. So one shop's bad key or one bad
// parcel never stops the calls of the others. A service half down (some calls answered) is never stopped.
//
// Kept in this process's memory: the website and the worker each find out alone (at most FAILS calls each). Nothing is
// saved: a restart starts closed. One entry per service having trouble, none for the others.

/** Starting numbers (ledger S-14), to tune from S-15's measures. The window is wider than the plan's 1 minute: calls made
 *  one after the other wait 25 s each, 5 of them take 2 minutes; « in a row » keeps it safe. `probeMs`: a test call still
 *  without an answer after this long no longer holds the others (S-14c: some of Meta's readings have no time limit). */
export const BREAKER = { fails: 5, windowMs: 150_000, openMs: 120_000, probeMs: 60_000 };
/** The clock (tests move it forward). */
export const breakerClock = { now: () => Date.now() };

type State = { fails: number[]; openUntil: number; probe: symbol | null; probeAt: number; seen: number };
const states = new Map<string, State>();
/** a shop can type its own addresses: the entries nobody failed on for this long are dropped */
const FORGET_MS = 3600_000;

/** S-14b: what the Doctor is told: `open` the calls stop, `again` the test call failed too, `closed` it answers again. */
export interface BreakerEvent {
  service: string;
  kind: 'open' | 'again' | 'closed';
  at: number;
  /** when the next try is (null: closed) */
  until: number | null;
}
let listener: ((e: BreakerEvent) => void) | null = null;
/** S-14b: one listener per process (the server's Doctor). */
export const onBreaker = (f: ((e: BreakerEvent) => void) | null) => void (listener = f);
function tell(service: string, kind: BreakerEvent['kind'], until: number | null) {
  try {
    listener?.({ service, kind, at: breakerClock.now(), until });
  } catch {
    /* the Doctor never breaks a courier call */
  }
}

/** The gateway's own « the service behind me is away ». A plain 500 is an answer (often one bad request). */
export const awayStatus = (status: number) => [502, 503, 504, 520, 521, 522, 523, 524, 530].includes(status);

/** What the network itself says when the service is not there. Anything else thrown (a key with a letter HTTP refuses, a
 *  wrong address…) comes from this side, before the service was asked: one shop's mistake must never stop the others. */
const NETWORK = new Set(['ECONNREFUSED', 'ECONNRESET', 'ECONNABORTED', 'ETIMEDOUT', 'EHOSTUNREACH', 'EHOSTDOWN', 'ENETUNREACH', 'ENETDOWN', 'ENOTFOUND', 'EAI_AGAIN', 'EPIPE', 'UND_ERR_CONNECT_TIMEOUT', 'UND_ERR_HEADERS_TIMEOUT', 'UND_ERR_BODY_TIMEOUT', 'UND_ERR_SOCKET']);
export function noAnswer(e: unknown): boolean {
  const x = e as { name?: string; code?: unknown; cause?: { name?: string; code?: unknown } } | null;
  return ['TimeoutError', 'AbortError'].includes(String(x?.name)) || [x?.code, x?.cause?.code].some((c) => NETWORK.has(String(c)));
}

/** One call allowed through: say how it ended, once (`release`: the call was not made after all). */
export interface BreakerPass {
  ok(): void;
  fail(): void;
  release(): void;
}
/** Not allowed: when the next try is (null: the test call is on its way now). */
export interface BreakerStop {
  stopped: true;
  retryAt: number | null;
}

/** Before a call to `service` (its host): a pass, or a stop when it is known to be down. */
export function breakerAsk(service: string): BreakerPass | BreakerStop {
  const now = breakerClock.now();
  const s = states.get(service);
  let mine: symbol | null = null;
  if (s?.openUntil) {
    if (now < s.openUntil) return { stopped: true, retryAt: s.openUntil };
    if (s.probe && now - s.probeAt < BREAKER.probeMs) return { stopped: true, retryAt: null };
    mine = s.probe = Symbol(service);
    s.probeAt = now;
  }
  let told = false;
  const once = (f: () => void) => () => {
    if (told) return;
    told = true;
    f();
  };
  return {
    ok: once(() => {
      const was = states.get(service)?.openUntil;
      states.delete(service);
      if (!was) return;
      console.warn(`[breaker] ${service} answers again: calls go on`);
      tell(service, 'closed', null);
    }),
    fail: once(() => failed(service, mine)),
    release: once(() => {
      const x = states.get(service);
      if (mine && x?.probe === mine) x.probe = null;
    }),
  };
}

function failed(service: string, probe: symbol | null) {
  const now = breakerClock.now();
  let s = states.get(service);
  if (!s) {
    for (const [k, v] of states) if (now - v.seen > FORGET_MS) states.delete(k);
    states.set(service, (s = { fails: [], openUntil: 0, probe: null, probeAt: 0, seen: now }));
  }
  s.seen = now;
  if (s.openUntil) {
    // only the test call decides here: a call that left before the stop says nothing new
    if (!probe || s.probe !== probe) return;
    s.probe = null;
    s.openUntil = now + BREAKER.openMs;
    tell(service, 'again', s.openUntil);
    return;
  }
  s.fails = [...s.fails.filter((t) => now - t < BREAKER.windowMs), now];
  if (s.fails.length < BREAKER.fails) return;
  s.fails = [];
  s.openUntil = now + BREAKER.openMs;
  console.warn(`[breaker] ${service} did not answer ${BREAKER.fails} times in a row: no call for ${BREAKER.openMs / 1000} s`);
  tell(service, 'open', s.openUntil);
}

/** « ZR ne répond pas, nouvel essai à 14:32 » (Algeria time). */
export function breakerWords(who: string, stop: BreakerStop, says = 'ne répond pas'): string {
  if (stop.retryAt === null) return `${who} ${says}, nouvel essai en cours`;
  // rounded up: at the minute said, the try is really allowed
  const at = new Date(Math.ceil(stop.retryAt / 60_000) * 60_000);
  return `${who} ${says}, nouvel essai à ${at.toLocaleTimeString('fr-FR', { timeZone: 'Africa/Algiers', hour: '2-digit', minute: '2-digit' })}`;
}

/** The same error, the time of the next try left aside: a parcel tried again while the company is down is not a new refusal
 *  in the order's history. */
export const sameError = (a: unknown, b: unknown) => {
  const cut = (s: unknown) => String(s ?? '').replace(/(ne répond pas), nouvel essai .*$/, '$1');
  return cut(a) === cut(b);
};

/** Tests only: every service closed again. */
export function resetBreakers(): void {
  states.clear();
}
