// A minimum build of the phone app the server accepts (ledger R-07d; docs/old-apps.md). Once the control room made a
// build « obligatoire » (Réglages › App Android), a shop call from an older app is answered 426 and its page shows
// « Mise à jour obligatoire » (web lib/appUpdate). The rule is the page's own: shared appUpdateNeed.
//   - Never refused: a call without the header (a browser, or an app that has not answered its page yet), everything that
//     is not a shop action (login, /api/app, a notification's answer, support, the control room), and `me.get`, with
//     which a page opened again finds its login: without it the person would look logged out.
//   - Never a wait, never a doubt: the newest app is read from GitHub beside the calls. Not known, or not known lately:
//     the call goes through.
//   - It is for an app too old to work, not against an attacker: anybody can write a header.
import { HttpException } from '@nestjs/common';
import * as core from '@pilotix/core';
import { APP_BUILD_HEADER, appBuildOf, appUpdateNeed, type LatestApp } from '@pilotix/shared';

export const OLD_APP = 'Cette version de l’app Pilotix est trop ancienne : mettez l’app à jour pour continuer.';
/** A newest app read longer ago than this is « not known ». */
export const CARD_FRESH_MS = 10 * 60_000;
/** The shop actions an old app keeps. */
const ALWAYS = new Set(['me.get']);

export class OldAppGate {
  private known: { at: number; v: LatestApp | null } | null = null;
  private asking: Promise<void> | null = null;
  /** `read`: another source only for a test (core latestApp keeps GitHub's answer 5 minutes). */
  constructor(private readonly read: () => Promise<LatestApp | null> = () => core.latestApp()) {}

  refuses(build: number, minBuild: number, now = Date.now()): boolean {
    if (build >= minBuild) return false;
    const k = this.known;
    this.look();
    if (!k || now - k.at > CARD_FRESH_MS) return false;
    return appUpdateNeed(build, { latest: k.v, minBuild }) === 'required';
  }

  /** Reads the newest app again, one reading at a time, without making anybody wait. */
  look(): Promise<void> {
    this.asking ??= this.read()
      .catch(() => null)
      .then((v) => {
        this.known = { at: Date.now(), v };
        this.asking = null;
      });
    return this.asking;
  }
}

const gate = new OldAppGate();

/** Called before a shop action (`action`: its name): 426 when the app around the page is older than the required build. */
export async function refuseOldApp(headers: Record<string, unknown> | undefined, action: string, minBuild: () => Promise<number>, g: OldAppGate = gate): Promise<void> {
  const build = appBuildOf(headers?.[APP_BUILD_HEADER]);
  if (build === null || ALWAYS.has(action)) return;
  if (g.refuses(build, await minBuild())) throw new HttpException({ message: OLD_APP }, 426);
}
