// Meta Ads (Marketing API v26.0) — SERVER ONLY. Loaded by the server as '@pilotix/core/dist/meta' and called through
// ctx.server.meta(action, args, ctx). Never imported by the app: the browser demo uses the seeded tables instead.
// The access token is read from the settings table (written by a linked account: modules/social.ts) and never leaves the server.
import { createHash } from 'node:crypto';
import { getSetting } from './settings';
import { getRaw, META_TOKEN_KEY } from './modules/admin';
import { adTagsLack, creaEmpty, creativeLink, feedKey, groupsKey, needsTags, tagKindOf, taggedCopy, tagsLack, type LaunchPlan } from './modules/pilotads';
import { askOutside, orDown } from './outside';
import { AppError, Ctx } from './rpc';

/** Meta's current Marketing API (v21.0 ended for ads on 9 Sep 2025; v26.0 came out on 29 Jul 2026). */
const GRAPH = 'https://graph.facebook.com/v26.0';
/** The Conversions API (landing pages' events): a recent version, supported until mid-2028. */
const GRAPH_CAPI = 'https://graph.facebook.com/v25.0';

/**
 * Sends events to a pixel through the Conversions API (landing pages: Purchase of real orders, InitiateCheckout of
 * abandoned ones). The token goes in the body, never in a URL; a hanging Meta never holds the job more than 15 s.
 */
async function sendCapi(a: { pixelId: string; token: string; events: unknown[]; testEventCode?: string }): Promise<{ received: number; trace: string | null }> {
  if (!/^\d{5,20}$/.test(a.pixelId)) throw new AppError('bad_request', 'Pixel Meta invalide');
  if (!a.token) throw new AppError('bad_request', 'Jeton Conversions API manquant');
  let res: Response;
  try {
    const url = `${GRAPH_CAPI}/${a.pixelId}/events`;
    res = await askOutside('Meta', url, () => fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify({ data: a.events, access_token: a.token, ...(a.testEventCode ? { test_event_code: a.testEventCode } : {}) }),
      signal: AbortSignal.timeout(15_000),
    }));
  } catch (e) {
    throw orDown(e, new AppError('bad_request', 'Reçu CAPI incertain : Meta injoignable'));
  }
  const data: any = await res.json().catch(() => ({}));
  if (!res.ok || data?.error) {
    const e = data?.error;
    if (res.status >= 500) throw new AppError('bad_request', `Reçu CAPI incertain : HTTP ${res.status}`);
    if (e?.code === 190) throw new AppError('bad_request', 'Jeton Conversions API expiré ou révoqué : changez-le dans Landing pages › Réglages.');
    if (e?.code === 4 || e?.code === 17 || e?.code === 613 || res.status === 429) throw new AppError('conflict', 'Meta limite les demandes pour l’instant.');
    throw new AppError('bad_request', `Meta : ${e?.error_user_msg ?? e?.message ?? res.statusText}`);
  }
  return {
    received: Number.isSafeInteger(data?.events_received) ? data.events_received : -1,
    trace: typeof data?.fbtrace_id === 'string' ? data.fbtrace_id : null,
  };
}

/** The dataset of each Page / Instagram / WhatsApp Business account (Meta gives back the same one every time: kept for the server's life). */
const chatDatasets = new Map<string, string>();

/**
 * Meta's refusal of a chat event, sorted like sendCapi's (a permission not granted yet waits: it comes with App Review).
 * A WhatsApp chat's key is the one « Connecter WhatsApp » gave: its words say so.
 */
function chatError(res: Response, data: any, whatsapp = false): AppError {
  const e = data?.error;
  if (e?.code === 190)
    return new AppError('bad_request', whatsapp ? 'Jeton WhatsApp expiré ou révoqué : connectez WhatsApp à nouveau (Pilot AI › Comptes).' : 'Jeton de la Page expiré ou révoqué : liez le compte à nouveau (Pilot AI › Comptes).');
  if (e?.code === 4 || e?.code === 17 || e?.code === 613 || res.status === 429) return new AppError('conflict', 'Meta limite les demandes pour l’instant.');
  if (e?.code === 10 || e?.code === 200 || /permission/i.test(String(e?.message ?? '')))
    return new AppError(
      'bad_request',
      whatsapp
        ? 'Meta refuse whatsapp_business_manage_events à cette clé : connectez WhatsApp à nouveau (Pilot AI › Comptes), ou réessayez après l’App Review.'
        : 'Meta refuse page_events / instagram_manage_events à cette clé : cochez-les dans la clé Meta Ads (Pilot AI › Comptes), ou réessayez après l’App Review.',
    );
  return new AppError('bad_request', `Meta : ${e?.error_user_msg ?? e?.message ?? res.statusText}`);
}

async function graphPost(url: string, body: Record<string, unknown>, whatsapp = false): Promise<any> {
  let res: Response;
  try {
    res = await askOutside('Meta', url, () => fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json', Accept: 'application/json' }, body: JSON.stringify(body), signal: AbortSignal.timeout(15_000) }));
  } catch (e) {
    throw orDown(e, new AppError('bad_request', 'Meta injoignable. Réessayez plus tard.'));
  }
  const data: any = await res.json().catch(() => ({}));
  if (!res.ok || data?.error) throw chatError(res, data, whatsapp);
  return data;
}

/**
 * Sends the Purchases of chat orders (Conversions API for Business Messaging). target is « messenger:<page id> »,
 * « instagram:<ig id> » or « whatsapp:<WhatsApp Business account id> »: its dataset is asked first (POST /{id}/dataset
 * gives the one already there, or makes it), then the events go to /{dataset}/events. The token goes in the body, never
 * in a URL; 15 s at most per call.
 */
async function sendChatCapi(a: { target: string; token: string; events: unknown[] }): Promise<{ received: number; dataset: string }> {
  const m = /^(messenger|instagram|whatsapp):(\d{5,30})$/.exec(a.target);
  if (!m) throw new AppError('bad_request', 'Page, compte Instagram ou compte WhatsApp invalide');
  const wa = m[1] === 'whatsapp';
  if (!a.token) throw new AppError('bad_request', wa ? 'Jeton WhatsApp manquant' : 'Jeton de la Page manquant');
  let dataset = chatDatasets.get(a.target);
  if (!dataset) {
    dataset = String((await graphPost(`${GRAPH_CAPI}/${m[2]}/dataset`, { access_token: a.token }, wa))?.id ?? '');
    if (!/^\d{5,30}$/.test(dataset)) throw new AppError('bad_request', 'Meta n’a pas donné de jeu de données pour cette conversation.');
    chatDatasets.set(a.target, dataset);
  }
  const data = await graphPost(`${GRAPH_CAPI}/${dataset}/events`, { data: a.events, access_token: a.token }, wa);
  return { received: Number(data?.events_received ?? 0), dataset };
}

/**
 * Sends events to a TikTok pixel through the Events API 2.0 (landing pages: CompletePayment of real orders,
 * InitiateCheckout of abandoned ones). The token goes in a header, never in a URL; 15 s at most.
 */
async function sendTiktok(a: { pixelCode: string; token: string; events: unknown[]; testEventCode?: string }): Promise<{ received: number }> {
  if (!/^[A-Z0-9]{10,30}$/.test(a.pixelCode)) throw new AppError('bad_request', 'Pixel TikTok invalide');
  if (!a.token) throw new AppError('bad_request', 'Jeton TikTok Events API manquant');
  let res: Response;
  try {
    const url = 'https://business-api.tiktok.com/open_api/v1.3/event/track/';
    res = await askOutside('TikTok', url, () => fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json', 'Access-Token': a.token },
      body: JSON.stringify({ event_source: 'web', event_source_id: a.pixelCode, data: a.events, ...(a.testEventCode ? { test_event_code: a.testEventCode } : {}) }),
      signal: AbortSignal.timeout(15_000),
    }));
  } catch (e) {
    throw orDown(e, new AppError('bad_request', 'TikTok injoignable. Réessayez plus tard.'));
  }
  const data: any = await res.json().catch(() => ({}));
  // TikTok answers 200 with its own code: 0 is OK
  if (!res.ok || (data?.code !== undefined && data.code !== 0)) {
    const code = Number(data?.code);
    if (code === 40001 || code === 40100 || code === 40105 || res.status === 401) throw new AppError('bad_request', 'Jeton TikTok refusé ou expiré : changez-le dans Landing pages › Réglages › Pixels.');
    if (code === 40016 || code === 51021 || res.status === 429) throw new AppError('conflict', 'TikTok limite les demandes pour l’instant.');
    throw new AppError('bad_request', `TikTok : ${data?.message ?? res.statusText}`);
  }
  return { received: a.events.length };
}

