# Public doors — the routes open without a login

> Written from the code (`packages/core/src/publicroutes.ts` reads every `@Public()` of `apps/server/src/api.ts`,
> `mcp.ts` and `platform.ts`; the descriptions are in `packages/core/src/publicdoors.ts`, one per handler).
> `packages/core/src/test/publicroutes.test.ts` fails when this file differs from the code, or when a `@Public()` door
> has no description: a new door without a login always shows here. To write it again: `UPDATE_PUBLIC_ROUTES=1 npm test`.
> Ledger P1-04 (14 Dec 2026). A gap found here is its own change with a test (ledger rows P1-04a…).

**86 doors** (a route decorator under `@Public()`; one door may answer on two paths, e.g. `/api/lp/…` and
`/api/s/<shop>/lp/…`): `api.ts` 74, `mcp.ts` 9, `platform.ts` 3.

## Keys

What lets a request through, since no login does (each door's own key is in its row).

| Strength | Meaning | Doors |
|---|---|--:|
| strong | a secret of about 96 bits or more, made by the server or the outside service, signed or compared in constant time | 38 |
| medium | a shorter secret, or one a person types (a password, a code sent to them) | 9 |
| open | nothing secret: anyone may call it (a page, a picture, a form, a fixed answer) | 39 |

## Gaps found

- `GET /api/r/:code` (`api.ts GET reorderShortPage`): wrong short codes are not counted per address (`r/:code`, `domain/r/:code`, GET and POST): 59 bits cannot be guessed online, but a count would show someone trying. Add a `checkLogin` count of wrong codes, with a test.
- `GET /api/lp/pp/:id/:file` (`api.ts GET landingProductPhoto`): any product's photo is read by its number, a product on no live page included: check whether only products of a live page (or of a shop's catalog) should answer; if so, refuse the others, with a test.
- `POST /api/mcp/upload/:ticket` (`mcp.ts POST photo`): the photo count per address (and `message`'s calls per link) live in one server copy's memory: a restart clears them and two copies count apart. Move them to `ratelimit.ts › overRate` (Redis, as S-04a), with a test.

## Every door

« Limit calls » is read from the handler's own body (`checkLogin`, `failedLogin`, `overLanding`, `overLandingPhone`, `overRate`, `overUser`, `limitMail`, `robotGate`, `syncTurnstile`); « Limit » is the whole
answer, helpers included. Limits counted per address use the /64 block of an IPv6 address (`net.ts › ipNet`).

| Door | Where | Reads / writes | Key (strength) | Limit | Limit calls |
|---|---|---|---|---|---|
| `GET /api/reorder/:id/:token` `/api/s/:shop/reorder/:id/:token` | `api.ts:479` `reorderPage` | Sends the old long « commander à nouveau » page (reads nothing). | the link's 64-hex token (shape checked only) (strong) | none | — |
| `POST /api/reorder/:id/:token` `/api/s/:shop/reorder/:id/:token` | `api.ts:486` `reorder` | Restores a cancelled order (`reactivateCancelledOrder`). | the link's 64-hex token, kept hashed (strong) | none | — |
| `GET /api/r/:code` `/api/s/:shop/r/:code` | `api.ts:501` `reorderShortPage` | Reads the order's product photo for the short link's page (`orders.reorderPage`). | the short link's 10-letter code (59 bits) (medium) | none | — |
| `POST /api/r/:code` `/api/s/:shop/r/:code` | `api.ts:507` `reorderShort` | Restores the cancelled order, or Suivi's « relivrer » / a new order in Confirmation (`reactivateByCode`, `suivi.reactivateLink`). | the short link's 10-letter code (59 bits) (medium) | none | — |
| `GET /api/domain/r/:code` | `api.ts:513` `domainReorderPage` | The short link's page on the shop's own domain (as `r/:code`). | the short link's 10-letter code (59 bits) (medium) | none | — |
| `POST /api/domain/r/:code` | `api.ts:520` `domainReorder` | The short link's button on the shop's own domain (as `r/:code`). | the short link's 10-letter code (59 bits) (medium) | none | — |
| `GET /api/health` | `api.ts:565` `health` | Reads `SELECT 1` on the platform database. | none: open to anyone (open) | none | — |
| `POST /api/auth/phone` | `api.ts:637` `phone` | « Vérifiez votre numéro »: saves the account's phone, or sends / checks a WhatsApp code. | the login's picker ticket (signed, 15 min) + the WhatsApp code (strong) | 20 codes and 20 wrong codes / 15 min per address; per account 1 a minute, 5 an hour, 5 tries each | `checkLogin` `failedLogin` |
| `POST /api/auth/login` | `api.ts:672` `login` | Checks the password, then the picker or a shop token. | e-mail + password (a person types it) (medium) | 10 / 15 min per address, 5 per e-mail and address, per account; robot check (Turnstile) after failures | `checkLogin` `failedLogin` `robotGate` |
| `POST /api/auth/social` | `api.ts:738` `social` | Google login: makes or reads the account, then the picker or a shop token. | Google's signed identity token (strong) | 20 failures / 15 min per address | `checkLogin` `failedLogin` |
| `POST /api/auth/pick` | `api.ts:756` `pick` | Enters the chosen shop: a shop token. | the picker ticket (signed, 15 min, token version) (strong) | none | — |
| `GET /api/door` | `api.ts:778` `doorState` | Reads whether the backup door is on (control room › Réglages). | none: open to anyone (open) | none | — |
| `POST /api/auth/door` | `api.ts:802` `doorEnter` | Opens the session carried from the other address: a shop token. | the door ticket (signed, 2 min, once) (strong) | 30 failures / 15 min per address | `checkLogin` `failedLogin` |
| `GET /api/domain-check` | `api.ts:951` `domainAllowed` | Caddy's question before a certificate: is this domain a shop's (database, then a DNS TXT proof for a domain an active shop set)? | none: open to anyone (open) | none | — |
| `GET /api/domain-echo` | `api.ts:969` `domainEchoAnswer` | Answers the HTTPS test of a shop's own domain (reads nothing). | the test's nonce (shape checked) (open) | none | — |
| `GET /api/domain` `/api/domain/:page` | `api.ts:981` `domainPage` | A shop's own domain: its pages, the list of its pages, robots.txt. | none: a public page or file of an active shop (open) | Cloudflare cache (long cache rules); none in Pilotix | — |
| `GET /api/domain/*` | `api.ts:1034` `domainDeep` | A shop's own domain, any other path: redirect to its home or a page. | none: a public page or file of an active shop (open) | none | — |
| `GET /api/s/:store/llms.txt` | `api.ts:1049` `storeLlms` | Always « not found » (closed 3 Dec 2026). | none: open to anyone (open) | none | — |
| `GET /api/auth/forgot` | `api.ts:1057` `forgotAvailable` | Reads whether e-mails can be sent. | none: open to anyone (open) | none | — |
| `POST /api/auth/logout` | `api.ts:1067` `logout` | Ends this device's session (the token's id is refused from now on). | the shop token itself (signed) (strong) | none | — |
| `POST /api/auth/forgot` | `api.ts:1086` `forgot` | E-mails a one-time reset link (same answer whether the account exists or not). | an e-mail address (open) | 5 / 15 min per address | `checkLogin` `failedLogin` `limitMail` |
| `GET /api/auth/link/:token` | `api.ts:1101` `linkInfo` | Reads what a link is (reset, invitation, used). | the link's token (server-made) (strong) | none | — |
| `POST /api/auth/reset` | `api.ts:1111` `reset` | Sets a new password from a link (every shop of the person); e-mails « mot de passe changé ». | the link's token (server-made, once) (strong) | 10 / 15 min per address | `checkLogin` `failedLogin` |
| `POST /api/auth/verify` | `api.ts:1145` `verify` | Marks the account's e-mail as checked. | the e-mail link's token (server-made) (strong) | 10 / 15 min per address | `checkLogin` `failedLogin` |
| `POST /api/auth/verify/send/ticket` | `api.ts:1169` `verifySendTicket` | E-mails the e-mail check link. | the picker ticket (signed, 15 min) (strong) | 3 an hour per account | — |
| `GET /api/auth/signup` | `api.ts:1184` `signupInfo` | Reads the sign-up settings (open, trial days, Google client id, WhatsApp). | none: open to anyone (open) | none | — |
| `GET /api/auth/store-name` | `api.ts:1204` `storeName` | Reads whether a shop name is free. | none: open to anyone (open) | 300 / 15 min per address | `checkLogin` `failedLogin` |
| `POST /api/auth/signup` | `api.ts:1217` `signup` | E-mails the sign-up link (nothing is made before it is opened). | none: open to anyone (open) | 10 / 15 min per address, 3 an hour per e-mail | `checkLogin` `failedLogin` |
| `POST /api/auth/phone-check` | `api.ts:1233` `phoneCheck` | Reads whether a phone is valid and free. | open (the picker ticket, when sent, lets the person's own number pass) (open) | 60 / 15 min per address, 30 per account | `checkLogin` `failedLogin` |
| `POST /api/auth/signup/code` | `api.ts:1256` `signupCode` | Sends a WhatsApp code to the number typed in the sign-up form. | none: open to anyone (open) | 10 / 15 min per address; 1 a minute and 5 an hour per number | `checkLogin` `failedLogin` |
| `POST /api/auth/signup/confirm` | `api.ts:1274` `signupConfirm` | Makes the account (and its shop) from the sign-up link, then the picker or a shop token. | the sign-up link's token (server-made, once) (strong) | 10 / 15 min per address | `checkLogin` `failedLogin` |
| `POST /api/auth/add-store/ticket` | `api.ts:1304` `addStoreTicket` | Makes a new shop (or agency / marketer space) for the account. | the picker ticket (signed, 15 min) (strong) | the account's shop limit (`accountStoreLimit`), sign-up open | — |
| `GET /api/legal` | `api.ts:1375` `legal` | Reads the legal text and the company's details. | none: open to anyone (open) | none | — |
| `GET /api/app` | `api.ts:1388` `app` | Reads the newest phone app and the lowest build allowed. | none: open to anyone (open) | none | — |
| `GET /api/pro` | `api.ts:1400` `pros` | Reads the list of Pro marketers (kept 60 s). | none: open to anyone (open) | kept 60 s in memory | — |
| `GET /api/pro/:code` | `api.ts:1412` `pro` | Reads one Pro marketer's card by code. | the marketer's public code (open) | none | — |
| `POST /api/hooks/orders/:channel` `/api/s/:shop/hooks/orders/:channel` | `api.ts:1625` `orderHook` | Writes an order sent by a store (a channel's webhook, or « site »); same `ext_order_id` = the same order. | the channel's webhook key (28 letters) or the shop's webhook key (32), constant time (strong) | none | — |
| `GET /api/s/:store/:slug` | `api.ts:1742` `storePage` | A shop's landing page on the platform's address (`/api/s/<store>/<page>`), or its move to the pages' address. | none: a public page or file of an active shop (open) | Cloudflare cache (long cache rules); none in Pilotix | — |
| `GET /api/lp/preview-host` | `api.ts:1767` `previewHost` | The empty frame the page editor's preview writes into (reads nothing; sandboxed). | none: open to anyone (open) | none | — |
| `GET /api/lp/:slug` `/api/s/:shop/lp/:slug` | `api.ts:1783` `landingPage` | A landing page (`sendLanding`), or its move to the pages' address. | none: a public page or file of an active shop (open) | Cloudflare cache (long cache rules); none in Pilotix | — |
| `GET /api/landing-ready` | `api.ts:1808` `landingReadyCheck` | Reads whether this host is the pages' address. | none: open to anyone (open) | none | — |
| `GET /api/llms.txt` | `api.ts:1819` `llmsTxt` | Always « not found » (closed 3 Dec 2026). | none: open to anyone (open) | none | — |
| `GET /api/pages-robots.txt` | `api.ts:1826` `pagesRobots` | The pages' robots.txt (fixed text). | none: open to anyone (open) | none | — |
| `GET /api/lp/geo/:wilaya` `/api/s/:shop/lp/geo/:wilaya` | `api.ts:1833` `landingGeo` | The communes of a wilaya (fixed list). | none: open to anyone (open) | Cloudflare cache (long cache rules); none in Pilotix | — |
| `GET /api/lp/hd/:id/:file` `/api/s/:shop/lp/hd/:id/:file` | `api.ts:1845` `landingHdPhoto` | A product photo in HD (made once, then kept: `landing_hd`). | the photo's number + its tag (from the photo) (open) | Cloudflare cache (long cache rules); none in Pilotix | — |
| `GET /api/lp/pp/:id/:file` `/api/s/:shop/lp/pp/:id/:file` | `api.ts:1865` `landingProductPhoto` | A product's main or variant photo (`productPhotoFile`). | the product's number (counted up) + « m » or the variant's number (open) | Cloudflare cache (long cache rules); none in Pilotix | — |
| `GET /api/lp/icon/:v` `/api/s/:shop/lp/icon/:v` | `api.ts:1884` `landingIcon` | The shop's logo as the pages' tab icon (or Pilotix's). | none: a public page or file of an active shop (open) | Cloudflare cache (long cache rules); none in Pilotix | — |
| `GET /api/lp/img/:id/:file` `/api/s/:shop/lp/img/:id/:file` | `api.ts:1900` `landingImage` | A landing page's picture (`landing.image`), or a product's Meta catalog picture (`metacatalog.image`). | the picture's number (counted up) (open) | Cloudflare cache (long cache rules); none in Pilotix | — |
| `GET /api/lp/vid/:id/:file` `/api/s/:shop/lp/vid/:id/:file` | `api.ts:1930` `planVideo` | A planned post's video (CM AI agent). | the file's 24-hex key (96 bits) (strong) | Cloudflare cache (long cache rules); none in Pilotix | — |
| `GET /api/lp/spyvid/:file` `/api/s/:shop/lp/spyvid/:file` | `api.ts:1949` `spyVideo` | An AI Spy video. | the file's 24-hex key (96 bits) (strong) | Cloudflare cache (long cache rules); none in Pilotix | — |
| `GET /api/lp/pic/:id/:file` `/api/s/:shop/lp/pic/:id/:file` | `api.ts:1966` `planPhoto` | A planned post's picture (CM AI agent). | the file's 24-hex key (96 bits) (strong) | Cloudflare cache (long cache rules); none in Pilotix | — |
| `GET /api/lp/dp/:id/:file` `/api/s/:shop/lp/dp/:id/:file` | `api.ts:1984` `dellalPhoto` | A photo the Message AI agent sends a customer. | the file's 24-hex key (96 bits) (strong) | Cloudflare cache (long cache rules); none in Pilotix | — |
| `GET /api/lp/ph/:id/:key` `/api/s/:shop/lp/ph/:id/:key` | `api.ts:2004` `photoPage` | A product's photo page (link sent to a customer; noindex, strict CSP). | the page's 24-hex key (96 bits) (strong) | Cloudflare cache 5 min; none in Pilotix | — |
| `POST /api/lp/:slug/order` `/api/s/:shop/lp/:slug/order` | `api.ts:2031` `landingOrder` | Writes a landing page order (`landing.submit`); above the limit: the same « merci », nothing saved (D30). | none: open to anyone (open) | `LANDING_RATE_LIMITS.order` per address + `LANDING_PHONE_RATE_LIMITS.order` per phone and shop; cross-site refused; Cloudflare rule D31 | `overLanding` `overLandingPhone` |
| `POST /api/site/book` `/api/s/:shop/site/book` | `api.ts:2063` `siteBook` | Writes a booking of the shop's website (`site.book`). | none: open to anyone (open) | `LANDING_RATE_LIMITS.book` per address; honeypot field and form age; cross-site refused; Cloudflare rule D31 | `overLanding` |
| `POST /api/lp/:slug/code` `/api/s/:shop/lp/:slug/code` | `api.ts:2093` `landingCode` | Reads whether a discount code is good for a page. | open (the code is what the customer types) (open) | `LANDING_RATE_LIMITS.code` per address; cross-site refused; Cloudflare rule D31 | `overLanding` |
| `POST /api/lp/:slug/optin` `/api/s/:shop/lp/:slug/optin` | `api.ts:2106` `landingOptin` | Writes a customer's « offres WhatsApp » yes (`landing.optin`). | none: open to anyone (open) | `LANDING_RATE_LIMITS.optin` per address; cross-site refused; Cloudflare rule D31 | `overLanding` |
| `POST /api/lp/:slug/lead` `/api/s/:shop/lp/:slug/lead` | `api.ts:2119` `landingLead` | Writes an abandoned form (`landing.capture`). | none: open to anyone (open) | `LANDING_RATE_LIMITS.lead` per address; cross-site and team browsers refused | `overLanding` |
| `POST /api/lp/:slug/seen` `/api/s/:shop/lp/:slug/seen` | `api.ts:2147` `landingSeen` | Counts a page view and its Meta / TikTok event. | none: open to anyone (open) | `LANDING_RATE_LIMITS.seen` per address; cross-site refused | `overLanding` |
| `POST /api/push/ack/:code` `/api/s/:shop/push/ack/:code` | `api.ts:2189` `pushAck` | Notes that a phone received a notification (`push.ack`). | the notification's 32-hex code (strong) | `LANDING_RATE_LIMITS.ack` per address | `overLanding` |
| `GET /api/hooks/courier/:companyId` `/api/s/:shop/hooks/courier/:companyId` | `api.ts:2206` `courierHookCheck` | Echoes a courier's `crc_token` check (letters, digits, `._-` only; reads nothing). | none: open to anyone (open) | none | — |
| `POST /api/hooks/courier/:companyId` `/api/s/:shop/hooks/courier/:companyId` | `api.ts:2212` `courierHook` | A courier says parcels changed: Pilotix asks the courier's own API for those parcels (`delivery.hook` → `syncCompany`). | the company's webhook key (server-made, sealed), constant time (strong) | none | — |
| `GET /api/hooks/meta` `/api/s/:shop/hooks/meta` | `api.ts:2236` `metaVerify` | Meta's one-time check of a shop's webhook. | the Message AI agent's verify token (`dellal-` + 24 letters, 120 bits), constant time (strong) | none | — |
| `POST /api/hooks/meta` `/api/s/:shop/hooks/meta` | `api.ts:2246` `metaHook` | A shop's Meta messages and comments: written, then answered by the Message AI agent. | Meta's signature (`x-hub-signature-256`, the shop's Meta app secret) (strong) | none | — |
| `GET /api/oauth/meta/callback` | `api.ts:2291` `oauthMeta` | End of a Meta login: links the account (`finishLogin`). | the login's `state` (server-made) + Meta's code (strong) | none | — |
| `GET /api/oauth/tiktok/callback` | `api.ts:2298` `oauthTiktok` | End of a TikTok login: links the account (`finishLogin`). | the login's `state` (server-made) + TikTok's code (strong) | none | — |
| `POST /api/oauth/confirm` | `api.ts:2308` `oauthConfirm` | The person's yes / no to the linked page and ad accounts (`confirmLogin`). | the login's `state` + its key (server-made) (strong) | 20 / 15 min per address | `checkLogin` `failedLogin` |
| `GET /api/hooks/meta-app` | `api.ts:2340` `metaAppVerify` | Meta's one-time check of Pilotix's own app webhook. | Pilot AI's verify token, constant time (strong) | none | — |
| `POST /api/hooks/meta-app` | `api.ts:2353` `metaAppHook` | Pilotix's own Meta app: messages and comments routed to their shops; a bad signature is noted. | Meta's signature (Pilotix's Meta or Instagram app secret) (strong) | none | — |
| `POST /api/hooks/meta-deletion` | `api.ts:2408` `metaDeletion` | Meta's data deletion request: removes the linked Meta accounts of that user. | Meta's `signed_request` (Pilotix's Meta app secret) (strong) | none | — |
| `GET /api/hooks/meta-deletion/:code` | `api.ts:2420` `metaDeletionPage` | The deletion request's status page. | the request's confirmation code (medium) | none | — |
| `POST /api/hooks/sms` `/api/s/:shop/hooks/sms` | `api.ts:2429` `smsHook` | The SMS gateway's events (delivered, failed, replies) for the Delivery AI agent. | the notify hook key (32 letters, server-made), constant time (strong) | none | — |
| `POST /api/hooks/tiktok` `/api/s/:shop/hooks/tiktok` | `api.ts:2456` `tiktokHook` | A TikTok message: answered by the Message AI agent. | the Message AI agent's verify token (120 bits), constant time (strong) | none | — |
| `POST /api/hooks/cron` `/api/s/:shop/hooks/cron` | `api.ts:2606` `cron` | Starts the shop's background work (CM, landing, notify, automations, Message AI agent…). | the shop's cron key (32 letters, server-made), constant time (strong) | the subscription must be active | — |
| `GET /api/mcp/resource` | `mcp.ts:128` `resourceMeta` | The MCP server's OAuth resource description (fixed). | none: open to anyone (open) | none | — |
| `GET /api/mcp/server` | `mcp.ts:134` `serverMeta` | The MCP server's OAuth server description (fixed). | none: open to anyone (open) | none | — |
| `POST /api/mcp/register` | `mcp.ts:144` `register` | Registers an assistant (OAuth client; callback addresses limited to Claude, ChatGPT and the tools `redirectKind` allows): a signed client id, nothing written. | none: open to anyone (open) | 300 / 15 min per address | `checkLogin` `failedLogin` |
| `GET /api/mcp/authorize` | `mcp.ts:155` `authorize` | Checks the OAuth request and sends the person to Pilotix's login to say yes. | the signed client id (strong) | none | — |
| `POST /api/mcp/token` | `mcp.ts:174` `token` | Gives an access token for a code or a refresh token. | the OAuth code / refresh token (sealed by the server) + PKCE (strong) | 300 / 15 min per address, failures counted | `checkLogin` `failedLogin` |
| `POST /api/mcp` | `mcp.ts:233` `message` | An assistant's tool calls (read or, when allowed, change the shop). | the access token (sealed by the server; the link must still be on) (strong) | calls per link per minute (in this copy's memory); 20 messages per request | — |
| `GET /api/mcp` | `mcp.ts:259` `noStream` | Always « method not allowed » after the token check. | the access token (strong) | none | — |
| `DELETE /api/mcp` | `mcp.ts:264` `noSession` | Always « method not allowed » after the token check. | the access token (strong) | none | — |
| `POST /api/mcp/upload/:ticket` | `mcp.ts:279` `photo` | Adds a product photo sent by an assistant (« Produits et photos » must be allowed). | the upload ticket (sealed by the server, 10 min) + the link still on (strong) | 30 photos a minute per address (in this copy's memory) | — |
| `POST /api/platform/auth/login` | `platform.ts:113` `login` | Staff login: checks the password, then the second step (code or authenticator). | e-mail + password (a person types it) (medium) | 10 / 15 min per address, 5 per e-mail and address, per account; robot check (Turnstile) | `checkLogin` `failedLogin` `robotGate` |
| `POST /api/platform/auth/totp` | `platform.ts:176` `totp` | Staff second step: the authenticator's 6 digits → a staff token. | the login's ticket (signed) + 6 digits (medium) | 10 / 15 min per address, 5 per staff member | `checkLogin` `failedLogin` |
| `POST /api/platform/auth/code` | `platform.ts:205` `code` | Staff second step: the e-mailed 6 digits → a staff token. | the login's ticket (signed) + 6 digits (medium) | 10 / 15 min per address | `checkLogin` `failedLogin` |
