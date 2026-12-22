// P1-07c2a (D37 A): inside the Pilotix phone app, a login carries the app's Google Play Integrity proof, so the server
// knows it is the real app on a real phone (core appintegrity.ts, server integrity.ts). The page asks the server for a
// one-time number (/auth/app-nonce), the app's PlayIntegrity plugin asks Google for a proof that carries it (mobile/,
// P1-07c2b), and the login sends Google's token in the X-Pilotix-Integrity header. An app without the plugin, a
// browser, a refusal or a slow answer: the login goes without a proof, as before (the server decides what it gets).
import { appBridgeReady } from './appBridge';

/** The requests whose answer is a new shop login (server api.ts › signShop, through enter / proceed). */
export const PROOF_PATHS: ReadonlySet<string> = new Set([
  '/auth/login',
  '/auth/phone',
  '/auth/twostep',
  // turning it on gives this session a new token
  '/auth/twostep/confirm',
  '/auth/social',
  '/auth/pick',
  '/auth/switch',
  '/auth/add-store',
  '/auth/add-store/ticket',
  '/auth/signup/confirm',
  '/auth/delete-store',
  '/auth/door',
  '/rpc/me.password',
]);
/** The header the server reads (core PLAY_INTEGRITY.header). */
export const PROOF_HEADER = 'x-pilotix-integrity';
/** The plugin of the phone app and its method (mobile/, P1-07c2b). */
export const PROOF_PLUGIN = 'PlayIntegrity';
/** A proof not ready in this time: the login goes without it (Google usually answers in about a second). */
const WAIT_MS = 8000;

type Cap = { PluginHeaders?: { name: string }[]; nativePromise?: (plugin: string, method: string, options?: object) => Promise<unknown> };
const cap = () => (typeof window === 'undefined' ? undefined : (window as unknown as { Capacitor?: Cap }).Capacitor);
const hasPlugin = () => !!cap()?.PluginHeaders?.some((h) => h.name === PROOF_PLUGIN) && !!cap()?.nativePromise;

/**
 * The header of the app's proof for this request, or nothing (not a login, not in an app that can prove it, or no
 * proof in time). `nonce` asks the server for the one-time number. Never throws.
 */
export async function appProofHeader(path: string, nonce: () => Promise<{ nonce?: unknown }>): Promise<Record<string, string>> {
  if (!PROOF_PATHS.has(path) || typeof window === 'undefined' || !/\bPilotixApp\b/.test(navigator.userAgent)) return {};
  try {
    await appBridgeReady();
    if (!hasPlugin()) return {};
    const proof = (async (): Promise<Record<string, string>> => {
      const n = (await nonce())?.nonce;
      if (typeof n !== 'string') return {};
      const r = (await cap()!.nativePromise!(PROOF_PLUGIN, 'proof', { nonce: n })) as { token?: unknown } | null;
      return typeof r?.token === 'string' && r.token ? { [PROOF_HEADER]: r.token } : {};
    })();
    const late = new Promise<Record<string, string>>((ok) => setTimeout(() => ok({}), WAIT_MS));
    return await Promise.race([proof, late]);
  } catch {
    return {};
  }
}
