# Security quick wins — inventory

> Ledger P1-07b (14 Dec 2026), ROADMAP Phase 1 item 5. `packages/core/src/test/securityquickwins.test.ts` checks that
> each number and file on this page is still what the code says, and that a new kind of token or a new body limit is
> not added without a line here. Nothing on this page changed the code: each gap found is its own ledger row (below).

Four parts: how long a login lasts, how a webhook proves who sent it, what an upload may be, and the limits of the public
order form and landing pages. The CI-only `JWT_SECRET` / `DATA_KEY` were P1-07a (`config.ts › CI_ONLY_SECRETS`).

## 1. How long a login lasts

Every token is a signed JWT (`@nestjs/jwt`). A shop's tokens are signed with `JWT_SECRET`; the platform's staff, the
store picker, the second step and the backup door use their own secrets derived from it (`staffSecret`, `pickSecret`, `twoStepSecret`, `doorSecret`), so
one kind is never accepted as another. During a planned change of `JWT_SECRET` the old key still reads what it signed,
until a date (`apps/server/src/loginkeys.ts`, R-11a, [secrets.md](secrets.md) §1.1); it never signs.

| Token | Lives | Where it is made | How it ends early |
|---|---|---|---|
| A shop session, in a browser | `12h` (`JWT_EXPIRES`, default `'12h'`) | `apps/server/src/config.ts › jwtExpires`, `api.ts › signShop` | « Se déconnecter » (its `jti` revoked, `platform.revoked_tokens`); a new password (`token_version`); account disabled; shop archived / deleted |
| A shop session, in the phone app | `7d` (`APP_EXPIRES`), again at each use | `api.ts › signShop` (User-Agent contains `PilotixApp`, and with `PLAY_INTEGRITY_MODE=required` a good Google Play Integrity proof too: `integrity.ts › phoneLogin`, rule in `packages/core/src/appintegrity.ts`; marked `app: 1`), rule in `packages/core/src/appsession.ts` | the same as above; 7 days without use; « Se déconnecter » refuses the session's id for 7 days (`revokeUntil`), so a copy renewed just before is refused too |
| A phone session renewed at use (AuthGuard) | `7d` from that use | `api.ts › AuthGuard.renewApp`: a phone token more than an hour old gets a fresh one of the same session (same `jti`) in the `X-Pilotix-Token` header (exposed by CORS, `main.ts`); the page keeps it (`web backend.ts › renewed`). A phone token made before 15 Dec 2026 (30 days, no mark) is moved to this rule at its first use | the same as above |
| The phone app's Play Integrity nonce (P1-07c2a) | `300` s (`PLAY_INTEGRITY.maxAgeSeconds`), once | `api.ts › appNonce` (`/auth/app-nonce`, HMAC of `JWT_SECRET`, `appintegrity.ts › makeNonce`); Google's verdict must be as young | used once (kept in `platform.revoked_tokens`) |
| The store picker's ticket | `15m` | `api.ts › pickTicket` (`pickSecret`) | a new password (`atv`) |
| The login's second-step ticket | `10m` | `api.ts › proven` (`twoStepSecret`), only when the person turned the second step on (`packages/core/src/platform/twostep.ts`, R-06a) | a new password or an administrator's reset (`atv`) |
| The backup door's ticket (pilotix.online ↔ direct) | `2m` (`DOOR_TICKET_LIFE`), opens once | `api.ts › doorTicket` (`doorSecret`) | used once (revoked); the session it came from ends |
| A platform staff session | `12h` | `platform.ts › sign` (`staffSecret`) | a new password (`tv`) |
| The staff's second-step ticket (code app or WhatsApp code) | `10m` | `platform.ts` (`staff-totp`, `staff-code`) | — |
| The staff's « remember this device » | `30d` | `platform.ts` (`device`) | a new password (`tv`) |
| An AI assistant's access key (MCP) | `3600` s (`ACCESS_SECONDS`) | `packages/core/src/mcp-server.ts` | the link cut in Pilotix; the person's new password |
| An AI assistant's « Autoriser » code | `300` s (`CODE_SECONDS`), once | `mcp-server.ts` | — |
| An AI assistant's « Autoriser » page | `600` s (`ASK_SECONDS`) | `mcp-server.ts` | — |
| An AI assistant's renewal key (`pxr_…`) | as long as the link is used (each use moves the end `IDLE_DAYS` later) | `mcp-server.ts › renewalKey` | the link cut; used twice outside a retry |
| An AI assistant's one-time photo address | `600` s (`PHOTO_SECONDS`) | `packages/core/src/mcp-tools.ts` | — |
| An AI assistant's link left unused | `90` days (`IDLE_DAYS`) | `mcp-server.ts` | cut in « Assistants IA » |
| A password reset link | `30` minutes (`RESET_MINUTES`), once | `packages/core/src/passwordReset.ts` | a newer link; used |
| A WhatsApp phone code | `10 * 60_000` ms (`PHONE_CODE.ttlMs`), 5 tries | `packages/core/src/platform/phone.ts` | — |

