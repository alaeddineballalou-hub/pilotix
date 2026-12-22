# How an order moves (written from the code)

Written by `packages/core/src/ordermoves.ts` from `@pilotix/shared` (ledger P2-01). Do not edit by hand:
`UPDATE_ORDER_MOVES=1 npm test` writes it again, and `test/ordermoves.test.ts` fails when it differs from the code.
An order has two statuses: the **confirmation** (the call to the customer) and the **delivery** (the parcel).

## Statuses and their groups

| Group | Statuses | Meaning |
|---|---|---|
| Confirmation, all | `to_check`, `new`, `no_answer`, `busy`, `callback`, `postponed`, `no_stock`, `confirmed`, `cancelled`, `duplicate`, `wrong_number`, `fake` | |
| `CONF_TODO` | `to_check`, `new`, `no_answer`, `busy`, `callback`, `postponed` | still to call |
| `CONF_CONFIRMED` | `confirmed`, `no_stock` | confirmed (« sans stock » included) |
| `CONF_DONE_BAD` | `cancelled`, `duplicate`, `wrong_number`, `fake` | lost |
| Delivery, all | `to_prepare`, `prepared`, `shipped`, `out_for_delivery`, `failed`, `alert`, `in_exchange`, `delivered`, `returning`, `returned`, `exchanged`, `lost`, `cancelled` | |
| `FOLLOW_TO_PREPARE` | `to_prepare`, `prepared` | at the depot |
| `FOLLOW_ON_ROAD` | `shipped`, `out_for_delivery`, `failed`, `alert`, `in_exchange` | with the courier |
| `FOLLOW_DELIVERED` | `delivered`, `exchanged` | done |
| `FOLLOW_BACK` | `returning`, `returned` | coming back / back |
| `FOLLOW_FINAL` | `delivered`, `returned`, `exchanged`, `lost`, `cancelled` | final |
| `FOLLOW_LOCKED` | `shipped`, `out_for_delivery`, `failed`, `alert`, `in_exchange`, `delivered`, `returning`, `returned`, `exchanged`, `lost` | the products can no longer change |

## Who may set them

