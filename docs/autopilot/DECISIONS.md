# Owner decision queue

The only place the autopilot asks you anything. It never waits: it holds the affected task and keeps working.

**To answer:** write after `Answer:` (edit this file on GitHub, or tell any Claude session "answer D2: A").
The next run applies it.

**To pause everything:** add an empty file `docs/autopilot/PAUSED` on `main` (or turn off the scheduled task).

---

### D1 — Run schedule and cost cap
- Status: closed
- Holds: —
- Why it needs you: nonstop runs spend your Claude usage.
- Options: A) every 2 hours, 07:00–23:00, max 90 min per run (recommended)  B) every hour, 24/7
- Answer: changed 28 Nov 2026 by the owner — **nonstop**: a run starts every 30 minutes, 24/7; a run that finds the lock busy stops at once, so runs follow each other back to back. Each run still works at most 90 minutes on one task.

### D2 — Backup for the restore rehearsal
- Status: closed
- Holds: P0-06
- Why it needs you: only you have production backups. The restore runs on your PC, in a local database; the data is never committed or sent anywhere.
- Options: A) put the latest production backup file in `C:\Users\alaed\pilotix-backups\` and write how backups are made (recommended)  B) give the backup command/location used on the server
- Answer: A (28 Nov 2026). **Keep this decision open until a backup file is in `C:\Users\alaed\pilotix-backups\`** — the folder does not exist yet. The owner also writes there, in `HOW-BACKUPS-ARE-MADE.txt`, how and how often backups are taken. When both are present, close D2 and run P0-06.
  30 Nov 2026: the owner said « do it » (asked the autopilot to fetch the backup). The autopilot is not allowed to touch the production server, so it cannot: **the owner copies the file himself** (e.g. the latest `pg_dump` made by `deploy/backup.sh` in the server's backups folder). Still open.
  30 Nov 2026 (later): the owner allowed a **read-only SSH copy** in a Claude session. `pilotix-2026-11-30.sql.gz` (nightly
  of 03:15, sha256 checked against the server) and `HOW-BACKUPS-ARE-MADE.txt` are now in `C:\Users\alaed\pilotix-backups\`;
  nothing was changed on the server. **Closed.** P0-06 is `todo` again (it still needs P0-05). That file holds real customer
  data: it stays on the owner's PC, restored only into an isolated local database, never committed or sent anywhere.

### D7 — Backups exist only on the production server
- Status: closed
- Holds: S-07a (since 1 Dec 2026; found while closing D2)
- Why it needs you: `/var/log/pilotix-backup.log` says « Off-site copy: not set up » every night. All 14 days of backups sit
  on the same disk as the live database: if that server is lost, the shops' data and every backup are lost together.
  Setting it up needs an account and a secret only you can create.
- Options: A) create a private Backblaze B2 bucket + a key for that bucket only, then enter it in the control room
  (Sauvegardes › Copie hors du serveur) with a long passphrase you keep away from the server (recommended)
  B) another off-site place you already pay for (tell which)  C) accept the risk for now
- Answer: A — Backblaze B2 (30 Nov 2026). **The owner does the steps himself** (the autopilot never creates accounts or
  types keys or passphrases): create the B2 account, a private bucket and an application key for that bucket only, then
  enter bucket, keyID, applicationKey and a passphrase of 16+ characters in the control room (Sauvegardes › Copie hors du
  serveur), and keep the passphrase away from the server. **Keep D7 open until `/var/log/pilotix-backup.log` or the
  control room shows a copy sent off-site**; then close it (a check of the log is read-only).
  1 Dec 2026: the owner confirms he will do the B2 steps himself. Still open until the off-site copy shows.
  1 Dec 2026 (15:38): the owner says it is done. Checked read-only in the control room (Sauvegardes › Copie hors du
  serveur): « En place : la dernière sauvegarde est chez Backblaze », last sent 15:09, `pilotix-2026-12-01.sql.gz.enc`
  (88 Mo). **Closed.** Not proven yet: that a copy can be read back and restored (P0-06 / S-07a do that).

### D3 — Where alerts go
- Status: closed
- Holds: P0-07
- Why it needs you: alerts must reach you.
- Options: A) email  B) Telegram  C) WhatsApp  D) other
- Answer: C — WhatsApp (28 Nov 2026). Use the WhatsApp sending Pilotix already has if one exists; the owner's number is never written in the repo (read it from server config / env). Production alert config still needs the owner's yes.

### D4 — Privacy law (Law 18-07)
- Status: closed
- Holds: Phase 1 privacy rows
- Why it needs you: legal obligations need qualified local advice before agents code them.
- Options: A) you get local advice; agents meanwhile do only the technical inventory (who can see phones/addresses, exports) (recommended)  B) skip privacy rows for now
- Answer: B — skip privacy rows for now (28 Nov 2026). Mark Phase 1 privacy rows `deferred`; security and access-control rows go ahead.

### D5 — Protect `main` (Phase 3)
- Status: closed
- Holds: Phase 3 branch-protection row
- Why it needs you: changes how every agent pushes.
- Options: A) keep direct push to `main` after checks + review, as CLAUDE.md says (recommended for now)  B) PR + required review
- Answer: A — keep direct push to `main` after checks + review (28 Nov 2026).

### D6 — Two Redis snapshot files are committed in git
- Status: closed
- Holds: — (nothing waits; found by P0-01, see `docs/system-map.md` §11)
- Why it needs you: `dump.rdb` (root) and `apps/web/src/dump.rdb` are Redis snapshots in the repo; only you know if they came from your PC (test data) or could hold real sessions or customer data. The autopilot did not open them.
- Options: A) they are local test data: the autopilot removes them from git and adds `*.rdb` to `.gitignore` (recommended)  B) they may hold real data: same removal, and you also rotate `JWT_SECRET` on the server and decide whether to clean git history
- Answer: A — local test data, remove them (30 Nov 2026). Done by the autopilot: both files removed from git, `*.rdb` added to `.gitignore` (git history not rewritten).

### D8 — « Sans stock » orders: the customer's « confirmed » message when stock comes back
- Status: closed
- Holds: C-03c-fix (part D8)
- Why it needs you: it changes what customers receive. Found by C-03c (`docs/duplication.md` §2): an order confirmed
  « sans stock » gets no « confirmed » WhatsApp/SMS, and when stock comes back it goes to « À préparer » by itself
  (`nostock.ts`) still without one. An agent confirming the same order by hand would send it.
- Options: A) send the « confirmed » message when stock comes back and the order goes to the depot, like a hand
  confirmation (recommended)  B) keep as today: no message for those orders
- Answer: A (1 Dec 2026, the owner in chat).

### D9 — Swap: message to the customer who receives the swapped parcel
- Status: closed
- Holds: C-03c-fix (part D9)
- Why it needs you: it changes what customers receive. Found by C-03c: after a « Swap », order B is « En livraison »
  with A's parcel, but B's customer gets no « en livraison » / « stop-desk » message (a normal « En livraison » sends
  one; the courier's next status is usually the same, so none follows).
- Options: A) send B's customer the same message as any parcel going « En livraison » (recommended)  B) keep as today:
  no message on a swap
- Answer: A (1 Dec 2026, the owner in chat).

### D10 — « ↶ Annuler » of a « Retournée » that already sent « sans stock » orders to the depot
- Status: closed
- Holds: C-03c-fix (part D10)
- Why it needs you: stock. Found by C-03c: a return puts its pieces back in stock and sends the oldest « sans stock »
  orders that need them to « À préparer ». Undoing that return takes the pieces out of stock again, but those orders
  stay at the depot: the depot may pack orders whose stock is gone (stock goes negative when they leave).
- Options: A) the undo also puts those orders back to « sans stock » when they are still « À préparer » and untouched;
  if the depot already started on one, the undo is refused with a clear message (recommended)  B) refuse the undo of a
  return that already sent orders to the depot  C) keep as today
- Answer: A (1 Dec 2026, the owner in chat).

### D11 — Status lists that are almost a shared group but give a different answer
- Status: closed
- Holds: — (nothing waits; found by C-03d2, `docs/duplication.md` §1.1–1.7 « Differs » rows)
- Why it needs you: unifying any of them changes a count or a page merchants see. Examples: the « doubles » metric
  (`server/watchers.ts`) leaves `wrong_number` in; the board's `INVALID` leaves `cancelled` out; « en route » counts
  in `delivery.ts`, `ads.ts`, `archive.ts`, `users.ts` add `returning`; the sidebar's « En route » counts 3 statuses
  only; the « attente » tab of the web has no `busy` / `callback` while the server's has; `orders.ts LEFT_DEPOT` has no
  `returned`.
- Options: A) keep each as it is, documented in `docs/duplication.md` (recommended: nothing changes for merchants)
  B) the autopilot reviews them one by one and opens one decision per list it thinks is a bug, with the numbers each
  way
- Answer: A (1 Dec 2026, the owner in chat).

### D12 — « Active order » checks that are wider than the duplicate guard
- Status: closed
- Holds: — (nothing waits; found by C-03f, `docs/duplication.md` §3 « Differs » rows)
- Why it needs you: making them read the one shared rule (« confirmed or sans stock, not finished ») changes what
  merchants see. « Supprimer un produit » (`archive.ts`) also counts « fake », « doublon » and not-yet-confirmed orders
  not sent: with the shared rule those would give the message « lié à des commandes » instead of « lié à une commande
  active (ref) » (the product is not deleted either way). The « Doublon possible » flag (`orders.ts possible_dup`) also
  shows when the same phone has any open order of the last 15 days, any product: with the shared rule fewer orders
  would show it.
- Options: A) keep both as they are, documented in `docs/duplication.md` §3 (recommended: nothing changes for
  merchants)  B) make both read the shared rule
- Answer: A — keep both as they are, documented in `docs/duplication.md` §3 (1 Dec 2026, the owner in chat).

### D13 — Control room « Menus » of an agency or a marketer: the plan column
- Status: closed
- Holds: — (nothing waits; found by C-05, `docs/duplication.md` §7)
- Why it needs you: for a partner (confirmation agency, marketer) the server gives every menu (`shopFeatures`: no plan
  for partners), but the control room's « Menus » tree of that shop starts from its plan's list (`planFeatures`), so it
  can show menus as off that the partner has. Merchants see nothing either way; only the control room changes.
- Options: A) make the control room read the same rule as the server (partners: everything), one change with a test
  (recommended: the screen then tells the truth)  B) keep both as they are, documented in `docs/duplication.md` §7
- Answer: A — the control room reads the same rule as the server (partners: everything) (1 Dec 2026, the owner in chat). → task C-05b.

### D14 — Caisse › Toutes les boutiques: the « Livreurs » total shows « NaN DA »
- Status: closed
- Holds: — (nothing waits; found by C-06b, `docs/duplication.md` §8)
- Why it needs you: in Caisse › Vue d'ensemble of « Toutes les boutiques », the « Total » line under « Livreurs » reads
  the list of livreurs instead of their money, so with 2 or more boutiques it shows « NaN DA » (or « 0 DA » when no
  livreur owes money). Each boutique's own line is right. Fixing it changes what merchants see on that line.
- Options: A) the « Total » line adds up the boutiques' « Livreurs » money, one small web change with a test
  (recommended)  B) keep it as it is
- Answer: B — keep it as it is (1 Dec 2026, the owner in chat). Not a bug for him: « Livreurs » in Caisse are each seller's own private livreurs (not the courier companies), one boutique at a time; no change to that line.

### D15 — Agency prices: the volume-bonus threshold above 1 000 000 orders
- Status: closed
- Holds: — (nothing waits; found by C-06d, `docs/duplication.md` §5)
- Why it needs you: in an agency's or marketer's price editor, « Bonus volume › au-delà de … commandes » lets you type
  up to 10 000 000, but the server refuses anything above 1 000 000, so saving shows an input error instead of
  stopping the number in the box. Only someone typing more than a million orders sees it.
- Options: A) the box stops at 1 000 000 too (one-line web change, reads `AGENCY_PRICE_LIMITS.volumeAboveMax`)
  (recommended)  B) keep it as it is
- Answer: A — the box stops at 1 000 000 too (1 Dec 2026, the owner in chat). Done in the same commit: `agency/parts.tsx` clamps « au-delà de … commandes » to `AGENCY_PRICE_LIMITS.volumeAboveMax`.

### D16 — How to reach your 15-minute data-loss limit (Systems track, idea 7)
- Status: closed
- Holds: S-07a, S-07b
- Why it needs you: you set « lose 15 minutes at most » (RPO, ROADMAP). The nightly copy can lose up to a day of orders,
  and while D7 is open a lost server loses everything. Going to 15 minutes is a choice, and one option costs money every
  month.
- Options: A) the database's changes (WAL) copied off the server every 5 minutes to the same Backblaze bucket as D7,
  plus the nightly full copy — no new server; the restore time is measured by the rehearsal (target 2 h) (recommended
  now)  B) A, plus a second server with a live copy (standby): back much faster if the main server dies, but a second
  VPS to pay every month  C) keep only the nightly copy for now (not recommended: it breaks the 15-minute limit you set)
- Answer: A — WAL copied off the server every 5 minutes to the D7 Backblaze bucket, plus the nightly full copy, no new
  server (1 Dec 2026, the owner in chat: « d16 okkk » to the recommended option). Applied in the same commit: S-07a
  `todo` (still needs P0-06), S-07b `held` (no second server for now: a new decision opens it).

### D17 — The 8 weekly numbers: how each is counted, and when it raises an alarm
- Status: closed
- Holds: — (nothing waits; written by P0-10. Counting starts with S-15 / P0-07)
- Why it needs you: these numbers say each week whether Pilotix and the shops are going well. Only you can say what is
  « bad enough » to wake you.
- Proposal (A). Every number per shop, Monday to Sunday (Algiers time), compared with the average of the 4 weeks before:
  1. **Confirmation rate** = orders confirmed (Confirmée or Sans stock) ÷ orders received, minus duplicates and fake ones,
     counted by the day the order came. Alarm: 10 points below its 4-week average.
  2. **Delivery rate** = delivered (and exchanged) ÷ (delivered + returned), counted by the day the parcel finished.
     Alarm: 8 points below.
  3. **Return rate** = returned ÷ parcels that finished that week. Alarm: 8 points above.
  4. **Order → confirmation time** = median minutes from the order to its first « Confirmée », orders received 08:00–20:00.
     Alarm: 50 % slower.
  5. **API speed (p95)** = 95 % of the server's ordinary actions answer in less than this, per day. Target 200 ms; alarm:
     above 500 ms two days in a row.
  6. **Error rate** = server errors (5xx) ÷ all requests, per day. Alarm: above 1 %.
  7. **Courier sync delay** = the longest time since a company's last good sync. Alarm: more than 60 minutes (that is
     also P0-07's live alert).
  8. **Failed jobs** = background jobs that failed, per day. Alarm: more than 20, or one job failing 3 times in a row.
- Options: A) as proposed (recommended)  B) your own numbers (write them in the answer)
- Answer: A — as proposed: the 8 numbers counted per shop, Monday–Sunday, against the 4 weeks before, with the proposed alarms. 2 Dec 2026 09:02 (the owner on the Development Pilotix page)

### D18 — Red alerts on WhatsApp: the template only you can create
- Status: closed
- Holds: P0-07b
- Why it needs you: Pilotix already e-mails you (and the control room's managers) every red alert within 10 minutes
  (`docs/alerts.md`). WhatsApp can only start a conversation with a message template that Meta has approved, made in your
  Meta Business account (the same place as the « J'ai payé » template).
- Options: A) you create a « Utility » template named `alerte_pilotix`, French, body « Pilotix : {{1}} alerte(s) rouge(s)
  — {{2}}. Ouvrez le Doctor. », and say « done » here; then P0-07b sends red alerts on WhatsApp too (recommended)
  B) e-mail is enough for now
- Answer: A — the owner creates the « alerte_pilotix » WhatsApp template in Meta; P0-07b sends red alerts on WhatsApp once it is approved. 2 Dec 2026 09:02 (the owner on the Development Pilotix page)

### D19 — Livraison › Stop desks: the « Importer » button for 5 more companies
- Status: closed
- Holds: — (nothing waits; found by C-09)
- Why it needs you: Pilotix's server can import the list of stop desks (bureaux) from 8 companies' APIs (ZR, Yalidine,
  NOEST, Zimou, Elogistia, E-COM, MDM, Near), but the page Livraison › a company › Stop desks shows « Importer » only for
  ZR, Yalidine and NOEST (`apps/web/src/pages/livraison/forms.tsx:673`). For the other 5, shops type their bureaux by hand.
  Showing the button changes what merchants see, so it is your choice.
- Options: A) show « Importer » for the 8 (the page reads `DESK_COURIER_KINDS`; one small change; the 5 imports were
  never used by a real shop, so check each once with a shop that uses that company) (recommended)  B) keep 3
- Answer: A — « Importer » stop desks for the 8 companies whose API lists them. 2 Dec 2026 09:02 (the owner on the Development Pilotix page)

### D20 — The order form's « stock » left: counting the « sans stock » orders too
- Status: closed
- Holds: — (nothing waits; found by C-07, `docs/duplication.md` §4)
- Why it needs you: when an agent makes or edits an order, the product list shows how much is left (stock − what
  confirmed orders promise, `orders.formData`). That count leaves out the orders waiting in « Sans stock », while
  Produits & stock, the stock alerts, the landing pages, Meta's catalogue and Dellal count them. So the form can show
  « 3 left » where Produits shows « 0 ». Changing it lowers the number agents see, so it is your choice.
- Options: A) the form counts like everywhere else (the shared `RESERVED`, active depots), one change with a test
  (recommended: the agent stops selling stock already promised)  B) keep it as it is
- Answer: A — the order form counts reserved stock like everywhere else (RESERVED, active depots). 2 Dec 2026 09:02 (the owner on the Development Pilotix page)

### D21 — The plan simulator and Paie count an upsell differently (money)
- Status: closed (replaced by D23, answered A on 2 Dec 2026)
- Holds: — (nothing waits; found by C-08, `docs/duplication.md` §5)
- Why it needs you: when you build a payment plan, the simulator shows what an agent will earn; Paie computes what is
  really paid. For two kinds of upsell they disagree. **What is paid today is Paie's way.** Examples:
  - « QTY » upsell, plan 2.5 % of a 4 590 DA product, 3 extra articles: Paie 115 × 3 = **345 DA**; simulator
    round(114.75 × 3) = **344 DA** (Paie rounds each article, the simulator rounds the total).
  - « Pourcentage » upsell 3 % of a 4 590 DA product, 2 extra articles: Paie 138 × 2 = **276 DA** (each extra article);
    simulator **138 DA** (once per upsell).
- Options: A) the simulator shows Paie's way (nothing paid changes; only the simulator's numbers) (recommended)
  B) Paie follows the simulator (agents are paid less for these upsells from the next period)  C) keep both
- Answer: A — the simulator shows Paie's way; nothing paid changes. 2 Dec 2026 09:02 (the owner on the Development Pilotix page)

### D22 — Dépôt agents and the management plans
- Status: closed (replaced by D24, answered A on 2 Dec 2026)
- Holds: — (nothing waits; found by P0-03 / C-08)
- Why it needs you: Paie pays dépôt agents (each order they prepare). But the management plans (Management › Plans de
  paiement, bonus rules) can only be given to a confirmation, suivi or manager agent: a dépôt-only agent is refused
  (« Choisissez un agent actif de votre équipe ») in `managementplans.ts:110`, `bonusrules.ts:15`, `planledger.ts:226`,
  although the plan form already has a « dépôt » task.
- Options: A) dépôt agents can get a management plan and bonus rules like the others (one change with a test)
  B) keep them out (their pay stays in Paie only) (recommended until a shop asks: nothing is broken today)
- Answer: A — dépôt agents can get a management plan and bonus rules like the others. 2 Dec 2026 09:02 (the owner on the Development Pilotix page)

### D23 — D21 asked again, corrected: two pay systems count an upsell differently (money)
- Status: closed
- Holds: D21-a
- Why it needs you again: D21 said the plan simulator only shows numbers. **That was wrong** (found 2 Dec 2026 before
  changing anything): the same function also computes the real amounts of the **management plans** (Management › Plans de
  paiement: an agency's bill to a seller, and an agent's management-plan pay, `core/modules/planledger.ts:74`). Paie
  (`core/modules/pay.ts`, Caisse › Paie: a shop's own agents) is a second system. For two upsell kinds they disagree, so
  making one follow the other changes **real money** on one side:
  - « QTY », 2.5 % of a 4 590 DA product, 3 extra articles: Paie **345 DA**; management plans **344 DA** (1 DA).
  - « Pourcentage » 3 % of a 4 590 DA product, 2 extra articles: Paie **276 DA** (each extra article); management plans
    **138 DA** (once per upsell).
  Nothing has been changed: both still pay as before.
- Options: A) keep both as they are (two systems, two rules; the screens say which) (recommended: no amount changes)
  B) management plans follow Paie (agencies' bills and management-plan pay go up for these upsells, from the next period)
  C) Paie follows management plans (shop agents are paid less for these upsells, from the next period)
- Answer: A — keep both as they are (two systems, two rules; the screens say which); no amount changes. 2 Dec 2026 09:30 (the owner on the Development Pilotix page)

### D24 — D22 asked again, corrected: dépôt agents are already paid (nothing is broken)
- Status: closed
- Holds: D22-a
- Why it needs you again: D22 said dépôt agents could not get a management plan « although Paie pays them ». Checked
  before changing anything (2 Dec 2026): the management plans for agents (Management › Plans de paiement › an agent) are
  paid only by an **agency's** payroll, for its agents' confirmation and suivi work in its sellers' shops. Agency agents
  never prepare parcels: a shop's own dépôt agents are paid by **Paie** (Caisse › Paie, a « Dépôt » plan per prepared
  order), which already works. Doing D22 A would only let a plan be given that always pays 0.
- Options: A) no change: dépôt agents stay paid by Paie; the plan form says so (recommended)  B) build dépôt work into
  the agencies' payroll (only useful if an agency will prepare parcels for its sellers one day)
- Answer: A — no change: dépôt agents stay paid by Paie; the plan form says so. 2 Dec 2026 09:30 (the owner on the Development Pilotix page)


### D25 — The restore rehearsal on the real night copy (P0-06b): who runs it
- Status: closed
- Holds: P0-06b
- Why it needs you: P0-06b restores the **real** night copy (customers' names and phones) on the PC. The autopilot is
  never allowed to touch production data, even a copy on the PC, so it cannot run this step alone.
- In simple words: we built and tested the « bring back the database » tool on made-up data (7 seconds, nothing lost).
  To know how long a real disaster would take, it must be tried once on last night's real copy, on your PC only, then
  deleted. Only you can let real customer data be opened.
- Options: A) you open a Claude chat on the PC and say « run P0-06b »: it runs the one command, writes only the times
  and counts (no names) into `docs/recovery.md`, then deletes the copy (recommended)  B) you run
  `bash scripts/restore-rehearsal.sh <newest file in C:\Users\alaed\pilotix-backups>` yourself and paste the report's
  last lines  C) skip it until S-07a (the 15-minute copies) and rehearse then
- Answer: A — you open a Claude chat on the PC and say « run P0-06b »: it runs the one command, writes only the times and counts (no names) into `docs/recovery.md`, then deletes the copy. 2 Dec 2026 20:17 (the owner on the Development Pilotix page)

### D26 — Turn on the 5-minute database copies (S-07a2): may it go on `main`?
- Status: closed
- Holds: S-07a2, S-07a3
- Why it needs you: putting it live restarts PostgreSQL once (a few seconds, at the night deploy), and it only starts
  sending once you put the 4 `BACKUP_…` lines (bucket, key id, key, passphrase) into the server's `deploy/.env`.
- In simple words: today, if the server dies, we can lose up to a whole day of orders (the copy is made once a night).
  This change makes the server send its « change notebook » to Backblaze every minute, so we lose at most ~6 minutes and
  can go back to any minute of the last 7 days. It is ready and tested on made-up data (branch `preview/ap-S-07a2`).
  Two things only you can do: say yes to a few-second database restart at a night deploy, and put the 4 Backblaze lines
  (the same bucket and passphrase as Sauvegardes › Copie hors du serveur; the key must be allowed to delete old files) on
  the server. Until the 4 lines are there it does nothing but the one restart.
- Options: A) yes — the autopilot puts it on `main`, it goes on the Deploy page for your « Déployer cette nuit »; then
  you add the 4 lines to `deploy/.env` and run `sudo bash /opt/pilotix/deploy/install.sh` once at night (recommended)
  B) yes, but wait for S-07a3 (the Doctor's red light when the copies stop) and go live together  C) not now
- Answer: A — yes — the autopilot puts it on `main`, it goes on the Deploy page for your « Déployer cette nuit »; then you add the 4 lines to `deploy/.env` and run `sudo bash /opt/pilotix/deploy/install.sh` once at night. 2 Dec 2026 20:17 (the owner on the Development Pilotix page)

### D27 — Try the « bring back to a chosen minute » on the server's real copies (S-07a4): who runs it
- Status: closed
- Holds: S-07a4
- Why it needs you: it opens the **real** copies sent to Backblaze (customers' names and phones). The autopilot never
  touches production data, even a copy on the PC, and the copies exist only after you added the 4 `BACKUP_…` lines (D26).
- In simple words: the Doctor now turns red if the server stops sending its « change notebook » (S-07a3, on the Deploy
  page). To be sure we can really bring the shop back to any minute, it must be tried once on the real copies, on your
  PC only, then deleted — like the night-copy test of D25. Only you can let real customer data be opened.
- Options: A) once the 4 lines are on the server and one night has passed, you open a Claude chat on the PC and say
  « run S-07a4 »: it downloads the last full copy and the change notebook from Backblaze, brings the database back to
  a chosen minute, writes only the times and counts (no names) into `docs/recovery.md`, then deletes everything
  (recommended)  B) skip it: trust the test on made-up data (`scripts/wal-ship-test.sh`)
- Answer: A — once the 4 lines are on the server and one night has passed, you open a Claude chat on the PC and say « run S-07a4 »: it downloads the last full copy and the change notebook from Backblaze, brings the database back to a chosen minute, writes only the times and counts (no names) into `docs/recovery.md`, then deletes everything. 4 Dec 2026 10:34 (the owner on the Development Pilotix page)

### D28 — Phone app: send its own errors to the Doctor (S-15e4): may it go on `main`?
- Status: closed
- Holds: S-15e4
- Why it needs you: the change touches `mobile/`, and a push to `main` that changes `mobile/` publishes a new app to
  every phone (CLAUDE.md: ask the owner first). Ready and reviewed on branch `preview/ap-S-15e4` (commit 5387ec0c6).
- In simple words: today, when the phone app itself breaks (its « Connexion à Pilotix… » screen, its « no internet »
  screen, or a crash of the app), nobody sees it. With this change the app keeps these errors (only the kind of error
  and where in the app's code, never a customer's name or phone) and gives them to Pilotix once you are signed in, so
  they show in Centre de contrôle › Doctor as « App · … ». Only you can decide when a new app goes to the phones.
- Options: A) yes — the autopilot puts it on `main` tonight after 22:00 Algiers time (the new app goes to the phones,
  the site part goes on the Deploy page for your « Déployer cette nuit ») (recommended)  B) not now: keep it on its
  branch
- Answer: A — yes — the autopilot puts it on `main` tonight after 22:00 Algiers time (the new app goes to the phones, the site part goes on the Deploy page for your « Déployer cette nuit »). 4 Dec 2026 10:34 (the owner on the Development Pilotix page)
  → 11 Dec 2026 (autopilot): the autopilot is never allowed to push a change to `mobile/` (its own fixed rules), so it
  cannot do A itself. S-15e4 stays `held` on its branch; the question of who pushes it is **D29**.

### D29 — Phone app errors (S-15e4): who puts the branch on `main`
- Status: closed
- Holds: S-15e4
- Why it needs you: you said yes (D28 A), but the autopilot's fixed rules forbid it from ever pushing `mobile/` (a push
  there sends a new app to every phone), so a person must start that push.
- In simple words: the change is ready (branch `preview/ap-S-15e4`, reviewed). Only the push is missing, and the robot
  is not allowed to send a new app to the phones. After 22:00 Algiers time, open a Claude chat on the PC and say
  « push S-15e4 »: it rebases the branch on `main`, reruns the checks, pushes it, and puts the site part on your Deploy
  page.
- Options: A) you open a Claude chat after 22:00 and say « push S-15e4 » (recommended)  B) not now: keep it on its branch
- Answer: pushed now (the owner in chat, 12 Dec 2026 14:40: « Now »), by a cloud chat after rebasing and rerunning the checks.

### D30 — Too many orders from one address: answer « 429 » or keep the same silent answer?
- Status: closed
- Holds: S-04b
- Why it needs you: the plan (S-04) says « above the limit → 429 », but today the landing pages answer a flood with the
  usual « merci » and save nothing, on purpose, so a fraudster cannot tell he was stopped. Only you choose what a
  blocked visitor sees.
- In simple words: when one address (or one phone number) sends too many orders in 10 minutes, Pilotix already stops
  saving them. The question is what that visitor sees. A) the same « merci » as always (a fraudster learns nothing; a
  real customer who somehow reached the limit also thinks it worked). B) an error « trop de commandes, réessayez plus
  tard » (honest, but a fraudster learns the limit and stays just under it). Nothing changes for normal customers
  either way: the limit (30 orders in 10 minutes from one address) is far above what a real customer sends.
- Options: A) keep the same silent answer, nothing saved (recommended)  B) answer 429 with « réessayez plus tard »
- Answer: A — keep the same silent answer, nothing saved. 13 Dec 2026 10:22 (the owner on the Development Pilotix page)

### D31 — Add one rate-limit rule in Cloudflare (S-04f)
- Status: closed
- Holds: —
- Why it needs you: only you have access to Cloudflare; the autopilot has none.
- In simple words: Pilotix itself already refuses too many orders from one address (S-04a…S-04e). This rule makes
  Cloudflare stop a real flood (a robot sending orders non-stop) **before** it reaches the server, so the server does not
  even spend work on it. It only touches the order form, its « code » and « WhatsApp offers » buttons and the website's booking, never the
  app. The number is so high (30 of these in 10 seconds from one address, all together) that no customer, and no
  group of customers sharing one mobile address, ever reaches it: Pilotix's own limits (30 orders, 20 codes, 30 offers,
  12 bookings in 10 **minutes**) refuse such a visitor long before, silently, as today. Only a robot above the rule sees
  Cloudflare's own « blocked » page instead of the usual « merci »: this does not change D30, which is about what a
  visitor below the rule sees.
- The rule, exactly (Cloudflare › pilotix.online › Security › WAF › **Rate limiting rules** › Create rule):
  - Rule name: `Pilotix order form flood`
  - « Edit expression », paste:
    ```
    (http.request.uri.path wildcard "/api/lp/*/order") or (http.request.uri.path wildcard "/api/s/*/lp/*/order")
    or (http.request.uri.path wildcard "/api/lp/*/code") or (http.request.uri.path wildcard "/api/s/*/lp/*/code")
    or (http.request.uri.path wildcard "/api/lp/*/optin") or (http.request.uri.path wildcard "/api/s/*/lp/*/optin")
    or (http.request.uri.path eq "/api/site/book") or (http.request.uri.path wildcard "/api/s/*/site/book")
    ```
  - With the same characteristics: **IP**
  - When rate exceeds: **30** requests, period **10 seconds**
  - Then take action: **Block**, for **10 seconds** (the free plan's values; on a paid plan keep 10 seconds anyway)
  - Deploy.
  - If Cloudflare refuses `wildcard` on your plan, paste instead the shorter one (it can also count a page or a picture whose name
    contains « order »: harmless at this number, a real page never asks that many in 10 seconds):
    `(http.request.uri.path contains "/lp/" and http.request.uri.path contains "/order") or http.request.uri.path contains "/site/book"`
- Covers `pilotix.online` and `go.pilotix.online` (both go through Cloudflare). It does not cover `direct.pilotix.online`
  (the backup door) nor a shop's own domain without Cloudflare: there Pilotix's own limits do the work alone.
- Not in the rule on purpose: the abandoned-form and « page seen » counters (sent often by real pages), the pictures
  (a page with many photos asks many at once), the webhooks (incl. orders sent by stores, `hooks/orders`) (couriers and
  Meta send a lot from few addresses), logins, sign-up and codes (Pilotix counts them, with the robot check),
  « reorder » links and short links (`reorder/…`, `r/…`), the phones' « notification received » (`push/ack`):
  Pilotix's own limits cover them.
- To check after: send nothing special; in Cloudflare › Security › Events, the rule should show **no** blocked request
  on a normal day. If it ever blocks a real customer, delete the rule (it changes nothing in Pilotix).
- Options: A) add the rule as written (recommended)  B) not now: Pilotix's own limits are enough for today
- Answer: A — add the rule as written. 13 Dec 2026 10:22 (the owner on the Development Pilotix page)

### D32 — Phone app trap alarm (P1-01b): who puts the branch on `main`
- Status: closed
- Holds: P1-01b
- Why it needs you: the change touches `mobile/`, and a push to `main` that changes `mobile/` sends a new app to every
  phone; the autopilot is never allowed to push `mobile/` (as in D29). Ready and reviewed on branch
  `preview/ap-P1-01b` (commit a191f0405).
- In simple words: the site and the Chrome extension already carry a fake key that sets off an alarm in Doctor when
  someone takes them apart (P1-01). This adds the same kind of fake key to the phone app. Nothing changes for the
  agents: no screen, no button, the app works the same. It only sends a new app to the phones, and only you decide
  when that happens. After 22:00 Algiers time, open a Claude chat on the PC and say « push P1-01b »: it rebases the
  branch on `main`, reruns the checks and pushes it (nothing goes on the Deploy page: the server part is already live
  with P1-01).
- Options: A) you open a Claude chat after 22:00 and say « push P1-01b » (recommended)  B) not now: keep it on its branch
- Answer: A — you open a Claude chat after 22:00 and say « push P1-01b ». 14 Dec 2026 10:24 (the owner on the Development Pilotix page)

### D33 — Zod 4 upgrade (P1-06b2): the safety-net test cannot pass word for word
- Status: closed
- Holds: P1-06b2
- Why it needs you: the ledger says `zodbehavior.test.ts` must pass **unchanged**, and the autopilot never changes a
  test to make it pass; but with zod 4 that test cannot pass unchanged, whatever Pilotix's own code does.
- What was found (14 Dec 2026, zod 4.6.7 = newest, 63 days old):
  - The fix is only in zod 4's new code. A list of 200,000 wrong items: 3.25.76 → 200,001 errors; zod 4.6.7's old
    `zod/v3` part → 200,001 errors too (not fixed, so « keep the old code inside the new package » does not help);
    zod 4.6.7 → 1 error in 2 ms.
  - Three lines of the test build their check straight with `z.…` (not through Pilotix): `z.record(z.enum([…]), …)`
    (zod 4 then wants every key: `{ a: 1 }` refused), `z.string().uuid()` (zod 4 refuses the « version 0 » id the test
    accepts) and `z.literal(true, { errorMap })` (zod 4 ignores `errorMap`, the text becomes « Invalid input »). The
    other lines (the 23 texts read through `dispatch`, defaults, unknown keys, e-mails) can be kept with a global
    error map.
- In simple words: Zod is the part of Pilotix that checks what a screen sends before saving it. Its new version
  closes the security hole of P1-06, but it changes the names of three of its own tools. The test that guards
  « nothing changes for merchants » calls those three tools by their old names, so it cannot stay word for word.
  With A, the test keeps every input and every expected answer exactly as today; only those three lines call Pilotix's
  own small helpers (built on zod 4) instead of the old names — the same helpers every Pilotix screen will use, so the
  test still proves merchants see no change. With B, the upgrade waits and the hole stays as it is today (held to a
  fixed size by Pilotix's own limits, P1-06b1).
- Options: A) the three lines build their check with Pilotix's own helpers (same inputs, same answers); every other
  line stays word for word; the reviewer checks that no expected answer moved (recommended)  B) keep zod 3 for now:
  the upgrade waits
- Answer: A — the three lines build their check with Pilotix's own helpers (same inputs, same answers); every other line stays word for word; the reviewer checks that no expected answer moved. 15 Dec 2026 08:43 (the owner on the Development Pilotix page)

### D34 — How long the phone app stays logged in (P1-07c)
- Status: closed
- Holds: P1-07c
- Why it needs you: how long a login lasts is a choice between comfort for the agents and safety; only you can choose.
- What was found (14 Dec 2026, `docs/security-quickwins.md` §1): a login in a browser lasts 12 h; in the phone app it
  lasts 30 days. The server decides « phone » only from the word `PilotixApp` in the browser's name (User-Agent), which
  anyone can type, so a browser can ask for 30 days too. And a phone login never ends for being unused: a phone left in
  a drawer (or a copied login) still works until the 30 days end, unless the person presses « Se déconnecter » or
  changes the password.
- In simple words: today an agent logs in on the phone once and stays in for 30 days, even if they stop using it. If
  someone copies that login, it works for up to 30 days. With A, the agents notice nothing (each day they use the app
  the 30 days start again), but a phone not opened for 7 days must log in again, and a computer can no longer get
  30 days by pretending to be the phone. With B, nothing changes. With C, everyone logs in again every 12 hours, the
  phone too.
- Options: A) phone: 30 days that start again at each use, logged out after 7 days unused; only a real phone-app login
  gets it (recommended)  B) keep it as today  C) the phone like a browser: 12 h
- Answer: A — phone: 30 days that start again at each use, logged out after 7 days unused; only a real phone-app login gets it. 15 Dec 2026 08:43 (the owner on the Development Pilotix page)

### D35 — Install Node 22 on this PC for the autopilot (P3-04b)
- Status: closed
- Holds: P3-04b
- Why it needs you: installing a program on your PC is your choice; the autopilot never downloads or installs programs by itself.
- What was found (15 Dec 2026): Pilotix now says Node 22 in one place (`.nvmrc`), and CI and the server use Node 22.
  This PC runs Node 26, so a check that passes here may not pass the same way on the server (`docs/issues.md` M8).
- In simple words: Node is the engine that runs Pilotix. The server and the robot checks use version 22; your PC has
  version 26. With A, you install version 22 next to 26 (a small free tool, nvm-windows, lets the PC switch: one
  command `nvm install 22` then `nvm use 22`), so what the autopilot tests on the PC is exactly what goes live. With B,
  nothing changes: the PC keeps 26, and CI (Node 22) stays the real check before anything goes live.
- Options: A) install Node 22 on the PC with nvm-windows and switch to it (recommended)  B) keep Node 26 on the PC;
  CI stays the check on Node 22
- Answer: A — install Node 22 on the PC with nvm-windows and switch to it. 16 Dec 2026 14:03 (the owner on the Development Pilotix page)

### D36 — Zod 4 upgrade (P1-06b2): two more lines of the safety-net test must write their key type
- Status: closed
- Holds: P1-06b2
- Why it needs you: your D33 answer says every line other than three stays word for word; two more lines cannot,
  for the build only.
- What was found (15 Dec 2026): `z.record(z.string())` and `z.record(z.unknown())` (written with one part) still work
  in zod 4.6.7 when Pilotix runs (zod adds the key type `z.string()` by itself), and the test passes with them; but
  TypeScript now refuses to build them, so the build stops. The only change: write that key type,
  `z.record(z.string(), z.string())` and `z.record(z.string(), z.unknown())` — same inputs, same expected answers, what
  zod does by itself. The rest of the upgrade is ready on branch `preview/ap-P1-06b2` (not on `main`): every old
  refusal text kept by one error map, and the four other zod 4 changes found by the tests turned back to what Pilotix
  does today (a missing field of a landing-page form was refused; « save only what changed » filled the fields not sent
  with their defaults; times without seconds were refused; a key outside a list was reported differently).
- In simple words: the test that guards « nothing changes for merchants » has two lines the new version of the tool
  can still run but can no longer build, because they leave out one word that the tool used to add by itself. With A,
  those two lines write that word; what they send and what they expect stay exactly the same, and the reviewer checks
  it. With B, the upgrade waits and the security hole of P1-06 stays as today (held to a fixed size).
- Options: A) the two lines write the key type `z.string()` (same inputs, same answers) (recommended)  B) keep zod 3
  for now: the upgrade waits
- Answer: A — the two lines write the key type `z.string()` (same inputs, same answers). 16 Dec 2026 14:03 (the owner on the Development Pilotix page)

### D37 — How the server knows it is really the phone app (P1-07c2)
- Status: closed
- Holds: P1-07c2
- Why it needs you: a real proof is a change in the phone app (`mobile/`), published to every phone; only you can say
  yes to that, and option A needs a Google Play Console setting on your account.
- What was found (15 Dec 2026, P1-07c): your D34 answer A is in place for the time a phone stays logged in (7 days that
  start again at each use). The last part, « only a real phone-app login gets it », cannot be done from the server
  alone: the server knows the app only by the word `PilotixApp` in its browser name (User-Agent), and anybody can type
  that word in a computer's browser. A computer that does so gets the phone's 7 days renewed at each use instead of 12 h.
- In simple words: the server today believes « I am the Pilotix app » on the word alone. To be sure, the app itself has
  to show a proof. With A, Google checks for us that it is our app from the Play Store on a real phone (needs a setting
  in your Google Play Console, and a new version of the app). With B, the app makes its own secret key on the phone the
  first time it opens and signs each login with it (no Google setting, but a copied phone could still pass). With C,
  nothing changes: a person who types the word can stay logged in longer on a computer, as today.
- Options: A) Google Play Integrity: the app asks Google for a proof at login, the server checks it (recommended)
  B) a key made inside the phone at first start, shown at each login  C) keep the word in the browser name
- Answer: A — Google Play Integrity: the app asks Google for a proof at login, the server checks it. 16 Dec 2026 14:03 (the owner on the Development Pilotix page)

### D38 — Zod 4 upgrade (P1-06b2): five tiny differences that zod 4 cannot keep
- Status: closed
- Holds: P1-06b2
- Why it needs you: the rule is « merchants see no change »; the upgrade is ready and approved by the reviewer, but
  five small differences remain that no Pilotix code can turn back while using zod 4 (or only with a much larger change).
- What was found (16 Dec 2026, branch `preview/ap-P1-06b2`, df6a332dd, zod 4.6.7): the reviewer (Sonnet) compared old
  and new on ≈ 1,170 checks and ≈ 350,000 inputs. Fixed in round 1: two fields that became required again optional,
  and the old texts for lists, records, tuples and choices (pinned by `test/zodtexts3.test.ts`). Left:
  - A) a refused list value lists its choices in another order when some look like numbers (« '7' | '30' | 'today' »
    instead of « 'today' | … | '7' | '30' ») — only in a refusal text;
  - B) a few refusals inside a choice name the outer field (« calendar (Invalid input) » instead of « calendar.weekday
    (Expected integer, received float) ») — only reachable by the API, not from the screens;
  - C) text length is counted in characters, not in computer units: one emoji « 🙂 » is now 1 character, so a name of a
    single emoji is refused where « at least 2 » is asked, and emojis take less room under a limit;
  - D) whole numbers of 9,007,199,254,740,992 and more, and « infinity », are refused — not reachable from the screens;
  - E) a web address with spaces before or after is saved without them.
  Checks: typecheck OK, build OK, core tests all pass (without `spybrowser.test.js`, hangs on this PC),
  `scripts/staging-local.sh` STAGING OK.
- In simple words: Zod is the part of Pilotix that checks what a screen sends. Its new version closes the security
  hole of P1-06. Almost everything is kept exactly as today, but five tiny things change and cannot be turned back:
  mostly the wording of rare error messages, a name made of a single emoji, and impossible giant numbers. A merchant
  using the screens normally will not notice any of them. With A, the upgrade goes to main as it is (these five written
  in `docs/advisories.md`). With B, the upgrade waits and the hole stays as today (held to a fixed size, P1-06b1).
- Options: A) accept these five differences; the upgrade goes ahead (recommended)  B) keep zod 3 for now: the upgrade waits
- Answer: A — accept these five differences; the upgrade goes ahead. 19 Dec 2026 11:31 (the owner on the Development Pilotix page)

### D39 — Phone app Play Integrity proof (P1-07c2b): who puts the branch on `main`
- Status: closed
- Holds: P1-07c2b
- Why it needs you: the change touches `mobile/`, and a push to `main` that changes `mobile/` sends a new app to every
  phone; the autopilot never pushes `mobile/` (as in D32). Ready and reviewed on branch `preview/ap-P1-07c2b`
  (commit 75d19022e): `PlayIntegrityPlugin.java` (`ready`, `proof({ nonce })`, Google's
  `com.google.android.play:integrity` 1.6.0; 1.7.0 came out today, too new), its test
  `core/src/test/appintegrity-app.test.ts`. Checks: typecheck OK, build OK, core 2150 pass, 1 skipped, 0 fail (without
  `spybrowser.test.js`), the Android app built on GitHub (« Pilotix app » run green on the branch). Reviewed by Sonnet:
  approved round 1.
- In simple words: the server can already check that a login really comes from the Pilotix app on a real phone (it is
  off for now). This adds the app's half: the app asks Google for a proof and gives it to the login. Nothing changes for
  the agents: no screen, no button. It only sends a new app to the phones, and only you decide when. After that, two
  steps that are yours too: in the Play Console › App integrity, link the Google Cloud project of the Firebase key
  (project number 1058405044820) and give its service account the Play Integrity permission; then the server goes to
  `PLAY_INTEGRITY_MODE=watch` (it only writes what it sees) and `required` once the new app passes. Note: the app
  installed from the GitHub download page is not « from the Play Store » for Google, so it would not pass `required`;
  `watch` shows this first.
- Options: A) after 22:00, open a Claude chat on the PC and say « push P1-07c2b »: it rebases the branch on `main`,
  reruns the checks and pushes it (recommended)  B) not now: keep it on its branch
- Answer: A — after 22:00, open a Claude chat on the PC and say « push P1-07c2b »: it rebases the branch on `main`, reruns the checks and pushes it. 19 Dec 2026 11:31 (the owner on the Development Pilotix page)

### D40 — Node 22 on this PC (P3-04b): the install is yours to run
- Status: closed
- Holds: P3-04b
- Why it needs you: your D35 answer is A (install Node 22 with nvm-windows), but the autopilot never downloads or
  installs a program by itself, even with a yes written in this file; it must be you, at the PC.
- What was found (16 Dec 2026): this PC still runs Node 26.13.1; nvm-windows is not installed; `winget` is (v1.30).
- In simple words: Node is the engine that runs Pilotix. Your yes for version 22 is noted, but putting a program on
  your PC is something only you do. With A, you open PowerShell once and paste three lines:
  `winget install CoreyButler.NVMforWindows`, then (in a new window) `nvm install 22` and `nvm use 22`; the next run
  sees Node 22, writes `node -v` in its report and closes P3-04b. With B, nothing changes: the PC keeps 26 and CI
  (Node 22) stays the real check before anything goes live.
- Options: A) you run the three lines above, then answer « done » (recommended)  B) keep Node 26 on the PC; CI stays
  the check on Node 22
- Answer: A — you run the three lines above, then answer « done ». 19 Dec 2026 11:31 (the owner on the Development Pilotix page)

### D41 — Cheaper model for Dellal (R-13): real conversations and an Amazon account are yours to give
- Status: closed
- Holds: R-13
- Why it needs you: the measure needs 200 real past Dellal conversations (customer data: the autopilot works only on
  made-up data, AGENTS.md §3.1) and an Amazon Bedrock account to reach Ergo (a new outside service, paid by you:
  AGENTS.md §3.9; the autopilot never creates an account). The 40 answers « read blind » are yours too.
- What was found (16 Dec 2026): Dellal answers with `claude-sonnet-5-5` and can already be set per shop to
  `claude-haiku-5-5` or `claude-opus-5-5` (`dellal.ts › DELLAL_MODELS`); photos are read by `claude-haiku-5-5`
  (`dellalphotos.ts`). Ergo would be a fourth, outside company, text only.
- In simple words: to know whether a cheaper AI can sell as well as Dellal does today, we must replay real past chats
  through both and compare. Those chats belong to your customers, and Ergo is sold by Amazon on an account you would
  open and pay. With A, the autopilot builds the measuring tool now on made-up chats (names, phones and addresses
  replaced, scoring rules, cost and time, `docs/dellal-models.md`), nothing sent anywhere; then, when you have opened
  the Amazon Bedrock access, you open your own Claude chat on the PC and say « run R-13 »: it takes 200 chats, makes up
  every name, phone and address before anything leaves Pilotix, runs both, and gives you the 40 answers to read
  without knowing which AI wrote them. Nothing changes for merchants; any change of model is another question later.
  With B, nothing is built: Dellal stays on today's model, and Haiku (already a choice per shop) stays the cheaper one.
  With C, the same as A but compared with Haiku instead of Ergo: no Amazon account, no new company.
- Options: A) build the tool now on made-up chats; you open Bedrock and run the real measure in your own chat
  (recommended)  B) drop R-13 for now  C) as A, but measure Haiku (already in Pilotix) instead of Ergo
- Answer: A — build the tool now on made-up chats; you open Bedrock and run the real measure in your own chat. 19 Dec 2026 11:31 (the owner on the Development Pilotix page)

### D42 — The plan has stopped: every task left waits for « Phase 1 done »
- Status: closed
- Holds: S-12, S-11, S-14, P2-01, P2-04, P2-05, P2-06, R-06, R-11 (and every task after them)
- Why it needs you: on 17 Dec 2026 no task in the ledger can start. Every `todo` row needs « P1 done » (or P1-07,
  P2, P3, P4), and Phase 1 still has three rows that only you can finish: P1-01b (your D32 answer: you say « push
  P1-01b » in your own chat after 22:00 — not done yet), P1-06b2 (D38, no answer yet) and P1-07c2b (D39, no answer
  yet). Changing the plan's order is yours to choose, so the autopilot waits on this one question.
- In simple words: the robot has finished everything it was allowed to do alone. The rest of the plan starts only when
  Phase 1 is closed, and the last three pieces of Phase 1 need you: two answers (D38, D39) and one « push » in your own
  chat (P1-01b, and P1-07c2b if you answer D39 A). With A, you do those, and the robot starts Phase 2 at its next run.
  With B, the robot does not wait: it starts the next tasks now (first S-12, then P2-01, P2-05, P2-06 …), treating
  only those three pieces as still open; nothing of zod or of the phone app is touched by them.
- Options: A) answer D38 and D39 and say « push P1-01b » (and « push P1-07c2b ») in your own chat; Phase 2 starts
  after (recommended)  B) start the next tasks now: « P1 done » means every P1 row done except P1-01b, P1-06b2 and
  P1-07c2b
- Answer: A — answer D38 and D39 and say « push P1-01b » (and « push P1-07c2b ») in your own chat; Phase 2 starts after. 19 Dec 2026 11:31 (the owner on the Development Pilotix page)

### D43 — Dellal's delivery price: say the product's real price (P2-04)
- Status: closed
- Holds: P2-04
- Why it needs you: when a customer asks Dellal « ch7al tawsil ? », Dellal answers with the shop's general delivery
  price for the wilaya (`dellal.ts › deliveryFee`, `clientFee`). The order Dellal then creates uses the real one
  (`orders.ts › customerFee`): a product with its own price grid, or a heavy product (« Surpoids »), can cost more than
  Dellal said. Customers would hear a different (sometimes higher) price than today, so it is your choice.
- Options: A) once the product is known, Dellal says the product's real delivery price (the same as the order); before
  that, the general price « à partir de … » (recommended: no surprise at the door)  B) keep it as it is
- Answer: A — once the product is known, Dellal says the product's real delivery price (the same as the order); before that, the general price « à partir de … »; no surprise at the door. 22 Dec 2026 13:41 (the owner on the Development Pilotix page)

### D44 — The background work in its own box on the live server (S-11e2): may it go on `main`?
- Status: closed
- Holds: S-11e2
- Why it needs you: it changes how the live server runs (`deploy/docker-compose.yml`, `install.sh`, `update.sh`): one more
  box, `worker`, for the background jobs. Ready on the branch `preview/ap-S-11e2`, tested with the real boxes on the PC,
  reviewed by another AI model.
- In simple words: today one program does everything: the agents' screens, and the work behind (parcel statuses every
  5 minutes, reminders, planned posts, received messages). When the work behind is heavy, the screens can slow down. With
  A, the work behind gets its own program on the same server: a heavy job no longer slows the agents. Nobody sees
  anything different. It uses a little more memory, and if that program stops, you get a red alert after 20 minutes
  and the site keeps working. One line on the server brings back today's way. With B, all stays in one program.
- Options: A) yes — the autopilot puts it on `main` and on the Deploy page, for your « Déployer cette nuit »
  (recommended)  B) not now — keep one program
- Answer: A — yes — the autopilot puts it on `main` and on the Deploy page, for your « Déployer cette nuit ». 23 Dec 2026 09:41 (the owner on the Development Pilotix page)

### D45 — The second login code for shops: who must use it?
- Status: closed
- Holds: R-06c
- Why it needs you: it changes how your team and the sellers log in every day.
- In simple words: today a shop opens with the password alone. Soon each person can add a second step if they want: a
  6-digit code shown by an app on their phone (Google Authenticator). Someone who steals the password then cannot enter.
  The question is who will be obliged to use it. With A, nobody is obliged: each person chooses. With B, the people who
  see money and all the customers (administrators and sellers) must turn it on within 30 days after the screens are
  live; the agents choose. With C, everyone must, agents too: safer, but an agent without their phone cannot work until
  an administrator resets their code.
- Options: A) nobody is obliged, each person chooses (recommended to start: we see how it goes, then you can choose B)
  B) administrators and sellers must, 30 days after the screens are live  C) everyone must
- Answer: A — nobody is obliged, each person chooses (to start: we see how it goes, then you can choose B). 23 Dec 2026 09:41 (the owner on the Development Pilotix page)

### D46 — The phone app's key: will you save it in GitHub?
- Status: closed
- Holds: R-11c2
- Why it needs you: only you can open the server and put a secret in GitHub; the autopilot never sees a real key.
- In simple words: the Pilotix app on the phones is signed with a key, like a stamp. Today that stamp is made from another
  key, the one that opens the server for the updates. If one day we change the server's key, the stamp changes too, and
  no new version of the app can reach the phones any more (the app already there keeps working). With A, you save today's stamp apart, once: about 10
  minutes, you copy some ready lines on the server and paste the result in GitHub (docs/secrets.md, part 2.1, « Today's
  app key saved on its own »). Nothing changes on the phones or on the site. With B, nothing changes today, but do this
  before any planned change of the server's key. If that key is ever stolen, it is the opposite: change it at once and do
  not save the stamp, it was stolen too.
- Options: A) yes, I do it, and I write here « done » once the test of step 3 shows the right certificate (recommended)
  B) not now
- Answer: A — yes, I do it, and I write here « done » once the test of step 3 shows the right certificate. 23 Dec 2026 09:41 (the owner on the Development Pilotix page)

### D47 — A new key for the phone app after a theft (R-11f): who puts the branch on `main`?
- Status: closed
- Holds: R-11f
- Why it needs you: this change touches the file that builds the phone app: putting it on `main` publishes an app to the
  phones by itself. Ready on the branch `preview/ap-R-11f`, reviewed by another AI model.
- In simple words: the app on the phones is signed with a key, like a stamp. If someone steals that key, they can make a
  false Pilotix app. Today we could not change the stamp: GitHub refuses any app with another one. This change prepares
  the way out, for that day only. Nothing is stolen today, and the key does not change now. With A, the way is ready in
  advance: the phones see one ordinary « Nouvelle version de l'app », one tap, nothing else. With B, it stays aside, and
  on the day of a theft it must first be brought up to date, so we lose time. On that day (A or B), each person will
  have to remove the old app and install the new one by hand, once.
- Options: A) after 22:00, open a Claude chat on the PC and say « push R-11f »: it rebases the branch on `main`, reruns
  the checks and pushes it (recommended)  B) keep it on its branch until the day it is needed
- Answer: A — after 22:00, open a Claude chat on the PC and say « push R-11f »: it rebases the branch on `main`, reruns the checks and pushes it. 23 Dec 2026 09:41 (the owner on the Development Pilotix page)

### D48 — The report of the old stock and money mistakes: one more check by the second AI?
- Status: closed
- Holds: P2-09a, P2-09b, P2-09
- Why it needs you: a stock or money change needs the yes of another AI model, in 3 tries at most (RUNNER §5). It said no
  3 times, so the autopilot stops and asks you.
- In simple words: the robot built a tool that lists every old mistake in the stock and the money, shop by shop, with a
  correction to choose. It only reads and corrects nothing. The second AI found the lists right, but some advice was wrong,
  and each time it was repaired. Its last objection: for an old versement with no caisse written, the report said « caisse
  not noted », but it means « Caisse principale ». That is repaired on the branch `preview/ap-P2-09a`, but the second AI
  has not looked at it again. With A, it looks once more, and the tool goes on `main` only if it says yes. With B, the tool
  stays aside and the old mistakes stay as they are. Nothing changes for the shops today, A or B.
- Options: A) one more check, then on `main` if the second AI says yes (recommended)  B) leave it aside
- Answer: A — one more check, then on `main` if the second AI says yes. 23 Dec 2026 09:41 (the owner on the Development Pilotix page)

### D49 — May Phase 3 start while the old differences wait?
- Status: closed
- Holds: P3-01 (and every task after it: P3-07, R-07, R-09, R-10, Phase 4, S-06, S-03, S-02…)
- Why it needs you: Phase 3 starts only when Phase 2 is finished, and P2-09 (the old mistakes) will need your choices one by
  one. No other task can start. Changing the plan's order is your choice (as for D42).
- In simple words: the robot has finished the rest of Phase 2. What is left is the list of old mistakes, which needs you
  and can take days. The next phase adds automatic tests that stop a bad change before it reaches the shops; it does not
  need the old mistakes to be corrected first. With A, the robot starts it at its next run and the old mistakes wait
  apart. With B, the robot waits until they are all decided.
- Options: A) start Phase 3 now: « P2 done » means every P2 row done except P2-09, P2-09a and P2-09b (recommended)
  B) wait until P2-09 is finished
- Answer: A — start Phase 3 now: « P2 done » means every P2 row done except P2-09, P2-09a and P2-09b. « Start Phase 3 », 23 Dec 2026 (the owner, in the autopilot’s chat)

### D50 — The report of the old mistakes: only the list, without the advice?
- Status: closed
- Holds: P2-09a, P2-09b, P2-09
- Why it needs you: the second AI looked once more, as you asked (D48), and said no again. So the tool is not on `main`,
  and only you can choose what it becomes.
- In simple words: the robot's tool lists every old mistake in the stock and the money. The second AI says the lists are
  right. It says no because of the advice written beside them (« how to correct »): some advice would take too much money
  out of a caisse, or lose pieces, if you followed it word for word. With A, the robot takes all the advice out: you get
  only the list, with the numbers, and each correction is decided with you later, one by one. With B, the robot repairs the
  advice and asks the second AI again: it can say no again, as it did 4 times. With C, the tool stays aside and the old
  mistakes stay as they are. Nothing changes for the shops today, A, B or C.
- Options: A) only the list, no advice, then one check by the second AI (recommended)  B) repair the advice and check again
  C) leave it aside
- Answer: A — only the list, no advice, then one check by the second AI. 24 Dec 2026 (the owner, in chat)

### D51 — May the next tasks start before Node 22 is on your PC?
- Status: closed
- Holds: S-06, S-03, S-02, R-03, R-04, R-05 (and every task after them)
- Why it needs you: the next tasks start only when Phase 3 is finished. One piece of it is left, P3-04b (Node 22 on this
  PC, your D40 answer), and only you can install it. Changing the plan's order is your choice (as for D42 and D49).
- In simple words: the robot has finished the rest of Phase 3. What is left is a program to install on your PC, three lines
  to paste (see D40). The next tasks make Pilotix faster: the slow searches, the grey boxes while a page loads, the big
  lists. They do not need that program: GitHub already checks everything with the right version before anything goes live.
  With A, the robot starts them at its next run, and you install the program when you want. With B, the robot waits until
  it is installed, and does nothing else until then.
- Options: A) start now: « P3 done » means every P3 row done except P3-04 and P3-04b (recommended)  B) wait until Node 22 is
  on the PC
- Answer: A — start now: « P3 done » means every P3 row done except P3-04 and P3-04b. « Start now », 24 Dec 2026 (the owner, in the autopilot’s chat)

### D52 — How much does Cloudflare answer by itself: will you read one number for us?
- Status: open
- Holds: S-02b2, S-02b, S-02
- Why it needs you: Cloudflare stops the robot's nightly check with its « are you a human? » page (25 Dec 2026: nothing
  measured). The number is on your own Cloudflare page, and only you can open it.
- In simple words: Cloudflare keeps copies of our pictures and files near the customers, so pages open faster and our
  server works less. We want to know how much it really keeps. With A, you open Cloudflare, choose the site pilotix.online,
  then Caching, then Overview, choose the last 7 days, and write here the percentage you see. It takes about two minutes and
  changes nothing. With B, we stop looking for this number: the site works the same, we just do not know if it could do
  better.
- Options: A) read the percentage on Cloudflare › Caching › Overview (last 7 days) and write it here (recommended)
  B) do without this number: S-02b is closed as « not measured »
- Answer:

### D53 — The list of the old mistakes on your real shops: who makes it?
- Status: open
- Holds: P2-09b, P2-09
- Why it needs you: it opens a real night copy (customers' names and phones) on your PC. The autopilot never touches
  production data, even a copy.
- In simple words: the tool is ready and tested on made-up shops. It makes one list per shop of the old mistakes in the
  stock and the money, with the numbers and no advice, as you chose (D50). To see your real mistakes, it must read last
  night's copy, on your PC only. With A, you open a Claude chat on the PC and say one sentence; it makes the lists, puts
  them on your private « À faire » page, then deletes the copy. Nothing is corrected: you decide each correction later, one
  by one. With B, the old mistakes stay as they are and we do not know how many there are.
- Options: A) you open a Claude chat on the PC and say « run P2-09b » (recommended; Docker must be open)
  B) leave the old mistakes aside
- Answer:
