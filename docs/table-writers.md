# Who writes which table

_Written by the code (`packages/core/src/test/tablewriters.ts`, ledger S-13). Do not edit by hand: change the code, then
run `npm test` with `UPDATE_TABLE_WRITERS=1` set and commit this file. `core/src/test/tablewriters.test.ts` fails when it
differs from the code._

## One app, on purpose

Pilotix stays one app (docs/ROADMAP.md, idea 13): one code, one database. The website and the worker are two processes of
that same code. A separate service needs a measured problem and a decision of the owner (AGENTS.md §3.9).

What keeps the parts apart is this list. **A new line in its diff = a file that starts writing a table it did not write
before.** Before accepting it: does the table already have a module that owns its rule (AGENTS.md §5)? Then call that
module instead of writing its table.

## How to read it

- A file without a folder is in `packages/core/src`; `server/` is `apps/server/src`.
- add = INSERT, change = UPDATE, delete = DELETE. `INSERT … ON CONFLICT DO UPDATE` counts as add.
- The file is the one where the write is **written**: a module that calls another one’s function is not listed.
- Not here: the database steps (each runs once), the demo shops and a new shop’s first rows (`seed*.ts`, `seeds/`,
  `demo*.ts`), the tests, `scripts/`, and what the database does by itself (rows deleted with their parent, the triggers
  that keep `platform.logins` and `product_photo_trash`).
- Not seen: SQL words put together from separate texts (`[…].join`), and SQL in small letters when it is `truncate` or
  `copy`, or an `update` whose `set` is in another text. Any other write that cannot be read stops the test.

232 tables written by 150 files: 142 by one file, 90 by several.

## Tables written by several files

