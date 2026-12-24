// Higgsfield's API (docs.higgsfield.ai), server only: Studio photo › Atelier's pictures and 4-second videos. A request is
// sent to a model's path (POST https://api.higgsfield.ai/<model>), then its status is read until it ends; the result is
// downloaded at once and the request deleted on Higgsfield (they show children: they stay nowhere else than in Pilotix).
// Its reference pictures are public addresses: a stored photo's link (the bucket's, good for ten minutes), or a picture
// the team gave, put on Higgsfield's own storage first (POST /files/generate-upload-url, then PUT). Requests that end
// « failed » or « nsfw » are not charged by Higgsfield (docs › Billing and retention).
// A picture comes back within the same call (a few seconds), all of it within 80 seconds (Cloudflare cuts a call at
// about 100: past that the page would show an error while the picture was made and paid; the auditor, 24 Dec 2026);
// a picture not made in time is asked no more (its request deleted there) and its credits come back. A video takes a
// minute or two: it is asked once (higgsfieldVideoStart: its request's id is kept by the shop) and its status read again
// on each of the page's checks (higgsfieldVideoCheck), so no call waits longer than a few seconds behind Cloudflare.
// Results are read only from Higgsfield's own addresses (its domain, its CloudFront storage), with a size limit.
const BASE = 'https://api.higgsfield.ai';
const TERMINAL = new Set(['completed', 'failed', 'nsfw', 'canceled']);

export type HiggsKey = { id: string; secret: string };
/** A reference picture: a public address, or bytes to put on Higgsfield first. */
export type HiggsRef = { url: string } | { mime: 'image/jpeg' | 'image/png' | 'image/webp'; data: string };
export type HiggsImageArgs = {
  /** the model's path, e.g. « xai/grok-imagine-image-2.0 » */
  model: string;
  prompt: string;
  refs: HiggsRef[];
  /** Grok Image 2.0 has no 4:5: 3:4, then the server crops it */
  aspect: string;
  resolution?: '1k' | '2k';
};
export type HiggsFail = { ok: false; error: string; code: 'off' | 'refused' | 'failed' | 'timeout' | 'http' };
export type HiggsResult = { ok: true; bytes: Uint8Array; mime: string; requestId: string } | HiggsFail;
export type HiggsVideoArgs = {
  /** the model's path, e.g. « bytedance/seedance-2.5/image-to-video » */
  model: string;
  prompt: string;
  /** the first frame: the Atelier's picture */
  image: HiggsRef;
  seconds: number;
  /** the AI's sound (the owner, 22 Dec 2026: « AI sound ») */
  audio: boolean;
};
export type HiggsVideoCheck = { ok: true; status: 'making' } | { ok: true; status: 'done'; bytes: Uint8Array; mime: string } | HiggsFail;

type Fetch = typeof fetch;
type Opt = { fetch?: Fetch; pollMs?: number; maxMs?: number };
/** a picture's whole call, from the first upload to the last byte (under Cloudflare's ~100 s) */
const IMAGE_MS = 80_000;
/** a picture is a few hundred kilobytes: more is not a picture Pilotix asked for */
const MAX_IMAGE = 30 * 1024 * 1024;
/** Higgsfield's own addresses for results (its domain, and the CloudFront storage it hands out) */
const RESULT_HOST = /(^|\.)higgsfield\.ai$|\.cloudfront\.net$/i;
const hostOf = (u: string) => {
  try {
    const x = new URL(u);
    return x.protocol === 'https:' ? x.hostname : '';
  } catch {
    return '';
  }
};
/** the time left before `until`, for one call (at least a second, at most `ms`) */
const within = (until: number, ms: number) => AbortSignal.timeout(Math.max(1000, Math.min(ms, until - Date.now())));
const MODEL_RE = /^[a-z0-9][a-z0-9._-]*(\/[a-z0-9][a-z0-9._-]*){1,4}$/i;
const REQUEST_RE = /^[A-Za-z0-9._-]{4,120}$/;
/** a 4-second video is a few megabytes: more is not a video Pilotix asked for */
const MAX_VIDEO = 60 * 1024 * 1024;
const sleep = (ms: number) => new Promise((ok) => setTimeout(ok, ms));
const NO_KEY: HiggsFail = { ok: false, code: 'off', error: 'Pas de clé Higgsfield (salle de contrôle › Pilot AI › Les IA).' };

