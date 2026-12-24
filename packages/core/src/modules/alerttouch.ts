// Who saved an alert (the owner, 26 Nov 2026): an alert a suivi agent sent back on the road with « Relivrer » (he
// reached the customer, the company was asked to deliver again), then delivered by the company, is the only one that
// goes to Suivi › Résolu (« Sauvé par ») and the only one whose suivi pay is paid — to the person who pressed
// « Relivrer ». An alert only worked on (« En cours »: a call, a call back, a réclamation) and then delivered is a plain
// « Livré » (« if it stayed En cours then delivered, he did not solve it »): no Résolu, no suivi pay. An alert nobody
// touched is a plain « Livré » too, and « ignorée » in the agent's score when its first-call deadline passed before it
// ended.

/** a line a person wrote in Pilotix, not the company's news (a sync runs under whoever pressed « Synchroniser », so its
 *  status lines carry a person too: they say « courier ») */
const byPerson = (w: string) => `${w}.user_id IS NOT NULL AND coalesce(${w}.data->>'courier', '') <> 'true'`;

/** The kinds of line that are real work on an alert: a call (Pas de réponse, Occupé), a status (a motif, a Bloqué
 *  treated, « Relivrer » or a manager's status); a « Rappel » is a note « suivi_rappel » (suivi.callResult). */
const ACTED_KINDS_SQL = `('call', 'sub_status', 'suivi_motif', 'suivi_stuck', 'follow_status')`;
/** a request sent to the company from Pilotix (parcel.action: a return, a new try, a note to its agents) — marked
 *  « acted » since 28 Nov 2026, read by its words before that */
const askedSql = (w: string) =>
  `(coalesce(${w}.data->>'acted', '') = 'true' OR ${w}.note LIKE 'Retour demandé à %' OR ${w}.note LIKE 'Nouvelle tentative demandée à %' OR ${w}.note LIKE 'Note envoyée à %')`;

/**
 * When a person really worked on the order (the owner, 28 Nov 2026: an alert is « En cours » only by real work — a call,
 * a status, « Relivrer », a réclamation, a request to the company), one row « at » each: the alert's clock stops at the
 * first one (alertClocks), and an alert without one is « ignorée ». Never work: a line Pilotix writes in a person's name
 * (« Équipe responsable : suivi », « Rendue à la file… », « Modification refusée par ZR »), a typed note, an edit,
 * giving the alert to an agent, a chat message, a bot's or a company's line, a delivery.
 */
export const actedAtSql = (o: string) => `SELECT w.at FROM order_events w
   WHERE w.order_id = ${o}.id AND ${byPerson('w')}
     AND (w.kind IN ${ACTED_KINDS_SQL} OR (w.kind = 'note' AND (w.to_value = 'suivi_rappel' OR ${askedSql('w')})))
     AND NOT (w.kind = 'follow_status' AND w.to_value = 'delivered')
  UNION ALL SELECT c.created_at FROM claims c WHERE c.order_id = ${o}.id AND c.created_by IS NOT NULL
  UNION ALL SELECT p.created_at FROM parcel_changes p WHERE p.order_id = ${o}.id AND p.created_by IS NOT NULL`;

/** the parcel's first alert */
const firstAlert = (o: string) => `(SELECT min(a.at) FROM order_events a WHERE a.order_id = ${o}.id AND a.kind = 'follow_status' AND a.to_value = 'alert')`;
/** its delivery after that alert (none yet: now) */
const deliveredAfter = (o: string) =>
  `coalesce((SELECT min(d.at) FROM order_events d WHERE d.order_id = ${o}.id AND d.kind = 'follow_status' AND d.to_value = 'delivered' AND d.at > ${firstAlert(o)}), now())`;
/** the people's real work on the alert, from its first alert to its delivery */
const actions = (o: string) => `FROM (${actedAtSql(o)}) x WHERE x.at > ${firstAlert(o)} AND x.at <= ${deliveredAfter(o)}`;