| Table | Files | Written by |
|---|--:|---|
| `ad_actions` | 3 | `modules/adslaunch.ts` (add) · `modules/adsmgr.ts` (add, change) · `modules/adstree.ts` (add, change) |
| `ad_audiences` | 2 | `modules/adsmgr.ts` (add) · `modules/social.ts` (change) |
| `ad_campaigns` | 3 | `modules/adslaunch.ts` (add) · `modules/adsmgr.ts` (add, change) · `modules/adstree.ts` (add, change) |
| `ads` | 5 | `modules/adlinks.ts` (add) · `modules/ads.ts` (add) · `modules/adslaunch.ts` (add) · `modules/adsmgr.ts` (add, change) · `modules/adstree.ts` (change) |
| `adsets` | 6 | `modules/adlinks.ts` (change) · `modules/ads.ts` (add, change) · `modules/adslaunch.ts` (add) · `modules/adsmgr.ts` (add, change) · `modules/adstree.ts` (change) · `modules/marketers.ts` (change) |
| `agency_routes` | 2 | `modules/agencies.ts` (add, delete) · `modules/archive.ts` (delete) |
| `auto_log` | 2 | `modules/automations.ts` (add, delete) · `modules/dispatch.ts` (add) |
| `caisses` | 2 | `modules/caisses.ts` (add, change) · `modules/pos.ts` (add) |
| `cash_moves` | 5 | `modules/caisses.ts` (add, change) · `modules/courierpay.ts` (add) · `modules/pay.ts` (add, change) · `modules/pos.ts` (add, change) · `modules/stock.ts` (add) |
| `chat_messages` | 3 | `modules/cash.ts` (add, change) · `modules/orders.ts` (change) · `modules/sheets.ts` (change) |
| `cm_media` | 2 | `modules/adslaunch.ts` (add, change) · `modules/cmplan.ts` (add, change, delete) |
| `cm_planned` | 2 | `modules/cmplan.ts` (add, change, delete) · `modules/cmsocial.ts` (add, change) |
| `cm_posts` | 3 | `modules/cm.ts` (add, change) · `modules/cmplan.ts` (add, change) · `modules/promo.ts` (change) |
| `complaints` | 3 | `modules/agencies.ts` (change) · `modules/sav.ts` (add, change) · `modules/tickets.ts` (change) |
| `conversations` | 5 | `modules/dellal.ts` (add, change) · `modules/orders.ts` (change) · `modules/pilotcases.ts` (delete) · `modules/pilotexam.ts` (delete) · `modules/social.ts` (change) |
| `customers` | 11 | `modules/attacktest.ts` (add) · `modules/campaigns.ts` (change) · `modules/catalog.ts` (add) · `modules/confirmation.ts` (change) · `modules/customers.ts` (add, change) · `modules/landing.ts` (add) · `modules/orders.ts` (add, change) · `modules/pos.ts` (add) · `modules/sharedblacklist.ts` (add, change) · `modules/trust.ts` (change) · `modules/undo.ts` (change) |
| `delivery_companies` | 5 | `modules/boutiquecopy.ts` (add, change) · `modules/caisses.ts` (change) · `modules/courierpay.ts` (change) · `modules/delivery.ts` (add, change, delete) · `platform/sealing.ts` (change) |
| `delivery_fees` | 2 | `modules/boutiquecopy.ts` (add) · `modules/delivery.ts` (add, delete) |
| `dellal_lahja` | 2 | `modules/dellal.ts` (add, change) · `modules/lahja.ts` (add) |
| `dellal_photos` | 2 | `dellal-server.ts` (add, change, delete) · `modules/photoshare.ts` (change) |
| `depot_alerts` | 2 | `modules/depotalerts.ts` (add, change) · `modules/undo.ts` (change) |
| `depot_pick_pool` | 2 | `modules/orders.ts` (add, change) · `modules/picking.ts` (add, delete) |
| `fraud_marks` | 3 | `modules/attacktest.ts` (add) · `modules/landing.ts` (add, change) · `modules/landingquery.ts` (add, change) |
| `inbox` | 2 | `modules/bell.ts` (add, change) · `modules/inbox.ts` (change, delete) |
| `landing_groups` | 3 | `modules/landing.ts` (change) · `modules/landinggroups.ts` (add, change, delete) · `modules/pixels.ts` (change) |
| `landing_hd` | 2 | `modules/adslaunch.ts` (add) · `modules/landing.ts` (add) |
| `landing_images` | 2 | `modules/landing.ts` (add, change) · `modules/metacatalog.ts` (change) |
| `landing_pages` | 3 | `modules/landing.ts` (add, change, delete) · `modules/landingquery.ts` (add) · `modules/pixels.ts` (change) |
| `landing_submits` | 2 | `modules/attacktest.ts` (add) · `modules/landing.ts` (add, change) |
| `lead_forms` | 2 | `modules/adslaunch.ts` (add) · `modules/leads.ts` (add, change) |
| `management_agent_terms` | 2 | `modules/managementplans.ts` (add) · `modules/planledger.ts` (add) |
| `management_billing_terms` | 2 | `modules/agencies.ts` (add, change) · `modules/planledger.ts` (add, change) |
| `management_bonus_assignments` | 2 | `modules/bonusrules.ts` (add, change, delete) · `modules/planledger.ts` (delete) |
| `management_bonus_terms` | 2 | `modules/bonusrules.ts` (add) · `modules/planledger.ts` (add) |
| `management_plan_assignments` | 2 | `modules/managementplans.ts` (add, delete) · `modules/planledger.ts` (delete) |
| `marketer_prices` | 2 | `modules/agencies.ts` (add) · `modules/marketers.ts` (add) |
| `meta_events` | 3 | `modules/landing.ts` (add, change, delete) · `modules/landingquery.ts` (add, change) · `modules/pixels.ts` (change) |
| `notifications` | 5 | `modules/noanswer.ts` (change) · `modules/notify.ts` (add, change) · `modules/orders.ts` (change) · `modules/suivi.ts` (change) · `modules/undo.ts` (change, delete) |
| `order_events` | 10 | `modules/catalog.ts` (delete) · `modules/confirmation.ts` (change) · `modules/delivery.ts` (change) · `modules/nostock.ts` (add) · `modules/notify.ts` (add) · `modules/ordermanagers.ts` (add) · `modules/orders.ts` (add, change, delete) · `modules/sheets.ts` (delete) · `modules/undo.ts` (delete) · `modules/users.ts` (add) |
| `order_items` | 7 | `modules/catalog.ts` (add) · `modules/dellal.ts` (change) · `modules/dispatch.ts` (change) · `modules/orders.ts` (add, change, delete) · `modules/parcels.ts` (change, delete) · `modules/picking.ts` (change) · `modules/sav.ts` (change) |
| `orders` | 29 | `modules/agencies.ts` (change) · `modules/assign.ts` (change) · `modules/attacktest.ts` (add) · `modules/cash.ts` (change) · `modules/catalog.ts` (add, change, delete) · `modules/communelinks.ts` (change) · `modules/confirmation.ts` (change) · `modules/courierfees.ts` (change) · `modules/courierpay.ts` (change) · `modules/delivery.ts` (change) · `modules/dellal.ts` (change) · `modules/depotalerts.ts` (change) · `modules/dispatch.ts` (change) · `modules/landing.ts` (change) · `modules/livreur.ts` (change) · `modules/noanswer.ts` (change) · `modules/nostock.ts` (change) · `modules/ordermanagers.ts` (change) · `modules/orders.ts` (add, change, delete) · `modules/parcels.ts` (change) · `modules/pilot.ts` (change) · `modules/reorder.ts` (change) · `modules/routing.ts` (change) · `modules/sav.ts` (change) · `modules/sheets.ts` (change, delete) · `modules/suivi.ts` (change) · `modules/swapwrite.ts` (change) · `modules/undo.ts` (change) · `modules/users.ts` (change) |
| `pay_away` | 2 | `modules/archive.ts` (delete) · `modules/pay.ts` (add, change) |
| `pay_plan_slots` | 2 | `modules/archive.ts` (delete) · `modules/pay.ts` (add, delete) |
| `pay_plan_terms` | 2 | `modules/archive.ts` (delete) · `modules/pay.ts` (add, change) |
| `pay_takebacks` | 2 | `modules/pay.ts` (add) · `modules/undo.ts` (delete) |
| `phone_checks` | 2 | `modules/callrec.ts` (add) · `modules/users.ts` (delete) |
| `pickup_bag_parcels` | 2 | `modules/delivery.ts` (delete) · `modules/pickup.ts` (add, delete) |
| `platform.account_tokens` | 2 | `platform/accounts.ts` (add, change) · `platform/signup.ts` (add) |
| `platform.accounts` | 7 | `platform/accounts.ts` (add, change) · `platform/owner.ts` (change) · `platform/phone.ts` (change) · `platform/procs.ts` (change) · `platform/sealing.ts` (change) · `platform/signup.ts` (change) · `platform/twostep.ts` (change) |
| `platform.audit` | 6 | `modules/boutiquecopy.ts` (add) · `platform/procs.ts` (add) · `platform/shops.ts` (add) · `platform/signup.ts` (add) · `platform/twostep.ts` (add) · `server/trap.ts` (add) |
| `platform.lahja` | 4 | `modules/darijabook.ts` (change) · `modules/dellal.ts` (add, change) · `modules/lahja.ts` (add, change) · `modules/pilotlearn.ts` (change) |
| `platform.mcp_grants` | 2 | `mcp-server.ts` (add, change, delete) · `platform/shops.ts` (delete) |
| `platform.mcp_log` | 2 | `mcp-server.ts` (add, delete) · `platform/shops.ts` (delete) |
| `platform.payment_claims` | 3 | `modules/billing.ts` (add, change) · `modules/createur.ts` (add) · `platform/procs.ts` (change) |
| `platform.payments` | 2 | `platform/procs.ts` (add, change) · `platform/shops.ts` (change) |
| `platform.pilot_case_tests` | 2 | `modules/pilotcases.ts` (add, change) · `platform/procs.ts` (change) |
| `platform.pilot_exams` | 2 | `modules/pilotexam.ts` (add, change) · `platform/procs.ts` (change) |
| `platform.pilot_lessons` | 2 | `modules/pilotexamdata.ts` (add) · `modules/pilotlearn.ts` (add, change) |
| `platform.plans` | 2 | `platform/procs.ts` (add, change) · `platform/shops.ts` (add) |
| `platform.referrals` | 2 | `platform/reminders.ts` (change) · `platform/signup.ts` (add) |
| `platform.settings` | 19 | `modules/social.ts` (add) · `photostore.ts` (add, delete) · `platform/aiusage.ts` (add) · `platform/courierTests.ts` (add) · `platform/credits.ts` (add) · `platform/pilotai.ts` (add, delete) · `platform/reputation.ts` (add, change) · `platform/sealing.ts` (change) · `platform/shops.ts` (add) · `platform/spykey.ts` (add, delete) · `server/cuts.ts` (add) · `server/doctor.ts` (add) · `server/doctorcopies.ts` (add) · `server/keychange.ts` (add) · `server/offsite.ts` (add) · `server/otp.ts` (add) · `server/reconcile.ts` (add) · `server/turnstile.ts` (add, delete) · `server/watchers.ts` (add) |
| `platform.shields` | 2 | `platform/procs.ts` (add, change) · `platform/shields.ts` (change) |
| `platform.shops` | 11 | `modules/agencies.ts` (change) · `modules/boutiques.ts` (change) · `modules/pro.ts` (change) · `platform/accounts.ts` (change) · `platform/domains.ts` (change) · `platform/owner.ts` (change) · `platform/procs.ts` (change) · `platform/reminders.ts` (change) · `platform/shops.ts` (add, change, delete) · `platform/signup.ts` (change) · `server/core.service.ts` (change) |
| `platform.social_assets` | 3 | `modules/social.ts` (add, change, delete) · `platform/sealing.ts` (change) · `social-server.ts` (change) |
| `platform.social_links` | 3 | `modules/social.ts` (add, change, delete) · `platform/sealing.ts` (change) · `social-server.ts` (change) |
| `platform.social_states` | 2 | `modules/social.ts` (add, change, delete) · `platform/sealing.ts` (change) |
| `platform.staff` | 4 | `platform/procs.ts` (add, change) · `platform/sealing.ts` (change) · `platform/shops.ts` (add) · `platform/totp.ts` (change) |
| `platform.turnstile_widgets` | 3 | `platform/sealing.ts` (change) · `platform/turnstilekeys.ts` (change) · `server/turnstile.ts` (add, change, delete) |
| `product_guides` | 2 | `modules/guide.ts` (add, change, delete) · `modules/guidedraft.ts` (change) |
| `product_photos` | 2 | `modules/guide.ts` (delete) · `modules/hdphotos.ts` (add, change, delete) |
| `product_variants` | 6 | `modules/admin.ts` (change) · `modules/catalog.ts` (add, change) · `modules/hdphotos.ts` (change) · `modules/montage.ts` (add) · `modules/stock.ts` (change) · `modules/studio.ts` (change) |
| `products` | 10 | `modules/admin.ts` (change) · `modules/approval.ts` (change) · `modules/archive.ts` (change, delete) · `modules/catalog.ts` (add, change) · `modules/hdphotos.ts` (change) · `modules/montage.ts` (add, change) · `modules/readiness.ts` (change) · `modules/stock.ts` (change) · `modules/strategies.ts` (change) · `modules/studio.ts` (change) |
| `profiles` | 13 | `modules/agencies.ts` (add, change) · `modules/archive.ts` (change, delete) · `modules/boutiquework.ts` (change) · `modules/delivery.ts` (change) · `modules/rights.ts` (change) · `modules/users.ts` (add, change, delete) · `passwordReset.ts` (change) · `platform/accounts.ts` (change) · `platform/owner.ts` (add, change) · `platform/phone.ts` (change) · `platform/shops.ts` (change) · `platform/twostep.ts` (change) · `server/api.ts` (change) |
| `promo_codes` | 2 | `modules/orders.ts` (change) · `modules/promo.ts` (add, change) |
| `purchase_lines` | 2 | `modules/approval.ts` (delete) · `modules/stock.ts` (add, delete) |
| `purchases` | 2 | `modules/approval.ts` (change, delete) · `modules/stock.ts` (add, change) |
| `push_keys` | 2 | `modules/push.ts` (add) · `platform/sealing.ts` (change) |
| `rdv_sessions` | 2 | `modules/pipeline.ts` (add, change, delete) · `modules/rdv.ts` (add, change, delete) |
| `referrals` | 2 | `modules/archive.ts` (delete) · `modules/users.ts` (add, delete) |
| `reorder_links` | 3 | `modules/noanswer.ts` (add, delete) · `modules/orders.ts` (change) · `modules/suivi.ts` (change) |
| `sales_channels` | 3 | `modules/admin.ts` (add, change, delete) · `modules/sheets.ts` (change) · `server/api.ts` (change) |
| `settings` | 24 | `modules/admin.ts` (add) · `modules/agencyjobs.ts` (add, change) · `modules/agencyprofit.ts` (add) · `modules/automations.ts` (add) · `modules/boutiquecopy.ts` (add) · `modules/campaigns.ts` (add) · `modules/delivery.ts` (add) · `modules/dellal.ts` (delete) · `modules/landing.ts` (add, delete) · `modules/leads.ts` (add) · `modules/metacatalog.ts` (add) · `modules/mkpay.ts` (add) · `modules/notify.ts` (add, delete) · `modules/partners.ts` (add) · `modules/pipeline.ts` (add) · `modules/pixels.ts` (add, delete) · `modules/rights.ts` (add) · `modules/site.ts` (delete) · `modules/social.ts` (add, delete) · `modules/suivi.ts` (add) · `modules/users.ts` (add) · `platform/sealing.ts` (change) · `platform/shops.ts` (add) · `settings.ts` (add) |
| `stock` | 4 | `modules/archive.ts` (delete) · `modules/catalog.ts` (add) · `modules/orders.ts` (add) · `modules/undo.ts` (change) |
| `stock_batches` | 2 | `modules/catalog.ts` (add, change) · `modules/stock.ts` (add) |
| `stock_movements` | 5 | `modules/catalog.ts` (add, delete) · `modules/orders.ts` (add, change) · `modules/pos.ts` (change) · `modules/sheets.ts` (change) · `modules/undo.ts` (delete) |
| `stock_recounts` | 3 | `modules/faults.ts` (change) · `modules/orders.ts` (change) · `modules/parcels.ts` (add, change) |
| `stopdesks` | 2 | `modules/boutiquecopy.ts` (add) · `modules/delivery.ts` (add, change, delete) |
| `wa_campaign_sends` | 2 | `modules/automations.ts` (add) · `modules/campaigns.ts` (add, change) |
| `wa_campaigns` | 2 | `modules/automations.ts` (change) · `modules/campaigns.ts` (add, change, delete) |
| `warehouses` | 2 | `modules/admin.ts` (add, change) · `modules/archive.ts` (change, delete) |

