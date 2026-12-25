# Late on purpose: which numbers, and by how much

> Written from `packages/core/src/latenumbers.ts` (ledger S-10a). Do not edit here: change that file, then
> `UPDATE_LATE_NUMBERS=1 npm test`. A test fails when this page, the delays of the code or the background jobs differ.

## Never late

On a shop's own screens, money (orders' totals, caisses, versements, pay), stock and the order statuses saved in Pilotix
are read from the database at each question, never from a memory or a copy: `packages/core/src/test/nocache.test.ts` changes them in the
database and wants the very next answer right. The team boards are the one exception there, for
20 s. Outside a shop, totals counted from orders may be late: the control room (orders per store, the protection) and the public
page of the Pro marketers, each with its line below.

## May be late

« Late by » is the most when all goes well. It is more when the other side (a delivery company, Meta, Google) does not
answer, when the server was stopped, or for a shop where nobody came and no order arrived for weeks (its background
jobs rest until someone opens it or an order comes in). A page left open also waits for its own next refresh.

| Number | Where | Late by | More about it | Its screen says when it was read | Set in |
|---|---|---|---|---|---|
| The team boards (each member next to the team, day by day, what is late) | Dashboard, Accueil | 20 s | the server may set another time (`BOARD_CACHE_MS`) | yes | `CACHE_MS.boards` |
| A parcel’s status at its delivery company | Suivi, Commandes, Dépôt, Livraison | 5 min | a company that calls Pilotix itself (webhook): at once, and read again every 30 minutes in case a call was lost, its open alerts every 5 minutes. Suivi (En livraison, Nouvelles alertes, Alertes en cours) says when the company’s parcels were last all read (1 in 20 left out at most), and which company is not read. The status saved in Pilotix is read exact: only the company’s news can be late | yes | job `courier-sync` (5 min), `jobs.ts` |
| The company’s own money figures (its balance, its payment requests) | Caisse › a company | 5 min | the payments a company writes on its parcels (NOEST): every 30 minutes. The caisses and the money still outside are counted by Pilotix, exact | yes | job `courier-sync` (5 min), `delivery.ts` |
| Meta Ads: spend, views, clicks, and every cost or profit counted from them | Marketing › Publicité | 1 day | read every night for the last 3 days; where Pilote auto runs (every 15 minutes), again once the last reading is 30 minutes old; at once with « Actualiser ». The orders beside them are exact | yes | job `meta-sync` (1 day), job `ads-pilot` (15 min), `ads.ts` |
| Meta Ads: how many people were reached over a period | Marketing › Publicité | 30 min | asked from Meta when the page opens | not yet | `ads.ts` |
| Meta Ads: how many people are in each audience | Marketing › Publicité › the audiences | 1 day | sent again and counted by Meta about once a day (after 20 hours) | yes | `adsmgr.ts`, job `ads-pilot` (15 min) |
| Meta’s word on the events of the landing pages (match quality) | Landing pages › Événements | 6 h | at once with its refresh button | yes | `landing.ts` |
| The planned posts’ results (views, likes, comments) and the followers | CM AI agent › Results | 1 day | a post of the last 6 hours every 10 minutes, of the last 2 days every hour, of the last week every 6 hours, older ones once a day, up to 60 days; posts open on the screen are asked again at once | yes | `cmsocial.ts`, job `cm-plan` (1 min) |
| The Pilotix network’s word on a customer (how many other sellers had a fake order) | a new order’s risk, Clients | 30 min | the shop’s own history with the customer is exact | not yet | job `fraud-reputation` (30 min) |
| The protection’s numbers (orders and refused parcels of all the stores) | Control room › Protection | 30 min |  | yes | job `fraud-reputation` (30 min) |
| The orders written in a Google Sheet | Commandes, Canaux | 2 min |  | yes | job `sheets-sync` (2 min) |
| The leads of the ads’ forms that Meta did not send by itself | Marketing › Formulaires | 10 min | usually Meta sends each lead at once | not yet | job `leads-catchup` (10 min) |
| The chat messages that Meta did not send by itself, and the comments deleted on Instagram (so the numbers waiting) | Dellal, CM AI agent | 3 min | usually Meta sends each message at once; the deleted comments are asked a few at a time, so later, and only those of the last 3 days | not yet | job `dellal-catchup` (3 min), job `cm-sweep` (3 min) |
| The competitors’ ads | Marketing › AI Spy | 1 day | once a day after the chosen hour (the job looks every hour) | yes | `spy.ts`, job `spy-scan` (1 h) |
| The delivery companies’ prices | Livraison › Couverture | 1 day | the price kept on an order does not change by itself | yes | job `coverage-refresh` (1 day) |
| The delivery companies’ bureaus (stop desks) | Livraison, the order form | 1 day | ZR’s every hour | yes | job `coverage-refresh` (1 day), job `desks-refresh` (1 h) |
| The communes each delivery company serves | Livraison, the order form | 1 day |  | not yet | job `communes-guard` (1 day) |
| What changed at the delivery companies’ APIs | Control room › the delivery companies | 1 day |  | yes | job `courier-watch` (1 day) |
| Price and stock shown in the shop’s Meta and TikTok catalogues | on Facebook, Instagram and TikTok, not in Pilotix | 10 min | the lists « mises à jour toutes seules » only; the stock in Pilotix is exact | not yet | job `catalog-run` (10 min) |
| Each store’s orders and users | Control room › the stores | 1 min |  | not yet | `procs.ts` |
| Each store’s rows in the database | Control room › Serveur | 30 min |  | not yet | `dbsize.ts` |
| A Pro marketer’s results | the public page of the Pro marketers | 6 h | and the page itself is kept 1 minute | not yet | `pro.ts`, `api.ts` |
| The stock and the money compared with their movements (the differences found) | Control room › Doctor | 1 day | it only looks: the stock and the money themselves are exact | not yet | job `reconcile` (1 day) |
| The team boards and the stats compared with the orders (the differences found) | Control room › Doctor | 1 day | over the last 30 whole days, by the same job, right after the stock and the money; read only | not yet | job `reconcile` (1 day) |
| The Doctor’s own checks (outside services, orders with a wrong total…) | Control room › Doctor | 30 min | the job runs every 10 minutes, the check of the orders one time in three | not yet | `watchers.ts`, job `doctor-watch` (10 min) |

## Changes that take a few seconds to be seen

No number here. On the same server a change is seen at once, and it is told to the other copies at once (S-03b); these
are the longest waits if that message is lost.

| What | At most | Set in |
|---|---|---|
| who is logged in and with which role | 30 s | `CACHE_MS.sessions` |
| the store’s plan and state | 15 s | `CACHE_MS.shops` |
| the shop’s settings | 15 s | `CACHE_MS.settings` |
| Utilisateurs › Rôles | 10 s | `CACHE_MS.rights` |
| the stores’ own account, used by the background jobs | 30 s | `CACHE_MS.system` |
