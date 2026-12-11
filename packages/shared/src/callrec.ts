// Call recording, step 1: the phone check (the owner, 11 Dec 2026: « A and the app check »). Before Pilotix records the
// calls, each agent's phone is checked in the Pilotix Android app (Mon profil › Appels): may the app read the calls list,
// does the phone's own recorder save each call, and can Pilotix read that file. The managers see every phone in
// Confirmation › Réglages › « Enregistrement des appels » (core modules/callrec.ts).
// Android lets no app record a call itself: Pilotix can only take the file the phone's own recorder made. An iPhone never
// gives it; Google's « Téléphone » app keeps its recordings in its own locked space.
// Nothing here carries a phone number or a file name: only the phone's make, the time and length of the last call, and
// the recording's folder, kind and length.

/** The people who call customers: who does the check, who is in the managers' list (their own roles, not what they include). */
export const CALLERS = ['confirmation', 'suivi', 'agent_manager', 'sav', 'cm'] as const;

/** Google's « Téléphone » app: its recordings stay in its own space, where no other app can read them. */
export const GOOGLE_DIALER = 'com.google.android.dialer';

/** ok: Pilotix can take the phone's recordings · blocked: the phone keeps them from Pilotix · iphone: never possible */
export const PHONE_CHECK_STATUSES = ['ok', 'blocked', 'iphone'] as const;
export type PhoneCheckStatus = (typeof PHONE_CHECK_STATUSES)[number];

/** Why a phone is blocked: Google's app · no recording after a call (its recorder is off, or saves where no app sees) · a file Pilotix may not open */
export const PHONE_CHECK_REASONS = ['google_dialer', 'no_recording', 'unreadable'] as const;
export type PhoneCheckReason = (typeof PHONE_CHECK_REASONS)[number];

/** What the app's check gives (mobile/…/CallRecPlugin.java): never a number, never a file name. */
export interface PhoneFacts {
  brand?: string;
  model?: string;
  /** Android's version (« 14 ») and its level (34) */
  android?: string;
  sdk?: number;
  /** the phone's calling app (its package) and its name */
  dialer?: string;
  dialerName?: string;
  /** may the app read the calls list / the phone's audio files */
  calls?: 'granted' | 'denied' | 'prompt';
  audio?: 'granted' | 'denied' | 'prompt';
  /** the last call that was answered (at least a few seconds), in the last day */
  call?: { at: number; seconds: number; out: boolean } | null;
  /** the recording made around that call: its folder, kind (m4a…), length, size, and whether Pilotix could open it */
  recording?: { folder?: string | null; ext?: string | null; seconds?: number | null; bytes?: number | null; readable: boolean } | null;
}

/** What is still to do before the check can say anything: allow the calls, allow the audio files, make a test call. */
export type PhoneCheckMissing = 'calls' | 'audio' | 'call';

export type PhoneVerdict = { status: PhoneCheckStatus; reason: PhoneCheckReason | null } | { missing: PhoneCheckMissing };

/**
 * The check's answer from the app's facts: a result to save (ok / blocked and why), or what is still missing. A phone
 * whose calling app is Google's is blocked at once (its recordings are never reachable, no test call needed).
 */
export function phoneVerdict(f: PhoneFacts): PhoneVerdict {
  if (f.calls !== 'granted') return { missing: 'calls' };
  if (f.audio !== 'granted') return { missing: 'audio' };
  if (f.recording) return f.recording.readable ? { status: 'ok', reason: null } : { status: 'blocked', reason: 'unreadable' };
  if (f.dialer === GOOGLE_DIALER) return { status: 'blocked', reason: 'google_dialer' };
  if (!f.call) return { missing: 'call' };
  return { status: 'blocked', reason: 'no_recording' };
}

/** The limits of what a check may send (core `callrec.report`). */
export const PHONE_CHECK_LIMITS = {
  brandMax: 40,
  modelMax: 60,
  osMax: 40,
  dialerMax: 120,
  dialerNameMax: 60,
  folderMax: 120,
  extMax: 8,
  /** people a manager asks at once (« Demander le test ») */
  askMax: 200,
} as const;

/** One person in the managers' list: his phone's last check, or null (not done yet: « En attente »). */
export interface PhoneCheckRow {
  id: number;
  name: string;
  check: {
    status: PhoneCheckStatus;
    reason: PhoneCheckReason | null;
    brand: string | null;
    model: string | null;
    os: string | null;
    dialerName: string | null;
    at: string;
  } | null;
}

/** The order of the managers' list: what needs them first (not done, blocked, impossible), then the phones that are ready. */
export const PHONE_CHECK_ORDER: Record<PhoneCheckStatus | 'pending', number> = { pending: 0, blocked: 1, iphone: 2, ok: 3 };
