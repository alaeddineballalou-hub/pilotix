// Confirmation › En cours › Statistiques — the owner's mix (19 Dec 2026, out of 5 pictures: « Mix between 3 and 2 », then
// « Add join rate and mid join tentative »). From top to bottom:
// - how long the orders wait, in 4 ages, red past the shop's hours (his design 3);
// - today: the ones called and the ones left; then, over the days he picks, the clients reached (« joints »), at which
//   call (the middle number, the average under it) and what was saved (his « taux de conversion », 18 Dec 2026);
// - the 3 to call first, and « Voir les N » (his design 2);
// - the same numbers for each agent (the store's owner: team by team, an agency is one line).
// A number or a colour opens its orders (EnCoursOrders.tsx); every number comes from the server (confirmation.ts › ecLive,
// ecDays), the orders too, so they always say the same.
import { CSSProperties, ReactNode, useState } from 'react';
import { useTranslation } from 'react-i18next';
import i18n, { type TFunction } from 'i18next';
import { callsToReach } from '@pilotix/shared';
import type { Out } from '../../lib/backend';
import { useAgentName } from '../../lib/agentName';
import { da, dec1, n } from '../../lib/format';
import { openOrder } from '../../lib/modals';
import { useRpc } from '../../lib/query';
import { setSeller } from '../../lib/seller';
import { ErrorBox, Help, Loading } from '../../ui/kit';
import { DateRange, periodLabel } from './DateRange';
import { ageText, callWhyText, type EcLine, type EcRate, type EcScope, type EcSet, setText, useEcDrill } from './EnCoursOrders';
import { type Kf, loadKf } from './shared';
import './encours.css';

type Now = Out<'confirmation.enCours'>;
type Days = Out<'confirmation.enCoursDays'>;
type Sum = Now['live'];
type DaySum = Days['sum'];
type Who = Pick<Now['lines'][number], 'key' | 'kind' | 'id' | 'name' | 'team'>;
/** a line of the table: what waits now, and what became of its orders over the days (null: not come yet) */
type Line = Who & { now: Sum; days: DaySum | null };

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
  // the one with the most orders stuck first, then the most to call; what nobody has, last
  return out.sort((a, b) => Number(a.kind === 'none') - Number(b.kind === 'none') || b.now.old - a.now.old || b.now.left - a.now.left || dueOf(b.now) - dueOf(a.now) || a.name.localeCompare(b.name));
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
  const [team, setTeam] = useState<string | null>(null);
  // 7 days at first: over one day, a few orders make the rate jump (4 finished orders made « 75 % », 19 Dec 2026)
  const [kf, setKf] = useState<Kf>(() => ({ ...loadKf(), per: '7' }));
  const per = { per: kf.per, ...(kf.per === 'custom' ? { from: kf.from, to: kf.to } : {}) };
  const base = { ...(team ? { team } : {}), ...per };
  const q = useRpc('confirmation.enCours', team ? { team } : {}, { refetchInterval: 30_000, enabled: open });
  const d = useRpc('confirmation.enCoursDays', base, { refetchInterval: 60_000, enabled: open });
  return (
    <section className={`card px-st px-nv ${open ? '' : 'folded'}`}>
      <button type="button" className="px-st-head" aria-expanded={open} onClick={() => setOpen(!open)}>
        <span className="px-st-t">{t('confirmation.stats.title')}</span>
        <svg className="px-st-ch" viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" strokeWidth="2.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <path d={open ? 'm6 15 6-6 6 6' : 'm6 9 6 6 6-6'} />
        </svg>
      </button>
      {open && (q.error ? <ErrorBox error={q.error} onRetry={() => q.refetch()} /> : !q.data ? <Loading /> : (
        <Body D={q.data} days={d.data} daysError={d.error} onRetry={() => d.refetch()} base={base} kf={kf} setKf={(p) => setKf((v) => ({ ...v, ...p }))} onTeam={setTeam} />
      ))}
    </section>
  );
}

