// The Pilotix phone app (mobile/) shows pilotix.online inside it. Its engine, Capacitor 8, puts its bridge to the phone
// (window.Capacitor) only in the app's own start page (https://localhost), never in pilotix.online: the pages there
// could not see the app since it exists (12 Dec 2026, the owner's phone, version 51: « Mettez d'abord l'app Pilotix à
// jour » in Mon profil › Appels, « Nouvelle version de l'app » again and again). The app still lets pilotix.online's
// main frame talk to it (window.androidBridge, for the addresses of its allowNavigation): this builds the part of the
// bridge Pilotix uses — calls and their answers, the listeners, and which of the app's plugins answer (PluginHeaders,
// asked once at start). An app that puts Capacitor's own bridge in the page (the apps made after 12 Dec 2026:
// RemoteBridge.java) keeps its own, and nothing here runs.
import { useSyncExternalStore } from 'react';

type Reply = { callbackId?: string; success?: boolean; data?: unknown; error?: unknown; save?: boolean };
type Stored = { resolve?: (v: unknown) => void; reject?: (e: unknown) => void; callback?: (data: unknown, err?: unknown) => void };
type Header = { name: string; methods: { name: string; rtype: 'promise' }[] };
type Bridge = { postMessage: (data: string) => void; onmessage?: ((e: MessageEvent) => void) | null };

/** The plugins Pilotix's pages use, each asked once by a method that only reads (a missing method never answers). */
const PROBES: { plugin: string; method: string; methods: string[] }[] = [
  { plugin: 'AppUpdate', method: 'info', methods: ['info', 'canInstall', 'openInstallSettings', 'progress', 'install'] },
  { plugin: 'WaShare', method: 'apps', methods: ['apps', 'chat', 'photos'] },
  { plugin: 'PilotixPush', method: 'state', methods: ['state', 'enable', 'openSettings'] },
  { plugin: 'CallRec', method: 'facts', methods: ['facts', 'ask', 'openSettings', 'check'] },
  // the app's own errors for the Doctor (lib/appErrors; the apps made from 12 Dec 2026, build 57)
  { plugin: 'AppErrors', method: 'list', methods: ['keep', 'list', 'clear'] },
  // the app's Google Play Integrity proof at a login (lib/appProof; P1-07c2a, the app's part P1-07c2b)
  { plugin: 'PlayIntegrity', method: 'ready', methods: ['ready', 'proof'] },
];
/** Call recording, step 2: the apps that also send the recordings (count, then pending and read). */
const CALLREC_SEND = ['count', 'pending', 'read'];
/** A method that has not answered in this time is not in this app (Capacitor never answers a missing method). */
const MISSING_MS = 2500;
/** Capacitor's « no answer wanted » call number. */
const NO_ANSWER = '-1';

let ready: Promise<void> = Promise.resolve();
let known = true;
let version = 0;
const subs = new Set<() => void>();
const changed = () => {
  version++;
  [...subs].forEach((f) => f());
};

/** When the page knows what the app can do (at once outside the app, or with Capacitor's own bridge). */
export const appBridgeReady = () => ready;
/** The page already knows what the app can do (false only while the app is asked, the first moment). */
export const appBridgeKnown = () => known;

/**
 * Starts `start` once `ok()` is true (what the app can do, read from the page): at once, or when the page learns more
 * about the app (its plugins' answers, even a late one). Returns the way to stop.
 */
export function whenApp(ok: () => boolean, start: () => () => void): () => void {
  let stop: (() => void) | null = null;
  const go = () => {
    if (!stop && ok()) stop = start();
  };
  subs.add(go);
  go();
  return () => {
    subs.delete(go);
    stop?.();
  };
}

/** Re-renders once the page knows what the app can do (Mon profil › Appels decides what to show from it). */
export const useAppBridge = () =>
  useSyncExternalStore(
    (cb) => {
      subs.add(cb);
      return () => void subs.delete(cb);
    },
    () => version,
  );