/** The body Grok Image 2.0 reads (docs › Grok Image 2.0 › Generate and edit): up to 10 references, in order. */
export function higgsBody(prompt: string, urls: string[], aspect: string, resolution: '1k' | '2k') {
  return { prompt: prompt.slice(0, 8000), image_urls: urls.slice(0, 10), aspect_ratio: aspect, resolution, quality: 'medium' };
}

/**
 * The body an image-to-video model reads, from its own page on docs.higgsfield.ai: Seedance (image_url, prompt, duration
 * 4–30, resolution, bitrate_mode, generate_audio; nothing else is accepted), Kling 3.0 (image_url, prompt, duration 3–15,
 * sound « on » / « off »), and the plain three for another model the control room picks. The framing follows the picture.
 */
export function higgsVideoBody(model: string, prompt: string, imageUrl: string, seconds: number, audio: boolean) {
  const base = { image_url: imageUrl, prompt: prompt.slice(0, 2400), duration: Math.round(seconds) };
  if (/^bytedance\/seedance/i.test(model)) return { ...base, resolution: '720p', bitrate_mode: 'standard', generate_audio: audio };
  if (/^kling-video\//i.test(model)) return { ...base, sound: audio ? 'on' : 'off' };
  return base;
}

const json = async (res: Response) => (await res.json().catch(() => ({}))) as any;
const failed = (res: Response, d: any, what: string): HiggsFail => ({
  ok: false,
  code: res.status === 401 || res.status === 403 ? 'off' : 'http',
  error: `Higgsfield (${what}) : ${String(d?.detail ?? d?.error ?? d?.message ?? res.statusText ?? res.status).slice(0, 200)}`,
});
/** A result's bytes, from Higgsfield's own addresses only, read up to `max` bytes (no more is kept in memory). */
async function result(f: Fetch, url: string, max: number, signal: AbortSignal, what: string): Promise<{ ok: true; bytes: Uint8Array; mime: string } | HiggsFail> {
  if (!RESULT_HOST.test(hostOf(url))) return { ok: false, code: 'failed', error: `Higgsfield a rendu une adresse inconnue (${hostOf(url) || 'illisible'}).` };
  const res = await f(url, { signal });
  if (!res.ok) return { ok: false, code: 'http', error: `Higgsfield (${what}) : ${res.status}` };
  // a redirect must end on Higgsfield's side too
  if (res.url && !RESULT_HOST.test(hostOf(res.url))) return { ok: false, code: 'failed', error: `Higgsfield a rendu une adresse inconnue (${hostOf(res.url) || 'illisible'}).` };
  const said = Number(res.headers.get('content-length') ?? 0);
  if (said > max) return { ok: false, code: 'failed', error: `Higgsfield a rendu un fichier trop lourd (${what}).` };
  const parts: Uint8Array[] = [];
  let n = 0;
  const reader = res.body?.getReader();
  if (!reader) {
    const all = new Uint8Array(await res.arrayBuffer());
    if (all.length > max) return { ok: false, code: 'failed', error: `Higgsfield a rendu un fichier trop lourd (${what}).` };
    return { ok: true, bytes: all, mime: res.headers.get('content-type') ?? '' };
  }
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    n += value.length;
    if (n > max) {
      await reader.cancel().catch(() => undefined);
      return { ok: false, code: 'failed', error: `Higgsfield a rendu un fichier trop lourd (${what}).` };
    }
    parts.push(value);
  }
  const bytes = new Uint8Array(n);
  let at = 0;
  for (const p of parts) {
    bytes.set(p, at);
    at += p.length;
  }
  return { ok: true, bytes, mime: res.headers.get('content-type') ?? '' };
}

const lost = (e: any): HiggsFail => {
  const late = ['TimeoutError', 'AbortError'].includes(e?.name);
  return { ok: false, code: late ? 'timeout' : 'http', error: late ? 'Higgsfield ne répond pas à temps. Réessayez.' : 'Higgsfield injoignable. Réessayez plus tard.' };
};