function Body({ D, days, daysError, onRetry, base, kf, setKf, onTeam }: {
  D: Now;
  days: Days | undefined;
  daysError: Error | null;
  onRetry: () => void;
  base: EcScope['base'];
  kf: Kf;
  setKf: (p: Pick<Kf, 'per' | 'from' | 'to'>) => void;
  onTeam: (k: string | null) => void;
}) {
  const { t } = useTranslation();
  const scope: EcScope = { base, days: periodLabel(t, i18n.language || 'fr', kf), ages: D.ages, oldHours: D.oldHours };
  const drill = useEcDrill(scope);
  const S = D.live;
  const due = dueOf(S);
  const all = lineOf('all', D.team?.name ?? t('confirmation.ecs.everyone'), S, days?.sum ?? null);
  const X = days?.sum ?? null;
  const mid = X && callsToReach(X.at);
  const R = X && ratesOf(t, X);
  const wait = S.wait > 0 ? ` ${t('confirmation.ecs.hLater', { count: S.wait })}` : '';
  return (
    <div className="px-sx ecs">
      {D.team && (
        <div className="px-sx-sec first">
          <button type="button" className="px-sx-back" onClick={() => onTeam(null)}>
            ‹ {t('confirmation.nv.allTeams')}
          </button>
          <span>{D.team.name}</span>
        </div>
      )}

      {/* how long they wait: the headline is what is stuck */}
      {due === 0 ? (
        <p className="ecs-h">{S.wait > 0 ? t('confirmation.ecs.onlyLater', { count: S.wait }) : t('confirmation.ecs.empty')}</p>
      ) : (
        <>
          <p className="ecs-h">
            {D.oldHours === 0 ? (
              // the shop turned its hours off: nothing is « stuck », the colours under it open their orders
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
          <div className="gh px-sx-fb">
            <DateRange kf={kf} onChange={setKf} />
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

      {D.first.length > 0 && <First first={D.first} left={S.left} onAll={() => drill.show(all, 'left')} />}
      <Table D={D} days={days} drill={drill} scope={scope} onTeam={onTeam} />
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

/** Each agent, with the numbers of the cards. The store's owner: his agents team by team (a team opens its own page) and
 *  each agency, one line; an agency's « Tous les vendeurs »: each agent once, or each seller. */
function Table({ D, days, drill, scope, onTeam }: { D: Now; days: Days | undefined; drill: ReturnType<typeof useEcDrill>; scope: EcScope; onTeam: (k: string | null) => void }) {
  const { t } = useTranslation();
  const [by, setBy] = useState<'people' | 'seller'>('people');
  const sellers = by === 'seller' && !!D.sellers;
  const lines = sellers ? linesOf(D.sellers!, days?.sellers ?? undefined) : linesOf(D.lines, days?.lines);
  if (!lines.length) return null;
  const top = Math.max(1, ...lines.map((l) => dueOf(l.now)));
  // the teams side by side, when there is more than one group of agents
  const teams = [...new Map(lines.filter((l) => l.kind === 'agent').map((l) => [l.team?.key ?? '', l.team])).values()];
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
  const row = (l: Line) => {
    const name = l.kind === 'none' ? t('confirmation.old.none') : l.name;
    const e = lineOf(l.key, name, l.now, l.days);
    const due = dueOf(l.now);
    return (
      <tr key={l.key} className={grouped && l.kind === 'agent' ? 'in' : undefined}>
        <th scope="row" title={name}>
          {sellers && l.id !== undefined ? (
            <button type="button" className="ecs-n go" onClick={() => setSeller(l.id!)}>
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
        <span>{t(sellers ? 'confirmation.ecs.secSeller' : 'confirmation.ecs.sec')}</span>
        {D.sellers && (
          <span className="px-sx-seg" role="radiogroup" aria-label={t('confirmation.cfs.tableSec')}>
            {(['people', 'seller'] as const).map((b) => (
              <button key={b} type="button" role="radio" aria-checked={by === b} className={by === b ? 'on' : ''} onClick={() => setBy(b)}>
                {t(b === 'seller' ? 'confirmation.cfs.bySeller' : 'confirmation.cfs.byAgent')}
              </button>
            ))}
          </span>
        )}
      </div>
      <div className="ecs-wt">
        <table className="ecs-tbl">
          <thead>
            <tr>
              <th scope="col">{t(sellers ? 'confirmation.nv.cSeller' : 'confirmation.nv.cAgent')}</th>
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
                .map((tm) => ({ tm, of: lines.filter((l) => l.kind === 'agent' && (l.team?.key ?? '') === (tm?.key ?? '')) }))
                .map((g) => ({ ...g, ...together(g.of) }))
                .sort((a, b) => Number(!a.tm) - Number(!b.tm) || b.now.old - a.now.old || b.now.left - a.now.left)
                .map(({ tm, of, now, days: x }) => {
                  const name = tm?.name ?? t('confirmation.cfs.noTeam');
                  // (the agents of no team have no key of their own: their numbers are in their lines)
                  const e = tm ? lineOf(tm.key, name, now, x) : lineOf('noteam', name, ZERO, null);
                  return (
                    <tbody key={tm?.key ?? 'noteam'}>
                      <tr className="grp">
                        <th scope="rowgroup">
                          {tm ? (
                            <button type="button" className="ecs-n go" onClick={() => onTeam(tm.key)}>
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
              <tbody>{lines.filter((l) => l.kind !== 'agent').map(row)}</tbody>
            </>
          ) : (
            <tbody>{lines.map(row)}</tbody>
          )}
        </table>
      </div>
    </>
  );
}
