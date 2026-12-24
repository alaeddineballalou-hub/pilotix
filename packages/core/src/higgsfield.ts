// Higgsfield's API (docs.higgsfield.ai), server only: Studio photo › Atelier's pictures and 4-second videos. A request is
// sent to a model's path (POST https://api.higgsfield.ai/<model>), then its status is read until it ends; the result is
// downloaded at once and the request deleted on Higgsfield (they show children: they stay nowhere else than in Pilotix).
// Its reference pictures are public addresses: a stored photo's link (the bucket's, good for ten minutes), or a picture
// the team gave, put on Higgsfield's own storage first (POST /files/generate-upload-url, then PUT). Requests that end
// « failed » or « nsfw » are not charged by Higgsfield (docs › Billing and retention).
// A picture comes back within the same call (a few seconds). A video takes a minute or two: it is asked once
// (higgsfieldVideoStart: its request's id is kept by the shop) and its status read again on each of the page's checks
// (higgsfieldVideoCheck), so no call waits longer than a few seconds behind Cloudflare.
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
const lost = (e: any): HiggsFail => {
  const late = ['TimeoutError', 'AbortError'].includes(e?.name);
  return { ok: false, code: late ? 'timeout' : 'http', error: late ? 'Higgsfield ne répond pas à temps. Réessayez.' : 'Higgsfield injoignable. Réessayez plus tard.' };
};

/** The references as public addresses: an address as it is; bytes go to Higgsfield's storage first. */
async function publicUrls(f: Fetch, auth: Record<string, string>, refs: HiggsRef[]): Promise<{ ok: true; urls: string[] } | HiggsFail> {
  const urls: string[] = [];
  for (const r of refs.slice(0, 10)) {
    if ('url' in r) {
      urls.push(r.url);
      continue;
    }
    const res = await f(`${BASE}/files/generate-upload-url`, { method: 'POST', headers: { ...auth, 'Content-Type': 'application/json' }, body: JSON.stringify({ content_type: r.mime }), signal: AbortSignal.timeout(30_000) });
    const d = await json(res);
    if (!res.ok || !d?.upload_url || !d?.public_url) return failed(res, d, 'envoi de la photo');
    // the storage's own headers, never Higgsfield's key (docs › File uploads)
    const headers: Record<string, string> = { 'Content-Type': r.mime, ...(d.upload_headers && typeof d.upload_headers === 'object' ? d.upload_headers : {}) };
    const put = await f(String(d.upload_url), { method: 'PUT', headers, body: Buffer.from(r.data, 'base64'), signal: AbortSignal.timeout(60_000) });
    if (!put.ok) return { ok: false, code: 'http', error: `Higgsfield (envoi de la photo) : ${put.status}` };
    urls.push(String(d.public_url));
  }
  return { ok: true, urls };
}

/** One request sent: its id, or why not. */
async function submit(f: Fetch, auth: Record<string, string>, model: string, body: unknown): Promise<{ ok: true; requestId: string; statusUrl: string; sent: any } | HiggsFail> {
  const res = await f(`${BASE}/${model}`, {
    method: 'POST',
    headers: { ...auth, 'Content-Type': 'application/json', Accept: 'application/json' },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(30_000),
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

/** One picture from Higgsfield. `wait` and `fetch` are for the tests. */
export async function higgsfieldImage(key: HiggsKey | null, a: HiggsImageArgs, opt: Opt = {}): Promise<HiggsResult> {
  if (!key) return NO_KEY;
  if (!MODEL_RE.test(a.model)) return { ok: false, code: 'http', error: `Modèle Higgsfield invalide : ${a.model.slice(0, 60)}` };
  const f = opt.fetch ?? fetch;
  const auth = { Authorization: `Key ${key.id}:${key.secret}` };
  try {
    // 1. the references
    const up = await publicUrls(f, auth, a.refs);
    if (!up.ok) return up;
    // 2. the request
    const s = await submit(f, auth, a.model, higgsBody(a.prompt, up.urls, a.aspect, a.resolution ?? '1k'));
    if (!s.ok) return s;
    // 3. its status, until it ends
    const until = Date.now() + (opt.maxMs ?? 170_000);
    let st: any = s.sent;
    while (!TERMINAL.has(String(st?.status))) {
      if (Date.now() > until) return { ok: false, code: 'timeout', error: 'Higgsfield met trop de temps (plus de 3 minutes). Réessayez.' };
      await sleep(opt.pollMs ?? 2500);
      const r = await f(s.statusUrl, { headers: { ...auth, Accept: 'application/json' }, signal: AbortSignal.timeout(20_000) });
      st = await json(r);
      if (!r.ok) return failed(r, st, 'suivi');
    }
    if (st.status === 'nsfw') return { ok: false, code: 'refused', error: 'Higgsfield a refusé l’image (contenu). Changez l’idée ou la photo.' };
    if (st.status !== 'completed') return { ok: false, code: 'failed', error: `Higgsfield n’a pas pu faire l’image (${String(st?.error ?? st.status).slice(0, 160)}).` };
    const url = st?.images?.[0]?.url;
    if (typeof url !== 'string' || !/^https:\/\//.test(url)) return { ok: false, code: 'failed', error: 'Higgsfield n’a pas rendu d’image.' };
    // 4. the picture, then the request deleted there
    const pic = await f(url, { signal: AbortSignal.timeout(60_000) });
    if (!pic.ok) return { ok: false, code: 'http', error: `Higgsfield (image) : ${pic.status}` };
    const bytes = new Uint8Array(await pic.arrayBuffer());
    await forget(f, auth, s.requestId);
    return { ok: true, bytes, mime: pic.headers.get('content-type') ?? 'image/png', requestId: s.requestId };
  } catch (e: any) {
    return lost(e);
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
    if (!r.ok) return failed(r, st, 'suivi');
    if (!TERMINAL.has(String(st?.status))) return { ok: true, status: 'making' };
    if (st.status === 'nsfw') return { ok: false, code: 'refused', error: 'Higgsfield a refusé la vidéo (contenu). Refaites l’image ou changez l’idée.' };
    if (st.status !== 'completed') return { ok: false, code: 'failed', error: `Higgsfield n’a pas pu faire la vidéo (${String(st?.error ?? st.status).slice(0, 160)}).` };
    const url = st?.video?.url;
    if (typeof url !== 'string' || !/^https:\/\//.test(url)) return { ok: false, code: 'failed', error: 'Higgsfield n’a pas rendu de vidéo.' };
    const vid = await f(url, { signal: AbortSignal.timeout(120_000) });
    if (!vid.ok) return { ok: false, code: 'http', error: `Higgsfield (vidéo) : ${vid.status}` };
    const bytes = new Uint8Array(await vid.arrayBuffer());
    if (!bytes.length || bytes.length > MAX_VIDEO) return { ok: false, code: 'failed', error: 'Higgsfield a rendu une vidéo illisible.' };
    await forget(f, auth, requestId);
    return { ok: true, status: 'done', bytes, mime: vid.headers.get('content-type') ?? 'video/mp4' };
  } catch (e: any) {
    return lost(e);
  }
}
