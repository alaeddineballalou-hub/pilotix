# Access matrix — who may run each action

_Written by the code (`packages/core/src/accessmatrix.ts`, ledger C-04c1). Do not edit by hand: change the code, then
run `npm test` with `UPDATE_ACCESS_MATRIX=1` set and commit this file. `core/src/test/accessmatrix.test.ts` fails when
it differs from the code._

## How a call is let in

1. **Role check** (`rpc.ts › dispatch`): the roles written on the action (`proc([…])`). The administrator passes every
   one. A role counts with what it includes (`ROLE_INCLUDES`: a vendeur is also confirmation, suivi, depot and marketer;
   an agent manager and a community manager are also confirmation).
2. **Rights** (`modules/rights.ts › rightsGate`, in a store only): the page, tab or button rights the action asks, as
   the shop's Utilisateurs › Rôles left them. By default each role has the rights listed at the end; the administrator
   and a partner's agents (agency, not marketer) are not asked.
3. **The action itself** may refuse more (whose order, an agency's own people, a manager only…) — not in this table.
   Also not here: the plan's features and a locked shop (`rpc.ts › shopAllows`), and an agency's limits
   (`agencyscope.ts › agencyGate`).

Columns: V = vendeur, AM = agent_manager, C = confirmation, S = suivi, D = depot, L = livreur, M = marketer, SAV = sav, CM = cm. ✓ = a person with only that role passes the role check.

1006 actions: 117 for every logged-in person, 296 for the administrator only, 593 for some roles; 471 ask a right.

## Actions

| Action | V | AM | C | S | D | L | M | SAV | CM | Rights asked (Utilisateurs › Rôles) |
|---|:-:|:-:|:-:|:-:|:-:|:-:|:-:|:-:|:-:|---|
| `admin.calls.save` |  |  |  |  |  |  |  |  |  | — |
| `admin.channels.delete` |  |  |  |  |  |  |  |  |  | — |
| `admin.channels.list` |  |  |  |  |  |  |  |  |  | — |
| `admin.channels.rotateKey` |  |  |  |  |  |  |  |  |  | — |
| `admin.channels.save` |  |  |  |  |  |  |  |  |  | — |
| `admin.channels.toggle` |  |  |  |  |  |  |  |  |  | — |
| `admin.companies` | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | — |
| `admin.cron.rotate` |  |  |  |  |  |  |  |  |  | — |
| `admin.fees.assign` |  |  |  |  |  |  |  |  |  | — |
| `admin.fees.deleteGrid` |  |  |  |  |  |  |  |  |  | — |
| `admin.fees.get` |  |  |  |  |  |  |  |  |  | — |
| `admin.fees.saveGrid` |  |  |  |  |  |  |  |  |  | — |
| `admin.fees.saveSav` |  |  |  |  |  |  |  |  |  | — |
| `admin.fees.setDefault` |  |  |  |  |  |  |  |  |  | — |
| `admin.pay.get` |  |  |  |  |  |  |  |  |  | — |
| `admin.pay.savePlans` |  |  |  |  |  |  |  |  |  | — |
| `admin.payroll` |  |  |  |  |  |  |  |  |  | — |
| `admin.roles` | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | — |
| `admin.settings.get` |  |  |  |  |  |  |  |  |  | — |
| `admin.shop.patch` |  |  |  |  |  |  |  |  |  | — |
| `admin.shop.save` |  |  |  |  |  |  |  |  |  | — |
| `admin.statuses.addCustom` |  |  |  |  |  |  |  |  |  | — |
| `admin.statuses.deleteCustom` |  |  |  |  |  |  |  |  |  | — |
| `admin.statuses.get` | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | — |
| `admin.statuses.reorder` |  |  |  |  |  |  |  |  |  | — |
| `admin.statuses.setLabel` |  |  |  |  |  |  |  |  |  | — |
| `admin.statuses.updateCustom` |  |  |  |  |  |  |  |  |  | — |
| `admin.testOrders.count` |  |  |  |  |  |  |  |  |  | — |
| `admin.testOrders.create` |  |  |  |  |  |  |  |  |  | — |
| `admin.testOrders.delete` |  |  |  |  |  |  |  |  |  | — |
| `admin.users.resetPassword` | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | — |
| `admin.warehouses.list` |  |  |  |  |  |  |  |  |  | — |
| `admin.warehouses.save` |  |  |  |  |  |  |  |  |  | — |
| `admin.webhook.rotate` |  |  |  |  |  |  |  |  |  | — |
| `admin.webhook.simulate` |  |  |  |  |  |  |  |  |  | — |
| `ads.adset` | ✓ |  |  |  |  |  | ✓ |  |  | `tab:marketing/publicite` |
| `ads.aud.add` | ✓ |  |  |  |  |  |  |  |  | `tab:marketing/publicite` |
| `ads.aud.list` | ✓ |  |  |  |  |  | ✓ |  |  | `tab:marketing/publicite` |
| `ads.aud.save` | ✓ |  |  |  |  |  |  |  |  | `tab:marketing/publicite` and `act:ads.owner` |
| `ads.aud.sync` | ✓ |  |  |  |  |  |  |  |  | `tab:marketing/publicite` |
| `ads.chart` | ✓ |  |  |  |  |  | ✓ |  |  | `tab:marketing/publicite` |
| `ads.closeMonth` | ✓ |  |  |  |  |  | ✓ |  |  | `tab:marketing/publicite` |
| `ads.ctl.act` | ✓ |  |  |  |  |  | ✓ |  |  | `tab:marketing/publicite` and `act:ads.control` |
| `ads.ctl.actions` | ✓ |  |  |  |  |  | ✓ |  |  | `tab:marketing/publicite` |
| `ads.ctl.approve` | ✓ |  |  |  |  |  |  |  |  | `tab:marketing/publicite` and `act:ads.owner` |
| `ads.ctl.guard` | ✓ |  |  |  |  |  |  |  |  | `tab:marketing/publicite` and `act:ads.owner` |
| `ads.ctl.state` | ✓ |  |  |  |  |  | ✓ |  |  | `tab:marketing/publicite` |
| `ads.ctl.stopAll` | ✓ |  |  |  |  |  |  |  |  | `tab:marketing/publicite` and `act:ads.owner` |
| `ads.ctl.undo` | ✓ |  |  |  |  |  | ✓ |  |  | `tab:marketing/publicite` and `act:ads.control` |
| `ads.extNumbers` | ✓ |  |  |  |  |  | ✓ |  |  | `tab:marketing/publicite` |
| `ads.hand.check` | ✓ |  |  |  |  |  |  |  |  | `tab:marketing/publicite` |
| `ads.hand.save` | ✓ |  |  |  |  |  |  |  |  | `tab:marketing/publicite` |
| `ads.hand.state` | ✓ |  |  |  |  |  | ✓ |  |  | `tab:marketing/publicite` |
| `ads.issue` |  |  |  |  |  |  |  |  |  | `tab:marketing/publicite` |
| `ads.launch.approve` | ✓ |  |  |  |  |  |  |  |  | `tab:marketing/publicite` and `act:ads.owner` |
| `ads.launch.check` | ✓ |  |  |  |  |  | ✓ |  |  | `tab:marketing/publicite` |
| `ads.launch.copy` | ✓ |  |  |  |  |  | ✓ |  |  | `tab:marketing/publicite` and `act:ads.launch` |
| `ads.launch.get` | ✓ |  |  |  |  |  | ✓ |  |  | `tab:marketing/publicite` |
| `ads.launch.go` | ✓ |  |  |  |  |  | ✓ |  |  | `tab:marketing/publicite` and `act:ads.launch` |
| `ads.launch.list` | ✓ |  |  |  |  |  | ✓ |  |  | `tab:marketing/publicite` |
| `ads.launch.options` | ✓ |  |  |  |  |  | ✓ |  |  | `tab:marketing/publicite` |
| `ads.launch.remove` | ✓ |  |  |  |  |  | ✓ |  |  | `tab:marketing/publicite` and `act:ads.launch` |
| `ads.launch.save` | ✓ |  |  |  |  |  | ✓ |  |  | `tab:marketing/publicite` and `act:ads.launch` |
| `ads.link` | ✓ |  |  |  |  |  | ✓ |  |  | `tab:marketing/publicite` |
| `ads.media.image` |  |  |  |  |  |  |  |  |  | `tab:marketing/publicite` |
| `ads.media.list` | ✓ |  |  |  |  |  | ✓ |  |  | `tab:marketing/publicite` |
| `ads.media.photo` | ✓ |  |  |  |  |  | ✓ |  |  | `tab:marketing/publicite` |
| `ads.media.productPhoto` | ✓ |  |  |  |  |  | ✓ |  |  | `tab:marketing/publicite` |
| `ads.media.videoDone` | ✓ |  |  |  |  |  | ✓ |  |  | `tab:marketing/publicite` |
| `ads.media.videoFile` |  |  |  |  |  |  |  |  |  | `tab:marketing/publicite` |
| `ads.media.videoStart` | ✓ |  |  |  |  |  | ✓ |  |  | `tab:marketing/publicite` |
| `ads.months` | ✓ |  |  |  |  |  | ✓ |  |  | `tab:marketing/publicite` |
| `ads.overview` | ✓ |  |  |  |  |  | ✓ |  |  | `tab:marketing/publicite` |
| `ads.pilot.check` | ✓ |  |  |  |  |  |  |  |  | `tab:marketing/publicite` |
| `ads.pilot.decide` | ✓ |  |  |  |  |  | ✓ |  |  | `tab:marketing/publicite` |
| `ads.pilot.run` |  |  |  |  |  |  |  |  |  | `tab:marketing/publicite` |
| `ads.pilot.save` | ✓ |  |  |  |  |  |  |  |  | `tab:marketing/publicite` and `act:ads.owner` |
| `ads.pilot.state` | ✓ |  |  |  |  |  | ✓ |  |  | `tab:marketing/publicite` |
| `ads.productAds` | ✓ |  |  |  |  |  | ✓ |  |  | `tab:marketing/publicite` |
| `ads.productOrders` | ✓ |  |  |  |  |  | ✓ |  |  | `tab:marketing/publicite` |
| `ads.report.where` | ✓ |  |  |  |  |  | ✓ |  |  | `tab:marketing/publicite` |
| `ads.setFx` | ✓ |  |  |  |  |  |  |  |  | `tab:marketing/publicite` and `act:ads.owner` |
| `ads.setMarketer` | ✓ |  |  |  |  |  |  |  |  | `tab:marketing/publicite` and `act:ads.owner` |
| `ads.sync` | ✓ |  |  |  |  |  | ✓ |  |  | `tab:marketing/publicite` |
| `ads.tags.check` | ✓ |  |  |  |  |  |  |  |  | `tab:marketing/publicite` |
| `ads.tags.save` | ✓ |  |  |  |  |  |  |  |  | `tab:marketing/publicite` |
| `ads.tags.state` | ✓ |  |  |  |  |  | ✓ |  |  | `tab:marketing/publicite` |
| `ads.tree.campaign` | ✓ |  |  |  |  |  | ✓ |  |  | `tab:marketing/publicite` and `act:ads.launch` |
| `ads.tree.delete` | ✓ |  |  |  |  |  |  |  |  | `tab:marketing/publicite` and `act:ads.owner` |
| `ads.tree.state` | ✓ |  |  |  |  |  | ✓ |  |  | `tab:marketing/publicite` |
| `agency.analytics` |  | ✓ |  |  |  |  |  |  |  | — |
| `agency.answer` |  |  |  |  |  |  |  |  |  | — |
| `agency.assign.get` |  |  |  |  |  |  |  |  |  | — |
| `agency.assign.run` |  |  |  |  |  |  |  |  |  | — |
| `agency.assign.set` |  |  |  |  |  |  |  |  |  | — |
| `agency.billReceived` |  |  |  |  |  |  |  |  |  | — |
| `agency.billRequest` |  |  |  |  |  |  |  |  |  | — |
| `agency.billing` |  |  |  |  |  |  |  |  |  | — |
| `agency.caisse` |  |  |  |  |  |  |  |  |  | — |
| `agency.cancel` |  |  |  |  |  |  |  |  |  | — |
| `agency.dash` | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | — |
| `agency.end` |  |  |  |  |  |  |  |  |  | — |
| `agency.find` |  |  |  |  |  |  |  |  |  | — |
| `agency.givePeople` |  | ✓ |  |  |  |  |  |  |  | — |
| `agency.home` | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | — |
| `agency.jobs.get` | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | — |
| `agency.jobs.meDirecteur` |  |  |  |  |  |  |  |  |  | — |
| `agency.jobs.turn` |  |  |  |  |  |  |  |  |  | — |
| `agency.link` |  |  |  |  |  |  |  |  |  | — |
| `agency.linkPrices` |  |  |  |  |  |  |  |  |  | — |
| `agency.money` |  |  |  |  |  |  |  |  |  | — |
| `agency.notifications.get` |  |  |  |  |  |  |  |  |  | — |
| `agency.notifications.set` |  |  |  |  |  |  |  |  |  | — |
| `agency.notify.get` |  |  |  |  |  |  |  |  |  | — |
| `agency.notify.set` |  |  |  |  |  |  |  |  |  | — |
| `agency.orderProfit` |  |  |  |  |  |  |  |  |  | — |
| `agency.prices` |  |  |  |  |  |  |  |  |  | — |
| `agency.pro.ask` |  |  |  |  |  |  |  |  |  | — |
| `agency.pro.me` |  |  |  |  |  |  |  |  |  | — |
| `agency.pro.save` |  |  |  |  |  |  |  |  |  | — |
| `agency.products` | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | — |
| `agency.request` |  |  |  |  |  |  |  |  |  | — |
| `agency.sellerChoices` | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | — |
| `agency.sellers` | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | — |
| `agency.setAgents` |  |  |  |  |  |  |  |  |  | — |
| `agency.team` |  |  |  |  |  |  |  |  |  | — |
| `approval.count` | ✓ | ✓ |  |  | ✓ |  |  |  |  | — |
| `approval.list` | ✓ | ✓ |  |  | ✓ |  |  |  |  | — |
| `archive.delete` |  |  |  |  |  |  |  |  |  | — |
| `archive.list` |  |  |  |  |  |  |  |  |  | — |
| `archive.removeProduct` |  |  |  |  |  |  |  |  |  | — |
| `archive.set` |  |  |  |  |  |  |  |  |  | — |
| `assign.chef.get` | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | — |
| `assign.chef.set` | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | — |
| `assign.get` | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | — |
| `assign.run` | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | — |
| `assign.set` | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | — |
| `auto.alertMine` | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | — |
| `auto.checkReset` |  |  |  |  |  |  |  |  |  | — |
| `auto.checkSave` |  |  |  |  |  |  |  |  |  | — |
| `auto.checkSetting` |  |  |  |  |  |  |  |  |  | — |
| `auto.checks` |  |  |  |  |  |  |  |  |  | — |
| `auto.pushTest` | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | — |
| `auto.release` |  |  |  |  |  |  |  |  |  | — |
| `auto.run` |  |  |  |  |  |  |  |  |  | — |
| `auto.save` |  |  |  |  |  |  |  |  |  | — |
| `auto.state` |  |  |  |  |  |  |  |  |  | — |
| `billing.claim` |  |  |  |  |  |  |  |  |  | — |
| `billing.claims` |  |  |  |  |  |  |  |  |  | — |
| `boutiques.copy` | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | — |
| `boutiques.copyPreview` | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | — |
| `boutiques.list` | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | — |
| `boutiques.logo` | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | — |
| `boutiques.save` | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | — |
| `caisse.add` | ✓ | ✓ | ✓ | ✓ | ✓ |  |  |  | ✓ | `act:caisse.add` |
| `caisse.cancel` |  |  |  |  |  |  |  |  |  | — |
| `caisse.create` |  |  |  |  |  |  |  |  |  | — |
| `caisse.list` | ✓ | ✓ | ✓ | ✓ | ✓ |  |  |  | ✓ | — |
| `caisse.mine` | ✓ | ✓ | ✓ | ✓ | ✓ |  |  |  | ✓ | — |
| `caisse.overview` |  |  |  |  |  |  |  |  |  | — |
| `caisse.pay` |  |  |  |  |  |  |  |  |  | — |
| `caisse.payConfig` |  |  |  |  |  |  |  |  |  | — |
| `caisse.payLines` |  |  |  |  |  |  |  |  |  | — |
| `caisse.payReceive` |  |  |  |  |  |  |  |  |  | — |
| `caisse.payRequest` |  |  |  |  |  |  |  |  |  | — |
| `caisse.payRequestCancel` |  |  |  |  |  |  |  |  |  | — |
| `caisse.payRequestDate` |  |  |  |  |  |  |  |  |  | — |
| `caisse.paySync` |  |  |  |  |  |  |  |  |  | — |
| `caisse.remove` |  |  |  |  |  |  |  |  |  | — |
| `caisse.rename` |  |  |  |  |  |  |  |  |  | — |
| `caisse.restoreBank` |  |  |  |  |  |  |  |  |  | — |
| `caisse.settings` |  |  |  |  |  |  |  |  |  | — |
| `caisse.transfer` | ✓ | ✓ | ✓ | ✓ | ✓ |  |  |  | ✓ | `act:caisse.transfer` |
| `caisse.view` | ✓ | ✓ | ✓ | ✓ | ✓ |  |  |  | ✓ | — |
| `callrec.ask` |  | ✓ |  |  |  |  |  |  |  | — |
| `callrec.clients` | ✓ | ✓ | ✓ | ✓ |  |  |  | ✓ | ✓ | — |
| `callrec.finish` | ✓ | ✓ | ✓ | ✓ |  |  |  | ✓ | ✓ | — |
| `callrec.forOrder` |  | ✓ |  |  |  |  |  |  |  | — |
| `callrec.listen` |  | ✓ |  |  |  |  |  |  |  | — |
| `callrec.listens` |  |  |  |  |  |  |  |  |  | — |
| `callrec.mine` | ✓ | ✓ | ✓ | ✓ |  |  |  | ✓ | ✓ | — |
| `callrec.part` | ✓ | ✓ | ✓ | ✓ |  |  |  | ✓ | ✓ | — |
| `callrec.purge` |  |  |  |  |  |  |  |  |  | — |
| `callrec.report` | ✓ | ✓ | ✓ | ✓ |  |  |  | ✓ | ✓ | — |
| `callrec.setOn` |  |  |  |  |  |  |  |  |  | — |
| `callrec.start` | ✓ | ✓ | ✓ | ✓ |  |  |  | ✓ | ✓ | — |
| `callrec.state` |  | ✓ |  |  |  |  |  |  |  | — |
| `callrec.team` |  | ✓ |  |  |  |  |  |  |  | — |
| `campaigns.audience` | ✓ |  |  |  |  |  | ✓ |  |  | `tab:marketing/campagnes` |
| `campaigns.check` | ✓ |  |  |  |  |  | ✓ |  |  | `tab:marketing/campagnes` |
| `campaigns.get` | ✓ |  |  |  |  |  | ✓ |  |  | `tab:marketing/campagnes` |
| `campaigns.import` | ✓ |  |  |  |  |  | ✓ |  |  | `tab:marketing/campagnes` and `act:campaigns.send` |
| `campaigns.list` | ✓ |  |  |  |  |  | ✓ |  |  | `tab:marketing/campagnes` |
| `campaigns.optin` | ✓ | ✓ | ✓ | ✓ |  |  | ✓ |  | ✓ | — |
| `campaigns.options` | ✓ |  |  |  |  |  | ✓ |  |  | `tab:marketing/campagnes` |
| `campaigns.remove` | ✓ |  |  |  |  |  | ✓ |  |  | `tab:marketing/campagnes` and `act:campaigns.send` |
| `campaigns.reply` |  |  |  |  |  |  |  |  |  | `tab:marketing/campagnes` |
| `campaigns.run` |  |  |  |  |  |  |  |  |  | `tab:marketing/campagnes` |
| `campaigns.save` | ✓ |  |  |  |  |  | ✓ |  |  | `tab:marketing/campagnes` and `act:campaigns.send` |
| `campaigns.settings` | ✓ |  |  |  |  |  | ✓ |  |  | `tab:marketing/campagnes` |
| `campaigns.start` | ✓ |  |  |  |  |  | ✓ |  |  | `tab:marketing/campagnes` and `act:campaigns.send` |
| `campaigns.state` | ✓ |  |  |  |  |  | ✓ |  |  | `tab:marketing/campagnes` |
| `campaigns.submit` | ✓ |  |  |  |  |  | ✓ |  |  | `tab:marketing/campagnes` and `act:campaigns.send` |
| `campaigns.waStatus` |  |  |  |  |  |  |  |  |  | `tab:marketing/campagnes` |
| `cash.cancel` |  |  |  |  |  |  |  |  |  | — |
| `cash.chat` | ✓ | ✓ |  | ✓ |  | ✓ |  |  |  | — |
| `cash.chatSend` | ✓ | ✓ |  | ✓ |  | ✓ |  |  |  | — |
| `cash.chatThreads` | ✓ | ✓ |  | ✓ |  |  |  |  |  | — |
| `cash.due` |  |  |  |  |  |  |  |  |  | — |
| `cash.history` |  |  |  |  |  |  |  |  |  | — |
| `cash.livreurCollect` |  |  |  |  |  |  |  |  |  | — |
| `cash.livreurs` | ✓ |  |  | ✓ |  | ✓ |  |  |  | — |
| `cash.receive` |  |  |  |  |  |  |  |  |  | — |
| `catalog.alerts` | ✓ |  |  |  | ✓ |  |  |  |  | — |
| `catalog.approveProduct` | ✓ | ✓ |  |  |  |  |  |  |  | `act:stock.approve` |
| `catalog.assigned` | ✓ | ✓ | ✓ | ✓ |  |  |  |  | ✓ | — |
| `catalog.depots` | ✓ |  |  |  | ✓ |  |  |  |  | — |
| `catalog.feeGrids` | ✓ |  |  |  | ✓ |  |  |  |  | — |
| `catalog.forecast` | ✓ |  |  |  | ✓ |  |  |  |  | — |
| `catalog.guide` | ✓ | ✓ | ✓ | ✓ | ✓ |  |  |  | ✓ | — |
| `catalog.guideDraft` | ✓ | ✓ | ✓ | ✓ | ✓ |  |  |  | ✓ | `act:stock.guides` |
| `catalog.guideFacts` | ✓ | ✓ | ✓ | ✓ | ✓ |  |  |  | ✓ | — |
| `catalog.guidePhoto` | ✓ | ✓ | ✓ | ✓ | ✓ |  |  |  | ✓ | — |
| `catalog.guidePhotoAdd` | ✓ | ✓ | ✓ | ✓ | ✓ |  |  |  | ✓ | `act:stock.guides` |
| `catalog.guides` | ✓ | ✓ | ✓ | ✓ | ✓ |  |  |  | ✓ | — |
| `catalog.importProducts` | ✓ |  |  |  | ✓ |  |  |  |  | `act:stock.products` |
| `catalog.inventories` | ✓ |  |  |  | ✓ |  |  |  |  | — |
| `catalog.inventory` | ✓ |  |  |  | ✓ |  |  |  |  | — |
| `catalog.montage` | ✓ | ✓ | ✓ | ✓ | ✓ |  |  |  | ✓ | — |
| `catalog.move` | ✓ |  |  |  | ✓ |  |  |  |  | `act:stock.move` |
| `catalog.movements` | ✓ |  |  |  | ✓ |  |  |  |  | — |
| `catalog.picking` | ✓ |  |  |  | ✓ |  |  |  |  | — |
| `catalog.ping` | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | — |
| `catalog.product` | ✓ |  |  |  | ✓ |  |  |  |  | — |
| `catalog.products` | ✓ |  |  |  | ✓ |  |  |  |  | — |
| `catalog.readiness` | ✓ |  |  |  | ✓ |  |  |  |  | — |
| `catalog.refuseProduct` | ✓ | ✓ |  |  |  |  |  |  |  | `act:stock.approve` |
| `catalog.saveGuide` | ✓ | ✓ | ✓ | ✓ | ✓ |  |  |  | ✓ | `act:stock.guides` |
| `catalog.saveMontage` | ✓ |  |  |  | ✓ |  |  |  |  | `act:stock.products` |
| `catalog.saveProduct` | ✓ |  |  |  | ✓ |  |  |  |  | `act:stock.products` |
| `catalog.search` | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | — |
| `catalog.setAlert` | ✓ |  |  |  | ✓ |  |  |  |  | — |
| `catalog.setAvailability` | ✓ |  |  |  | ✓ |  |  |  |  | `act:stock.products` |
| `catalog.setBatches` | ✓ |  |  |  | ✓ |  |  |  |  | — |
| `catalog.setMaxDiscounts` |  |  |  |  |  |  |  |  |  | — |
| `catalog.setPrices` | ✓ |  |  |  | ✓ |  |  |  |  | `act:stock.prices` |
| `catalog.stock` | ✓ |  |  |  | ✓ |  |  |  |  | — |
| `catalog.transfer` | ✓ |  |  |  | ✓ |  |  |  |  | `act:stock.move` |
| `catalog.transferMany` | ✓ |  |  |  | ✓ |  |  |  |  | `act:stock.move` |
| `catalog.transfers` | ✓ |  |  |  | ✓ |  |  |  |  | — |
| `catalog.translateGuide` | ✓ | ✓ | ✓ | ✓ | ✓ |  |  |  | ✓ | `act:stock.guides` |
| `catalog.warehouses` | ✓ |  |  |  | ✓ |  |  |  |  | — |
| `channels.sheet.read` |  |  |  |  |  |  |  |  |  | — |
| `channels.sheet.saveMapping` |  |  |  |  |  |  |  |  |  | — |
| `channels.sheet.sync` |  |  |  |  |  |  |  |  |  | — |
| `channels.sheet.syncAll` |  |  |  |  |  |  |  |  |  | — |
| `clientscore.rules` | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | — |
| `clientscore.setRules` |  |  |  |  |  |  |  |  |  | — |
| `cm.answer` | ✓ | ✓ | ✓ |  |  |  | ✓ |  | ✓ | `act:cm.reply` |
| `cm.changed` |  |  |  |  |  |  |  |  |  | — |
| `cm.feed` | ✓ | ✓ | ✓ |  |  |  | ✓ |  | ✓ | — |
| `cm.gone` |  |  |  |  |  |  |  |  |  | — |
| `cm.hide` | ✓ | ✓ | ✓ |  |  |  | ✓ |  | ✓ | `act:cm.reply` |
| `cm.ignore` | ✓ | ✓ | ✓ |  |  |  | ✓ |  | ✓ | `act:cm.reply` |
| `cm.lahja.add` | ✓ | ✓ | ✓ |  |  |  | ✓ |  | ✓ | — |
| `cm.lahja.test` | ✓ | ✓ | ✓ |  |  |  | ✓ |  | ✓ | — |
| `cm.linkPost` | ✓ | ✓ | ✓ |  |  |  | ✓ |  | ✓ | — |
| `cm.plan.again` | ✓ |  |  |  |  |  | ✓ |  |  | `page:social` or `page:createur` and `act:social.publish` |
| `cm.plan.caption` | ✓ |  |  |  |  |  | ✓ |  |  | `page:social` or `page:createur` |
| `cm.plan.delete` | ✓ |  |  |  |  |  | ✓ |  |  | `page:social` or `page:createur` and `act:social.publish` |
| `cm.plan.editPosted` | ✓ |  |  |  |  |  | ✓ |  |  | `page:social` or `page:createur` and `act:social.publish` |
| `cm.plan.fillWeek` | ✓ |  |  |  |  |  | ✓ |  |  | `page:social` or `page:createur` and `act:social.publish` |
| `cm.plan.fresh` | ✓ |  |  |  |  |  | ✓ |  |  | `page:social` or `page:createur` |
| `cm.plan.get` | ✓ |  |  |  |  |  | ✓ |  |  | `page:social` or `page:createur` |
| `cm.plan.image` |  |  |  |  |  |  |  |  |  | `page:social` or `page:createur` |
| `cm.plan.list` | ✓ |  |  |  |  |  | ✓ |  |  | `page:social` or `page:createur` |
| `cm.plan.move` | ✓ |  |  |  |  |  | ✓ |  |  | `page:social` or `page:createur` and `act:social.publish` |
| `cm.plan.photo` | ✓ |  |  |  |  |  | ✓ |  |  | `page:social` or `page:createur` |
| `cm.plan.planMany` | ✓ |  |  |  |  |  | ✓ |  |  | `page:social` or `page:createur` and `act:social.publish` |
| `cm.plan.publishNow` | ✓ |  |  |  |  |  | ✓ |  |  | `page:social` or `page:createur` and `act:social.publish` |
| `cm.plan.review` |  |  |  |  |  |  |  |  |  | `page:social` or `page:createur` |
| `cm.plan.run` |  |  |  |  |  |  |  |  |  | `page:social` or `page:createur` |
| `cm.plan.save` | ✓ |  |  |  |  |  | ✓ |  |  | `page:social` or `page:createur` and `act:social.publish` |
| `cm.plan.saveSettings` |  |  |  |  |  |  |  |  |  | `page:social` or `page:createur` |
| `cm.plan.settings` | ✓ |  |  |  |  |  | ✓ |  |  | `page:social` or `page:createur` |
| `cm.plan.stats` | ✓ |  |  |  |  |  | ✓ |  |  | `page:social` or `page:createur` |
| `cm.plan.videoDone` | ✓ |  |  |  |  |  | ✓ |  |  | `page:social` or `page:createur` |
| `cm.plan.videoFile` |  |  |  |  |  |  |  |  |  | `page:social` or `page:createur` |
| `cm.plan.videoStart` | ✓ |  |  |  |  |  | ✓ |  |  | `page:social` or `page:createur` |
| `cm.posts` | ✓ | ✓ | ✓ |  |  |  | ✓ |  | ✓ | — |
| `cm.private` | ✓ | ✓ | ✓ |  |  |  | ✓ |  | ✓ | `act:cm.reply` |
| `cm.receive` |  |  |  |  |  |  |  |  |  | — |
| `cm.reply` | ✓ | ✓ | ✓ |  |  |  | ✓ |  | ✓ | `act:cm.reply` |
| `cm.run` |  |  |  |  |  |  |  |  |  | — |
| `cm.settings.get` |  |  |  |  |  |  |  |  |  | — |
| `cm.settings.save` |  |  |  |  |  |  |  |  |  | — |
| `cm.stats` | ✓ | ✓ | ✓ |  |  |  | ✓ |  | ✓ | — |
| `cm.sweep` |  |  |  |  |  |  |  |  |  | — |
| `cm.test` | ✓ | ✓ | ✓ |  |  |  | ✓ |  | ✓ | — |
| `communes.guard` |  |  |  |  |  |  |  |  |  | — |
| `communes.link` |  |  |  |  |  |  |  |  |  | — |
| `communes.linkSameName` |  |  |  |  |  |  |  |  |  | — |
| `communes.links` |  |  |  |  |  |  |  |  |  | — |
| `communes.options` |  |  |  |  |  |  |  |  |  | — |
| `communes.refresh` |  |  |  |  |  |  |  |  |  | — |
| `confirmation.addColPreset` | ✓ | ✓ | ✓ |  |  |  |  |  | ✓ | — |
| `confirmation.banner` | ✓ | ✓ | ✓ |  |  |  |  |  | ✓ | — |
| `confirmation.block` | ✓ | ✓ | ✓ |  |  |  |  |  | ✓ | — |
| `confirmation.catalog` | ✓ | ✓ | ✓ |  |  |  |  |  | ✓ | — |
| `confirmation.colActive` | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | — |
| `confirmation.colPresets` | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | — |
| `confirmation.confirmed` | ✓ | ✓ |  |  |  |  |  |  |  | `tab:dashboard/confirmation` |
| `confirmation.confirmees` | ✓ | ✓ | ✓ |  |  |  |  |  | ✓ | depends on the call |
| `confirmation.confirmeesOrders` | ✓ | ✓ | ✓ |  |  |  |  |  | ✓ | depends on the call |
| `confirmation.counts` | ✓ | ✓ | ✓ |  |  |  |  |  | ✓ | — |
| `confirmation.deleteColPreset` | ✓ | ✓ | ✓ |  |  |  |  |  | ✓ | — |
| `confirmation.delivery` | ✓ | ✓ |  |  |  |  |  |  |  | `tab:dashboard/confirmation` |
| `confirmation.deskOptions` | ✓ | ✓ | ✓ |  |  |  |  |  | ✓ | — |
| `confirmation.enCours` | ✓ | ✓ | ✓ |  |  |  |  |  | ✓ | depends on the call |
| `confirmation.enCoursDays` | ✓ | ✓ | ✓ |  |  |  |  |  | ✓ | depends on the call |
| `confirmation.enCoursOrders` | ✓ | ✓ | ✓ |  |  |  |  |  | ✓ | depends on the call |
| `confirmation.firstCall` | ✓ | ✓ |  |  |  |  |  |  |  | `tab:dashboard/confirmation` |
| `confirmation.gridFee` | ✓ | ✓ | ✓ |  |  |  |  |  | ✓ | — |
| `confirmation.hold` | ✓ | ✓ | ✓ |  |  |  |  |  | ✓ | — |
| `confirmation.list` | ✓ | ✓ | ✓ |  |  |  |  |  | ✓ | depends on the call |
| `confirmation.lostFix` | ✓ | ✓ | ✓ |  |  |  |  |  | ✓ | depends on the call |
| `confirmation.messages.get` |  |  |  |  |  |  |  |  |  | — |
| `confirmation.messages.save` |  |  |  |  |  |  |  |  |  | — |
| `confirmation.meta` | ✓ | ✓ | ✓ |  |  |  |  |  | ✓ | — |
| `confirmation.mine` | ✓ | ✓ | ✓ |  |  |  |  |  | ✓ | — |
| `confirmation.noAnswerSweep` |  |  |  |  |  |  |  |  |  | — |
| `confirmation.nouvelles` | ✓ | ✓ | ✓ |  |  |  |  |  | ✓ | depends on the call |
| `confirmation.old` | ✓ | ✓ | ✓ |  |  |  |  |  | ✓ | `tab:confirmation/attente` |
| `confirmation.overview` | ✓ | ✓ |  |  |  |  |  |  |  | `tab:dashboard/confirmation` |
| `confirmation.period` | ✓ | ✓ |  |  |  |  |  |  |  | `tab:dashboard/confirmation` |
| `confirmation.photoShare` | ✓ | ✓ | ✓ |  |  |  |  |  | ✓ | `act:conf.photos` |
| `confirmation.photoThumbs` | ✓ | ✓ | ✓ |  |  |  |  |  | ✓ | — |
| `confirmation.release` | ✓ | ✓ | ✓ |  |  |  |  |  | ✓ | — |
| `confirmation.riskStats` | ✓ | ✓ |  |  |  |  |  |  |  | `tab:dashboard/confirmation` |
| `confirmation.setColActive` | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | — |
| `confirmation.setTry` | ✓ | ✓ | ✓ |  |  |  |  |  | ✓ | — |
| `confirmation.thumbs` | ✓ | ✓ | ✓ |  |  |  |  |  | ✓ | — |
| `coverage.refresh` | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | — |
| `coverage.refreshDesks` | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | — |
| `coverage.toFix` | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | — |
| `createur.atelier` | ✓ |  |  |  |  |  | ✓ |  |  | `page:createur` |
| `createur.atelierMake` | ✓ |  |  |  |  |  | ✓ |  |  | `page:createur` |
| `createur.atelierSettle` |  |  |  |  |  |  |  |  |  | `page:createur` |
| `createur.atelierVideo` | ✓ |  |  |  |  |  | ✓ |  |  | `page:createur` |
| `createur.atelierVideoCheck` | ✓ |  |  |  |  |  | ✓ |  |  | `page:createur` |
| `createur.atelierVideoGot` | ✓ |  |  |  |  |  | ✓ |  |  | `page:createur` |
| `createur.buy` |  |  |  |  |  |  |  |  |  | `page:createur` |
| `createur.hooks` | ✓ |  |  |  |  |  | ✓ |  |  | `page:createur` |
| `createur.made` | ✓ |  |  |  |  |  | ✓ |  |  | `page:createur` |
| `createur.state` | ✓ |  |  |  |  |  | ✓ |  |  | `page:createur` |
| `createur.studio` | ✓ |  |  |  |  |  | ✓ |  |  | `page:createur` |
| `createur.studioAddBg` | ✓ |  |  |  |  |  | ✓ |  |  | `page:createur` |
| `createur.studioBg` | ✓ |  |  |  |  |  | ✓ |  |  | `page:createur` |
| `createur.studioCopy` | ✓ |  |  |  |  |  | ✓ |  |  | `page:createur` |
| `createur.studioEditBg` | ✓ |  |  |  |  |  | ✓ |  |  | `page:createur` |
| `createur.studioKey` |  |  |  |  |  |  |  |  |  | `page:createur` |
| `createur.studioLanding` | ✓ |  |  |  |  |  | ✓ |  |  | `page:createur` |
| `createur.studioMake` | ✓ |  |  |  |  |  | ✓ |  |  | `page:createur` |
| `createur.studioMakeBg` | ✓ |  |  |  |  |  | ✓ |  |  | `page:createur` |
| `createur.studioPrompt` | ✓ |  |  |  |  |  | ✓ |  |  | `page:createur` |
| `createur.studioRemoveBg` | ✓ |  |  |  |  |  | ✓ |  |  | `page:createur` |
| `createur.studioSave` | ✓ |  |  |  |  |  | ✓ |  |  | `page:createur` |
| `createur.studioTexts` | ✓ |  |  |  |  |  | ✓ |  |  | `page:createur` |
| `createur.texts` | ✓ |  |  |  |  |  | ✓ |  |  | `page:createur` |
| `createur.words` | ✓ |  |  |  |  |  | ✓ |  |  | `page:createur` |
| `customers.history` | ✓ | ✓ | ✓ | ✓ |  |  |  |  | ✓ | — |
| `customers.import` |  |  |  |  |  |  |  |  |  | — |
| `customers.list` | ✓ | ✓ | ✓ | ✓ |  |  |  |  | ✓ | — |
| `customers.ping` | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | — |
| `customers.setBlacklist` | ✓ | ✓ | ✓ | ✓ |  |  |  |  | ✓ | `act:orders.blacklist` |
| `customers.shareAll` |  |  |  |  |  |  |  |  |  | — |
| `customers.shareInfo` | ✓ | ✓ | ✓ | ✓ |  |  |  |  | ✓ | — |
| `customers.waCard` | ✓ | ✓ | ✓ | ✓ |  |  |  |  | ✓ | — |
| `delivery.alertStatuses` |  |  |  |  |  |  |  |  |  | — |
| `delivery.alertWords` |  |  |  |  |  |  |  |  |  | — |
| `delivery.cancel` | ✓ |  |  | ✓ | ✓ |  |  |  |  | `act:orders.parcelCancel` |
| `delivery.companies` | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | — |
| `delivery.demoScenario` | ✓ |  |  | ✓ | ✓ |  |  |  |  | — |
| `delivery.fees` | ✓ | ✓ | ✓ | ✓ | ✓ |  |  |  | ✓ | — |
| `delivery.feesInfo` | ✓ | ✓ | ✓ | ✓ | ✓ |  |  |  | ✓ | — |
| `delivery.hookAuth` |  |  |  |  |  |  |  |  |  | — |
| `delivery.hookWork` |  |  |  |  |  |  |  |  |  | — |
| `delivery.icons` | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | — |
| `delivery.importFees` |  |  |  |  |  |  |  |  |  | — |
| `delivery.importStopdesks` |  |  |  |  |  |  |  |  |  | — |
| `delivery.kinds` |  |  |  |  |  |  |  |  |  | — |
| `delivery.label` | ✓ |  |  | ✓ | ✓ |  |  |  |  | — |
| `delivery.labels` | ✓ |  |  | ✓ | ✓ |  |  |  |  | — |
| `delivery.live` |  |  |  |  |  |  |  |  |  | — |
| `delivery.livreurs` | ✓ |  |  | ✓ | ✓ |  |  |  |  | — |
| `delivery.overweight` | ✓ | ✓ |  | ✓ |  |  |  |  |  | — |
| `delivery.preview` |  |  |  |  |  |  |  |  |  | — |
| `delivery.readAge` | ✓ | ✓ | ✓ | ✓ | ✓ |  |  |  | ✓ | — |
| `delivery.removeCompany` |  |  |  |  |  |  |  |  |  | — |
| `delivery.removeStopdesk` |  |  |  |  |  |  |  |  |  | — |
| `delivery.routeSheet` | ✓ |  |  | ✓ | ✓ | ✓ |  |  |  | — |
| `delivery.saveAlertStatuses` |  |  |  |  |  |  |  |  |  | — |
| `delivery.saveCompany` |  |  |  |  |  |  |  |  |  | — |
| `delivery.saveFees` |  |  |  |  |  |  |  |  |  | — |
| `delivery.saveLivreur` |  |  |  |  |  |  |  |  |  | — |
| `delivery.saveParcelWeight` |  |  |  |  |  |  |  |  |  | — |
| `delivery.saveStatuses` |  |  |  |  |  |  |  |  |  | — |
| `delivery.saveStopdesk` |  |  |  |  |  |  |  |  |  | — |
| `delivery.saveSwapFees` |  |  |  |  |  |  |  |  |  | — |
| `delivery.saveWeightRule` |  |  |  |  |  |  |  |  |  | — |
| `delivery.send` | ✓ |  |  | ✓ | ✓ |  |  |  |  | `act:orders.send` |
| `delivery.statuses` |  |  |  |  |  |  |  |  |  | — |
| `delivery.stopdesks` | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | — |
| `delivery.sync` | ✓ |  |  | ✓ | ✓ |  |  |  |  | — |
| `delivery.syncOne` | ✓ | ✓ | ✓ | ✓ |  |  |  |  | ✓ | `act:suivi.swap` |
| `delivery.test` |  |  |  |  |  |  |  |  |  | — |
| `delivery.tournee` | ✓ |  |  | ✓ | ✓ | ✓ |  |  |  | — |
| `delivery.webhookOff` |  |  |  |  |  |  |  |  |  | — |
| `delivery.webhookOn` |  |  |  |  |  |  |  |  |  | — |
| `delivery.zr` |  |  |  |  |  |  |  |  |  | — |
| `dellal.answer` |  |  |  |  |  |  |  |  |  | — |
| `dellal.autoOrders` |  |  |  |  |  |  |  |  |  | — |
| `dellal.catchUp` |  |  |  |  |  |  |  |  |  | — |
| `dellal.conversation` | ✓ | ✓ | ✓ |  |  |  |  |  | ✓ | — |
| `dellal.edited` |  |  |  |  |  |  |  |  |  | — |
| `dellal.followUps` |  |  |  |  |  |  |  |  |  | — |
| `dellal.history` |  |  |  |  |  |  |  |  |  | — |
| `dellal.inbox` | ✓ | ✓ | ✓ |  |  |  |  |  | ✓ | — |
| `dellal.lahja.add` | ✓ | ✓ | ✓ |  |  |  |  |  | ✓ | — |
| `dellal.lahja.list` | ✓ | ✓ | ✓ |  |  |  |  |  | ✓ | — |
| `dellal.lahja.remove` | ✓ | ✓ | ✓ |  |  |  |  |  | ✓ | — |
| `dellal.metaName` |  |  |  |  |  |  |  |  |  | — |
| `dellal.outside` |  |  |  |  |  |  |  |  |  | — |
| `dellal.photoFile` |  |  |  |  |  |  |  |  |  | — |
| `dellal.reacted` |  |  |  |  |  |  |  |  |  | — |
| `dellal.receive` |  |  |  |  |  |  |  |  |  | — |
| `dellal.referral` |  |  |  |  |  |  |  |  |  | — |
| `dellal.reply` | ✓ | ✓ | ✓ |  |  |  |  |  | ✓ | `act:dellal.reply` |
| `dellal.rotateVerifyToken` |  |  |  |  |  |  |  |  |  | — |
| `dellal.routing` |  |  |  |  |  |  |  |  |  | — |
| `dellal.setMode` | ✓ | ✓ | ✓ |  |  |  |  |  | ✓ | `act:dellal.reply` |
| `dellal.settings.get` |  |  |  |  |  |  |  |  |  | — |
| `dellal.settings.save` |  |  |  |  |  |  |  |  |  | — |
| `dellal.stats` | ✓ | ✓ | ✓ |  |  |  |  |  | ✓ | — |
| `dellal.test` | ✓ | ✓ | ✓ |  |  |  |  |  | ✓ | — |
| `dellal.unsent` |  |  |  |  |  |  |  |  |  | — |
| `dellal.voice.read` | ✓ | ✓ | ✓ |  |  |  |  |  | ✓ | — |
| `depot.alertConfig` |  |  |  |  |  |  |  |  |  | — |
| `depot.alertConfigSet` |  |  |  |  |  |  |  |  |  | — |
| `depot.alertMine` | ✓ |  |  |  | ✓ |  |  |  |  | — |
| `depot.alertNoLabel` | ✓ |  |  |  | ✓ |  |  |  |  | — |
| `depot.alertScan` | ✓ |  |  |  | ✓ |  |  |  |  | — |
| `depot.alerts` | ✓ |  |  |  | ✓ |  |  |  |  | — |
| `depot.assign` | ✓ |  |  |  | ✓ |  |  |  |  | — |
| `depot.assignCancel` | ✓ |  |  |  | ✓ |  |  |  |  | — |
| `depot.cancelDone` | ✓ |  |  |  | ✓ |  |  |  |  | — |
| `depot.companies` | ✓ |  |  |  | ✓ |  |  |  |  | — |
| `depot.counts` | ✓ |  |  |  | ✓ |  |  |  |  | — |
| `depot.dispatch` | ✓ |  |  |  | ✓ |  |  |  |  | `act:depot.dispatch` |
| `depot.dispatchAlerts` | ✓ |  |  |  | ✓ |  |  |  |  | — |
| `depot.dropOff` | ✓ |  |  |  | ✓ |  |  |  |  | `act:depot.dispatch` |
| `depot.find` | ✓ |  |  |  | ✓ |  |  |  |  | — |
| `depot.late` | ✓ |  |  |  | ✓ |  |  |  |  | `tab:depot/stats` |
| `depot.noStock` | ✓ | ✓ | ✓ |  | ✓ |  |  |  | ✓ | — |
| `depot.pick` | ✓ |  |  |  | ✓ |  |  |  |  | `act:depot.prepare` |
| `depot.pickDone` | ✓ |  |  |  | ✓ |  |  |  |  | `act:depot.prepare` |
| `depot.pickList` | ✓ |  |  |  | ✓ |  |  |  |  | — |
| `depot.pickUndo` | ✓ |  |  |  | ✓ |  |  |  |  | `act:depot.prepare` |
| `depot.pushRun` |  |  |  |  |  |  |  |  |  | — |
| `depot.ready` | ✓ |  |  |  | ✓ |  |  |  |  | `act:depot.prepare` |
| `depot.receiveReturn` | ✓ |  |  |  | ✓ |  |  |  |  | `act:depot.returns` |
| `depot.recount` | ✓ |  |  |  | ✓ |  |  |  |  | `act:stock.move` |
| `depot.resend` | ✓ |  |  |  | ✓ |  |  |  |  | `act:depot.dispatch` |
| `depot.resetTestParcels` | ✓ |  |  |  | ✓ |  |  |  |  | — |
| `depot.restock` | ✓ |  |  |  | ✓ |  |  |  |  | `act:depot.returns` |
| `depot.restockDone` | ✓ |  |  |  | ✓ |  |  |  |  | `act:depot.returns` |
| `depot.scan` | ✓ |  |  |  | ✓ |  |  |  |  | — |
| `depot.stats` | ✓ |  |  |  | ✓ |  |  |  |  | `tab:depot/stats` |
| `depot.statsOn` | ✓ |  |  |  | ✓ |  |  |  |  | `tab:depot/stats` |
| `depot.testParcels` | ✓ |  |  |  | ✓ |  |  |  |  | — |
| `depot.toAssign` | ✓ |  |  |  | ✓ |  |  |  |  | — |
| `depot.unassign` | ✓ |  |  |  | ✓ |  |  |  |  | — |
| `faults.contest` | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | — |
| `faults.decide` | ✓ |  |  |  |  |  |  |  |  | — |
| `faults.depot` | ✓ |  |  |  | ✓ |  |  |  |  | `tab:depot/erreurs` |
| `faults.forOrders` | ✓ | ✓ | ✓ | ✓ | ✓ |  |  |  | ✓ | `tab:commandes/annulees` |
| `faults.mine` | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | — |
| `faults.order` | ✓ | ✓ | ✓ | ✓ | ✓ |  |  | ✓ | ✓ | — |
| `faults.report` | ✓ | ✓ | ✓ | ✓ | ✓ |  |  | ✓ | ✓ | — |
| `faults.summary` | ✓ | ✓ | ✓ | ✓ | ✓ |  |  |  | ✓ | `tab:commandes/annulees` |
| `filters.options` | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | — |
| `inbox.list` | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | — |
| `inbox.read` | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | — |
| `inbox.readAll` | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | — |
| `inbox.run` |  |  |  |  |  |  |  |  |  | — |
| `landing.addImage` | ✓ |  |  |  |  |  | ✓ |  |  | `page:landing` and `act:landing.edit` |
| `landing.addW320` | ✓ |  |  |  |  |  | ✓ |  |  | `page:landing` and `act:landing.edit` |
| `landing.aiTitle` | ✓ |  |  |  |  |  | ✓ |  |  | `page:landing` and `act:landing.edit` |
| `landing.attackTest` | ✓ |  |  |  |  |  | ✓ |  |  | `page:landing` |
| `landing.blocked` | ✓ | ✓ | ✓ |  |  |  | ✓ |  | ✓ | — |
| `landing.capture` |  |  |  |  |  |  |  |  |  | `page:landing` |
| `landing.code` | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | — |
| `landing.context` | ✓ |  |  |  |  |  | ✓ |  |  | `page:landing` |
| `landing.convertLead` | ✓ | ✓ | ✓ |  |  |  | ✓ |  | ✓ | `act:landing.protect` |
| `landing.counts` | ✓ | ✓ | ✓ |  |  |  | ✓ |  | ✓ | — |
| `landing.coverage` | ✓ |  |  |  | ✓ |  | ✓ |  |  | — |
| `landing.dismiss` | ✓ | ✓ | ✓ |  |  |  | ✓ |  | ✓ | `act:landing.protect` |
| `landing.dismissLead` | ✓ | ✓ | ✓ |  |  |  | ✓ |  | ✓ | `act:landing.protect` |
| `landing.duplicate` | ✓ |  |  |  |  |  | ✓ |  |  | `page:landing` |
| `landing.eventQuality` | ✓ |  |  |  |  |  | ✓ |  |  | `page:landing` |
| `landing.eventStats` | ✓ |  |  |  |  |  | ✓ |  |  | `page:landing` |
| `landing.events` | ✓ |  |  |  |  |  | ✓ |  |  | `page:landing` |
| `landing.freeSlug` | ✓ |  |  |  |  |  | ✓ |  |  | `page:landing` |
| `landing.get` | ✓ |  |  |  |  |  | ✓ |  |  | `page:landing` |
| `landing.groupDraft` | ✓ |  |  |  |  |  | ✓ |  |  | `page:landing` |
| `landing.groupDuplicate` | ✓ |  |  |  |  |  | ✓ |  |  | `page:landing` |
| `landing.groupRemove` | ✓ |  |  |  |  |  | ✓ |  |  | `page:landing` and `act:landing.edit` |
| `landing.groupSave` | ✓ |  |  |  |  |  | ✓ |  |  | `page:landing` and `act:landing.edit` |
| `landing.groupSlug` | ✓ |  |  |  |  |  | ✓ |  |  | `page:landing` |
| `landing.groups` | ✓ |  |  |  |  |  | ✓ |  |  | `page:landing` |
| `landing.hdPhoto` |  |  |  |  |  |  |  |  |  | `page:landing` |
| `landing.html` |  |  |  |  |  |  |  |  |  | `page:landing` |
| `landing.icon` |  |  |  |  |  |  |  |  |  | `page:landing` |
| `landing.ignore` | ✓ |  |  |  |  |  | ✓ |  |  | `page:landing` and `act:landing.edit` |
| `landing.image` |  |  |  |  |  |  |  |  |  | `page:landing` |
| `landing.leads` | ✓ | ✓ | ✓ |  |  |  | ✓ |  | ✓ | — |
| `landing.links.set` |  |  |  |  |  |  |  |  |  | `page:landing` |
| `landing.list` | ✓ |  |  |  |  |  | ✓ |  |  | `page:landing` |
| `landing.lists.add` |  |  |  |  |  |  |  |  |  | `page:landing` |
| `landing.lists.get` |  |  |  |  |  |  |  |  |  | `page:landing` |
| `landing.lists.remove` |  |  |  |  |  |  |  |  |  | `page:landing` |
| `landing.lists.save` |  |  |  |  |  |  |  |  |  | `page:landing` |
| `landing.llms` |  |  |  |  |  |  |  |  |  | `page:landing` |
| `landing.markDevice` | ✓ | ✓ | ✓ |  |  |  | ✓ |  | ✓ | `act:landing.protect` |
| `landing.missing` | ✓ |  |  |  |  |  | ✓ |  |  | `page:landing` |
| `landing.optin` |  |  |  |  |  |  |  |  |  | `page:landing` |
| `landing.pixelRemove` | ✓ |  |  |  |  |  | ✓ |  |  | `page:landing` and `act:landing.edit` |
| `landing.pixelSave` | ✓ |  |  |  |  |  | ✓ |  |  | `page:landing` and `act:landing.edit` |
| `landing.pixels` | ✓ |  |  |  |  |  | ✓ |  |  | `page:landing` |
| `landing.pixelsSync` | ✓ |  |  |  |  |  | ✓ |  |  | `page:landing` |
| `landing.preview` | ✓ |  |  |  |  |  | ✓ |  |  | `page:landing` |
| `landing.productPhoto` |  |  |  |  |  |  |  |  |  | `page:landing` |
| `landing.products` | ✓ |  |  |  |  |  | ✓ |  |  | `page:landing` |
| `landing.protection` | ✓ | ✓ | ✓ |  |  |  | ✓ |  | ✓ | — |
| `landing.quickCreate` | ✓ |  |  |  |  |  | ✓ |  |  | `page:landing` or `tab:marketing/catalogue` and `act:landing.edit` |
| `landing.remove` | ✓ |  |  |  |  |  | ✓ |  |  | `page:landing` and `act:landing.edit` |
| `landing.restore` | ✓ | ✓ | ✓ |  |  |  | ✓ |  | ✓ | `act:landing.protect` |
| `landing.retryEvents` | ✓ |  |  |  |  |  | ✓ |  |  | `page:landing` |
| `landing.run` |  |  |  |  |  |  |  |  |  | `page:landing` |
| `landing.save` | ✓ |  |  |  |  |  | ✓ |  |  | `page:landing` and `act:landing.edit` |
| `landing.seen` |  |  |  |  |  |  |  |  |  | `page:landing` |
| `landing.settings.get` | ✓ |  |  |  |  |  | ✓ |  |  | `page:landing` |
| `landing.settings.save` | ✓ |  |  |  |  |  | ✓ |  |  | `page:landing` and `act:landing.edit` |
| `landing.store` | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | — |
| `landing.submit` |  |  |  |  |  |  |  |  |  | `page:landing` |
| `landing.tests` | ✓ | ✓ | ✓ |  |  |  | ✓ |  | ✓ | — |
| `landing.why.get` | ✓ |  |  |  |  |  | ✓ |  |  | `page:landing` |
| `landing.why.save` | ✓ |  |  |  |  |  | ✓ |  |  | `page:landing` |
| `leads.catchUp` |  |  |  |  |  |  |  |  |  | `tab:marketing/formulaires` |
| `leads.create` | ✓ |  |  |  |  |  | ✓ |  |  | `tab:marketing/formulaires` and `act:leads.fix` |
| `leads.feed` | ✓ |  |  |  |  |  | ✓ |  |  | `tab:marketing/formulaires` |
| `leads.fix` | ✓ |  |  |  |  |  | ✓ |  |  | `tab:marketing/formulaires` and `act:leads.fix` |
| `leads.formSave` | ✓ |  |  |  |  |  | ✓ |  |  | `tab:marketing/formulaires` and `act:leads.fix` |
| `leads.ignore` | ✓ |  |  |  |  |  | ✓ |  |  | `tab:marketing/formulaires` and `act:leads.fix` |
| `leads.products` | ✓ |  |  |  |  |  | ✓ |  |  | `tab:marketing/formulaires` |
| `leads.receive` |  |  |  |  |  |  |  |  |  | `tab:marketing/formulaires` |
| `leads.retry` | ✓ |  |  |  |  |  | ✓ |  |  | `tab:marketing/formulaires` and `act:leads.fix` |
| `leads.syncForms` | ✓ |  |  |  |  |  | ✓ |  |  | `tab:marketing/formulaires` |
| `livreur.messages` | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | — |
| `livreur.messagesSet` |  |  |  |  |  |  |  |  |  | — |
| `making.list` | ✓ |  |  |  | ✓ |  |  |  |  | — |
| `making.make` | ✓ |  |  |  | ✓ |  |  |  |  | — |
| `making.saveRecipe` | ✓ |  |  |  | ✓ |  |  |  |  | — |
| `management.agentScores` |  |  |  |  |  |  |  |  |  | — |
| `management.billingPropose` | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | — |
| `management.billingTargets` | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | — |
| `management.bonusAssign` |  |  |  |  |  |  |  |  |  | — |
| `management.bonusClone` |  |  |  |  |  |  |  |  |  | — |
| `management.bonusDelete` |  |  |  |  |  |  |  |  |  | — |
| `management.bonusOfferAgent` |  |  |  |  |  |  |  |  |  | — |
| `management.bonusRespond` |  |  |  |  |  |  |  |  |  | — |
| `management.bonusSave` |  |  |  |  |  |  |  |  |  | — |
| `management.bonuses` |  |  |  |  |  |  |  |  |  | — |
| `management.chargeAdd` |  |  |  |  |  |  |  |  |  | — |
| `management.chargeDelete` |  |  |  |  |  |  |  |  |  | — |
| `management.myBonuses` | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | — |
| `management.netProfit` |  |  |  |  |  |  |  |  |  | — |
| `management.payroll` |  |  |  |  |  |  |  |  |  | — |
| `management.payrollClose` |  |  |  |  |  |  |  |  |  | — |
| `management.planArchive` | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | — |
| `management.planAssign` |  |  |  |  |  |  |  |  |  | — |
| `management.planClone` | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | — |
| `management.planDelete` | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | — |
| `management.planPreview` | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | — |
| `management.planSave` | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | — |
| `management.plans` | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | — |
| `management.rolePlans` | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | — |
| `me.delete` | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | — |
| `me.get` | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | — |
| `me.invite` | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | — |
| `me.language` | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | — |
| `me.password` | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | — |
| `me.referrals` | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | — |
| `me.seen` | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | — |
| `me.setUi` | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | — |
| `me.ui` | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | — |
| `me.update` | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | — |
| `metacatalog.add` | ✓ |  |  |  |  |  | ✓ |  |  | `tab:marketing/catalogue` and `act:catalog.send` |
| `metacatalog.board` | ✓ |  |  |  |  |  | ✓ |  |  | `tab:marketing/catalogue` |
| `metacatalog.deleteCatalog` | ✓ |  |  |  |  |  |  |  |  | `tab:marketing/catalogue` and `act:catalog.send` |
| `metacatalog.guard` | ✓ |  |  |  |  |  | ✓ |  |  | `tab:marketing/catalogue` |
| `metacatalog.image` |  |  |  |  |  |  |  |  |  | `tab:marketing/catalogue` |
| `metacatalog.listAuto` | ✓ |  |  |  |  |  | ✓ |  |  | `tab:marketing/catalogue` and `act:catalog.send` |
| `metacatalog.listRemove` | ✓ |  |  |  |  |  | ✓ |  |  | `tab:marketing/catalogue` and `act:catalog.send` |
| `metacatalog.listSave` | ✓ |  |  |  |  |  | ✓ |  |  | `tab:marketing/catalogue` and `act:catalog.send` |
| `metacatalog.photo` | ✓ |  |  |  |  |  | ✓ |  |  | `tab:marketing/catalogue` |
| `metacatalog.product` | ✓ |  |  |  |  |  | ✓ |  |  | `tab:marketing/catalogue` |
| `metacatalog.productGuard` | ✓ |  |  |  |  |  | ✓ |  |  | `tab:marketing/catalogue` |
| `metacatalog.remove` | ✓ |  |  |  |  |  | ✓ |  |  | `tab:marketing/catalogue` and `act:catalog.send` |
| `metacatalog.results` | ✓ |  |  |  |  |  | ✓ |  |  | `tab:marketing/catalogue` |
| `metacatalog.run` |  |  |  |  |  |  |  |  |  | `tab:marketing/catalogue` |
| `metacatalog.send` | ✓ |  |  |  |  |  | ✓ |  |  | `tab:marketing/catalogue` and `act:catalog.send` |
| `metacatalog.tiktok` | ✓ |  |  |  |  |  | ✓ |  |  | `tab:marketing/catalogue` and `act:catalog.send` |
| `mk.adset` | ✓ |  |  |  |  |  | ✓ |  |  | `tab:marketing/marketer` |
| `mk.assign` | ✓ |  |  |  |  |  |  |  |  | `tab:marketing/marketer` |
| `mk.force` | ✓ |  |  |  |  |  |  |  |  | `tab:marketing/marketer` |
| `mk.overview` | ✓ |  |  |  |  |  | ✓ |  |  | `tab:marketing/marketer` |
| `mk.pay` | ✓ |  |  |  |  |  |  |  |  | `tab:marketing/marketer` and `act:marketers.pay` |
| `mk.price` | ✓ |  |  |  |  |  |  |  |  | `tab:marketing/marketer` and `act:marketers.pay` |
| `mk.rules` | ✓ |  |  |  |  |  |  |  |  | `tab:marketing/marketer` |
| `mk.unpay` | ✓ |  |  |  |  |  |  |  |  | `tab:marketing/marketer` and `act:marketers.pay` |
| `modules.get` | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | — |
| `modules.set` |  |  |  |  |  |  |  |  |  | — |
| `notify.cases` | ✓ | ✓ | ✓ | ✓ |  |  |  |  | ✓ | — |
| `notify.feed` | ✓ | ✓ | ✓ | ✓ |  |  |  |  | ✓ | — |
| `notify.get` |  |  |  |  |  |  |  |  |  | — |
| `notify.hookAuth` |  |  |  |  |  |  |  |  |  | — |
| `notify.hookKey` |  |  |  |  |  |  |  |  |  | — |
| `notify.markSent` | ✓ | ✓ | ✓ | ✓ |  |  |  |  | ✓ | `act:notify.send` |
| `notify.preview` | ✓ | ✓ | ✓ | ✓ |  |  |  |  | ✓ | — |
| `notify.rotateHookKey` |  |  |  |  |  |  |  |  |  | — |
| `notify.run` |  |  |  |  |  |  |  |  |  | — |
| `notify.sendNow` | ✓ | ✓ | ✓ | ✓ |  |  |  |  | ✓ | `act:notify.send` |
| `notify.set` |  |  |  |  |  |  |  |  |  | — |
| `notify.settings.get` |  |  |  |  |  |  |  |  |  | — |
| `notify.settings.save` |  |  |  |  |  |  |  |  |  | — |
| `notify.skip` | ✓ | ✓ | ✓ | ✓ |  |  |  |  | ✓ | `act:notify.send` |
| `notify.smsEvent` |  |  |  |  |  |  |  |  |  | — |
| `notify.smsHooks` |  |  |  |  |  |  |  |  |  | — |
| `notify.stats` | ✓ | ✓ | ✓ | ✓ |  |  |  |  | ✓ | — |
| `notify.templates.check` |  |  |  |  |  |  |  |  |  | — |
| `notify.templates.submit` |  |  |  |  |  |  |  |  |  | — |
| `notify.test` |  |  |  |  |  |  |  |  |  | — |
| `notify.waStatus` |  |  |  |  |  |  |  |  |  | — |
| `orders.agencyNames` | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | — |
| `orders.assignAgent` | ✓ | ✓ | ✓ |  |  |  |  |  | ✓ | depends on the call |
| `orders.assignCompany` | ✓ | ✓ | ✓ | ✓ | ✓ |  |  |  | ✓ | — |
| `orders.assignManager` | ✓ | ✓ | ✓ |  |  |  |  |  | ✓ | depends on the call |
| `orders.cancelReport` | ✓ | ✓ | ✓ | ✓ | ✓ |  |  |  | ✓ | — |
| `orders.companyFees` | ✓ | ✓ | ✓ | ✓ | ✓ |  |  |  | ✓ | — |
| `orders.confirmCheck` | ✓ | ✓ | ✓ |  |  |  |  |  | ✓ | — |
| `orders.counts` | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | — |
| `orders.create` | ✓ | ✓ | ✓ | ✓ | ✓ |  |  |  | ✓ | `act:orders.create` |
| `orders.customerMessage` | ✓ | ✓ | ✓ |  |  |  |  |  | ✓ | — |
| `orders.delete` |  |  |  |  |  |  |  |  |  | — |
| `orders.deliveredReport` | ✓ |  |  | ✓ | ✓ |  |  |  |  | — |
| `orders.duplicate` | ✓ | ✓ | ✓ |  |  |  |  |  | ✓ | `act:orders.create` |
| `orders.events` | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | — |
| `orders.formData` | ✓ | ✓ | ✓ | ✓ | ✓ |  |  |  | ✓ | — |
| `orders.get` | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | — |
| `orders.giveAgency` | ✓ |  |  |  |  |  |  |  |  | `act:orders.give` |
| `orders.lastChange` | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | — |
| `orders.list` | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | — |
| `orders.logCall` | ✓ | ✓ | ✓ | ✓ |  | ✓ |  |  | ✓ | — |
| `orders.lookups` | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | — |
| `orders.lostWhy` | ✓ | ✓ | ✓ | ✓ | ✓ |  |  |  | ✓ | — |
| `orders.next` | ✓ | ✓ | ✓ |  |  |  |  |  | ✓ | — |
| `orders.note` | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | — |
| `orders.origin` | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | — |
| `orders.quote` | ✓ | ✓ | ✓ | ✓ | ✓ |  |  |  | ✓ | — |
| `orders.reasons` | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | — |
| `orders.reorderLink` | ✓ | ✓ | ✓ |  |  |  |  |  | ✓ | — |
| `orders.reorderPage` |  |  |  |  |  |  |  |  |  | — |
| `orders.setConf` | ✓ | ✓ | ✓ |  |  |  |  |  | ✓ | depends on the call |
| `orders.setFollow` | ✓ |  |  | ✓ | ✓ | ✓ |  |  |  | — |
| `orders.setSub` | ✓ |  |  | ✓ |  |  |  |  |  | — |
| `orders.setTracking` | ✓ |  |  | ✓ | ✓ |  |  |  |  | — |
| `orders.swapsOut` | ✓ | ✓ | ✓ | ✓ | ✓ |  |  |  | ✓ | — |
| `orders.sync` | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | — |
| `orders.twins` | ✓ | ✓ | ✓ |  |  |  |  |  | ✓ | — |
| `orders.uiMeta` | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | — |
| `orders.undo` | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | — |
| `orders.undoMany` | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | — |
| `orders.update` | ✓ | ✓ | ✓ | ✓ | ✓ |  |  |  | ✓ | — |
| `parcel.action` | ✓ |  |  | ✓ |  |  |  |  |  | `act:suivi.parcel` |
| `parcel.change` | ✓ | ✓ |  | ✓ |  |  |  |  |  | `act:suivi.parcel` |
| `parcel.changeCancel` | ✓ | ✓ |  | ✓ |  |  |  |  |  | `act:suivi.parcel` |
| `parcel.changeSync` | ✓ | ✓ |  | ✓ | ✓ |  |  |  |  | — |
| `parcel.info` | ✓ | ✓ | ✓ | ✓ | ✓ |  |  |  | ✓ | — |
| `parcel.wrongQty` | ✓ | ✓ |  | ✓ |  |  |  |  |  | `act:suivi.parcel` |
| `partners.acceptPrices` |  |  |  |  |  |  |  |  |  | `page:influenceurs` |
| `partners.add` | ✓ |  |  |  |  |  | ✓ |  |  | `page:influenceurs` and `act:partners.manage` |
| `partners.answer` |  |  |  |  |  |  |  |  |  | `page:influenceurs` |
| `partners.ask` | ✓ |  |  |  |  |  | ✓ |  |  | `page:influenceurs` and `act:partners.manage` |
| `partners.billPaid` |  |  |  |  |  |  |  |  |  | `page:influenceurs` |
| `partners.board` | ✓ |  |  |  |  |  | ✓ |  |  | `page:influenceurs` |
| `partners.cancel` |  |  |  |  |  |  |  |  |  | `page:influenceurs` |
| `partners.decideBonus` |  |  |  |  |  |  |  |  |  | `page:influenceurs` |
| `partners.decidePlan` |  |  |  |  |  |  |  |  |  | `page:influenceurs` |
| `partners.end` |  |  |  |  |  |  |  |  |  | `page:influenceurs` |
| `partners.find` |  |  |  |  |  |  |  |  |  | `page:influenceurs` |
| `partners.home` |  |  |  |  |  |  |  |  |  | `page:influenceurs` |
| `partners.link` |  |  |  |  |  |  |  |  |  | `page:influenceurs` |
| `partners.lookup` | ✓ |  |  |  |  |  | ✓ |  |  | `page:influenceurs` |
| `partners.note` | ✓ |  |  |  |  |  | ✓ |  |  | `page:influenceurs` and `act:partners.manage` |
| `partners.orderRouting` |  |  |  |  |  |  |  |  |  | `page:influenceurs` |
| `partners.pro.search` |  |  |  |  |  |  |  |  |  | `page:influenceurs` |
| `partners.refresh` | ✓ |  |  |  |  |  | ✓ |  |  | `page:influenceurs` |
| `partners.request` |  |  |  |  |  |  |  |  |  | `page:influenceurs` |
| `partners.requestBonus` |  |  |  |  |  |  |  |  |  | `page:influenceurs` |
| `partners.revoke` | ✓ |  |  |  |  |  | ✓ |  |  | `page:influenceurs` and `act:partners.manage` |
| `partners.routeOrder` |  |  |  |  |  |  |  |  |  | `page:influenceurs` |
| `partners.setWork` |  |  |  |  |  |  |  |  |  | `page:influenceurs` |
| `pay.access` |  |  |  |  |  |  |  |  |  | — |
| `pay.accessSet` |  |  |  |  |  |  |  |  |  | — |
| `pay.answer` | ✓ | ✓ | ✓ | ✓ | ✓ |  | ✓ |  | ✓ | — |
| `pay.ask` | ✓ | ✓ | ✓ | ✓ | ✓ |  | ✓ |  | ✓ | depends on the call |
| `pay.askCancel` | ✓ | ✓ | ✓ | ✓ | ✓ |  | ✓ |  | ✓ | depends on the call |
| `pay.assign` | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | — |
| `pay.board` | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | — |
| `pay.cancel` |  |  |  |  |  |  |  |  |  | — |
| `pay.history` | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | — |
| `pay.mine` | ✓ | ✓ | ✓ | ✓ | ✓ |  | ✓ |  | ✓ | — |
| `pay.month` | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | — |
| `pay.mySlip` | ✓ | ✓ | ✓ | ✓ | ✓ |  | ✓ |  | ✓ | — |
| `pay.noPlan` | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | — |
| `pay.noPlanPush` |  |  |  |  |  |  |  |  |  | — |
| `pay.pay` |  |  |  |  |  |  |  |  |  | — |
| `pay.person` | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | — |
| `pay.planChoices` | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | — |
| `pay.refuse` | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | — |
| `pay.rows` | ✓ | ✓ | ✓ | ✓ | ✓ |  | ✓ |  | ✓ | — |
| `pay.settings` | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | — |
| `pay.slip` | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | — |
| `pay.stopFrom` | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | — |
| `pay.teamPlans` | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | — |
| `photos.add` | ✓ |  |  |  | ✓ |  |  |  |  | `act:stock.products` |
| `photos.list` | ✓ |  |  |  | ✓ |  |  |  |  | — |
| `photos.page` |  |  |  |  |  |  |  |  |  | — |
| `photos.remove` | ✓ |  |  |  | ✓ |  |  |  |  | `act:stock.products` |
| `photos.update` | ✓ |  |  |  | ✓ |  |  |  |  | `act:stock.products` |
| `pickup.add` | ✓ |  |  |  | ✓ |  |  |  |  | `act:depot.pickup` |
| `pickup.create` | ✓ |  |  |  | ✓ |  |  |  |  | `act:depot.pickup` |
| `pickup.createMany` | ✓ |  |  |  | ✓ |  |  |  |  | `act:depot.pickup` |
| `pickup.drop` | ✓ |  |  |  | ✓ |  |  |  |  | `act:depot.pickup` |
| `pickup.label` | ✓ |  |  | ✓ | ✓ |  |  |  |  | — |
| `pickup.overview` | ✓ |  |  | ✓ | ✓ |  |  |  |  | — |
| `pickup.parcels` | ✓ |  |  | ✓ | ✓ |  |  |  |  | — |
| `pickup.remove` | ✓ |  |  |  | ✓ |  |  |  |  | `act:depot.pickup` |
| `pickup.sync` | ✓ |  |  | ✓ | ✓ |  |  |  |  | — |
| `pickup.waiting` | ✓ |  |  | ✓ | ✓ |  |  |  |  | — |
| `pilot.get` | ✓ | ✓ | ✓ | ✓ | ✓ |  |  |  | ✓ | — |
| `pilot.preview` | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | — |
| `pilot.run` |  |  |  |  |  |  |  |  |  | — |
| `pilot.save` | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | — |
| `pilot.test` | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | — |
| `pipeline.absent` | ✓ | ✓ | ✓ |  | ✓ |  |  |  | ✓ | `page:rdvs` or `page:pos` and `act:pipeline.door` |
| `pipeline.accord` | ✓ | ✓ | ✓ |  |  |  |  |  | ✓ | `page:filtre` or `page:qualifies` or `page:rdvs` or `page:nego` or `page:closes` and `act:pipeline.close` |
| `pipeline.add` | ✓ | ✓ | ✓ |  |  |  |  |  | ✓ | `page:filtre` or `page:qualifies` or `page:rdvs` or `page:nego` or `page:closes` and `act:pipeline.add` |
| `pipeline.agenda` | ✓ | ✓ | ✓ |  | ✓ |  |  |  | ✓ | `page:filtre` or `page:qualifies` or `page:rdvs` or `page:nego` or `page:closes` and `tab:rdvs/agenda` |
| `pipeline.answer` | ✓ | ✓ | ✓ |  |  |  |  |  | ✓ | `page:filtre` or `page:qualifies` or `page:rdvs` or `page:nego` or `page:closes` and `act:pipeline.filter` |
| `pipeline.book` | ✓ | ✓ | ✓ |  |  |  |  |  | ✓ | `page:filtre` or `page:qualifies` or `page:rdvs` or `page:nego` or `page:closes` and `act:pipeline.close` |
| `pipeline.call` | ✓ | ✓ | ✓ |  |  |  |  |  | ✓ | `page:filtre` or `page:qualifies` or `page:rdvs` or `page:nego` or `page:closes` and depends on the call |
| `pipeline.came` | ✓ | ✓ | ✓ |  | ✓ |  |  |  | ✓ | `page:rdvs` or `page:pos` and `act:pipeline.door` |
| `pipeline.door` | ✓ | ✓ | ✓ |  | ✓ |  |  |  | ✓ | `page:rdvs` or `page:pos` |
| `pipeline.filterSave` | ✓ | ✓ |  |  |  |  |  |  |  | `page:filtre` or `page:qualifies` or `page:rdvs` or `page:nego` or `page:closes` and `tab:filtre/reglages` |
| `pipeline.get` | ✓ | ✓ | ✓ |  |  |  |  |  | ✓ | `page:filtre` or `page:qualifies` or `page:rdvs` or `page:nego` or `page:closes` |
| `pipeline.home` | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | `page:accueil` or `page:filtre` or `page:qualifies` or `page:rdvs` or `page:nego` or `page:closes` |
| `pipeline.list` | ✓ | ✓ | ✓ |  |  |  |  |  | ✓ | `page:filtre` or `page:qualifies` or `page:rdvs` or `page:nego` or `page:closes` |
| `pipeline.lose` | ✓ | ✓ | ✓ |  |  |  |  |  | ✓ | `page:filtre` or `page:qualifies` or `page:rdvs` or `page:nego` or `page:closes` and `act:pipeline.close` |
| `pipeline.negoSave` | ✓ | ✓ |  |  |  |  |  |  |  | `page:filtre` or `page:qualifies` or `page:rdvs` or `page:nego` or `page:closes` and `tab:nego/reglages` |
| `pipeline.negotiate` | ✓ | ✓ | ✓ |  |  |  |  |  | ✓ | `page:filtre` or `page:qualifies` or `page:rdvs` or `page:nego` or `page:closes` and `act:pipeline.close` |
| `pipeline.note` | ✓ | ✓ | ✓ |  |  |  |  |  | ✓ | `page:filtre` or `page:qualifies` or `page:rdvs` or `page:nego` or `page:closes` |
| `pipeline.paid` | ✓ |  |  |  | ✓ |  |  |  |  | `page:rdvs` or `page:nego` or `page:pos` and `act:pipeline.paid` |
| `pipeline.paySaid` | ✓ | ✓ | ✓ |  |  |  |  |  | ✓ | `page:filtre` or `page:qualifies` or `page:rdvs` or `page:nego` or `page:closes` and `act:pipeline.close` |
| `pipeline.qualify` | ✓ | ✓ | ✓ |  |  |  |  |  | ✓ | `page:filtre` or `page:qualifies` or `page:rdvs` or `page:nego` or `page:closes` and `act:pipeline.filter` |
| `pipeline.reminded` | ✓ | ✓ | ✓ |  |  |  |  |  | ✓ | `page:filtre` or `page:qualifies` or `page:rdvs` or `page:nego` or `page:closes` and `act:pipeline.close` |
| `pipeline.reminderSave` | ✓ | ✓ |  |  |  |  |  |  |  | `page:filtre` or `page:qualifies` or `page:rdvs` or `page:nego` or `page:closes` and `tab:rdvs/reglages` |
| `pipeline.reopen` | ✓ | ✓ | ✓ |  |  |  |  |  | ✓ | `page:filtre` or `page:qualifies` or `page:rdvs` or `page:nego` or `page:closes` and depends on the call |
| `pipeline.scriptSave` | ✓ | ✓ |  |  |  |  |  |  |  | `page:filtre` or `page:qualifies` or `page:rdvs` or `page:nego` or `page:closes` and `tab:qualifies/reglages` |
| `pipeline.sessionArchive` | ✓ | ✓ |  |  |  |  |  |  |  | `page:filtre` or `page:qualifies` or `page:rdvs` or `page:nego` or `page:closes` and `tab:rdvs/reglages` |
| `pipeline.sessionSave` | ✓ | ✓ |  |  |  |  |  |  |  | `page:filtre` or `page:qualifies` or `page:rdvs` or `page:nego` or `page:closes` and `tab:rdvs/reglages` |
| `pipeline.sessions` | ✓ | ✓ | ✓ |  |  |  |  |  | ✓ | `page:filtre` or `page:qualifies` or `page:rdvs` or `page:nego` or `page:closes` |
| `pipeline.sessionsAll` | ✓ | ✓ |  |  |  |  |  |  |  | `page:filtre` or `page:qualifies` or `page:rdvs` or `page:nego` or `page:closes` and `tab:rdvs/reglages` |
| `pipeline.settings` | ✓ | ✓ | ✓ |  |  |  |  |  | ✓ | `page:filtre` or `page:qualifies` or `page:rdvs` or `page:nego` or `page:closes` |
| `pipeline.unqualify` | ✓ | ✓ | ✓ |  |  |  |  |  | ✓ | `page:filtre` or `page:qualifies` or `page:rdvs` or `page:nego` or `page:closes` and `act:pipeline.filter` |
| `pos.cancel` | ✓ |  |  |  |  |  |  |  |  | `page:pos` and `act:pos.cancel` |
| `pos.client` | ✓ |  |  |  | ✓ |  |  |  |  | `page:pos` |
| `pos.clientNew` | ✓ |  |  |  | ✓ |  |  |  |  | `page:pos` and `act:pos.sell` |
| `pos.close` | ✓ |  |  |  | ✓ |  |  |  |  | `page:pos` and `act:pos.sell` |
| `pos.drawer` | ✓ |  |  |  | ✓ |  |  |  |  | `page:pos` |
| `pos.open` | ✓ |  |  |  | ✓ |  |  |  |  | `page:pos` and `act:pos.sell` |
| `pos.sales` | ✓ |  |  |  | ✓ |  |  |  |  | `page:pos` |
| `pos.sell` | ✓ |  |  |  | ✓ |  |  |  |  | `page:pos` and `act:pos.sell` |
| `pos.settings` | ✓ |  |  |  |  |  |  |  |  | `page:pos` |
| `pos.state` | ✓ |  |  |  | ✓ |  |  |  |  | `page:pos` |
| `prefs.get` | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | — |
| `prefs.set` |  |  |  |  |  |  |  |  |  | — |
| `prefs.setAlertStart` |  |  |  |  |  |  |  |  |  | — |
| `promo.check` | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | — |
| `promo.codes` | ✓ | ✓ | ✓ |  |  |  | ✓ |  | ✓ | — |
| `promo.mark` | ✓ |  |  |  |  |  | ✓ |  |  | `page:codepromo` or `page:cm` or `tab:marketing/publicite` and `act:promo.settings` |
| `promo.markPost` | ✓ |  |  |  |  |  | ✓ |  |  | `page:codepromo` or `page:cm` or `tab:marketing/publicite` and `act:promo.settings` |
| `promo.marks` | ✓ |  |  |  |  |  | ✓ |  |  | `page:codepromo` or `page:cm` or `tab:marketing/publicite` |
| `promo.settings.get` | ✓ |  |  |  |  |  | ✓ |  |  | `page:codepromo` |
| `promo.settings.save` | ✓ |  |  |  |  |  | ✓ |  |  | `page:codepromo` and `act:promo.settings` |
| `promo.stats` | ✓ |  |  |  |  |  | ✓ |  |  | `page:codepromo` |
| `purchases.approve` | ✓ | ✓ |  |  |  |  |  |  |  | `act:stock.approve` |
| `purchases.create` | ✓ |  |  |  | ✓ |  |  |  |  | `act:stock.purchases` |
| `purchases.drop` | ✓ | ✓ |  |  | ✓ |  |  |  |  | — |
| `purchases.get` | ✓ |  |  |  | ✓ |  |  |  |  | — |
| `purchases.list` | ✓ |  |  |  | ✓ |  |  |  |  | — |
| `purchases.pay` | ✓ |  |  |  | ✓ |  |  |  |  | `act:stock.purchases` |
| `purchases.refuse` | ✓ | ✓ |  |  |  |  |  |  |  | `act:stock.approve` |
| `push.ack` |  |  |  |  |  |  |  |  |  | — |
| `push.key` | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | — |
| `push.subscribe` | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | — |
| `push.test` | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | — |
| `push.unsubscribe` | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | — |
| `rdv.add` | ✓ | ✓ | ✓ |  |  |  |  |  | ✓ | `page:rendezvous` and `act:rdv.handle` |
| `rdv.list` | ✓ | ✓ | ✓ |  |  |  |  |  | ✓ | `page:rendezvous` |
| `rdv.overview` | ✓ | ✓ | ✓ |  |  |  |  |  | ✓ | `page:rendezvous` |
| `rdv.sessionDelete` | ✓ |  |  |  |  |  |  |  |  | `page:rendezvous` and `act:rdv.sessions` |
| `rdv.sessionSave` | ✓ |  |  |  |  |  |  |  |  | `page:rendezvous` and `act:rdv.sessions` |
| `rdv.sessions` | ✓ | ✓ | ✓ |  |  |  |  |  | ✓ | `page:rendezvous` |
| `rdv.set` | ✓ | ✓ | ✓ |  |  |  |  |  | ✓ | `page:rendezvous` and `act:rdv.handle` |
| `referral.rules` |  |  |  |  |  |  |  |  |  | — |
| `rights.get` |  |  |  |  |  |  |  |  |  | — |
| `rights.save` |  |  |  |  |  |  |  |  |  | — |
| `roles.custom.delete` | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | — |
| `roles.custom.list` | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | — |
| `roles.custom.save` | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | — |
| `sav.catalog` | ✓ | ✓ | ✓ | ✓ | ✓ |  |  | ✓ | ✓ | `page:sav` |
| `sav.create` | ✓ | ✓ | ✓ | ✓ | ✓ |  |  | ✓ | ✓ | `page:sav` and `act:sav.create` |
| `sav.exchange` | ✓ | ✓ | ✓ | ✓ | ✓ |  |  | ✓ | ✓ | `page:sav` and `act:sav.exchange` |
| `sav.fault` | ✓ | ✓ | ✓ | ✓ | ✓ |  |  | ✓ | ✓ | `page:sav` |
| `sav.faultPreview` | ✓ | ✓ | ✓ | ✓ | ✓ |  |  | ✓ | ✓ | `page:sav` |
| `sav.findOrder` | ✓ | ✓ | ✓ | ✓ | ✓ |  |  | ✓ | ✓ | `page:sav` |
| `sav.get` | ✓ | ✓ | ✓ | ✓ | ✓ |  |  | ✓ | ✓ | `page:sav` |
| `sav.kpis` | ✓ | ✓ | ✓ | ✓ | ✓ |  |  | ✓ | ✓ | `page:sav` |
| `sav.list` | ✓ | ✓ | ✓ | ✓ | ✓ |  |  | ✓ | ✓ | `page:sav` |
| `sav.orderInfo` | ✓ | ✓ | ✓ | ✓ | ✓ |  |  | ✓ | ✓ | `page:sav` |
| `sav.orderNote` | ✓ | ✓ | ✓ | ✓ | ✓ |  |  | ✓ | ✓ | `page:sav` |
| `sav.rate` | ✓ | ✓ | ✓ | ✓ | ✓ |  |  | ✓ | ✓ | `page:sav` |
| `sav.settle` | ✓ | ✓ | ✓ | ✓ | ✓ |  |  | ✓ | ✓ | `page:sav` and `act:sav.settle` |
| `sav.stats` | ✓ | ✓ | ✓ | ✓ | ✓ |  |  | ✓ | ✓ | `page:sav` |
| `sav.update` | ✓ | ✓ | ✓ | ✓ | ✓ |  |  | ✓ | ✓ | `page:sav` |
| `site.book` |  |  |  |  |  |  |  |  |  | `page:landing` |
| `site.get` | ✓ |  |  |  |  |  | ✓ |  |  | `page:landing` |
| `site.html` |  |  |  |  |  |  |  |  |  | `page:landing` |
| `site.publish` | ✓ |  |  |  |  |  | ✓ |  |  | `page:landing` and `act:landing.edit` |
| `site.save` | ✓ |  |  |  |  |  | ✓ |  |  | `page:landing` and `act:landing.edit` |
| `site.start` | ✓ |  |  |  |  |  | ✓ |  |  | `page:landing` and `act:landing.edit` |
| `site.ticket` |  |  |  |  |  |  |  |  |  | `page:landing` |
| `site.unpublish` | ✓ |  |  |  |  |  | ✓ |  |  | `page:landing` and `act:landing.edit` |
| `social.ads` |  |  |  |  |  |  |  |  |  | — |
| `social.adsKey` |  |  |  |  |  |  |  |  |  | — |
| `social.adsPick` |  |  |  |  |  |  |  |  |  | — |
| `social.dropOld` |  |  |  |  |  |  |  |  |  | — |
| `social.launchAccount` |  |  |  |  |  |  |  |  |  | — |
| `social.list` |  |  |  |  |  |  |  |  |  | — |
| `social.remove` |  |  |  |  |  |  |  |  |  | — |
| `social.scope` |  |  |  |  |  |  |  |  |  | — |
| `social.start` |  |  |  |  |  |  |  |  |  | — |
| `social.state` |  |  |  |  |  |  |  |  |  | — |
| `social.test` |  |  |  |  |  |  |  |  |  | — |
| `social.unuse` |  |  |  |  |  |  |  |  |  | — |
| `social.use` |  |  |  |  |  |  |  |  |  | — |
| `social.waFinish` |  |  |  |  |  |  |  |  |  | — |
| `social.waKey` |  |  |  |  |  |  |  |  |  | — |
| `social.waRemove` |  |  |  |  |  |  |  |  |  | — |
| `social.waSdk` |  |  |  |  |  |  |  |  |  | — |
| `spy.analyze` | ✓ |  |  |  |  |  | ✓ |  |  | `page:spy` |
| `spy.brief` | ✓ |  |  |  |  |  | ✓ |  |  | `page:spy` |
| `spy.compRemove` | ✓ |  |  |  |  |  | ✓ |  |  | `page:spy` |
| `spy.comps` | ✓ |  |  |  |  |  | ✓ |  |  | `page:spy` |
| `spy.findings` | ✓ |  |  |  |  |  | ✓ |  |  | `page:spy` |
| `spy.finish` | ✓ |  |  |  |  |  | ✓ |  |  | `page:spy` |
| `spy.follow` | ✓ |  |  |  |  |  | ✓ |  |  | `page:spy` |
| `spy.followed` | ✓ |  |  |  |  |  | ✓ |  |  | `page:spy` |
| `spy.hidden` | ✓ |  |  |  |  |  | ✓ |  |  | `page:spy` |
| `spy.hide` | ✓ |  |  |  |  |  | ✓ |  |  | `page:spy` |
| `spy.ingest` | ✓ |  |  |  |  |  | ✓ |  |  | `page:spy` |
| `spy.keep` | ✓ |  |  |  |  |  | ✓ |  |  | `page:spy` |
| `spy.keywords.save` | ✓ |  |  |  |  |  | ✓ |  |  | `page:spy` |
| `spy.keywords.suggest` | ✓ |  |  |  |  |  | ✓ |  |  | `page:spy` |
| `spy.libraryAd` | ✓ |  |  |  |  |  | ✓ |  |  | `page:spy` |
| `spy.libraryInfo` | ✓ |  |  |  |  |  | ✓ |  |  | `page:spy` |
| `spy.niche` | ✓ |  |  |  |  |  | ✓ |  |  | `page:spy` |
| `spy.products` | ✓ |  |  |  |  |  | ✓ |  |  | `page:spy` |
| `spy.scan` |  |  |  |  |  |  |  |  |  | `page:spy` |
| `spy.search` | ✓ |  |  |  |  |  | ✓ |  |  | `page:spy` |
| `spy.settings.get` | ✓ |  |  |  |  |  | ✓ |  |  | `page:spy` |
| `spy.settings.save` |  |  |  |  |  |  |  |  |  | `page:spy` |
| `spy.settings.test` |  |  |  |  |  |  |  |  |  | `page:spy` |
| `spy.shop` | ✓ |  |  |  |  |  | ✓ |  |  | `page:spy` |
| `spy.shopLive` | ✓ |  |  |  |  |  | ✓ |  |  | `page:spy` |
| `spy.shops` | ✓ |  |  |  |  |  | ✓ |  |  | `page:spy` |
| `spy.sitePrice` | ✓ |  |  |  |  |  | ✓ |  |  | `page:spy` |
| `spy.sort` | ✓ |  |  |  |  |  | ✓ |  |  | `page:spy` |
| `spy.tag` | ✓ |  |  |  |  |  | ✓ |  |  | `page:spy` |
| `spy.tags` | ✓ |  |  |  |  |  | ✓ |  |  | `page:spy` |
| `spy.tagsSave` | ✓ |  |  |  |  |  | ✓ |  |  | `page:spy` |
| `spy.tous` | ✓ |  |  |  |  |  | ✓ |  |  | `page:spy` |
| `spy.videos` |  |  |  |  |  |  |  |  |  | `page:spy` |
| `spy.view` | ✓ |  |  |  |  |  | ✓ |  |  | `page:spy` |
| `spy.watch` | ✓ |  |  |  |  |  | ✓ |  |  | `page:spy` |
| `stats.agents` | ✓ | ✓ | ✓ | ✓ | ✓ |  |  |  | ✓ | — |
| `stats.board` | ✓ | ✓ |  |  |  |  |  |  |  | — |
| `stats.dashDepot` | ✓ | ✓ |  |  |  |  |  |  |  | `tab:dashboard/depot` |
| `stats.dashLivreurs` | ✓ | ✓ |  |  |  |  |  |  |  | `tab:dashboard/livreurs` |
| `stats.dashMeta` | ✓ | ✓ |  |  |  |  |  |  |  | — |
| `stats.dashSav` | ✓ | ✓ |  |  |  |  |  |  |  | `tab:dashboard/sav` |
| `stats.dashSuivi` | ✓ | ✓ |  |  |  |  |  |  |  | `tab:dashboard/suivi` |
| `stats.doctor` | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | — |
| `stats.livreurs` | ✓ | ✓ |  | ✓ |  |  |  |  |  | — |
| `stats.me` | ✓ | ✓ | ✓ | ✓ | ✓ |  |  |  | ✓ | — |
| `stats.myLivreur` |  |  |  |  |  | ✓ |  |  |  | — |
| `stats.now` | ✓ | ✓ | ✓ | ✓ | ✓ |  |  |  | ✓ | — |
| `stats.overview` | ✓ | ✓ | ✓ | ✓ | ✓ |  |  |  | ✓ | — |
| `stats.overview2` | ✓ |  |  |  |  |  |  |  |  | `tab:dashboard/overview` |
| `stats.presence` | ✓ | ✓ |  |  |  |  |  |  |  | — |
| `stats.saveScope` |  |  |  |  |  |  |  |  |  | — |
| `stats.saveTeams` | ✓ |  |  |  |  |  |  |  |  | — |
| `stats.setGoal` |  |  |  |  |  |  |  |  |  | — |
| `stats.teams` | ✓ | ✓ |  |  |  |  |  |  |  | — |
| `stock.batchConfig` | ✓ |  |  |  | ✓ |  |  |  |  | — |
| `stock.batchConfigSet` |  |  |  |  |  |  |  |  |  | — |
| `stock.batches` | ✓ |  |  |  | ✓ |  |  |  |  | — |
| `stock.fixBroken` | ✓ |  |  |  | ✓ |  |  |  |  | `act:stock.move` |
| `stock.makingConfig` | ✓ |  |  |  | ✓ |  |  |  |  | — |
| `stock.makingConfigSet` |  |  |  |  |  |  |  |  |  | — |
| `stock.markBroken` | ✓ |  |  |  | ✓ |  |  |  |  | `act:stock.move` |
| `strat.circle` | ✓ |  |  |  |  |  | ✓ |  |  | `tab:marketing/strategies` |
| `strat.circleSet` | ✓ |  |  |  |  |  | ✓ |  |  | `tab:marketing/strategies` |
| `strat.setType` | ✓ |  |  |  |  |  | ✓ |  |  | `tab:marketing/strategies` |
| `strat.state` | ✓ |  |  |  |  |  | ✓ |  |  | `tab:marketing/strategies` |
| `suivi.act` | ✓ | ✓ |  | ✓ |  |  |  |  |  | `act:suivi.treat` |
| `suivi.assign` | ✓ | ✓ | ✓ | ✓ |  |  |  |  | ✓ | depends on the call |
| `suivi.assignManager` | ✓ | ✓ | ✓ | ✓ |  |  |  |  | ✓ | depends on the call |
| `suivi.callResult` | ✓ | ✓ |  | ✓ |  |  |  |  |  | `act:suivi.treat` |
| `suivi.claimCategories` | ✓ | ✓ | ✓ | ✓ | ✓ |  |  |  | ✓ | — |
| `suivi.claimCreate` | ✓ | ✓ | ✓ | ✓ | ✓ |  |  |  | ✓ | `act:suivi.claim` |
| `suivi.claimDelete` |  |  |  |  |  |  |  |  |  | — |
| `suivi.claimPush` | ✓ | ✓ | ✓ | ✓ | ✓ |  |  |  | ✓ | `act:suivi.claim` |
| `suivi.claimRemind` | ✓ | ✓ | ✓ | ✓ | ✓ |  |  |  | ✓ | `act:suivi.claim` |
| `suivi.claimSync` | ✓ | ✓ | ✓ | ✓ | ✓ |  |  |  | ✓ | `act:suivi.claim` |
| `suivi.claimUpdate` | ✓ | ✓ | ✓ | ✓ | ✓ |  |  |  | ✓ | `act:suivi.claim` |
| `suivi.claims` | ✓ | ✓ | ✓ | ✓ | ✓ |  |  |  | ✓ | — |
| `suivi.claimsLate` | ✓ | ✓ |  | ✓ |  |  |  |  |  | — |
| `suivi.contacts` | ✓ | ✓ | ✓ | ✓ | ✓ |  |  |  | ✓ | — |
| `suivi.counts` | ✓ | ✓ | ✓ | ✓ |  |  |  |  | ✓ | — |
| `suivi.customerMessage` | ✓ | ✓ |  | ✓ |  |  |  |  |  | `act:suivi.treat` |
| `suivi.findOrders` | ✓ | ✓ | ✓ | ✓ | ✓ |  |  |  | ✓ | — |
| `suivi.giveAgency` | ✓ |  |  |  |  |  |  |  |  | `act:orders.give` |
| `suivi.giveTo` | ✓ | ✓ | ✓ | ✓ |  |  |  |  | ✓ | depends on the call |
| `suivi.list` | ✓ | ✓ | ✓ | ✓ |  |  |  |  | ✓ | depends on the call |
| `suivi.messages.get` |  |  |  |  |  |  |  |  |  | — |
| `suivi.messages.save` |  |  |  |  |  |  |  |  |  | — |
| `suivi.motifStats` | ✓ | ✓ |  | ✓ |  |  |  |  |  | — |
| `suivi.motifs` | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | — |
| `suivi.motifsSet` |  |  |  |  |  |  |  |  |  | — |
| `suivi.next` | ✓ |  |  | ✓ |  |  |  |  |  | `act:suivi.treat` |
| `suivi.reactivateLink` |  |  |  |  |  |  |  |  |  | — |
| `suivi.release` | ✓ |  |  | ✓ |  |  |  |  |  | `act:suivi.treat` |
| `suivi.reorder` | ✓ |  |  | ✓ |  |  |  |  |  | `act:suivi.treat` |
| `suivi.reorderCatalog` | ✓ |  |  | ✓ |  |  |  |  |  | `act:suivi.treat` |
| `suivi.reorderFault` | ✓ |  |  | ✓ |  |  |  |  |  | `act:suivi.treat` |
| `suivi.reorderInfo` | ✓ |  |  | ✓ |  |  |  |  |  | `act:suivi.treat` |
| `suivi.resolve` | ✓ | ✓ |  | ✓ |  |  |  |  |  | `act:suivi.treat` |
| `suivi.stats` | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | depends on the call |
| `suivi.statsOn` | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | depends on the call |
| `suivi.stuckDone` | ✓ |  |  | ✓ |  |  |  |  |  | `act:suivi.treat` |
| `suivi.swap` | ✓ | ✓ | ✓ | ✓ |  |  |  |  | ✓ | `act:suivi.swap` |
| `suivi.swapCandidates` | ✓ | ✓ | ✓ | ✓ |  |  |  |  | ✓ | — |
| `suivi.swapTarget` | ✓ | ✓ | ✓ | ✓ |  |  |  |  | ✓ | — |
| `suivi.tabStats` | ✓ | ✓ | ✓ | ✓ |  |  |  |  | ✓ | depends on the call |
| `suivi.treat` | ✓ |  |  | ✓ |  |  |  |  |  | `act:suivi.treat` |
| `suivi.unassign` | ✓ |  |  | ✓ |  |  |  |  |  | `act:suivi.treat` |
| `suivi.unswap` | ✓ | ✓ | ✓ | ✓ |  |  |  |  | ✓ | `act:suivi.swap` |
| `suivi.zrSwapCard` | ✓ | ✓ | ✓ | ✓ |  |  |  |  | ✓ | `act:suivi.swap` |
| `suivi.zrSwapRows` | ✓ | ✓ | ✓ | ✓ |  |  |  |  | ✓ | `act:suivi.swap` |
| `suppliers.list` | ✓ |  |  |  | ✓ |  |  |  |  | — |
| `suppliers.save` | ✓ |  |  |  | ✓ |  |  |  |  | `act:stock.purchases` |
| `teams.of` | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | — |
| `teams.place` | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | — |
| `tournee.checkIn` |  |  |  |  |  | ✓ |  |  |  | `page:tournee` |
| `tournee.take` |  |  |  |  |  | ✓ |  |  |  | `page:tournee` |
| `users.boutiques` | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | — |
| `users.create` | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | — |
| `users.inBoutiques` | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | — |
| `users.list` | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | — |
| `users.phoneCheck` | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | — |
| `users.setBoutiques` | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | — |
| `users.update` | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | — |
| `welcome.status` |  |  |  |  |  |  |  |  |  | — |

## Server routes outside the actions

`@pilotix/shared › ROUTE_ROLES`, checked with `mayUseRoute` by `apps/server` (`api.ts`, `mcp.ts`) and read by the web
to show or hide the same thing. The administrator passes every one; no right is asked. Same columns as above.

| Route | V | AM | C | S | D | L | M | SAV | CM | Written roles |
|---|:-:|:-:|:-:|:-:|:-:|:-:|:-:|:-:|:-:|---|
| `auth.twostep.reset` |  |  |  |  |  |  |  |  |  | — (administrator only) |
| `cm.video.part` | ✓ |  |  |  |  |  | ✓ |  |  | marketer |
| `mcp.log.team` |  |  |  |  |  |  |  |  |  | — (administrator only) |
| `me.referrals` |  |  |  |  |  |  |  |  |  | — (administrator only) |
| `shop.domain.set` |  |  |  |  |  |  |  |  |  | — (administrator only) |
| `support` |  |  |  |  |  |  |  |  |  | — (administrator only) |

## Rights and who has them by default

`@pilotix/shared › RIGHTS`. A role also has the rights of the roles it includes. « Agence » = agents of a confirmation
agency working in the store: like Confirmation, unless « no ».

| Right | Default roles | Agence | May be given « en plus » to | Note |
|---|---|:-:|---|---|
| `page:accueil` | everyone |  |  | locked |
| `page:dashboard` | agent_manager, vendeur, confirmation, suivi, depot, livreur |  |  |  |
| `tab:dashboard/overview` | vendeur |  |  |  |
| `tab:dashboard/confirmation` | vendeur, agent_manager |  |  |  |
| `tab:dashboard/depot` | vendeur, agent_manager |  |  |  |
| `tab:dashboard/suivi` | vendeur, agent_manager |  |  |  |
| `tab:dashboard/livreurs` | vendeur, agent_manager |  |  |  |
| `tab:dashboard/sav` | vendeur, agent_manager |  |  |  |
| `page:commandes` | confirmation, suivi, depot, cm |  |  |  |
| `tab:commandes/tout` | confirmation, suivi, depot, cm |  |  |  |
| `tab:commandes/livrees` | confirmation, suivi, depot, cm |  |  |  |
| `tab:commandes/annulees` | confirmation, suivi, depot, cm |  |  |  |
| `tab:commandes/confirmees` | cm |  |  |  |
| `tab:commandes/enroute` | cm |  |  |  |
| `page:confirmation` | confirmation |  |  |  |
| `tab:confirmation/nouvelles` | confirmation |  |  |  |
| `tab:confirmation/attente` | confirmation |  |  |  |
| `tab:confirmation/confirmees` | confirmation |  |  |  |
| `tab:confirmation/terminees` | confirmation |  |  |  |
| `tab:confirmation/reglages` | vendeur, agent_manager |  |  |  |
| `page:depot` | depot |  |  |  |
| `tab:depot/preparer` | depot |  |  |  |
| `tab:depot/prepares` | depot |  |  |  |
| `tab:depot/dispatchees` | depot |  |  |  |
| `tab:depot/retours` | depot |  |  |  |
| `tab:depot/erreurs` | depot |  |  |  |
| `tab:depot/reclamation` | depot |  |  |  |
| `tab:depot/stats` | depot |  |  |  |
| `tab:depot/reglages` | — (administrator only) |  |  |  |
| `page:suivi` | suivi, confirmation |  |  |  |
| `tab:suivi/enlivraison` | suivi, confirmation |  |  |  |
| `tab:suivi/alertes` | suivi, confirmation |  |  |  |
| `tab:suivi/traites` | suivi, confirmation |  |  |  |
| `tab:suivi/bloques` | suivi, confirmation |  |  |  |
| `tab:suivi/livres` | suivi, confirmation |  |  |  |
| `tab:suivi/annules` | suivi, confirmation |  |  |  |
| `tab:suivi/reclamation` | suivi, confirmation |  |  |  |
| `tab:suivi/swap` | suivi, confirmation |  |  |  |
| `tab:suivi/messages` | suivi |  |  |  |
| `tab:suivi/stats` | vendeur, agent_manager |  |  |  |
| `tab:suivi/reglages` | vendeur, agent_manager |  |  |  |
| `page:filtre` | confirmation |  |  |  |
| `tab:filtre/nouveaux` | confirmation |  |  |  |
| `tab:filtre/encours` | confirmation |  |  |  |
| `tab:filtre/nonqualifies` | confirmation |  |  |  |
| `tab:filtre/reglages` | vendeur, agent_manager |  |  |  |
| `page:qualifies` | confirmation |  |  |  |
| `tab:qualifies/nouveaux` | confirmation |  |  |  |
| `tab:qualifies/encours` | confirmation |  |  |  |
| `tab:qualifies/reglages` | vendeur, agent_manager |  |  |  |
| `page:rdvs` | confirmation, depot |  |  |  |
| `tab:rdvs/avenir` | confirmation |  |  |  |
| `tab:rdvs/aujourdhui` | confirmation, depot |  |  |  |
| `tab:rdvs/venus` | confirmation |  |  |  |
| `tab:rdvs/absents` | confirmation |  |  |  |
| `tab:rdvs/agenda` | confirmation, depot |  |  |  |
| `tab:rdvs/reglages` | vendeur, agent_manager |  |  |  |
| `page:nego` | confirmation |  |  |  |
| `tab:nego/encours` | confirmation |  |  |  |
| `tab:nego/relancer` | confirmation |  |  |  |
| `tab:nego/accord` | confirmation |  |  |  |
| `tab:nego/reglages` | vendeur, agent_manager |  |  |  |
| `page:closes` | confirmation |  |  |  |
| `tab:closes/closes` | confirmation |  |  |  |
| `tab:closes/perdus` | confirmation |  |  |  |
| `page:scanner` | depot |  |  |  |
| `page:rendezvous` | confirmation |  |  |  |
| `tab:rendezvous/attente` | confirmation |  |  |  |
| `tab:rendezvous/confirmes` | confirmation |  |  |  |
| `tab:rendezvous/annules` | confirmation |  |  |  |
| `tab:rendezvous/sessions` | confirmation |  |  |  |
| `page:sav` | confirmation, suivi, depot |  |  |  |
| `tab:sav/tickets` | confirmation, suivi, depot |  |  |  |
| `tab:sav/nouveau` | confirmation, suivi, depot |  |  |  |
| `tab:sav/attente` | confirmation, suivi, depot |  |  |  |
| `tab:sav/depot` | confirmation, suivi, depot |  |  |  |
| `tab:sav/livraison` | confirmation, suivi, depot |  |  |  |
| `tab:sav/livres` | confirmation, suivi, depot |  |  |  |
| `tab:sav/annules` | confirmation, suivi, depot |  |  |  |
| `tab:sav/satisfaction` | confirmation, suivi, depot |  |  |  |
| `tab:sav/stats` | confirmation, suivi, depot |  |  |  |
| `tab:sav/reglages` | — (administrator only) |  |  |  |
| `page:tournee` | livreur |  |  |  |
| `page:produits` | depot, confirmation, suivi |  |  |  |
| `tab:produits/stock` | depot, confirmation, suivi |  |  |  |
| `tab:produits/inventaire` | depot |  |  |  |
| `tab:produits/produits` | depot, confirmation, suivi |  |  |  |
| `tab:produits/guides` | depot, confirmation, suivi |  |  |  |
| `tab:produits/mouvements` | depot |  |  |  |
| `tab:produits/alertes` | depot |  |  |  |
| `tab:produits/prevision` | depot |  |  |  |
| `tab:produits/lots` | depot |  |  |  |
| `tab:produits/fabrication` | depot |  |  |  |
| `tab:produits/achats` | depot |  |  |  |
| `tab:produits/depots` | depot |  |  |  |
| `tab:produits/reglages` | — (administrator only) |  |  |  |
| `page:pos` | depot |  |  |  |
| `tab:pos/vendre` | depot |  |  |  |
| `tab:pos/ventes` | depot |  |  |  |
| `tab:pos/cloture` | depot |  |  |  |
| `tab:pos/reglages` | vendeur |  |  |  |
| `page:messages` | vendeur, cm |  |  |  |
| `page:social` | marketer |  |  |  |
| `page:createur` | marketer |  |  |  |
| `page:cm` | marketer, cm |  |  |  |
| `page:spy` | marketer |  |  |  |
| `page:comptes` | — (administrator only) |  |  |  |
| `page:auto` | — (administrator only) |  |  |  |
| `page:assign` | — (administrator only) |  |  |  |
| `page:affectation` | — (administrator only) |  |  |  |
| `page:autochecks` | — (administrator only) |  |  |  |
| `page:automessages` | suivi |  |  |  |
| `page:autoreglages` | — (administrator only) |  |  |  |
| `page:parrainage` | — (administrator only) |  |  |  |
| `page:codepromo` | marketer, vendeur |  |  |  |
| `page:clients` | suivi |  |  |  |
| `page:marketing` | marketer |  |  |  |
| `tab:marketing/publicite` | marketer |  |  |  |
| `tab:marketing/strategies` | marketer |  |  |  |
| `tab:marketing/formulaires` | marketer |  |  |  |
| `tab:marketing/campagnes` | marketer |  |  |  |
| `tab:marketing/catalogue` | marketer |  |  |  |
| `tab:marketing/marketer` | marketer |  |  |  |
| `page:landing` | marketer |  |  |  |
| `page:caisse` | — (administrator only) |  |  |  |
| `page:paie` | — (administrator only) |  |  |  |
| `page:macaisse` | confirmation, suivi, depot, agent_manager |  |  |  |
| `page:livraison` | — (administrator only) |  |  |  |
| `page:livreurs` | — (administrator only) |  |  |  |
| `page:agences` | — (administrator only) |  |  |  |
| `page:marketers` | — (administrator only) |  |  |  |
| `page:influenceurs` | marketer |  |  |  |
| `page:utilisateurs` | — (administrator only) |  |  |  |
| `page:management` | — (administrator only) |  |  |  |
| `page:reglages` | — (administrator only) |  |  |  |
| `page:aide` | everyone |  |  | locked |
| `act:orders.create` | confirmation, suivi, depot, cm |  |  |  |
| `act:orders.customer` | confirmation, suivi, depot |  |  |  |
| `act:orders.items` | confirmation, suivi, depot |  |  |  |
| `act:orders.cancel` | confirmation |  |  |  |
| `act:orders.company` | suivi, confirmation, agent_manager | no | agence, depot · one person |  |
| `act:orders.give` | agent_manager, vendeur |  |  |  |
| `act:orders.blacklist` | confirmation, suivi |  |  |  |
| `act:orders.send` | depot, suivi |  |  |  |
| `act:orders.parcelCancel` | depot, suivi |  |  |  |
| `act:orders.export` | confirmation, suivi, depot |  |  | hidden only |
| `act:costs` | vendeur, depot | no |  |  |
| `act:conf.photos` | confirmation |  |  |  |
| `act:suivi.treat` | suivi, agent_manager |  |  |  |
| `act:suivi.claim` | suivi, confirmation, depot |  |  |  |
| `act:suivi.swap` | suivi, confirmation |  |  |  |
| `act:suivi.parcel` | suivi, agent_manager |  |  |  |
| `act:depot.prepare` | depot |  |  |  |
| `act:depot.dispatch` | depot |  |  |  |
| `act:depot.returns` | depot |  |  |  |
| `act:depot.pickup` | depot |  |  |  |
| `act:sav.create` | confirmation, suivi, depot |  |  |  |
| `act:sav.exchange` | confirmation, suivi, depot |  |  |  |
| `act:sav.settle` | confirmation, suivi, depot |  |  |  |
| `act:stock.products` | depot |  |  |  |
| `act:stock.prices` | depot |  |  |  |
| `act:stock.move` | depot |  |  |  |
| `act:stock.purchases` | depot |  |  |  |
| `act:stock.direct` | depot |  | one person |  |
| `act:stock.approve` | agent_manager, vendeur |  |  |  |
| `act:stock.guides` | confirmation, suivi, depot |  |  |  |
| `act:pos.sell` | depot |  |  |  |
| `act:pos.cancel` | vendeur |  |  |  |
| `act:rdv.handle` | confirmation |  |  |  |
| `act:rdv.sessions` | vendeur |  |  |  |
| `act:pipeline.filter` | confirmation |  |  |  |
| `act:pipeline.add` | confirmation |  |  |  |
| `act:pipeline.close` | confirmation |  |  |  |
| `act:pipeline.door` | confirmation, depot |  |  |  |
| `act:pipeline.paid` | depot |  |  |  |
| `act:caisse.add` | confirmation, suivi, depot, agent_manager, vendeur |  |  |  |
| `act:caisse.transfer` | confirmation, suivi, depot, agent_manager, vendeur |  |  |  |
| `act:pay.ask` | confirmation, suivi, depot, agent_manager |  |  |  |
| `act:dellal.reply` | confirmation, cm |  |  |  |
| `act:cm.reply` | confirmation, marketer, cm |  |  |  |
| `act:social.publish` | marketer |  |  |  |
| `act:createur.ai` | marketer |  |  |  |
| `act:spy.search` | marketer |  |  |  |
| `act:notify.send` | suivi, confirmation |  |  |  |
| `act:promo.settings` | marketer, vendeur |  |  |  |
| `act:ads.control` | marketer |  |  |  |
| `act:ads.launch` | marketer |  |  |  |
| `act:ads.owner` | vendeur |  |  |  |
| `act:campaigns.send` | marketer |  |  |  |
| `act:leads.fix` | marketer |  |  |  |
| `act:catalog.send` | marketer |  |  |  |
| `act:marketers.pay` | vendeur |  |  |  |
| `act:landing.edit` | marketer |  |  |  |
| `act:landing.protect` | marketer, confirmation |  |  |  |
| `act:partners.manage` | marketer |  |  |  |
| `x:users` | — (administrator only) |  | vendeur, agent_manager · one person |  |
| `x:assign` | — (administrator only) |  | vendeur, agent_manager, depot, suivi · one person |  |
| `x:affect` | — (administrator only) |  | vendeur, agent_manager · one person |  |
| `x:rules` | — (administrator only) |  | vendeur, agent_manager, confirmation, agence, depot, suivi · one person |  |