/** One day of results for an ad set or an ad (spend in the ad account currency, in cents). */
export interface MetaDay {
  day: string; // YYYY-MM-DD
  adsetId: string;
  adsetName: string;
  campaign: string;
  adId?: string;
  adName?: string;
  spendCents: number;
  impressions: number;
  reach: number;
  clicks: number;
  lpv: number;
  purchases: number;
  video3s: number;
  thruplays: number;
  /** the ad account's currency (USD, DZD…), as Meta gives it */
  currency?: string;
}

export interface MetaInsights {
  adsets: { id: string; name: string; campaign: string; status: string | null; currency?: string }[];
  ads: { id: string; adsetId: string; name: string; status: string | null; isVideo: boolean }[];
  adsetDays: MetaDay[];
  adDays: MetaDay[];
  /** the ad accounts Meta did not let Pilotix read this time (limit reached, no access): their saved days stay */
  failed?: string[];
  /** why the first of them failed, in Pilotix's words */
  failedWhy?: string | null;
}

const PURCHASE = ['offsite_conversion.fb_pixel_purchase', 'purchase', 'omni_purchase', 'onsite_web_purchase'];
const actionValue = (list: any[] | undefined, types: string[]): number => {
  if (!Array.isArray(list)) return 0;
  for (const t of types) {
    const a = list.find((x) => x?.action_type === t);
    if (a) return Math.round(Number(a.value) || 0);
  }
  return 0;
};

async function graph(path: string, params: Record<string, string>, token: string): Promise<any> {
  const url = path.startsWith('http') ? path : `${GRAPH}/${path}?${new URLSearchParams({ ...params, access_token: token })}`;
  let res: Response;
  try {
    res = await askOutside('Meta', url, () => fetch(url, { headers: { Accept: 'application/json' } }));
  } catch (e) {
    throw orDown(e, new AppError('bad_request', 'Meta injoignable. Réessayez plus tard.'));
  }
  const data: any = await res.json().catch(() => ({}));
  if (!res.ok || data?.error) {
    const code = data?.error?.code;
    if (code === 190) throw new AppError('bad_request', 'Le jeton Meta a expiré ou a été révoqué : reliez votre compte Facebook dans Pilot AI › Comptes.');
    if (code === 4 || code === 17 || code === 613) throw new AppError('conflict', 'Meta limite les demandes pour l’instant : réessayez dans quelques minutes.');
    throw new AppError('bad_request', `Meta : ${data?.error?.message ?? res.statusText}`);
  }
  return data;
}

/** Follows paging.next up to `max` pages. */
async function all(path: string, params: Record<string, string>, token: string, max = 50): Promise<any[]> {
  const out: any[] = [];
  let page = await graph(path, params, token);
  for (let i = 0; i < max; i++) {
    out.push(...(page.data ?? []));
    const next = page.paging?.next;
    if (!next) break;
    page = await graph(next, {}, token);
  }
  return out;
}

/** A change on Meta (creating or editing): the token goes in the body, never in a URL; 30 s at most. */
async function post(path: string, body: Record<string, unknown>, token: string): Promise<any> {
  const form = new URLSearchParams();
  for (const [k, v] of Object.entries(body)) if (v !== undefined && v !== null) form.set(k, typeof v === 'string' ? v : JSON.stringify(v));
  form.set('access_token', token);
  let res: Response;
  try {
    res = await askOutside('Meta', `${GRAPH}/${path}`, () => fetch(`${GRAPH}/${path}`, { method: 'POST', headers: { Accept: 'application/json', 'Content-Type': 'application/x-www-form-urlencoded' }, body: form, signal: AbortSignal.timeout(30_000) }));
  } catch (e) {
    throw orDown(e, new AppError('bad_request', 'Meta injoignable. Réessayez plus tard.'));
  }
  const data: any = await res.json().catch(() => ({}));
  if (!res.ok || data?.error) {
    const e = data?.error;
    if (e?.code === 190) throw new AppError('bad_request', 'Le jeton Meta a expiré ou a été révoqué : reconnectez Meta (Pilot AI › Comptes).');
    if ([4, 17, 613, 80000, 80004].includes(Number(e?.code))) throw new AppError('conflict', 'Meta limite les demandes pour l’instant : réessayez dans quelques minutes.');
    // Meta's own numbers stay on the error: a caller that tells two refusals apart reads them (metaNumbers)
    throw Object.assign(new AppError('bad_request', `Meta : ${e?.error_user_msg ?? e?.message ?? res.statusText}`), { meta: { code: Number(e?.code) || null, subcode: Number(e?.error_subcode) || null } });
  }
  return data;
}
const metaNumbers = (e: unknown): { code: number | null; subcode: number | null } | null => (e as any)?.meta ?? null;
/** the object is no longer at Meta: deleted there, or no longer this connection's */
const metaGone = (e: unknown) => (metaNumbers(e)?.code === 100 && metaNumbers(e)?.subcode === 33) || /does not exist|unsupported post request|cannot be loaded/i.test(String((e as any)?.message ?? ''));
/** Meta is still working on the list's last update: nothing is lost, the next sending replaces it */
const audienceBusy = (e: unknown) => metaNumbers(e)?.code === 2650 && metaNumbers(e)?.subcode === 1870145;
const cents = (v: unknown): number | null => (v === undefined || v === null || v === '' ? null : Math.round(Number(v)) || 0);
const actOf = (x: string) => `act_${String(x).replace(/^act_/, '')}`;
/** fills `{campaign}`, `{adset:k}`, `{creative:k}`, `{video:k}`, `{image:k}`, `{form}` with the ids Meta gave */
function fill(v: unknown, ids: Record<string, string>): unknown {
  if (typeof v === 'string') return v.replace(/\{(campaign|form|adset:\w+|creative:\w+|video:\w+|image:\w+)\}/g, (m, k) => ids[k] ?? m);
  if (Array.isArray(v)) return v.map((x) => fill(x, ids));
  if (v && typeof v === 'object') return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, fill(x, ids)]));
  return v;
}

const toDay = (r: any, level: 'adset' | 'ad', currency: string): MetaDay => ({
  currency,
  day: String(r.date_start),
  adsetId: String(r.adset_id),
  adsetName: String(r.adset_name ?? ''),
  campaign: String(r.campaign_name ?? ''),
  ...(level === 'ad' ? { adId: String(r.ad_id), adName: String(r.ad_name ?? '') } : {}),
  spendCents: Math.round((Number(r.spend) || 0) * 100),
  impressions: Math.round(Number(r.impressions) || 0),
  reach: Math.round(Number(r.reach) || 0),
  clicks: Math.round(Number(r.inline_link_clicks) || 0),
  lpv: actionValue(r.actions, ['landing_page_view', 'omni_landing_page_view']),
  purchases: actionValue(r.actions, PURCHASE),
  video3s: actionValue(r.actions, ['video_view']),
  thruplays: actionValue(r.video_thruplay_watched_actions, ['video_view']),
});

// ---------------------------------------------------------------- Marketing › Catalogue (Commerce: catalogs)
/** A POST or DELETE to the Graph API, the token in the body (never in the address). */
async function graphWrite(path: string, body: Record<string, unknown>, token: string, method: 'POST' | 'DELETE' = 'POST'): Promise<any> {
  let res: Response;
  try {
    res = await askOutside('Meta', `${GRAPH}/${path}`, () => fetch(`${GRAPH}/${path}`, {
      method,
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify({ ...body, access_token: token }),
      signal: AbortSignal.timeout(30_000),
    }));
  } catch (e) {
    throw orDown(e, new AppError('bad_request', 'Meta injoignable. Réessayez plus tard.'));
  }
  const data: any = await res.json().catch(() => ({}));
  if (!res.ok || data?.error) throw catalogError(data?.error, res.statusText);
  return data;
}
/** Meta's catalog errors, said to the seller. */
function catalogError(e: any, fallback: string): AppError {
  const code = Number(e?.code);
  if (code === 190) return new AppError('bad_request', 'Le compte Meta n’est plus relié : reliez-le à nouveau dans Pilot AI › Comptes.');
  if (code === 3970) return new AppError('bad_request', 'Meta refuse : seul un administrateur de ce catalogue peut le supprimer (Meta Business Suite › Catalogues).');
  if (code === 10 || code === 200 || code === 3 || (code >= 200 && code < 300))
    return new AppError('bad_request', 'Meta refuse : Pilotix n’a pas la permission de gérer vos catalogues. Reliez Meta à nouveau dans Pilot AI › Comptes et acceptez « catalogue ».');
  if (code === 80014 || code === 4 || code === 17 || code === 613) return new AppError('conflict', 'Meta limite les envois pour l’instant : réessayez dans quelques minutes.');
  return new AppError('bad_request', `Meta : ${e?.error_user_msg ?? e?.message ?? fallback}`);
}

