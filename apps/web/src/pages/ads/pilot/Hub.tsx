// Pilot Ads, inside Marketing › Publicité: its own tabs — « Mes pubs » (Simple: one card per product with three numbers,
// a verdict and one button; Pro: every table of Publicité, the buttons on each ad set, where the orders come from and
// the log of every change), « Lancer une pub », « Pilote auto », « Audiences ». On top of all of them: the owner's « Tout arrêter », the changes
// waiting for the owner's yes, an ad account that needs a payment.
// Every number and every rule is in core (ads.*, ads.ctl.*, ads.pilot.*): this file only shows them and asks.
import { CSSProperties, ReactNode, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useQueryClient } from '@tanstack/react-query';
import { ADS_PILOT_LIMITS as PL } from '@pilotix/shared';
import { type Out, rpc } from '../../../lib/backend';
import { da, n, since, usd, usdBudget, wilayaName } from '../../../lib/format';
import { useAction, useRpc } from '../../../lib/query';
import { useScope } from '../../../lib/seller';
import { store } from '../../../lib/store';
import { useAdsAccount } from '../account';
import { diagDo } from '../diag';
import { metaText } from '../metaText';
import { Empty, ErrorBox, Icon, Loading } from '../../../ui/kit';
import { Modal } from '../../../ui/modal';
import { toast } from '../../../ui/toast';
import { Audiences } from './Audiences';
import { Launch } from './Launch';
import { Pilote } from './Pilote';
import { stopLines, type StopLine } from './stopLines';
import { CampaignTree } from './Tree';
import './pilot.css';
import { DateRange, type Shortcut, shortcutDays, SHORTCUTS_ROLLING } from '../../../ui/DateRange';

export type PubTab = 'pubs' | 'lancer' | 'pilote' | 'audiences';
const TABS: PubTab[] = ['pubs', 'lancer', 'pilote', 'audiences'];
const TAB_ICON: Record<PubTab, string> = { pubs: 'chart', lancer: 'megaphone', pilote: 'sparkles', audiences: 'users' };
export type Ctl = Out<'ads.ctl.state'>;
export type Act = Ctl['recent'][number];
type Obj = Ctl['objects'][number];
type Ov = Out<'ads.overview'>;