/** The references as public addresses: an address as it is; bytes go to Higgsfield's storage first. */
async function publicUrls(f: Fetch, auth: Record<string, string>, refs: HiggsRef[], until = Number.POSITIVE_INFINITY): Promise<{ ok: true; urls: string[] } | HiggsFail> {
  const urls: string[] = [];
  for (const r of refs.slice(0, 10)) {
    if ('url' in r) {
      urls.push(r.url);
      continue;
    }
    const res = await f(`${BASE}/files/generate-upload-url`, { method: 'POST', headers: { ...auth, 'Content-Type': 'application/json' }, body: JSON.stringify({ content_type: r.mime }), signal: within(until, 30_000) });
    const d = await json(res);
    if (!res.ok || !d?.upload_url || !d?.public_url) return failed(res, d, 'envoi de la photo');
    // the storage's own headers, never Higgsfield's key (docs › File uploads)
    const headers: Record<string, string> = { 'Content-Type': r.mime, ...(d.upload_headers && typeof d.upload_headers === 'object' ? d.upload_headers : {}) };
    const put = await f(String(d.upload_url), { method: 'PUT', headers, body: Buffer.from(r.data, 'base64'), signal: within(until, 60_000) });
    if (!put.ok) return { ok: false, code: 'http', error: `Higgsfield (envoi de la photo) : ${put.status}` };
    urls.push(String(d.public_url));
  }
  return { ok: true, urls };
}

/** One request sent: its id, or why not. */
async function submit(f: Fetch, auth: Record<string, string>, model: string, body: unknown, until = Number.POSITIVE_INFINITY): Promise<{ ok: true; requestId: string; statusUrl: string; sent: any } | HiggsFail> {
  const res = await f(`${BASE}/${model}`, {
    method: 'POST',
    headers: { ...auth, 'Content-Type': 'application/json', Accept: 'application/json' },
    body: JSON.stringify(body),
    signal: within(until, 30_000),
  });
  const sent = await json(res);
  if (!res.ok || !sent?.request_id) return failed(res, sent, 'demande');
  const requestId = String(sent.request_id);
  const statusUrl = typeof sent.status_url === 'string' && sent.status_url.startsWith(`${BASE}/`) ? sent.status_url : statusOf(requestId);
  return { ok: true, requestId, statusUrl, sent };
}
const statusOf = (requestId: string) => `${BASE}/requests/${encodeURIComponent(requestId)}/status`;
const forget = (f: Fetch, auth: Record<string, string>, requestId: string) =>
  f(`${BASE}/requests/${encodeURIComponent(requestId)}`, { method: 'DELETE', headers: auth, signal: AbortSignal.timeout(15_000) }).catch(() => undefined);