Every check that reads a shop token (`api.ts › AuthGuard`, `live.ts › handleConnection`) refuses a revoked `jti`, a
token of an older `token_version`, a disabled account and a closed shop; the live connection checks the same again
while it is open (`live.ts › stillOk`). The web app keeps its token in the browser's `localStorage` (`px.token`,
`apps/web/src/lib/store.ts`); the app's own Content-Security-Policy (`deploy/Caddyfile`) runs only Pilotix's scripts.

## 2. How a webhook proves who sent it

| Door | Proof | Where |
|---|---|---|
| `POST /api/hooks/meta` (a shop's own Meta app) | Meta's signature `x-hub-signature-256` over the body as it came (`rawBody`; without it, the body written again), HMAC-SHA256 with the shop's Meta app secret, constant time; no secret set → nothing taken | `api.ts › metaSigned`, `metaHook`; `main.ts` `rawBody: true` |
| `POST /api/hooks/meta-app` (Pilotix's own Meta app) | the same signature with Pilotix's Meta app secret, or Instagram's; a bad one is counted (`noteBadSignature`) | `api.ts › metaAppHook` |
| `POST /api/hooks/meta-deletion` | Meta's `signed_request` (HMAC-SHA256 with the app secret) | `packages/core/src/social-server.ts › parseSignedRequest` |
| `GET /api/hooks/meta`, `/api/hooks/meta-app` (Meta's check) | the verify token | `api.ts` |
| `POST /api/hooks/orders/:channel`, `/courier/:companyId`, `/sms`, `/tiktok`, `/cron` | a key (address `?key=` or a header), constant time; no signature from the sender | [webhook-keys.md](webhook-keys.md) |

### Which senders could sign (P1-07e, 14 Dec 2026)

Read from each sender's own documentation on 14 Dec 2026. Only three couriers call Pilotix at all
(`couriers/kinds.ts › webhook`): ZR and Maystro (registered by the API), Yalidine (pasted by hand). EcoTrack, NOEST,
Zimou and the others have no webhook: Pilotix reads their statuses every 5 minutes (`couriers/catalog.ts`), so there is
nothing to sign. The key stays in every case, so no sender is cut when a signature is added.

| Sender | Door | Signs its calls? | How (from its documentation) | Next |
|---|---|---|---|---|
| ZR Express (new platform) | `hooks/courier/:companyId` | **Yes** | Svix: headers `svix-id`, `svix-timestamp`, `svix-signature`; HMAC-SHA256 over `{svix-id}.{svix-timestamp}.{raw body}` (the standard Svix scheme: ZR’s page says to use Svix’s library over the raw body); the endpoint's secret (`whsec_…`) is not in the create answer, it is read with `GET …/webhooks/endpoints/{id}/secret` (docs.zrexpress.app › Webhook integration guide, getEndpointSecretEndpoint; the two pages give different paths) | P1-07f |
| SMS Gateway for Android | `hooks/sms` | **Yes** | headers `X-Signature` (hex) and `X-Timestamp` (Unix seconds); HMAC-SHA256 over the raw body followed by the timestamp; the signing key is made by the app, shown in its Settings › Webhooks › Signing Key (docs.sms-gate.app › Webhooks). Whether the cloud server (`api.sms-gate.app`) signs too is not said | P1-07g |
| TikTok (TikTok for Developers webhooks) | `hooks/tiktok` | **Yes**, for TikTok's own calls | header `TikTok-Signature: t=<timestamp>,s=<signature>`; HMAC-SHA256 over `<timestamp>.<raw body>` with the app's client secret (developers.tiktok.com › Webhooks verification). A bridge tool calling this door instead signs in its own way or not at all | none: nothing registers this door as a TikTok callback today (P1-07h, below) |
| Maystro Delivery | `hooks/courier/:companyId` | **Not said** | its public pages (maystro-delivery.com, Integrations) publish no API or webhook documentation; Pilotix's hook has no custom header either (`maystro.ts › webhook`) | key only; ask Maystro if it ever documents a signature |
| Yalidine | `hooks/courier/:companyId` | **Unknown** | its API documentation (yalidine.app › Développement) is behind its login and refused the read (403) | key only; to be read from inside a Yalidine account |
| Stores (`hooks/orders`), the shop's crontab (`hooks/cron`) | — | No | a store, sheet or crontab calls a URL; nothing is signed by a standard sender | key only |

## 3. What an upload may be

**Size.** Every request body is 5 MB at most (`main.ts`, Fastify `bodyLimit`), less on some doors, and a JSON body with
too many items is refused before it is checked (`core.inputTooBig`, 413):

| Door | Most |
|---|---|
| everything else (the app's own actions, pictures sent as `data:` links, imports) | `5 * 1024 * 1024` |
| `/api/auth/…`, `/api/platform/auth/…` | `64 * 1024` |
| `/api/mcp/upload/…` (a photo an assistant sends) | `16 * 1024 * 1024` |
| `/api/mcp…` | `256 * 1024` |
| `/api/lp/…` (landing pages' doors) | `64 * 1024` |
| `/api/hooks/…` | `1024 * 1024` |
| `/api/cm/video/…` (a planned post's video, in pieces of 8 MB, each the size announced) | `9 * 1024 * 1024` |

**Type.** Pictures come as `data:image/…;base64,…` links:

| Picture | Types taken | Bytes checked? | Where |
|---|---|---|---|
| The shop's logo | PNG, JPEG, WebP, `LOGO_MAX` 160,000 characters (SVG only from the demo seed) | yes, by the first bytes (`picturebytes.ts › pictureOk`, since P1-07d; the logo it already has passes as it is) | `packages/core/src/modules/boutiques.ts › setShopLogo` |
| Message AI agent's photos | JPEG, PNG, GIF, WebP | yes, by the first bytes (`mimeOf`) | `packages/core/src/modules/dellalphotos.ts › fromDataUrl` |
| Products › Photos (HD) | JPEG, PNG, WebP | yes, by the first bytes (`photoKind`) | `packages/core/src/photo-prepare.ts` |
| A photo an AI assistant sends (`/api/mcp/upload/…`) | JPEG, PNG, WebP, 15 MB | yes, by the first bytes (`photoKind`, else 415) | `packages/core/src/mcp-server.ts` |
| SAV fault photos | JPEG, PNG, WebP, 900,000 characters | yes, by the first bytes (`pictureOk` in `faults.ts › saveFault`, since P1-07d) | `packages/core/src/modules/faults.ts`, `sav.ts` |
| A product's photo on its landing pages | PNG, JPEG, WebP, GIF (links and the demo's SVG drawings unchanged) | yes, when saved, by the first bytes (`picturebytes.ts › productPhotoOk` in `catalog.ts › saveProduct`; the Studio's and Products › Photos' small copies by `pictureOk`, since P1-07d; a photo saved before passes as it is) | `packages/core/src/modules/landing.ts › productPhotoFile` |

A planned post's video (`/api/cm/video/…`) is checked for its announced size, piece by piece (`apps/server/src/media.ts › writePart`), not for its type. Every picture is sent back with an `image/…` type and `X-Content-Type-Options: nosniff` (`deploy/Caddyfile`, every
answer of the site), so a browser never runs a « picture » that is something else.

## 4. Public order form and landing pages: rate limits

Done by S-04 (ledger S-04a…S-04f): the numbers live in one place, `packages/shared/src/rate-limits.ts`, counted in Redis.

| What | Limit | Where |
|---|---|---|
| The landing pages' 7 doors (order, book, code, optin, lead, seen, ack), per address | `LANDING_RATE_LIMITS` | `packages/shared/src/rate-limits.ts` |
| The order form per phone (silent « merci », nothing saved: D30) | `LANDING_PHONE_RATE_LIMITS` | the same |
| Public pages, pictures, webhooks per key | `DOOR_RATE_LIMITS` | the same |
| The app's actions per person and shop | `USER_RATE_LIMITS` | the same |
| Logins, sign-up, phone codes, password resets per address | `apps/server/src/limits.ts` (memory + Redis) | — |
| Cloudflare's rule in front (order / code / optin / book, 30 per 10 s per address) | D31 (closed) | Cloudflare |

Each of the 86 public doors and its limit: [public-routes.md](public-routes.md).

## Gaps found

Each is its own ledger row and change, with a test:

| Row | Gap | Why it matters |
|---|---|---|
| P1-07c | The phone app's 30-day session is chosen by the User-Agent alone (`/\bPilotixApp\b/`): a browser that sends that word gets 30 days instead of 12 h; and a phone session never ends for being unused. | A stolen token lasts up to 30 days unless the person logs out or changes the password. How long the phone stays logged in is the owner's choice: decision first. **Done in part (P1-07c, 15 Dec 2026, D34 answer A):** a phone session lives 7 days and starts again at each use (`packages/core/src/appsession.ts`, `test/appsession.test.ts`); a phone not used for 7 days logs in again. Left: only a real phone-app login getting it (the User-Agent can be typed by anyone) → P1-07c2. |
| P1-07c2 | The phone session is still chosen by the User-Agent alone: a browser that types `PilotixApp` gets 7 days renewed at use instead of 12 h. | Only a proof made by the phone app itself (e.g. Google Play Integrity, or a key kept in the phone's own keystore at first start) tells a real phone; that is a change in `mobile/`, published to the phones: the owner's yes first. **D37 answer A (Play Integrity). Server and page done (P1-07c2a, 16 Dec 2026):** `/auth/app-nonce`, the proof judged in `packages/core/src/appintegrity.ts` (our app from the Play Store, a real phone, this nonce, once, within 300 s), `PLAY_INTEGRITY_MODE` off (default, as before) / watch / required; the page sends the proof when the app has the `PlayIntegrity` plugin (`web lib/appProof.ts`). **The app's plugin ready on its branch** (P1-07c2b, `preview/ap-P1-07c2b`, 16 Dec 2026): `mobile/…/PlayIntegrityPlugin.java` (`ready`, `proof({ nonce })`, a classic request with `com.google.android.play:integrity` 1.6.0), pinned by `core/src/test/appintegrity-app.test.ts`; on `main` only with the owner's yes (a new app on the phones). Left after it: the Play Console link, then `watch`, then `required`. |
| P1-07d | The shop's logo, a product's landing photo and the SAV fault photos keep the type they were sent as; their first bytes are not checked (the Message AI agent's photos and Products › Photos are). | Harmless in browsers today (`image/…` + `nosniff`), but one rule for every picture (`photo-prepare.ts › photoKind`) removes the difference. **Fixed (P1-07d, 14 Dec 2026):** one rule, `packages/core/src/picturebytes.ts`, read by all of them; test `picturebytes.test.ts`. |
| P1-07e | The courier, SMS and TikTok webhooks prove the sender with a key only. Where a company signs its calls (to be checked company by company), the signature is not read. | A key leaks with an address (see webhook-keys.md); a signature does not. Check first which senders sign; a row per sender that does. **Checked (P1-07e, 14 Dec 2026):** ZR, SMS Gateway for Android and TikTok sign (§2, « Which senders could sign »); Maystro does not say; Yalidine's documentation could not be read. |
| P1-07f | ZR signs every webhook call (Svix: `svix-id`, `svix-timestamp`, `svix-signature`), but `hooks/courier` reads only the key. | A ZR call with a leaked key is taken. Read the endpoint's secret once when instant updates are turned on (`zr.ts › webhook.on`), keep it sealed, and check the signature over the raw body (timestamp not too old; `courierHook` reads the parsed body today, so it needs the raw body like the Meta doors); the key kept, so a missing secret cuts nothing. **Done (P1-07f, 14 Dec 2026):** `delivery.webhookOn` reads the secret (`zr.ts › webhook.secret`), keeps it sealed as the company's `webhook_secret`; `delivery.hook` then needs the key AND a right `v1` signature over the raw body, timestamp within 5 minutes (`couriers/svix.ts`, `test/svix.test.ts`, `zr.test.ts`). A ZR company turned on before this push keeps the key alone until « Statuts en direct » is turned on again. |
| P1-07g | SMS Gateway for Android signs its webhook calls (`X-Signature`, `X-Timestamp`), but `hooks/sms` reads only the key. | A fake SMS report with a leaked key is taken. The shop pastes the gateway's signing key in Pilot Automations › Réglages (optional); when set, the signature over the raw body + timestamp is checked; first check on a real gateway whether the cloud server signs too. **Done (P1-07g, 15 Dec 2026):** an optional « Clé de signature » in Pilot Automations › Réglages (SMS Gateway for Android only), kept sealed as `secret_notify_sms_sign`, never sent back to the page; when kept, `hooks/sms` (`notify.hookAuth`) needs the hook key AND a right `X-Signature` (hex HMAC-SHA256 of the raw body + `X-Timestamp`, within 5 minutes, `smssign.ts`, `test/smssign.test.ts`); empty = the key alone as before; « Retirer la clé de signature » goes back to it. Still to see on a real gateway: whether the cloud server signs (a shop using it should leave the field empty until checked). |
| P1-07h | TikTok signs its own webhook calls (`TikTok-Signature`, client secret), but `hooks/tiktok` reads only the verify token. | When the sender is TikTok itself (not a bridge), the signature can be required with the app's client secret; first check which sender the shops really use. **Closed without a change (P1-07h, 15 Dec 2026):** nothing registers `hooks/tiktok` as a TikTok callback today, so no call there carries a TikTok signature to check. (1) TikTok for Developers webhooks carry no chat messages: their only events are `authorization.removed`, `video.upload.failed`, `video.publish.completed`, `portability.download.ready` (developers.tiktok.com › Webhooks events, read 15 Dec 2026). (2) Their callback address is one per developer app, set in TikTok's Developer Portal with that app's client secret; Pilotix's only TikTok app is the TikTok for Business login app for the ads (`social.ts` / `social-server.ts`: `app_id` + sealed secret, sent to `oauth2/access_token/`); it is not a TikTok for Developers app, has no webhook callback, and nothing verifies `TikTok-Signature` (the Message AI agent's `tiktokToken` slot is not a client secret either). (3) TikTok's body is `{ client_key, event, create_time, user_openid, content: "<JSON text>" }`; `api.ts › tiktokHook` needs `user_id` / `sender.id` and `text` / `content.text`, so a call shaped like TikTok's is refused (400, or 401 without the verify token) before anything is saved. The page says so too: « via un outil relais » (`messages.settings.tiktokHelp`). The sender is always a relay tool the shop sets up, which sends Pilotix's own shape with the verify token; that token stays the proof (`webhook-keys.md`, « Changer la clé »). If Pilotix one day registers a TikTok app for messages and webhooks, its client secret and `TikTok-Signature` check come with it. |
