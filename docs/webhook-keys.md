# Webhook keys: where they go, where they are written, how to change one

> Ledger P1-04c (14 Dec 2026). `packages/core/src/test/webhookkeys.test.ts` checks what this page says about the code.

Five doors take a key from the sender, in the address (`?key=`) or in a header. A key in the address travels in the
first line of the request, so it can be written wherever addresses are written. This page says where that is, which
door also takes the key in a header, and how a shop changes a key that leaked.

## The five doors

| Door | Key | In the address | In a header | Who sends it |
|---|---|---|---|---|
| `POST /api/hooks/orders/:channel` (and `/api/s/:shop/…`) | the channel's key (28 characters), or the shop's « site » key (32) | `?key=` | `x-webhook-key` | a store (site, WooCommerce, YouCan, a sheet…) |
| `POST /api/hooks/courier/:companyId` | the company's webhook key (server-made, sealed) | `?key=` | `x-pilotix-key` | the courier (ZR, Yalidine…): Pilotix registers the address with `?key=`, the courier calls it as it is — ZR also signs (Svix): once its secret was read at turn-on, a call needs the key and the signature (P1-07f) |
| `POST /api/hooks/sms` | the SMS hook key (32 letters); plus, when the shop kept SMS Gateway for Android's signing key, its `X-Signature` / `X-Timestamp` (P1-07g) | `?key=` | `x-webhook-key` | the SMS gateway |
| `POST /api/hooks/tiktok` | the Message AI agent's verify token | `?key=` | `x-webhook-key` | a relay tool the shop sets up (TikTok's own webhooks carry no messages: security-quickwins.md, P1-07h) |
| `POST /api/hooks/cron` | the shop's cron key (32 letters) | `?key=` (older crontabs) | `x-webhook-key` (the sample of Réglages since P1-04c) | the shop's own scheduler (crontab) |

When both are given, the address wins (as `hooks/orders` always did). Every key is compared in constant time.
Senders that only take an address (most stores, couriers and SMS gateways ask for « an URL », nothing more) keep
`?key=`: they keep working unchanged.

## Where the address (with its key) is written

| Place | Written? | Why |
|---|---|---|
| Caddy's access log (`deploy/Caddyfile`) | **No** | No `log` directive in a site: Caddy writes no access log. Every line Caddy writes goes through the global `log default` filter (below), an access log added one day too; a site `log` must still delete the `key` query (`format filter` › `request>uri query { delete key }`): the test refuses a `log` without it. |
| Caddy's error log | **No** (P1-04c3, 14 Dec 2026) | When Caddy cannot reach the Pilotix server (a restart at the night deploy, a crash), its error line (`http.log.error`) carries the request. The global `log default { format filter … }` of `deploy/Caddyfile` deletes the `key` query (every one) and the `X-Webhook-Key` / `X-Pilotix-Key` headers (any case) from every line, and Meta's verify token (`hub.verify_token`, in the address of Meta's check `GET /api/hooks/meta` and `/api/hooks/meta-app`; P1-04c4); the rest of the line (address without the key, status, error) stays. Proved in CI (`build.yml` › `scripts/caddy-test.mjs` with `CADDY_CONTAINER`): the five doors called with keys and no server behind Caddy, 502, the box's log has each error line and none of the keys; Meta's three check addresses likewise with a verify token (the error line there, `hub.challenge` kept, the token gone); `webhookkeys.test.ts` refuses a Caddyfile without the filter. Lines written before the update stay in Docker's log of the `web` box (5 × 10 MB, then overwritten). |
| Pilotix server's own logs | **No** | Fastify's request log is off (no `logger` given to the adapter); request counts keep the route's template, never the address (`apistats.ts`); shields and the trap alarm write their own path, never the request's (`shields.ts`, `trap.ts`); the test refuses any log line that reads a `.url` or `originalUrl`. |
| Doctor's error list | **No** | It reads the server's error lines (`api.ts › ErrorFilter` writes the error's stack only), never the address. |
| Cloudflare | **Seen (to confirm by the owner)** | Cloudflare carries the address (both doors of the site go through it). Its full request logs (Logpush) are for paid plans only; its Security › Events page can show a blocked request's full address, with its query, to whoever can open the Cloudflare account. Which logs the account keeps cannot be read from the code: the owner can check in Cloudflare › Analytics & Logs. |
| The sender's side | **Yes** | The store, courier, gateway or crontab keeps the address it calls: that is where a key most often leaks (a screenshot, a shared settings page). |
| Referer | **No** | A Referer is sent by a browser following a link; these doors are called by servers, never opened in a browser. |

## How to change a key that leaked

A leaked key lets someone call that door for that shop only (write a fake order, start a sync, send a fake SMS
report). Change it, then give the new address (or header) to the sender; the old key stops at once.

| Key | Where the shop changes it | Then |
|---|---|---|
| A channel's key (`hooks/orders/<id>`) | Gestion › Canaux › the channel › « Changer la clé » (`admin.channels.rotateKey`) | paste the new address in the store's webhook settings |
| The « site » key (`hooks/orders/site`) | Gestion › Canaux › « Commandes du site web » › « Changer la clé » (`admin.webhook.rotate`) | update the site's code or plugin |
| The cron key | Réglages › « Mise à jour automatique des colis » › « Changer la clé » (`admin.cron.rotate`) | copy the new crontab line (it carries the key in the header) |
| A courier's webhook key | Livraison › the company › turn instant updates off, then on (`delivery.webhookOff` / `delivery.webhookOn`: a new key, the address registered again with the courier) | for a courier asked by hand (Yalidine), paste the new address in its space |
| The SMS hook key (`hooks/sms`) | Pilot Automations › Réglages › « Adresse des rapports SMS » › « Changer la clé » (`notify.rotateHookKey`, since P1-04c2) | paste the new address in the SMS service; with SMS Gateway for Android, press « Connecter les rapports SMS » (`notify.smsHooks`): it adds the new address to the gateway. The gateway still holds the old one too, now refused: delete it in the gateway's own webhooks list |
| The Message AI agent's verify token (`hooks/tiktok`) | Pilot Message › Réglages › TikTok › « Changer la clé » (`dellal.rotateVerifyToken`, since P1-04c2) | give the new address to TikTok or the relay tool. Meta is not cut: see below |

The button is greyed while the page has unsaved changes (the settings are read again after the change). A settings
form opened before the change and saved after it keeps the new key: the forms never send a key back.

**The same verify token and Meta (`GET /api/hooks/meta`).** The shop's own Meta app (WhatsApp) checks its webhook
address **once**, when it is added or edited in Meta's dashboard: Meta sends the verify token and Pilotix answers only if
it matches. After that, Meta's messages (`POST /api/hooks/meta`) are checked with the Meta app secret's signature
(`x-hub-signature-256`), never with the verify token. So a new token does not cut Meta's webhook; only the next time
the address is edited in Meta's dashboard, paste the new token there. Pilotix's own Meta app (`hooks/meta-app`) has its
own token, in the platform's settings, not this one.

A key of Pilotix itself (`JWT_SECRET`, `DATA_KEY`, Meta, Brevo…) is not a webhook key: see [secrets.md](secrets.md).