/** its delivery (the last one; none yet: now) */
const deliveredAt = (o: string) => `coalesce((SELECT max(d.at) FROM order_events d WHERE d.order_id = ${o}.id AND d.kind = 'follow_status' AND d.to_value = 'delivered'), now())`;
/** its last alert before that delivery */
const lastAlert = (o: string) =>
  `(SELECT max(a.at) FROM order_events a WHERE a.order_id = ${o}.id AND a.kind = 'follow_status' AND a.to_value = 'alert' AND a.at <= ${deliveredAt(o)})`;
/** « Relivrer »: a person put its last alert back on the road (suivi.resolve « Résolu », the old « Traiter », a
 *  manager's status), before the delivery. One pressed before the alert came back (the company refused, or failed again)
 *  does not count: that alert stayed without a « Relivrer ». Also the customer's tap on Suivi's reactivation link, the
 *  parcel back on the road from « En retour » in the name of the agent who sent him the link (`relink`: suivilink.ts —
 *  the owner, 1 Dec 2026: « the agent who sent it » is paid). */
const relivres = (o: string) => `FROM order_events r
   WHERE r.order_id = ${o}.id AND r.kind = 'follow_status' AND (r.from_value = 'alert' OR (r.from_value = 'returning' AND r.data->>'relink' = 'true'))
     AND r.to_value IN ('shipped', 'out_for_delivery')
     AND ${byPerson('r')} AND r.at >= ${lastAlert(o)} AND r.at <= ${deliveredAt(o)}`;

/** the parcel was an alert at least once */
export const hadAlertSql = (o: string) => `EXISTS (SELECT 1 FROM order_events a WHERE a.order_id = ${o}.id AND a.kind = 'follow_status' AND a.to_value = 'alert')`;
/** someone worked on its alert (moved it to « En cours ») before the delivery: not « ignorée » */
export const alertTouchedSql = (o: string) => `EXISTS (SELECT 1 ${actions(o)})`;
/** someone sent its last alert back on the road with « Relivrer » before the delivery: Résolu, and the suivi pay */
export const relivreSql = (o: string) => `EXISTS (SELECT 1 ${relivres(o)})`;
/** who did (the last « Relivrer » before the delivery; null: nobody): « Sauvé par », the one paid */
export const relivreurSql = (o: string) => `(SELECT r.user_id ${relivres(o)} ORDER BY r.at DESC, r.id DESC LIMIT 1)`;
/** when its first alert came */
export const firstAlertSql = firstAlert;

// « Commandes sauvées » (the owner, 30 Nov 2026: « we name it order sauvé, either by swap or by réclamation », « always
// by delivered »): a delivered order saved by the team — its last alert sent back with « Relivrer » (the réclamation to
// deliver again), or another customer's parcel it got by a swap instead of going back. Paid to the one who saved it.

/** the line « Colis swappé depuis … » that gave the order its parcel, still true (no « Annuler le swap » since) */
const swapIns = (o: string) => `FROM order_events s
   WHERE s.order_id = ${o}.id AND s.kind = 'follow_status' AND s.data->>'swap_from' IS NOT NULL
     AND NOT EXISTS (SELECT 1 FROM order_events u WHERE u.order_id = ${o}.id AND u.kind = 'follow_status' AND u.data->>'unswap' IS NOT NULL AND u.at >= s.at)`;
/** the order got its parcel by a swap: another customer's parcel, given to it instead of going back */
export const swappedInSql = (o: string) => `EXISTS (SELECT 1 ${swapIns(o)})`;
/** the order whose customer did not take the parcel (the swap's first order), its id */
export const swapFromSql = (o: string) => `(SELECT (s.data->>'swap_from')::bigint ${swapIns(o)} ORDER BY s.at DESC, s.id DESC LIMIT 1)`;
/** who made that swap: the person who pressed « Swap » (or « J’ai fait le swap dans ZR »); one Pilotix saw alone in the
 *  company's space: the person who closed the first order's alert « Perdu » (he decided it); else nobody */
export const swapperSql = (o: string) => `(SELECT coalesce(s.user_id, (SELECT l.user_id FROM order_events l
     WHERE l.order_id = (s.data->>'swap_from')::bigint AND l.kind = 'suivi_motif' AND l.from_value = 'lost' AND l.user_id IS NOT NULL
     ORDER BY l.at DESC, l.id DESC LIMIT 1)) ${swapIns(o)} ORDER BY s.at DESC, s.id DESC LIMIT 1)`;
