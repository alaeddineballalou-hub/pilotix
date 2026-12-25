// A confirmation agency's work on its sellers' orders, with the seller picker at the top of the page:
// - one seller: the store's own Confirmation and Suivi screens, as the agency's agents see them there;
// - « Tous les vendeurs »: every seller's orders in one list (each with its seller), opened one at a time inside its
//   store; « Commande suivante » takes the customer who waits the most, whatever the seller.
import { menuTabName } from '@pilotix/shared';
import { ReactNode, useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { rpc } from '../../lib/backend';
import { useRpc, useRpcFor } from '../../lib/query';
import { tabOn } from '../../lib/rights';
import { SellerScope, setSeller, useSeller } from '../../lib/seller';
import { useSellers } from '../../lib/sellers';
import { AgentView, isChef, useConfView, useSession } from '../../lib/session';
import { Empty, Icon, Loading, StageBar } from '../../ui/kit';
import { PageSkeleton } from '../../ui/Skeleton';
import { toast } from '../../ui/toast';
import { type CombinedConfirmation, Confirmation, Queue } from '../confirmation';
import { ConfSettings } from '../confirmation/Settings';
import { ConfirmedStatsPage, StatsSection } from '../confirmation/Stats';
import { Focus } from '../confirmation/Focus';
import type { PageProps } from '../registry';
import { Commandes, DoneScreen } from '../orders';
import { Sav } from '../sav';
import { ALERT_ROW, AlertRowBar, ClairList, isAlertRowTab, List as SuiviList, Suivi } from '../suivi';
import { SuiviTabStats, type StatsTab } from '../suivi/TabStats';
import { Reclamation } from '../suivi/Reclamation';
import { DeliveryStats } from '../suivi/DeliveryStats';

/** « Confirmation » of an agency: one seller's screen, or every seller's orders together. */
export function AgencyConfirmation(props: PageProps) {
  const seller = useSeller();
  return (
    <SellerScope seller={seller}>
      <AgentView>
        <NotGiven task="confirmation" sub={props.sub}>{seller === 'all' ? <AllConfirmation {...props} /> : <Confirmation key={seller} {...props} />}</NotGiven>
      </AgentView>
    </SellerScope>
  );
}

/** « Suivi » of an agency: one seller's screen, or every seller's parcels together. */
export function AgencySuivi(props: PageProps) {
  const seller = useSeller();
  const work = useSellers();
  return (
    <SellerScope seller={seller}>
      <AgentView tasks={[...work.tasks]}>
        <NotGiven task="suivi" sub={props.sub}>
          {seller !== 'all' ? <Suivi key={seller} {...props} /> : <AllSuivi {...props} />}
        </NotGiven>
      </AgentView>
    </SellerScope>
  );
}

/**
 * « Livré », « Annulé », « Toutes les commandes » of an agency: the store's own Commandes screens (the same everywhere,
 * owner's choice, 24 Nov 2026), on the agency's orders — each agent his own, its chiefs all of them; one seller's, or
 * every seller's together.
 */
export function AgencyCommandes(props: PageProps) {
  const seller = useSeller();
  const work = useSellers();
  return (
    <SellerScope seller={seller}>
      <AgentView tasks={[...work.tasks]}>
        <NotGiven task="suivi" sub={props.sub}>
          <Commandes key={seller} {...props} sub={props.sub || 'tout'} />
        </NotGiven>
      </AgentView>
    </SellerScope>
  );
}

export function AgencySav(props: PageProps) {
  const { t } = useTranslation();
  const seller = useSeller();
  const work = useSellers();
  if (!work.loaded) return <Loading />;
  if (!work.tasks.has('sav')) return <Empty>{t('agency.alerts.pickSav')}</Empty>;
  return <SellerScope seller={seller}><AgentView tasks={['sav']}><Sav key={seller} {...props} sub={props.sub === 'stats' ? 'tickets' : props.sub} /></AgentView></SellerScope>;
}

/** Swap is done in one seller's store at a time: choose it at the top. (Réclamation shows every seller's since 30 Nov
 *  2026: AllSuivi.) */
function PickSeller({ what }: { what: string }) {
  const { t } = useTranslation();
  const w = useSellers();
  const c = useRpc('suivi.counts', {}, { refetchInterval: 60_000 }).data;
  const links = ['annules', 'swap'] as const;
  return (
    <>
      <StageBar
        flow={false}
        items={links.map((k) => ({ key: k, label: t(`suivi.tabs.${k}`), href: `#/suivi/${k}`, count: k === 'swap' ? undefined : c?.[k] }))}
        current={what}
      />
      <Empty>
      <p>{t('agency.work.pickSeller', { what: t(`suivi.tabs.${what}`) })}</p>
      {w.list.length === 1 && (
        <button type="button" className="btn primary" onClick={() => setSeller(w.list[0].id)}>
          <Icon name="store" /> {w.list[0].name}
        </button>
      )}
      </Empty>
    </>
  );
}

/** The seller chosen does not give this work to the agency (or no seller yet): say so, and offer all the sellers. */
function NotGiven({ task, sub, children }: { task: 'confirmation' | 'suivi'; sub?: string; children: ReactNode }) {
  const { t } = useTranslation();
  const w = useSellers();
  if (!w.loaded) return <PageSkeleton page={task} sub={sub} />;
  if (!w.list.length) return <Empty>{t('agency.home.noWhere')}</Empty>;
  if (w.tasks.has(task) || (task === 'suivi' && w.tasks.has('confirmation'))) return <>{children}</>;
  return (
    <Empty>
      <p>{w.one ? t(`agency.work.notGiven.${task}`, { seller: w.one.name }) : t(`agency.work.noneGives.${task}`)}</p>
      {w.one && (
        <button type="button" className="btn primary" onClick={() => setSeller('all')}>
          <Icon name="store" /> {t('agency.pick.all')}
        </button>
      )}
    </Empty>
  );
}

// ---------------------------------------------------------------- what a seller's « Toutes les boutiques » changes
/**
 * A seller's « Toutes les boutiques » (pages/boutiques/all.tsx) uses these lists too: its words, its filters, each
 * row's boutique. Missing: an agency's « Tous les vendeurs ».
 */
export interface AllScope {
  /** the column of the shop, and the chip saying « all of them » */
  label: string;
  chip: ReactNode;
  /** a row's shop */
  tag: (s: { id: number; name: string }) => ReactNode;
  /** the filters above the list, and what they add to its request */
  bar?: ReactNode;
  input?: Record<string, unknown>;
  /** Confirmation: its filters are in the list's « Filtres » instead (confirmation/index.tsx › CombinedConfirmation) */
  filters?: CombinedConfirmation['filters'];
  /** what the counts are asked (the boutiques kept) */
  counts?: Record<string, unknown>;
  /** a shop's name (« Commande suivante ») */
  nameOf?: (id: number) => string;
  /** Suivi: the tabs of the bar (default: the step of the agency's menu) */
  tabs?: string[];
}

// ---------------------------------------------------------------- Confirmation, every seller
type Sub = 'nouvelles' | 'attente' | 'confirmees';
const SUBS: Sub[] = ['nouvelles', 'attente', 'confirmees'];

export function AllConfirmation({ sub: raw, rest, scope }: PageProps & { scope?: AllScope }) {
  const { t } = useTranslation();
  const sub: Sub = SUBS.includes(raw as Sub) ? (raw as Sub) : 'nouvelles';
  const c = useRpc('confirmation.counts', (scope?.counts ?? {}) as never, { refetchInterval: 60_000 }).data;
  // « Statistiques » of the agency's chief and its chefs d'équipe: every seller together, each agent once, « Par
  // vendeur » (owner's choice, 28 Nov 2026: every view); the agents only have the list
  const view = useConfView();
  const stats = !scope && view !== 'agent';
  // « Statistiques » of the tab: the chart next to the gear (#/confirmation/<tab>/stats), never over the list (1 Dec 2026)
  const statsOpen = stats && rest?.[0] === 'stats';
  const chart = stats ? { on: statsOpen, href: statsOpen ? `#/confirmation/${sub}` : `#/confirmation/${sub}/stats`, label: t('confirmation.cview.stats') } : null;
  // « Réglages » of a chef d'équipe of the agency: his « Affectation de mon équipe », kept in the agency's space, the same
  // whatever seller is picked — so on « Tous les vendeurs » too (the owner, 10 Dec 2026: Moh's page there had no gear;
  // it showed only with one seller picked). Not on a store's « Toutes les boutiques » (scope): each boutique has its own.
  const { session } = useSession();
  // The agency's administrator too (11 Dec 2026): « Enregistrement des appels », his whole team's phones, is there.
  const cfg = !scope && (isChef(session) || !!session?.profile.agencyLead) && tabOn('confirmation', 'reglages') ? { key: 'reglages', label: t(menuTabName('confirmation', 'reglages')), href: '#/confirmation/reglages' } : null;
  const bar = SUBS.map((k) => ({ key: k, label: t(`confirmation.sub.${k}`), href: `#/confirmation/${k}`, count: c?.[k] }));
  if (raw === 'reglages' && cfg)
    return (
      <>
        <StageBar items={bar} current="reglages" end={cfg} chart={chart && { ...chart, on: false }} />
        <ConfSettings teamOnly />
      </>
    );
  const queue = (
    <Queue key={sub} sub={sub} focusId={null} combined={{
      agency: !scope, chip: scope?.chip ?? <span className="chip agx-all-chip"><Icon name="store" /> {t('agency.pick.allShort')}</span>,
      bar: scope?.bar, input: scope?.input, filters: scope?.filters, source: scope?.tag,
      next: (onClose) => <FocusAll onClose={onClose} scope={scope} />,
    }} />
  );
  return (
    <>
      <StageBar items={bar} current={sub} end={cfg} chart={chart} />
      {statsOpen ? (sub === 'confirmees' ? <ConfirmedStatsPage /> : <StatsSection sub={sub} shown onClose={() => (location.hash = `#/confirmation/${sub}`)} />) : queue}
    </>
  );
}

function FocusAll({ onClose, scope }: { onClose: () => void; scope?: AllScope }) {
  const { t } = useTranslation();
  const [cur, setCur] = useState<{ seller: number; id: number } | null>(null);
  const [done, setDone] = useState(false);
  const skip = useRef<{ s: number; id: number }[]>([]);
  const sellers = useRpcFor(null, 'agency.sellers', {}, { staleTime: 60_000, enabled: !scope });
  const next = async () => {
    try {
      if (cur) await rpc('confirmation.release', { id: cur.id }, cur.seller).catch(() => {});
      const r = (await rpc('orders.next', { skip: [], skipAll: skip.current.slice(-400), ...(scope?.input ?? {}) } as never, 'all')) as unknown as { id: number | null; seller: number | null };
      if (r.id && r.seller) {
        skip.current.push({ s: r.seller, id: r.id });
        setCur({ seller: r.seller, id: r.id });
        setDone(false);
      } else {
        setCur(null);
        setDone(true);
      }
    } catch (e: any) {
      toast(e?.message ?? t('common.error'), 'bad');
    }
  };
  // the first order at once
  const started = useRef(false);
  useEffect(() => {
    if (started.current) return;
    started.current = true;
    void next();
  }); // eslint-disable-line react-hooks/exhaustive-deps
  const name = (cur && scope?.nameOf?.(cur.seller)) || ((sellers.data ?? []).find((s) => s.id === cur?.seller)?.name ?? '');
  if (!cur)
    return (
      <div className="card">
        <div className="card-head">
          <h2>{t('confirmation.focus.title')}</h2>
          <button type="button" className="btn ghost" onClick={onClose}>
            {t('common.close')}
          </button>
        </div>
        <div className="empty-box">{done ? t('confirmation.focus.none') : t('common.loading')}</div>
      </div>
    );
  return (
    <SellerScope key={`${cur.seller}:${cur.id}`} seller={cur.seller}>
      <Focus initialId={cur.id} onClose={onClose} onNext={next} seller={name} allSellers />
    </SellerScope>
  );
}

// ---------------------------------------------------------------- Suivi, every seller
type Tab = 'enlivraison' | 'alertes' | 'alertes_new' | 'alertes_encours' | 'held' | 'swap' | 'traites' | 'reclamation' | 'livres' | 'annules';
const TABS: Tab[] = ['enlivraison', 'alertes', 'alertes_new', 'alertes_encours', 'held', 'swap', 'traites', 'reclamation', 'livres', 'annules'];
/** the step's links for the other steps of the agency's menu (En livraison · Livré · Annulé); Alertes has the row every
 *  user has (AlertRowBar: Nouvelles alertes · Alertes en cours · Commandes sauvées · Réclamation, the owner, 30 Nov 2026) */
const stepLinks = (tab: Tab): string[] => (isAlertRowTab(tab) || tab === 'alertes' ? [...ALERT_ROW] : [tab]);
export function AllSuivi({ sub, rest, scope }: PageProps & { scope?: AllScope }) {
  const { t } = useTranslation();
  const { has } = useSession();
  const work = useSellers(!scope);
  // « alertes-new » is « alertes_new » (the Deploy page's « Essayer » links carry dashes)
  const sub_ = sub?.replace(/-/g, '_');
  const asked: Tab = TABS.includes(sub_ as Tab) ? (sub_ as Tab) : 'enlivraison';
  // (a confirmation agent who may swap: Swap too, 1 Dec 2026)
  const tab: Tab = !has('suivi') && !['enlivraison', 'livres', 'annules', ...(has('confirmation') ? ['swap'] : [])].includes(asked) ? 'enlivraison' : asked;
  const c = useRpc('suivi.counts', (scope?.counts ?? {}) as never, { refetchInterval: 60_000 }).data;
  const statsActive = sub === 'stats';
  const deliveryTab = tab === 'enlivraison';
  const stats = useRpc('suivi.statsOn', (scope?.counts ?? {}) as never, { enabled: deliveryTab, retry: false, staleTime: 300000 }).data?.on;
  const alertStep = !statsActive && (isAlertRowTab(tab) || tab === 'alertes');
  // each tab's own statistics, every seller (or every boutique) together: the chart next to the row (1 Dec 2026)
  const rowTab = tab === 'alertes' ? 'alertes_new' : tab;
  // (« Bloqué » has no statistics of its own)
  const tabStats = alertStep && rest?.[0] === 'stats' && isAlertRowTab(rowTab) && rowTab !== 'held';
  const tabChart = alertStep && isAlertRowTab(rowTab) && rowTab !== 'held' && (
    <span className="bjm-end">
      <a className={`bjm-p bjm-ico${tabStats ? ' on' : ''}`} href={tabStats ? `#/suivi/${rowTab}` : `#/suivi/${rowTab}/stats`} aria-label={t('suivi.tabs.stats')} title={t('suivi.tabs.stats')} aria-current={tabStats ? 'page' : undefined}>
        <Icon name="chart" />
      </a>
    </span>
  );
  if (tabStats)
    return (
      <>
        {scope?.tabs && <StageBar flow={false} items={scope.tabs.map((k) => ({ key: k, label: t(`suivi.tabs.${k}`), href: `#/suivi/${k}`, count: (c as Record<string, number> | undefined)?.[k] }))} current="alertes" />}
        <AlertRowBar tab={rowTab} counts={c} statsOn end={tabChart} />
        <SuiviTabStats key={rowTab} tab={rowTab as StatsTab} scope={scope?.counts} />
      </>
    );
  return (
    <>
      {alertStep ? (
        // the alerts' row of every user (one seller, every seller, a store, « Toutes les boutiques »)
        <>
          {scope?.tabs && <StageBar flow={false} items={scope.tabs.map((k) => ({ key: k, label: t(`suivi.tabs.${k}`), href: `#/suivi/${k}`, count: (c as Record<string, number> | undefined)?.[k] }))} current="alertes" />}
          <AlertRowBar tab={rowTab} counts={c} end={tabChart} />
        </>
      ) : (
        <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
          <div style={{ flex: 1, minWidth: 0 }}>
            <StageBar flow={false} items={(scope?.tabs ?? stepLinks(tab)).map((k) => ({ key: k, label: t(`suivi.tabs.${k}`), href: `#/suivi/${k}`, count: k === 'swap' ? undefined : (c as Record<string, number> | undefined)?.[k] }))} current={statsActive ? 'stats' : tab} />
          </div>
          {deliveryTab && stats && <a className={`btn small${statsActive ? ' primary' : ''}`} href="#/suivi/stats" title={t('suivi.tabs.stats')} aria-label={t('suivi.tabs.stats')} aria-current={statsActive ? 'page' : undefined}><Icon name="chart" /></a>}
        </div>
      )}
      {statsActive ? <DeliveryStats scope={scope?.counts} /> : tab === 'reclamation' ? (
        // every seller's réclamations in one list, each with its seller (the owner, 30 Nov 2026)
        <Reclamation />
      ) : tab === 'annules' ? (
        // « Annulé » is the same screen everywhere (owner's choice, 24 Nov 2026), on its returns
        <DoneScreen sub="annulees" start="back" showLastCall />
      ) : !scope && (tab === 'alertes' || tab === 'alertes_new' || tab === 'alertes_encours' || tab === 'swap' || tab === 'held') ? (
        // the alerts in a store's « Clair » design (owner's choice, 27 Nov 2026): every seller in one list, « Alerte
        // suivante » takes the most urgent alert of any seller the agency follows; Swap too (1 Dec 2026: it goes to ZR);
        // Bloqué too (2 Dec 2026)
        <ClairList key={tab} tab={tab === 'alertes_encours' || tab === 'swap' || tab === 'held' ? tab : 'alertes_new'} allSellers={{ canWork: (id) => !!work.list.find((s) => s.id === id)?.tasks.includes('suivi') }} />
      ) : (
        <SuiviList key={tab} tab={tab} combined={{
          input: scope?.input, bar: scope?.bar,
          chip: scope?.chip ?? <span className="chip agx-all-chip"><Icon name="store" /> {t('agency.pick.allShort')}</span>,
          canWork: scope ? undefined : (id) => !!work.list.find((s) => s.id === id)?.tasks.includes('suivi'),
        }} />
      )}
    </>
  );
}
