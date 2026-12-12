// Call recording, step 1: the phone check, inside the Pilotix Android app (mobile/…/CallRecPlugin.java). The page asks the
// app what the phone allows and whether its own recorder saved the last call where Pilotix can read it
// (shared callrec.ts › phoneVerdict decides). Nothing the app gives carries a phone number or a file name.
// Android lets no app record a call itself; an iPhone never gives its recordings to an app.
import type { PhoneFacts } from '@pilotix/shared';
import { isIos } from './waShare';

type Cap = { PluginHeaders?: { name: string; methods?: { name: string }[] }[]; nativePromise?: (plugin: string, method: string, options?: object) => Promise<unknown> };
const cap = () => (typeof window === 'undefined' ? undefined : (window as unknown as { Capacitor?: Cap }).Capacitor);
const hasPlugin = () => !!cap()?.PluginHeaders?.some((h) => h.name === 'CallRec') && !!cap()?.nativePromise;
const native = <T>(method: string, options: object = {}) => cap()!.nativePromise!('CallRec', method, options) as Promise<T>;
/** inside the Pilotix app (mobile/capacitor.config.json adds « PilotixApp » to its user agent) */
const inApp = () => /\bPilotixApp\b/.test(navigator.userAgent);

/**
 * Where this page runs: the app with the check · an app made before it (to update) · an iPhone (never possible) · an
 * Android phone's browser (the check needs the app) · a computer.
 */
export type CheckPlace = 'app' | 'old-app' | 'iphone' | 'android-web' | 'pc';
export function checkPlace(): CheckPlace {
  if (hasPlugin()) return 'app';
  if (isIos()) return 'iphone';
  if (inApp()) return 'old-app';
  return /Android/i.test(navigator.userAgent) ? 'android-web' : 'pc';
}

/** What the phone allows now, its make and its calling app (no question asked). */
export const phoneFacts = () => native<PhoneFacts>('facts');
/** Asks the person for the calls list and the audio files (Android's two questions), then the same facts. */
export const askPhone = () => native<PhoneFacts>('ask');
/**
 * The whole check: the facts, the last answered call of the day and the recording made around it. `robot`: a phone
 * whose calling app is Google's, with the Pilotix robot on — the robot fetches the test call's recording (it takes the
 * screen a few seconds; the file is measured, never kept).
 */
export const checkPhone = (robot = false) => native<PhoneFacts>('check', { robot });
/** The Pilotix app's page in Android's settings (its permissions), after a « Don't allow » that Android remembers. */
export const openPhoneSettings = () => native<void>('openSettings');

/** An iPhone's version as Safari says it (« OS 17_5 » → « iOS 17.5 »), or null. */
export function iosVersion(): string | null {
  const m = /OS (\d+)[_.](\d+)/.exec(navigator.userAgent);
  return m ? `iOS ${m[1]}.${m[2]}` : null;
}

/** « samsung » + « SM-A155F » → « Samsung SM-A155F »: the make as the phone gives it, its first letter big when it is all small. */
export function phoneLabel(brand: string | null | undefined, model: string | null | undefined): string {
  const b = brand && brand === brand.toLowerCase() ? brand.charAt(0).toUpperCase() + brand.slice(1) : brand;
  return [b, model].filter(Boolean).join(' ');
}

// ---------------------------------------------------------------- step 2: the recordings (lib/callSync.ts)
/** One call with one of the agent's clients, as the app gives it (never another number, never a file's name). */
export interface PendingCall {
  /** the number, written like Pilotix writes it (0XXXXXXXXX) */
  phone: string;
  /** its start (ms), its length, who called whom */
  at: number;
  seconds: number;
  dir: 'out' | 'in';
  /** the recording the phone's recorder made of it (its id on the phone, size, kind, length) */
  rec?: { id: number; bytes: number; ext?: string; seconds?: number };
}

/** The app knows how to send the recordings (an app made before step 2 only checks the phone: to update). */
export const canSync = () => !!cap()?.PluginHeaders?.some((h) => h.name === 'CallRec' && !!h.methods?.some((m) => m.name === 'pending')) && !!cap()?.nativePromise;
/** How many calls were answered a few seconds since `since` (ms): no number is read. */
export const countCalls = (since: number, minSeconds: number) => native<{ count: number }>('count', { since, minSeconds });
/** The calls since `since` with these numbers only (the agent's clients), oldest first, each with its recording. */
export const pendingCalls = (since: number, numbers: string[], minSeconds: number) => native<{ calls: PendingCall[] }>('pending', { since, numbers, minSeconds });
/** A piece of one of those recordings, base64 (`bytes`: how many it holds; fewer at the file's end). */
export const readRec = (id: number, offset: number, length: number) => native<{ data: string; bytes: number }>('read', { id, offset, length });

// ---------------------------------------------------------------- the Pilotix robot (mobile/…/CallRobot.java)
/** How the robot's fetch ended: its file (a negative id, for readRec) or where it stopped and what the screen showed. */
export type RobotAnswer =
  | { ok: true; id: number; bytes: number; ext?: string; seconds?: number }
  | { ok?: false; step: string; reason: string; dump?: string };
/** Android's accessibility settings: « Pilotix — envoi des appels » to turn on. */
export const openRobotSettings = () => native<void>('openRobotSettings');
/** The robot takes this client call's recording from Google's « Téléphone » (it must be the newest call of the list). */
export const robotFetch = (c: { at: number; phone: string }) => native<RobotAnswer>('robot', { at: c.at, phone: c.phone });
/** A robot's file, once Pilotix has it: dropped from the phone (only the robot's own files, negative ids). */
export const forgetRec = (id: number) => native<void>('forget', { id });