/** the line « Colis swappé vers le même client » (delivery.ts › reRouteSeen, the owner's « A » of 12 Dec 2026): the order
 *  took its own parcel back on the road under a new number, to another wilaya (a swap made in ZR to the same customer) */
const reroutes = (o: string) => `FROM order_events s
   WHERE s.order_id = ${o}.id AND s.kind = 'follow_status' AND s.data->>'reroute' = 'true'`;
/** the order went back on the road by a swap to the same customer (a new number, another wilaya) */
export const reroutedSql = (o: string) => `EXISTS (SELECT 1 ${reroutes(o)})`;
/** who made that swap: the person Pilotix saw do it; one seen alone in the company's space: the last one who sent it
 *  to Swap (« Envoyer au Swap ») before, else the last one who closed its alert « Perdu »; else nobody */
export const rerouterSql = (o: string) => `(SELECT coalesce(s.user_id,
     (SELECT w.user_id FROM order_events w WHERE w.order_id = ${o}.id AND w.kind = 'suivi_swap' AND w.to_value = 'asked' AND w.user_id IS NOT NULL
        AND w.at <= s.at ORDER BY w.at DESC, w.id DESC LIMIT 1),
     (SELECT l.user_id FROM order_events l WHERE l.order_id = ${o}.id AND l.kind = 'suivi_motif' AND l.from_value = 'lost' AND l.user_id IS NOT NULL
        AND l.at <= s.at ORDER BY l.at DESC, l.id DESC LIMIT 1)) ${reroutes(o)} ORDER BY s.at DESC, s.id DESC LIMIT 1)`;
/** saved: « Relivrer » on its last alert, or a swap (another customer's parcel, or its own swapped to the same customer:
 *  the owner, 12 Dec 2026, « yes » to « this kind of swap counts as « Sauvé » and in the agent's pay ») — a « Commande
 *  sauvée » once delivered */
export const savedSql = (o: string) => `(${relivreSql(o)} OR ${swappedInSql(o)} OR ${reroutedSql(o)})`;
/**
 * Hint, never the rule: a history line `e` that every saved order has (each part of savedSql needs one of these). Reading
 * the rule costs about ten looks in the history per order: Suivi first keeps the few orders with such a line, then asks
 * the rule (ledger S-06, docs/slow-queries.md). A new way of being saved in savedSql goes here too (slowqueries.test.ts).
 */
export const savedHintSql = (e: string) =>
  `(${e}.kind = 'follow_status' AND (${e}.from_value IN ('alert', 'returning') OR ${e}.data->>'swap_from' IS NOT NULL OR ${e}.data->>'reroute' = 'true'))`;
/** who saved it (« Sauvée par », the one paid): the one who pressed « Relivrer », else the one who made the swap */
export const saverSql = (o: string) =>
  `coalesce(${relivreurSql(o)}, CASE WHEN ${swappedInSql(o)} THEN ${swapperSql(o)} END, CASE WHEN ${reroutedSql(o)} THEN ${rerouterSql(o)} END)`;

/**
 * Its last alert was treated by the team — « Relivrer », « Modifier », « Annuler » (a person moved it out of « alert »)
 * — and it is no alert again since: its agent manager and its suivi agent stay as they are, only the administrator
 * changes them (the owner, 11 Dec 2026, « Alert treated »: the Suivi agent manager is paid on it, ordermanagers.ts).
 */
export const alertTreatedSql = (o: string) => `(${o}.follow_status IS DISTINCT FROM 'alert' AND EXISTS (SELECT 1 FROM order_events t
   WHERE t.order_id = ${o}.id AND t.kind = 'follow_status' AND t.from_value = 'alert' AND t.to_value IS DISTINCT FROM 'alert' AND ${byPerson('t')}
     AND t.at >= (SELECT max(a.at) FROM order_events a WHERE a.order_id = ${o}.id AND a.kind = 'follow_status' AND a.to_value = 'alert')))`;
