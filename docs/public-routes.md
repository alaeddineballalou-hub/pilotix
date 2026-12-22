# Public doors — the routes open without a login

> Written from the code (`packages/core/src/publicroutes.ts` reads every `@Public()` of `apps/server/src/api.ts`,
> `mcp.ts` and `platform.ts`; the descriptions are in `packages/core/src/publicdoors.ts`, one per handler).
> `packages/core/src/test/publicroutes.test.ts` fails when this file differs from the code, or when a `@Public()` door
> has no description: a new door without a login always shows here. To write it again: `UPDATE_PUBLIC_ROUTES=1 npm test`.
> Ledger P1-04 (14 Dec 2026). A gap found here is its own change with a test (ledger rows P1-04a…).

**88 doors** (a route decorator under `@Public()`; one door may answer on two paths, e.g. `/api/lp/…` and
`/api/s/<shop>/lp/…`): `api.ts` 76, `mcp.ts` 9, `platform.ts` 3.

## Keys

What lets a request through, since no login does (each door's own key is in its row).

| Strength | Meaning | Doors |
|---|---|--:|
| strong | a secret of about 96 bits or more, made by the server or the outside service, signed or compared in constant time | 37 |
| medium | a shorter secret, or one a person types (a password, a code sent to them) | 11 |
| open | nothing secret: anyone may call it (a page, a picture, a form, a fixed answer) | 40 |

## Gaps found

- none

## Limits

Counted per address = per IPv6 /64 block (`net.ts › ipNet`). Three kinds:

- **Door limit** (S-04c, `apps/server/src/ratelimit.ts › guardPublicDoors`, before the body is read; 429 above it):
  every request of a page, picture or webhook route, read here from the route by `@pilotix/shared › doorRateKind`.
  page: 1200 / 10 min per address · picture: 6000 / 10 min per address · webhook: 6000 / 10 min per webhook and sender, 20000 / 10 min per sender.
- **Landing limits** (`ratelimit.ts › overLanding`, `overLandingPhone`; above them the same answer, nothing done):
  order 30 / 10 min · book 12 / 10 min · code 20 / 10 min · optin 30 / 10 min · lead 120 / 10 min · seen 600 / 10 min · ack 120 / 10 min per address; order 10 / 10 min per phone and shop.
- **Login limits** (`limits.ts › checkLogin`, 15 min, shared in Redis): « N calls » = every call counts; « N failures » =
  only wrong tries count; « N tries » = every try counts until it succeeds (login).

## Every door

« Own limit » is the handler's own, helpers included; « Limit calls » is read from its body (`checkLogin`, `failedLogin`, `overLanding`, `overLandingPhone`, `overRate`, `overUser`, `robotGate`, `syncTurnstile`).

| Door | Handler | Reads / writes | Key (strength) | Door limit | Own limit | Limit calls |
|---|---|---|---|---|---|---|
| `GET /api/reorder/:id/:token` `/api/s/:shop/reorder/:id/:token` | `api.ts` `reorderPage` | Sends the old long « commander à nouveau » page (reads nothing). | the link's 64-hex token (shape checked only) (strong) | page | none of its own | — |
| `POST /api/reorder/:id/:token` `/api/s/:shop/reorder/:id/:token` | `api.ts` `reorder` | Restores a cancelled order (`reactivateCancelledOrder`). | the link's 64-hex token, kept hashed (strong) | page | none of its own | — |
| `GET /api/r/:code` `/api/s/:shop/r/:code` | `api.ts` `reorderShortPage` | Reads the order's product photo for the short link's page (`orders.reorderPage`). | the short link's 10-letter code (59 bits) (medium) | page | 100 failures (wrong or used codes) / 15 min per address, then 429 and a Doctor line (P1-04a) | — |
| `POST /api/r/:code` `/api/s/:shop/r/:code` | `api.ts` `reorderShort` | Restores the cancelled order, or Suivi's « relivrer » / a new order in Confirmation (`reactivateByCode`, `suivi.reactivateLink`). | the short link's 10-letter code (59 bits) (medium) | page | 100 failures (wrong or used codes) / 15 min per address, then 429 and a Doctor line (P1-04a) | — |
| `GET /api/domain/r/:code` | `api.ts` `domainReorderPage` | The short link's page on the shop's own domain (as `r/:code`). | the short link's 10-letter code (59 bits) (medium) | page | 100 failures (wrong or used codes) / 15 min per address, then 429 and a Doctor line (P1-04a) | — |
| `POST /api/domain/r/:code` | `api.ts` `domainReorder` | The short link's button on the shop's own domain (as `r/:code`). | the short link's 10-letter code (59 bits) (medium) | page | 100 failures (wrong or used codes) / 15 min per address, then 429 and a Doctor line (P1-04a) | — |
| `GET /api/health` | `api.ts` `health` | Reads `SELECT 1` on the platform database. | none: open to anyone (open) | — | none of its own | — |
| `POST /api/auth/phone` | `api.ts` `phone` | « Vérifiez votre numéro »: saves the account's phone, or sends / checks a WhatsApp code. | the login's picker ticket (signed, 15 min) + the WhatsApp code (6 digits) (medium) | — | 20 calls (codes asked) and 20 failures (wrong codes) / 15 min per address; per account 1 code a minute, 5 an hour, 5 tries each; 60 codes an hour on the whole platform (`PHONE_CODE.platformPerHour`, with the sign-up form) | `checkLogin` `failedLogin` |
| `POST /api/auth/app-nonce` | `api.ts` `appNonce` | Makes a one-time number for the phone app's Play Integrity proof at its next login (`appintegrity.ts › makeNonce`, an HMAC of the server's secret; reads and writes nothing). | none: open to anyone (open) | — | none of its own | — |
| `POST /api/auth/login` | `api.ts` `login` | Checks the password, then the second step (when the person turned it on), the picker or a shop token. | e-mail + password (a person types it) (medium) | — | 10 tries / 15 min per address, 5 per e-mail and address, a count per account; robot check (Turnstile) after failures | `checkLogin` `failedLogin` `robotGate` |
| `POST /api/auth/twostep` | `api.ts` `twoStep` | The second step of the login: the authenticator's 6 digits or a backup code, then the picker or a shop token. | the login's second-step ticket (signed, 10 min, token version) + 6 digits or a backup code (50 bits), each once (medium) | — | 10 failures / 15 min per address, 5 per account | `checkLogin` `failedLogin` |
| `POST /api/auth/social` | `api.ts` `social` | Google login: makes or reads the account, then the second step (when the person turned it on), the picker or a shop token. | Google's signed identity token (strong) | — | 20 failures / 15 min per address | `checkLogin` `failedLogin` |
| `POST /api/auth/pick` | `api.ts` `pick` | Enters the chosen shop: a shop token. | the picker ticket (signed, 15 min, token version) (strong) | — | none of its own | — |
| `GET /api/door` | `api.ts` `doorState` | Reads whether the backup door is on (control room › Réglages). | none: open to anyone (open) | — | none of its own | — |
| `POST /api/auth/door` | `api.ts` `doorEnter` | Opens the session carried from the other address: a shop token. | the door ticket (signed, 2 min, revoked once used: two calls at the same instant could both pass) (strong) | — | 30 failures / 15 min per address | `checkLogin` `failedLogin` |
| `GET /api/domain-check` | `api.ts` `domainAllowed` | Caddy's question before a certificate: is this domain a shop's (database, then a DNS TXT proof for a domain an active shop set)? | none: open to anyone (open) | — | none of its own | — |
| `GET /api/domain-echo` | `api.ts` `domainEchoAnswer` | Answers the HTTPS test of a shop's own domain (reads nothing). | the test's nonce (shape checked) (open) | — | none of its own | — |
| `GET /api/domain` `/api/domain/:page` | `api.ts` `domainPage` | A shop's own domain: its pages, the list of its pages, robots.txt. | none: a public page or file of an active shop (open) | page | none of its own (Cloudflare keeps it in its cache) | — |
| `GET /api/domain/*` | `api.ts` `domainDeep` | A shop's own domain, any other path: redirect to its home or a page. | none: a public page or file of an active shop (open) | page | none of its own | — |
| `GET /api/s/:store/llms.txt` | `api.ts` `storeLlms` | Always « not found » (closed 3 Dec 2026). | none: open to anyone (open) | page | none of its own | — |
| `GET /api/auth/forgot` | `api.ts` `forgotAvailable` | Reads whether e-mails can be sent. | none: open to anyone (open) | — | none of its own | — |
| `POST /api/auth/logout` | `api.ts` `logout` | Ends this device's session (the token's id is refused from now on). | the shop token itself (signed) (strong) | — | none of its own | — |
| `POST /api/auth/forgot` | `api.ts` `forgot` | E-mails a one-time reset link (same answer whether the account exists or not). | an e-mail address (open) | — | 5 calls / 15 min per address | `checkLogin` `failedLogin` |
| `GET /api/auth/link/:token` | `api.ts` `linkInfo` | Reads what a link is (reset, invitation, used). | the link's token (server-made) (strong) | — | none of its own | — |
| `POST /api/auth/reset` | `api.ts` `reset` | Sets a new password from a link (every shop of the person); e-mails « mot de passe changé ». | the link's token (server-made, once) (strong) | — | 10 failures / 15 min per address | `checkLogin` `failedLogin` |
| `POST /api/auth/verify` | `api.ts` `verify` | Marks the account's e-mail as checked. | the e-mail link's token (server-made) (strong) | — | 10 failures / 15 min per address | `checkLogin` `failedLogin` |
| `POST /api/auth/verify/send/ticket` | `api.ts` `verifySendTicket` | E-mails the e-mail check link. | the picker ticket (signed, 15 min) (strong) | — | 3 an hour per account | — |
| `GET /api/auth/signup` | `api.ts` `signupInfo` | Reads the sign-up settings (open, trial days, Google client id, WhatsApp). | none: open to anyone (open) | — | none of its own | — |
| `GET /api/auth/store-name` | `api.ts` `storeName` | Reads whether a shop name is free. | none: open to anyone (open) | — | 300 calls / 15 min per address | `checkLogin` `failedLogin` |
| `POST /api/auth/signup` | `api.ts` `signup` | E-mails the sign-up link (nothing is made before it is opened). | none: open to anyone (open) | — | 10 calls / 15 min per address, 3 an hour per e-mail | `checkLogin` `failedLogin` |
| `POST /api/auth/phone-check` | `api.ts` `phoneCheck` | Reads whether a phone is valid and free. | open (the picker ticket, when sent, lets the person's own number pass) (open) | — | 60 calls / 15 min per address, 30 per account | `checkLogin` `failedLogin` |
| `POST /api/auth/signup/code` | `api.ts` `signupCode` | Sends a WhatsApp code to the number typed in the sign-up form. | none: open to anyone (open) | — | 10 calls / 15 min per address; 1 a minute and 5 an hour per number; 60 codes an hour on the whole platform (`PHONE_CODE.platformPerHour`, with « Votre numéro »; a Doctor line when reached) | `checkLogin` `failedLogin` |
| `POST /api/auth/signup/confirm` | `api.ts` `signupConfirm` | Makes the account (and its shop) from the sign-up link, then the picker or a shop token. | the sign-up link's token (server-made, once) (strong) | — | 10 failures / 15 min per address | `checkLogin` `failedLogin` |
| `POST /api/auth/add-store/ticket` | `api.ts` `addStoreTicket` | Makes a new shop (or agency / marketer space) for the account. | the picker ticket (signed, 15 min) (strong) | — | the account's shop limit (`accountStoreLimit`), sign-up open | — |
| `GET /api/legal` | `api.ts` `legal` | Reads the legal text and the company's details. | none: open to anyone (open) | page | none of its own | — |
| `GET /api/app` | `api.ts` `app` | Reads the newest phone app and the lowest build allowed. | none: open to anyone (open) | page | none of its own | — |
| `GET /api/pro` | `api.ts` `pros` | Reads the list of Pro marketers (kept 60 s). | none: open to anyone (open) | page | kept 60 s in memory | — |
| `GET /api/pro/:code` | `api.ts` `pro` | Reads one Pro marketer's card by code. | the marketer's public code (open) | page | none of its own | — |
| `POST /api/hooks/orders/:channel` `/api/s/:shop/hooks/orders/:channel` | `api.ts` `orderHook` | Writes an order sent by a store (a channel's webhook, or « site »); same `ext_order_id` = the same order. | the channel's webhook key (28 characters, ~160 bits) or the shop's (32), in `?key=` or a header, constant time (strong) | webhook | none of its own | — |
| `GET /api/s/:store/:slug` | `api.ts` `storePage` | A shop's landing page on the platform's address (`/api/s/<store>/<page>`), or its move to the pages' address. | none: a public page or file of an active shop (open) | page | none of its own (Cloudflare keeps it in its cache) | — |
| `GET /api/lp/preview-host` | `api.ts` `previewHost` | The empty frame the page editor's preview writes into (reads nothing; sandboxed). | none: open to anyone (open) | — | none of its own | — |
| `GET /api/lp/:slug` `/api/s/:shop/lp/:slug` | `api.ts` `landingPage` | A landing page (`sendLanding`), or its move to the pages' address. | none: a public page or file of an active shop (open) | page | none of its own (Cloudflare keeps it in its cache) | — |
| `GET /api/landing-ready` | `api.ts` `landingReadyCheck` | Reads whether this host is the pages' address. | none: open to anyone (open) | — | none of its own | — |
| `GET /api/llms.txt` | `api.ts` `llmsTxt` | Always « not found » (closed 3 Dec 2026). | none: open to anyone (open) | — | none of its own | — |
| `GET /api/pages-robots.txt` | `api.ts` `pagesRobots` | The pages' robots.txt (fixed text). | none: open to anyone (open) | — | none of its own | — |
| `GET /api/lp/geo/:wilaya` `/api/s/:shop/lp/geo/:wilaya` | `api.ts` `landingGeo` | The communes of a wilaya (fixed list). | none: open to anyone (open) | page | none of its own (Cloudflare keeps it in its cache) | — |
| `GET /api/lp/hd/:id/:file` `/api/s/:shop/lp/hd/:id/:file` | `api.ts` `landingHdPhoto` | A product photo in HD (made once, then kept: `landing_hd`; its JPEG copy for the Meta / TikTok catalogs is made when asked, kept by Cloudflare). Checked P1-04b: a wrong tag answers « not found », so numbers counted up alone find nothing. | the photo's number + its tag (from the photo) (open) | picture | none of its own (Cloudflare keeps it in its cache) | — |
| `GET /api/lp/pp/:id/:file` `/api/s/:shop/lp/pp/:id/:file` | `api.ts` `landingProductPhoto` | A product's main or variant photo (`productPhotoFile`), only for a product that has a landing page, on or off (P1-04b: a product on no page answers « not found »). | the product's number (counted up) + « m » or the variant's number (open) | picture | none of its own (Cloudflare keeps it in its cache) | — |
| `GET /api/lp/icon/:v` `/api/s/:shop/lp/icon/:v` | `api.ts` `landingIcon` | The shop's logo as the pages' tab icon (or Pilotix's). | none: a public page or file of an active shop (open) | picture | none of its own (Cloudflare keeps it in its cache) | — |
| `GET /api/lp/img/:id/:file` `/api/s/:shop/lp/img/:id/:file` | `api.ts` `landingImage` | A landing page's picture (`landing.image`), or a product's Meta catalog picture (`metacatalog.image`). Checked P1-04b, kept open on purpose: only pictures a marketer added for the pages (`landing.addImage`: pages, the shop's site, « Pourquoi nous », descriptions, group pages, the Meta / TikTok catalogs); refusing the ones no live page shows could break a page, a cached page or the catalog, and a secret in the address would change every address Meta keeps. | the picture's number (counted up) (open) | picture | none of its own (Cloudflare keeps it in its cache) | — |
| `GET /api/lp/vid/:id/:file` `/api/s/:shop/lp/vid/:id/:file` | `api.ts` `planVideo` | A planned post's video (CM AI agent). | the file's 24-hex key (96 bits) (strong) | picture | none of its own (Cloudflare keeps it in its cache) | — |
| `GET /api/lp/spyvid/:file` `/api/s/:shop/lp/spyvid/:file` | `api.ts` `spyVideo` | An AI Spy video. | the file's 24-hex key (96 bits) (strong) | picture | none of its own (Cloudflare keeps it in its cache) | — |
| `GET /api/lp/pic/:id/:file` `/api/s/:shop/lp/pic/:id/:file` | `api.ts` `planPhoto` | A planned post's picture (CM AI agent). | the file's 24-hex key (96 bits) (strong) | picture | none of its own (Cloudflare keeps it in its cache) | — |
| `GET /api/lp/dp/:id/:file` `/api/s/:shop/lp/dp/:id/:file` | `api.ts` `dellalPhoto` | A photo the Message AI agent sends a customer. | the file's 24-hex key (96 bits) (strong) | picture | none of its own (Cloudflare keeps it in its cache) | — |
| `GET /api/lp/ph/:id/:key` `/api/s/:shop/lp/ph/:id/:key` | `api.ts` `photoPage` | A product's photo page (link sent to a customer; noindex, strict CSP). | the page's 24-hex key (96 bits) (strong) | picture | none of its own (Cloudflare keeps it 5 min) | — |
| `POST /api/lp/:slug/order` `/api/s/:shop/lp/:slug/order` | `api.ts` `landingOrder` | Writes a landing page order (`landing.submit`); above the limit: the same « merci », nothing saved (D30). | none: open to anyone (open) | — | `LANDING_RATE_LIMITS.order` per address + `LANDING_PHONE_RATE_LIMITS.order` per phone and shop; cross-site refused; Cloudflare rule D31 | `overLanding` `overLandingPhone` |
| `POST /api/site/book` `/api/s/:shop/site/book` | `api.ts` `siteBook` | Writes a booking of the shop's website (`site.book`). | none: open to anyone (open) | — | `LANDING_RATE_LIMITS.book` per address; honeypot field and form age; cross-site refused; Cloudflare rule D31 | `overLanding` |
| `POST /api/lp/:slug/code` `/api/s/:shop/lp/:slug/code` | `api.ts` `landingCode` | Reads whether a discount code is good for a page. | open (the code is what the customer types) (open) | — | `LANDING_RATE_LIMITS.code` per address; cross-site refused; Cloudflare rule D31 | `overLanding` |
| `POST /api/lp/:slug/optin` `/api/s/:shop/lp/:slug/optin` | `api.ts` `landingOptin` | Writes a customer's « offres WhatsApp » yes (`landing.optin`). | none: open to anyone (open) | — | `LANDING_RATE_LIMITS.optin` per address; cross-site refused; Cloudflare rule D31 | `overLanding` |
| `POST /api/lp/:slug/lead` `/api/s/:shop/lp/:slug/lead` | `api.ts` `landingLead` | Writes an abandoned form (`landing.capture`). | none: open to anyone (open) | — | `LANDING_RATE_LIMITS.lead` per address; cross-site and team browsers refused | `overLanding` |
| `POST /api/lp/:slug/seen` `/api/s/:shop/lp/:slug/seen` | `api.ts` `landingSeen` | Counts a page view and its Meta / TikTok event. | none: open to anyone (open) | — | `LANDING_RATE_LIMITS.seen` per address; cross-site refused | `overLanding` |
| `POST /api/push/ack/:code` `/api/s/:shop/push/ack/:code` | `api.ts` `pushAck` | Notes that a phone received a notification (`push.ack`). | the notification's 32-hex code (strong) | — | `LANDING_RATE_LIMITS.ack` per address | `overLanding` |
| `GET /api/hooks/courier/:companyId` `/api/s/:shop/hooks/courier/:companyId` | `api.ts` `courierHookCheck` | Echoes a courier's `crc_token` check (letters, digits, `._-` only; reads nothing). | none: open to anyone (open) | webhook | none of its own | — |
| `POST /api/hooks/courier/:companyId` `/api/s/:shop/hooks/courier/:companyId` | `api.ts` `courierHook` | A courier says parcels changed: checked (`delivery.hookAuth`), saved, then Pilotix asks the courier's own API for those parcels (`delivery.hookWork` → `syncCompany`). | the company's webhook key (server-made, sealed), in `?key=` (the address registered with the courier) or header `x-pilotix-key`, constant time; kept out of Caddy's logs, its error line too (P1-04c3) (strong) | webhook | none of its own | — |
| `GET /api/hooks/meta` `/api/s/:shop/hooks/meta` | `api.ts` `metaVerify` | Meta's one-time check of a shop's webhook. | the Message AI agent's verify token (`dellal-` + 24 letters, 120 bits), in `?hub.verify_token=`, constant time; kept out of Caddy's logs, its error line too (P1-04c4) (strong) | webhook | none of its own | — |
| `POST /api/hooks/meta` `/api/s/:shop/hooks/meta` | `api.ts` `metaHook` | A shop's Meta messages and comments: written, then answered by the Message AI agent. | Meta's signature (`x-hub-signature-256`, the shop's Meta app secret) (strong) | webhook | none of its own | — |
| `GET /api/oauth/meta/callback` | `api.ts` `oauthMeta` | End of a Meta login: links the account (`finishLogin`). | the login's `state` (server-made) + Meta's code (strong) | — | none of its own | — |
| `GET /api/oauth/tiktok/callback` | `api.ts` `oauthTiktok` | End of a TikTok login: links the account (`finishLogin`). | the login's `state` (server-made) + TikTok's code (strong) | — | none of its own | — |
| `POST /api/oauth/confirm` | `api.ts` `oauthConfirm` | The person's yes / no to the linked page and ad accounts (`confirmLogin`). | the login's `state` + its key (server-made) (strong) | — | 20 calls / 15 min per address | `checkLogin` `failedLogin` |
| `GET /api/hooks/meta-app` | `api.ts` `metaAppVerify` | Meta's one-time check of Pilotix's own app webhook. | Pilot AI's verify token, in `?hub.verify_token=`, constant time; kept out of Caddy's logs, its error line too (P1-04c4) (strong) | webhook | none of its own | — |
| `POST /api/hooks/meta-app` | `api.ts` `metaAppHook` | Pilotix's own Meta app: messages and comments routed to their shops; a bad signature is noted. | Meta's signature (Pilotix's Meta or Instagram app secret) (strong) | webhook | none of its own | — |
| `POST /api/hooks/meta-deletion` | `api.ts` `metaDeletion` | Meta's data deletion request: removes the linked Meta accounts of that user. | Meta's `signed_request` (Pilotix's Meta app secret) (strong) | webhook | none of its own | — |
| `GET /api/hooks/meta-deletion/:code` | `api.ts` `metaDeletionPage` | The deletion request's status page. | the request's confirmation code (medium) | webhook | none of its own | — |
| `POST /api/hooks/sms` `/api/s/:shop/hooks/sms` | `api.ts` `smsHook` | The SMS gateway's events (delivered, failed, replies) for the Delivery AI agent. | the notify hook key (32 letters, server-made), in `?key=` or header `x-webhook-key`, constant time; when the shop kept the gateway's signing key (P1-07g), its `X-Signature` over the raw body + `X-Timestamp` too (`notify.hookAuth`) (strong) | webhook | none of its own | — |
| `POST /api/hooks/tiktok` `/api/s/:shop/hooks/tiktok` | `api.ts` `tiktokHook` | A TikTok message: answered by the Message AI agent. | the Message AI agent's verify token (120 bits), in `?key=` or header `x-webhook-key`, constant time (strong) | webhook | none of its own | — |
| `POST /api/hooks/cron` `/api/s/:shop/hooks/cron` | `api.ts` `cron` | Starts the shop's background work (CM, landing, notify, automations, Message AI agent…). | the shop's cron key (32 letters, server-made), in header `x-webhook-key` (the sample of Réglages) or `?key=`, constant time (strong) | webhook | none of its own (the shop's subscription must be active) | — |
| `GET /api/mcp/resource` | `mcp.ts` `resourceMeta` | The MCP server's OAuth resource description (fixed). | none: open to anyone (open) | — | none of its own | — |
| `GET /api/mcp/server` | `mcp.ts` `serverMeta` | The MCP server's OAuth server description (fixed). | none: open to anyone (open) | — | none of its own | — |
| `POST /api/mcp/register` | `mcp.ts` `register` | Registers an assistant (OAuth client; callback addresses limited to Claude, ChatGPT and the tools `redirectKind` allows): a signed client id, nothing written. | none: open to anyone (open) | — | 300 calls / 15 min per address | `checkLogin` `failedLogin` |
| `GET /api/mcp/authorize` | `mcp.ts` `authorize` | Checks the OAuth request and sends the person to Pilotix's login to say yes. | the signed client id (strong) | — | none of its own | — |
| `POST /api/mcp/token` | `mcp.ts` `token` | Gives an access token for a code or a refresh token. | the OAuth code / refresh token (sealed by the server) + PKCE (strong) | — | 300 failures / 15 min per address | `checkLogin` `failedLogin` |
| `POST /api/mcp` | `mcp.ts` `message` | An assistant's tool calls (read or, when allowed, change the shop). | the access token (sealed by the server; the link must still be on) (strong) | — | `MCP_RATE_LIMITS.calls` per link (Redis, every server copy); 20 messages per request | — |
| `GET /api/mcp` | `mcp.ts` `noStream` | Always « method not allowed » after the token check. | the access token (strong) | — | none of its own | — |
| `DELETE /api/mcp` | `mcp.ts` `noSession` | Always « method not allowed » after the token check. | the access token (strong) | — | none of its own | — |
| `POST /api/mcp/upload/:ticket` | `mcp.ts` `photo` | Adds a product photo sent by an assistant (« Produits et photos » must be allowed). | the upload ticket (sealed by the server, 10 min) + the link still on (strong) | — | `MCP_RATE_LIMITS.photos` per address (Redis, every server copy) | — |
| `POST /api/platform/auth/login` | `platform.ts` `login` | Staff login: checks the password, then the second step (code or authenticator). | e-mail + password (a person types it) (medium) | — | 10 tries / 15 min per address, 5 per e-mail and address, a count per account; robot check (Turnstile) | `checkLogin` `failedLogin` `robotGate` |
| `POST /api/platform/auth/totp` | `platform.ts` `totp` | Staff second step: the authenticator's 6 digits → a staff token. | the login's ticket (signed) + 6 digits (medium) | — | 10 failures / 15 min per address, 5 per staff member | `checkLogin` `failedLogin` |
| `POST /api/platform/auth/code` | `platform.ts` `code` | Staff second step: the e-mailed 6 digits → a staff token. | the login's ticket (signed) + 6 digits (medium) | — | 10 failures / 15 min per address; 5 tries per code | `checkLogin` `failedLogin` |
