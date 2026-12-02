# Pilotix app (Android + iPhone): notebook

This file is the notebook for building the phone app. It is updated after every small step, so the
work never starts again from zero when a chat stops (usage limit, closed chat…).

**To continue in a new chat, say: "continue Pilotix app".** Claude then reads this file on `main` and goes
on from the first step that isn't ✅.

## How the app works (the plan, 4 parts)

1. **Live pages.** The app has no copy of the screens: it opens `https://pilotix.online` (the same
   server, database and code as the website). A website change shows in the app the next time it opens,
   on Android and iPhone, with nothing to download. When Cloudflare's road is cut, it opens the backup
   door `https://direct.pilotix.online` by itself (same app and server, without Cloudflare).
   An app left open moves to a new website version by itself too (`apps/web/src/lib/freshness.ts`, 8 Nov 2026):
   it checks every 5 minutes, then loads the new version when the person changes page, comes back to the app after
   1 minute away, or leaves it untouched 2 minutes — never with a window open or something typed on the page. A page
   whose old files are gone loads the new version at once. The person sees « Mise à jour de Pilotix… » under a second,
   then « Pilotix est à jour ».
2. **Phone powers inside the app:** calls, notifications, camera scanner, icon. The website "asks" the
   app to use them.
3. **Auto-check for app updates:** only needed when a new phone power is added (rare). The app asks the
   server "am I too old?" and shows "please update" (soft or required).
4. **Menus from the server:** the plans decide the menus for each shop. The app shows the website, so it
   already follows the same rules at the same moment.

## Rules for this work

- The app lives on **`main`** (merged 30 Oct 2026). Save to GitHub often (small commits, every finished
  piece); a side branch is fine while a piece is half done.
- Owner's standing rule (29 Oct 2026): push and deploy every change we agree on, without waiting for
  « push ». App-only changes (`mobile/`) need no server deploy: GitHub builds the test app by itself.
  When the website changes too, deploy it and refresh the Pilotix artifact (standing rule).
- Commits are authored `alaeddineballalou-hub <alaeddineballalou@gmail.com>`, with **no** Claude
  attribution lines.
- Explain everything to the owner in very simple words, and end with 5 choices.

## Steps