export const clientId = () => `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;

/** The Publicité page with Pilot Ads' tabs. `pro` is the full Publicité (the computer's, or the phone's); a function puts
 *  « Vos campagnes » in it itself (the computer's: under the graph, the owner, 22 Dec 2026). */
export function PubHub({ rest, pro, base = '#/marketing/publicite' }: { rest?: string[]; pro: ReactNode | ((campaigns: ReactNode) => ReactNode); base?: string }) {
  const { t } = useTranslation();
  const tabs = TABS;
  const tab: PubTab = (tabs as string[]).includes(rest?.[0] ?? '') ? (rest![0] as PubTab) : 'pubs';
  const [mode, setMode] = useState<'simple' | 'pro'>(() => (store.get('ads-mode') === 'pro' ? 'pro' : 'simple'));
  const ctl = useRpc('ads.ctl.state', {}, { refetchInterval: 60_000 });
  const pil = useRpc('ads.pilot.state', {}, { refetchInterval: 120_000 });
  const choose = (m: 'simple' | 'pro') => {
    setMode(m);
    store.set('ads-mode', m);
  };
  const counts: Partial<Record<PubTab, number>> = { pilote: pil.data?.suggestions.length || undefined };
  return (
    <div className="pa">
      <div className="pa-top">
        <nav className={`pa-tabs ${tabs.length > 4 ? 'many' : ''}`} role="tablist" aria-label={t('pilotads.tabsLabel')} style={{ '--pa-n': tabs.length } as CSSProperties}>
          {tabs.map((k) => (
            <a key={k} role="tab" aria-selected={tab === k} className={tab === k ? 'on' : ''} href={k === 'pubs' ? base : `${base}/${k}`}>
              <Icon name={TAB_ICON[k]} />
              {/* on a phone the four tabs sit side by side, so each shows a short name */}
              <span className="pa-tab-long">{t(`pilotads.tab.${k}`)}</span>
              <span className="pa-tab-short">{t(`pilotads.tabShort.${k}`)}</span>
              {!!counts[k] && <b className="pa-count ltr">{counts[k]}</b>}
            </a>
          ))}
        </nav>
        {tab === 'pubs' && <ModeSwitch mode={mode} onChange={choose} />}
      </div>
      {ctl.data && <TopAlerts s={ctl.data} />}
      {tab === 'pubs' ? (
        mode === 'simple' ? (
          <SimplePubs ctl={ctl.data ?? null} base={base} />
        ) : (
          <>
            {typeof pro === 'function' ? (
              pro(<CampaignTree base={base} />)
            ) : (
              <>
                <CampaignTree base={base} />
                {pro}
              </>
            )}
            <div className="pa-pro-more">
              <WhereCard />
              <ActionLog />
            </div>
          </>
        )
      ) : tab === 'lancer' ? (
        <>
          <CampaignTree base={base} />
          <Launch base={base} rest={rest} />
        </>
      ) : tab === 'pilote' ? (
        <Pilote />
      ) : (
        <Audiences />
      )}
    </div>
  );
}

function ModeSwitch({ mode, onChange }: { mode: 'simple' | 'pro'; onChange: (m: 'simple' | 'pro') => void }) {
  const { t } = useTranslation();
  return (
    <div className="pa-mode" role="radiogroup" aria-label={t('pilotads.mode.label')}>
      {(['simple', 'pro'] as const).map((m) => (
        <button key={m} type="button" role="radio" aria-checked={mode === m} className={mode === m ? 'on' : ''} onClick={() => onChange(m)} title={t(`pilotads.mode.${m}Tip`)}>
          {t(`pilotads.mode.${m}`)}
        </button>
      ))}
    </div>
  );
}

// ---------------------------------------------------------------- on top of every tab
function TopAlerts({ s }: { s: Ctl }) {
  const { t } = useTranslation();
  const stop = useAction('ads.ctl.stopAll', { success: (r) => (r.paused ? t('pilotads.stop.paused', { n: r.paused }) : t('pilotads.stop.resumed', { n: r.resumed })) });
  const [ask, setAsk] = useState(false);
  const badAccounts = s.accounts.filter((a) => a.status !== 1 && a.status !== 0);
  return (
    <>
      {s.guard.stopped ? (
        <div className="pa-stopped" role="alert">
          <Icon name="power" />
          <div>
            <b>{t('pilotads.stop.isOn')}</b>
            <span>{t('pilotads.stop.isOnSub')}</span>
          </div>
          {s.owner && (
            <button type="button" className="btn primary" disabled={stop.isPending} onClick={() => stop.mutate({ on: false })}>
              {t('pilotads.stop.resume')}
            </button>
          )}
        </div>
      ) : (
        s.owner && (
          <div className="pa-guardbar">
            <span className="pa-guard-sum">
              <Icon name="shield" />
              {/* the shop's daily maximum and today's total were here until 21 Nov 2026 (they added up other ad accounts too) */}
              <span className="pa-guard-txt">
                <span>{s.stops?.account ? t('pilotads.guard.stopHintAcct', { account: s.stops.account }) : t('pilotads.guard.stopHint')}</span>
              </span>
            </span>
            <button type="button" className="btn pa-danger-ghost" onClick={() => setAsk(true)}>
              <Icon name="power" /> {t('pilotads.stop.button')}
            </button>
          </div>
        )
      )}
      {badAccounts.map((a) => (
        <div key={a.id} className="warnbox pa-account">
          <Icon name="alert" /> {t(`pilotads.account.st${[2, 3, 7, 9, 101].includes(a.status) ? a.status : 'x'}`, { name: a.name || a.id })}
        </div>
      ))}
      {!!s.waiting.length && <Waiting list={s.waiting} owner={s.owner} />}
      {ask && (
        <Modal
          title={t('pilotads.stop.askTitle')}
          onClose={() => setAsk(false)}
          footer={
            <>
              <button type="button" className="btn" onClick={() => setAsk(false)}>
                {t('common.cancel')}
              </button>
              <button
                type="button"
                className="btn danger"
                disabled={stop.isPending}
                onClick={() => {
                  stop.mutate({ on: true });
                  setAsk(false);
                }}
              >
                <Icon name="power" /> {t('pilotads.stop.confirm')}
              </button>
            </>
          }
        >
          {/* its own ad account alone, named; the others keep running */}
          <p className="pa-stopsub">{s.stops?.account ? t('pilotads.stop.askAcct', { count: s.stops.n, account: s.stops.account }) : t('pilotads.stop.askText')}</p>
          {!!s.stops?.others && <p className="note pa-stopsub">{t('pilotads.stop.others', { count: s.stops.others })}</p>}
        </Modal>
      )}
    </>
  );
}

/** The changes waiting for the owner's yes (the owner answers; a marketer sees his). */
function Waiting({ list, owner }: { list: Act[]; owner: boolean }) {
  const { t } = useTranslation();
  const yes = useAction('ads.ctl.approve', { success: (r) => t(r.status === 'refused' ? 'pilotads.wait.refused' : 'pilotads.wait.done') });
  return (
    <section className="card pa-wait">
      <div className="card-head">
        <h2>
          <Icon name="clock" /> {owner ? t('pilotads.wait.title') : t('pilotads.wait.titleMine')}
          <span className="count">{list.length}</span>
        </h2>
      </div>
      <ul className="pa-wait-list">
        {list.map((a) => (
          <li key={a.id}>
            <div className="pa-wait-what">
              <b>{actLine(t, a)}</b>
              <span className="muted">
                {a.by ?? '—'} · {t('pilotads.ago', { d: since(a.at) })}
                {raiseOf(a) ? ` · ${t('pilotads.wait.raise', { pct: raiseOf(a) })}` : ''}
              </span>
            </div>
            {owner && (
              <div className="pa-wait-btns">
                <button type="button" className="btn" disabled={yes.isPending} onClick={() => yes.mutate({ id: a.id, yes: false })}>
                  {t('pilotads.wait.no')}
                </button>
                <button type="button" className="btn primary" disabled={yes.isPending} onClick={() => yes.mutate({ id: a.id, yes: true })}>
                  {t('pilotads.wait.yes')}
                </button>
              </div>
            )}
          </li>
        ))}
      </ul>
    </section>
  );
}

const cents = (v: unknown) => (typeof v === 'number' ? v / 100 : null);
/** a budget raise asked, in % (the reason it waits for the owner), in the reader's own language */
const raiseOf = (a: Act): number | null => {
  const from = Number(a.before?.budgetCents);
  const to = Number(a.after?.budgetCents);
  return a.op === 'budget' && from > 0 && to > from ? Math.round(((to - from) / from) * 100) : null;
};
/** One change, said in words: « Ensemble bébé : budget 12 $ → 20 $ par jour ». */
export function actLine(t: (k: string, o?: any) => string, a: Act): string {
  const name = a.objectName || a.objectId;
  if (a.op === 'budget' || (a.op === 'undo' && a.after?.budgetCents !== undefined && a.before?.budgetCents !== a.after?.budgetCents))
    return t('pilotads.act.budget', { name, from: usdBudget(cents(a.before?.budgetCents)), to: usdBudget(cents(a.after?.budgetCents)) });
  if (a.op === 'launch' && a.after?.campaignId) return t('pilotads.act.launchInto', { name, count: Number(a.after?.ads) || 1 });
  if (a.op === 'launch') return t('pilotads.act.launch', { name, usd: a.after?.budgetUsd ?? '—' });
  if (a.op === 'undo') return t('pilotads.act.undo', { name });
  return t(`pilotads.act.${a.op}`, { name });
}

// ---------------------------------------------------------------- Simple: one card per product
function SimplePubs({ ctl, base }: { ctl: Ctl | null; base: string }) {
  const { t } = useTranslation();
  const [per, setPer] = useState<Shortcut | 'custom'>(() => {
    const s = store.get('ads-simple-period') as Shortcut | null;
    return s && SHORTCUTS_ROLLING.includes(s) ? s : store.get('ads-simple-days') === '30' ? '30d' : '7d';
  });
  const [range, setRange] = useState(() => shortcutDays(per === 'custom' ? '7d' : per));
  // the ad account shown (7 Dec 2026): the same choice as « Pro » (nothing = the main one, 'all' = every ad account)
  const [accountId, chooseAccount] = useAdsAccount();
  const q = useRpc('ads.overview', { ...range, productId: null, marketerId: null, accountId });
  const d = q.data;
  const objs = useMemo(() => new Map((ctl?.objects ?? []).map((o) => [o.id, o])), [ctl]);
  const pick = (k: Shortcut) => {
    setPer(k);
    setRange(shortcutDays(k));
    store.set('ads-simple-period', k);
  };
  if (q.error) return <ErrorBox error={q.error} onRetry={() => q.refetch()} />;
  if (!d) return <Loading />;
  const fxOk = !!d.fx.rate && !d.fx.missing;
  // one card per product, and one per group (Lancer une pub › a group), the ones that spend the most first
  const cards = [...d.products.map((p) => ({ key: `p${p.productId}`, spend: p.spendUsd, p, g: null })), ...d.groups.map((g) => ({ key: `g${g.groupId}`, spend: g.spendUsd, p: null, g }))].sort(
    (a, b) => b.spend - a.spend,
  );
  const loose = d.adsets.filter((a) => !a.productIds.length && a.groupId === null && a.status === 'ACTIVE');
  const names = new Map(d.catalog.map((p) => [p.id, p.name]));
  return (
    <div className="pa-simple">
      <div className="pa-simple-head">
        <div>
          <h2>{t('pilotads.simple.title')}</h2>
          <p className="muted">{t('pilotads.simple.sub')}</p>
        </div>
        <div className="pa-simple-tools">
          {!!d.accounts.length && (
            <select
              className="pa-account-pick"
              value={d.accountId ?? 'all'}
              aria-label={t('ads.account')}
              onChange={(e) => chooseAccount(e.target.value)}
            >
              {d.accounts.map((a) => (
                <option key={a.id} value={a.id}>
                  {a.name}
                </option>
              ))}
              {d.accounts.length > 1 && <option value="all">{t('ads.allAccounts')}</option>}
            </select>
          )}
          <DateRange inline days={range} period={per} shortcuts={SHORTCUTS_ROLLING.map((k) => ({ k, label: t(`dates.${k}`) }))} onShortcut={pick} onDays={(d) => (setPer('custom'), setRange(d))} />
        </div>
      </div>
      {!fxOk && <div className="warnbox">{t('ads.fxMissing')}</div>}
      {!cards.length ? (
        <div className="card pa-empty">
          <Icon name="megaphone" />
          <h3>{t('pilotads.simple.noneTitle')}</h3>
          <p className="muted">{t('pilotads.simple.noneText')}</p>
          <a className="btn primary" href={`${base}/lancer`}>
            {t('pilotads.simple.launchFirst')}
          </a>
        </div>
      ) : (
        <div className="pa-cards">
          {cards.map((c) =>
            c.g ? (
              <PubCard key={c.key} row={c.g} productId={null} names={names} sets={d.adsets.filter((a) => a.groupId === c.g!.groupId)} fxOk={fxOk} objs={objs} ctl={ctl} group={c.g} />
            ) : (
              <PubCard key={c.key} row={c.p!} productId={c.p!.productId} names={names} sets={d.adsets.filter((a) => a.groupId === null && a.productIds.includes(c.p!.productId))} fxOk={fxOk} objs={objs} ctl={ctl} />
            ),
          )}
        </div>
      )}
      {!!loose.length && (
        <p className="note pa-loose">
          <Icon name="info" /> {t('pilotads.simple.loose', { n: loose.length })}
        </p>
      )}
    </div>
  );
}

type Prod = Ov['products'][number];
type Grp = Ov['groups'][number];
type Adset = Ov['adsets'][number];
const VERDICT_TONE: Record<string, 'ok' | 'mid' | 'bad' | 'off'> = { scale: 'ok', keep: 'mid', price: 'mid', cutdel: 'bad', cut: 'bad', loss: 'bad', wait: 'off' };

/** « Mettre « Poussette » en pause ? »: what stops and what keeps running, then one press. */
function StopProduct({ name, lines, onClose }: { name: string; lines: StopLine[]; onClose: () => void }) {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const seller = useScope();
  const [busy, setBusy] = useState(false);
  const ids = lines.flatMap((l) => l.ids);
  const go = async () => {
    setBusy(true);
    let done = 0;
    const bad: string[] = [];
    for (const id of ids)
      try {
        await rpc('ads.ctl.act', { objectId: id, op: 'pause', clientId: clientId() }, seller);
        done++;
      } catch (e) {
        bad.push(metaText(t, (e as Error)?.message));
      }
    void qc.invalidateQueries();
    if (done) toast(t('pilotads.stopProd.done', { count: done }), 'ok');
    if (bad.length) toast(t('pilotads.stopProd.failed', { count: bad.length, why: bad[0] }), 'bad');
    onClose();
  };
  return (
    <Modal
      title={t('pilotads.stopProd.title', { name })}
      onClose={onClose}
      sheet
      footer={
        <>
          <button type="button" className="btn" onClick={onClose}>
            {t('common.cancel')}
          </button>
          <button type="button" className="btn danger" disabled={busy || !ids.length} onClick={() => void go()}>
            <Icon name="pause" /> {t('pilotads.stopProd.yes')}
          </button>
        </>
      }
    >
      <p className="pa-stopsub">{t('pilotads.stopProd.sub')}</p>
      <ul className="pa-stoplist">
        {lines.map((l) => (
          <li key={l.set.id} className={l.ids.length ? '' : 'keeps'}>
            <Icon name={l.ids.length ? 'pause' : 'info'} />
            <span>
              <b>{l.set.name}</b>
              <small>{l.whole ? t('pilotads.stopProd.whole') : l.ids.length ? t('pilotads.stopProd.ads', { count: l.ids.length, others: l.others }) : t('pilotads.stopProd.keeps', { others: l.others })}</small>
            </span>
          </li>
        ))}
      </ul>
    </Modal>
  );
}

/** « +20 % » of a budget, as the raise button proposes it */
const raised = (v: number) => Math.round(v * 1.2 * 10) / 10;
const lowerFirst = (s: string) => s.charAt(0).toLocaleLowerCase() + s.slice(1);

/**
 * One card of « Mes pubs » (Simple): a product, or a group (Lancer une pub › a group: its spend is its ad sets', its
 * orders the ones through its page, and it says what sold). The ad set to raise, or why none is, comes from core.
 */
function PubCard({ row: p, productId, names, sets, fxOk, objs, ctl, group }: { row: Pick<Prod, 'name' | 'spendUsd' | 'money' | 'advice' | 'raise'>; productId: number | null; names: Map<number, string>; sets: Adset[]; fxOk: boolean; objs: Map<string, Obj>; ctl: Ctl | null; group?: Grp }) {
  const { t } = useTranslation();
  const live = sets.filter((a) => a.status === 'ACTIVE');
  // the ad sets that run or spent; the stopped ones with nothing: on demand
  const [all, setAll] = useState(false);
  const main = sets.filter((a) => a.status === 'ACTIVE' || a.spendUsd > 0);
  const m = p.money;
  // what a delivered order may cost before ads eat the profit, and what it costs now
  const limit = m.d ? m.avant / m.d : null;
  const cost = m.d ? m.pub / m.d : null;
  const tone = VERDICT_TONE[p.advice.k] ?? 'off';
  const [budget, setBudget] = useState<Obj | null>(null);
  const [stopping, setStopping] = useState(false);
  const stops = stopLines(live, productId, names);
  // « Augmenter de 20 % »: the ad set core chose (ads.ts › raiseOf); none: the sentence says why
  const pick = p.raise.adsetId ? objs.get(p.raise.adsetId) : undefined;
  const top = pick && pick.budgetUsd !== null ? pick : undefined;
  const why = p.advice.k === 'scale' ? p.raise.why : null;
  const before = why === 'diag' ? sets.find((a) => a.diag.k === p.raise.diag)?.diag : undefined;
  const say =
    why === 'diag' && before
      ? t('pilotads.say.scaleDiag', { do: lowerFirst(diagDo(t, before)) })
      : why === 'off' || why === 'new' || why === 'room'
        ? t(`pilotads.say.scale${why === 'off' ? 'Off' : why === 'new' ? 'New' : 'Room'}`)
        : t(`pilotads.say.${p.advice.k}`, { rise: p.advice.rise ? da(p.advice.rise) : '' });
  const othersOf = (id: string) => (productId === null ? [] : (sets.find((a) => a.id === id)?.productIds ?? []).filter((x) => x !== productId).map((x) => names.get(x) ?? `#${x}`));
  const meter = limit && cost !== null ? Math.min(1.25, cost / limit) : null;
  return (
    <article className={`card pa-pcard pa-tone-${tone}`}>
      <header>
        <h3>{p.name}</h3>
        <span className={`badge t-${tone}`}>{t(`ads.advice.${p.advice.k}`)}</span>
      </header>
      {group && (
        <p className="pa-gtag">
          <Icon name="layers" /> {t('pilotads.simple.group', { count: group.count })}
        </p>
      )}
      <div className="pa-three">
        <div>
          <span className="lab">{t('pilotads.simple.spent')}</span>
          <b className="ltr">{usd(p.spendUsd, 0)}</b>
          <small className="ltr">{fxOk ? da(Math.round(m.pub)) : '—'}</small>
        </div>
        <div>
          <span className="lab">{t('pilotads.simple.delivered')}</span>
          <b className="ltr">{n(m.d)}</b>
          <small>{t('pilotads.simple.ofConfirmed', { n: m.c })}</small>
        </div>
        <div>
          <span className="lab">{t('pilotads.simple.costPer')}</span>
          <b className={`ltr ${limit && cost !== null && cost > limit ? 'neg' : ''}`}>
            {fxOk && cost !== null ? n(Math.round(cost)) : '—'}
            {fxOk && cost !== null && <em className="pa-unit">{t('pilotads.simple.da')}</em>}
          </b>
          <small>{limit ? t('pilotads.simple.limit', { v: da(Math.round(limit)) }) : t('pilotads.simple.noLimit')}</small>
        </div>
      </div>
      {meter !== null && (
        <div className="pa-meter" aria-hidden>
          <i style={{ width: `${Math.round((meter / 1.25) * 100)}%` }} className={p.advice.k === 'wait' ? 'off' : meter > 1 ? 'bad' : meter > 0.7 ? 'mid' : 'ok'} />
          <s style={{ insetInlineStart: `${80}%` }} />
        </div>
      )}
      <p className="pa-say">{say}</p>
      {group && (
        <div className="pa-sold">
          <span className="lab">{t('pilotads.simple.sold')}</span>
          {group.sold.length ? (
            <ul>
              {group.sold.slice(0, 6).map((x) => (
                <li key={x.productId}>
                  <span>{x.name}</span>
                  <b className="ltr">{t('pilotads.simple.soldN', { n: x.c, d: x.d })}</b>
                </li>
              ))}
            </ul>
          ) : (
            <small className="muted">{t('pilotads.simple.soldNone')}</small>
          )}
        </div>
      )}
      <div className="pa-do">
        {p.advice.k === 'scale' && top && (
          <button type="button" className="btn primary" onClick={() => setBudget(top)}>
            <Icon name="trend" /> {t('pilotads.simple.raise')}
          </button>
        )}
        {['cut', 'loss', 'cutdel'].includes(p.advice.k) && !!stops.length && (
          <button type="button" className="btn danger" onClick={() => setStopping(true)}>
            <Icon name="pause" /> {stops.length > 1 ? t('pilotads.simple.pauseAll', { n: stops.length }) : t('pilotads.simple.pauseOne')}
          </button>
        )}
      </div>
      <ul className="pa-sets">
        {(all ? sets : main).map((a) => (
          <li key={a.id}>
            <span className={`pa-dot ${a.status === 'ACTIVE' ? 'on' : ''}`} aria-hidden />
            <span className="pa-set-name">{a.name}</span>
            <span className="muted ltr">{(() => { const o = objs.get(a.id); return o?.budgetUsd != null ? t('pilotads.perDay', { v: usdBudget(o.budgetUsd) }) : ''; })()}</span>
            {objs.get(a.id) && <AdsetButtons o={objs.get(a.id)!} ctl={ctl} compact onBudget={setBudget} />}
          </li>
        ))}
      </ul>
      {sets.length > main.length && (
        <button type="button" className="pa-more" aria-expanded={all} onClick={() => setAll(!all)}>
          {all ? t('ads.restHide') : t('ads.restShow', { count: sets.length - main.length })}
        </button>
      )}
      {budget && ctl && <BudgetModal o={budget} ctl={ctl} suggested={budget.id === top?.id ? raised(budget.budgetUsd ?? 0) : null} others={othersOf(budget.id)} onClose={() => setBudget(null)} />}
      {stopping && <StopProduct name={p.name} lines={stops} onClose={() => setStopping(false)} />}
    </article>
  );
}

