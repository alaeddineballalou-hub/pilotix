// The build of the Pilotix phone app around this page, sent with its calls so the Doctor can say how many phones still
// have an old app (R-07b; docs/old-apps.md; server appbuilds.ts). lib/appUpdate asks the app once and writes it here.
// Until the app has answered there is no header: a slow phone must not look like an old app.
/** The header the server reads (@pilotix/shared › APP_BUILD_HEADER; written here so this file's test runs without a build). */
const HEADER = 'x-pilotix-app';

let build: number | null = null;

/**
 * Asks the app its build (`ask`: AppUpdate.info). An app without the updater answers « unable to find plugin »: 0. No
 * answer, or anything else: not known, no header. Never throws.
 */
export async function learnAppBuild(ask: () => Promise<unknown>) {
  try {
    const b = ((await ask()) as { build?: unknown } | null)?.build;
    build = typeof b === 'number' && Number.isInteger(b) && b > 0 ? b : null;
  } catch (e) {
    build = /unable to find plugin/i.test(String((e as Error)?.message ?? e)) ? 0 : null;
  }
}

let refused: () => void = () => {};
/** What to do when the server refuses this app as too old (426, R-07d): lib/appUpdate shows « Mise à jour obligatoire ». */
export const onAppRefused = (f: () => void) => void (refused = f);
/** Told of every answer to this page's calls (lib/backend). */
export const noteAppRefused = (status: number) => {
  if (status === 426) refused();
};

/** The header of this page's calls, or nothing (a browser, or an app that has not answered yet). */
export const appBuildHeader = (): Record<string, string> => (build === null ? {} : { [HEADER]: String(build) });
