// The report of one shop's old differences (ledger P2-09, AGENTS.md §8): everything `reconcileShop` finds with `full`,
// written for the owner with a PROPOSED correction for each kind. Nothing is corrected here or anywhere by itself: each
// correction is the owner's decision, then a dated entry beside the originals, which stay as they are.
//
// Private: it holds a shop's stock and money. It is written on the owner's PC only (apps/server/src/reconcilereport.ts,
// a folder git ignores), never in this repo, which is public. No customer name or phone is in it: order numbers only.
import { RECONCILE_LABEL, RECONCILE_MONEY, type ReconcileCheck, type ReconcileFinding, type ShopReconcile } from './reconcile';

/**
 * The correction proposed for each kind (French, like the Doctor's labels and the owner's « À faire » page). A kind that
 * holds several cases says each one; the row's « Détail » tells which, and which way the numbers are wrong.
 */
export const RECONCILE_PROPOSAL: Record<ReconcileCheck, string> = {
  stock:
    'Une ligne d’ajustement datée dans les mouvements seuls, du nombre écrit en « Détail » : le stock affiché ne change pas. Un inventaire ne corrige pas cet écart (il bouge les deux ensemble). Si le rayon compté n’est pas le stock affiché, faire l’inventaire après, en plus. Entre [ ] : des commandes parties sans mouvement de ce produit, une cause possible.',
  lots: 'Compter les pièces de chaque lot, puis baisser les lots trop grands par un ajustement daté. Le stock ne change pas.',
  shipped:
    'D’abord compter le rayon : si le nombre compté est celui du stock affiché, rien à sortir ni à entrer (un inventaire l’a déjà rattrapé, ou le stock a baissé sans mouvement : voir la ligne du produit dans « stock différent de ses mouvements »). Sinon, un ajustement daté du jour, lié à la commande. Sorti moins que commandé : une sortie de la différence. Sorti plus que commandé : une entrée de la différence. Un colis « sorti 0, revenu 0 » déjà revenu est aussi dans « retours reçus » : la sortie et l’entrée vont ensemble et s’annulent. Faire les deux, ou aucune, jamais une seule.',
  returned:
    'D’abord vérifier le colis reçu et compter le rayon : si le nombre compté est celui du stock affiché, rien à entrer ni à sortir (des pièces cassées mises à part : les compter dans le stock cassé). Sinon, un ajustement daté du jour, lié à la commande. Revenu moins que commandé : une entrée (à vendre ou cassé). Revenu plus que commandé : une sortie. « Sorti 0, revenu 0 » : le colis est aussi dans « colis partis » (sauf un colis swappé : ne rien ajuster), ses deux ajustements vont ensemble et s’annulent. Faire les deux, ou aucun, jamais un seul.',
  resent: 'D’abord compter le rayon : si le nombre compté est celui du stock affiché, rien à sortir. Sinon, un ajustement de sortie daté du jour, lié à la commande, pour les pièces revenues puis reparties (noté « ajustement », pas « expédié » : sinon un nouvel écart apparaît).',
  nowhere:
    'Demander si l’argent a été reçu. Non : la commande redevient « à recevoir ». Oui : elle redevient « à recevoir », puis un versement daté du jour dans la caisse qui a l’argent (Pilotix refuse un versement pour une commande déjà encaissée). Si cet argent est déjà dans la caisse par une autre ligne, ne pas l’ajouter une deuxième fois.',
  twice:
    'Deux cas, voir « Détail ». Un seul versement et encore « à recevoir » : l’argent est reçu une fois, marquer la commande encaissée, ne rien enlever de la caisse. Plusieurs versements : trouver le vrai, puis compenser l’autre par une ligne datée ; aucun n’est effacé.',
  notDelivered:
    'Vérifier la commande. Vraiment livrée : la remettre « Livrée ». Pas livrée et dans un versement : si l’argent a été rendu, ou n’est jamais arrivé, une ligne en moins datée du jour dans la caisse de ce versement. Pas livrée et dans aucun versement : ne rien enlever de la caisse, retirer seulement la marque « encaissée ».',
  versement:
    'Comparer avec l’argent vraiment reçu (relevé de la société, caisse). Égal au net du versement : la caisse est juste, noter seulement pourquoi les commandes diffèrent. Différent : une ligne datée de « reçu − net » dans sa caisse (en plus ou en moins). Le versement reste comme il est.',
  transfer: 'Voir les deux côtés en « Détail ». Si l’argent a bougé : une ligne datée pour le côté qui manque. S’il n’a pas bougé : une ligne datée contraire au côté qui reste.',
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
    t.n ? `**${nf(t.n)} écart(s)** : ${nf(t.da)} DA et ${nf(t.pieces)} pièce(s), chaque écart compté en positif. Un même problème peut apparaître dans deux listes : lire toutes les lignes d’une commande ou d’un produit avant d’en corriger une. Après une correction, une ligne peut rester ici, car les lignes d’origine ne changent jamais.` : '**Aucun écart.**',
    '',
  ];
  for (const check of ORDER) {
    const list = r.findings.filter((f) => f.check === check).sort((a, b) => (b.month ?? '').localeCompare(a.month ?? ''));
    if (!list.length) continue;
    const unit = RECONCILE_MONEY.includes(check) ? 'DA' : 'pièces';
    const s = reconcileTotals(list);
    const label = RECONCILE_LABEL[check];
    out.push(`## ${label[0].toUpperCase()}${label.slice(1)} — ${nf(s.n)}, ${nf(s.da + s.pieces)} ${unit}`, '', `Correction proposée (à décider, rien n’est fait) : ${RECONCILE_PROPOSAL[check]}`, '');
    out.push(`| Mois | Quoi | Détail | Écart (${unit}) |`, '|---|---|---|---|');
    for (const f of list) for (const i of f.items!) out.push(`| ${monthName(f.month)} | ${cell(i.label)} | ${cell(i.detail)} | ${nf(Math.abs(i.gap))} |`);
    out.push('');
  }
  if (r.months.length) {
    out.push('## Argent livré, mois par mois (DA)', '', 'Compté avec le total des commandes : un versement dont le montant est faux est dans sa liste, pas ici.', '', '| Mois | Livré | Reçu | Encore dehors | Écart |', '|---|---|---|---|---|');
    for (const m of r.months) out.push(`| ${monthName(m.month)} | ${nf(m.delivered)} | ${nf(m.received)} | ${nf(m.outside)} | ${nf(m.diff)} |`);
    out.push('');
  }
  return out.join('\n');
}
