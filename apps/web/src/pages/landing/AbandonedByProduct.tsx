// Landing pages › Abandonnées › « Par produit » (the owner's choice 5 « Taux », 2 Dec 2026): the cards' numbers, one line
// per product, with its confirmation and delivery rates. Green: better than the shop's average (the « Total » line), red:
// worse (3 points apart), grey: fewer than 5 orders to judge on. Counted by the server (modules/landingbyproduct.ts).
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { Out } from '../../lib/backend';
import { da, n, pct } from '../../lib/format';
import { Help, Icon } from '../../ui/kit';

type Row = Out<'landing.leads'>['byProduct'][number];
type Key = 'carts' | 'abandoned' | 'converted' | 'conf' | 'deliv' | 'saved';
/** under this many orders (confirmation) or confirmed orders (delivery) a rate is shown grey: too few to judge */
const MIN_BASE = 5;
/** 3 points over or under the shop's rate: green or red */
const GAP = 0.03;

const rate = (a: number, b: number) => (b ? a / b : null);
/** « 80 100 » and a small « DA » (as the cards above) */
function Money({ v }: { v: number }) {
  const s = da(v);
  const i = s.lastIndexOf(' ');
  return (
    <span className="ltr">
      {s.slice(0, i)} <small>{s.slice(i + 1)}</small>
    </span>
  );
}

function Rate({ v, base, avg, count, total }: { v: number | null; base: number; avg: number | null; count: number; total?: boolean }) {
  if (v === null) return <span className="lp-abp-none">—</span>;
  const tone = total || avg === null ? 'mid' : base < MIN_BASE ? 'few' : v >= avg + GAP ? 'good' : v <= avg - GAP ? 'bad' : 'mid';
  return (
    <span className="lp-abp-rate">
      <span className={`lp-abp-pill ${tone}`}>{pct(v)}</span>
      <small>{n(count)}</small>
    </span>
  );
}

export function AbandonedByProduct({ rows }: { rows: Row[] | undefined }) {
  const { t } = useTranslation();
  const [sort, setSort] = useState<Key>('carts');
  const [desc, setDesc] = useState(true);
  if (!rows?.length) return null;
  const tot = rows.reduce(
    (a, r) => ({
      carts: a.carts + r.carts,
      abandoned: a.abandoned + r.abandoned,
      converted: a.converted + r.converted,
      orders: a.orders + r.orders,
      confirmed: a.confirmed + r.confirmed,
      delivered: a.delivered + r.delivered,
      deliveredValue: a.deliveredValue + r.deliveredValue,
    }),
    { carts: 0, abandoned: 0, converted: 0, orders: 0, confirmed: 0, delivered: 0, deliveredValue: 0 },
  );
  const avgC = rate(tot.confirmed, tot.orders);
  const avgL = rate(tot.delivered, tot.confirmed);
  const val = (r: Row, k: Key) =>
    k === 'conf' ? (rate(r.confirmed, r.orders) ?? -1) : k === 'deliv' ? (rate(r.delivered, r.confirmed) ?? -1) : k === 'saved' ? r.deliveredValue : k === 'carts' ? r.carts : k === 'abandoned' ? r.abandoned : r.converted;
  const shown = [...rows].sort((a, b) => (desc ? 1 : -1) * (val(b, sort) - val(a, sort)) || b.carts - a.carts);
  const cols: { k: Key; label: string }[] = [
    { k: 'carts', label: t('landing.abp.carts') },
    { k: 'abandoned', label: t('landing.abp.todo') },
    { k: 'converted', label: t('landing.abp.added') },
    { k: 'conf', label: t('landing.abp.confRate') },
    { k: 'deliv', label: t('landing.abp.delivRate') },
    { k: 'saved', label: t('landing.abp.saved') },
  ];
  const head = (c: (typeof cols)[number]) => {
    const on = sort === c.k;
    return (
      <span key={c.k} role="columnheader" aria-sort={on ? (desc ? 'descending' : 'ascending') : 'none'}>
        <button
          type="button"
          className={`lp-abp-s ${on ? 'on' : ''}`}
          onClick={() => {
            if (on) setDesc(!desc);
            else {
              setSort(c.k);
              setDesc(true);
            }
          }}
        >
          {c.label}
          <span className="lp-abp-arr" aria-hidden="true">
            {on ? (desc ? '▼' : '▲') : '↕'}
          </span>
        </button>
      </span>
    );
  };
  const line = (r: Row | null) => {
    const x = r ?? { ...tot, productId: null, name: '', photo: null, variants: 0, dismissed: 0 };
    return (
      <div key={r ? (r.productId ?? 'none') : 'total'} className={`lp-abp-r ${r ? '' : 'tot'}`} role="row">
        <span className="lp-abp-p" role="cell">
          {r ? (
            <>
              <span className="pd-thumb" aria-hidden="true">
                {r.photo ? <img src={r.photo} alt="" loading="lazy" /> : <Icon name="package" />}
              </span>
              <span className="lp-abp-pt">
                <b dir="auto">{r.name || t('landing.abp.noProduct')}</b>
                {r.productId !== null && r.variants > 0 && <small>{t('landing.abp.variants', { count: r.variants })}</small>}
              </span>
            </>
          ) : (
            <span className="lp-abp-pt">
              <b>{t('landing.abp.total', { count: rows.length })}</b>
            </span>
          )}
        </span>
        <span className="lp-abp-n b" role="cell" data-l={t('landing.abp.cartsLong')}>
          <span>{n(x.carts)}</span>
        </span>
        <span className={`lp-abp-n ${x.abandoned ? 'warn' : 'zero'}`} role="cell" data-l={t('landing.abp.todo')}>
          <span>{n(x.abandoned)}</span>
        </span>
        <span className={`lp-abp-n ${x.converted ? '' : 'zero'}`} role="cell" data-l={t('landing.abp.added')}>
          <span>{n(x.converted)}</span>
        </span>
        <span className="lp-abp-n" role="cell" data-l={t('landing.abp.confRate')}>
          <Rate v={rate(x.confirmed, x.orders)} base={x.orders} avg={avgC} count={x.confirmed} total={!r} />
        </span>
        <span className="lp-abp-n" role="cell" data-l={t('landing.abp.delivRate')}>
          <Rate v={rate(x.delivered, x.confirmed)} base={x.confirmed} avg={avgL} count={x.delivered} total={!r} />
        </span>
        <span className={`lp-abp-n ${x.deliveredValue ? 'ok' : 'zero'}`} role="cell" data-l={t('landing.abp.saved')}>
          <Money v={x.deliveredValue} />
        </span>
      </div>
    );
  };
  return (
    <section className="card lp-abp">
      <div className="lp-abp-h">
        <h2>
          {t('landing.abp.title')}
          <Help text={t('landing.abp.help', { min: MIN_BASE })} label={t('landing.abp.title')} />
        </h2>
        <span className="lp-abp-sub">{t('landing.abp.sub', { c: pct(avgC), l: pct(avgL) })}</span>
      </div>
      <div className="lp-abp-t" role="table" aria-label={t('landing.abp.title')}>
        <div className="lp-abp-r head" role="row">
          <span role="columnheader">{t('landing.abp.product')}</span>
          {cols.map(head)}
        </div>
        {shown.map((r) => line(r))}
        {line(null)}
      </div>
    </section>
  );
}
