// Confirmées › Statistiques: the orders behind a number of the table (the owner, 2 Dec 2026: « when we press any number
// in the table it opens the orders counted… and why », then his choice « 5 when we hover and 4 if we click or click on
// voir tout »). Hovering a number shows a small bubble — why in short (its boxes), the latest orders, « Voir tout » —;
// a click, or « Voir tout », opens a window with a tab per number of the line, its boxes as filters, and the orders, each
// with why. On a phone (no hover) a tap opens the window from the bottom. The server lists the very leads the number
// counts (confirmation.ts › cfLeads): the same filters, the same view, the line's own rule.
import { CSSProperties, ReactNode, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { useTranslation } from 'react-i18next';
import type { TFunction } from 'i18next';
import type { In, Out } from '../../lib/backend';
import { useAgentName } from '../../lib/agentName';
import { da, n, when, wilayaName } from '../../lib/format';
import { closeModal, openOrder } from '../../lib/modals';
import { useRpcFor } from '../../lib/query';
import { Seller, useScope } from '../../lib/seller';
import { ErrorBox, Loading } from '../../ui/kit';
import { Modal } from '../../ui/modal';
import { Counters, NextAction, type CounterTone } from './counters';
import '../orders/phone.css';

/** the numbers of a line, a tab each in the window */
export const CF_SETS = ['leads', 'qualified', 'confirmed', 'cancelled', 'fake', 'pending'] as const;
/** what pulls each rate down (the owner's answer « a », 2 Dec 2026): Qualité, Taux conf., Upsell, Taux livr., Taux final */
export const RATE_SETS = ['bad', 'notConfirmed', 'noUpsell', 'notDelivered', 'notFinal'] as const;
export type CfSet = (typeof CF_SETS)[number] | (typeof RATE_SETS)[number];
/** the header word of each number's column */
const SET_COL: Record<(typeof CF_SETS)[number], string> = { leads: 'cLeads', qualified: 'cQualified', confirmed: 'cConfirmed', cancelled: 'cCancelled', fake: 'cFake', pending: 'cPending' };
const isRate = (s: CfSet): s is (typeof RATE_SETS)[number] => (RATE_SETS as readonly string[]).includes(s);
const setLabel = (t: TFunction, s: CfSet) => (isRate(s) ? t(`confirmation.cfo.set.${s}`) : t(`confirmation.cfs.${SET_COL[s]}`));
/** a rate's own words, when a rate was pressed: « Qualité » and « 89 % » */
export interface CfRate {
  what: string;
  v: string;
}

/** A line of the table: its key, the name shown, and its numbers. */
export interface CfLine {
  key: string;
  name: string;
  nums: Record<CfSet, number>;
}
type Base = Omit<In<'confirmation.confirmeesOrders'>, 'line' | 'set' | 'kind' | 'offset' | 'limit'>;
type Rows = Out<'confirmation.confirmeesOrders'>;
type Row = Rows['rows'][number] & { seller?: { id: number; name: string } };

/** Where a line's orders are asked: « Tous les vendeurs » keeps a seller's own lines (s12, s12p40) to that seller. */
function target(scope: Seller | null, key: string): { seller: Seller | null; line: string } {
  const m = /^s(\d+)(.*)$/.exec(key);
  return m ? { seller: Number(m[1]), line: m[2] || 'all' } : { seller: scope, line: key };
}

function useOrders(base: Base, key: string, set: CfSet, limit: number, kind: string | null = null) {
  const tg = target(useScope(), key);
  const q = useRpcFor(tg.seller, 'confirmation.confirmeesOrders', { ...base, line: tg.line, set, limit, ...(kind ? { kind } : {}) }, { staleTime: 30_000 });
  return { q, seller: tg.seller };
}

// ---------------------------------------------------------------- the boxes of a number
const TONE: Record<string, CounterTone> = {
  confirmed: 'ok',
  delivered: 'ok',
  cancelled: 'late',
  client: 'late',
  back: 'late',
  t3: 'late',
  fake: 'info',
  wrong_number: 'info',
  not_ordered: 'info',
  competitor: 'info',
  pending: 'soon',
  noAnswer: 'soon',
  road: 'soon',
  new: 'soon',
  t1: 'soon',
  t2: 'soon',
  cart: 'off',
  duplicate: 'off',
  depot: 'off',
};
const BAR: Record<CounterTone, string> = { ok: 'var(--c-ok-line)', late: 'var(--c-bad-line)', soon: 'var(--c-accent)', info: 'var(--c-info-ink)', off: '#9AA1AD' };

/** A box's words: Terminé › Annulé's types (and, inside « Fake », its reasons), where a confirmed order is, its try. */
function boxLabel(t: TFunction, set: CfSet, k: string): string {
  if (set === 'fake') return k === 'fake' || k === 'wrong_number' ? t(`status.conf.${k}`) : k === 'competitor' ? t('status.fakeReason.competitor') : t('status.cancelReason.not_ordered');
  if (k === 'confirmed') return t('confirmation.cfs.cConfirmed');
  if (k === 'pending') return t('confirmation.cfs.cPending');
  if (k === 'cancelled') return set === 'confirmed' || set === 'notFinal' ? t('confirmation.cfo.k.after') : t('confirmation.cfs.cCancelled');
  if (k === 'client' || k === 'fake' || k === 'noAnswer' || k === 'cart') return t(`orders.ph.lost.${k}`);
  if (k === 'duplicate') return t('status.conf.duplicate');
  return t(`confirmation.cfo.k.${k}`);
}

/** Why an order was lost, in the words of Terminé › Annulé. */
function whyText(t: TFunction, l: NonNullable<Row['lost']>): string {
  if (l.type === 'noAnswer' || l.type === 'cart') return t(`orders.ph.lost.${l.type}`);
  if (l.type === 'duplicate') return t('status.conf.duplicate');
  if (l.type === 'fake') return l.reason === 'fake' || l.reason === 'wrong_number' ? t(`status.conf.${l.reason}`) : l.reason === 'competitor' ? t('status.fakeReason.competitor') : t('status.cancelReason.not_ordered');
  return l.reason === 'none' ? t('orders.ph.none') : t(`status.cancelReason.${l.reason}`, { defaultValue: l.reason });
}

/** The pill of an order: lost (its status), confirmed (where the parcel is), or still in progress (its try). */
function pillOf(t: TFunction, r: Row): { cls: string; text: string } {
  if (r.lost) return { cls: r.confStatus === 'duplicate' ? 'off' : 'bad', text: t(`status.conf.${r.confStatus}`) };
  if (r.kind === 'new' || r.kind === 't1' || r.kind === 't2' || r.kind === 't3' || (r.kind === 'pending' && !r.followStatus))
    return { cls: 'wn', text: r.attempts > 0 ? t('confirmation.cfo.try', { n: r.attempts }) : t('status.conf.new') };
  const f = r.followStatus;
  if (!f) return { cls: 'ok', text: t('status.conf.confirmed') };
  const cls = f === 'delivered' || f === 'exchanged' ? 'ok' : ['returning', 'returned', 'lost', 'cancelled'].includes(f) ? 'bad' : f === 'to_prepare' || f === 'prepared' ? 'off' : 'wn';
  return { cls, text: t(`status.follow.${f}`) };
}

// ---------------------------------------------------------------- the numbers, the bubble, the window
/** Hover and click on the numbers of the table: `num` draws a number, `layer` the bubble and the window. */
export function useCfDrill(base: Base, sub: string) {
  const { t } = useTranslation();
  const [peek, setPeek] = useState<{ line: CfLine; set: CfSet; el: HTMLElement; rate?: CfRate } | null>(null);
  const [open, setOpen] = useState<{ line: CfLine; set: CfSet } | null>(null);
  const timer = useRef<number>();
  // each line as the table shows it now (it refreshes every minute): the bubble and the window read their numbers here
  const lines = useRef(new Map<string, CfLine>());
  const live = (l: CfLine) => lines.current.get(l.key) ?? l;
  const hover = useCanHover();
  const later = (f: () => void, ms: number) => {
    window.clearTimeout(timer.current);
    timer.current = window.setTimeout(f, ms);
  };
  useEffect(() => () => window.clearTimeout(timer.current), []);
  // the bubble sits by its number: a scroll moves the number away, so it closes
  useEffect(() => {
    if (!peek) return;
    const off = () => setPeek(null);
    window.addEventListener('scroll', off, true);
    window.addEventListener('resize', off);
    return () => {
      window.removeEventListener('scroll', off, true);
      window.removeEventListener('resize', off);
    };
  }, [peek]);
  const num = (line: CfLine, set: CfSet, text: ReactNode, rate?: CfRate) => {
    lines.current.set(line.key, line);
    // nothing to open behind a zero
    if (!line.nums[set]) return text;
    const on = (open && open.line.key === line.key && open.set === set) || (peek && peek.line.key === line.key && peek.set === set);
    return (
      <button
        type="button"
        className={`px-sx-n${on ? ' on' : ''}`}
        aria-label={t('confirmation.cfo.open', { set: setLabel(t, set), name: line.name, n: line.nums[set] })}
        aria-haspopup="dialog"
        onMouseEnter={hover ? (e) => { const el = e.currentTarget; later(() => setPeek({ line, set, el, rate }), peek ? 80 : 280); } : undefined}
        onMouseLeave={hover ? () => later(() => setPeek(null), 220) : undefined}
        onClick={(e) => {
          // (a line of the owner's table opens its team: the number opens its orders only)
          e.stopPropagation();
          window.clearTimeout(timer.current);
          setPeek(null);
          setOpen({ line, set });
        }}
      >
        {text}
      </button>
    );
  };
  const layer = (
    <>
      {peek && (
        <Peek
          base={base}
          sub={sub}
          line={live(peek.line)}
          set={peek.set}
          el={peek.el}
          rate={peek.rate}
          onEnter={() => window.clearTimeout(timer.current)}
          onLeave={() => later(() => setPeek(null), 220)}
          onAll={() => {
            setPeek(null);
            setOpen({ line: peek.line, set: peek.set });
          }}
          onClose={() => setPeek(null)}
        />
      )}
      {open && <Window base={base} sub={sub} line={live(open.line)} set={open.set} onClose={() => setOpen(null)} />}
    </>
  );
  return { num, layer };
}

/** a mouse that hovers (not a finger): the bubble is for it only */
function useCanHover() {
  const q = '(hover: hover) and (pointer: fine)';
  const [ok, setOk] = useState(() => typeof window !== 'undefined' && !!window.matchMedia?.(q).matches);
  useEffect(() => {
    const m = window.matchMedia?.(q);
    if (!m) return;
    const on = () => setOk(m.matches);
    m.addEventListener?.('change', on);
    return () => m.removeEventListener?.('change', on);
  }, []);
  return ok;
}

/** The bubble: why in short (the boxes as bars), the 3 latest orders, then « Voir les N commandes ». */
function Peek({ base, sub, line, set, el, rate, onEnter, onLeave, onAll, onClose }: { base: Base; sub: string; line: CfLine; set: CfSet; el: HTMLElement; rate?: CfRate; onEnter: () => void; onLeave: () => void; onAll: () => void; onClose: () => void }) {
  const { t } = useTranslation();
  const { q, seller } = useOrders(base, line.key, set, 3);
  const D = q.data;
  const total = D?.total ?? line.nums[set];
  const ref = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState<{ top: number; left: number; arrow: number; up: boolean } | null>(null);
  // under the number, or over it when the screen has no room below; never off the screen's sides
  useLayoutEffect(() => {
    const r = el.getBoundingClientRect();
    const h = ref.current?.offsetHeight ?? 300;
    const w = ref.current?.offsetWidth ?? 400;
    const up = r.bottom + 12 + h > window.innerHeight - 8 && r.top - 12 - h > 8;
    const left = Math.max(12, Math.min(window.innerWidth - w - 12, r.left + r.width / 2 - w / 2));
    setPos({ top: up ? r.top - 12 - h : r.bottom + 12, left, arrow: r.left + r.width / 2 - left, up });
  }, [el, D]);
  useEffect(() => {
    const k = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    window.addEventListener('keydown', k);
    return () => window.removeEventListener('keydown', k);
  }, [onClose]);
  const title = `${setLabel(t, set)} · ${line.name}`;
  return createPortal(
    <div
      ref={ref}
      className={`px-sx-peek${pos?.up ? ' up' : ''}`}
      role="dialog"
      aria-label={title}
      style={{ top: pos?.top ?? -9999, left: pos?.left ?? -9999, '--ax': `${pos?.arrow ?? 200}px` } as CSSProperties}
      onMouseEnter={onEnter}
      onMouseLeave={onLeave}
    >
      <div className="hd">
        <b dir="auto">{title}</b>
        <b className="ltr">{n(total)}</b>
      </div>
      <small className="sub">{sub}</small>
      {rate && <p className="down">{t('confirmation.cfo.down', { what: rate.what, v: rate.v })}</p>}
      {q.error ? (
        <ErrorBox error={q.error} onRetry={() => q.refetch()} />
      ) : !D ? (
        <div className="wait" aria-hidden="true">
          <i />
          <i />
          <i />
        </div>
      ) : (
        <>
          {D.boxes.length > 0 && (
            <div className="bars">
              {D.boxes.map((b) => (
                <div key={b.k} className="bar">
                  <span dir="auto">{boxLabel(t, set, b.k)}</span>
                  <span className="bk">
                    <i style={{ width: `${Math.max(3, Math.round((b.n * 100) / Math.max(1, D.total)))}%`, background: BAR[TONE[b.k] ?? 'off'] }} />
                  </span>
                  <b className="ltr">{n(b.n)}</b>
                </div>
              ))}
            </div>
          )}
          {D.rows.length > 0 && (
            <>
              <div className="lt">{t('confirmation.cfo.last')}</div>
              {(D.rows as Row[]).map((r) => (
                <button
                  key={`${r.seller?.id ?? ''}-${r.id}`}
                  type="button"
                  className="li"
                  onClick={() => {
                    onClose();
                    openOrder(r.id, r.seller?.id ?? seller ?? undefined);
                  }}
                >
                  <span>
                    <b className="ltr">{r.ref}</b> · {r.customer || '—'}
                    {r.lost ? (
                      <em className={r.lost.type === 'duplicate' ? 'ok' : undefined} dir="auto">
                        {' · '}
                        {t('orders.ph.quote', { v: whyText(t, r.lost) })}
                      </em>
                    ) : (
                      <em className="ok"> · {pillOf(t, r).text}</em>
                    )}
                  </span>
                  <small>{when(r.at)}</small>
                </button>
              ))}
            </>
          )}
          <button type="button" className="go" onClick={onAll}>
            {t('confirmation.cfo.seeAll', { count: total })} ›
          </button>
        </>
      )}
    </div>,
    document.body,
  );
}

/** The window: a tab per number of the line, the boxes of the number (a filter each), and its orders, each with why. */
function Window({ base, sub, line, set: first, onClose }: { base: Base; sub: string; line: CfLine; set: CfSet; onClose: () => void }) {
  const { t } = useTranslation();
  const [set, setSet] = useState<CfSet>(first);
  const [kind, setKind] = useState<string | null>(null);
  const [limit, setLimit] = useState(30);
  const { q, seller } = useOrders(base, line.key, set, limit, kind);
  const D = q.data;
  // on a phone the tabs scroll sideways: the one open stays in sight
  const tabs = useRef<HTMLDivElement>(null);
  useEffect(() => {
    tabs.current?.querySelector('.on')?.scrollIntoView({ inline: 'center', block: 'nearest' });
  }, [set]);
  const pick = (s: CfSet) => {
    setSet(s);
    setKind(null);
    setLimit(30);
  };
  // an order opened from the window shows over it (confirmation.css): Échap closes the order first
  const close = () => (document.querySelector('.oc-drawer, .pxp-order') ? closeModal() : onClose());
  return (
    <Modal
      sheet
      wide
      className="px-cfo"
      title={
        <span className="px-cfo-t">
          <span dir="auto">{line.name}</span>
          <small>{sub}</small>
        </span>
      }
      onClose={close}
    >
      <div ref={tabs} className="px-cfo-tabs" role="tablist" aria-label={line.name}>
        {/* the line's numbers, and what pulls a rate down when a rate was pressed */}
        {[...CF_SETS, ...(isRate(first) ? [first] : [])].map((s) => (
          <button key={s} type="button" role="tab" aria-selected={s === set} className={`${s === set ? 'on' : ''}${isRate(s) ? ' rate' : ''}`} disabled={!line.nums[s] && s !== set} onClick={() => pick(s)}>
            {setLabel(t, s)}
            <b className="ltr">{n(s === set && D ? D.total : line.nums[s])}</b>
          </button>
        ))}
      </div>
      {q.error ? (
        <ErrorBox error={q.error} onRetry={() => q.refetch()} />
      ) : !D ? (
        <Loading />
      ) : (
        <>
          {D.boxes.length > 1 && <Counters className="px-cfo-k" items={D.boxes.map((b) => ({ k: b.k, n: b.n, tone: TONE[b.k] ?? 'off', label: boxLabel(t, set, b.k) }))} value={kind} onChange={(k) => { setKind(k); setLimit(30); }} />}
          {D.rows.length ? (
            <ul className={`pxn-cards px-cfo-list${q.isFetching ? ' busy' : ''}`}>
              {(D.rows as Row[]).map((r) => (
                <li key={`${r.seller?.id ?? ''}-${r.id}`}>
                  <Card r={r} seller={r.seller?.id ?? seller} />
                </li>
              ))}
            </ul>
          ) : (
            <p className="px-sx-empty">{t('confirmation.cfo.none')}</p>
          )}
          {D.count > D.rows.length && limit < 2000 && (
            <button type="button" className="px-cfo-more" disabled={q.isFetching} onClick={() => setLimit((l) => Math.min(2000, l + 30))}>
              {t('confirmation.cfo.more', { n: n(D.rows.length), of: n(D.count) })}
            </button>
          )}
        </>
      )}
    </Modal>
  );
}

/** An order of the window, as the cards of Terminé › Annulé: who, the customer, the amount, the products, and why. */
function Card({ r, seller }: { r: Row; seller: Seller | null }) {
  const { t } = useTranslation();
  const who = useAgentName();
  const name = who.conf({ confAgencyId: r.confAgencyId, agentName: r.agentName, followAgencyId: null, followAgentName: null });
  const go = () => openOrder(r.id, seller ?? undefined);
  const pill = pillOf(t, r);
  const why = r.lost ? whyText(t, r.lost) : null;
  return (
    <div className="pxn-o" role="button" tabIndex={0} onClick={go} onKeyDown={(e) => (e.key === 'Enter' || e.key === ' ') && (e.preventDefault(), go())}>
      <Who name={name} />
      <span className="pxn-om">
        <span className="pxn-o1">
          <b>{r.customer || '—'}</b>
          <b className="ltr pxn-amt">{da(r.total)}</b>
        </span>
        <span className="pxn-o2">
          <span>
            <span className="ltr">{r.ref}</span> · {r.seller && <>{r.seller.name} · </>}
            {wilayaName(r.wilayaId)} · {r.products || '—'}
          </span>
        </span>
        {r.lost && (
          <>
            {/* the reason, unless the status already says it (« Faux numéro », « Doublon »…) */}
            {why !== pill.text && (
              <span className="pxn-why" dir="auto">
                {t('orders.ph.quote', { v: why })}
              </span>
            )}
            {r.lost.note ? (
              <span className="pxn-tn" dir="auto">
                {r.lost.note}
              </span>
            ) : (
              r.lost.asked && <span className="pxn-tn none">{t('orders.ph.noDesc')}</span>
            )}
          </>
        )}
        <span className="pxn-o3">
          <span className={`pxn-pill ${pill.cls}`}>{pill.text}</span>
          {!r.lost && !r.followStatus && <NextAction status={r.confStatus} nextCallAt={r.nextCallAt} />}
          <small>
            {name ? `${name} · ` : ''}
            {when(r.at)}
          </small>
        </span>
      </span>
    </div>
  );
}

function Who({ name }: { name: string | null | undefined }) {
  const ini = (name || '')
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((w) => w[0])
    .join('')
    .toUpperCase();
  return (
    <span className="pxn-who" role="img" aria-label={name || '—'}>
      {ini || '—'}
    </span>
  );
}
