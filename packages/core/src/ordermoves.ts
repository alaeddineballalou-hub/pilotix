// How an order moves, read from the code itself (ledger P2-01, ROADMAP Phase 2 item 2): the statuses and their groups,
// who may set each one (`canSetConf`, `canSetFollow`), the from → to rules (`CONF_MOVES`, `FOLLOW_MOVES`) and what
// `setConf` / `setFollow` do besides changing the status. `docs/order-transitions.md` is written from here;
// `test/ordermoves.test.ts` fails when the two differ, and when a side effect listed below is no longer called by its
// function. Nothing here decides anything: it only reads.
import {
  canSetConf,
  canSetFollow,
  CONF_CONFIRMED,
  CONF_DONE_BAD,
  CONF_MOVES,
  CONF_STATUSES,
  CONF_TODO,
  FOLLOW_BACK,
  FOLLOW_BY_ROLE,
  FOLLOW_DELIVERED,
  FOLLOW_DEPOT_STEPS,
  FOLLOW_FINAL,
  FOLLOW_LOCKED,
  FOLLOW_MOVES,
  FOLLOW_ON_ROAD,
  FOLLOW_STATUSES,
  FOLLOW_TO_PREPARE,
  ROLES,
  type Role,
} from '@pilotix/shared';

/** What `setConf` / `setFollow` (modules/orders.ts) do besides the status: each function is checked to be called there. */
export const SIDE_EFFECTS: readonly { fn: string; in: 'setConf' | 'setFollow'; what: string }[] = [
  { fn: 'confBlock', in: 'setConf', what: 'refuses a change `CONF_MOVES` does not allow (the parcel went past the depot)' },
  { fn: 'checkOrder', in: 'setConf', what: 'checks each order it confirms (commune, stock, delivery company)' },
  { fn: 'activeDuplicate', in: 'setConf', what: 'refuses to confirm a second active order of the same customer and product' },
  { fn: 'addEvent', in: 'setConf', what: 'writes the change in the order\'s history (who, when, from, to, note)' },
  { fn: 'releasePicked', in: 'setConf', what: 'an order leaving « À préparer »: what the depot already took goes back to the pool' },
  { fn: 'releaseNoStock', in: 'setConf', what: '« sans stock » orders that the freed stock can now serve go to the depot' },
  { fn: 'recordRiskConfirms', in: 'setConf', what: 'keeps who confirmed a « Risqué » customer\'s order' },
  { fn: 'onConfChange', in: 'setConf', what: 'the customer\'s messages (« confirmée », the calls nobody answered)' },
  { fn: 'onLandingConf', in: 'setConf', what: 'the landing page\'s Meta event (Purchase / Lead at confirmation)' },
  { fn: 'tellAgencyOrderStatus', in: 'setConf', what: 'tells the agency\'s people about its orders' },
  { fn: 'addDepotAlert', in: 'setConf', what: 'a change the depot must see (an order it is preparing) becomes a depot alert' },
  { fn: 'followBlock', in: 'setFollow', what: 'refuses a move `FOLLOW_MOVES` does not allow (who, from where)' },
  { fn: 'livreurFix', in: 'setFollow', what: 'the livreur correcting his own « Livrée » (not cashed yet), with a reason' },
  { fn: 'addEvent', in: 'setFollow', what: 'writes the change in the order\'s history' },
  { fn: 'moveStock', in: 'setFollow', what: 'stock back into the depot on a return' },
  { fn: 'brokenMove', in: 'setFollow', what: 'a broken article back on a return goes to « Stock cassé », never sold' },
  { fn: 'releaseNoStock', in: 'setFollow', what: 'a parcel back in stock: the oldest « sans stock » orders it can serve go to the depot' },
  { fn: 'setCourierCost', in: 'setFollow', what: 'the courier\'s own price of the parcel when it leaves or is delivered' },
  { fn: 'takeBackDelivery', in: 'setFollow', what: 'an order that stops being « Livrée »: its pay is taken back (Paie)' },
  { fn: 'applyTrust', in: 'setFollow', what: 'the customer\'s trust worked out again after a delivery status' },
  { fn: 'settleTickets', in: 'setFollow', what: 'SAV tickets of the order closed by the delivery result' },
  { fn: 'onFollowChange', in: 'setFollow', what: 'the customer\'s messages about the parcel' },
  { fn: 'onLandingFollow', in: 'setFollow', what: 'the landing page\'s « Delivered » event (never a Purchase)' },
  { fn: 'tellFollow', in: 'setFollow', what: 'the chat with the customer learns the parcel\'s status' },
  { fn: 'addDepotAlert', in: 'setFollow', what: 'a change the depot must see becomes a depot alert' },
];

/**
 * The places that write a delivery status without `setFollow`, and why each skips it (P2-02, 22 Dec 2026). Pinned by
 * `test/ordermoves.test.ts`: a new direct write anywhere in core or the server (demo seeds and tests apart) fails until
 * it is added here with its reason, so none skips stock, money or messages unseen. Swaps belong to the Suivi's locked
 * rules (CLAUDE.md).
 */
export const DIRECT_WRITERS: readonly { file: string; count: number; why: string }[] = [
  { file: 'modules/swapwrite.ts', count: 2, why: 'a swap: the parcel (its stock already out of the depot) moves from A to B — B « En livraison », A « Annulé · swappé »; no stock moves, nothing is sent again' },
  { file: 'modules/suivi.ts', count: 2, why: 'a swap undone: the parcel back on A as it was, B back « À préparer » with its own products (its stock never left)' },
  { file: 'modules/undo.ts', count: 2, why: '« ↶ Annuler »: the change reversed with its own stock, pay and events undone by hand; « sans stock » orders a return had sent to the depot put back' },
  { file: 'modules/nostock.ts', count: 1, why: 'stock came back: a « sans stock » order becomes « Confirmée » and « À préparer »; its customer message is sent there (D8)' },
  { file: 'modules/reorder.ts', count: 1, why: '« Recommander »: the new order is born confirmed and « À préparer » (no parcel, no stock yet)' },
  { file: 'modules/sav.ts', count: 1, why: 'a SAV exchange order goes straight to the depot, « À préparer » (no parcel, no stock yet)' },
];

const list = (xs: readonly string[]) => (xs.length ? xs.map((x) => `\`${x}\``).join(', ') : '—');
/** The roles a person is given, alone (what a role includes counts, as in `canSetConf` / `canSetFollow`). */
const roles = ROLES as readonly Role[];

/** `docs/order-transitions.md`, as the code says today. */
export function orderMovesMarkdown(): string {
  const out: string[] = [];
  out.push('# How an order moves (written from the code)');
  out.push('');
  out.push('Written by `packages/core/src/ordermoves.ts` from `@pilotix/shared` (ledger P2-01). Do not edit by hand:');
  out.push('`UPDATE_ORDER_MOVES=1 npm test` writes it again, and `test/ordermoves.test.ts` fails when it differs from the code.');
  out.push('An order has two statuses: the **confirmation** (the call to the customer) and the **delivery** (the parcel).');
  out.push('');
  out.push('## Statuses and their groups');
  out.push('');
  out.push('| Group | Statuses | Meaning |');
  out.push('|---|---|---|');
  out.push(`| Confirmation, all | ${list(CONF_STATUSES)} | |`);
  out.push(`| \`CONF_TODO\` | ${list(CONF_TODO)} | still to call |`);
  out.push(`| \`CONF_CONFIRMED\` | ${list(CONF_CONFIRMED)} | confirmed (« sans stock » included) |`);
  out.push(`| \`CONF_DONE_BAD\` | ${list(CONF_DONE_BAD)} | lost |`);
  out.push(`| Delivery, all | ${list(FOLLOW_STATUSES)} | |`);
  out.push(`| \`FOLLOW_TO_PREPARE\` | ${list(FOLLOW_TO_PREPARE)} | at the depot |`);
  out.push(`| \`FOLLOW_ON_ROAD\` | ${list(FOLLOW_ON_ROAD)} | with the courier |`);
  out.push(`| \`FOLLOW_DELIVERED\` | ${list(FOLLOW_DELIVERED)} | done |`);
  out.push(`| \`FOLLOW_BACK\` | ${list(FOLLOW_BACK)} | coming back / back |`);
  out.push(`| \`FOLLOW_FINAL\` | ${list(FOLLOW_FINAL)} | final |`);
  out.push(`| \`FOLLOW_LOCKED\` | ${list(FOLLOW_LOCKED)} | the products can no longer change |`);
  out.push('');
  out.push('## Who may set them');
  out.push('');
  out.push('A person with only this role (the administrator passes every check). Delivery: `FOLLOW_BY_ROLE`, the suivi and the');
  out.push('administrator set every status. `FOLLOW_DEPOT_STEPS` (« ↶ Annuler » of the depot\'s managers): ' + list(FOLLOW_DEPOT_STEPS) + '.');
  out.push('');
  out.push('| Role | Confirmation | Delivery statuses |');
  out.push('|---|---|---|');
  for (const r of roles) {
    const follow = FOLLOW_STATUSES.filter((s) => canSetFollow([r], s));
    out.push(`| \`${r}\` | ${canSetConf([r]) ? 'yes' : 'no'} | ${follow.length === FOLLOW_STATUSES.length ? 'all' : list(follow)} |`);
  }
  out.push('');
  out.push(`(\`FOLLOW_BY_ROLE\` as written: ${Object.entries(FOLLOW_BY_ROLE).map(([k, v]) => `\`${k}\` → ${list(v ?? [])}`).join(' · ')})`);
  out.push('');
  out.push('## Confirmation: from → to (`CONF_MOVES`, applied by `setConf` and `confBlock`)');
  out.push('');
  out.push('| Rule | Statuses |');
  out.push('|---|---|');
  out.push(`| While the delivery status is one of these (or none), the confirmation changes freely | ${list(CONF_MOVES.openFollow)} |`);
  out.push(`| Past them (« Commande déjà expédiée »), the confirmation only becomes | ${list(CONF_MOVES.shippedTo)} |`);
  out.push(`| Never called yet: « Occupé » is its first try, « Rappel » counts one | ${list(CONF_MOVES.firstCallFrom)} |`);
  out.push(`| Need the next call\'s time | ${list(CONF_MOVES.needsDate)} |`);
  out.push(`| Need a reason | ${list(CONF_MOVES.needsReason)} |`);
  out.push(`| Need why in a few words from the person | ${list(CONF_MOVES.needsWhy)} |`);
  out.push('');
  out.push('## Delivery: from → to (`FOLLOW_MOVES`, applied by `setFollow`, `followBlock` and `livreurFix`)');
  out.push('');
  out.push('| Rule | Statuses |');
  out.push('|---|---|');
  out.push(`| An order not confirmed only gets | ${list(FOLLOW_MOVES.unconfirmedTo)} |`);
  out.push(`| The depot receives a parcel back (« Retournée ») only from (suivi, admin: any) | ${list(FOLLOW_MOVES.depotReceivesFrom)} |`);
  out.push(`| From these, our own livreur\'s parcel goes « En livraison » only by his scan (admin: always) | ${list(FOLLOW_MOVES.livreurScanFrom)} |`);
  out.push(`| A parcel that left the depot never goes back to (admin only) | ${list(FOLLOW_MOVES.leftDepotNotTo)} |`);
  out.push(`| A « Livrée » whose money is already in a caisse only becomes | ${list(FOLLOW_MOVES.cashedDeliveredTo)} |`);
  out.push(`| The livreur corrects his own « Livrée », not cashed yet, to (with a reason) | ${list(FOLLOW_MOVES.livreurFixTo)} |`);
  out.push(`| Final statuses anyone allowed may leave without the suivi and without a reason | ${list(FOLLOW_MOVES.reopenFinalFreely)} |`);
  out.push('');
  out.push('Conditions that need the database or the session (the parcel in a livreur\'s hands, the own company, the cash,');
  out.push('the order\'s history) stay in `setFollow` / `followBlock`; the Suivi\'s locked rules are in CLAUDE.md.');
  out.push('');
  out.push('## What a change does besides the status');
  out.push('');
  out.push('Each function is checked to be called by its function in `modules/orders.ts` (`test/ordermoves.test.ts`).');
  out.push('');
  out.push('| In | Calls | What it does |');
  out.push('|---|---|---|');
  for (const e of SIDE_EFFECTS) out.push(`| \`${e.in}\` | \`${e.fn}\` | ${e.what} |`);
  out.push('');
  out.push('## Delivery status written without `setFollow`');
  out.push('');
  out.push('Each one on purpose. `test/ordermoves.test.ts` scans `packages/core/src` and `apps/server/src` (demo seeds and tests');
  out.push('apart): a new one fails until it is written here with its reason.');
  out.push('');
  out.push('| File (`packages/core/src/`) | Writes | Why it skips `setFollow` |');
  out.push('|---|---|---|');
  for (const w of DIRECT_WRITERS) out.push(`| \`${w.file}\` | ${w.count} | ${w.why} |`);
  out.push('');
  return out.join('\n');
}
