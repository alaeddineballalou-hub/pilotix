// Pilotix core: every business rule, used by the real server (PostgreSQL) and by the in-browser preview (PGlite).
import { Ctx, dispatch, Procedure } from './rpc';
import { REGISTRY } from './registry';
import { agencyGate, sellerProcsOf } from './modules/agencyscope';
import { syncAgency } from './modules/agencies';
import { tellAgency } from './modules/agencybell';
import { sellerCall } from './modules/agencywork';
import { boutiqueCall } from './modules/boutiquework';
import { stopAgentPlan } from './modules/planledger';
import { MONTAGE_SKU } from './modules/montage';
import { requireAssignedProducts, seesPurchaseCosts, withoutPurchaseCosts } from './modules/productscope';
import { can, rightsGate } from './modules/rights';
import { READY_TOUCH, syncReadiness } from './modules/readiness';
import { withoutOldPhones } from './modules/oldphones';

export * from './db';
export * from './rpc';
export * from './privacy';
export * from './secretbox';
export * from './settings';
export { expandIp, ipNet } from './net';
export { OLD_LOGIN_KEY, loginKeysAt, readOldLoginKey, type OldLoginKey } from './loginkeys';
export { APP_SESSION, APP_EXPIRES, isAppUserAgent, isAppSession, appRenewal, revokeUntil, type AppTokenClaims } from './appsession';
// The phone app's Play Integrity rule (appintegrity.ts, P1-07c2a) is server-only (node:crypto): the server reads it at
// '@pilotix/core/dist/appintegrity', like dellal-server and the other server-only files. Exported here it went into the
// web demo's bundle, which cannot hold node:crypto, and broke the site's build (Pilotix CI red from 16 Dec 2026).
export { DB_POOLS, DB_SESSION_OPTIONS, TWO_COPIES, connectionsOf, copiesThatFit, poolsFor, secondCopy, POOL_WAIT_TIMEOUT, isPoolWaitTimeout, CUSTOMERS_BUSY, busyPageHtml } from './dbpools';
export { onBreaker, type BreakerEvent } from './breaker';
export { askOutside, notAsked, orDown } from './outside';
export { processRole, roleParts, PROCESS_ROLES, type ProcessRole } from './processrole';
export { answerActed, hookRefused, unansweredMessage } from './hookreplay';
export { seedDemo, seedBase } from './seed';
export { seedLoad, LOAD_DEFAULT, type LoadSizes, type LoadResult } from './seedload';
export { seedPilotDemo } from './seeds/pilot';
export { seedDemoPartners } from './demoPartners';
export { seedDemoServices } from './demoServices';
export { seedDemoBoutiques, DEMO_BOUTIQUES, DEMO_LOGO } from './demoBoutiques';
export { myBoutiques, shopLogo, setShopLogo, LOGO_MAX } from './modules/boutiques';
export { copyIntoNewBoutique, COPY_PARTS, type CopyPart, type CopyPreview, type CopyResult } from './modules/boutiquecopy';
export { login, hashPassword, profileById } from './modules/users';
export { reactivateByCode, reactivateCancelledOrder, REORDER_CODE_RE } from './modules/orders';
export { storeOrderOnce, type StoreOrderAnswer } from './modules/storeorders';
export { reorderPageHtml } from './modules/noanswer';
export { boutiqueRights, forgetAllRights, forgetRights, rightsApply, rightsNews, sessionWithRights } from './modules/rights';
export type { ArchiveBlock, ArchiveKind, ArchiveRow, UseKind } from './modules/archive';
export { createPasswordReset, resetPassword, RESET_MINUTES, RESETS_PER_MONTH } from './passwordReset';
export type { PasswordResetLink, PasswordResetMail } from './passwordReset';
export { pgliteDb } from './pglite';
export * from './platform';
export { landingCommunes, mobileOf } from './modules/landing';
export { findBySku } from './modules/catalog';
export { reconcileFrom, reconcileItem, reconcileShop, type ReconcileReport } from './modules/reconcile';
export { checkLateNumbers, lateItem, lateReportFrom, type LateReport } from './modules/latecheck';
export { reconcileMarkdown, reconcileTotals } from './modules/reconcilereport';
export { HD_MIN_WIDTH, READY_CHECKS, readinessOf, syncReadiness, type ReadyCheck } from './modules/readiness';
export { photoPageHtml } from './modules/photoshare';
export { fromLibrary, linkTypeOf, NICHE_OTHER, pricesIn, SPY_SORTS } from './modules/spy';
export type { RawAd, SpyAd, SpyBrief, SpyChange, SpyComp, SpyFinding, SpyShop, SpyShopAd, SpyKeyword, SpyProductRow, SpySettings, SpySite, SpySort, SpySource, SpyPageRead, SpyPageLook, SpyPageLooks, SpyLiveAd, ScorePart } from './modules/spy';
export { demoSnapshot, demoRestore } from './demoKeep';
export type { DemoKeep } from './demoKeep';
export type { PGliteLike } from './pglite';
export type { ImportProduct, ImportResult } from './modules/productimport';
export type { ClientFacts, ClientLevel, ClientReasonCode, ClientScore, ScoreRules } from './modules/clientscore';

