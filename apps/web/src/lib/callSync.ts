// Call recording, step 2 (the owner, 11 Dec 2026): the Pilotix Android app sends the phone's own recordings of the
// calls with the agent's own clients, by itself, on any connection (mobile data too). Every 2 minutes while the app is
// open, and when it comes back in front:
//  1. the phone says how many calls were answered a few seconds lately (no number) — none: nothing to do;
//  2. Pilotix gives the numbers of the agent's own clients (core callrec.clients, asked again every 10 minutes) — off:
//     nothing to do;
//  3. the phone gives the calls with those numbers only (any other call never leaves the phone's code), each with the
//     recording its recorder made;
//  4. each one ended 20 seconds ago or more is sent: whole when it is small, else in pieces of 2 MB (callrec.start,
//     part, finish). A call whose recorder made no file after 15 minutes is left.
// What was sent is kept in this phone (per space and person), so nothing goes twice; the server answers the same call
// again with what it has (a cut in the middle goes on where it stopped). Mon profil › Appels shows how it went.
// A phone whose calling app is Google's « Téléphone » (its recordings locked in that app): the Pilotix robot (12 Dec
// 2026, mobile/…/CallRobot.java) fetches the newest client call's recording a few seconds after it ends, when its test
// passed on this phone; then it goes like any other.
import { CALLREC, callExtOf, GOOGLE_DIALER, type CallRecStart } from '@pilotix/shared';
import { useSyncExternalStore } from 'react';
import { ApiError, rpc, sendClientReport } from './backend';
import { canSync, countCalls, forgetRec, pendingCalls, phoneFacts, readRec, robotFetch, type PendingCall, type RobotAnswer } from './callRec';
import { store } from './store';
import { whenApp } from './appBridge';

const TICK_MS = 2 * 60_000;
/** a recording still being written */
const SETTLE_MS = 20_000;
/** no file after this: the recorder made none */
const NO_REC_MS = 15 * 60_000;
/** how far back the phone's calls are looked at */
const LOOK_BACK_MS = 3 * 86_400_000;
const CLIENTS_MS = 10 * 60_000;
/** the phone gives 300 calls at a time at most, the oldest first (CallRecPlugin MAX_CALLS): a busy agent's newer calls
 *  are asked for next, up to this many times a round (12 Dec 2026: they waited a day or two before) */
const PAGE_CALLS = 300;
const PAGES = 10;
/** the robot: a few seconds after the call (Google's app finishes its file), within 10 minutes, twice at most */
const ROBOT_SETTLE_MS = 3000;
const ROBOT_MAX_MS = 10 * 60_000;
const ROBOT_TRIES = 2;
/** what only waits (a call going on, the screen off or locked, the robot busy): tried again, not counted */
const ROBOT_WAIT = new Set(['in-call', 'screen-off', 'locked', 'busy']);
/** not the robot's problem (another call came after this one, no call, the robot off here): no report */
const ROBOT_QUIET = new Set(['not-newest', 'no-call', 'not here', 'off']);

interface Kept {
  /** the calls handled (their start), with when */
  done: Record<string, number>;
  tries: Record<string, number>;
  /** the times the server could not take a call (an outage counts too): only to try it after the others */
  waits?: Record<string, number>;
  /** the robot's tries per call */
  robot?: Record<string, number>;
  /** sent today (the phone's day) */
  day: string;
  sent: number;
}

export interface SyncStatus {
  /** off: recording is off in this space · on: it runs · idle: not started (not in the app, not someone who calls) */
  state: 'idle' | 'off' | 'on';
  sent: number;
  /** the last round (ms), and its error when it failed */
  at: number | null;
  error: string | null;
  /** the robot's last stop: its step, why, when, and what the screen showed (every digit hidden), to copy for Claude */
  robot?: { at: number; step: string; reason: string; dump: string | null } | null;
}

