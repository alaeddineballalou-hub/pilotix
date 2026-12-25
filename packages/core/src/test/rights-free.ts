// The server's actions a non-administrator may call that need no right of Utilisateurs › Rôles before they run: reading
// what a page shows (its page and tabs are hidden by the menu), one's own account, and actions that check their own
// « en plus » inside (users.*: « gérer les utilisateurs », assign.*: « Peut attribuer »…). Taken on 14 Nov 2026.
//
// A NEW action goes in modules/rights.ts (PROC_RIGHTS: its button's right, or PAGE_PROCS: its page's), or here when its
// roles are truly enough: menu.test.ts fails (Pilotix CI turns red) until one of them says so.
export const FREE_ACTIONS: readonly string[] = [
  // Paie et tarifs (owner, 7 Dec 2026): the admin or a person he chose (paymanagers.ts › payBoss checks inside)
  'management.billingPropose', 'management.billingTargets', 'management.planArchive', 'management.planClone', 'management.planDelete', 'management.plans', 'management.planSave',
  // an agency's plan for each job (owner, 9 Dec 2026): made by its admin or a person he chose (payBoss inside)
  'management.rolePlans',
  // an agency's jobs (owner, 9 Dec 2026): read by its admin, its chefs and who manages accounts (agencyjobs.ts › readsJobs inside)
  'agency.jobs.get',
  // (paying and cancelling a payment, « pay.pay » and « pay.cancel », are the admin's only since 12 Dec 2026)
  'pay.assign', 'pay.board', 'pay.person', 'pay.refuse', 'pay.settings',
  // Paie by month, team and agent (owner, 10 Dec 2026): the same people as « pay.board » (payBoss inside); a person's
  // payslip for that month (owner, 12 Dec 2026, choice 3): the same people, never his own nor an admin's (inside)
  'pay.month', 'pay.slip',
  // Paie step 1 (owner, 11 Dec 2026): a person's plan history, and the money a plan change makes (payBoss inside)
  'pay.history', 'management.planPreview',
  // « Partis » › « Changer le jour d’arrêt » (owner, 12 Dec 2026): the same people as « pay.assign » (payBoss inside)
  'pay.stopFrom',
  'admin.companies', 'admin.roles', 'admin.statuses.get', 'admin.users.resetPassword',
  'agency.analytics', 'agency.dash', 'agency.givePeople', 'agency.home', 'agency.products', 'agency.sellerChoices', 'agency.sellers',
  'assign.chef.get', 'assign.chef.set', 'assign.get', 'assign.run', 'assign.set',
  // call recording, step 1 (11 Dec 2026): one's own phone check; the managers' list and « Demander le test » keep each
  // manager to the people he may see (callrec.ts › visible inside)
  'callrec.ask', 'callrec.mine', 'callrec.report', 'callrec.team',
  // call recording, step 2 (11 Dec 2026): one's own calls with one's own clients (the app sends them); an order's
  // recordings, listening and the card keep each chef to his team (callrec.ts › hearScope inside)
  'callrec.clients', 'callrec.finish', 'callrec.forOrder', 'callrec.listen', 'callrec.part', 'callrec.start', 'callrec.state',
  'auto.alertMine', 'auto.pushTest',
  'boutiques.copy', 'boutiques.copyPreview', 'boutiques.list', 'boutiques.logo', 'boutiques.save',
  'caisse.list', 'caisse.mine', 'caisse.view',
  'campaigns.optin',
  'cash.chat', 'cash.chatSend', 'cash.chatThreads', 'cash.livreurs',
  'catalog.alerts', 'catalog.assigned', 'catalog.depots', 'catalog.feeGrids', 'catalog.forecast', 'catalog.guide',
  'catalog.guideFacts', 'catalog.guidePhoto', 'catalog.guides', 'catalog.inventories', 'catalog.inventory', 'catalog.movements',
  'catalog.picking', 'catalog.ping', 'catalog.montage', 'catalog.product', 'catalog.products', 'catalog.readiness', 'catalog.search', 'catalog.setAlert',
  'catalog.setBatches', 'catalog.stock', 'catalog.transfers', 'catalog.warehouses',
  'clientscore.rules',
  'cm.feed', 'cm.lahja.add', 'cm.lahja.test', 'cm.linkPost', 'cm.posts', 'cm.stats', 'cm.test',
  'confirmation.addColPreset', 'confirmation.banner', 'confirmation.block',
  'confirmation.catalog',
  'confirmation.colActive', 'confirmation.colPresets', 'confirmation.counts', 'confirmation.deleteColPreset',
  'confirmation.deskOptions', 'confirmation.gridFee', 'confirmation.hold', 'confirmation.meta', 'confirmation.mine',
  'confirmation.photoThumbs', 'confirmation.release', 'confirmation.setColActive', 'confirmation.setTry',
  'confirmation.thumbs',
  'coverage.refresh', 'coverage.refreshDesks', 'coverage.toFix',
  'customers.history', 'customers.list', 'customers.ping', 'customers.shareInfo', 'customers.waCard',
  'delivery.companies', 'delivery.demoScenario', 'delivery.fees', 'delivery.feesInfo', 'delivery.icons', 'delivery.label',
  // the problems report: one's own errors, « Pas moi » on one's own line, saying what happened (from several pages),
  // the seller's decision (faults.ts checks each)
  'faults.contest', 'faults.decide', 'faults.mine', 'faults.order', 'faults.report',
  'delivery.labels', 'delivery.livreurs', 'delivery.overweight', 'delivery.readAge', 'delivery.routeSheet', 'delivery.stopdesks',
  'delivery.sync', 'delivery.tournee',
  'dellal.conversation', 'dellal.inbox', 'dellal.lahja.add', 'dellal.lahja.list', 'dellal.lahja.remove',
  'dellal.stats', 'dellal.test', 'dellal.voice.read',
  'depot.alertMine', 'depot.alertNoLabel', 'depot.alertScan', 'depot.alerts', 'depot.assign', 'depot.assignCancel', 'depot.cancelDone',
  'depot.companies', 'depot.counts', 'depot.dispatchAlerts', 'depot.find', 'depot.noStock', 'depot.pickList',
  'depot.resetTestParcels', 'depot.scan', 'depot.testParcels', 'depot.toAssign', 'depot.unassign',
  'filters.options',
  'landing.blocked', 'landing.code', 'landing.counts', 'landing.coverage', 'landing.leads', 'landing.protection', 'landing.tests',
  'landing.store',
  'livreur.messages',
  'making.list', 'making.make', 'making.saveRecipe',
  'management.myBonuses',
  'me.delete', 'me.get', 'me.invite', 'me.language', 'me.password', 'me.referrals', 'me.seen', 'me.setUi', 'me.ui',
  'me.update',
  'modules.get',
  'notify.cases', 'notify.feed', 'notify.preview', 'notify.stats',
  'orders.agencyNames', 'orders.assignCompany', 'orders.cancelReport', 'orders.companyFees', 'orders.confirmCheck', 'orders.counts', 'orders.customerMessage',
  'orders.deliveredReport', 'orders.events', 'orders.formData', 'orders.get', 'orders.lastChange', 'orders.list',
  'orders.logCall', 'orders.lookups', 'orders.lostWhy', 'orders.next', 'orders.note', 'orders.origin', 'orders.quote', 'orders.reasons',
  'orders.reorderLink',
  'orders.setFollow', 'orders.setSub', 'orders.setTracking', 'orders.swapsOut', 'orders.sync', 'orders.twins', 'orders.uiMeta', 'orders.undo',
  'orders.undoMany', 'orders.update',
  'parcel.changeSync', 'parcel.info',
  // one's own payslip in « Mes gains » (owner, 12 Dec 2026): only one's own month, as « pay.mine » and « pay.rows »
  'pay.answer', 'pay.mine', 'pay.mySlip', 'pay.noPlan', 'pay.planChoices', 'pay.rows', 'pay.teamPlans',
  'photos.list',
  'pickup.label', 'pickup.overview', 'pickup.parcels', 'pickup.sync', 'pickup.waiting',
  'pilot.get', 'pilot.preview', 'pilot.save', 'pilot.test',
  'prefs.get',
  'promo.check', 'promo.codes',
  'purchases.drop', 'purchases.get', 'purchases.list',
  // Double vérification: the list and its count (what each sees is decided inside), dropping one's own waiting purchase
  'approval.count', 'approval.list',
  'push.key', 'push.subscribe', 'push.unsubscribe', 'push.test',
  'inbox.list', 'inbox.read', 'inbox.readAll',
  'roles.custom.delete', 'roles.custom.list', 'roles.custom.save',
  'stats.agents', 'stats.board', 'stats.dashMeta', 'stats.doctor', 'stats.livreurs', 'stats.me', 'stats.myLivreur',
  'stats.now', 'stats.overview', 'stats.presence', 'stats.saveTeams', 'stats.teams',
  'stock.batchConfig', 'stock.batchConfigSet', 'stock.batches', 'stock.makingConfig', 'stock.makingConfigSet',
  'suivi.claimCategories', 'suivi.claims', 'suivi.claimsLate', 'suivi.contacts', 'suivi.counts', 'suivi.findOrders',
  'suivi.motifStats', 'suivi.motifs', 'suivi.swapCandidates', 'suivi.swapTarget',
  'suppliers.list',
  // team levels: the owner or a chef with « Peut créer des comptes » (teamplace.ts checks it)
  'teams.of', 'teams.place',
  'users.boutiques', 'users.create', 'users.inBoutiques', 'users.list', 'users.phoneCheck', 'users.setBoutiques', 'users.update',
];
