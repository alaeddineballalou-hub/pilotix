// Confirmation › En cours › Statistiques — the owner's mix (19 Dec 2026, out of 5 pictures: « Mix between 3 and 2 », then
// « Add join rate and mid join tentative »). From top to bottom:
// - how long the orders wait, in 4 ages, red past the shop's hours (his design 3);
// - today: the ones called and the ones left; then, over the days he picks, the clients reached (« joints »), at which
//   call (the middle number, the average under it) and what was saved (his « taux de conversion », 18 Dec 2026);
// - the 3 to call first, and « Voir les N » (his design 2);
// - the same numbers for each agent (the store's owner, an agency's chief: team by team; an agency is one line), for each
//   team, each product, or each seller of an agency.
// Its filters are over all of it (19 Dec 2026: « ADD FILTER PER DATE IN STATISTIC IN ENCOUR AND ADD PER PRODUCT PER TEAM
// PER AGENT PER SELER »). No date at first: an order that waits for 8 days is never hidden by a period nobody picked.
// A number or a colour opens its orders (EnCoursOrders.tsx); every number comes from the server (confirmation.ts › ecLive,
// ecDays), the orders too, so they always say the same.
import { CSSProperties, ReactNode, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import i18n, { type TFunction } from 'i18next';
import { bestHours, callsToReach } from '@pilotix/shared';
import type { Out } from '../../lib/backend';
import { useAgentName } from '../../lib/agentName';
import { da, dec1, n } from '../../lib/format';
import { openOrder } from '../../lib/modals';
import { useRpc } from '../../lib/query';
import { useScope } from '../../lib/seller';
import { useSellers } from '../../lib/sellers';
import { useIsPhone } from '../../lib/useMedia';
import { ErrorBox, Help, Loading } from '../../ui/kit';
import { DateRange, periodLabel } from './DateRange';
import { ageText, callWhyText, type EcLine, type EcRate, type EcScope, type EcSet, setText, useEcDrill } from './EnCoursOrders';
import { type Kf, loadKf } from './shared';
import './encours.css';

type Now = Out<'confirmation.enCours'>;
type Days = Out<'confirmation.enCoursDays'>;
type Sum = Now['live'];
type DaySum = Days['sum'];
type Who = Pick<Now['lines'][number], 'key' | 'kind' | 'id' | 'name' | 'of' | 'team'>;
/** a line of the table: what waits now, and what became of its orders over the days (null: not come yet) */
type Line = Who & { now: Sum; days: DaySum | null };
type Product = Now['products'][number];
type Named = { id: number; name: string };
/** The filters: the days, a seller (an agency's « Tous les vendeurs »), a team, an agent, a product (one seller's). */
interface F {
  dated: boolean;
  seller: Named | null;
  team: string | null;
  agent: Named | null;
  product: Product | null;
}
const NONE: F = { dated: false, seller: null, team: null, agent: null, product: null };
/** What the table compares. */
const TABLES = ['people', 'team', 'product', 'seller'] as const;
type By = (typeof TABLES)[number];
const BY_WORD: Record<By, string> = { people: 'confirmation.cfs.byAgent', team: 'confirmation.cfs.byTeam', product: 'confirmation.cfs.byProduct', seller: 'confirmation.cfs.bySeller' };
const BY_ONE: Record<By, string> = { people: 'confirmation.nv.cAgent', team: 'confirmation.nv.cTeam', product: 'confirmation.cfs.cProduct', seller: 'confirmation.nv.cSeller' };
const BY_SEC: Record<By, string> = { people: 'confirmation.ecs.sec', team: 'confirmation.ecs.secTeam', product: 'confirmation.ecs.secProduct', seller: 'confirmation.ecs.secSeller' };
const productKey = (p: Product) => `s${p.seller?.id ?? ''}p${p.id}`;
/** The choices of a filter: the orders that wait now, the days' own, and the one picked (even with no order left). */
function offered<X extends Named>(key: (x: X) => string | number, ...lists: (readonly X[] | undefined)[]): X[] {
  return [...new Map(lists.flatMap((l) => l ?? []).map((x) => [key(x), x])).values()].sort((a, b) => a.name.localeCompare(b.name));
}

const ZERO: Sum = { inProgress: 0, wait: 0, ages: [0, 0, 0, 0], ageValue: [0, 0, 0, 0], old: 0, oldValue: 0, called: 0, left: 0 };
const ZERO_DAYS: DaySum = { entered: 0, saved: 0, lost: 0, pending: 0, never: 0, at: [] };
const add = (xs: readonly number[]) => xs.reduce((s, x) => s + x, 0);
/** what there is to call today: every order of the tab but the ones that wait for their customer's date */
const dueOf = (s: Sum) => add(s.ages);
const reachedOf = (s: DaySum) => add(s.at);
const pct = (a: number, b: number) => (b > 0 ? `${Math.round((a * 100) / b)} %` : '—');
/** « Joints » and « Sauvées » of a line: the rate, what it is made of, and the orders it opens — the ones that pull it down
 *  (the owner, 2 Dec 2026), or all of them when none does */
function ratesOf(t: TFunction, x: DaySum) {
  const r = reachedOf(x);
  const done = r + x.never;
  const reached = { v: pct(r, done), of: t('confirmation.ecs.reachedSub', { a: n(r), n: n(done) }), set: (x.never ? 'never' : 'reached') as EcSet };
  const saved = { v: pct(x.saved, x.entered), of: t('confirmation.ecs.savedSub', { a: n(x.saved), n: n(x.entered) }), set: (x.lost ? 'lost' : 'entered') as EcSet };
  const rate = (what: string, k: typeof reached, down: boolean): EcRate | undefined => (down ? { what, v: `${k.v} · ${k.of}` } : undefined);
  return { done, reached: { ...reached, rate: rate(t('confirmation.ecs.reached'), reached, x.never > 0) }, saved: { ...saved, rate: rate(t('confirmation.ecs.saved'), saved, x.lost > 0) } };
}
/** under this many orders, a rate says little: it is grey in the table */
const FEW = 10;

/** each number of a line, by the orders it opens */
const numsOf = (s: Sum, d: DaySum | null): Record<EcSet, number> => {
  const x = d ?? ZERO_DAYS;
  return {
    all: s.inProgress, age0: s.ages[0], age1: s.ages[1], age2: s.ages[2], age3: s.ages[3], old: s.old, left: s.left, called: s.called, wait: s.wait,
    reached: reachedOf(x), never: x.never, entered: x.entered, saved: x.saved, lost: x.lost, pending: x.pending,
  };
};

const lineOf = (key: string, name: string, s: Sum, d: DaySum | null): EcLine => ({ key, name, nums: numsOf(s, d), at: d?.at ?? [] });

/** The two answers put together, line by line: an agent with no order now keeps his line for the days he worked. */
function linesOf(now: Now['lines'], days: Days['lines'] | undefined): Line[] {
  const D = new Map((days ?? []).map((l) => [l.key, l]));
  const out: Line[] = now.map((l) => ({ ...l, now: l, days: days ? (D.get(l.key) ?? ZERO_DAYS) : null }));
  for (const l of days ?? []) if (!now.some((x) => x.key === l.key)) out.push({ ...l, now: ZERO, days: l });
  // the one with the most orders stuck first, then the most to call; the agents of no team, then what nobody has, last
  const last = (l: Line) => (l.kind === 'none' ? 2 : l.kind === 'noteam' ? 1 : 0);
  return out.sort((a, b) => last(a) - last(b) || b.now.old - a.now.old || b.now.left - a.now.left || dueOf(b.now) - dueOf(a.now) || a.name.localeCompare(b.name));
}
/** Several lines as one (a team): the numbers add up, the middle call is made again from all of its calls. */
function together(lines: Line[]): { now: Sum; days: DaySum | null } {
  const S = (k: 'inProgress' | 'wait' | 'old' | 'oldValue' | 'called' | 'left') => add(lines.map((l) => l.now[k]));
  const places = (xs: number[][]) => Array.from({ length: Math.max(0, ...xs.map((x) => x.length)) }, (_, k) => add(xs.map((x) => x[k] ?? 0)));
  const D = (k: 'entered' | 'saved' | 'lost' | 'pending' | 'never') => add(lines.map((l) => l.days?.[k] ?? 0));
  return {
    now: { inProgress: S('inProgress'), wait: S('wait'), old: S('old'), oldValue: S('oldValue'), called: S('called'), left: S('left'), ages: places(lines.map((l) => l.now.ages)), ageValue: places(lines.map((l) => l.now.ageValue)) },
    days: lines.every((l) => l.days) ? { entered: D('entered'), saved: D('saved'), lost: D('lost'), pending: D('pending'), never: D('never'), at: places(lines.map((l) => l.days!.at)) } : null,
  };
}

export function EnCoursStats({ open, setOpen }: { open: boolean; setOpen: (o: boolean) => void }) {
  const { t } = useTranslation();
  const [f, setF0] = useState<F>(NONE);
  const setF = (p: Partial<F>) => setF0((v) => ({ ...v, ...p }));
  const [by, setBy] = useState<By>('people');
  // 7 days at first: over one day, a few orders make the rate jump (4 finished orders made « 75 % », 19 Dec 2026)
  const [kf, setKf] = useState<Kf>(() => ({ ...loadKf(), per: '7' }));
  const every = useScope() === 'all';
  // the tables these filters leave: one that would have one line only says nothing (an agent picked: his products; an
  // agency picked by the store's owner, a2: its agents are private)
  const can: Record<By, boolean> = { people: !f.agent && f.team?.[0] !== 'a', team: !f.agent && !f.team, product: !f.product, seller: every && !f.seller && !f.product };
  const tables = TABLES.filter((b) => can[b]);
  const shown: By = can[by] ? by : (tables[0] ?? 'product');
  const base: EcScope['base'] = {
    ...(f.dated ? { dated: true, per: kf.per, ...(kf.per === 'custom' ? { from: kf.from, to: kf.to } : {}) } : { per: '7' }),
    ...(f.seller ? { shops: [f.seller.id] } : {}),
    ...(f.team ? { team: f.team } : {}),
    ...(f.agent ? { agent: f.agent.id } : {}),
    ...(f.product ? { product: f.product.id, ...(f.product.seller ? { shop: f.product.seller.id } : {}) } : {}),
  };
  const ask = { ...base, ...(shown === 'team' || shown === 'product' ? { by: shown } : {}) };
  const q = useRpc('confirmation.enCours', ask, { refetchInterval: 30_000, enabled: open });
  const d = useRpc('confirmation.enCoursDays', ask, { refetchInterval: 60_000, enabled: open });
  const D = q.data;
  const agents = offered<Named>((x) => x.id, D?.agents, d.data?.agents, f.agent ? [f.agent] : []);
  const products = offered<Product>(productKey, D?.products, d.data?.products, f.product ? [f.product] : []);
  // a name of the table pressed: its filter, and the top of the page, where its numbers are
  const top = useRef<HTMLDivElement>(null);
  const pick = (p: Partial<F>) => {
    setF(p);
    top.current?.scrollIntoView({ block: 'nearest' });
  };
  return (
    <section className={`card px-st px-nv ${open ? '' : 'folded'}`}>
      <button type="button" className="px-st-head" aria-expanded={open} onClick={() => setOpen(!open)}>
        <span className="px-st-t">{t('confirmation.stats.title')}</span>
        <svg className="px-st-ch" viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" strokeWidth="2.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <path d={open ? 'm6 15 6-6 6 6' : 'm6 9 6 6 6-6'} />
        </svg>
      </button>
      {open && (!D && !q.error ? <Loading /> : (
        <div className="px-sx ecs">
          <div ref={top} className="ecs-top">
            <Filters f={f} setF={setF} kf={kf} setKf={setKf} teams={D?.teams ?? []} agents={agents} products={products} every={every} />
          </div>
          {q.error ? (
            <ErrorBox error={q.error} onRetry={() => q.refetch()} />
          ) : (
            <Body
              D={D!}
              days={d.data}
              daysError={d.error}
              onRetry={() => d.refetch()}
              wait={q.isPlaceholderData || d.isPlaceholderData}
              base={base}
              f={f}
              kf={kf}
              products={products}
              pick={pick}
              shown={shown}
              tables={tables}
              setBy={setBy}
            />
          )}
        </div>
      ))}
    </section>
  );
}

/** The filters, as Confirmées': the days (« Toutes les dates » at first), then a seller, a team, an agent, a product — each
 *  one shown when there is something to pick; the ones picked are in colour, and « Effacer » takes them all off. */
function Filters({ f, setF, kf, setKf, teams, agents, products, every }: {
  f: F;
  setF: (p: Partial<F>) => void;
  kf: Kf;
  setKf: (k: Kf) => void;
  teams: Now['teams'];
  agents: Named[];
  products: Product[];
  /** an agency's « Tous les vendeurs » */
  every: boolean;
}) {
  const { t } = useTranslation();
  const sellers = useSellers(every).list;
  const select = (label: string, all: string, value: string, onPick: (v: string) => void, options: ReactNode) => (
    <select className={`px-sx-pill${value ? ' on' : ''}`} aria-label={label} value={value} onChange={(e) => onPick(e.target.value)}>
      <option value="">{all}</option>
      {options}
    </select>
  );
  const option = (value: string | number, name: string) => (
    <option key={value} value={value}>
      {name}
    </option>
  );
  // over several sellers, each one's products under its name
  const shops = [...new Map(products.flatMap((p) => (p.seller ? [[p.seller.id, p.seller] as const] : []))).values()];
  return (
    <div className="px-sx-fb ecs-fb">
      <div className={`ecs-d${f.dated ? ' on' : ''}`}>
        <DateRange
          kf={kf}
          all={{ on: !f.dated, pick: () => setF({ dated: false }) }}
          onChange={(p) => {
            setKf({ ...kf, ...p });
            setF({ dated: true });
          }}
        />
      </div>
      {f.dated && (
        <span className="muted ecs-basis">
          {t('confirmation.ecs.basis')}
          <Help text={t('confirmation.ecs.hDates')} label={t('confirmation.ecs.basis')} />
        </span>
      )}
      {every &&
        (sellers.length > 1 || f.seller) &&
        select(t('confirmation.nv.cSeller'), t('confirmation.ecs.sellerAll'), f.seller ? String(f.seller.id) : '', (v) => {
          const s = sellers.find((x) => String(x.id) === v);
          // (a product is one seller's: another seller's goes with it)
          setF({ seller: s ? { id: s.id, name: s.name } : null, ...(s && f.product && f.product.seller?.id !== s.id ? { product: null } : {}) });
        }, sellers.map((s) => option(s.id, s.name)))}
      {teams.length > 0 &&
        select(t('confirmation.cfs.team'), t('confirmation.ecs.teamAll'), f.team ?? '', (v) => setF({ team: v || null, agent: null }), teams.map((x) => option(x.key, x.kind === 'agency' ? `${x.name} · ${t('confirmation.nv.agency')}` : x.name)))}
      {agents.length > 0 && select(t('confirmation.cfs.agent'), t('confirmation.cfs.agentAll'), f.agent ? String(f.agent.id) : '', (v) => setF({ agent: agents.find((a) => String(a.id) === v) ?? null }), agents.map((a) => option(a.id, a.name)))}
      {products.length > 0 &&
        select(
          t('confirmation.cfs.product'),
          t('confirmation.cfs.productAll'),
          f.product ? productKey(f.product) : '',
          (v) => setF({ product: products.find((p) => productKey(p) === v) ?? null }),
          shops.length > 1
            ? shops.map((s) => (
                <optgroup key={s.id} label={s.name}>
                  {products.filter((p) => p.seller?.id === s.id).map((p) => option(productKey(p), p.name))}
                </optgroup>
              ))
            : products.map((p) => option(productKey(p), p.name)),
        )}
      {(f.dated || f.seller || f.team || f.agent || f.product) && (
        <button type="button" className="ecs-clear" aria-label={t('filters.clear')} onClick={() => setF(NONE)}>
          <span aria-hidden="true">✕</span> {t('common.clear')}
        </button>
      )}
    </div>
  );
}

function Body({ D, days, daysError, onRetry, wait: waiting, base, f, kf, products, pick, shown, tables, setBy }: {
  D: Now;
  days: Days | undefined;
  daysError: Error | null;
  onRetry: () => void;
  /** a filter was just picked: these are still the numbers before it */
  wait: boolean;
  base: EcScope['base'];
  f: F;
  kf: Kf;
  products: Product[];
  pick: (p: Partial<F>) => void;
  shown: By;
  tables: readonly By[];
  setBy: (b: By) => void;
}) {
  const { t } = useTranslation();
  const period = f.dated ? periodLabel(t, i18n.language || 'fr', kf) : t('confirmation.per.7');
  const scope: EcScope = { base, days: period, dated: f.dated, ages: D.ages, oldHours: D.oldHours };
  const drill = useEcDrill(scope);
  const S = D.live;
  const due = dueOf(S);
  // whose numbers the cards are: what the filters picked, or everybody
  const whose = [D.team?.name, f.agent?.name, f.product?.name, f.seller?.name].filter(Boolean).join(' · ') || t('confirmation.ecs.everyone');
  const all = lineOf('all', whose, S, days?.sum ?? null);
  const X = days?.sum ?? null;
  const mid = X && callsToReach(X.at);
  const R = X && ratesOf(t, X);
  const wait = S.wait > 0 ? ` ${t('confirmation.ecs.hLater', { count: S.wait })}` : '';
  const filtered = f.dated || !!(f.seller || f.team || f.agent || f.product);
  return (
    <div className={`ecs-b${waiting ? ' wait' : ''}`} aria-busy={waiting}>
      {/* how long they wait: the headline is what is stuck */}
      {due === 0 ? (
        <p className="ecs-h">{S.wait > 0 ? t('confirmation.ecs.onlyLater', { count: S.wait }) : t(filtered ? 'confirmation.ecs.emptyF' : 'confirmation.ecs.empty')}</p>
      ) : (
        <>
          <p className="ecs-h">
            {D.oldHours === 0 || (f.dated && S.old === 0) ? (
              // the shop turned its hours off: nothing is « stuck », the colours under it open their orders. Days picked:
              // « aucune n'attend depuis plus de 36 h » would be true of these days only, never said as if of every order
              <>
                <span className="ecs-big">{t('confirmation.ecs.nOrders', { count: due })}</span> <span>{t('confirmation.ecs.inProgress', { v: da(add(S.ageValue)) })}</span>
              </>
            ) : S.old === 0 ? (
              <span className="ok">{t('confirmation.ecs.noneStuck', { h: D.oldHours })}</span>
            ) : (
              <>
                {drill.num(all, 'old', t('confirmation.ecs.nOrders', { count: S.old }), { className: 'ecs-big bad' })} <span>{t('confirmation.ecs.stuck', { count: S.old, h: D.oldHours, v: da(S.oldValue) })}</span>
              </>
            )}{' '}
            <Help text={t(D.oldHours > 0 ? 'confirmation.ecs.hWait' : 'confirmation.ecs.hWaitOff', { h: D.oldHours }) + wait} label={t('confirmation.ecs.cWait')} />
          </p>
          <AgeBar line={all} sum={S} drill={drill} calm={D.oldHours === 0} big />
          <ul className="ecs-ages">
            {S.ages.map((v, k) => (
              <li key={k} className={v ? undefined : 'none'} style={{ flexGrow: v }}>
                <span>
                  <i className={ageClass(k, D.oldHours === 0)} />
                  {ageText(t, D.ages, k)}
                </span>
                <small>{v ? da(S.ageValue[k]) : n(0)}</small>
              </li>
            ))}
          </ul>
        </>
      )}

      <div className="ecs-ks">
        <div>
          <div className="gh">
            <span className="ecs-pill">{t('confirmation.per.today')}</span>
          </div>
          <div className="ts">
            <Tile
              label={t('confirmation.ecs.called')}
              help={t('confirmation.ecs.hCalled') + wait}
              value={
                <>
                  {drill.num(all, 'called', n(S.called))}
                  <small> {t('confirmation.ecs.of', { n: n(due) })}</small>
                </>
              }
              sub={S.left > 0 ? drill.num(all, 'left', t('confirmation.ecs.leftN', { n: n(S.left) }), { className: 'ecs-left bad' }) : due > 0 ? <b className="ok">{t('confirmation.ecs.allCalled')}</b> : t('confirmation.ecs.nobody')}
            >
              <div className="ecs-m" aria-hidden="true">
                <i className={S.left === 0 && due > 0 ? 'ok' : undefined} style={{ width: `${due ? (S.called * 100) / due : 0}%` }} />
              </div>
            </Tile>
          </div>
        </div>
        <div>
          <div className="gh">
            <span className="ecs-pill">{period}</span>
          </div>
          {daysError ? (
            <ErrorBox error={daysError} onRetry={onRetry} />
          ) : (
            <div className={`ts three${X ? '' : ' wait'}`}>
              <Tile label={t('confirmation.ecs.reached')} help={t('confirmation.ecs.hReached')} value={R ? drill.num(all, R.reached.set, R.reached.v, { rate: R.reached.rate }) : '…'} sub={R ? R.reached.of : ' '} />
              <Tile label={t('confirmation.ecs.calls')} help={t('confirmation.ecs.hCalls')} value={X ? drill.num(all, 'reached', mid ? n(mid.mid) : '—') : '…'} sub={X ? (mid ? t('confirmation.ecs.avg', { v: dec1(mid.avg) }) : t('confirmation.ecs.noneReached')) : ' '} />
              <Tile label={t('confirmation.ecs.saved')} help={t('confirmation.ecs.hSaved')} value={R ? drill.num(all, R.saved.set, R.saved.v, { rate: R.saved.rate }) : '…'} sub={R ? R.saved.of : ' '} />
            </div>
          )}
        </div>
      </div>

      {days && !daysError && <BestHours hours={days.hours} />}
      {D.first.length > 0 && <First first={D.first} left={S.left} onAll={() => drill.show(all, 'left')} />}
      <Table D={D} days={days} drill={drill} scope={scope} products={products} pick={pick} shown={shown} tables={tables} setBy={setBy} />
      {drill.layer}
    </div>
  );
}

/** the colour of an age: two blues, then two reds once over the shop's hours (`calm`: the shop turned them off, blues) */
const ageClass = (k: number, calm: boolean) => `a${k}${calm ? ' calm' : ''}`;
/** The orders by how long they wait: a colour per age, as wide as its orders; a press opens them. */
function AgeBar({ line, sum, drill, calm, big }: { line: EcLine; sum: Sum; drill: ReturnType<typeof useEcDrill>; calm: boolean; big?: boolean }) {
  return (
    <div className={`ecs-bar${big ? ' big' : ''}`}>
      {sum.ages.map((v, k) => (v > 0 ? <AgePart key={k} k={k} v={v} line={line} drill={drill} calm={calm} big={big} /> : null))}
    </div>
  );
}
const AgePart = ({ k, v, line, drill, calm, big }: { k: number; v: number; line: EcLine; drill: ReturnType<typeof useEcDrill>; calm: boolean; big?: boolean }) =>
  drill.num(line, `age${k}` as EcSet, big ? <b className="ltr">{n(v)}</b> : null, { className: `ecs-p ${ageClass(k, calm)}`, style: { flexGrow: v } as CSSProperties });

function Tile({ label, help, value, sub, children }: { label: string; help: string; value: ReactNode; sub: ReactNode; children?: ReactNode }) {
  // (the « ? » stays with the last word when the name takes two lines)
  const last = label.lastIndexOf(' ') + 1;
  return (
    <div className="ecs-t">
      <div className="q">
        {label.slice(0, last)}
        <span>
          {label.slice(last)}
          <Help text={help} label={label} />
        </span>
      </div>
      <div className="v">{value}</div>
      {children}
      <div className="s">{sub}</div>
    </div>
  );
}

/** « Meilleures heures pour appeler » (the owner, 22 Dec 2026): one hour for the morning, the afternoon and the evening, over
 *  the last 7 days whatever the dates picked; the best of the three in colour. */
function BestHours({ hours }: { hours: Days['hours'] }) {
  const { t } = useTranslation();
  const parts = bestHours(hours);
  const rate = (b: { ok: number; calls: number } | null) => (b ? b.ok / b.calls : -1);
  const top = Math.max(...parts.map((p) => rate(p.best)));
  return (
    <section className="ecs-bh" aria-label={t('confirmation.ecs.best')}>
      <div className="bh">
        <span>
          {t('confirmation.ecs.best')}
          <Help text={t('confirmation.ecs.hBest')} label={t('confirmation.ecs.best')} />
        </span>
        <small>{t('confirmation.ecs.best7')}</small>
      </div>
      <div className="bl">
        {parts.map(({ key, best }) => (
          <div key={key} className={`b${best && best.ok > 0 && rate(best) === top ? ' top' : ''}${best ? '' : ' none'}`}>
            <span className="p">{t(`confirmation.ecs.part.${key}`)}</span>
            {best ? (
              <>
                <b className="ltr">{t('confirmation.ecs.hourRange', { a: best.hour, b: best.hour + 1 })}</b>
                <span className="m" aria-hidden="true">
                  <i style={{ width: `${rate(best) * 100}%` }} />
                </span>
                <span className="r">{t('confirmation.ecs.answer', { v: pct(best.ok, best.calls) })}</span>
                <small>{t('confirmation.ecs.ofCalls', { a: n(best.ok), n: n(best.calls) })}</small>
              </>
            ) : (
              <small>{t('confirmation.ecs.fewCalls')}</small>
            )}
          </div>
        ))}
      </div>
    </section>
  );
}

/** « À appeler en premier »: 3 orders with why — the customers who were promised a call, then the ones left the longest. */
function First({ first, left, onAll }: { first: Now['first']; left: number; onAll: () => void }) {
  const { t } = useTranslation();
  const who = useAgentName();
  return (
    <section className="ecs-f" aria-label={t('confirmation.ecs.first')}>
      <div className="fh">
        <span>{t('confirmation.ecs.first')}</span>
        {left > first.length && (
          <button type="button" className="go" onClick={onAll}>
            {t('confirmation.ecs.seeAll', { n: n(left) })}
          </button>
        )}
      </div>
      <div className="fl">
        {(first as (Now['first'][number] & { seller?: { id: number; name: string } })[]).map((o) => (
          <button key={`${o.seller?.id ?? ''}-${o.id}`} type="button" className="o" onClick={() => openOrder(o.id, o.seller?.id)}>
            <b className="ltr">{o.ref}</b>
            <span>{da(o.total)}</span>
            <span className="w">{callWhyText(t, o)}</span>
            <small>
              <bdi>{who.conf({ confAgencyId: o.confAgencyId, agentName: o.agentName, followAgencyId: null, followAgentName: null }) ?? t('confirmation.old.none')}</bdi>
              {o.seller && (
                <>
                  {' · '}
                  <bdi>{o.seller.name}</bdi>
                </>
              )}
            </small>
          </button>
        ))}
      </div>
    </section>
  );
}

/** The numbers of the cards, line by line: each agent (the store's owner and an agency's chief: team by team; an agency is
 *  one line), each team, each product, or each seller of an agency's « Tous les vendeurs ». A name opens its numbers: it is
 *  its filter. */
function Table({ D, days, drill, scope, products, pick, shown, tables, setBy }: { D: Now; days: Days | undefined; drill: ReturnType<typeof useEcDrill>; scope: EcScope; products: Product[]; pick: (p: Partial<F>) => void; shown: By; tables: readonly By[]; setBy: (b: By) => void }) {
  const { t } = useTranslation();
  const phone = useIsPhone();
  // (while another table comes, the one before it is still there: its lines and its own words)
  const is: By = shown === 'seller' && D.sellers ? 'seller' : D.by;
  const lines = is === 'seller' ? linesOf(D.sellers!, days?.sellers ?? undefined) : linesOf(D.lines, days?.by === D.by ? days.lines : undefined);
  const offer = tables.filter((b) => (b === 'team' ? D.teams.length > 0 : b === 'seller' ? (D.sellers?.length ?? 0) > 1 : true));
  if (!lines.length) return null;
  const top = Math.max(1, ...lines.map((l) => dueOf(l.now)));
  // the teams side by side, when there is more than one group of agents (an order its chef has not given yet is his team's)
  const mate = (l: Line) => l.kind === 'agent' || (l.kind === 'none' && !!l.team);
  const teams = [...new Map(lines.filter(mate).map((l) => [l.team?.key ?? '', l.team])).values()];
  const grouped = teams.length > 1;
  const cols = [...(D.oldHours > 0 ? (['old'] as const) : []), 'left', 'reached', 'calls', 'saved'] as const;
  const head = (k: (typeof cols)[number]) => (k === 'old' ? setText(t, 'old', scope) : t(`confirmation.ecs.c.${k}`));
  const cells = (l: EcLine, s: Sum, x: DaySum | null) => {
    const mid = x && callsToReach(x.at);
    const R = x && ratesOf(t, x);
    const few = (count: number) => (x && count < FEW ? 'few' : undefined);
    const cell = {
      old: () => [s.old ? 'bad' : undefined, drill.num(l, 'old', n(s.old))],
      left: () => [s.left ? 'bad' : undefined, drill.num(l, 'left', n(s.left))],
      reached: () => [few(R?.done ?? 0), R ? drill.num(l, R.reached.set, R.reached.v, { rate: R.reached.rate }) : '…'],
      calls: () => [few(R?.done ?? 0), x ? drill.num(l, 'reached', mid ? n(mid.mid) : '—') : '…'],
      saved: () => [few(x?.entered ?? 0), R ? drill.num(l, R.saved.set, R.saved.v, { rate: R.saved.rate }) : '…'],
    } satisfies Record<(typeof cols)[number], () => [string | undefined, ReactNode]>;
    return cols.map((k) => {
      const [cls, v] = cell[k]();
      return (
        <td key={k} className={cls} data-l={head(k)}>
          {v}
        </td>
      );
    });
  };
  /** what a line's name picks (what nobody has, the agents of no team: nothing) */
  const opens = (l: Line): Partial<F> | null =>
    l.kind === 'agent'
      ? { agent: { id: l.id!, name: l.name } }
      : l.kind === 'team' || l.kind === 'agency'
        ? { team: l.key, agent: null }
        : l.kind === 'seller'
          ? { seller: { id: l.id!, name: l.name } }
          : l.kind === 'product'
            ? { product: products.find((p) => p.id === l.id && (!p.seller || l.key === productKey(p))) ?? null }
            : null;
  const row = (l: Line) => {
    const name = l.kind === 'none' ? t('confirmation.old.none') + (l.team && !grouped ? ` · ${l.team.name}` : '') : l.kind === 'noteam' ? t('confirmation.cfs.noTeam') : l.name;
    // (the same product name may be two sellers': the window says whose)
    const full = l.of ? `${name} · ${l.of}` : name;
    const e = lineOf(l.key, full, l.now, l.days);
    const due = dueOf(l.now);
    const go = opens(l);
    return (
      <tr key={l.key} className={grouped && mate(l) ? 'in' : undefined}>
        <th scope="row" title={full}>
          {go ? (
            <button type="button" className={`ecs-n go${is === 'people' ? ' nm' : ''}`} onClick={(e) => (drill.hush(e), pick(go))}>
              {name}
            </button>
          ) : (
            name
          )}
          {l.kind === 'agency' && (
            <>
              {' '}
              <span className="badge t-warn">{t('confirmation.nv.agency')}</span>
            </>
          )}
          {l.of && <small dir="auto">{l.of}</small>}
        </th>
        <td className="w">
          {due > 0 && (
            <span style={{ width: `${(due * 100) / top}%` }}>
              <AgeBar line={e} sum={l.now} drill={drill} calm={D.oldHours === 0} />
            </span>
          )}
          <em>{n(due)}</em>
        </td>
        {cells(e, l.now, l.days)}
      </tr>
    );
  };
  return (
    <>
      <div className="px-sx-sec row ecs-sec">
        <span>{t(BY_SEC[is])}</span>
        {offer.length > 1 && (
          <span className="px-sx-seg" role="radiogroup" aria-label={t('confirmation.cfs.tableSec')}>
            {offer.map((b) => (
              <button key={b} type="button" role="radio" aria-checked={shown === b} aria-label={t(BY_WORD[b])} className={shown === b ? 'on' : ''} onClick={() => setBy(b)}>
                {t(phone && offer.length > 3 ? BY_ONE[b] : BY_WORD[b])}
              </button>
            ))}
          </span>
        )}
      </div>
      <div className="ecs-wt">
        <table className={`ecs-tbl${is === 'product' ? ' prod' : ''}`}>
          <thead>
            <tr>
              <th scope="col">{t(BY_ONE[is])}</th>
              <th scope="col">{t('confirmation.ecs.cWait')}</th>
              {cols.map((k) => (
                <th key={k} scope="col" className="num">
                  {head(k)}
                </th>
              ))}
            </tr>
          </thead>
          {grouped ? (
            <>
              {teams
                .map((tm) => ({ tm, of: lines.filter((l) => mate(l) && (l.team?.key ?? '') === (tm?.key ?? '')) }))
                .map((g) => ({ ...g, ...together(g.of) }))
                .sort((a, b) => Number(!a.tm) - Number(!b.tm) || b.now.old - a.now.old || b.now.left - a.now.left)
                .map(({ tm, of, now, days: x }) => {
                  const name = tm?.name ?? t('confirmation.cfs.noTeam');
                  const e = lineOf(tm?.key ?? 'noteam', name, now, x);
                  return (
                    <tbody key={tm?.key ?? 'noteam'}>
                      <tr className="grp">
                        <th scope="rowgroup">
                          {tm ? (
                            <button type="button" className="ecs-n go" onClick={(e) => (drill.hush(e), pick({ team: tm.key, agent: null }))}>
                              {/* (the arrow stays with the last word) */}
                              {`${name}\u00a0›`}
                            </button>
                          ) : (
                            name
                          )}
                        </th>
                        <td className="w">{t('confirmation.ecs.nOrders', { count: dueOf(now) })}</td>
                        {cells(e, now, x)}
                      </tr>
                      {of.map(row)}
                    </tbody>
                  );
                })}
              <tbody>{lines.filter((l) => !mate(l)).map(row)}</tbody>
            </>
          ) : (
            <tbody>{lines.map(row)}</tbody>
          )}
        </table>
      </div>
    </>
  );
}
