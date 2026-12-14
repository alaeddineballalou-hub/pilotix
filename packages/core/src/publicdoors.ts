// What each `@Public()` door of the server reads or writes, what lets a request through, and its limit (ledger P1-04,
// 14 Dec 2026), written by hand from each handler and the helpers it calls. Key: `<file> <METHOD> <handler>`
// (`publicroutes.ts › doorKey`). `test/publicroutes.test.ts` fails when a door has no line here, or a line has no door.
// Limits: « N / 15 min per address » = `limits.ts › checkLogin` (counted in Redis, shared by every server copy);
// `LANDING_RATE_LIMITS` / `LANDING_PHONE_RATE_LIMITS` = `ratelimit.ts` (`@pilotix/shared › rate-limits.ts`).

export type Strength = 'strong' | 'medium' | 'open';

export interface PublicDoor {
  /** what it reads or writes */
  does: string;
  /** what lets a request through (no login does) */
  key: string;
  /** strong: a server-made secret of ~96 bits or more, signed or compared in constant time; medium: shorter, or typed by a person; open: nothing secret */
  strength: Strength;
  /** its limit, helpers included */
  limit: string;
  /** a gap found: its own change with a test (ledger P1-04a…) */
  gap?: string;
}

const OPEN = 'none: open to anyone';
const PAGE = 'none: a public page or file of an active shop';
const NONE = 'none';
const CF = 'Cloudflare cache (long cache rules); none in Pilotix';