export { REGISTRY };
export { courierCatalog, COURIER_FEATURES, isCompany } from './couriers/catalog';
export type { CatalogCompany, CatalogItem, CourierFeature } from './couriers/catalog';
export type { KindField } from './couriers/kinds';
export { syncAgency, syncLink, agencyCounts, monthBounds, monthNow } from './modules/agencies';
export { agencyGate, AGENCY_AGENT_PROCS, MARKETER_AGENT_PROCS, MARKETER_SELLER_PROCS, SELLER_PROCS, sellerProcsOf } from './modules/agencyscope';
export { FANOUT_PROCS } from './modules/agencywork';
export { BOUTIQUE_FANOUT_PROCS, boutiqueWork, OTHER_BOUTIQUE } from './modules/boutiquework';
export type { BoutiqueAllOut } from './modules/boutiquework';
export { listPros, proByCode, computeProStats, STATS_HOURS } from './modules/pro';
export * as pilotLearn from './modules/pilotlearn';
export { boardCache } from './modules/board';
export { CACHE_MS, cacheMeter, noteCache } from './cachemeter';
export { pilotOn } from './modules/dellal';
export { appEndpoint, canPush, fcmGone, fcmMessage, pushShopAdmins } from './modules/push';
export { seedPos } from './modules/pos';
export { seedRdv } from './modules/rdv';
export type { PosSale, PosSettings } from './modules/pos';
export { noteBadSignature, routeMeta, seedSocialPreview, socialApps, socialIgSecret, socialSecret } from './modules/social';

/** A partner's team changed (a person closed, given other roles): its people's accounts in the stores follow. */
const AGENCY_TEAM = new Set(['users.create', 'users.update', 'admin.users.resetPassword', 'me.delete']);

const run = async (ctx: Ctx, name: string, input: unknown) => {
  const out = await dispatch(REGISTRY as unknown as Record<string, Procedure>, name, ctx, input, async (n, c, i: any) => {
    await agencyGate(n, c, i);
    // Utilisateurs › Rôles: the pages, tabs and buttons the person's role was left (or given)
    await rightsGate(n, c, i);
    if (['orders.create', 'orders.update'].includes(n) && i.items?.length)
      // a « Montage » line counts as the product it mounts (priceItems refuses anything but the Montage service there)
      await requireAssignedProducts(c, i.items.map((l: any) => l.forProductId ?? l.productId));
    // the order form's price check has only products (no « for »): its Montage line, the shop's one service, is nobody's product
    if (n === 'orders.quote' && i.items?.length) {
      const service = (await c.db.query('SELECT id FROM products WHERE is_service AND sku = $1', [MONTAGE_SKU])).map((r: any) => Number(r.id));
      await requireAssignedProducts(c, i.items.map((l: any) => l.productId).filter((p: number) => !service.includes(p)));
    }
  });
  // Produits › « Prêt »: a change that can make a product ready (or not) puts every product back where it belongs
  if (READY_TOUCH.has(name)) await syncReadiness(ctx);
  const shown = seesPurchaseCosts(ctx) && (await can(ctx, 'act:costs')) ? out : withoutPurchaseCosts(out);
  // the customers' numbers 3 days after their orders are over: only the seller and the admins (owner, 25 Nov 2026)
  return withoutOldPhones(ctx, shown);
};

/** Runs one named action for the logged-in user, with role checks, input validation and the agencies' limits. */
export async function call(name: string, ctx: Ctx, input: unknown) {
  // a partner's space (confirmation agency, marketer) working for its sellers: inside the chosen store (or each of them)
  const kind = ctx.shop?.kind;
  const partner = kind === 'agency' || kind === 'marketer';
  if (partner && ctx.seller !== undefined && sellerProcsOf(kind).has(name)) return sellerCall(name, ctx, input, run);
  // a store, for someone with several boutiques: « Toutes les boutiques », or an order of another of their boutiques
  if (!partner && ctx.boutique !== undefined) return boutiqueCall(name, ctx, input, run);
  // Stamp existing seller profiles with their stable agency identity before an e-mail change.
  if(partner && kind==='agency' && ctx.t && ((name==='users.update' && (ctx.session.isAdmin||ctx.session.canManageUsers))||name==='me.delete')) await syncAgency(ctx.t,ctx.shop!.id);
  const out = await run(ctx, name, input);
  if(partner && kind==='agency' && (name==='users.update'||name==='me.delete')) await stopAgentPlan(ctx,name==='me.delete'?ctx.session.profile.id:(input as {id:number}).id);
  if (partner && ctx.t && AGENCY_TEAM.has(name)) await syncAgency(ctx.t, ctx.shop!.id);
  if (kind === 'agency' && (name === 'users.create' || name === 'users.update' || name === 'me.delete')) {
    await tellAgency(ctx, ctx.shop!.id, 'team', '#/dashboard', {});
  }
  return out;
}

export type ProcName = keyof typeof REGISTRY;
