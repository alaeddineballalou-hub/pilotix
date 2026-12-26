# The two big one-shot lists (ledger R-04)

**On local staging only, never on pilotix.online.** Made-up data only (P4-01's shop `load-1`, 50,000 orders). Script:
[`scripts/big-lists.mjs`](../scripts/big-lists.mjs). Question (owner, 2 Dec 2026): are Dépôt › Étiquettes and
Confirmation slow because they ask for a whole list in one request, and would parts of 200 with a progress bar be better?

**Answer, 25 Dec 2026: at these sizes neither is slow, and asking in parts of 200 takes the server longer. The way they load
is unchanged.** Printing had limits of its own, found on the way: see the end.

## What each page really asks

- **Dépôt › En dispatch, the labels' bar** (`depot/Labels.tsx › LabelsBar`): `orders.list`, up to 1,000 ready parcels in
  one request, each time the page opens and at each refresh.
- **Dépôt, « Imprimer les étiquettes » of a selection** (`PrintSelected`): `orders.list`, up to 3,000 orders, on a press.
- **Confirmation, on the screen**: `confirmation.list`, 20, 50 or 100 orders a page (50 by default), not 1,000. For
  Nouvelles and En cours (and any tab sorted by score or filtered by level) the server still reads the whole list, 3,000
  at most, for the countdown order and the counters; the other tabs read their page only.
- **Confirmation › Exporter**: `confirmation.list`, up to 3,000 orders, on a press; a computer or tablet
  button, not on the phone's list.

## Results — 25 Dec 2026

This PC (Ryzen 7 5700X, Windows 11, Node 26, PostgreSQL 16 and Redis 7 in Docker), one person at a time, app code of
`8c8331338`. The server: median of 7 calls after one not counted, no network; « gzip » is the script's own compression
(the live web box may pick zstd). « Exporter » measured on Nouvelles only.

| Request | One request | Size (sent, gzip) | In parts of 200: all of it | first part | Same rows, same order |
|---|---|---|---|---|---|
| Étiquettes, the bar: 125 parcels ready | **42 ms** (max 79 ms) | 261 KB (21 KB) | — | — | — |
| Étiquettes, a selection of 125 | **40 ms** (max 41 ms) | 261 KB (20 KB) | — | — | — |
| Étiquettes, the bar: 1000 parcels ready | **149 ms** (max 157 ms) | 2080 KB (156 KB) | 423 ms (max 428 ms) | 66 ms | yes |
| Étiquettes, a selection of 1000 | **152 ms** (max 158 ms) | 2080 KB (150 KB) | 243 ms (max 247 ms) | 48 ms | same rows, another order |
| Étiquettes, a selection of 3000 | **361 ms** (max 381 ms) | 6265 KB (452 KB) | 733 ms (max 748 ms) | 48 ms | same rows, another order |
| Confirmation › Nouvelles, the screen (50 of 216) | **69 ms** (max 74 ms) | 111 KB (7 KB) | — | — | — |
| Confirmation › Exporter, 216 orders | **107 ms** (max 109 ms) | 477 KB (28 KB) | 170 ms (max 172 ms) | 104 ms | yes |
| Confirmation › Nouvelles, the screen (50 of 1000) | **139 ms** (max 181 ms) | 111 KB (8 KB) | — | — | — |
| Confirmation › Exporter, 1000 orders | **237 ms** (max 240 ms) | 2212 KB (124 KB) | 867 ms (max 874 ms) | 176 ms | yes |
| Confirmation › Nouvelles, the screen (50 of 3000) | **287 ms** (max 320 ms) | 111 KB (8 KB) | — | — | — |
| Confirmation › Exporter, 3000 orders | **544 ms** (max 553 ms) | 6641 KB (372 KB) | 4826 ms (max 4888 ms) | 322 ms | yes |

The phone: the small phone of [phone-perf.md](phone-perf.md) (360 × 640, processor slowed 6×), each page opened again (the
app's files already kept, so most of the time is the app starting), answers compressed. The depot's own person for Dépôt,
the owner for Confirmation. Median of 3 runs after one not counted. « Memory kept » is JavaScript's own memory after a
clean-up, not the whole app's.

| Phone | First cards shown | Print button shown | The list | All downloads | Memory kept |
|---|---|---|---|---|---|
| Dépôt › En dispatch, 125 orders, 4g-faible | 3438 ms | 3913 ms | 21 KB | 55 KB | 12.2 MB |
| Dépôt › En dispatch, 125 orders, 3g | 4107 ms | 4108 ms | 21 KB | 55 KB | 11.9 MB |
| Dépôt › En dispatch, 1000 orders, 4g-faible | 3826 ms | 4224 ms | 156 KB | 195 KB | 15.1 MB |
| Dépôt › En dispatch, 1000 orders, 3g | 4077 ms | 5139 ms | 156 KB | 195 KB | 12.9 MB |
| Confirmation › Nouvelles, 216 orders, 4g-faible | 3405 ms | — | 7 KB | 17 KB | 10.9 MB |
| Confirmation › Nouvelles, 216 orders, 3g | 3798 ms | — | 7 KB | 17 KB | 10.9 MB |
| Confirmation › Nouvelles, 3000 orders, 4g-faible | 3563 ms | — | 8 KB | 17 KB | 10.9 MB |
| Confirmation › Nouvelles, 3000 orders, 3g | 4031 ms | — | 8 KB | 17 KB | 10.9 MB |

## What it says

- With 1,000 parcels ready instead of 125, a slow phone shows the print button **0.3 s (4G faible) to 1 s (3G) later** and
  keeps **1 to 3 MB** more. Three runs only: a few tenths of a second between two lines mean nothing.
- Confirmation on the phone costs the same with 216 or 3,000 orders waiting: it gets 50.
- **Parts cost the server more**: about 3 times longer for the bar's 1,000 labels, twice for a selection of 3,000 (each part
  sends only its own 200 numbers), up to 9 times for the export (each part of a Confirmation list reads the whole list again), before a phone's wait for each extra request.
- When to look again: a shop with thousands of parcels ready every day, or `orders.list` over the p95 target in the Doctor.

Not measured: a real phone, a selection of labels or « Exporter » in a browser (the time to build the file, its memory),
parts of 200 on the phone (nothing was built), the printing itself, several people at once ([load.md](load.md)), the live
shops.

## Over the limits of one request (found by R-04, fixed by R-04a, 25 Dec 2026)

The limits are in one place, `packages/shared/src/groups.ts`; the server checks the same numbers. Test: `core/test/groups.test.ts`.

- **Labels**: the page asks the companies' labels in one request up to 300 parcels (the server's limit), over that
  250 at a time (ZR puts 250 in one file). A
  refused group is said with its number of parcels; the other labels, and Pilotix's own, still print. Before, over 300
  nothing printed.
