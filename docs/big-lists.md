# The two big one-shot lists (ledger R-04)

**On local staging only, never on pilotix.online.** Made-up data only (P4-01's shop `load-1`, 50,000 orders). Script:
[`scripts/big-lists.mjs`](../scripts/big-lists.mjs). Question (owner, 2 Dec 2026): are Dépôt › Étiquettes and
Confirmation slow because they ask for a whole list in one request, and would parts of 200 with a progress bar be better?

**Answer, 25 Dec 2026: neither is slow, and parts of 200 would be slower. Nothing changed in the app.**

## What each page really asks

- **Dépôt › En dispatch, the labels' bar** (`depot/Labels.tsx › LabelsBar`): `orders.list`, up to 1,000 ready parcels in
  one request, each time the page opens and at each refresh.
- **Dépôt, « Imprimer les étiquettes » of a selection** (`PrintSelected`): `orders.list`, up to 3,000 orders, on a press.
- **Confirmation, on the screen**: `confirmation.list`, 20, 50 or 100 orders a page (50 by default). It no longer asks
  for 1,000. The server still reads the whole list (3,000 at most) for the countdown order and the counters.
- **Confirmation › Exporter**: `confirmation.list`, up to 3,000 orders, on a press.

## Results — 25 Dec 2026

This PC (Ryzen 7 5700X, Windows 11, Node 26, PostgreSQL 16 and Redis 7 in Docker), one person at a time, app code of
`8c8331338`. The server: median of 7 calls after one not counted, no network.

| Request | One request | Size (sent, gzip) | In parts of 200: all of it | first part | Same rows, same order |
|---|---|---|---|---|---|
| Étiquettes, 125 parcels ready | **41 ms** (max 79 ms) | 262 KB (21 KB) | — | — | — |
| Étiquettes, 1000 parcels ready | **151 ms** (max 156 ms) | 2082 KB (156 KB) | 425 ms (max 429 ms) | 64 ms | yes |
| Étiquettes, 3000 parcels ready | **352 ms** (max 382 ms) | 6265 KB (470 KB) | 1942 ms (max 1953 ms) | 61 ms | yes |
| Confirmation › Nouvelles, the screen (50 of 216) | **69 ms** (max 92 ms) | 111 KB (7 KB) | — | — | — |
| Confirmation › Exporter, 216 orders | **107 ms** (max 110 ms) | 477 KB (28 KB) | 169 ms (max 174 ms) | 104 ms | yes |
| Confirmation › Nouvelles, the screen (50 of 1000) | **136 ms** (max 142 ms) | 111 KB (8 KB) | — | — | — |
| Confirmation › Exporter, 1000 orders | **234 ms** (max 243 ms) | 2212 KB (124 KB) | 870 ms (max 892 ms) | 174 ms | yes |
| Confirmation › Nouvelles, the screen (50 of 3000) | **283 ms** (max 290 ms) | 111 KB (8 KB) | — | — | — |
| Confirmation › Exporter, 3000 orders | **543 ms** (max 554 ms) | 6641 KB (372 KB) | 4837 ms (max 5029 ms) | 317 ms | yes |

The phone: the small phone of [phone-perf.md](phone-perf.md) (360 × 640, processor slowed 6×), the depot's own person,
Dépôt › En dispatch opened again (the app's files already kept), answers compressed as on the live site. Median of 3 runs
after one not counted. « Memory kept » is JavaScript's own memory after a clean-up, not the whole app's.

| Phone, Dépôt › En dispatch | First parcels shown | Print button shown | Labels' list | All downloads | Memory kept |
|---|---|---|---|---|---|
| 125 parcels ready, 4g-faible | 3430 ms | 3486 ms | 21 KB | 56 KB | 12.3 MB |
| 1000 parcels ready, 4g-faible | 3533 ms | 3990 ms | 156 KB | 196 KB | 13.3 MB |
| 125 parcels ready, 3g | 4127 ms | 4729 ms | 21 KB | 56 KB | 11.9 MB |
| 1000 parcels ready, 3g | 4124 ms | 5204 ms | 156 KB | 196 KB | 12.9 MB |

## What it says

- With 1,000 parcels ready instead of 125, a slow phone shows the print button **0.5 s later** and keeps **1 MB** more.
  The parcels themselves show at the same moment: they are another request (100 at a time).
- **Parts would cost more**: the same rows take 3 to 5 times longer for the labels and up to 9 times for the export (each
  part of a Confirmation list reads the whole list again), before a phone's waiting time for each extra request is added.
- When to look again: a shop with thousands of parcels ready every day, or `orders.list` over the p95 target in the Doctor.

Not measured: a real phone, parts of 200 on the phone (nothing was built), the printing itself, several people at once
([load.md](load.md)), and the live shops.

## Found while measuring (read in the code, not changed here: ledger R-04a)

- Over **1,000** ready parcels, the labels' bar counts and prints only the 1,000 oldest, without saying so.
- Over **3,000** orders, « Exporter » writes only the first 3,000, without saying so.

## How to run it

```bash
LOAD_SHOPS=1 bash scripts/staging-local.sh --big --keep   # one made-up shop is enough
# the website for the phone part: the command at the top of scripts/webbox.mjs
node scripts/big-lists.mjs                                # PHONE=0: the server only; PHONE=only NETS=4g-faible,3g: the phone
bash scripts/staging-local.sh --down                      # afterwards
```

The script changes the made-up shop to reach the sizes (finished orders become ready or new, and it gets the « Interne »
plan, without which its menu has no Dépôt): build staging again before another measure.