/**
 * The catalog actions (the token and the ad account of the shop):
 *  - 'catalogSetup'  → { catalogId?, name, pixelIds }: the shop's catalog (made in the ad account's business when there is
 *    none) and its pixels linked to it (each visit of a page finds its product)
 *  - 'catalogBatch'  → { catalogId, requests }: up to 5,000 lines sent at once; Meta's first checks come back at once
 *  - 'catalogStatus' → { catalogId, handle }: how a batch ended, line by line
 *  - 'catalogSet'    → { catalogId, setId?, name, ids }: a list as a product set (made, or changed)
 *  - 'catalogSetDelete' → { setId }
 *  - 'catalogDelete' → { catalogId }: the whole catalog, at Meta (the owner's « Supprimer le catalogue »). Its product sets
 *    go with it, even one a running ad uses (that ad stops: the page said so before). { missing: true }: Meta no longer
 *    finds it
 */
async function runCatalog(action: string, args: any, token: string, acts: string[]): Promise<unknown> {
  const enc = encodeURIComponent;
  if (action === 'catalogSetup') {
    let catalogId = args?.catalogId ? String(args.catalogId) : '';
    let businessId: string | null = null;
    let businessName: string | null = null;
    if (!catalogId) {
      const acc = await graph(acts[0], { fields: 'business{id,name}' }, token).catch((e) => {
        throw e instanceof AppError ? e : catalogError(null, 'compte pub illisible');
      });
      if (!acc?.business?.id) throw new AppError('bad_request', 'Votre compte pub n’est pas dans un portefeuille business Meta : ajoutez-le dans Meta Business Suite, puis réessayez.');
      businessId = String(acc.business.id);
      businessName = String(acc.business.name ?? '');
      const made = await graphWrite(`${enc(businessId)}/owned_product_catalogs`, { name: String(args?.name ?? 'Pilotix').slice(0, 100) }, token);
      catalogId = String(made.id);
    }
    const pixels = (Array.isArray(args?.pixelIds) ? args.pixelIds : []).map(String).filter((x: string) => /^\d{5,20}$/.test(x));
    let pixelsLinked = false;
    if (pixels.length)
      pixelsLinked = await graphWrite(`${enc(catalogId)}/external_event_sources`, { external_event_sources: pixels }, token)
        .then(() => true)
        .catch(() => false);
    return { catalogId, businessId, businessName, pixelsLinked };
  }
  if (action === 'catalogBatch') {
    const r = await graphWrite(`${enc(String(args.catalogId))}/items_batch`, { item_type: 'PRODUCT_ITEM', allow_upsert: true, requests: args.requests }, token);
    const errors: { id: string; message: string }[] = [];
    for (const v of Array.isArray(r?.validation_status) ? r.validation_status : [])
      for (const e of Array.isArray(v?.errors) ? v.errors : []) errors.push({ id: String(v.retailer_id ?? ''), message: String(e?.message ?? 'refusé').slice(0, 300) });
    return { handle: Array.isArray(r?.handles) && r.handles[0] ? String(r.handles[0]) : null, errors };
  }
  if (action === 'catalogStatus') {
    const r = await graph(`${enc(String(args.catalogId))}/check_batch_request_status`, { handle: String(args.handle) }, token);
    const d = Array.isArray(r?.data) ? r.data[0] : r;
    const errors: { id: string; message: string }[] = [];
    for (const e of Array.isArray(d?.errors) ? d.errors : []) errors.push({ id: String(e?.id ?? e?.retailer_id ?? ''), message: String(e?.message ?? 'refusé').slice(0, 300) });
    return { done: String(d?.status ?? '').toLowerCase() === 'finished', errors };
  }
  if (action === 'catalogSet') {
    const filter = { retailer_id: { is_any: (args.ids as string[]).slice(0, 5000) } };
    if (args.setId) {
      await graphWrite(enc(String(args.setId)), { name: String(args.name).slice(0, 100), filter }, token);
      return { setId: String(args.setId) };
    }
    const made = await graphWrite(`${enc(String(args.catalogId))}/product_sets`, { name: String(args.name).slice(0, 100), filter }, token);
    return { setId: String(made.id) };
  }
  if (action === 'catalogSetDelete') {
    await graphWrite(enc(String(args.setId)), {}, token, 'DELETE').catch(() => null);
    return { ok: true };
  }
  if (action === 'catalogDelete') {
    const catalogId = String(args?.catalogId ?? '');
    if (!/^\d{5,30}$/.test(catalogId)) throw new AppError('bad_request', 'Catalogue Meta invalide');
    let res: Response;
    try {
      res = await askOutside('Meta', `${GRAPH}/${enc(catalogId)}`, () => fetch(`${GRAPH}/${enc(catalogId)}`, {
        method: 'DELETE',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify({ allow_delete_catalog_with_live_product_set: true, access_token: token }),
        signal: AbortSignal.timeout(30_000),
      }));
    } catch (e) {
      throw orDown(e, new AppError('bad_request', 'Meta injoignable. Réessayez plus tard.'));
    }
    const data: any = await res.json().catch(() => ({}));
    // « does not exist, cannot be loaded due to missing permissions… » (100 / 33): already deleted (in Meta Business
    // Suite, or by a first try whose answer was lost), or Pilotix lost access to it. Meta does not say which: the page
    // asks the owner before Pilotix forgets it
    if (Number(data?.error?.code) === 100 && Number(data?.error?.error_subcode) === 33) return { missing: true };
    if (!res.ok || data?.error) throw catalogError(data?.error, res.statusText);
    if (data?.success === false) throw new AppError('bad_request', 'Meta n’a pas supprimé le catalogue : réessayez.');
    return { ok: true };
  }
  throw new AppError('bad_request', `Action Meta inconnue : ${action}`);
}

// ---------------------------------------------------------------- Marketing › Influenceurs (partnership ads)
/** What Pilotix reads of each creator's post that tags the shop (Meta's Advertisable Content API). */
const CONTENT_FIELDS =
  'content_id,platform,media_type,post_type,caption,permalink,creation_time,author{display_name,ig_user_id,fb_page_id,profile_picture_url},ad_usage,is_recommended,' +
  'partnership_info{ad_eligibility,permission_status,permission_type,ad_code,content_types,eligibility_errors},organic_insights{likes,comments,views,reach,shares,saves}';