| # | Step | State |
|---|------|-------|
| 1 | Base app (`mobile/`, Capacitor 8, Android project) | ✅ done 29 Oct 2026 |
| 2 | Icon (winking face) and navy start screen | ✅ done 29 Oct 2026 |
| 3 | Live pages (opens pilotix.online) + "no internet" screen | ✅ done 29 Oct 2026, doors 30 Oct |
| 4 | GitHub builds the Android test app (`.github/workflows/mobile.yml`) | ✅ done 29 Oct 2026 (build ok, APK 4.2 MB, signed) |
| 5 | Owner installs the test app on his phone and checks it | 🔨 30 Oct: doors ✅ (backup door opened by itself); bars fix in the next test |
| 6 | One-tap calls (today a `tel:` link opens the phone's dialer with the number) | ⏭️ |
| 7 | Notifications through Firebase: the owner's project PILOTIX (`pilotix-d2d88`) ✅ 25 Nov; app + server + deploy built on `preview/app-firebase` (below) | 🔨 the owner's phone test |
| 8 | Scanner: test the website's camera scanner in the app (camera permission is in) | ⏭️ |
| 9 | The app updates itself (« Nouvelle version de l'app », one tap; « Mise à jour obligatoire » in the control room) | 🔨 9 Nov 2026: built; the fixed key is made by GitHub (DEPLOY_SSH_KEY); one last install by hand |
| 10 | iPhone (`npx cap add ios`, Mac build on GitHub, Apple account) | 🔨 2 Dec 2026: project + simulator build + pictures on `preview/ios-app` (below); TestFlight waits for the owner's Apple account |

## Facts and decisions

- App folder: `mobile/` (its own `package.json`, not part of the website's npm workspaces).
  Capacitor **8.6.0** (Android minSdk 24, target/compile SDK 36). Plugins: `@capacitor/app`,
  `@capacitor/splash-screen`.
- `mobile/capacitor.config.json`: no `server.url`. The app starts on its own page `www/index.html`, and
  `www/door.js` asks both doors at once (5 s max): `https://pilotix.online` wins when it answers, else
  `https://direct.pilotix.online` (the backup door). `server.allowNavigation` = both hosts, so they stay
  inside the app and get Capacitor's bridge (Android lists allowNavigation hosts in its local server, so
  their pages are fetched with the WebView's cookies and get the bridge). `server.errorPath = offline.html`
  (same `door.js`: tries the other door first; « server » message + 15 s wait when pages fail twice in a
  minute). `appendUserAgent = PilotixApp` (the website/server can tell it runs inside the app),
  navy `#1B2A47` background, start screen 1.5 s.
- Start animation (owner's choice 19 « La livraison », 30 Oct 2026): `www/splash.js` on the start page. The wordmark enters eyes first, the smile becomes a dotted road, the orange dot drives along it and delivers the winking icon onto the page's own `.logo`. Whole once a day (~2.9 s), the short end later that day (~1.7 s); `door.js` waits for `window.PILOTIX_SPLASH` before opening Pilotix. Native start screen cut to 0.2 s. The 20 choices were made in a scratch file (not in the repo).
- Phone bars: `SystemBars.insetsHandling = disable` + style `DARK`; `MainActivity.keepPagesBetweenTheBars()`
  pads the WebView's parent by the bars (and the keyboard), so every page sits between the top bar and
  the bottom buttons, on navy bars with light icons, and the page's safe-area values are 0. (Before,
  WebView 140+ with the site's `viewport-fit=cover` drew pages under the bars: the login page's chat
  bubbles were under the clock, owner's screenshot 30 Oct.) Keyboard: `adjustResize`.
- App ID: **`com.pilotix.app`** (it was already in the old setup). ⚠️ It can never change once the app
  is on Google Play: confirm it with the owner before the first Play upload.
- Screens of `door.js` (FR / AR / EN from the phone's language): « Connexion à Pilotix… » (spinner),
  « Pas de connexion internet » (the phone's internet is down: checked with Google's
  `connectivitycheck.gstatic.com/generate_204`), « Pilotix ne répond pas sur cette connexion » (internet
  works but no door answers: try 4G), « Pilotix revient dans un instant » (the server itself fails).
  It keeps trying by itself. The bottom line shows the build: « Pilotix app · test N (sha) » (`www/build.js`,
  written by mobile.yml).
- Icons and start screens: `python3 scripts/make-icons.py` (from `mobile/`) makes them from
  `mobile/resources/icon-only.png` and `logo.png`. Run it again if the icon changes.
- The website knows it runs inside the app: `apps/web/src/main.tsx` puts the class `in-app` on `<html>` when
  the user agent has `PilotixApp`. Used by `apps/web/src/styles/app.css`: no text selection on titles, labels
  and buttons inside the app (long press showed « Copy · Select all · Share », owner 30 Oct); fields, chat
  messages (`.ai-txt`), codes (`user-select: all`) and `.selectable` stay selectable. Use `html.in-app` for
  future app-only website changes (e.g. hiding the Google button).
- Website lists (Confirmation › Wilaya, Commune, Bureau): no automatic keyboard on touch screens
  (`hasMouse()` in `apps/web/src/lib/useMedia.ts`), 30 Oct.
- Android permissions: `INTERNET`, `CAMERA` (camera optional), `POST_NOTIFICATIONS` (asked when the app
  opens, Android 13+: `MainActivity.java`; Android stops asking after two « Don't allow »).
- The backup door needs the DNS record `direct` (A, DNS only / grey cloud) in Cloudflare: the owner's
  step from the Pilot AI chat (30 Oct). Without it, the app just uses the main door.
- How the live pages work on Android: Capacitor fetches the page's HTML itself (with the WebView's
  cookies) and adds its bridge, so plugins work on pilotix.online. Other links (WhatsApp, other sites)
  open outside the app. `tel:` links open the dialer.
- The old setup (`apps/web/capacitor.config.json`, which packed a copy of the website inside the app,
  and the `android` / `ios` jobs in `build.yml`) is replaced by `mobile/`. The two jobs are removed from
  `build.yml` on this branch. `apps/web/capacitor.config.json` and the `@capacitor/*` packages in
  `apps/web` can be removed later; `@capacitor/core` stays there for the website's "doors".
- Test app download (made by GitHub after each build of `mobile/`):
  `https://github.com/alaeddineballalou-hub/pilotix/releases/download/app-test/pilotix-test.apk`
- The app updates itself (step 9): `AppUpdatePlugin.java` (info, canInstall, openInstallSettings, progress, install —
  only from Pilotix's GitHub download page, only an app of this package), `REQUEST_INSTALL_PACKAGES`, version code =
  GitHub's build number (`PILOTIX_BUILD`). mobile.yml writes the version card `app-version.json` next to the app (build,
  sha, date, size, fixedKey) and publishes only main's apps. The server's `GET /api/app` reads the card (core
  `platform/appUpdate`, kept 5 min) with the control room's « obligatoire » build (`platform.settings` key `app`); the
  website's `lib/appUpdate` + `ui/AppUpdate` show the sheet inside the app. Apps made before the updater show « Nouvelle
  app à installer » (by hand, once). Offers wait for `fixedKey: true`.
- The fixed key (9 Nov 2026, the owner's choice « nobody pastes »): GitHub makes it on every build, the same each time,
  from the server key secret `DEPLOY_SSH_KEY` (`scripts/app-key.mjs`: RSA 2048 from HMAC of the secret, a certificate
  CN=Pilotix written byte by byte; openssl makes the keystore, alias androiddebugkey, passwords « android »).
  The log shows the certificate's SHA-256 (public): the same on every build. A keystore in the secret
  `ANDROID_TEST_KEYSTORE_BASE64` would come first. **Changing `DEPLOY_SSH_KEY` (or the script's VERSION) changes the
  app key: every phone installs the app again by hand once.** Without any key, each build gets a random key.
- A keystore put in `~/.android/debug.keystore` on GitHub is NOT used (found 9 Nov: build 22 came out « CN=Android
  Debug »): the build signs through `PILOTIX_KEYSTORE` (app/build.gradle), and the step « The app's key » compares the
  app's certificate with the key's; if they differ, nothing is published.

## Notifications (step 7, built 25 Nov 2026 on `preview/app-firebase`)

- The owner's Firebase project **PILOTIX** (`pilotix-d2d88`), Android app `com.pilotix.app` « Pilotix Android »:
  `mobile/android/app/google-services.json` is in the code (owner's choice 25 Nov: in the code, the key to be limited to
  the notification APIs in Google Cloud › Credentials after the phone test; the same key is inside every app file anyway).
- The server's key: GitHub secret `FIREBASE_SERVICE_ACCOUNT` (the owner pasted it; the leaked first key was deleted, the
  live one is `ff867eb8…`). The Deploy button carries it to the server after each update (`deploy.yml` › « The Firebase
  key on the server » → `deploy/update.sh secrets` → `deploy/.env › FIREBASE_SERVICE_ACCOUNT_B64`, the server restarts
  only when it changed). The server: `apps/server/src/fcm.ts` (Google sign-in with the key, FCM HTTP v1).
- A phone is saved like a browser's device: `push_subs.endpoint = fcm:<token>` (core `push.ts` › `appEndpoint`), so the
  bell, its test, « Bloquer jusqu'à l'appel » (test ring, ack, gate) work alike. Messages are data only (`fcmMessage`).
- The app (`PilotixPushPlugin`, `PilotixMessagingService`, `PushNotices`, `RingActivity`): three channels —
  « Nouvelle commande à appeler » (`ring`: Pilotix's ring `res/raw/pilotix_ring.ogg` made from the website's ring, on
  the ALARM sound so it rings on a silent phone, repeated until looked at or 110 s, the ring screen over the locked screen),
  « Alertes importantes » (`alarm`), « Autres notifications ». `conf` with Pilotix on the screen: no notification, the page
  is told (`px-conf`). Taps open the notification's page (also when the app was closed: kept until the page listens).
  The ring stops when Pilotix comes on the screen. The website: `lib/push.ts` (`appPush`, `onPushOpen`, `onPushConf`).
- **Not checked on a real phone yet** (no Android phone or emulator with Google Play services in the cloud): the ring on
  a silent phone, through « Ne pas déranger », the ring screen over the locked screen, the sound's loudness.

## To test on the phone (things a website-in-an-app can get wrong)

- **Google sign-in can't work inside the app** (Google blocks sign-in in apps' web views, and
  accounts.google.com opens outside the app): sign in with e-mail and password. Later: hide the Google
  button when the user agent has `PilotixApp`, or add a native Google sign-in.

- Login stays after closing and opening the app.
- Camera scanner (Dépôt / Suivi): the phone asks for the camera once.
- Downloads (Excel / PDF exports) and printing labels: probably don't work yet inside the app → step to add.
- Links that open a new window (`target=_blank`).
- Back button of the phone.
- Top bar: nothing hidden under the phone's clock/battery.
- If the "no internet" screen shows while the internet works, check Cloudflare (WAF rule / Bot Fight
  Mode) for the app's first page load.
- Notifications: the website's own web push (`apps/web/public/sw.js`, `src/lib/push.ts`) can't work
  inside an Android app (the WebView has no web push) → step 7 replaces it with Firebase in the app.
  `sw.js` has no fetch/cache handler, so it doesn't get in the way of the live pages.

## Good to know

- A one-off branch `check-doors` (a workflow that checks both doors' DNS and answers from GitHub) is still
  on GitHub: this session couldn't delete it. Push to it to run the check again, or delete it on GitHub.

- Installing the test APK by hand ("sideloading") still works in Algeria. Google's developer
  verification started 30 Sep 2026 only in Brazil, Indonesia, Singapore and Thailand, and goes
  worldwide in 2027: by then the app must be registered to the owner's verified developer account
  (his Play Console account covers it).

## Log

- 25 Nov 2026, 00:00–02:00: the owner made the Firebase project (Claude in Chrome registered the Android app and
  downloaded `google-services.json`); his key went to GitHub. Step 7 built on `preview/app-firebase` (app, server, deploy).
  Next: the test app from that branch on his phone, then main + the night deploy, then limit the Firebase key.

- 9 Nov 2026: step 9 built (owner chose « obligatoire » as a control room button). Next: owner adds the key, first
  fixed-key app, agents install it once by hand; then updates come through the app.
- 8 Nov 2026: owner wants the app always up to date by itself. Website side done (lib/freshness, above). Next:
  step 9 as an in-app updater (one tap « Mettre à jour », needs the fixed key `ANDROID_TEST_KEYSTORE_BASE64`), Google Play later.
- 30 Oct 2026, 07:04: owner: titles could be selected by a long press → off inside the app (website side, live).
  Test 6 (navy bars) built; the owner's screenshot still looked like test 5 (white bars).
- 30 Oct 2026, 06:43: the owner added the `direct` DNS line; on his Wi‑Fi (pilotix.online still cut) the app
  opened Pilotix through the backup door by itself ✅. His screenshot showed the login page under the
  phone's bars → fixed (pages between the bars).
- 30 Oct 2026: owner's 1st test (video): the app opened, but pilotix.online didn't answer from his Wi‑Fi
  (his computer had the same timeout; his speed test was 140 Mbps) and the app wrongly said « No internet ».
  Fixed: start page + doors + true messages + build number. Owner asked: « the app should ask for
  permission for notification » → done at app start.
- 29 Oct 2026: started (owner said "start now" instead of Monday). Steps 1–4 done: the app, icon,
  start screen, no-internet screen, GitHub build + download link. Couldn't run it on a phone from the
  cloud (no Android emulator there): the owner's phone test is next.

## iPhone (step 10, started 2 Dec 2026 on `preview/ios-app`)

The owner: « my teams need it urgently », « follow all Apple rules » (reel of the 12 reasons Apple refuses apps).

- `mobile/ios` (Capacitor 8.6, Swift Package Manager, no CocoaPods), app ID `com.pilotix.app`, iPhone only
  (`TARGETED_DEVICE_FAMILY = 1`), portrait, iOS 15+. Same `www/` (start animation, doors, « no internet » screens).
- `SceneDelegate.swift › PilotixRootViewController`: the pages sit between the top bar and the home bar on navy, light
  icons in the top bar — the iPhone twin of Android's `keepPagesBetweenTheBars()` (the website has no safe-area padding).
- Apple's rules already in: camera and photo texts (FR + EN) in `Info.plist`, `ITSAppUsesNonExemptEncryption = NO`
  (HTTPS only), `arm64`, icon = `resources/icon-only.png` (no transparency), navy start screen, `PrivacyInfo.xcprivacy`
  (no tracking). The website never offers the Android app file on an iPhone (`apps/web/src/lib/appUpdate.ts`, rule 2.5.2:
  goes live with the next website deploy).
- `.github/workflows/ios.yml` (GitHub's online Mac, `preview/ios-app` only): simulator build with no Apple account,
  pictures on a small, a middle and a big iPhone (`scripts/ios-pictures.sh`, artifact `iphone-pictures`), the simulator
  app zipped (artifact `iphone-simulator-app`, to try in a browser).
- Not done yet: notifications on iPhone (Apple push key from the paid account, Firebase iOS, the server's iOS message),
  WhatsApp photos on iPhone (today the link; the share sheet is possible), TestFlight upload (App Store Connect API key).
- Before Apple's public review (the owner decides, website changes): no Google button in the iPhone app (rule 4.8) or
  add Sign in with Apple; no plans, prices or payments in the iPhone app (3.1.1); no « bientôt » screens (2.1); a review
  account that works with sample data (2.1); account deletion easy to find (5.1.1); support + privacy links.
- First pictures (2 Dec 2026, iPhone test 3, branch `artifact-ios-pictures`): the app runs on iPhone SE (3rd gen),
  iPhone 17 and iPhone 17 Pro Max simulators; the pages sit between the bars on navy. The live website still shows the
  Android « Nouvelle app Pilotix à installer » sheet on the iPhone until this branch's `lib/appUpdate.ts` is deployed.
  The Pro Max opened the backup door (direct.pilotix.online) on GitHub's Mac: check which door a real iPhone opens.
  The artifacts of GitHub's storage can't be downloaded from Claude's cloud (its proxy): read the pictures branch.
