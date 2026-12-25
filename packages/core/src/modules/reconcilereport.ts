// The report of one shop's old differences (ledger P2-09, AGENTS.md §8): everything `reconcileShop` finds with `full`,
// written for the owner: the list and its numbers only, never how to correct (his choice, D50 A, 24 Dec 2026: a wrong
// advice followed word for word would move real money or pieces). Nothing is corrected here: each correction is decided
// with him, one by one, then a dated entry beside the originals, which stay as they are.
//
// Private: it holds a shop's stock and money. It is written on the owner's PC only (apps/server/src/reconcilereport.ts,
// a folder git ignores), never in this repo, which is public. No customer name or phone is in it: order numbers only.
import { RECONCILE_LABEL, RECONCILE_MONEY, type ReconcileCheck, type ReconcileFinding, type ShopReconcile } from './reconcile';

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
    t.n ? `**${nf(t.n)} écart(s)** : ${nf(t.da)} DA et ${nf(t.pieces)} pièce(s), chaque écart compté en positif. Un même problème peut apparaître dans deux listes : les totaux ne s’additionnent donc pas en une perte.` : '**Aucun écart.**',
    '',
  ];
  for (const check of ORDER) {
    const list = r.findings.filter((f) => f.check === check).sort((a, b) => (b.month ?? '').localeCompare(a.month ?? ''));
    if (!list.length) continue;
    const unit = RECONCILE_MONEY.includes(check) ? 'DA' : 'pièces';
    const s = reconcileTotals(list);
    const label = RECONCILE_LABEL[check];
    out.push(`## ${label[0].toUpperCase()}${label.slice(1)} — ${nf(s.n)}, ${nf(s.da + s.pieces)} ${unit}`, '');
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