## Tables written by one file

| Table | Files | Written by |
|---|--:|---|
| `action_locks` | 1 | `rpc.ts` (add, change, delete) |
| `action_once` | 1 | `modules/once.ts` (add, change) |
| `ad_audience_phones` | 1 | `modules/adsmgr.ts` (add, delete) |
| `ad_daily` | 1 | `modules/ads.ts` (add, delete) |
| `ad_insights` | 1 | `modules/ads.ts` (add, delete) |
| `ad_issues` | 1 | `modules/doctor.ts` (add, change) |
| `ad_launches` | 1 | `modules/adslaunch.ts` (add, change, delete) |
| `ad_month_closes` | 1 | `modules/ads.ts` (add, delete) |
| `ad_partner_content` | 1 | `modules/partners.ts` (add, change) |
| `ad_partners` | 1 | `modules/partners.ts` (add, change, delete) |
| `ad_suggestions` | 1 | `modules/adsmgr.ts` (add, change) |
| `agency_charges` | 1 | `modules/agencyprofit.ts` (add, delete) |
| `answer_turns` | 1 | `modules/turns.ts` (add, change, delete) |
| `applied_actions` | 1 | `modules/orders.ts` (add) |
| `atelier_shots` | 1 | `modules/atelier.ts` (add, change) |
| `atelier_videos` | 1 | `modules/atelier.ts` (add, change) |
| `auto_paused` | 1 | `modules/automations.ts` (add, change, delete) |
| `call_listens` | 1 | `modules/callrec.ts` (add, delete) |
| `call_recording_parts` | 1 | `modules/callrec.ts` (add, delete) |
| `call_recordings` | 1 | `modules/callrec.ts` (add, change, delete) |
| `cash_handovers` | 1 | `modules/cash.ts` (add, change) |
| `catalog_guard` | 1 | `modules/metacatalog.ts` (add, delete) |
| `catalog_visits` | 1 | `modules/landing.ts` (add) |
| `claims` | 1 | `modules/suivi.ts` (add, change, delete) |
| `cm_comments` | 1 | `modules/cm.ts` (add, change) |
| `cm_follow_days` | 1 | `modules/cmsocial.ts` (add) |
| `cm_post_stats` | 1 | `modules/cmsocial.ts` (add) |
| `cm_tests` | 1 | `modules/cm.ts` (add, delete) |
| `conv_messages` | 1 | `modules/dellal.ts` (add, change, delete) |
| `courier_balances` | 1 | `modules/courierpay.ts` (add) |
| `courier_communes` | 1 | `modules/communelinks.ts` (add, change) |
| `courier_pay_requests` | 1 | `modules/courierpay.ts` (add, change, delete) |
| `courier_payments` | 1 | `modules/courierpay.ts` (add, change, delete) |
| `depot_pick_log` | 1 | `modules/picking.ts` (add, change) |
| `depot_restock` | 1 | `modules/picking.ts` (add, delete) |
| `fx_rates` | 1 | `modules/ads.ts` (add) |
| `hook_seen` | 1 | `modules/campaigns.ts` (add) |
| `inventories` | 1 | `modules/stock.ts` (add, change) |
| `landing_blocked` | 1 | `modules/landing.ts` (add, change) |
| `landing_group_clicks` | 1 | `modules/landinggroups.ts` (add) |
| `landing_leads` | 1 | `modules/landing.ts` (add, change) |
| `landing_lists` | 1 | `modules/landinglists.ts` (add, delete) |
| `landing_old_slugs` | 1 | `modules/landingquery.ts` (add, delete) |
| `landing_tests` | 1 | `modules/landinglists.ts` (add, delete) |
| `landing_visits` | 1 | `modules/landing.ts` (add, delete) |
| `leads` | 1 | `modules/leads.ts` (add, change, delete) |
| `livreur_checkins` | 1 | `modules/livreur.ts` (add) |
| `livreur_routes` | 1 | `modules/delivery.ts` (add) |
| `management_bonus_offers` | 1 | `modules/bonusrules.ts` (add) |
| `management_bonus_rules` | 1 | `modules/bonusrules.ts` (add, change, delete) |
| `management_payment_plans` | 1 | `modules/managementplans.ts` (add, change, delete) |
| `management_payrolls` | 1 | `modules/managementplans.ts` (add) |
| `meta_catalog_batches` | 1 | `modules/metacatalog.ts` (add, change) |
| `meta_catalog_items` | 1 | `modules/metacatalog.ts` (add, change, delete) |
| `meta_catalog_list_products` | 1 | `modules/metacatalog.ts` (add, delete) |
| `meta_catalog_lists` | 1 | `modules/metacatalog.ts` (add, change, delete) |
| `mk_pay_wins` | 1 | `modules/mkpay.ts` (add) |
| `mk_payments` | 1 | `modules/marketers.ts` (add, delete) |
| `mk_results` | 1 | `modules/marketers.ts` (add, delete) |
| `notification_early_statuses` | 1 | `modules/notify.ts` (add, delete) |
| `order_faults` | 1 | `modules/faults.ts` (add, change) |
| `parcel_changes` | 1 | `modules/parcels.ts` (add, change) |
| `parcel_contents` | 1 | `modules/reorder.ts` (add) |
| `parcel_returns` | 1 | `modules/delivery.ts` (add, delete) |
| `password_resets` | 1 | `passwordReset.ts` (add, change) |
| `pay_payments` | 1 | `modules/pay.ts` (add, change) |
| `pay_requests` | 1 | `modules/pay.ts` (add, change) |
| `photo_pages` | 1 | `modules/photoshare.ts` (add, delete) |
| `pickup_bags` | 1 | `modules/pickup.ts` (add, change) |
| `pilot_check_log` | 1 | `modules/pilotchecks.ts` (add) |
| `pilot_check_settings` | 1 | `modules/pilotchecks.ts` (add, delete) |
| `pilot_checks` | 1 | `modules/pilotchecks.ts` (add, delete) |
| `platform.agency_bills` | 1 | `modules/agencies.ts` (add, change) |
| `platform.agency_links` | 1 | `modules/agencies.ts` (add, change) |
| `platform.ai_credit_log` | 1 | `platform/credits.ts` (add) |
| `platform.ai_usage` | 1 | `platform/aiusage.ts` (add) |
| `platform.ai_wallets` | 1 | `platform/credits.ts` (add, change) |
| `platform.bill_costs` | 1 | `platform/bill.ts` (add, delete) |
| `platform.bill_limits` | 1 | `platform/bill.ts` (add, delete) |
| `platform.darija_books` | 1 | `modules/darijabook.ts` (add, change) |
| `platform.darija_draft` | 1 | `modules/darijabook.ts` (add, delete) |
| `platform.fraud_reputation` | 1 | `platform/reputation.ts` (add, delete) |
| `platform.logins` | 1 | `platform/shops.ts` (add, delete) |
| `platform.mcp_uploads` | 1 | `mcp-server.ts` (add, delete) |
| `platform.migrations` | 1 | `platform/schema.ts` (add) |
| `platform.phone_codes` | 1 | `platform/phone.ts` (add, change, delete) |
| `platform.pilot_books` | 1 | `modules/pilotlearn.ts` (add, change) |
| `platform.pilot_budget` | 1 | `modules/pilotlearn.ts` (add, change) |
| `platform.pilot_cases` | 1 | `modules/pilotlearn.ts` (add, change, delete) |
| `platform.pilot_exposure` | 1 | `modules/pilotlearn.ts` (add, delete) |
| `platform.pilot_lock` | 1 | `modules/pilotlearn.ts` (add, delete) |
| `platform.pilot_log` | 1 | `modules/pilotlearn.ts` (add) |
| `platform.pilot_nights` | 1 | `modules/pilotlearn.ts` (add) |
| `platform.pilot_releases` | 1 | `modules/pilotlearn.ts` (add, change) |
| `platform.pilot_shops` | 1 | `modules/pilotlearn.ts` (add, delete) |
| `platform.pilot_tests` | 1 | `modules/pilotlearn.ts` (add, change) |
| `platform.pro_payments` | 1 | `platform/procs.ts` (add) |
| `platform.protection_daily` | 1 | `platform/reputation.ts` (add) |
| `platform.protection_stores` | 1 | `platform/reputation.ts` (add, delete) |
| `platform.reminders` | 1 | `platform/reminders.ts` (add) |
| `platform.revoked_tokens` | 1 | `platform/sessions.ts` (add, delete) |
| `platform.shop_old_slugs` | 1 | `platform/shops.ts` (add, delete) |
| `platform.signup_requests` | 1 | `platform/signup.ts` (add, change) |
| `platform.social_deletions` | 1 | `social-server.ts` (add) |
| `platform.social_hooks` | 1 | `modules/social.ts` (add) |
| `platform.social_uses` | 1 | `modules/social.ts` (add, change, delete) |
| `platform.spy_searches` | 1 | `platform/spykey.ts` (add) |
| `platform.staff_codes` | 1 | `platform/procs.ts` (add, change) |
| `platform.support_messages` | 1 | `platform/support.ts` (add) |
| `platform.support_threads` | 1 | `platform/support.ts` (add, change) |
| `platform.vocab` | 1 | `modules/vocab.ts` (add, change, delete) |
| `platform.vocab_gen` | 1 | `modules/vocab.ts` (add) |
| `platform.vocab_trial` | 1 | `modules/vocab.ts` (add, change, delete) |
| `platform.vocab_work` | 1 | `modules/vocab.ts` (add, change, delete) |
| `pos_lines` | 1 | `modules/pos.ts` (add) |
| `pos_sales` | 1 | `modules/pos.ts` (add, change) |
| `pos_sessions` | 1 | `modules/pos.ts` (add, change) |
| `product_changes` | 1 | `modules/catalog.ts` (add) |
| `product_photo_trash` | 1 | `modules/hdphotos.ts` (add, delete) |
| `product_recipes` | 1 | `modules/stock.ts` (add, delete) |
| `productions` | 1 | `modules/stock.ts` (add) |
| `promo_marks` | 1 | `modules/promo.ts` (add, delete) |
| `push_subs` | 1 | `modules/push.ts` (add, change, delete) |
| `rdv_bookings` | 1 | `modules/rdv.ts` (add, change) |
| `risk_confirms` | 1 | `modules/clientscore.ts` (add) |
| `schema_migrations` | 1 | `db.ts` (add) |
| `sheet_rows` | 1 | `modules/sheets.ts` (add, change) |
| `shop_counters` | 1 | `platform/shared.ts` (add) |
| `spy_ads` | 1 | `modules/spy.ts` (add, change) |
| `spy_comp` | 1 | `modules/spy.ts` (add, delete) |
| `spy_events` | 1 | `modules/spy.ts` (add) |
| `spy_follow` | 1 | `modules/spy.ts` (add, change, delete) |
| `spy_page` | 1 | `modules/spy.ts` (add, change) |
| `spy_shop` | 1 | `modules/spy.ts` (add) |
| `spy_watch` | 1 | `modules/spy.ts` (add, change) |
| `studio_backgrounds` | 1 | `modules/studio.ts` (add, change, delete) |
| `suppliers` | 1 | `modules/stock.ts` (add, change) |
| `svc_lead_events` | 1 | `modules/pipeline.ts` (add) |
| `svc_leads` | 1 | `modules/pipeline.ts` (add, change) |
| `tiktok_catalog_batches` | 1 | `modules/metacatalog.ts` (add, change) |
| `tiktok_catalog_items` | 1 | `modules/metacatalog.ts` (add, change) |
| `tracking_pixels` | 1 | `modules/pixels.ts` (add, change, delete) |

## Every shop table at once

These take the tables’ names from the database itself (every table with a `shop_id`):

- `platform/shared.ts` (add)
- `platform/shops.ts` (delete)

## Tables no file here writes

Made by a database step; no file writes them by name (« every shop table at once » still counts for those with a `shop_id`):

- `ads_asks`
- `platform.email_checks`
- `platform.notification_device_subscriptions`
- `platform.notification_devices`
- `platform.signups`