// ---------------------------------------------------------------- the buttons of one ad set
export function AdsetButtons({ o, ctl, compact, onBudget }: { o: Obj; ctl: Ctl | null; compact?: boolean; onBudget?: (o: Obj) => void }) {
  const { t } = useTranslation();
  const act = useAction('ads.ctl.act', { success: (r) => (r.status === 'waiting_yes' ? t('pilotads.sentToOwner') : t('pilotads.doneToast')) });
  const [budget, setBudget] = useState(false);
  const live = o.status === 'ACTIVE';
  const stopped = !!ctl?.guard.stopped;
  const busy = act.isPending || o.waiting;
  const openBudget = () => (onBudget ? onBudget(o) : setBudget(true));
  return (
    <span className={`pa-btns ${compact ? 'compact' : ''}`} onClick={(e) => e.stopPropagation()}>
      {live ? (
        <button type="button" className="pa-ib" title={t('pilotads.btn.pause')} aria-label={t('pilotads.btn.pause')} disabled={busy} onClick={() => act.mutate({ objectId: o.id, op: 'pause', clientId: clientId() })}>
          <Icon name="pause" />
        </button>
      ) : (
        <button type="button" className="pa-ib" title={stopped ? t('pilotads.stop.isOn') : t('pilotads.btn.resume')} aria-label={t('pilotads.btn.resume')} disabled={busy || stopped || o.status === 'ARCHIVED' || o.status === 'DELETED'} onClick={() => act.mutate({ objectId: o.id, op: 'resume', clientId: clientId() })}>
          <Icon name="play" />
        </button>
      )}
      <button type="button" className="pa-ib" title={o.budgetLevel ? t('pilotads.btn.budget') : t('pilotads.btn.noBudget')} aria-label={t('pilotads.btn.budget')} disabled={busy || !o.budgetLevel || o.budgetUsd === null} onClick={openBudget}>
        <Icon name="wallet" />
      </button>
      {!compact && (
        <button type="button" className="pa-ib" title={t('pilotads.btn.copy')} aria-label={t('pilotads.btn.copy')} disabled={busy || stopped} onClick={() => act.mutate({ objectId: o.id, op: 'copy', clientId: clientId() })}>
          <Icon name="copy" />
        </button>
      )}
      {o.waiting && (
        <span className="pa-waitdot" title={t('pilotads.waitingYes')}>
          <Icon name="clock" />
        </span>
      )}
      {budget && ctl && <BudgetModal o={o} ctl={ctl} suggested={null} onClose={() => setBudget(false)} />}
    </span>
  );
}

