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
  /**
   * The Pilotix robot (12 Dec 2026, mobile/…/CallRobot.java), for a phone whose calling app is Google's: on (turned on
   * in Android's accessibility settings and running) · its test passed on this phone · where its test stopped, and what
   * the screen showed then (every digit hidden). Absent: an app made before the robot.
   */
  robot?: boolean;
  robotTested?: boolean;
  robotFail?: { step: string; reason: string } | null;
  robotDump?: string | null;
}

/** What is still to do before the check can say anything: allow the calls, allow the audio files, make a test call. */
export type PhoneCheckMissing = 'calls' | 'audio' | 'call';

export type PhoneVerdict = { status: PhoneCheckStatus; reason: PhoneCheckReason | null } | { missing: PhoneCheckMissing };

/**
 * The check's answer from the app's facts: a result to save (ok / blocked and why), or what is still missing. A phone
 * whose calling app is Google's is blocked at once (its recordings are never reachable, no test call needed), unless
 * the Pilotix robot is on: then its test call says (the robot's recording: ok).
 */
export function phoneVerdict(f: PhoneFacts): PhoneVerdict {
  if (f.calls !== 'granted') return { missing: 'calls' };
  if (f.audio !== 'granted') return { missing: 'audio' };
  if (f.recording) return f.recording.readable ? { status: 'ok', reason: null } : { status: 'blocked', reason: 'unreadable' };
  if (f.dialer === GOOGLE_DIALER && f.robot !== true) return { status: 'blocked', reason: 'google_dialer' };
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

// ------------------------------------------------------------------------------------------------ step 2: the recordings
// The owner, 11 Dec 2026: the agents' calls with their own clients (A), recorded by the phone's own recorder and sent by
// the Pilotix Android app (an iPhone: added by hand on the order). Kept in Pilotix's private R2 bucket, 30 days. Only the
// administrator (every call) and the chefs d'équipe / agent managers (their team) listen; never the seller. A confirmation
// agency's calls stay the agency's: the seller's people never hear them. Pilotix keeps who listened, and when (the admin
// sees it). Off until the space's administrator turns it on (after the ANPDP declaration and telling the clients).

/** The sizes of a recording on its way: pieces of 2 MB, 40 MB at most (about an hour); kept 30 days. */
export const CALLREC = {
  partBytes: 2_000_000,
  maxBytes: 40_000_000,
  keepDays: 30,
  /** the calls Pilotix sends: answered and at least this long */
  minSeconds: 5,
  /** the orders looked at for an agent's clients: those that came in this many days (and whose number he still sees) */
  clientDays: 60,
  /** a call is matched to the order whose call button the agent pressed this long before it, or up to 2 minutes after */
  tapBeforeMin: 15,
  tapAfterMin: 2,
  /** recordings one person sends in a day, at most, and their size (a busy agent's good-quality recorder: ~1 MB a minute) */
  perDay: 500,
  bytesPerDay: 1_000_000_000,
  /** a phone's clock this far from the server's (ms) is corrected (closer: kept as it is) */
  clockSlackMs: 120_000,
  /** a listen's link to the bucket works this long (s) */
  listenSeconds: 900,
  /** the listens log kept this long, then forgotten */
  listensKeepDays: 365,
} as const;

/** The kinds of sound file the phones' recorders make. */
export const CALL_EXTS = ['m4a', 'mp4', 'aac', 'amr', 'mp3', '3gp', 'ogg', 'opus', 'wav', 'webm'] as const;
export type CallExt = (typeof CALL_EXTS)[number];

/** The sound type of each kind (to play it in the browser). */
export const CALL_MIME: Record<CallExt, string> = {
  m4a: 'audio/mp4',
  mp4: 'audio/mp4',
  aac: 'audio/aac',
  amr: 'audio/amr',
  mp3: 'audio/mpeg',
  '3gp': 'audio/3gpp',
  ogg: 'audio/ogg',
  opus: 'audio/ogg',
  wav: 'audio/wav',
  webm: 'audio/webm',
};

/** One recording on an order, as the people who may listen see it (no link: listening asks for one, and is written down). */
export interface CallRecRow {
  id: number;
  agent: string;
  dir: 'out' | 'in';
  at: string;
  seconds: number;
  source: 'android' | 'upload';
  /** the file's kind: a few (AMR) no browser plays */
  ext: CallExt;
}

/** One line of « Qui a écouté » (the administrator's): who, when, which call. */
export interface CallListenRow {
  at: string;
  who: string;
  agent: string;
  orderRef: string;
  callAt: string;
}

/**
 * The first bytes of a sound file the phones' recorders make: MP4 / M4A / 3GP (« ftyp »), AMR, MP3, AAC, Ogg / Opus,
 * WAV, WebM. Anything else is not a call's recording (the server refuses it).
 */
export function isSound(b: Uint8Array): boolean {
  if (b.length < 12) return false;
  const at = (i: number, s: string) => [...s].every((c, k) => b[i + k] === c.charCodeAt(0));
  if (at(4, 'ftyp')) return true;
  if (at(0, '#!AMR')) return true;
  if (at(0, 'ID3')) return true;
  // an MP3 or AAC (ADTS) frame: 11 bits set
  if (b[0] === 0xff && (b[1] & 0xe0) === 0xe0) return true;
  if (at(0, 'ADIF')) return true;
  if (at(0, 'OggS')) return true;
  if (at(0, 'RIFF') && at(8, 'WAVE')) return true;
  return b[0] === 0x1a && b[1] === 0x45 && b[2] === 0xdf && b[3] === 0xa3;
}

/** A recording's kind from a file's name or sound type (« appel.m4a », « audio/mpeg »), or null: not one Pilotix takes. */
export function callExtOf(name: string | null | undefined, type?: string | null): CallExt | null {
  const e = /\.([a-z0-9]{1,8})$/i.exec(String(name ?? ''))?.[1]?.toLowerCase();
  if (e && (CALL_EXTS as readonly string[]).includes(e)) return e as CallExt;
  const t = String(type ?? '').toLowerCase();
  const byType: Record<string, CallExt> = { 'audio/mp4': 'm4a', 'audio/x-m4a': 'm4a', 'audio/m4a': 'm4a', 'audio/aac': 'aac', 'audio/amr': 'amr', 'audio/mpeg': 'mp3', 'audio/mp3': 'mp3', 'audio/3gpp': '3gp', 'audio/ogg': 'ogg', 'audio/opus': 'opus', 'audio/wav': 'wav', 'audio/x-wav': 'wav', 'audio/webm': 'webm' };
  return byType[t] ?? null;
}

/** What the server answers when the app sends a call: kept (done), the pieces it already has (have), or why it is left. */
export interface CallRecStart {
  id: number | null;
  done: boolean;
  have: number[];
  /** off: recording is off · before: the call was made before it was turned on · old: too old or in the future ·
   *  notClient: not one of the agent's own clients (or not his order) */
  skip: null | 'off' | 'before' | 'old' | 'notClient';
}
