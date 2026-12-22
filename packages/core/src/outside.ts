// S-14c: the calls to Meta (Graph, WhatsApp), TikTok, the SMS gateway, Google Sheets and Backblaze ask the breaker first
// (breaker.ts, the couriers' own: S-14a). Down: the call is not made and says so at once, instead of waiting 15 to 30 s.
import { awayStatus, breakerAsk, breakerWords, noAnswer } from './breaker';
import { AppError } from './rpc';

/**
 * The service is known to be down: it was NOT asked, so nothing was sent and sending again later can never make two. Its
 * words keep « injoignable », like a cut: whoever waits on a cut (the ads, the landing events…) waits on this too.
 */
export class ServiceDown extends AppError {
  readonly notAsked = true;
  constructor(message: string) {
    super('bad_request', message);
  }
}
export const notAsked = (e: unknown): boolean => (e as { notAsked?: unknown } | null)?.notAsked === true;
/** In a `catch` around `askOutside`: the stop as it is, else the caller's own words. */
export const orDown = (e: unknown, other: Error): Error => (e instanceof ServiceDown ? e : other);

/**
 * The name a call is counted under: its host, and at Meta what it is for. A slow reading of the ads or of old chats must
 * never hold a customer's message or a sale's event, so those are counted apart.
 */
export function serviceOf(url: string, who = ''): string {
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    return url;
  }
  const host = u.host.toLowerCase();
  if (!/^graph\.(facebook|instagram)\.com$/.test(host)) return host;
  if (who === 'WhatsApp') return `${host}:whatsapp`;
  if (/\/messages$/.test(u.pathname)) return `${host}:messages`;
  if (/\/events$/.test(u.pathname)) return `${host}:events`;
  // (old chats read again: big inboxes time out by themselves)
  if (/\/conversations$/.test(u.pathname)) return `${host}:chats`;
  return host;
}

/**
 * One call to an outside service. Throws ServiceDown when it is stopped; else the call's own answer or error, counted.
 * `always`: made even while stopped, for what nothing sends again later (a reply in a chat, a lead read from its webhook).
 */
export async function askOutside(who: string, url: string, call: () => Promise<Response>, o: { always?: boolean } = {}): Promise<Response> {
  const asked = breakerAsk(serviceOf(url, who));
  if ('stopped' in asked && !o.always) throw new ServiceDown(`${breakerWords(who, asked, 'injoignable')}.`);
  const pass = 'stopped' in asked ? null : asked;
  let res: Response;
  try {
    res = await call();
  } catch (e) {
    // (an address Pilotix itself refuses, a key HTTP cannot carry: says nothing of the service)
    if (!(e instanceof AppError) && noAnswer(e)) pass?.fail();
    else pass?.release();
    throw e;
  }
  if (awayStatus(res.status)) pass?.fail();
  else pass?.ok();
  return res;
}
