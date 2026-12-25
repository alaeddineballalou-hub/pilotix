// En cours › Statistiques: the orders behind its numbers and its colours (the owner, 10 Dec 2026: a number pressed opens
// the same window as Confirmées') — a small bubble on hover, a window on a click or a tap. The window has a tab for each
// number of the same kind (the ages; to call, called; reached or not; what became of them), and each order says why it is
// there: no call for 8 days, the customer waits since 17:14, answered at the 3rd call, why it was lost.
import { CSSProperties, ReactNode, RefObject, useCallback, useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { TFunction } from 'i18next';
import type { In, Out } from '../../lib/backend';
import { callWhen, da, n, when } from '../../lib/format';
import { closeModal, openOrder } from '../../lib/modals';
import { useRpcFor } from '../../lib/query';
import { useScope } from '../../lib/seller';
import { ErrorBox } from '../../ui/kit';
import { Skeleton } from '../../ui/Skeleton';
import { Modal } from '../../ui/modal';
import { PeekBox, PeekWait, usePeek } from './peek';
import { Card, lineTarget, whyText } from './StatsOrders';

type OrdersIn = In<'confirmation.enCoursOrders'>;
type Row = Out<'confirmation.enCoursOrders'>['rows'][number] & { seller?: { id: number; name: string } };
export type EcSet = OrdersIn['set'];
/** A line of the table (or everybody): its key, its name, each of its numbers, and how many answered at each call. */
export interface EcLine {
  key: string;
  name: string;
  nums: Record<EcSet, number>;
  at: readonly number[];
}
/** A rate pressed: its words and itself, « Joints » and « 90 % · 9 sur 10 clients ». */
export interface EcRate {
  what: string;
  v: string;
}
/** What every request of the page carries: its filters; and how the page says them. */
export interface EcScope {
  /** (`shops`: the seller picked in an agency's « Tous les vendeurs », read before the request reaches a store) */
  base: Omit<OrdersIn, 'line' | 'set' | 'offset' | 'limit' | 'by'> & { shops?: number[] };
  /** « 7 jours »: the days of reached, saved… */
  days: string;
  /** days were picked: what waits now is the orders that entered En cours then (else every one of them) */
  dated: boolean;
  /** the limits between the 4 ages, in hours; the shop's hours (0: turned off, nothing is « over ») */
  ages: readonly number[];
  oldHours: number;
}
/** a tab for each number of the same kind */
const GROUPS: readonly (readonly EcSet[])[] = [
  ['old', 'age0', 'age1', 'age2', 'age3'],
  ['left', 'called', 'wait'],
  ['never', 'reached'],
  ['lost', 'pending', 'saved', 'entered'],
  ['all'],
];
const DAYS: readonly EcSet[] = ['never', 'reached', 'lost', 'pending', 'saved', 'entered'];

const HOUR = 3_600_000;
/** « 36 h », « 3 jours »: a number of hours in words (days from 2 days up, when they are whole). */
const hoursText = (t: TFunction, h: number) => (h >= 48 && h % 24 === 0 ? t('confirmation.ecs.days', { count: h / 24 }) : t('confirmation.ecs.hours', { n: n(h) }));
/** « 8 jours », « 30 h », « 40 min »: how long since `iso`, in one word (the biggest unit that says it). */
export function agoText(t: TFunction, iso: string): string {
  const ms = Math.max(0, Date.now() - Date.parse(iso));
  const h = Math.floor(ms / HOUR);
  return h >= 48 ? t('confirmation.ecs.days', { count: Math.floor(h / 24) }) : h >= 1 ? t('confirmation.ecs.hours', { n: h }) : t('confirmation.ecs.minutes', { n: Math.floor(ms / 60_000) });
}
/** « Moins de 12 h », « 12 à 36 h », « 36 h à 3 jours », « Plus de 3 jours ». */
export function ageText(t: TFunction, ages: readonly number[], k: number): string {
  const [a, b, c] = ages;
  if (k === 0) return t('confirmation.ecs.under', { v: hoursText(t, a) });
  if (k === 3) return t('confirmation.ecs.over', { v: hoursText(t, c) });
  const [from, to] = k === 1 ? [a, b] : [b, c];
  const end = hoursText(t, to);
  // (the same unit is said once: « 12 à 36 h »)
  return t('confirmation.ecs.between', { a: end === t('confirmation.ecs.hours', { n: n(to) }) ? n(from) : hoursText(t, from), b: end });
}
/** A number's words: the tab's, and what a screen reader says. */
export function setText(t: TFunction, s: EcSet, scope: Pick<EcScope, 'ages' | 'oldHours'>): string {
  const age = /^age(\d)$/.exec(s);
  if (age) return ageText(t, scope.ages, Number(age[1]));
  if (s === 'old') return t('confirmation.ecs.over', { v: hoursText(t, scope.oldHours) });
  return t(`confirmation.ecs.set.${s}`);
}
/** Why an order has to be called now: the time set with the customer has passed, no call for 8 days, never called. */
export const callWhyText = (t: TFunction, w: { why: 'callback' | 'silent' | 'never'; at: string }) => t(`confirmation.ecs.why.${w.why}`, { v: w.why === 'callback' ? callWhen(w.at) : agoText(t, w.at) });

function useOrders(scope: EcScope, key: string, set: EcSet, limit: number) {
  const tg = lineTarget(useScope(), key);
  const q = useRpcFor(tg.seller, 'confirmation.enCoursOrders', { ...scope.base, line: tg.line, set, limit }, { staleTime: 30_000 });
  return { q, seller: tg.seller };
}

/** The line of an order's card: what there is to do, or what was done. */
function WhyLine({ r, set }: { r: Row; set: EcSet }) {
  const { t } = useTranslation();
  const parts: string[] = [];
  const here = r.since && agoText(t, r.since);
  // the customer's time that has passed is the card's own red pill (NextAction): never said twice
  const why = r.why && r.why.why !== 'callback' ? r.why : null;
  // « Pas d’appel depuis 4 jours » says how long too, unless it has been there for longer
  if (here && !(why && (set === 'left' || why.why === 'never' || agoText(t, why.at) === here))) parts.push(t('confirmation.ecs.since', { v: here }));
  if (!r.why && r.lastCallAt) parts.push(t('confirmation.ecs.lastCall', { v: when(r.lastCallAt) }));
  if (r.call !== null) parts.push(set === 'never' ? t('confirmation.ecs.callsMade', { count: r.call }) : t('confirmation.ecs.atCall', { n: r.call }));
  if (!parts.length && !why) return null;
  return (
    <span className="ecs-line">
      {parts.length > 0 && <span dir="auto">{parts.join(' · ')}</span>}
      {why && <b dir="auto">{callWhyText(t, why)}</b>}
    </span>
  );
}

interface Pressed {
  line: EcLine;
  set: EcSet;
  rate?: EcRate;
}
interface Said {
  lines: Map<string, EcLine>;
  rates: Map<string, EcRate>;
}
/** Hover and click on the numbers: `num` draws one (a number, or a colour of a bar), `show` opens its window, `layer` is
 *  the bubble and the window: the page puts it after its numbers. */
export function useEcDrill(scope: EcScope) {
  const { t } = useTranslation();
  const { peek, open, on, hold, show, hush, close } = usePeek<Pressed>();
  // each line, and each rate's words, as the page says them now (it refreshes by itself): the bubble and the window read
  // them here
  const said = useRef<Said>({ lines: new Map(), rates: new Map() });
  /** `set`: the orders it opens (a rate opens the ones that pull it down); nothing to open behind a zero */
  const num = (line: EcLine, set: EcSet, text: ReactNode, look: { className?: string; style?: CSSProperties; rate?: EcRate } = {}) => {
    said.current.lines.set(line.key, line);
    if (look.rate) said.current.rates.set(`${line.key} ${set}`, look.rate);
    const cls = look.className ?? 'ecs-n';
    if (!line.nums[set])
      return (
        <span className={cls} style={look.style}>
          {text}
        </span>
      );
    const is = (x: Pressed | null | undefined) => !!x && x.line.key === line.key && x.set === set;
    return (
      <button
        type="button"
        className={`${cls} go${is(open) || is(peek?.of) ? ' on' : ''}`}
        style={look.style}
        aria-label={t('confirmation.cfo.open', { set: setText(t, set, scope), name: line.name, n: line.nums[set] })}
        aria-haspopup="dialog"
        {...on({ line, set, rate: look.rate })}
      >
        {text}
      </button>
    );
  };
  const layer = <Layer scope={scope} said={said} peek={peek} open={open} hold={hold} show={show} close={close} />;
  return { num, layer, hush, show: (line: EcLine, set: EcSet) => show({ line, set }) };
}
/** A component of its own, put after the numbers: it is drawn once they are, so a refresh never leaves it one step behind. */
function Layer({ scope, said, peek, open, hold, show, close }: Pick<ReturnType<typeof usePeek<Pressed>>, 'peek' | 'open' | 'hold' | 'show' | 'close'> & { scope: EcScope; said: RefObject<Said> }) {
  const now = ({ line, set, rate }: Pressed): Pressed => ({ line: said.current?.lines.get(line.key) ?? line, set, rate: rate && (said.current?.rates.get(`${line.key} ${set}`) ?? rate) });
  return (
    <>
      {peek && <Peek scope={scope} {...now(peek.of)} el={peek.el} {...hold} onAll={() => show(peek.of)} />}
      {open && <Window scope={scope} line={now(open).line} set={open.set} onClose={close} />}
    </>
  );
}

const subOf = (t: TFunction, scope: EcScope, set: EcSet) => (DAYS.includes(set) ? scope.days : scope.dated ? t('confirmation.ecs.nowOf', { v: scope.days }) : t('confirmation.ecs.now'));

/** The bubble: what the rate is made of, or at which call the customers answered; the first 3 orders, each with why; then
 *  « Voir les N commandes ». */
function Peek({ scope, line, set, rate, el, onEnter, onLeave, onAll, onClose }: { scope: EcScope; line: EcLine; set: EcSet; rate?: EcRate; el: HTMLElement; onEnter: () => void; onLeave: () => void; onAll: () => void; onClose: () => void }) {
  const { t } = useTranslation();
  const { q, seller } = useOrders(scope, line.key, set, 3);
  const D = q.data;
  // (the page's own number, the one under the mouse: the calls under it add up to it)
  const total = line.nums[set];
  const title = `${setText(t, set, scope)} · ${line.name}`;
  return (
    <PeekBox el={el} label={title} data={D} onEnter={onEnter} onLeave={onLeave} onClose={onClose}>
      <div className="hd">
        <b dir="auto">{title}</b>
        <b className="ltr">{n(total)}</b>
      </div>
      <small className="sub">{subOf(t, scope, set)}</small>
      {rate && <p className="down">{t('confirmation.cfo.down', { what: rate.what, v: rate.v })}</p>}
      {set === 'reached' && (
        <div className="bars ecs-calls">
          {line.at.map((v, k) =>
            v > 0 ? (
              <div key={k} className="bar">
                <span dir="auto">{t('confirmation.ecs.callN', { n: k + 1 })}</span>
                <span className="bk">
                  <i style={{ width: `${Math.max(3, (v * 100) / Math.max(...line.at))}%` }} />
                </span>
                <b className="ltr">{n(v)}</b>
              </div>
            ) : null,
          )}
        </div>
      )}
      {q.error ? (
        <ErrorBox error={q.error} onRetry={() => q.refetch()} />
      ) : !D ? (
        <PeekWait />
      ) : (
        <>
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
                <b className="ltr">{r.ref}</b> · {r.why ? <em>{callWhyText(t, r.why)}</em> : r.lost ? <em>{t('orders.ph.quote', { v: whyText(t, r.lost) })}</em> : r.customer || '—'}
              </span>
              <small>{r.since ? da(r.total) : when(r.at)}</small>
            </button>
          ))}
          <button type="button" className="go" onClick={onAll}>
            {t('confirmation.cfo.seeAll', { count: total })} ›
          </button>
        </>
      )}
    </PeekBox>
  );
}