let status: SyncStatus = { state: 'idle', sent: 0, at: null, error: null };
const subs = new Set<() => void>();
const tell = (s: Partial<SyncStatus>) => {
  status = { ...status, ...s };
  subs.forEach((f) => f());
};
/** How the sending goes on this phone (Mon profil › Appels). */
export const useCallSync = () =>
  useSyncExternalStore(
    (cb) => {
      subs.add(cb);
      return () => subs.delete(cb);
    },
    () => status,
  );

const today = () => new Date().toLocaleDateString('fr-CA');
const load = (key: string): Kept => {
  try {
    const v = JSON.parse(store.get(key) ?? '') as Kept;
    if (v && typeof v.done === 'object' && typeof v.tries === 'object') return v.day === today() ? v : { ...v, day: today(), sent: 0 };
  } catch {
    /* nothing kept yet */
  }
  return { done: {}, tries: {}, day: today(), sent: 0 };
};

let key = '';
let busy = false;
/** a round soon (the robot waits a few seconds after a call) */
let soon = 0;
const again = (ms: number) => {
  if (soon) return;
  soon = window.setTimeout(
    () => {
      soon = 0;
      if (busy) again(1000);
      else void round().catch(() => {});
    },
    Math.max(500, ms + 300),
  );
};
/** the robot's stops told to the Doctor: once an hour at most */
let robotToldAt = 0;
/** since: from when (Pilotix's clock) · skew: how far the phone's clock is from Pilotix's (ms, Pilotix's minus the phone's) */
let clients: { at: number; on: boolean; since: number; phones: string[]; skew: number } | null = null;

/**
 * Starts sending for this person in this space (the Pilotix Android app only; as soon as the page knows the app can:
 * lib/appBridge); the returned function stops it.
 */
export const startCallSync = (space: string, profileId: number): (() => void) => whenApp(canSync, () => run(space, profileId));

function run(space: string, profileId: number): () => void {
  if (!canSync()) return () => {};
  key = `callrec-sent-${space}-${profileId}`;
  clients = null;
  tell({ state: 'idle', sent: load(key).sent, at: null, error: null });
  const tick = () => void round().catch(() => {});
  const back = () => document.visibilityState === 'visible' && tick();
  const id = window.setInterval(tick, TICK_MS);
  const first = window.setTimeout(tick, 4000);
  document.addEventListener('visibilitychange', back);
  return () => {
    window.clearInterval(id);
    window.clearTimeout(first);
    document.removeEventListener('visibilitychange', back);
    key = '';
  };
}

/** Sends now (Mon profil › Appels, « Envoyer maintenant »). */
export const syncNow = () => round();

/** The round stops, nothing counted: no answer, the session to renew, the shop locked for a while, the app to update first (426). */
const stop = (e: unknown) => !(e instanceof ApiError) || e.status === 0 || e.status === 401 || e.status === 402 || e.status === 426;
/** The server's own problem (its storage, the bucket) or a clash: tried again many times; any other refusal 3 times. */
const serverSide = (e: unknown) => e instanceof ApiError && (e.status === 409 || e.status >= 500);
const TRIES = { refused: 3, server: 20 } as const;

