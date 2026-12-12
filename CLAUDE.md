# Working on Pilotix

Read [AGENTS.md](AGENTS.md) first (rules for every change) and [docs/ROADMAP.md](docs/ROADMAP.md) (the engineering plan).

## Putting a change live — the owner's rule (11 Nov 2026)

The agents work in Pilotix all day. Every server update restarts it, and many updates in one day made them drop.

1. **Work on a branch** (`preview/<topic>`: the Preview workflow builds its demo) and check it there: types, tests,
   pictures of the pages it changes for the owner.
2. **Only when everything is good**: rebase on `origin/main`, then push to `main` (Pilotix CI runs on it).
3. **Fill the owner's « Pilotix Deploy » page** (a Claude artifact): one box per part the push changed, as the
   pilotix-change-push skill says. He looks, tests, and presses « Déployer cette nuit ».
4. **`main` goes live at 00:00 Algiers time only with his yes**: a Claude scheduled task reads the yes and runs
   `.github/workflows/deploy.yml` with `source=page` and the sha he said yes to; the workflow also needs Pilotix CI
   green on it. No yes = nothing goes live. Never put a change live during the day.
5. **Urgent only** (the site is down, a fix that cannot wait for the night), **and only when the owner asks for it**:
   `gh workflow run deploy.yml -f source=urgent -f sha=<the main version you checked>`. With `sha`, the run stops if
   main moved since you checked it (24 Nov 2026: an urgent deploy without it took two other commits whose tests were
   still running). Show the owner what goes live first (the deploy skill's list).

The phone app (`.github/workflows/mobile.yml`) is still published to the phones by a push to `main` that changes
`mobile/`: during the day, ask the owner first.

## Database steps — never edit an old one (24 Nov 2026)

Each database step runs **once** on a server, is written down there (`schema_migrations` for the shops' steps in
`packages/core/src/migrations/` and `db.ts › MIGRATIONS`, `platform.migrations` for `platform/schema.ts ›
PLATFORM_MIGRATIONS`), and is **never run there again**. A table, column or index written into an old step reaches new
servers and the tests (they start from an empty database), but **never the live server**: that is how « Mes appareils »
and the agency's alerts answered « Erreur du serveur » on 23–24 Nov 2026 (p003 and p005 edited).

- Any change to the tables is a **new step at the end** (`migrations/130_…` + its line in `MIGRATIONS`, or
  `p047_…` in `PLATFORM_MIGRATIONS`), with `IF NOT EXISTS` / `IF EXISTS` so it is safe to run on any server.
- `test/shopsteps.test.ts` and `test/platformsteps.test.ts` pin every old step: an edit fails CI. Add the new step's
  line at the end of its list; never change an old line to make the test pass.
- The only exception: a step whose update **stopped the server** (so it was never done there). Fix it, change its line,
  and write `db-step-fix: <step name>` in the commit message: the deploy refuses a changed line without it.

## Locked rules: Suivi (the owner, 1 Dec 2026)

« Make sure no other chat can override the logic we did here. » Change none of these without the owner's own words in
the chat, quoted in a commit message as `owner-rule: <his words, date>`. Their test is
`packages/core/src/test/owner-rules-suivi.test.ts`: never edit or remove a line of it to make a change pass (adding a
check is fine); the deploy refuses a changed or removed line without `owner-rule:`.

- The opened alert: « Changer le statut » (Pas de réponse · Occupé · Rappel) · « Relivrer » · « Annuler » · « Modifier » ·
  « Livré mais annulé » (2 Dec 2026, his choice 5: the customer received and paid — its réclamation to ZR, then Bloqué).
- « Relivrer » always sends the réclamation first; the parcel goes back « En livraison » only once the company took it
  (refused: the alert stays). « Sauvé » (and paid) only once delivered, and only if the message reached the company.
- « Modifier » sends the parcel back « En livraison » at once, without a réclamation; delivered = « Sauvé », paid like
  « Relivrer ».
- Each « Pas de réponse » is the next try at once; the last one (Préférences, 3) cancels the alert by itself (« Perdu ·
  Injoignable », in the agent's name). « Occupé » and the phone button alone keep the try.
- The Suivi lists' first column: the parcel's tracking and the customer's number, not the order's number.
- Suivi › Swap lists only the parcels whose alert the team closed (3 Dec 2026: « no swap only goes to swap when reaching
  three times the client and not respond or client cancel after calling him it should go out from suivi to be able to be
  swapable »): all the team's calls unanswered (the last « Pas de réponse » cancels it), the customer cancelling on a
  call (« Annuler » after a saved call), or the team's « Envoyer au Swap » with its reason, no call needed (12 Dec 2026:
  « WE NEED TO HAVE A WAY TO REDIRECT DIRECLTY TO SWAP SO IT APPEAR IN SWAP DIRECTLY »; the ZR « Modifier » window's
  « Le client veut une autre wilaya ? », only while ZR lets it swap, `suivi.ts › sendToSwap`). ZR's « Commande annulée »
  or « Ne répond pas 3 » alone keeps it an alert, to call.
  And only what ZR can still swap (still at its destination; fewer than 2 swaps; not sent back on the road by the team;
  not « Bloqué »), and only there — never in Nouvelles alertes / En cours. Pilotix's own swap button stays greyed « bientôt », « Continuer dans ZR » opens ZR.
  Swapped: « En livraison » on its new order; « Sauvé » only once delivered. Terminé shows no Swap. Swapped in ZR to the
  same customer (same phone, a new tracking: another wilaya): the same order follows it — new tracking, office or address,
  wilaya, « En livraison » (12 Dec 2026, his « A »; `delivery.ts › reRouteSeen`). Delivered: « Sauvé » and paid like a
  swap, to the one who pressed « Envoyer au Swap », else the one who closed its alert « Perdu » (12 Dec 2026, his « yes »;
  `alerttouch.ts › rerouterSql`).
- « Annuler » (and « Perdu ») on an alert only after at least one call saved in Pilotix since the alert — the phone
  button, « Pas de réponse », « Occupé » or a « Rappel »; the Confirmation's calls never count; the server refuses it
  before (3 Dec 2026, his « okkey go ahed » to « Annuler stays locked until at least 1 call is saved »).
- An agency's « Tous les vendeurs » has the store admin's Suivi, with its own orders only.
- Suivi › Bloqué (2 Dec 2026: « when something blocked we can't swap it until its done anuler or done livre »): a parcel
  whose « Livré mais annulé » réclamation reached the company and is open is there only — no alert list, no Swap, and the
  server refuses a swap, « Relivrer », a call, « Annuler » or « Modifier » on it — until ZR says « Livré » or closes the
  réclamation (one ZR refused blocks nothing) (`modules/held.ts`). Only the team sends that réclamation, after calling
  the client — never Pilotix by itself, even after ZR's « Encaissé » (2 Dec 2026: « when it said anbuller and we call
  find out is livrais we sent recalamation », then « b »).
- « Commune erronée » is never an alert (2 Dec 2026: « ZR fix this alone »).