- **Sending** the parcels waiting for their company's number: 500 at a time, one group after the other, each parcel once.
  A group with no answer is never asked again by itself.
- **The ticked lists** (R-04b): Commandes › « Envoyer » and Dépôt › En dispatch › « Société… », also 500 at a time (before, over
  500 ticked nothing was sent). The orders of a group with no answer are said and stay ticked; the others are unticked.
  R-04c, 26 Dec 2026: the same for Commandes › company and delivery status (one message and one « Annuler », which asks 300 at
  a time) and Dépôt › Dispatchées › « Mettre dans un sac »: one bag per company, the next groups go in the bag the first one
  made; after a group with no answer nothing more is asked. Then the rest goes in that bag from its card (« Ajouter au
  sac »): pressing « Mettre dans un sac » again makes another one. (That button adds every waiting parcel
  of the company, ticked or not, to its newest bag.)
- **The labels' bar** still reads 1,000 parcels (the ones changed longest ago) and now says « 1000 colis sur … ».
- **Confirmation › Exporter** still writes 3,000 orders at most and now says when the file is incomplete, also when the list is
  filtered by something the server reads after the 3,000 (the customer's level, given or not, a counter): `confirmation.list` › `cut`.

## How to run it

```bash
LOAD_SHOPS=1 bash scripts/staging-local.sh --big --keep   # one made-up shop is enough
# the website for the phone part: the command at the top of scripts/webbox.mjs
node scripts/big-lists.mjs                                # PHONE=0: the server only; PHONE=only NETS=4g-faible,3g: the phone
bash scripts/staging-local.sh --down                      # afterwards
```

The script changes the made-up shop to reach the sizes (finished orders become ready or new, and it gets the « Interne »
plan, without which its menu has no Dépôt): build staging again before another measure.