/** A new daily budget: what changes, and whether it goes at once or to the owner. */
export function BudgetModal({ o, ctl, suggested, others, onClose }: { o: Obj; ctl: Ctl; suggested: number | null; /** the other products this ad set sells: their money changes too */ others?: string[]; onClose: () => void }) {
  const { t } = useTranslation();
  const from = o.budgetUsd ?? 0;
  const [v, setV] = useState(String(suggested ?? from));
  const to = Number(v.replace(',', '.'));
  const act = useAction('ads.ctl.act', { success: (r) => (r.status === 'waiting_yes' ? t('pilotads.sentToOwner') : t('pilotads.doneToast')), onDone: onClose });
  const rise = from && to > from ? (to - from) / from : 0;
  const g = ctl.guard;
  const needsYes = !ctl.owner && (rise * 100 > g.maxRaisePct || (g.yesAboveUsd !== null && to > g.yesAboveUsd));
  const ok = isFinite(to) && to >= PL.dailyUsdMin && to !== from;
  return (
    <Modal
      title={t('pilotads.budget.title', { name: o.name })}
      onClose={onClose}
      sheet
      footer={
        <>
          <button type="button" className="btn" onClick={onClose}>
            {t('common.cancel')}
          </button>
          <button type="button" className="btn primary" disabled={!ok || act.isPending} onClick={() => act.mutate({ objectId: o.id, op: 'budget', usd: to, clientId: clientId() })}>
            {needsYes ? t('pilotads.budget.ask') : t('pilotads.budget.save')}
          </button>
        </>
      }
    >
      <div className="pa-budget">
        <label className="field">
          <span className="lab">{t('pilotads.budget.perDay')}</span>
          <span className="pa-usd">
            <input type="number" inputMode="decimal" min={PL.dailyUsdMin} step={0.5} value={v} onChange={(e) => setV(e.target.value)} autoFocus />
            <b>$</b>
          </span>
        </label>
        <div className="pa-quick">
          {[-20, 10, 20, 30].map((k) => (
            <button key={k} type="button" className="chip" onClick={() => setV(String(Math.round(from * (1 + k / 100) * 10) / 10))}>
              {k > 0 ? `+${k}` : k} %
            </button>
          ))}
        </div>
        <p className="pa-fromto ltr">
          {usd(from)} → <b>{isFinite(to) ? usd(to) : '—'}</b> {rise ? <span className={rise * 100 > g.maxRaisePct ? 'neg' : ''}>(+{Math.round(rise * 100)} %)</span> : null}
        </p>
        {o.budgetLevel === 'campaign' && <p className="note">{t('pilotads.budget.campaign', { name: o.campaignName ?? '' })}</p>}
        {!!others?.length && <div className="warnbox">{t('pilotads.budget.shared', { names: others.join(', ') })}</div>}
        {needsYes && <div className="warnbox">{t('pilotads.budget.needsYes', { pct: g.maxRaisePct })}</div>}
        <p className="note">{t('pilotads.budget.note')}</p>
      </div>
    </Modal>
  );
}