export const PUBLIC_DOORS: Record<string, PublicDoor> = {
  // ---------------------------------------------------------------- the cancel message's links
  'api.ts GET reorderPage': { does: 'Sends the old long « commander à nouveau » page (reads nothing).', key: 'the link\'s 64-hex token (shape checked only)', strength: 'strong', limit: NONE },
  'api.ts POST reorder': { does: 'Restores a cancelled order (`reactivateCancelledOrder`).', key: 'the link\'s 64-hex token, kept hashed', strength: 'strong', limit: NONE },
  'api.ts GET reorderShortPage': { does: 'Reads the order\'s product photo for the short link\'s page (`orders.reorderPage`).', key: 'the short link\'s 10-letter code (59 bits)', strength: 'medium', limit: NONE, gap: 'wrong short codes are not counted per address (`r/:code`, `domain/r/:code`, GET and POST): 59 bits cannot be guessed online, but a count would show someone trying. Add a `checkLogin` count of wrong codes, with a test.' },
  'api.ts POST reorderShort': { does: 'Restores the cancelled order, or Suivi\'s « relivrer » / a new order in Confirmation (`reactivateByCode`, `suivi.reactivateLink`).', key: 'the short link\'s 10-letter code (59 bits)', strength: 'medium', limit: NONE },
  'api.ts GET domainReorderPage': { does: 'The short link\'s page on the shop\'s own domain (as `r/:code`).', key: 'the short link\'s 10-letter code (59 bits)', strength: 'medium', limit: NONE },
  'api.ts POST domainReorder': { does: 'The short link\'s button on the shop\'s own domain (as `r/:code`).', key: 'the short link\'s 10-letter code (59 bits)', strength: 'medium', limit: NONE },
  // ---------------------------------------------------------------- health, login, accounts
  'api.ts GET health': { does: 'Reads `SELECT 1` on the platform database.', key: OPEN, strength: 'open', limit: NONE },
  'api.ts POST phone': { does: '« Vérifiez votre numéro »: saves the account\'s phone, or sends / checks a WhatsApp code.', key: 'the login\'s picker ticket (signed, 15 min) + the WhatsApp code', strength: 'strong', limit: '20 codes and 20 wrong codes / 15 min per address; per account 1 a minute, 5 an hour, 5 tries each' },
  'api.ts POST login': { does: 'Checks the password, then the picker or a shop token.', key: 'e-mail + password (a person types it)', strength: 'medium', limit: '10 / 15 min per address, 5 per e-mail and address, per account; robot check (Turnstile) after failures' },
  'api.ts POST social': { does: 'Google login: makes or reads the account, then the picker or a shop token.', key: 'Google\'s signed identity token', strength: 'strong', limit: '20 failures / 15 min per address' },
  'api.ts POST pick': { does: 'Enters the chosen shop: a shop token.', key: 'the picker ticket (signed, 15 min, token version)', strength: 'strong', limit: NONE },
  'api.ts GET doorState': { does: 'Reads whether the backup door is on (control room › Réglages).', key: OPEN, strength: 'open', limit: NONE },
  'api.ts POST doorEnter': { does: 'Opens the session carried from the other address: a shop token.', key: 'the door ticket (signed, 2 min, once)', strength: 'strong', limit: '30 failures / 15 min per address' },
  'api.ts GET domainAllowed': { does: 'Caddy\'s question before a certificate: is this domain a shop\'s (database, then a DNS TXT proof for a domain an active shop set)?', key: OPEN, strength: 'open', limit: NONE },
  'api.ts GET domainEchoAnswer': { does: 'Answers the HTTPS test of a shop\'s own domain (reads nothing).', key: 'the test\'s nonce (shape checked)', strength: 'open', limit: NONE },
  'api.ts GET domainPage': { does: 'A shop\'s own domain: its pages, the list of its pages, robots.txt.', key: PAGE, strength: 'open', limit: CF },
  'api.ts GET domainDeep': { does: 'A shop\'s own domain, any other path: redirect to its home or a page.', key: PAGE, strength: 'open', limit: NONE },
  'api.ts GET storeLlms': { does: 'Always « not found » (closed 3 Dec 2026).', key: OPEN, strength: 'open', limit: NONE },
  'api.ts GET forgotAvailable': { does: 'Reads whether e-mails can be sent.', key: OPEN, strength: 'open', limit: NONE },
  'api.ts POST logout': { does: 'Ends this device\'s session (the token\'s id is refused from now on).', key: 'the shop token itself (signed)', strength: 'strong', limit: NONE },
  'api.ts POST forgot': { does: 'E-mails a one-time reset link (same answer whether the account exists or not).', key: 'an e-mail address', strength: 'open', limit: '5 / 15 min per address' },
  'api.ts GET linkInfo': { does: 'Reads what a link is (reset, invitation, used).', key: 'the link\'s token (server-made)', strength: 'strong', limit: NONE },
  'api.ts POST reset': { does: 'Sets a new password from a link (every shop of the person); e-mails « mot de passe changé ».', key: 'the link\'s token (server-made, once)', strength: 'strong', limit: '10 / 15 min per address' },
  'api.ts POST verify': { does: 'Marks the account\'s e-mail as checked.', key: 'the e-mail link\'s token (server-made)', strength: 'strong', limit: '10 / 15 min per address' },
  'api.ts POST verifySendTicket': { does: 'E-mails the e-mail check link.', key: 'the picker ticket (signed, 15 min)', strength: 'strong', limit: '3 an hour per account' },
  'api.ts GET signupInfo': { does: 'Reads the sign-up settings (open, trial days, Google client id, WhatsApp).', key: OPEN, strength: 'open', limit: NONE },
  'api.ts GET storeName': { does: 'Reads whether a shop name is free.', key: OPEN, strength: 'open', limit: '300 / 15 min per address' },
  'api.ts POST signup': { does: 'E-mails the sign-up link (nothing is made before it is opened).', key: OPEN, strength: 'open', limit: '10 / 15 min per address, 3 an hour per e-mail' },
  'api.ts POST phoneCheck': { does: 'Reads whether a phone is valid and free.', key: 'open (the picker ticket, when sent, lets the person\'s own number pass)', strength: 'open', limit: '60 / 15 min per address, 30 per account' },
  'api.ts POST signupCode': { does: 'Sends a WhatsApp code to the number typed in the sign-up form.', key: OPEN, strength: 'open', limit: '10 / 15 min per address; 1 a minute and 5 an hour per number' },
  'api.ts POST signupConfirm': { does: 'Makes the account (and its shop) from the sign-up link, then the picker or a shop token.', key: 'the sign-up link\'s token (server-made, once)', strength: 'strong', limit: '10 / 15 min per address' },
  'api.ts POST addStoreTicket': { does: 'Makes a new shop (or agency / marketer space) for the account.', key: 'the picker ticket (signed, 15 min)', strength: 'strong', limit: 'the account\'s shop limit (`accountStoreLimit`), sign-up open' },
  'api.ts GET legal': { does: 'Reads the legal text and the company\'s details.', key: OPEN, strength: 'open', limit: NONE },
  'api.ts GET app': { does: 'Reads the newest phone app and the lowest build allowed.', key: OPEN, strength: 'open', limit: NONE },
  'api.ts GET pros': { does: 'Reads the list of Pro marketers (kept 60 s).', key: OPEN, strength: 'open', limit: 'kept 60 s in memory' },
  'api.ts GET pro': { does: 'Reads one Pro marketer\'s card by code.', key: 'the marketer\'s public code', strength: 'open', limit: NONE },
  // ---------------------------------------------------------------- orders sent by stores
  'api.ts POST orderHook': { does: 'Writes an order sent by a store (a channel\'s webhook, or « site »); same `ext_order_id` = the same order.', key: 'the channel\'s webhook key (28 letters) or the shop\'s webhook key (32), constant time', strength: 'strong', limit: NONE },
  // ---------------------------------------------------------------- landing pages
  'api.ts GET storePage': { does: 'A shop\'s landing page on the platform\'s address (`/api/s/<store>/<page>`), or its move to the pages\' address.', key: PAGE, strength: 'open', limit: CF },
  'api.ts GET previewHost': { does: 'The empty frame the page editor\'s preview writes into (reads nothing; sandboxed).', key: OPEN, strength: 'open', limit: NONE },
  'api.ts GET landingPage': { does: 'A landing page (`sendLanding`), or its move to the pages\' address.', key: PAGE, strength: 'open', limit: CF },
  'api.ts GET landingReadyCheck': { does: 'Reads whether this host is the pages\' address.', key: OPEN, strength: 'open', limit: NONE },
  'api.ts GET llmsTxt': { does: 'Always « not found » (closed 3 Dec 2026).', key: OPEN, strength: 'open', limit: NONE },
  'api.ts GET pagesRobots': { does: 'The pages\' robots.txt (fixed text).', key: OPEN, strength: 'open', limit: NONE },
  'api.ts GET landingGeo': { does: 'The communes of a wilaya (fixed list).', key: OPEN, strength: 'open', limit: CF },
  'api.ts GET landingHdPhoto': { does: 'A product photo in HD (made once, then kept: `landing_hd`).', key: 'the photo\'s number + its tag (from the photo)', strength: 'open', limit: CF },
  'api.ts GET landingProductPhoto': { does: 'A product\'s main or variant photo (`productPhotoFile`).', key: 'the product\'s number (counted up) + « m » or the variant\'s number', strength: 'open', limit: CF, gap: 'any product\'s photo is read by its number, a product on no live page included: check whether only products of a live page (or of a shop\'s catalog) should answer; if so, refuse the others, with a test.' },
  'api.ts GET landingIcon': { does: 'The shop\'s logo as the pages\' tab icon (or Pilotix\'s).', key: PAGE, strength: 'open', limit: CF },
  'api.ts GET landingImage': { does: 'A landing page\'s picture (`landing.image`), or a product\'s Meta catalog picture (`metacatalog.image`).', key: 'the picture\'s number (counted up)', strength: 'open', limit: CF },
  'api.ts GET planVideo': { does: 'A planned post\'s video (CM AI agent).', key: 'the file\'s 24-hex key (96 bits)', strength: 'strong', limit: CF },
  'api.ts GET spyVideo': { does: 'An AI Spy video.', key: 'the file\'s 24-hex key (96 bits)', strength: 'strong', limit: CF },
  'api.ts GET planPhoto': { does: 'A planned post\'s picture (CM AI agent).', key: 'the file\'s 24-hex key (96 bits)', strength: 'strong', limit: CF },
  'api.ts GET dellalPhoto': { does: 'A photo the Message AI agent sends a customer.', key: 'the file\'s 24-hex key (96 bits)', strength: 'strong', limit: CF },
  'api.ts GET photoPage': { does: 'A product\'s photo page (link sent to a customer; noindex, strict CSP).', key: 'the page\'s 24-hex key (96 bits)', strength: 'strong', limit: 'Cloudflare cache 5 min; none in Pilotix' },
  'api.ts POST landingOrder': { does: 'Writes a landing page order (`landing.submit`); above the limit: the same « merci », nothing saved (D30).', key: OPEN, strength: 'open', limit: '`LANDING_RATE_LIMITS.order` per address + `LANDING_PHONE_RATE_LIMITS.order` per phone and shop; cross-site refused; Cloudflare rule D31' },
  'api.ts POST siteBook': { does: 'Writes a booking of the shop\'s website (`site.book`).', key: OPEN, strength: 'open', limit: '`LANDING_RATE_LIMITS.book` per address; honeypot field and form age; cross-site refused; Cloudflare rule D31' },
  'api.ts POST landingCode': { does: 'Reads whether a discount code is good for a page.', key: 'open (the code is what the customer types)', strength: 'open', limit: '`LANDING_RATE_LIMITS.code` per address; cross-site refused; Cloudflare rule D31' },
  'api.ts POST landingOptin': { does: 'Writes a customer\'s « offres WhatsApp » yes (`landing.optin`).', key: OPEN, strength: 'open', limit: '`LANDING_RATE_LIMITS.optin` per address; cross-site refused; Cloudflare rule D31' },
  'api.ts POST landingLead': { does: 'Writes an abandoned form (`landing.capture`).', key: OPEN, strength: 'open', limit: '`LANDING_RATE_LIMITS.lead` per address; cross-site and team browsers refused' },
  'api.ts POST landingSeen': { does: 'Counts a page view and its Meta / TikTok event.', key: OPEN, strength: 'open', limit: '`LANDING_RATE_LIMITS.seen` per address; cross-site refused' },
  'api.ts POST pushAck': { does: 'Notes that a phone received a notification (`push.ack`).', key: 'the notification\'s 32-hex code', strength: 'strong', limit: '`LANDING_RATE_LIMITS.ack` per address' },
  // ---------------------------------------------------------------- webhooks
  'api.ts GET courierHookCheck': { does: 'Echoes a courier\'s `crc_token` check (letters, digits, `._-` only; reads nothing).', key: OPEN, strength: 'open', limit: NONE },
  'api.ts POST courierHook': { does: 'A courier says parcels changed: Pilotix asks the courier\'s own API for those parcels (`delivery.hook` → `syncCompany`).', key: 'the company\'s webhook key (server-made, sealed), constant time', strength: 'strong', limit: NONE },
  'api.ts GET metaVerify': { does: 'Meta\'s one-time check of a shop\'s webhook.', key: 'the Message AI agent\'s verify token (`dellal-` + 24 letters, 120 bits), constant time', strength: 'strong', limit: NONE },
  'api.ts POST metaHook': { does: 'A shop\'s Meta messages and comments: written, then answered by the Message AI agent.', key: 'Meta\'s signature (`x-hub-signature-256`, the shop\'s Meta app secret)', strength: 'strong', limit: NONE },
  'api.ts GET oauthMeta': { does: 'End of a Meta login: links the account (`finishLogin`).', key: 'the login\'s `state` (server-made) + Meta\'s code', strength: 'strong', limit: NONE },
  'api.ts GET oauthTiktok': { does: 'End of a TikTok login: links the account (`finishLogin`).', key: 'the login\'s `state` (server-made) + TikTok\'s code', strength: 'strong', limit: NONE },
  'api.ts POST oauthConfirm': { does: 'The person\'s yes / no to the linked page and ad accounts (`confirmLogin`).', key: 'the login\'s `state` + its key (server-made)', strength: 'strong', limit: '20 / 15 min per address' },
  'api.ts GET metaAppVerify': { does: 'Meta\'s one-time check of Pilotix\'s own app webhook.', key: 'Pilot AI\'s verify token, constant time', strength: 'strong', limit: NONE },
  'api.ts POST metaAppHook': { does: 'Pilotix\'s own Meta app: messages and comments routed to their shops; a bad signature is noted.', key: 'Meta\'s signature (Pilotix\'s Meta or Instagram app secret)', strength: 'strong', limit: NONE },
  'api.ts POST metaDeletion': { does: 'Meta\'s data deletion request: removes the linked Meta accounts of that user.', key: 'Meta\'s `signed_request` (Pilotix\'s Meta app secret)', strength: 'strong', limit: NONE },
  'api.ts GET metaDeletionPage': { does: 'The deletion request\'s status page.', key: 'the request\'s confirmation code', strength: 'medium', limit: NONE },
  'api.ts POST smsHook': { does: 'The SMS gateway\'s events (delivered, failed, replies) for the Delivery AI agent.', key: 'the notify hook key (32 letters, server-made), constant time', strength: 'strong', limit: NONE },
  'api.ts POST tiktokHook': { does: 'A TikTok message: answered by the Message AI agent.', key: 'the Message AI agent\'s verify token (120 bits), constant time', strength: 'strong', limit: NONE },
  'api.ts POST cron': { does: 'Starts the shop\'s background work (CM, landing, notify, automations, Message AI agent…).', key: 'the shop\'s cron key (32 letters, server-made), constant time', strength: 'strong', limit: 'the subscription must be active' },
  // ---------------------------------------------------------------- MCP (Claude and other assistants)
  'mcp.ts GET resourceMeta': { does: 'The MCP server\'s OAuth resource description (fixed).', key: OPEN, strength: 'open', limit: NONE },
  'mcp.ts GET serverMeta': { does: 'The MCP server\'s OAuth server description (fixed).', key: OPEN, strength: 'open', limit: NONE },
  'mcp.ts POST register': { does: 'Registers an assistant (OAuth client; callback addresses limited to Claude, ChatGPT and the tools `redirectKind` allows): a signed client id, nothing written.', key: OPEN, strength: 'open', limit: '300 / 15 min per address' },
  'mcp.ts GET authorize': { does: 'Checks the OAuth request and sends the person to Pilotix\'s login to say yes.', key: 'the signed client id', strength: 'strong', limit: NONE },
  'mcp.ts POST token': { does: 'Gives an access token for a code or a refresh token.', key: 'the OAuth code / refresh token (sealed by the server) + PKCE', strength: 'strong', limit: '300 / 15 min per address, failures counted' },
  'mcp.ts POST message': { does: 'An assistant\'s tool calls (read or, when allowed, change the shop).', key: 'the access token (sealed by the server; the link must still be on)', strength: 'strong', limit: 'calls per link per minute (in this copy\'s memory); 20 messages per request' },
  'mcp.ts GET noStream': { does: 'Always « method not allowed » after the token check.', key: 'the access token', strength: 'strong', limit: NONE },
  'mcp.ts DELETE noSession': { does: 'Always « method not allowed » after the token check.', key: 'the access token', strength: 'strong', limit: NONE },
  'mcp.ts POST photo': { does: 'Adds a product photo sent by an assistant (« Produits et photos » must be allowed).', key: 'the upload ticket (sealed by the server, 10 min) + the link still on', strength: 'strong', limit: '30 photos a minute per address (in this copy\'s memory)', gap: 'the photo count per address (and `message`\'s calls per link) live in one server copy\'s memory: a restart clears them and two copies count apart. Move them to `ratelimit.ts › overRate` (Redis, as S-04a), with a test.' },
  // ---------------------------------------------------------------- the control room (platform staff)
  'platform.ts POST login': { does: 'Staff login: checks the password, then the second step (code or authenticator).', key: 'e-mail + password (a person types it)', strength: 'medium', limit: '10 / 15 min per address, 5 per e-mail and address, per account; robot check (Turnstile)' },
  'platform.ts POST totp': { does: 'Staff second step: the authenticator\'s 6 digits → a staff token.', key: 'the login\'s ticket (signed) + 6 digits', strength: 'medium', limit: '10 / 15 min per address, 5 per staff member' },
  'platform.ts POST code': { does: 'Staff second step: the e-mailed 6 digits → a staff token.', key: 'the login\'s ticket (signed) + 6 digits', strength: 'medium', limit: '10 / 15 min per address' },
};
