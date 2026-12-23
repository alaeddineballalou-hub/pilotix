// The report of one shop's old differences (ledger P2-09, AGENTS.md §8): everything `reconcileShop` finds with `full`,
// written for the owner with a PROPOSED correction for each kind. Nothing is corrected here or anywhere by itself: each
// correction is the owner's decision, then a dated entry beside the originals, which stay as they are.
//
// Private: it holds a shop's stock and money. It is written on the owner's PC only (apps/server/src/reconcilereport.ts,
// a folder git ignores), never in this repo, which is public. No customer name or phone is in it: order numbers only.
import { RECONCILE_LABEL, RECONCILE_MONEY, type ReconcileCheck, type ReconcileFinding, type ShopReconcile } from './reconcile';

/** What each kind means, and the entry proposed (French, like the Doctor's labels and the owner's « À faire » page). */
export const RECONCILE_PROPOSAL: Record<ReconcileCheck, string> = {
  stock:
    'Compter le rayon d’abord. Si le nombre compté est celui du stock, il manque seulement une ligne dans les mouvements : une ligne d’ajustement datée, le stock ne change pas. Sinon, un inventaire daté en plus, au nombre compté.',
  lots: 'Compter les pièces de chaque lot, puis baisser les lots trop grands par un ajustement daté. Le stock ne change pas.',
  shipped:
    'Vérifier d’abord si un inventaire fait depuis le départ a déjà rattrapé le stock : si oui, rien à corriger. Sinon, un mouvement daté du jour, lié à la commande, pour la différence.',
  returned:
    'Vérifier que le colis est bien revenu, et qu’aucun inventaire fait depuis ne l’a déjà compté. Ensuite, un mouvement d’entrée daté du jour, lié à la commande (à vendre ou cassé).',
  resent: 'Si aucun inventaire fait depuis ne l’a déjà rattrapé : un mouvement de sortie daté du jour, lié à la commande.',
  nowhere: 'Demander si l’argent a été reçu. Oui : un versement daté du jour avec ces commandes. Non : elles redeviennent « à recevoir ».',
  twice: 'Trouver le vrai versement de chaque commande. L’autre est compensé par une ligne d’ajustement datée, avec sa raison ; il n’est pas effacé.',
  notDelivered: 'Vérifier la commande. Vraiment livrée : la remettre « Livrée ». Sinon : une ligne de caisse en moins, datée du jour, liée au versement.',
  versement: 'Comparer avec l’argent vraiment reçu (relevé de la société, caisse). Une ligne d’ajustement datée pour la différence ; le versement reste comme il est.',
  transfer: 'Trouver quel côté du transfert est faux, puis une ligne datée dans cette caisse pour l’équilibrer.',
};

/** the report's order: money first, then stock */
const ORDER: ReconcileCheck[] = [...RECONCILE_MONEY, 'stock', 'lots', 'shipped', 'returned', 'resent'];

const nf = (n: number) => String(Math.round(n)).replace(/\B(?=(\d{3})+(?!\d))/g, ' ');
/** product names and depots are typed by people: one line, and no character that breaks the table */
const cell = (s: string) => s.replace(/\s+/g, ' ').replace(/[\\|`*_<>[\]]/g, (c) => `\\${c}`).trim();
const monthName = (m: string | null) => (m ? `${m.slice(5)}/${m.slice(0, 4)}` : 'depuis toujours');

export interface ReconcileTotals {
  /** differences */
  n: number;
  pieces: number;
  da: number;
}
export function reconcileTotals(findings: ReconcileFinding[]): ReconcileTotals {
  const out = { n: 0, pieces: 0, da: 0 };
  for (const f of findings) {
    out.n += f.n;
    out[RECONCILE_MONEY.includes(f.check) ? 'da' : 'pieces'] += f.gap;
  }
  return out;
}

/** One shop's report. `r` must come from `reconcileShop(…, { full: true })`: a shortened one is refused, never passed off as complete. */
export function reconcileMarkdown(shop: string, r: ShopReconcile, o: { at: string; source: string }): string {
  for (const f of r.findings) if (f.items?.length !== f.n) throw new Error(`report not complete: ${f.check} ${f.month ?? ''}`);
  const t = reconcileTotals(r.findings);
  const out = [
    `# ${cell(shop)} : anciens écarts de stock et d’argent`,
    '',
    `${cell(o.source)} · lu le ${o.at} · lecture seule : **rien n’a été corrigé**.`,
    '',
    t.n ? `**${nf(t.n)} écart(s)** : ${nf(t.da)} DA et ${nf(t.pieces)} pièce(s), chaque écart compté en positif. Un même problème peut apparaître dans deux listes.` : '**Aucun écart.**',
    '',
  ];
  for (const check of ORDER) {
    const list = r.findings.filter((f) => f.check === check).sort((a, b) => (b.month ?? '').localeCompare(a.month ?? ''));
    if (!list.length) continue;
    const unit = RECONCILE_MONEY.includes(check) ? 'DA' : 'pièces';
    const s = reconcileTotals(list);
    const label = RECONCILE_LABEL[check];
    out.push(`## ${label[0].toUpperCase()}${label.slice(1)} — ${nf(s.n)}, ${nf(s.da + s.pieces)} ${unit}`, '', `Correction proposée (à décider, rien n’est fait) : ${RECONCILE_PROPOSAL[check]}`, '');
    out.push(`| Mois | Quoi | Écart (${unit}) |`, '|---|---|---|');
    for (const f of list) for (const i of f.items!) out.push(`| ${monthName(f.month)} | ${cell(i.label)} | ${nf(Math.abs(i.gap))} |`);
    out.push('');
  }
  if (r.months.length) {
    out.push('## Argent livré, mois par mois (DA)', '', '| Mois | Livré | Reçu | Encore dehors | Écart |', '|---|---|---|---|---|');
    for (const m of r.months) out.push(`| ${monthName(m.month)} | ${nf(m.delivered)} | ${nf(m.received)} | ${nf(m.outside)} | ${nf(m.diff)} |`);
    out.push('');
  }
  return out.join('\n');
}
