# Old phone apps keep working

Ledger R-07 (ROADMAP Phase 3 item 6). Rule: [AGENTS.md](../AGENTS.md) §3.13. Its test:
`packages/core/src/test/oldapps.test.ts`. Written 23 Dec 2026; the app on the download page is build 86.

## What is really old on an old phone

The app (`mobile/`) opens `pilotix.online`. Its only own pages are the start page and the « no internet » page
(`mobile/www`), which stay old with it. All the others are the live ones, and they move to a new version by themselves (`apps/web/src/lib/freshness.ts`). What stays old is the app around
them, until the person updates it.

| What an old app uses | Where it is written in the app | What must stay true |
|---|---|---|
| Its plugins, asked by the pages: `AppUpdate`, `WaShare`, `PilotixPush`, `CallRec`, `AppErrors`, `PlayIntegrity` | `*Plugin.java` | The pages use only the names it knows. Something newer is asked only after the page saw that this app has it |
| The fields of a notification: `title`, `body`, `tag`, `url`, `order`, `workspace`, `alarm`, `ring`, `conf`, `ack` | `PushNotices`, `PilotixMessagingService` | Same names, text only, « 1 » for yes, sent as data. A `tag` that starts with `conf-` rings like `ring` does |
| The address it calls when a ring arrives: `…/push/ack/<code>` on pilotix.online (or `www.`, `direct.`) | `PushNotices.ourAddress` | The server answers there |
| The two doors `pilotix.online` and `direct.pilotix.online`, and their `/robots.txt` | `mobile/www/door.js`, `capacitor.config.json` | Both names stay ours. The start page only needs any answer from one of them |
| The photos for WhatsApp: `/api/…/lp/dp/…` | `WaSharePlugin.allowed` | Same address |
| The download page of its updates (this repository's GitHub releases) | `AppUpdatePlugin.RELEASES` | Never moved: the app refuses an update from any other address |
| The word `PilotixApp` in its user agent | `capacitor.config.json` | The server and the pages still read it |

Nothing sends a ring (`ring`, `conf`, `ack`) since « Bloquer jusqu'à l'appel » was removed (b6016dba2), but the apps
still know these names, so they are not given another meaning.

**A page left open** is the other old thing: until it moves to the new version, it asks the new server with the names of
the old page. That is why the rule also covers `/api`: add the new name first, remove the old one in a later update.

## Changing something the app uses

1. **Add**, do not change: a new method, a new optional option, a new field.
2. In the page, check first: `PluginHeaders` has the plugin, and for a new method of a known plugin its `methods` has it
   (`callRec.ts › canSync` is the example). Without it, the page does what it did before, or says to update the app.
3. Never add the new method to a list of `PROBES` in `apps/web/src/lib/appBridge.ts`. That list serves the apps made
   before 12 Dec 2026, which cannot get it: the page would believe they have it, and the call would never answer. Left
   out, these apps say « not here », which is true.
4. Add the line in `oldapps.test.ts`. A line goes away only when no phone has an app that needs it (R-07b's number).

## What exists already

- The app updates itself: the pages offer « Nouvelle version de l'app », and the control room can make it
  « obligatoire » from the latest build (`appUpdateNeed`, `p.app.require`). An app without the updater is shown how to
  install the new one by hand.
- « Android smoke test » (P3-07) tries the app **built from the repository** against each new server, and the app **of the
  download page** too when its code is another one (R-07c, below).

## What is missing, and the plan

Each part is its own ledger row, built before the first store release.

| Row | What | How |
|---|---|---|
| **R-07b** ✅ | Who is still on an old app, as a number | Built 23 Dec 2026, see « The number » below |
| **R-07c** ✅ | The app people really have, tried against each new server | Built 23 Dec 2026, see « The published app, tried » below |
| **R-07d** ✅ | A minimum build the server accepts | Built 23 Dec 2026, see « The minimum build » below. Before it only the page asked for the required update. The server answers 426 to a shop call only when `appUpdateNeed(build, info)` says `required` (so never when the required build is newer than the newest app: an updated phone would stay locked out), and the page shows its « Nouvelle version de l'app » screen. Never refused: login, `/api/app`, the notification answer, a call without the header (a browser), or anyone while the download page has no newer app with the fixed key. Look at R-07b's numbers before making a build « obligatoire », so nobody is locked out by surprise |

## The number (R-07b)

Control room › Doctor › « App Android : versions utilisées »: for each build, how many login sessions used it in the last
7 and 30 days, and the last day one was seen.

- The page asks `AppUpdate.info` once (`apps/web/src/lib/appBuild.ts`) and sends the build in the header
  `X-Pilotix-App` with its calls: 0 when the app says it has no updater. Until the app has answered, no header: a slow
  phone must not look old to R-07d. No change in `mobile/`: the apps already on phones are counted too.
- The server (`apps/server/src/appbuilds.ts`) keeps one mark per login session and day, 30 days, in Redis: the build only,
  under a fingerprint of the session. A session counts under the last build it was seen with.
- It counts logins, not phones: a phone signed in to two accounts counts twice, and so does a change of boutique (each
  makes a new login; the one left behind drops out of « 7 jours » after a week).
- The header is only information: it gives no right, and a wrong one is ignored.
- After an update in place the login moves to the new build. An app removed and installed again (the only way for the oldest
  ones) makes a new login: the old one leaves « 7 jours » after a week and « 30 jours » after a month.
- With two copies of the server, a mark still waiting in one can hide a newer one of the other for that day; the next
  day's first request puts it right.
- Counting starts when this version goes live: before 30 days have passed, « 30 jours » is shorter. A phone that is not
  signed in is not counted.
- An app that never answers at all is not in the table: « nobody on build 57 » means nobody **seen**.

R-07d protects from an app too old to work, not from an attacker: anybody can write a header. Proving that a call comes
from the real app is Google Play Integrity's work (P1-07).

## The published app, tried (R-07c)

Before building anything, « Android smoke test » takes the app of the download page (`scripts/app-published.sh`): its
version card, its apk, and the code it was made from (the tag `app-test`). The three must be of the same publication.

- **Its code is this version's** (`mobile/`, without its `.md` pages): not tried again, the app just built is the same.
- **Another code** (a change of `mobile/` not published yet): the whole test runs a second time with that app: it opens,
  login, its plugins, an order confirmed, closed and opened again, and red when an API is taken away.
- The plugins asked of it are those of its own code: one added since is not missing. Its own list of names stays in
  `oldapps.test.ts`.
- The download page does not answer, or its three parts do not agree after 5 tries: the app just built is still
  tried, and the run is red at its end, never skipped in silence.
- To try it whatever its code: GitHub › Actions › Android smoke test › Run workflow › « Try the app of the download page ».

It is the newest published app only: an older one still on a phone is not kept anywhere, so it cannot be tried.

## The minimum build (R-07d)

Control room › Réglages › App Android › « Rendre la version … obligatoire » (the owner only). Until he presses it, nobody is
refused. After « Ne plus obliger » the server accepts everybody again within 15 seconds; a phone already showing the sheet
keeps it until its next check (about 10 minutes, or the app closed and opened again).

- The server (`apps/server/src/oldapp.ts`) answers 426 to a shop action (`/api/rpc/…`, a piece of a video) when the build
  in the header is older than the required one, by the page's own rule (`appUpdateNeed`). The action has not run.
- The page then asks at once what the newest app is and shows « Mise à jour obligatoire », which nothing closes. An app
  without the updater shows how to install the new one by hand.
- Never refused: a call without the header; login and everything that is not a shop action; `me.get`, with which a page
  opened again finds its login; the control room; anybody while the newest app is unknown, has no fixed key, or is older
  than the required build.
- The newest app is read from GitHub beside the calls: no call waits for it. After a start of the server or 10 quiet
  minutes, the first call of an old app goes through and the next ones are refused.
- A call recording waiting on the phone is kept and sent after the update, if it is made within 3 days (`callSync.ts ›
  LOOK_BACK_MS`). With Google « Téléphone », calls made while the app is blocked may not be recorded.
- If the phone that pressed « obligatoire » is itself on an older app, its sheet covers the control room: press « Ne plus
  obliger » from a computer.
- An action tapped just as the build becomes required is not saved: it is done again after the update.
- An offer already stopped at « failed » or « allow » becomes the required sheet only once it is closed.

## Limits

- The test reads names in the files. It does not see a method that keeps its name and does something else, nor an answer
  whose fields change, nor whether a page checks for a new method before asking it: the reviewer looks at those, and
  R-07c tries the main ones for real, on the newest published app.
- Phones with a build older than 57 have no `AppErrors`, and older than the Play Integrity app no `PlayIntegrity`: the
  pages already do without them.

## Going back

The rule, this page and the test change nothing in the app or on the server: revert the commit.
