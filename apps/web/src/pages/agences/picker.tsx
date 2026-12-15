// The products an agency or a marketer gets, and what other agencies already have: used by « Agences » / « Marketers »
// (agences/index.tsx) and by the marketer's invite in Pro (pro/index.tsx). In a file of its own so that those two pages do
// not import each other (P4-03a: the build's « Circular chunk: card -> index -> card » warning, issues L6).
import { AgencyLinkInfo, AgencyTask, PartnerKind } from '@pilotix/shared';
import { useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { Out } from '../../lib/backend';
import { Icon } from '../../ui/kit';
import { useTp } from '../agency/parts';

type Product = Out<'partners.home'>['products'][number];

/**
 * What other agencies already have, for one of these tasks: their products (they go to them), or every product.
 * Marketers share products (each one is judged on its own ad sets): nothing is taken.
 */
export function takenBy(links: AgencyLinkInfo[], exceptId: number | null, tasks: AgencyTask[], kind: PartnerKind = 'agency') {
  const map = new Map<number, string>();
  let all: string | null = null;
  if (kind === 'marketer') return { map, all };
  for (const l of links) {
    if (l.kind !== 'agency' || l.status !== 'active' || l.id === exceptId || !l.tasks.some((k) => tasks.includes(k))) continue;
    if (l.products === null) all = l.agency.name;
    else for (const p of l.products) map.set(p, l.agency.name);
  }
  return { map, all };
}

/** « Tous les produits (aussi les nouveaux) » or a choice of products (those of another agency are shown, not offered). */
export function ProductPicker({ products, value, onChange, taken, kind }: { products: Product[]; value: number[] | null; onChange: (v: number[] | null) => void; taken: ReturnType<typeof takenBy>; kind: PartnerKind }) {
  const { t } = useTranslation();
  const tp = useTp(kind);
  const [q, setQ] = useState('');
  // the products still free first, those of another agency after
  const shown = useMemo(
    () => products.filter((p) => !q.trim() || p.name.toLowerCase().includes(q.trim().toLowerCase())).sort((a, b) => Number(taken.map.has(a.id)) - Number(taken.map.has(b.id))),
    [products, q, taken],
  );
  const sel = new Set(value ?? []);
  return (
    <div className="agx-products">
      <label className={`agx-pick-it ${value === null ? 'on' : ''} ${taken.all ? 'agx-taken' : ''}`}>
        <input type="radio" checked={value === null} disabled={!!taken.all} onChange={() => onChange(null)} />
        <Icon name="layers" />
        <span>
          <b>{t('agency.allProducts')}</b>
          <small className="muted">{taken.all ? t('agency.store.allTaken', { name: taken.all }) : tp('allProductsHelp')}</small>
        </span>
      </label>
      <label className={`agx-pick-it ${value !== null ? 'on' : ''}`}>
        <input type="radio" checked={value !== null} onChange={() => onChange(value ?? [])} />
        <Icon name="tag" />
        <span>
          <b>{t('agency.someProducts')}</b>
          <small className="muted">{tp('someProductsHelp')}</small>
        </span>
      </label>
      {value !== null && (
        <div className="agx-plist">
          <input type="search" value={q} onChange={(e) => setQ(e.target.value)} placeholder={t('agency.searchProduct')} aria-label={t('agency.searchProduct')} />
          <ul className="agx-checks">
            {shown.map((p) => {
              const other = taken.map.get(p.id);
              return (
                <li key={p.id}>
                  <label className={other ? 'agx-taken' : ''}>
                    <input type="checkbox" checked={sel.has(p.id)} disabled={!!other && !sel.has(p.id)} onChange={() => onChange(sel.has(p.id) ? [...sel].filter((x) => x !== p.id) : [...sel, p.id])} />
                    <span>
                      <b>{p.name}</b>
                      {!p.active && <small className="muted">{t('agency.inactive')}</small>}
                    </span>
                    {other && <span className="chip">{t('agency.store.takenBy', { name: other })}</span>}
                  </label>
                </li>
              );
            })}
            {!shown.length && <li className="muted small">{t('common.noResults')}</li>}
          </ul>
          <small className="muted">{t('agency.nChosen', { count: sel.size })}</small>
        </div>
      )}
    </div>
  );
}