/** Builds the bridge when the page is in the Pilotix app without Capacitor's own; called first, before any page. */
export function installAppBridge(): void {
  if (typeof window === 'undefined' || !/\bPilotixApp\b/.test(navigator.userAgent)) return;
  const w = window as unknown as { Capacitor?: Record<string, unknown>; androidBridge?: Bridge };
  if (typeof w.Capacitor?.nativePromise === 'function') return;
  const bridge = w.androidBridge;
  if (!bridge || typeof bridge.postMessage !== 'function') return;

  const calls = new Map<string, Stored>();
  let seq = Math.floor(Math.random() * 1e8);
  /** Sends one call to the app; `stored` gets its answer (none: no answer wanted). Returns its number. */
  const toNative = (pluginId: string, methodName: string, options: object | null | undefined, stored: Stored | null): string => {
    const callbackId = stored ? String(++seq) : NO_ANSWER;
    if (stored) calls.set(callbackId, stored);
    try {
      bridge.postMessage(JSON.stringify({ callbackId, pluginId, methodName, options: options || {} }));
    } catch (e) {
      calls.delete(callbackId);
      stored?.reject?.(e);
      stored?.callback?.(null, e);
    }
    return callbackId;
  };
  /** One answer of the app: a call's result, or a listener's event (kept while the app keeps it: save). */
  const fromNative = (r: Reply) => {
    const id = String(r?.callbackId ?? '');
    const stored = calls.get(id);
    if (!stored) return;
    const err = r.success ? null : Object.assign(new Error(String((r.error as { message?: unknown } | undefined)?.message ?? 'Erreur de l’app')), r.error ?? {});
    if (stored.callback) {
      if (r.success) stored.callback(r.data);
      else stored.callback(null, err);
      if (r.save === false) calls.delete(id);
      return;
    }
    calls.delete(id);
    if (r.success) stored.resolve?.(r.data ?? {});
    else stored.reject?.(err);
  };
  // the app's answers come by the message channel, or (an older phone's WebView) by window.Capacitor.fromNative
  try {
    bridge.onmessage = (e: MessageEvent) => {
      try {
        fromNative(JSON.parse(String(e.data)) as Reply);
      } catch {
        /* not one of the app's answers */
      }
    };
  } catch {
    /* an older WebView: its answers come by fromNative */
  }
  const headers: Header[] = [];
  const nativePromise = (pluginId: string, methodName: string, options?: object) =>
    new Promise<unknown>((resolve, reject) => void toNative(pluginId, methodName, options, { resolve, reject }));
  const nativeCallback = (pluginId: string, methodName: string, options: object | null, callback: (data: unknown, err?: unknown) => void) =>
    toNative(pluginId, methodName, options, { callback });
  w.Capacitor = {
    ...(w.Capacitor ?? {}),
    PluginHeaders: headers,
    Plugins: {},
    isNativePlatform: () => true,
    getPlatform: () => 'android',
    isPluginAvailable: (name: string) => headers.some((h) => h.name === name),
    nativePromise,
    nativeCallback,
    fromNative,
    toNative,
    addListener: (pluginId: string, eventName: string, fn: (data: unknown) => void) => {
      const id = nativeCallback(pluginId, 'addListener', { eventName }, (data) => data !== null && data !== undefined && fn(data));
      return {
        remove: async () => {
          calls.delete(id);
          toNative(pluginId, 'removeListener', { callbackId: id, eventName }, null);
        },
      };
    },
    // the app's events for the whole page (Capacitor's triggerEvent), as Capacitor makes them
    triggerEvent: (eventName: string, target: string, eventData?: Record<string, unknown>) => {
      const ev = new Event(eventName);
      for (const [k, v] of Object.entries(eventData ?? {})) {
        try {
          (ev as unknown as Record<string, unknown>)[k] = v;
        } catch {
          /* a name the event already has */
        }
      }
      if (target === 'document') return document.dispatchEvent(ev);
      if (target === 'window') return window.dispatchEvent(ev);
      const el = document.querySelector(target);
      return el ? el.dispatchEvent(ev) : false;
    },
  };

  // which plugins answer (asked once, together); a page that needs one waits for this (appBridgeReady, useAppBridge)
  known = false;
  /** a plugin's methods, added to what the page knows (told to the pages once they wait no more) */
  const add = (name: string, methods: string[]) => {
    let h = headers.find((x) => x.name === name);
    if (!h) headers.push((h = { name, methods: [] }));
    for (const m of methods) if (!h.methods.some((x) => x.name === m)) h.methods.push({ name: m, rtype: 'promise' });
    if (known) changed();
  };
  /**
   * Asks one method: `found` runs when it answers (a refusal too: the method is there), even after the wait; the
   * page waits for it MISSING_MS at most (a missing method never answers). No such plugin: answered at once.
   */
  const probe = (plugin: string, method: string, options: object, found: () => Promise<void> | void) =>
    new Promise<void>((settle) => {
      const wait = setTimeout(settle, MISSING_MS);
      const there = async () => {
        clearTimeout(wait);
        try {
          await found();
        } finally {
          settle();
        }
      };
      nativePromise(plugin, method, options).then(there, (e: unknown) =>
        /unable to find plugin/i.test(String((e as Error)?.message ?? e)) ? (clearTimeout(wait), settle()) : there(),
      );
    });
  ready = Promise.all(
    PROBES.map((p) =>
      probe(p.plugin, p.method, {}, () =>
        p.plugin === 'CallRec'
          ? (add(p.plugin, p.methods), probe('CallRec', 'count', { since: Date.now(), minSeconds: 5 }, () => add('CallRec', CALLREC_SEND)))
          : add(p.plugin, p.methods),
      ),
    ),
  ).then(() => {
    known = true;
    changed();
  });
}