async function round(): Promise<void> {
  if (!key || busy) return;
  busy = true;
  const k = key;
  try {
    const now = Date.now();
    const from = now - LOOK_BACK_MS;
    // on or off here, and my clients' numbers: asked again every 10 minutes
    if (!clients || now - clients.at > CLIENTS_MS) {
      const t0 = Date.now();
      const c = await rpc('callrec.clients', {}, null);
      // the phone's clock against Pilotix's, measured on this small answer (a phone set minutes ahead or behind)
      const skew = typeof c.now === 'number' ? Math.round(c.now - (t0 + Date.now()) / 2) : 0;
      clients = { at: now, on: c.on, since: c.since ? Date.parse(c.since) : 0, phones: c.phones, skew };
    }
    if (!clients.on) return void tell({ state: 'off', at: now, error: null });
    // the phone's calls carry its own clock: « since » in that clock
    const first = Math.max(from, clients.since ? clients.since - clients.skew : 0);
    // no call answered lately: nothing to look at
    if (!(await countCalls(first, CALLREC.minSeconds)).count) return void tell({ state: 'on', at: now, error: null });
    const kept = load(k);
    const calls: PendingCall[] = [];
    for (let page = 0, start = first; page < PAGES; page++) {
      const got = (await pendingCalls(start, clients.phones, CALLREC.minSeconds)).calls;
      calls.push(...got);
      if (got.length < PAGE_CALLS) break;
      start = got[got.length - 1].at + 1;
    }
    const skew = clients.skew;
    // the robot (a Google « Téléphone » phone, its test passed): asked once a round, only when a call has no recording
    let robot: boolean | null = null;
    const robotOn = async () =>
      (robot ??= await phoneFacts()
        .then((f) => f.dialer === GOOGLE_DIALER && f.robot === true && f.robotTested === true)
        .catch(() => false));
    const newest = calls.reduce<PendingCall | null>((a, c) => (!a || c.at > a.at ? c : a), null);
    const robotTries = (kept.robot ??= {});
    let error: string | null = null;
    let serverFails = 0;
    let went = 0;
    const serverFailed: string[] = [];
    // the calls tried least first (a call that keeps failing goes after the new ones), then the oldest first
    const waits = (kept.waits ??= {});
    const late = (c: PendingCall) => (kept.tries[String(c.at)] ?? 0) + (waits[String(c.at)] ?? 0);
    const order = [...calls].sort((a, b) => late(a) - late(b) || a.at - b.at);
    for (const c of order) {
      const id = String(c.at);
      if (kept.done[id]) continue;
      const ended = c.at + c.seconds * 1000;
      // the newest client call, no recording: the robot fetches it from Google's « Téléphone » (it takes the screen 3 s)
      if (!c.rec && c === newest && (robotTries[id] ?? 0) < ROBOT_TRIES && now - ended <= ROBOT_MAX_MS && (await robotOn())) {
        if (now - ended < ROBOT_SETTLE_MS) {
          again(ROBOT_SETTLE_MS - (now - ended));
          continue;
        }
        robotTries[id] = (robotTries[id] ?? 0) + 1;
        const r: RobotAnswer = await robotFetch(c).catch((e: unknown) => ({ step: 'app', reason: e instanceof Error ? e.message : String(e) }));
        if (r.ok) {
          c.rec = { id: r.id, bytes: r.bytes, ext: r.ext, seconds: r.seconds };
          if (status.robot) tell({ robot: null });
        } else if (r.step === 'start' && ROBOT_WAIT.has(r.reason)) robotTries[id]--;
        else if (!ROBOT_QUIET.has(r.reason)) robotStopped(r);
      }
      // the robot's file is whole at once; the phone's recorder may still be writing for a few seconds
      if (!(c.rec && c.rec.id < 0) && now - ended < SETTLE_MS) continue;
      if (!c.rec) {
        if (now - ended > NO_REC_MS) kept.done[id] = now;
        continue;
      }
      // longer than Pilotix keeps (40 MB, about an hour): left
      if (c.rec.bytes > CALLREC.maxBytes) {
        kept.done[id] = now;
        if (c.rec.id < 0) void forgetRec(c.rec.id).catch(() => {});
        continue;
      }
      try {
        const r = await send(c, skew);
        // kept by Pilotix, or left by it for good (not my client, before it was turned on…): never sent again
        if (r.done || r.skip) kept.done[id] = now;
        // the robot's copy leaves the phone once Pilotix has it
        if ((r.done || r.skip) && c.rec.id < 0) void forgetRec(c.rec.id).catch(() => {});
        if (r.done && !r.skip) kept.sent++;
        went++;
      } catch (e) {
        error = e instanceof Error ? e.message : String(e);
        if (stop(e)) break;
        if (serverSide(e)) {
          // counted at the end, and only if another call went through: then it is this call's problem, not an outage
          serverFailed.push(id);
          waits[id] = (waits[id] ?? 0) + 1;
          // two calls the server could not take: it is down, the next round goes on
          if (++serverFails >= 2) break;
          continue;
        }
        kept.tries[id] = (kept.tries[id] ?? 0) + 1;
        if (kept.tries[id] >= TRIES.refused) kept.done[id] = now;
      } finally {
        if (key === k) store.set(k, JSON.stringify(kept));
      }
    }
    if (went)
      for (const id of serverFailed) {
        kept.tries[id] = (kept.tries[id] ?? 0) + 1;
        if (kept.tries[id] >= TRIES.server) kept.done[id] = now;
      }
    // forget what is older than the calls looked at
    for (const m of [kept.done, kept.tries, waits, robotTries]) for (const at of Object.keys(m)) if (Number(at) < from - 86_400_000) delete m[at];
    if (key === k) store.set(k, JSON.stringify(kept));
    tell({ state: 'on', sent: kept.sent, at: now, error });
  } catch (e) {
    tell({ at: Date.now(), error: e instanceof Error ? e.message : String(e) });
  } finally {
    busy = false;
  }
}

