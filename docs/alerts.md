# Essential alerts (P0-07)

The four alerts the plan requires before any deeper change, how each one is decided, who is told, and what to do.
Written 2 Dec 2026 from the code at `main` (`apps/server/src/doctor.ts`, `watchers.ts`, `.github/workflows/watch.yml`).

**How they are delivered today.** The server's Doctor runs every 10 minutes (job `doctor-watch`, `jobs.ts`). Every item
it marks **red** (« bad ») is e-mailed to the control room's active **owner and managers** (`platform.staff`), all in
one e-mail « Pilotix : N alertes rouges — … », at most **once every 6 hours per alert**; « Résolu » or « Ignorer » in
the Doctor silences one (`watchers.ts` `alertStaff`). The whole site down is caught from outside by the GitHub watcher
(`watch.yml`, every 5 minutes), which fails its run when a cut starts, and GitHub e-mails the owner.

**WhatsApp (D3 answer C, D18 answer A, P0-07b, 2 Dec 2026).** The same red alerts also go on WhatsApp
(`apps/server/src/alertwa.ts`), from Pilotix's own WhatsApp number (control room › the sign-up code's settings: the
number's ID and its key) to the numbers of control room › Réglages › Paiement (the « J'ai payé » numbers), with the
template **`alerte_pilotix`** (Utility, French) that the owner creates in Meta Business:
« Pilotix : {{1}} alerte(s) rouge(s) — {{2}}. Ouvrez le Doctor. » Until Meta approves it, Meta refuses each message
(written in the server's log as « modèle « alerte_pilotix » pas encore approuvé »): the e-mail still goes. Like the
e-mail, the sender and the numbers are kept in memory, so « Base de données arrêtée » leaves on WhatsApp too.

| Alert | Red when (threshold, window) | Where decided | Told | First steps (runbook) |
|---|---|---|---|---|
| **Error spike** | 20 or more errors written by the server in the last hour, or the same error 10 times (`errors`); also « Erreurs en hausse depuis la dernière mise à jour » (`errorsAfterUpdate`) | `doctor.ts:413`, `watchers.ts` early warnings | Owner + managers by e-mail, ≤ 10 min, again after 6 h if still red | Doctor › Erreurs: the top 5 with their shop and count. One shop only → its settings or its courier keys. Everyone, right after a deploy → the deploy is the suspect: compare with the Deploy page's last box; roll back = deploy the previous `main` sha (urgent rule, CLAUDE.md §5, with the owner). |
| **Failed jobs** | A background job whose last run failed (`failing`), or that has not finished well for 3 of its periods + 2 min (`late`); red when failing, or when it is the courier sync (`jobs`). Redis down (`redisDown`) is red too. **S-11e1:** with the jobs in their own process, silent for 20 minutes = red (`workerDown`), sent by the website (`docker compose restart worker`). **S-15c:** more than 20 failed runs in the Algiers day (a whole job, or one shop’s run inside it), or the same job (or the same job for one shop) failing 3 times in a row (`jobFails`, D17); the queue’s backlog: 100 jobs waiting or the oldest waiting 15 min (`jobBacklog`; warn at 30 / 5 min). **S-11d:** a received message (Meta, TikTok, couriers, SMS) given up after its tries counts in the day’s failures; one waiting 15 min in its queue is red (warn at 5); each failed job is kept 7 days with its shop, reason and tries (« Tâches en échec sur 7 jours ») | `doctor.ts:150-159`, `:383-401` | Same | Doctor › Tâches: the job, its last error and when it last worked. Redis down → `docker compose ps` / restart Redis on the server. One job failing → its error line; a fix goes through the normal flow, a restart only if the owner agrees. |
| **Courier sync stalled** | `courier-sync` (every 5 min, period 30 min in the Doctor) with no good run for 92 minutes, or failing (`jobs`); or a shop's courier errors seen 6 times (`courierSync`). **S-15c:** one shop’s company with no good sync for more than 60 minutes (`courierDelay`, D17; warn above 30), its shop and last error in the list | `doctor.ts:27`, `:395`, `:414-422` | Same | Doctor › the shop and the company in the list. Every shop and one company (ZR, Yalidine…) → the company's API is down or changed: `courier-watch` (07:20 daily) and the courier probe workflow; tell the shops in Suivi. One shop → its API keys (Livraison › the company). |
| **Database down** | The Doctor's database check fails (`dbDown`); slow (> 500 ms) or almost full of connections is red too (`dbPing`, `dbConnections`) | `doctor.ts:360-381` | Same — **fixed 2 Dec 2026**: before, this e-mail could not leave (who to tell was read from the stopped database); now the server keeps the list from its last good run | On the server: `docker compose ps` (is `postgres` up?), disk (`df -h`: a full disk stops PostgreSQL), `docker compose logs --tail 100 postgres`. Start it again; nothing is lost if it only stopped. A broken database → restore (P0-06 runbook, `docs/recovery.md` once written) only with the owner. |
| *(Whole site down)* | The site does not answer through Cloudflare or on the server, or the server's door does not answer, at a 5-minute check | `.github/workflows/watch.yml` | Owner, by GitHub's « run failed » e-mail, once per cut | The run's line in `watch/log.csv` says which layer is cut (DNS, Cloudflare, server web, server). Server down → Contabo panel. |

**Amber only, never sent: stock and money compared each night (P2-08, 23 Dec 2026).** At 03:20 Algiers the job
`reconcile` compares, shop by shop and read only (`core/modules/reconcile.ts`): the stock with its movements, the lots with
the stock, each parcel's own pieces out and back (and a returned parcel sent out again), and by month the delivered money = the versements + the money still
outside. A difference is one line of the Doctor (`reconcile`) with its shop, month, orders and the pieces or DA; nothing is
corrected (AGENTS.md §8). It is never red: an old difference stays until its correction is decided, and a red one would be
e-mailed every 6 hours. A night missed (`reconcileOld`, 50 h) or a shop that could not be read is amber too. Not compared:
the amount of a company's own payment (`courier_payments`) with its versement, as money received by hand before it and
return fees are inside that amount; a shop that is locked (unpaid) or archived; and a parcel with a « Mauvaise quantité », a
real content written by « Recommander », an SAV exchange or a swap in its history, for its own pieces only (its product's total
is still compared).

**Amber only, never sent: the boards and the stats compared with the orders each night (S-10c, 25 Dec 2026).** The same job,
right after, read only (`core/modules/latecheck.ts`): over the last 30 whole Algiers days, the plain counts and the money of
the team boards (Dashboard), of Accueil (« Maintenant », « Période », livreurs and companies), of Vue d’ensemble and of the agents’
table a linked AI assistant reads, against the same counted straight from the orders. A difference is one line
(`lateNumbers`): the screen, its number, the orders’ number, and the day or the member where it differs the most. The orders are right, the screen counts wrong: look at `board.ts` / `stats.ts`. Amber when a night is missed
(`lateNumbersOld`, 50 h) or a shop could not be read. Not compared: speeds, on-time rates, reasons, upsell, calls,
treated and ignored alerts, what is « late » or « old » now, the parcels and tickets nobody has, a livreur’s or a company’s share and what is left after it,
the period before, Vue d’ensemble’s products, wilayas and goal, the older `stats.teams` / `stats.dash…` tables, and the 20 s memory of the boards (it lives in the website’s process; `nocache.test.ts` holds it).

**The old differences, all of them (P2-09).** The Doctor names the first ones of the last 12 months. The full report, every
month and every order, the list and its numbers only (no advice: D50), is made on a restored copy on the owner's PC, never on
the server: `bash scripts/restore-rehearsal.sh <backup>`, then `npm run reconcile:report -w @pilotix/server`, then
`bash scripts/restore-rehearsal.sh --drop`. One file per shop in `.staging/reconcile/` (ignored by git: a shop's stock and
money never go in this public repo), locked and archived shops too. The address is fixed in the code (this PC's staging
PostgreSQL) and the database refuses any write. It corrects nothing: each correction is the owner's decision, then a dated
entry beside the originals (AGENTS.md §8). Try it on made-up data: `-- --staging` after `scripts/staging-local.sh`.

## Tested on staging (2 Dec 2026)

`scripts/alerts-test.mjs` on local staging (`scripts/staging-local.sh --keep`, demo shop, mails to the test mailbox):
a control-room owner logs in, the Doctor runs once with the database up, the database is stopped, and the test waits
for the e-mail.

| Code | Result |
|---|---|
| Before the fix (`main` at 9b4fbc1) | ✗ no e-mail in 12 minutes (the server could not read who to tell) |
| After the fix | ✓ « Pilotix : 4 alertes rouges — Base de données arrêtée » reached the owner **316 s** after the stop |

The error-spike, failed-job and courier-sync alerts use the same e-mail path while the database is up; their red rules
are pinned by `scripts/doctor-test.mjs` in CI (the Doctor's memory, jobs late / failing). Not tested here: a real
e-mail account (staging writes mails to files), the GitHub watcher's e-mail (it runs only against the live site), the
production alert settings (the owner approves them: who is in `platform.staff` as owner / manager).