/** The window: a tab per number of the same kind, and its orders, each with why. */
function Window({ scope, line, set: first, onClose }: { scope: EcScope; line: EcLine; set: EcSet; onClose: () => void }) {
  const { t } = useTranslation();
  const [set, setSet] = useState<EcSet>(first);
  const [limit, setLimit] = useState(30);
  const { q, seller } = useOrders(scope, line.key, set, limit);
  const D = q.data;
  const tabs = (GROUPS.find((g) => g.includes(first)) ?? [first]).filter((s) => s !== 'old' || scope.oldHours > 0);
  // on a phone the tabs scroll sideways: the one open stays in sight
  const bar = useRef<HTMLDivElement>(null);
  useEffect(() => {
    bar.current?.querySelector('.on')?.scrollIntoView({ inline: 'center', block: 'nearest' });
  }, [set]);
  // an order opened from the window shows over it: Échap closes the order first. (One function for the window's whole
  // life: its Modal subscribes Échap and puts the focus on its first button each time it changes.)
  const done = useRef(onClose);
  done.current = onClose;
  const close = useCallback(() => (document.querySelector('.oc-drawer, .pxp-order') ? closeModal() : done.current()), []);
  return (
    <Modal
      sheet
      wide
      className="px-cfo"
      title={
        <span className="px-cfo-t">
          <span dir="auto">{line.name}</span>
          <small>{subOf(t, scope, set)}</small>
        </span>
      }
      onClose={close}
    >
      {tabs.length > 1 && (
        <div ref={bar} className="px-cfo-tabs" role="tablist" aria-label={line.name}>
          {tabs.map((s) => (
            <button
              key={s}
              type="button"
              role="tab"
              aria-selected={s === set}
              className={s === set ? 'on' : ''}
              disabled={!line.nums[s] && s !== set}
              onClick={() => {
                setSet(s);
                setLimit(30);
              }}
            >
              {setText(t, s, scope)}
              {/* (the open one: its list's own number) */}
              <b className="ltr">{n(s === set && D && !q.isPlaceholderData ? D.total : line.nums[s])}</b>
            </button>
          ))}
        </div>
      )}
      {q.error ? (
        <ErrorBox error={q.error} onRetry={() => q.refetch()} />
      ) : !D ? (
        <Skeleton kind="cards" wide />
      ) : (
        <>
          {D.rows.length ? (
            <ul className={`pxn-cards px-cfo-list${q.isFetching ? ' busy' : ''}`}>
              {(D.rows as Row[]).map((r) => (
                <li key={`${r.seller?.id ?? ''}-${r.id}`}>
                  <Card r={r} seller={r.seller?.id ?? seller} extra={<WhyLine r={r} set={set} />} />
                </li>
              ))}
            </ul>
          ) : (
            <p className="px-sx-empty">{t('confirmation.cfo.none')}</p>
          )}
          {D.total > D.rows.length && limit < 2000 && (
            <button type="button" className="px-cfo-more" disabled={q.isFetching} onClick={() => setLimit((l) => Math.min(2000, l + 30))}>
              {t('confirmation.cfo.more', { n: n(D.rows.length), of: n(D.total) })}
            </button>
          )}
        </>
      )}
    </Modal>
  );
}