/**
 * The robot stopped on a call: Mon profil › Appels shows where (with what the screen showed, to copy for Claude), and
 * the Doctor hears it once an hour at most (a changed Google app stops it on every call).
 */
function robotStopped(r: { step: string; reason: string; dump?: string }) {
  const now = Date.now();
  tell({ robot: { at: now, step: r.step, reason: r.reason, dump: r.dump ?? null } });
  if (now - robotToldAt < 3_600_000) return;
  robotToldAt = now;
  void sendClientReport([{ kind: 'error', page: 'app-native', message: `Robot Pilotix : arrêté à « ${r.step} » (${r.reason})`.slice(0, 300), device: 'phone', copy: 'app' }]).catch(() => {});
}

/**
 * One recording to Pilotix: whole when small, else in pieces; after a cut, only the pieces Pilotix does not have. `at`
 * is the phone's own time of the call (it names the call); `skew` lets Pilotix keep it at its real time.
 */
async function send(c: PendingCall, skew: number): Promise<CallRecStart> {
  const rec = c.rec!;
  const ext = callExtOf(`x.${rec.ext ?? ''}`) ?? 'm4a';
  const base = { phone: c.phone, at: c.at, seconds: Math.round(c.seconds), dir: c.dir, ext, source: 'android' as const, skew };
  // small: read it whole (its real size, whatever the phone's list says) and send it in one go
  let bytes = rec.bytes;
  let r: CallRecStart | null = null;
  if (rec.bytes <= CALLREC.partBytes) {
    const whole = await readRec(rec.id, 0, CALLREC.partBytes);
    if (whole.bytes > 0 && whole.bytes < CALLREC.partBytes) {
      bytes = whole.bytes;
      r = await rpc('callrec.start', { ...base, bytes, data: whole.data }, null);
    }
  }
  r ??= await rpc('callrec.start', { ...base, bytes }, null);
  if (r.skip || r.done || r.id === null) return r;
  // not kept yet: the pieces Pilotix does not have, then « finish »
  const pieces = Math.ceil(bytes / CALLREC.partBytes);
  for (let n = 0; n < pieces; n++) {
    if (r.have.includes(n)) continue;
    const off = n * CALLREC.partBytes;
    const piece = await readRec(rec.id, off, Math.min(CALLREC.partBytes, bytes - off));
    await rpc('callrec.part', { id: r.id, n, data: piece.data }, null);
  }
  await rpc('callrec.finish', { id: r.id }, null);
  return { ...r, done: true };
}
