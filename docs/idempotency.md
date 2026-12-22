# Twice in = one effect: every door and action, with its replay test

> Ledger S-12 (idea 12), closed by S-12g (21 Dec 2026). ROADMAP Phase 2 §2, §3, §5.
> `packages/core/src/test/idempotencydoc.test.ts` fails when a `replay-*.test.ts` file is missing here, or when this
> page names one that does not exist.

A request can arrive twice: a slow network sends again, a person taps twice, a courier or Meta calls again because our
« 200 » was late, two copies of a job read the same thing at the same moment. Each line below is a door from outside
or an action that moves stock or money, what makes a repeat do nothing, and the test that sends it again.

What makes a repeat do nothing, in the words used below:

- **Lock** — the action takes the customer's, the order's, the caisse's or the person's lock, then reads again what
  it is about to change; the second call finds it done.
- **Unique key** — the database refuses a second row with the same id (Meta's message id, the store's order number…).
- **One-use key** — the form sends a key made once per form (`apps/web/src/lib/once.ts › useOnce`); the server writes
  it with its answer in the action's own transaction (`core › onceIn`, table `action_once`, step `170_action_once`).
  The same key again gives back the first answer and moves nothing. A new key (a new form) is a new action, as before.
- **Expect** — the status move says which status it comes from (`setFollow`'s `expect`); a second call finds the
  order already moved.

## Outside doors

| Door | Code | What makes a repeat do nothing | Found and fixed by S-12 | Replay test |
|---|---|---|---|---|
| Landing-page order (resend, double tap) | `landing.ts › submitOrder`, `recordSubmission` | Lock on the customer's number; a used proof sent again with the same number is the first send, already taken | A resend went to « Commandes bloquées » and marked the number blocked (S-12a, 97bfa7260) | `replay-landing.test.ts` (4 tests) |
| Courier webhooks and syncs (same status twice, out of order) | `couriers/*`, `delivery.ts › syncCompany`, `suivi.ts` | Expect on every move; an old call reads the courier again; marks written by the call that writes them | « Pris avant le scan du dépôt » and a failed try counted twice (S-12b, 4732c57cf) | `replay-courier.test.ts` (7 tests); saved first, then worked (S-11c2): `scripts/hookqueue-test.mjs` |
| Messenger, Instagram, WhatsApp, TikTok messages; comments; lead forms | `apps/server › api.ts › metaHook`, `metaAppHook`, the `/api/hooks/tiktok` route, worked by `hookqueue.ts` | Unique keys on the message, comment and lead ids | A campaign's WhatsApp « Stop » sent again was done twice → `hook_seen` (step `169_hook_seen`) (S-12c, 58dc4649c) | `replay-meta.test.ts` (8 tests); worked again after a cut (S-11c): `hookreplay.test.ts`, `scripts/hookqueue-test.mjs` |
| SMS gateway events (sent, delivered, failed, a customer's answer) | the `/api/hooks/sms` route, worked by `hookqueue.ts` · `notify.ts › onSmsEvent`, `markReply` | The same status written again changes nothing; the first answer only, written with its history line in one transaction | An answer cut in the middle lost its history line; the same answer twice at once wrote it twice (S-11c2) | `hookreplay.test.ts` |
| Store webhooks and the order API (`ext_order_id`) | the `/api/hooks/orders` route (`apps/server`), `orders.create › extOrderId`, `core › storeOrderOnce` | The store's number written in the order's own transaction (unique per store) | A late first call made a second order (S-12d, d48439e07) | `replay-store.test.ts` (7 tests) |
| Google Sheets lines | `channels.sheet.sync` (one sheet on two channels) | Each line's number kept as the order's `ext_order_id` (`sheet:<sheet>:<line>`); a sync already running answers « déjà en cours » | None: already once (S-12d) | `replay-store.test.ts` |

## Stock actions

| Action | Code | What makes a repeat do nothing | Found and fixed by S-12 | Replay test |
|---|---|---|---|---|
| « Entrée », « Perte » | `stock.ts` | One-use key | Moved the stock again when sent twice (S-12e, b7b318b34) | `replay-stock.test.ts` |
| « Transférer » (one or many products) | `stock.ts` | One-use key | Same (S-12e) | `replay-stock.test.ts` |
| « Fabriquer » | `stock.ts` | One-use key | Same (S-12e) | `replay-stock.test.ts` |
| Purchase | `stock.ts` | One-use key | Same (S-12e) | `replay-stock.test.ts` |
| Inventory | `stock.ts` | Counted quantities (sending them again sets the same stock) | None: already once | `replay-stock.test.ts` |
| Return received at the depot | `catalog.ts` | « retour déjà reçu » | None: already once | `replay-stock.test.ts` (12 tests in all) |

## Money actions

| Action | Code | What makes a repeat do nothing | Found and fixed by S-12 | Replay test |
|---|---|---|---|---|
| Caisse « Dépense » / « Entrée » (also an employee's own caisse) | `caisses.ts › caisse.add` | One-use key | Moved the money again when sent twice (S-12f, 468a179f4) | `replay-money.test.ts` |
| Caisse « Transfert » | `caisses.ts › caisse.transfer` | One-use key (the first answer even after the caisse was emptied) | Same (S-12f) | `replay-money.test.ts` |
| Caisse removed, its money moved | `caisses.ts › caisse.remove` | Lock on the caisse, checked again there | Two at once moved the money twice (S-12f, 83d3c7de0) | `replay-money.test.ts` |
| A caisse move cancelled | `caisses.ts › caisse.cancel` | Already once | None | `replay-money.test.ts` |
| « Argent reçu » from a company; « Encaisser » a livreur's parcels; a versement cancelled | `cash.ts › receive`, `livreurCollect`, `cash.cancel` | Lock on the orders | None: already once | `replay-money.test.ts` |
| A courier payment's « Reçu » | `courierpay.ts`, `caisse.payReceive` | Lock on the import | None: already once | `replay-money.test.ts` |
| Acompte « Payer » | `pay.ts › pay` | Lock on the person, the request read again | A « Payer » that read the request while another paid it paid twice (S-12f) | `replay-money.test.ts` |
| Acompte « Refuser » | `pay.ts › refuse` | Lock on the person; only a request still waiting | Could mark a paid acompte « refusé » (S-12f, 83d3c7de0) | `replay-money.test.ts` |
| A payment cancelled | `pay.ts › cancel` | Already once | None | `replay-money.test.ts` |
| Two acompte asks at once | `pay.ts` | Unique index `pay_requests_one_pending` (step 098) | None: already once | `replay-money.test.ts` (19 tests in all) |

## Known limits (from the reviews, none moves stock or money twice)

- « At the same moment » tests run on PGlite (one connection); on PostgreSQL the same code waits on the lock or the
  key's row (reasoned, not measured).
- `action_once` and `hook_seen` are never cleaned (one row per keyed action or « Stop »).
- A key sent again with another input gives back the first answer (the web never does it).
- A landing-page resend from the same page view with another quantity or variant is dropped as a repeat.
- The « Pas scanné au dépôt 24 h » note can be written twice by two courier calls at the very same moment.
- A Messenger / Instagram referral sent again (no id) may send the promo code message again.
- A new door or a new stock or money action gets its line here and a replay test in a `replay-*.test.ts` file.