/** Meta's partnership errors, said to the seller. */
function partnerError(e: any, fallback: string): AppError {
  const code = Number(e?.code);
  if (code === 190) return new AppError('bad_request', 'Le compte Meta n’est plus relié : reliez-le à nouveau dans Pilot AI › Comptes.');
  if (code === 10 || code === 3 || (code >= 200 && code < 300))
    return new AppError('bad_request', 'Meta refuse : Pilotix n’a pas encore la permission des pubs avec des influenceurs. Reliez Meta à nouveau (Pilot AI › Comptes) et acceptez-la.');
  if (code === 4 || code === 17 || code === 613 || code === 80004) return new AppError('conflict', 'Meta limite les demandes pour l’instant : réessayez dans quelques minutes.');
  return new AppError('bad_request', `Meta : ${e?.error_user_msg ?? e?.message ?? fallback}`);
}
/** A Graph call for partnership ads: GET with the token in the Authorization header, POST with it in the body. */
async function pcall(path: string, token: string, o: { params?: Record<string, string>; body?: Record<string, unknown> } = {}): Promise<any> {
  const url = `${GRAPH}/${path}${o.params ? `?${new URLSearchParams(o.params)}` : ''}`;
  let res: Response;
  try {
    res = await askOutside('Meta', url, () => fetch(
      url,
      o.body
        ? { method: 'POST', headers: { 'Content-Type': 'application/json', Accept: 'application/json' }, body: JSON.stringify({ ...o.body, access_token: token }), signal: AbortSignal.timeout(30_000) }
        : { headers: { Accept: 'application/json', Authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(30_000) },
    ));
  } catch (e) {
    throw orDown(e, new AppError('bad_request', 'Meta injoignable. Réessayez plus tard.'));
  }
  const data: any = await res.json().catch(() => ({}));
  if (!res.ok || data?.error) throw partnerError(data?.error, res.statusText);
  return data;
}
/** The pages of a list (cursor `after`), `max` pages at most. */
async function pall(path: string, token: string, params: Record<string, string>, max: number): Promise<any[]> {
  const out: any[] = [];
  let after: string | null = null;
  for (let k = 0; k < max; k++) {
    const r = await pcall(path, token, { params: { ...params, ...(after ? { after } : {}) } });
    const data = Array.isArray(r?.data) ? r.data : [];
    out.push(...data);
    after = r?.paging?.cursors?.after && (r.paging.next || data.length >= Number(params.limit ?? 25)) ? String(r.paging.cursors.after) : null;
    if (!after || !data.length) break;
  }
  return out;
}
/** The business that holds the shop's ad account (else its Page): the Advertisable Content API asks through it. */
async function businessOf(token: string, acts: string[], pageId: string | null): Promise<string | null> {
  for (const act of acts.slice(0, 3)) {
    const r = await pcall(act, token, { params: { fields: 'business{id}' } }).catch(() => null);
    if (r?.business?.id) return String(r.business.id);
  }
  if (pageId && /^\d{5,25}$/.test(pageId)) {
    const r = await pcall(pageId, token, { params: { fields: 'business{id}' } }).catch(() => null);
    if (r?.business?.id) return String(r.business.id);
  }
  return null;
}
const igOk = (v: unknown) => /^\d{5,25}$/.test(String(v ?? ''));
const said = (e: unknown) => String((e as any)?.message ?? e).slice(0, 300);

/**
 * The partnership actions (the shop's Instagram account `igId` and Page `pageId` come from Pilotix):
 *  - 'partnerRequest' → { igId, username }: asks the creator for the right to run ads in both names (they say yes in the
 *    Instagram app)
 *  - 'partnerRevoke'  → { igId, creatorId?, username? }: that right ends
 *  - 'partnerSync'    → { igId, pageId }: every request and where it is, and the creators' posts that tag the shop
 *    (Instagram and Facebook together); each part's error is given back, never thrown
 *  - 'partnerLookup'  → { igId, pageId, adCode? | permalink? }: one post, by the creator's ad code or its link
 */
async function runPartners(action: string, args: any, token: string, acts: string[]): Promise<unknown> {
  const enc = encodeURIComponent;
  const ig = igOk(args?.igId) ? String(args.igId) : null;
  const page = igOk(args?.pageId) ? String(args.pageId) : null;
  if (action === 'partnerRequest') {
    if (!ig) throw new AppError('bad_request', 'Reliez le compte Instagram de la boutique (Pilot AI › Comptes).');
    const r = await pcall(`${enc(ig)}/branded_content_ad_permissions`, token, { body: { creator_instagram_username: String(args.username) } });
    return { id: r?.id ? String(r.id) : null };
  }
  if (action === 'partnerRevoke') {
    if (!ig) throw new AppError('bad_request', 'Reliez le compte Instagram de la boutique (Pilot AI › Comptes).');
    const who = igOk(args?.creatorId) ? { creator_instagram_account: String(args.creatorId) } : { creator_instagram_username: String(args?.username ?? '') };
    await pcall(`${enc(ig)}/branded_content_ad_permissions`, token, { body: { ...who, revoke: true } });
    return { ok: true };
  }
  const where: Record<string, string> = { ...(ig ? { ig_user_id: ig } : {}), ...(page ? { fb_page_id: page } : {}) };
  if (action === 'partnerSync') {
    const errors: string[] = [];
    let permissions: any[] = [];
    if (ig)
      permissions = await pall(`${enc(ig)}/branded_content_ad_permissions`, token, { limit: '100' }, 10).catch((e) => {
        errors.push(said(e));
        return [];
      });
    let content: any[] = [];
    const business = await businessOf(token, acts, page);
    if (!business) errors.push('Votre Page n’est pas dans un portefeuille business Meta : ajoutez-la dans Meta Business Suite, puis actualisez.');
    else if (Object.keys(where).length)
      content = await pall(`${enc(business)}/partnership-ads-advertisable-content`, token, { ...where, fields: CONTENT_FIELDS, sort_by: 'DATE', limit: '50' }, 4).catch((e) => {
        errors.push(said(e));
        return [];
      });
    return { permissions, content, errors };
  }
  if (action === 'partnerLookup') {
    const business = await businessOf(token, acts, page);
    if (!business) throw new AppError('bad_request', 'Votre Page n’est pas dans un portefeuille business Meta : ajoutez-la dans Meta Business Suite.');
    const one: Record<string, string> = args?.adCode ? { ad_codes: JSON.stringify([String(args.adCode)]) } : { permalinks: JSON.stringify([String(args?.permalink ?? '')]) };
    const r = await pcall(`${enc(business)}/partnership-ads-advertisable-content`, token, { params: { ...where, ...one, fields: CONTENT_FIELDS } });
    return { content: Array.isArray(r?.data) ? r.data : [] };
  }
  throw new AppError('bad_request', `Action Meta inconnue : ${action}`);
}

/**
 * Runs one Meta action with the stored connection.
 *  - 'test'      → { name, currency } of the ad account (checks the token)
 *  - 'insights'  → { from, to } (YYYY-MM-DD): daily results at ad set AND ad level, plus the ad sets / ads (status, video or not)
 *  - 'capi'      → { pixelId, token, events, testEventCode? }: Conversions API events (landing pages)
 *  - 'chatCapi'  → { target, token, events }: Purchases of Messenger / Instagram chat orders (Business Messaging)
 *  - 'catalog…'  → Marketing › Catalogue (runCatalog above)
 *  - 'audience', 'lookalike', 'eventAudience' → Publicité › Audiences (the shop's customers hashed; Meta's own lists)
 */
/** what Meta says of a dataset's events (Dataset Quality API): the match quality score (0–10) and, when given, the share of browser events the server also sent */
export interface DatasetQuality {
  events: { name: string; score: number | null; coverage: number | null; keys: { id: string; pct: number }[] }[];
}
/**
 * Read with the pixel's own Conversions API key, else with the linked Facebook account's key (whichever Meta accepts).
 * Web events only (Meta's limit). The detailed fields are asked first; if Meta refuses them, the score alone.
 */
async function datasetQuality(a: { pixelId: string; token: string }, ctx: Ctx): Promise<DatasetQuality> {
  if (!/^\d{5,20}$/.test(String(a?.pixelId ?? ''))) throw new AppError('bad_request', 'ID de pixel invalide');
  const tokens = [a.token, await getRaw<string>(ctx.db, META_TOKEN_KEY, '')].filter((t, i, l) => t && l.indexOf(t) === i);
  if (!tokens.length) throw new AppError('bad_request', 'Aucune clé Meta pour ce pixel : ajoutez son jeton Conversions API ou liez votre compte Facebook dans Pilot AI › Comptes.');
  const FIELDS = ['web{event_name,event_match_quality{composite_score,match_key_feedback{identifier,coverage{percentage}}},event_coverage{percentage}}', 'web{event_match_quality,event_name}'];
  let last: unknown = null;
  for (const token of tokens)
    for (const fields of FIELDS) {
      try {
        const r = await graph('dataset_quality', { dataset_id: a.pixelId, fields }, token);
        const pct = (v: unknown) => (Number.isFinite(Number(v)) && v !== null && v !== '' ? Math.round(Number(v) * 10) / 10 : null);
        return {
          events: (Array.isArray(r?.web) ? r.web : [])
            .map((e: any) => ({
              name: String(e?.event_name ?? '').slice(0, 60),
              score: pct(e?.event_match_quality?.composite_score),
              coverage: pct(e?.event_coverage?.percentage),
              keys: (Array.isArray(e?.event_match_quality?.match_key_feedback) ? e.event_match_quality.match_key_feedback : [])
                .map((k: any) => ({ id: String(k?.identifier ?? '').slice(0, 40), pct: pct(k?.coverage?.percentage) ?? 0 }))
                .filter((k: { id: string }) => k.id)
                .slice(0, 20),
            }))
            .filter((e: { name: string }) => e.name)
            .slice(0, 40),
        };
      } catch (e) {
        last = e;
      }
    }
  throw last instanceof AppError ? last : new AppError('bad_request', 'Meta n’a pas donné la qualité de ce pixel.');
}

export async function runMeta(action: string, args: unknown, ctx: Ctx): Promise<unknown> {
  // the Conversions API needs a pixel and its token, not the ad account
  if (action === 'capi') return sendCapi(args as Parameters<typeof sendCapi>[0]);
  if (action === 'tiktok') return sendTiktok(args as Parameters<typeof sendTiktok>[0]);
  if (action === 'chatCapi') return sendChatCapi(args as Parameters<typeof sendChatCapi>[0]);
  if (action === 'quality') return datasetQuality(args as { pixelId: string; token: string }, ctx);
  const meta = await getSetting(ctx.db, 'meta');
  const token = await getRaw<string>(ctx.db, META_TOKEN_KEY, '');
  if (!meta.adAccountId || !token) throw new AppError('bad_request', 'Meta n’est pas connecté : liez votre compte Facebook dans Pilot AI › Comptes et cochez votre compte pub.');
  // a linked Facebook account: every one of its ad accounts, added up (Pilot AI › Comptes); a key pasted before: the one
  const acts = [...new Set((meta.adAccountIds?.length ? meta.adAccountIds : [meta.adAccountId]).map((x) => `act_${String(x).replace(/^act_/, '')}`))];

  if (action.startsWith('catalog')) return runCatalog(action, args, token, acts);
  if (action.startsWith('partner')) return runPartners(action, args, token, acts);

  // the pixels of every connected ad account (Réglages › Pixels takes them in): one that cannot be read is skipped
  if (action === 'pixels') {
    const out: { id: string; name: string; account: string }[] = [];
    for (const act of acts) {
      const got = await all(`${act}/adspixels`, { fields: 'id,name', limit: '100' }, token, 5).catch(() => []);
      for (const p of got) if (/^\d{5,20}$/.test(String(p?.id ?? ''))) out.push({ id: String(p.id), name: String(p.name ?? '').slice(0, 80), account: act.replace(/^act_/, '') });
    }
    return out;
  }

  if (action === 'test') {
    const r = await graph(acts[0], { fields: 'name,currency,account_status' }, token);
    return { name: r.name as string, currency: r.currency as string };
  }

  if (action === 'insights') {
    const a = (args ?? {}) as { from?: string; to?: string };
    const re = /^\d{4}-\d{2}-\d{2}$/;
    if (!a.from || !a.to || !re.test(a.from) || !re.test(a.to)) throw new AppError('bad_request', 'Dates invalides');
    const base = {
      time_range: JSON.stringify({ since: a.from, until: a.to }),
      time_increment: '1',
      limit: '500',
      fields: 'date_start,campaign_name,adset_id,adset_name,ad_id,ad_name,spend,impressions,reach,inline_link_clicks,actions,video_thruplay_watched_actions',
      action_breakdowns: 'action_type',
    };
    const out: MetaInsights = { adsets: [], ads: [], adsetDays: [], adDays: [] };
    // one ad account after the other (Meta counts the calls); one that cannot be read (closed, no access) is left out,
    // all of them failing is an error
    let read = 0;
    let firstError: unknown = null;
    const failed: string[] = [];
    for (const act of acts) {
      try {
        const [account, adsetRows, adRows, adsets, ads] = await Promise.all([
          graph(act, { fields: 'currency' }, token),
          all(`${act}/insights`, { ...base, level: 'adset' }, token),
          all(`${act}/insights`, { ...base, level: 'ad' }, token),
          all(`${act}/adsets`, { fields: 'id,name,effective_status,campaign{name}', limit: '200' }, token, 20),
          all(`${act}/ads`, { fields: 'id,name,adset_id,effective_status,creative{object_type,video_id}', limit: '200' }, token, 20),
        ]);
        // spend comes in the account's own money: Publicité counts a DZD account in dinars (see ../modules/ads.ts)
        const currency = String(account?.currency || 'USD').toUpperCase();
        // the ad account each ad set comes from (Publicité's account picker, 7 Dec 2026)
        const accountId = act.replace(/^act_/, '');
        out.adsets.push(...adsets.map((s: any) => ({ id: String(s.id), name: String(s.name ?? ''), campaign: String(s.campaign?.name ?? ''), status: s.effective_status ?? null, currency, accountId })));
        out.ads.push(
          ...ads.map((x: any) => ({
            id: String(x.id),
            adsetId: String(x.adset_id),
            name: String(x.name ?? ''),
            status: x.effective_status ?? null,
            isVideo: !!x.creative?.video_id || x.creative?.object_type === 'VIDEO',
          })),
        );
        out.adsetDays.push(...adsetRows.map((r) => ({ ...toDay(r, 'adset', currency), accountId })));
        out.adDays.push(...adRows.map((r) => toDay(r, 'ad', currency)));
        read++;
      } catch (e) {
        firstError ??= e;
        failed.push(act.replace(/^act_/, ''));
      }
    }
    if (!read && firstError) throw firstError;
    if (failed.length) {
      out.failed = failed;
      out.failedWhy = firstError instanceof Error ? firstError.message : null;
    }
    return out;
  }

  /**
   * How many people saw each ad set and each ad over a whole window, as Meta counts them (no `time_increment`: somebody
   * who saw an ad on three days is one person; the days added up would count three). `account`: one ad account, else
   * every one; `adset`: that ad set and its ads alone. An account that cannot be read is left out; all of them failing
   * is an error. Read by ./modules/ads.ts › reachOf.
   */
  if (action === 'reach') {
    const a = (args ?? {}) as { from?: string; to?: string; account?: string | null; adset?: string | null };
    const re = /^\d{4}-\d{2}-\d{2}$/;
    if (!a.from || !a.to || !re.test(a.from) || !re.test(a.to)) throw new AppError('bad_request', 'Dates invalides');
    if (a.adset && !/^\d{3,25}$/.test(a.adset)) throw new AppError('bad_request', 'Ad set invalide');
    const base = { time_range: JSON.stringify({ since: a.from, until: a.to }), limit: '500' };
    const out = { sets: {} as Record<string, number>, ads: {} as Record<string, number> };
    const people = (v: unknown) => Math.round(Number(v) || 0);
    let read = 0;
    let firstError: unknown = null;
    for (const of of a.adset ? [a.adset] : a.account ? acts.filter((x) => x === actOf(a.account!)) : acts)
      try {
        const [sets, ads] = await Promise.all([
          all(`${of}/insights`, { ...base, level: 'adset', fields: 'adset_id,reach' }, token),
          all(`${of}/insights`, { ...base, level: 'ad', fields: 'ad_id,reach' }, token),
        ]);
        for (const r of sets) if (r?.adset_id && people(r.reach)) out.sets[String(r.adset_id)] = people(r.reach);
        for (const r of ads) if (r?.ad_id && people(r.reach)) out.ads[String(r.ad_id)] = people(r.reach);
        read++;
      } catch (e) {
        firstError ??= e;
      }
    if (!read && firstError) throw firstError;
    return out;
  }

  // ---- Pilot Ads (./modules/adsmgr.ts, ./modules/adslaunch.ts) ----
  /**
   * campaigns, ad sets and ads with their budget and state, and each ad account's health (paid, limit, spent).
   * `complete`: the accounts read whole (no list cut at the last page read): what Meta no longer gives there was deleted.
   */
  if (action === 'structure') {
    const out = { accounts: [] as any[], campaigns: [] as any[], adsets: [] as any[], ads: [] as any[], complete: [] as string[] };
    for (const act of acts) {
      try {
        const [account, campaigns, adsets, ads] = await Promise.all([
          graph(act, { fields: 'name,currency,account_status,disable_reason,spend_cap,amount_spent,balance,min_daily_budget' }, token),
          all(`${act}/campaigns`, { fields: 'id,name,objective,effective_status,daily_budget,bid_strategy', limit: '200' }, token, 10),
          all(`${act}/adsets`, { fields: 'id,name,campaign_id,effective_status,daily_budget', limit: '200' }, token, 20),
          all(`${act}/ads`, { fields: 'id,name,adset_id,effective_status,creative{object_type,video_id}', limit: '200' }, token, 30),
        ]);
        const id = act.replace(/^act_/, '');
        out.accounts.push({ id, name: String(account?.name ?? ''), currency: String(account?.currency ?? 'USD').toUpperCase(), status: Number(account?.account_status ?? 0), disableReason: Number(account?.disable_reason ?? 0), spendCap: cents(account?.spend_cap), spent: cents(account?.amount_spent), balance: cents(account?.balance), minDaily: cents(account?.min_daily_budget) });
        out.campaigns.push(...campaigns.map((c: any) => ({ id: String(c.id), accountId: id, name: String(c.name ?? ''), objective: c.objective ?? null, status: c.effective_status ?? null, dailyBudgetCents: cents(c.daily_budget), bidStrategy: c.bid_strategy ?? null })));
        out.adsets.push(...adsets.map((x: any) => ({ id: String(x.id), accountId: id, campaignId: String(x.campaign_id ?? ''), name: String(x.name ?? ''), status: x.effective_status ?? null, dailyBudgetCents: cents(x.daily_budget) })));
        out.ads.push(...ads.map((x: any) => ({ id: String(x.id), adsetId: String(x.adset_id ?? ''), name: String(x.name ?? ''), status: x.effective_status ?? null, isVideo: !!x.creative?.video_id || x.creative?.object_type === 'VIDEO' })));
        if (campaigns.length < 10 * 200 && adsets.length < 20 * 200 && ads.length < 30 * 200) out.complete.push(id);
      } catch {
        // an account that cannot be read is left out (the others still count)
      }
    }
    return out;
  }

  // ---- « Pubs faites à la main » (./modules/adsmgr.ts › handRun): the Pilotix lists on ad sets made in Meta ----
  /** the ad account the Pilotix lists are made in (eventAudience below): the only one whose ad sets can use them */
  const listAct = acts.includes(actOf(String(meta.adAccountId))) ? actOf(String(meta.adAccountId)) : acts[0];
  const idsOf = (v: unknown): string[] => (Array.isArray(v) ? v.map((x: any) => String(x?.id ?? '')).filter(Boolean) : []);
  /**
   * Every ad set of that ad account still in use (archived and deleted ones are left out): when Meta made it, its
   * state, and the custom audiences it leaves out and those it targets (a list is never both).
   */
  if (action === 'handAdsets') {
    const rows = await all(`${listAct}/adsets`, { fields: 'id,name,campaign{name},created_time,effective_status,targeting', limit: '100' }, token, 20);
    return {
      account: listAct.replace(/^act_/, ''),
      adsets: rows
        .filter((x: any) => !['DELETED', 'ARCHIVED'].includes(String(x?.effective_status ?? '')))
        .map((x: any) => ({
          id: String(x.id),
          name: String(x.name ?? ''),
          campaign: String(x.campaign?.name ?? ''),
          status: x.effective_status ? String(x.effective_status) : null,
          // Meta writes « 2026-11-20T18:30:00+0100 »: the colon makes it a time every reader takes
          created: x.created_time ? String(x.created_time).replace(/([+-]\d{2})(\d{2})$/, '$1:$2') : null,
          excluded: idsOf(x.targeting?.excluded_custom_audiences),
          included: idsOf(x.targeting?.custom_audiences),
        })),
    };
  }
  /**
   * The lists one ad set misses, put into its exclusions. Meta takes a targeting whole: the one it has now is read and
   * sent back with the lists added, nothing else changed. A list the ad set targets is not left out. Only an ad set of
   * the lists' ad account (a list cannot be used in another one).
   */
  if (action === 'handAdd') {
    const a = (args ?? {}) as { id?: string; audiences?: string[] };
    if (!a.id || !/^\d{6,25}$/.test(a.id)) throw new AppError('bad_request', 'Ad set invalide');
    const want = [...new Set((a.audiences ?? []).map(String))].filter((x) => /^\d{5,25}$/.test(x));
    if (!want.length) return { added: 0 };
    const r = await graph(a.id, { fields: 'account_id,targeting' }, token);
    if (actOf(String(r?.account_id ?? '')) !== listAct) throw new AppError('bad_request', 'Cet ad set n’est pas dans le compte pub des listes Pilotix.');
    const targeting = (r?.targeting ?? {}) as Record<string, unknown>;
    const had = idsOf(targeting.excluded_custom_audiences);
    const targeted = new Set(idsOf(targeting.custom_audiences));
    const add = want.filter((x) => !had.includes(x) && !targeted.has(x));
    if (!add.length) return { added: 0 };
    await post(a.id, { targeting: { ...targeting, excluded_custom_audiences: [...had, ...add].map((id) => ({ id })) } }, token);
    return { added: add.length };
  }

  // ---- URL parameters on ads made by hand (./modules/adsmgr.ts › tagRun) ----
  /**
   * Every ad of the shop's ad accounts still in use (archived and deleted ones are left out): when Meta made it, its
   * state, whether its orders would not know it (a website link without the ids), the kind of its créa and where it
   * sends people (./modules/adlinks.ts links its ad set to that page's product). An account that cannot be read is left
   * out; all of them failing is an error.
   */
  if (action === 'tagAds') {
    const out: { id: string; name: string; campaign: string; adsetId: string; status: string | null; created: string | null; needs: boolean; kind: string; empty: boolean; link: string | null; story: string | null }[] = [];
    let read = 0;
    let firstError: unknown = null;
    for (const act of acts) {
      try {
        const rows = await all(
          `${act}/ads`,
          { fields: 'id,name,adset_id,created_time,effective_status,campaign{name},adset{destination_type},creative{url_tags,object_story_spec,object_story_id,effective_object_story_id,asset_feed_spec,product_set_id,template_url_spec,source_instagram_media_id}', limit: '50' },
          token,
          40,
        );
        for (const x of rows) {
          if (['DELETED', 'ARCHIVED'].includes(String(x?.effective_status ?? ''))) continue;
          out.push({
            id: String(x.id),
            name: String(x.name ?? ''),
            campaign: String(x.campaign?.name ?? ''),
            adsetId: String(x.adset_id ?? ''),
            status: x.effective_status ? String(x.effective_status) : null,
            created: x.created_time ? String(x.created_time).replace(/([+-]\d{2})(\d{2})$/, '$1:$2') : null,
            needs: needsTags(x.creative, x.adset?.destination_type),
            kind: tagKindOf(x.creative),
            // nothing in its URL parameters: Meta adds its own numbers to the link (./modules/landing.ts › metaIdsOf reads them)
            empty: creaEmpty(x.creative),
            // where it sends people (an existing post: null, Meta keeps the link on the post): ./modules/adlinks.ts
            link: creativeLink(x.creative),
            // the post Meta shows it with: the comments under the ad come on it (./modules/cm.ts finds their product)
            story: x.creative?.effective_object_story_id ? String(x.creative.effective_object_story_id) : x.creative?.object_story_id ? String(x.creative.object_story_id) : null,
          });
        }
        read++;
      } catch (e) {
        firstError ??= e;
      }
    }
    if (!read && firstError) throw firstError;
    return { ads: out };
  }
  /**
   * One ad gets the URL parameters. Meta keeps a créa as it was made, so Pilotix makes a copy of it with the parameters
   * (./modules/pilotads.ts › taggedCopy) and puts it on the same ad: same ad, same ad set, Meta checks the ad again.
   * Several texts, videos or formats ('feed') go on the ad only when Meta's copy shows exactly the same pieces. A flexible
   * ad keeps its groups on the ad itself: they are read before and after, and if they changed, the old créa is put back.
   * Only an ad Meta has not shown yet: once shown, a new créa sends it back to Meta's check and starts its learning
   * again (Meta AI, 21 Nov 2026), so it is left as it is ('running').
   * Not done: `why` says the kind Pilotix does not copy (for a 'feed': not copied safely, the ad is as it was), 'tagged'
   * (it has them by now), 'running' (Meta has shown it already), or 'post' (an existing post: Meta answered with a créa
   * that still has no parameters).
   */
  if (action === 'tagAd') {
    const a = (args ?? {}) as { id?: string };
    if (!a.id || !/^\d{6,25}$/.test(a.id)) throw new AppError('bad_request', 'Pub invalide');
    const ad = await graph(
      a.id,
      { fields: 'account_id,name,creative{id,name,url_tags,object_story_spec,object_story_id,asset_feed_spec,product_set_id,template_url_spec,source_instagram_media_id,degrees_of_freedom_spec,contextual_multi_ads,instagram_user_id}' },
      token,
    );
    const act = actOf(String(ad?.account_id ?? ''));
    if (!acts.includes(act)) throw new AppError('bad_request', 'Cette pub n’est pas dans un compte pub relié à la boutique.');
    const c = ad?.creative ?? {};
    if (!adTagsLack(c).length) return { done: false, why: 'tagged' };
    const kind = tagKindOf(c);
    const body = taggedCopy(c, `${String(c.name || ad?.name || 'Pub')} · paramètres d’URL`);
    if (!body) return { done: false, why: kind };
    // already shown (even once): left as it is, its learning is worth more than the parameters
    const seen = await graph(`${a.id}/insights`, { fields: 'impressions', date_preset: 'maximum' }, token);
    if ((Array.isArray(seen?.data) ? seen.data : []).some((r: any) => Number(r?.impressions) > 0)) return { done: false, why: 'running' };
    // the ad's flexible groups, read apart ('' : none; null : Meta did not say — a 'feed' is then left as it is)
    const groupsOf = async (): Promise<string | null> => {
      try {
        return groupsKey((await graph(a.id!, { fields: 'creative_asset_groups_spec' }, token))?.creative_asset_groups_spec);
      } catch (e) {
        // Meta busy, out of reach or the key over: said as such (the next run tries again), never « not copied »
        if ((e as AppError)?.code === 'conflict' || /injoignable|jeton Meta/i.test(String((e as Error)?.message ?? ''))) throw e;
        return null;
      }
    };
    const groups = await groupsOf();
    if (kind === 'feed' && groups === null) return { done: false, why: 'feed' };
    const made = String((await post(`${act}/adcreatives`, body, token))?.id ?? '');
    // an existing post: Meta may answer with the créa the post already has, still without the parameters
    if (!made || made === String(c.id ?? '')) return { done: false, why: kind === 'feed' ? 'feed' : 'post' };
    const back = await graph(made, { fields: kind === 'feed' ? 'url_tags,asset_feed_spec' : 'url_tags' }, token);
    if (kind === 'feed') {
      if (adTagsLack(back).length || feedKey(back?.asset_feed_spec) !== feedKey(c.asset_feed_spec)) return { done: false, why: 'feed' };
    } else if (tagsLack(back?.url_tags).length) return { done: false, why: 'post' };
    await post(a.id, { creative: { creative_id: made } }, token);
    if (groups) {
      const after = await groupsOf();
      if (after !== groups) {
        // the groups changed: the ad gets its old créa back, as it was
        await post(a.id, { creative: { creative_id: String(c.id) } }, token);
        return { done: false, why: 'feed' };
      }
    }
    return { done: true, creativeId: made };
  }

  /** an empty campaign (Lancer une pub › « Campagne vide »): its body comes from ./modules/pilotads.ts › emptyCampaign */
  if (action === 'create') {
    const a = (args ?? {}) as { accountId?: string; body?: Record<string, unknown> };
    const act = a.accountId ? actOf(a.accountId) : acts[0];
    if (!acts.includes(act)) throw new AppError('bad_request', 'Ce compte pub n’est pas relié à la boutique.');
    if (!a.body || typeof a.body.name !== 'string') throw new AppError('bad_request', 'Campagne invalide');
    const r = await post(`${act}/campaigns`, a.body, token);
    return { id: String(r.id) };
  }

  /** deleted on Meta for good (a campaign takes its ad sets and ads with it, an ad set its ads): the owner only, see ./modules/adstree.ts */
  if (action === 'delete') {
    const a = (args ?? {}) as { id?: string };
    if (!a.id || !/^\d{6,25}$/.test(a.id)) throw new AppError('bad_request', 'Objet Meta invalide');
    await post(a.id, { status: 'DELETED' }, token);
    return { ok: true };
  }

  /** pause, start again, or a new daily budget (cents, the account's money); Meta's answer is read back */
  if (action === 'update') {
    // level 'ad': one ad turned on or off (an ad has no budget of its own to read back)
    const a = (args ?? {}) as { id?: string; status?: 'ACTIVE' | 'PAUSED'; dailyBudgetCents?: number; level?: 'campaign' | 'adset' | 'ad' };
    if (!a.id || !/^\d{6,25}$/.test(a.id)) throw new AppError('bad_request', 'Objet Meta invalide');
    const body: Record<string, unknown> = {};
    if (a.status) body.status = a.status;
    if (a.dailyBudgetCents && a.level !== 'ad') body.daily_budget = Math.round(a.dailyBudgetCents);
    if (!Object.keys(body).length) throw new AppError('bad_request', 'Rien à changer');
    await post(a.id, body, token);
    const r = await graph(a.id, { fields: a.level === 'ad' ? 'effective_status' : 'effective_status,daily_budget' }, token);
    return { status: r.effective_status ?? null, dailyBudgetCents: a.level === 'ad' ? null : cents(r.daily_budget) };
  }

  /** a copy of an ad set or a campaign with all its ads, PAUSED (Meta's copies) */
  if (action === 'copy') {
    const a = (args ?? {}) as { id?: string; level?: 'adset' | 'campaign' };
    if (!a.id || !/^\d{6,25}$/.test(a.id)) throw new AppError('bad_request', 'Objet Meta invalide');
    const r = await post(`${a.id}/copies`, { deep_copy: true, status_option: 'PAUSED', rename_options: { rename_suffix: ' · copie' } }, token);
    return { id: String(r.copied_adset_id ?? r.copied_campaign_id ?? r.ad_object_ids?.[0]?.copied_id ?? '') };
  }

  /**
   * A launch: the photos first (their bytes, from the shop's library), the videos (Meta downloads them from Pilotix),
   * then the campaign, its ad sets, the créas and the ads, all PAUSED. `done` holds the ids of an earlier try: a retry
   * goes on where it stopped and creates nothing twice. Never throws halfway: it answers with the ids made and the error.
   */
  if (action === 'launch') {
    const a = (args ?? {}) as { plan: LaunchPlan; accountId?: string; done?: Record<string, string> };
    const act = a.accountId ? actOf(a.accountId) : acts[0];
    if (!acts.includes(act)) throw new AppError('bad_request', 'Ce compte pub n’est pas relié à la boutique.');
    const ids: Record<string, string> = { ...(a.done ?? {}) };
    let step = 'images';
    try {
      for (const im of a.plan.images ?? []) {
        if (ids[`image:${im.key}`]) continue;
        const row = (await ctx.db.query(`SELECT ${im.col === 'thumb' ? 'thumb' : 'jpeg'} AS b FROM cm_media WHERE id = $1`, [im.mediaId]))[0];
        if (!row?.b) throw new AppError('bad_request', 'Une photo n’est plus dans la bibliothèque : choisissez-la à nouveau.');
        const r = await post(`${act}/adimages`, { bytes: String(row.b) }, token);
        const hash = (Object.values(r?.images ?? {})[0] as { hash?: string } | undefined)?.hash;
        if (!hash) throw new AppError('bad_request', 'Meta n’a pas pris la photo.');
        ids[`image:${im.key}`] = String(hash);
      }
      step = 'videos';
      for (const c of a.plan.creatives) {
        if (!c.video || ids[`video:${c.video.key}`]) continue;
        const v = await post(`${act}/advideos`, { file_url: c.video.url, name: String(c.body.name ?? 'video') }, token);
        ids[`video:${c.video.key}`] = String(v.id);
      }
      // a video is ready a little after: wait up to 90 s for each one
      for (const k of Object.keys(ids).filter((x) => x.startsWith('video:'))) {
        for (let t = 0; t < 18; t++) {
          const st = await graph(ids[k], { fields: 'status' }, token);
          if (st?.status?.video_status === 'ready') break;
          if (st?.status?.video_status === 'error') throw new AppError('bad_request', 'Meta n’a pas pu lire la vidéo.');
          await new Promise((r) => setTimeout(r, 5_000));
        }
      }
      step = 'campaign';
      if (!ids.campaign) ids.campaign = String((await post(`${act}/campaigns`, fill(a.plan.campaign, ids) as Record<string, unknown>, token)).id);
      step = 'adsets';
      for (const x of a.plan.adsets) if (!ids[`adset:${x.key}`]) ids[`adset:${x.key}`] = String((await post(`${act}/adsets`, fill(x.body, ids) as Record<string, unknown>, token)).id);
      step = 'creatives';
      for (const x of a.plan.creatives) if (!ids[`creative:${x.key}`]) ids[`creative:${x.key}`] = String((await post(`${act}/adcreatives`, fill(x.body, ids) as Record<string, unknown>, token)).id);
      step = 'ads';
      for (const x of a.plan.ads)
        if (!ids[`ad:${x.key}`]) ids[`ad:${x.key}`] = String((await post(`${act}/ads`, { ...(fill(x.body, ids) as Record<string, unknown>), adset_id: ids[`adset:${x.adset}`], creative: { creative_id: ids[`creative:${x.creative}`] } }, token)).id);
      return { ids, error: null, step: 'done' };
    } catch (e: any) {
      return { ids, error: String(e?.message ?? e), step };
    }
  }

  /** turns on what a launch made: the campaign, then its ad sets, then the ads */
  if (action === 'activate') {
    const a = (args ?? {}) as { ids?: string[] };
    for (const id of a.ids ?? []) if (/^\d{6,25}$/.test(id)) await post(id, { status: 'ACTIVE' }, token);
    return { ok: true };
  }

  /** an instant form on the Page (lead ads): with the Page's own token, read from the person's token */
  if (action === 'leadform') {
    const a = (args ?? {}) as { pageId?: string; body?: Record<string, unknown> };
    if (!a.pageId || !/^\d{5,25}$/.test(a.pageId) || !a.body) throw new AppError('bad_request', 'Page invalide');
    const page = await graph(a.pageId, { fields: 'access_token' }, token);
    if (!page?.access_token) throw new AppError('bad_request', 'Pilotix ne peut pas gérer cette Page : reliez-la à nouveau (Pilot AI › Comptes).');
    const r = await post(`${a.pageId}/leadgen_forms`, a.body, String(page.access_token));
    return { id: String(r.id) };
  }

  /** Algeria's regions as Meta names them (their keys are kept, not their names) */
  if (action === 'geo') {
    const r = await graph('search', { type: 'adgeolocation', location_types: JSON.stringify(['region']), country_code: 'DZ', limit: '100', q: String((args as any)?.q ?? '') }, token);
    return { regions: (r.data ?? []).filter((x: any) => x.type === 'region').map((x: any) => ({ key: String(x.key), name: String(x.name) })) };
  }

  /**
   * An audience from the shop's own customers: phones hashed here (SHA-256 of 213XXXXXXXXX), never sent in clear.
   * A new list is made and filled. A list Meta already has is REPLACED by tonight's whole list (Meta's « replace »,
   * one session for the whole list): Meta writes that this call leaves the ad sets using the list out of the learning
   * phase, when its « add » may send them back into it; and a number that left the list (an order no longer fake)
   * leaves Meta's too. `busy`: Meta is still working on the list's last update, nothing was sent (the next night
   * sends it again). A list deleted at Meta is made again (`remade`), so the next ad sets still leave these people out.
   */
  if (action === 'audience') {
    const a = (args ?? {}) as { name?: string; metaId?: string | null; phones?: string[] };
    const hashed = (a.phones ?? []).map((p) => [createHash('sha256').update(p).digest('hex')]);
    const make = async () => String((await post(`${acts[0]}/customaudiences`, { name: String(a.name ?? 'Pilotix').slice(0, 100), subtype: 'CUSTOM', customer_file_source: 'USER_PROVIDED_ONLY', description: 'Pilotix' }, token)).id);
    const send = async (id: string, replace: boolean) => {
      // a replace is one session (10 000 numbers a batch); its number is ours, unique in the ad account
      const session = replace ? Date.now() * 1000 + Math.floor(Math.random() * 1000) : null;
      let received = 0;
      for (let k = 0; k < hashed.length; k += 10_000) {
        const body: Record<string, unknown> = { payload: { schema: ['PHONE'], data: hashed.slice(k, k + 10_000) } };
        if (session) body.session = { session_id: session, batch_seq: k / 10_000 + 1, last_batch_flag: k + 10_000 >= hashed.length, estimated_num_total: hashed.length };
        const r = await post(`${id}/${replace ? 'usersreplace' : 'users'}`, body, token);
        // « replace » answers the session's count so far, « add » the batch's
        received = replace ? Math.max(received, Number(r.num_received ?? 0)) : received + Number(r.num_received ?? 0);
      }
      return received;
    };
    if (!a.metaId) {
      const id = await make();
      return { id, received: await send(id, false) };
    }
    try {
      return { id: a.metaId, received: await send(a.metaId, true) };
    } catch (e) {
      if (audienceBusy(e)) return { id: a.metaId, received: 0, busy: true };
      if (!metaGone(e)) throw e;
      const id = await make();
      return { id, received: await send(id, false), remade: true };
    }
  }

  /** people who look like the shop's delivered customers (1 % of Algeria by default) */
  if (action === 'lookalike') {
    const a = (args ?? {}) as { seedId?: string; ratio?: number; name?: string };
    if (!a.seedId) throw new AppError('bad_request', 'Audience de départ manquante');
    const r = await post(`${acts[0]}/customaudiences`, { name: String(a.name ?? 'Pilotix · comme mes clients livrés').slice(0, 100), subtype: 'LOOKALIKE', origin_audience_id: a.seedId, lookalike_spec: { country: 'DZ', ratio: Math.min(0.2, Math.max(0.01, a.ratio ?? 0.01)) } }, token);
    return { id: String(r.id) };
  }

  /**
   * A list Meta fills by itself (a website audience): the browsers one of the shop's pixels saw doing `event` in the
   * last `days` days. The landing pages' server sends those events (« FakeOrder », « Competitor »); nothing is uploaded
   * here, only the rule. Made once, in the ad account new ads start from; an id Meta no longer knows (deleted there) is
   * made again; `refresh`: the shop's pixels changed, the rule is sent again. `partial`: Meta did not take every pixel
   * (one this ad account cannot read), the list follows the others.
   */
  if (action === 'eventAudience') {
    const a = (args ?? {}) as { name?: string; event?: string; pixels?: string[]; days?: number; metaId?: string | null; refresh?: boolean };
    const event = String(a.event ?? '');
    const pixels = [...new Set((a.pixels ?? []).map((p) => String(p)))].filter((p) => /^\d{5,20}$/.test(p)).slice(0, 10);
    if (!/^[A-Za-z][A-Za-z0-9_]{1,39}$/.test(event) || !pixels.length) throw new AppError('bad_request', 'Liste Meta : il manque l’événement ou le pixel.');
    const seconds = Math.min(180, Math.max(1, Math.round(Number(a.days) || 180))) * 86_400;
    const ruleOf = (list: string[]) => ({
      inclusions: {
        operator: 'or',
        rules: list.map((id) => ({ event_sources: [{ id, type: 'pixel' }], retention_seconds: seconds, filter: { operator: 'and', filters: [{ field: 'event', operator: 'eq', value: event }] } })),
      },
    });
    // the ad account a launch goes to (the one the ad sets leaving this list out are made in)
    const act = acts.includes(actOf(String(meta.adAccountId))) ? actOf(String(meta.adAccountId)) : acts[0];
    // not a « no » to this list: Meta is out of reach, limits the requests, or the key is over. Told as it is.
    const later = (e: any) => e?.code === 'conflict' || /jeton Meta|injoignable/i.test(String(e?.message ?? ''));
    const known = a.metaId && /^\d{5,25}$/.test(String(a.metaId)) ? String(a.metaId) : null;
    if (known) {
      let there = true;
      try {
        await graph(known, { fields: 'id' }, token);
      } catch (e: any) {
        if (later(e) || !/does not exist|unsupported (get|post) request|cannot be loaded/i.test(String(e?.message ?? ''))) throw e;
        there = false;
      }
      if (there) {
        if (!a.refresh) return { id: known, made: false, partial: false };
        try {
          await post(known, { rule: ruleOf(pixels) }, token);
          return { id: known, made: false, partial: false };
        } catch (e: any) {
          if (later(e)) throw e;
          return { id: known, made: false, partial: true };
        }
      }
    }
    // prefill: the browsers Meta already saw doing it before today count too (Meta's own example writes it « 1 »)
    const make = async (list: string[]) => String((await post(`${act}/customaudiences`, { name: String(a.name ?? 'Pilotix').slice(0, 100), description: 'Pilotix', rule: ruleOf(list), prefill: 1 }, token)).id);
    try {
      return { id: await make(pixels), made: true, partial: false };
    } catch (e: any) {
      if (pixels.length < 2 || later(e)) throw e;
      // one of the pixels is not this ad account's: the main one alone
      return { id: await make(pixels.slice(0, 1)), made: true, partial: true };
    }
  }

  throw new AppError('bad_request', `Action Meta inconnue : ${action}`);
}
