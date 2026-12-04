// S-15e4: the phone app's own errors to Control room › Doctor. The app (mobile/) keeps what went wrong outside this
// site's window: its start page, its page shown when a page can't load, its Android code (a crash of the app or of a
// plugin): mobile/www/errors.js and mobile/android/…/AppErrorsPlugin.java. This page asks the app for them, sends them
// (copy « app », page « app-<piece> ») and tells the app to forget them only once the server took them (shared
// relayAppErrors): signed out, the demo or no network leave them in the app for the next try. An app made before the
// plugin existed has nothing to give: nothing happens.
import { relayAppErrors } from '@pilotix/shared';
import { inApp } from './appUpdate';
import { inBrowserDemo } from './backend';
import { appReports, type ClientReport } from './watch';

type Cap = { PluginHeaders?: { name: string }[]; nativePromise?: (plugin: string, method: string, options?: object) => Promise<unknown> };
const cap = () => (window as unknown as { Capacitor?: Cap }).Capacitor;
const hasPlugin = () => !!cap()?.PluginHeaders?.some((h) => h.name === 'AppErrors') && !!cap()?.nativePromise;

/** How often a page open in the app asks again (a crash kept while it was open shows at the next start anyway). */
const EVERY_MS = 10 * 60_000;
/** The first ask waits for the page to settle (signing in, the shop chosen). */
const FIRST_MS = 15_000;

let busy = false;

async function relay(send: (items: ClientReport[]) => Promise<unknown>) {
  if (busy || !hasPlugin() || inBrowserDemo()) return;
  busy = true;
  try {
    await relayAppErrors(
      (method, options) => cap()!.nativePromise!('AppErrors', method, options ?? {}),
      (items) => send(appReports(items)),
    );
  } finally {
    busy = false;
  }
}

/** Inside the Pilotix app: ask after the page settles, then every 10 minutes. */
export function startAppErrors(send: (items: ClientReport[]) => Promise<unknown>) {
  if (!inApp()) return;
  setTimeout(() => void relay(send), FIRST_MS);
  setInterval(() => void relay(send), EVERY_MS);
}