/** One picture from Higgsfield, all within IMAGE_MS (`maxMs`, `pollMs` and `fetch` are for the tests). */
export async function higgsfieldImage(key: HiggsKey | null, a: HiggsImageArgs, opt: Opt = {}): Promise<HiggsResult> {
  if (!key) return NO_KEY;
  if (!MODEL_RE.test(a.model)) return { ok: false, code: 'http', error: `Modèle Higgsfield invalide : ${a.model.slice(0, 60)}` };
  const f = opt.fetch ?? fetch;
  const auth = { Authorization: `Key ${key.id}:${key.secret}` };
  const until = Date.now() + (opt.maxMs ?? IMAGE_MS);
  let asked: string | null = null;
  // a request that ended badly (or late) is asked no more and deleted there: it shows the product and a child (a request
  // still queued or running cannot be deleted, Higgsfield answers 409: it then goes by itself after its retention days)
  const end = async (r: HiggsFail): Promise<HiggsFail> => {
    if (asked) await forget(f, auth, asked);
    return r;
  };
  try {
    // 1. the references
    const up = await publicUrls(f, auth, a.refs, until);
    if (!up.ok) return up;
    // 2. the request
    const s = await submit(f, auth, a.model, higgsBody(a.prompt, up.urls, a.aspect, a.resolution ?? '1k'), until);
    if (!s.ok) return s;
    asked = s.requestId;
    // 3. its status, until it ends
    let st: any = s.sent;
    while (!TERMINAL.has(String(st?.status))) {
      if (Date.now() + (opt.pollMs ?? 2500) > until) return end({ ok: false, code: 'timeout', error: 'Higgsfield met trop de temps pour cette image. Réessayez : vos crédits sont rendus.' });
      await sleep(opt.pollMs ?? 2500);
      const r = await f(s.statusUrl, { headers: { ...auth, Accept: 'application/json' }, signal: within(until, 20_000) });
      st = await json(r);
      if (!r.ok) return end(failed(r, st, 'suivi'));
    }
    if (st.status === 'nsfw') return end({ ok: false, code: 'refused', error: 'Higgsfield a refusé l’image (contenu). Changez l’idée ou la photo.' });
    if (st.status !== 'completed') return end({ ok: false, code: 'failed', error: `Higgsfield n’a pas pu faire l’image (${String(st?.error ?? st.status).slice(0, 160)}).` });
    const url = st?.images?.[0]?.url;
    if (typeof url !== 'string' || !/^https:\/\//.test(url)) return end({ ok: false, code: 'failed', error: 'Higgsfield n’a pas rendu d’image.' });
    // 4. the picture, then the request deleted there
    const pic = await result(f, url, MAX_IMAGE, within(until, 60_000), 'image');
    if (!pic.ok) return end(pic);
    await forget(f, auth, s.requestId);
    return { ok: true, bytes: pic.bytes, mime: pic.mime || 'image/png', requestId: s.requestId };
  } catch (e: any) {
    return end(lost(e));
  }
}

/** A video asked of Higgsfield: its request's id (the shop keeps it and checks it later), or why not. */
export async function higgsfieldVideoStart(key: HiggsKey | null, a: HiggsVideoArgs, opt: Opt = {}): Promise<{ ok: true; requestId: string } | HiggsFail> {
  if (!key) return NO_KEY;
  if (!MODEL_RE.test(a.model)) return { ok: false, code: 'http', error: `Modèle Higgsfield invalide : ${a.model.slice(0, 60)}` };
  const f = opt.fetch ?? fetch;
  const auth = { Authorization: `Key ${key.id}:${key.secret}` };
  try {
    const up = await publicUrls(f, auth, [a.image]);
    if (!up.ok) return up;
    const s = await submit(f, auth, a.model, higgsVideoBody(a.model, a.prompt, up.urls[0], a.seconds, a.audio));
    if (!s.ok) return s;
    if (!REQUEST_RE.test(s.requestId)) return { ok: false, code: 'http', error: 'Higgsfield a rendu une demande illisible.' };
    return { ok: true, requestId: s.requestId };
  } catch (e: any) {
    return lost(e);
  }
}

/** Where a video stands: still being made, made (downloaded here, then deleted on Higgsfield), or refused / failed. */
export async function higgsfieldVideoCheck(key: HiggsKey | null, requestId: string, opt: Opt = {}): Promise<HiggsVideoCheck> {
  if (!key) return NO_KEY;
  if (!REQUEST_RE.test(requestId)) return { ok: false, code: 'http', error: 'Demande Higgsfield illisible.' };
  const f = opt.fetch ?? fetch;
  const auth = { Authorization: `Key ${key.id}:${key.secret}` };
  try {
    const r = await f(statusOf(requestId), { headers: { ...auth, Accept: 'application/json' }, signal: AbortSignal.timeout(20_000) });
    const st = await json(r);
    // a request Higgsfield no longer knows will never end: final (its credits come back)
    if (r.status === 404) return { ok: false, code: 'failed', error: 'Higgsfield ne connaît plus cette vidéo. Refaites-la : vos crédits sont rendus.' };
    if (!r.ok) return failed(r, st, 'suivi');
    if (!TERMINAL.has(String(st?.status))) return { ok: true, status: 'making' };
    if (st.status === 'nsfw') return { ok: false, code: 'refused', error: 'Higgsfield a refusé la vidéo (contenu). Refaites l’image ou changez l’idée.' };
    if (st.status !== 'completed') return { ok: false, code: 'failed', error: `Higgsfield n’a pas pu faire la vidéo (${String(st?.error ?? st.status).slice(0, 160)}).` };
    const url = st?.video?.url;
    if (typeof url !== 'string' || !/^https:\/\//.test(url)) return { ok: false, code: 'failed', error: 'Higgsfield n’a pas rendu de vidéo.' };
    const vid = await result(f, url, MAX_VIDEO, AbortSignal.timeout(60_000), 'vidéo');
    if (!vid.ok) return vid.code === 'failed' ? vid : { ...vid, code: 'http' };
    if (!vid.bytes.length) return { ok: false, code: 'http', error: 'Higgsfield a rendu une vidéo vide : nouvel essai.' };
    // kept on Higgsfield until the page has it (higgsfieldForget, once the shop's page said so): a lost answer is
    // downloaded again, never paid twice
    return { ok: true, status: 'done', bytes: vid.bytes, mime: vid.mime || 'video/mp4' };
  } catch (e: any) {
    return lost(e);
  }
}

/** A request deleted on Higgsfield: a video the page has, a video given up, or never fetched within a day. */
export async function higgsfieldForget(key: HiggsKey | null, requestId: string, opt: Opt = {}): Promise<boolean> {
  if (!key || !REQUEST_RE.test(requestId)) return false;
  const f = opt.fetch ?? fetch;
  await forget(f, { Authorization: `Key ${key.id}:${key.secret}` }, requestId);
  return true;
}