A person with only this role (the administrator passes every check). Delivery: `FOLLOW_BY_ROLE`, the suivi and the
administrator set every status. `FOLLOW_DEPOT_STEPS` (« ↶ Annuler » of the depot's managers): `to_prepare`, `prepared`, `shipped`, `returned`, `cancelled`.

| Role | Confirmation | Delivery statuses |
|---|---|---|
| `admin` | yes | all |
| `vendeur` | yes | all |
| `agent_manager` | yes | — |
| `confirmation` | yes | — |
| `suivi` | no | all |
| `depot` | no | `to_prepare`, `prepared`, `shipped`, `returned` |
| `livreur` | no | `out_for_delivery`, `failed`, `delivered`, `returning` |
| `marketer` | no | — |
| `sav` | no | — |
| `cm` | yes | — |

(`FOLLOW_BY_ROLE` as written: `depot` → `to_prepare`, `prepared`, `shipped`, `returned` · `livreur` → `out_for_delivery`, `delivered`, `failed`, `returning`)

## Confirmation: from → to (`CONF_MOVES`, applied by `setConf` and `confBlock`)

| Rule | Statuses |
|---|---|
| While the delivery status is one of these (or none), the confirmation changes freely | `to_prepare`, `prepared`, `cancelled` |
| Past them (« Commande déjà expédiée »), the confirmation only becomes | `confirmed` |
| Never called yet: « Occupé » is its first try, « Rappel » counts one | `new`, `to_check` |
| Need the next call's time | `callback`, `postponed` |
| Need a reason | `cancelled`, `fake`, `wrong_number` |
| Need why in a few words from the person | `cancelled`, `fake` |

## Delivery: from → to (`FOLLOW_MOVES`, applied by `setFollow`, `followBlock` and `livreurFix`)

| Rule | Statuses |
|---|---|
| An order not confirmed only gets | `cancelled` |
| The depot receives a parcel back (« Retournée ») only from (suivi, admin: any) | `shipped`, `returning`, `failed`, `alert`, `in_exchange` |
| From these, our own livreur's parcel goes « En livraison » only by his scan (admin: always) | `to_prepare`, `prepared`, `shipped` |
| A parcel that left the depot never goes back to (admin only) | `to_prepare`, `prepared` |
| A « Livrée » whose money is already in a caisse only becomes | `exchanged` |
| The livreur corrects his own « Livrée », not cashed yet, to (with a reason) | `failed`, `returning`, `alert` |
| Final statuses anyone allowed may leave without the suivi and without a reason | `cancelled` |

Conditions that need the database or the session (the parcel in a livreur's hands, the own company, the cash,
the order's history) stay in `setFollow` / `followBlock`; the Suivi's locked rules are in CLAUDE.md.

## What a change does besides the status

Each function is checked to be called by its function in `modules/orders.ts` (`test/ordermoves.test.ts`).

| In | Calls | What it does |
|---|---|---|
| `setConf` | `confBlock` | refuses a change `CONF_MOVES` does not allow (the parcel went past the depot) |
| `setConf` | `checkOrder` | checks each order it confirms (commune, stock, delivery company) |
| `setConf` | `activeDuplicate` | refuses to confirm a second active order of the same customer and product |
| `setConf` | `addEvent` | writes the change in the order's history (who, when, from, to, note) |
| `setConf` | `releasePicked` | an order leaving « À préparer »: what the depot already took goes back to the pool |
| `setConf` | `releaseNoStock` | « sans stock » orders that the freed stock can now serve go to the depot |
| `setConf` | `recordRiskConfirms` | keeps who confirmed a « Risqué » customer's order |
| `setConf` | `onConfChange` | the customer's messages (« confirmée », the calls nobody answered) |
| `setConf` | `onLandingConf` | the landing page's Meta event (Purchase / Lead at confirmation) |
| `setConf` | `tellAgencyOrderStatus` | tells the agency's people about its orders |
| `setConf` | `addDepotAlert` | a change the depot must see (an order it is preparing) becomes a depot alert |
| `setFollow` | `followBlock` | refuses a move `FOLLOW_MOVES` does not allow (who, from where) |
| `setFollow` | `livreurFix` | the livreur correcting his own « Livrée » (not cashed yet), with a reason |
| `setFollow` | `addEvent` | writes the change in the order's history |
| `setFollow` | `moveStock` | stock back into the depot on a return |
| `setFollow` | `brokenMove` | a broken article back on a return goes to « Stock cassé », never sold |
| `setFollow` | `releaseNoStock` | a parcel back in stock: the oldest « sans stock » orders it can serve go to the depot |
| `setFollow` | `setCourierCost` | the courier's own price of the parcel when it leaves or is delivered |
| `setFollow` | `takeBackDelivery` | an order that stops being « Livrée »: its pay is taken back (Paie) |
| `setFollow` | `applyTrust` | the customer's trust worked out again after a delivery status |
| `setFollow` | `settleTickets` | SAV tickets of the order closed by the delivery result |
| `setFollow` | `onFollowChange` | the customer's messages about the parcel |
| `setFollow` | `onLandingFollow` | the landing page's « Delivered » event (never a Purchase) |
| `setFollow` | `tellFollow` | the chat with the customer learns the parcel's status |
| `setFollow` | `addDepotAlert` | a change the depot must see becomes a depot alert |

## Delivery status written without `setFollow`

Each one on purpose. `test/ordermoves.test.ts` scans `packages/core/src` and `apps/server/src` (demo seeds and tests
apart): a new one fails until it is written here with its reason.

| File (`packages/core/src/`) | Writes | Why it skips `setFollow` |
|---|---|---|
| `modules/swapwrite.ts` | 2 | a swap: the parcel (its stock already out of the depot) moves from A to B — B « En livraison », A « Annulé · swappé »; no stock moves, nothing is sent again |
| `modules/suivi.ts` | 2 | a swap undone: the parcel back on A as it was, B back « À préparer » with its own products (its stock never left) |
| `modules/undo.ts` | 2 | « ↶ Annuler »: the change reversed with its own stock, pay and events undone by hand; « sans stock » orders a return had sent to the depot put back |
| `modules/nostock.ts` | 1 | stock came back: a « sans stock » order becomes « Confirmée » and « À préparer »; its customer message is sent there (D8) |
| `modules/reorder.ts` | 1 | « Recommander »: the new order is born confirmed and « À préparer » (no parcel, no stock yet) |
| `modules/sav.ts` | 1 | a SAV exchange order goes straight to the depot, « À préparer » (no parcel, no stock yet) |