// ---------------------------------------------------------------- Pro: the log of every change
export function ActionLog({ rows: given, title }: { rows?: Act[]; title?: string }) {
  const { t } = useTranslation();
  const q = useRpc('ads.ctl.actions', { limit: 60 }, { enabled: !given });
  const undo = useAction('ads.ctl.undo', { success: t('pilotads.log.undone') });
  const rows = given ?? q.data ?? [];
  return (
    <section className="card pa-log">
      <div className="card-head">
        <h2>
          <Icon name="history" /> {title ?? t('pilotads.log.title')}
          <span className="count">{rows.length}</span>
        </h2>
      </div>
      {!given && q.isLoading ? (
        <Loading />
      ) : !rows.length ? (
        <Empty>{t('pilotads.log.empty')}</Empty>
      ) : (
        <ul className="pa-log-list">
          {rows.map((a) => (
            <li key={a.id} className={`st-${a.status}`}>
              <span className={`pa-src s-${a.source}`} title={t(`pilotads.src.${a.source}`)}>
                <Icon name={a.source === 'rule' || a.source === 'pilot' || a.source === 'ask' ? 'sparkles' : a.source === 'stop_all' ? 'power' : a.source === 'launch' ? 'megaphone' : a.source === 'auto' ? 'zap' : 'user'} />
              </span>
              <div className="pa-log-what">
                <b>{actLine(t, a)}</b>
                <span className="muted">
                  {a.source === 'rule' && a.rule ? t(`pilotads.rule.${a.rule}.name`) : a.by ?? t(`pilotads.src.${a.source}`)} · {t('pilotads.ago', { d: since(a.at) })}
                  {a.approvedBy ? ` · ${t('pilotads.log.yesBy', { name: a.approvedBy })}` : ''}
                </span>
                {a.error && <span className="pa-err">{metaText(t, a.error)}</span>}
              </div>
              <span className={`badge t-${a.status === 'done' ? 'ok' : a.status === 'failed' || a.status === 'refused' ? 'bad' : a.status === 'waiting_yes' ? 'mid' : 'off'}`}>{t(`pilotads.st.${a.status}`)}</span>
              {a.canUndo && (
                <button type="button" className="btn small" disabled={undo.isPending} onClick={() => undo.mutate({ id: a.id })}>
                  <Icon name="undo" /> {t('pilotads.log.undo')}
                </button>
              )}
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

// ---------------------------------------------------------------- Pro: where the ads' orders come from
export function WhereCard() {
  const { t } = useTranslation();
  const [per, setPer] = useState<Shortcut | 'custom'>('30d');
  const [days, setDays] = useState(() => shortcutDays('30d'));
  const q = useRpc('ads.report.where', days);
  const d = q.data;
  // the ads count confirmed orders only (24 Nov 2026): a wilaya with none is not shown
  const wilayas = (d?.wilayas ?? []).filter((w) => w.confirmed > 0);
  const top = Math.max(1, ...(d?.hours ?? []).map((h) => h.confirmed));
  return (
    <section className="card pa-where">
      <div className="card-head">
        <h2>
          <Icon name="globe" /> {t('pilotads.where.title')}
        </h2>
        <DateRange inline days={days} period={per} shortcuts={SHORTCUTS_ROLLING.map((k) => ({ k, label: t(`dates.${k}`) }))} onShortcut={(k) => (setPer(k), setDays(shortcutDays(k)))} onDays={(d) => (setPer('custom'), setDays(d))} />
      </div>
      {q.error ? (
        <ErrorBox error={q.error} onRetry={() => q.refetch()} />
      ) : !d ? (
        <Loading />
      ) : !wilayas.length ? (
        <Empty>{t('pilotads.where.empty')}</Empty>
      ) : (
        <div className="pa-where-grid">
          <div className="tbl-wrap">
            <table>
              <thead>
                <tr>
                  <th>{t('pilotads.where.wilaya')}</th>
                  <th className="num">{t('pilotads.where.confirmed')}</th>
                  <th className="num">{t('pilotads.where.delivered')}</th>
                  <th className="num">{t('pilotads.where.rate')}</th>
                </tr>
              </thead>
              <tbody>
                {wilayas.slice(0, 12).map((w) => (
                  <tr key={w.wilayaId}>
                    <td data-l={t('pilotads.where.wilaya')}>{wilayaName(w.wilayaId)}</td>
                    <td className="num" data-l={t('pilotads.where.confirmed')}>
                      {n(w.confirmed)}
                    </td>
                    <td className="num" data-l={t('pilotads.where.delivered')}>
                      {n(w.delivered)}
                    </td>
                    <td className="num" data-l={t('pilotads.where.rate')}>
                      <span className={w.rate !== null && w.rate < 50 ? 'neg' : ''}>{w.rate === null ? '—' : `${w.rate} %`}</span>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <div>
            <h3 className="pa-sub">{t('pilotads.where.hours')}</h3>
            <div className="pa-hours" role="img" aria-label={t('pilotads.where.hoursLabel')}>
              {d.hours.map((h) => (
                <span key={h.h} title={`${h.h}h · ${h.confirmed}`}>
                  <i style={{ height: `${Math.max(3, Math.round((h.confirmed / top) * 100))}%` }} />
                  {h.h % 6 === 0 && <em className="ltr">{h.h}h</em>}
                </span>
              ))}
            </div>
            <h3 className="pa-sub">{t('pilotads.where.goals')}</h3>
            <table className="pa-goaltbl">
              <tbody>
                {d.goals.map((g) => (
                  <tr key={g.goal}>
                    <td>{t(`pilotads.goal.${g.goal}.name`, { defaultValue: g.goal })}</td>
                    <td className="num ltr">{usd(g.spendUsd, 0)}</td>
                    <td className="num">{t('pilotads.where.goalOrders', { n: g.confirmed, d: g.delivered })}</td>
                    <td className="num ltr">{g.delivered ? usd(g.spendUsd / g.delivered) : '—'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
            <p className="note">{t('pilotads.where.note')}</p>
          </div>
        </div>
      )}
    </section>
  );
}

/** The control state as a map, for the tables of Publicité (Pro). */
export function useControls(): { ctl: Ctl | null; byId: Map<string, Obj> } {
  const q = useRpc('ads.ctl.state', {}, { refetchInterval: 60_000 });
  const byId = useMemo(() => new Map((q.data?.objects ?? []).map((o) => [o.id, o])), [q.data]);
  return { ctl: q.data ?? null, byId };
}
