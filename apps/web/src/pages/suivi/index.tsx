import { MENU_TABS, type Order, WILAYAS } from '@pilotix/shared';
import { useQueryClient } from '@tanstack/react-query';
import { lazy, ReactNode, Suspense, useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { rpc } from '../../lib/backend';
import { when, wilayaName, syncProblems } from '../../lib/format';
import { openOrder } from '../../lib/modals';
import { useAction, useRpc, useRpcFor } from '../../lib/query';
import { isChef, managesAgents, useSession } from '../../lib/session';
import { SellerScope, useScope } from '../../lib/seller';
import { AgencyChip, Empty, ErrorBox, Icon, Pager, RemovableChip, StatusBadge } from '../../ui/kit';
import { PageSkeleton, Skeleton } from '../../ui/Skeleton';
import { useAgentName } from '../../lib/agentName';
import { Modal } from '../../ui/modal';
import { toast } from '../../ui/toast';
import type { PageProps } from '../registry';
import { LastCallCell } from '../../ui/LastCallCell';
import { ConfirmModal, productsText } from './common';
import { namesOf, variantsOf, trackOf } from '../../lib/items';
import { NewClaimModal } from './Claims';
import { Reclamation } from './Reclamation';
import { SwapModal, SwapResult, SwapSheetModal } from './Swap';
import { SwapInZr } from './SwapZrSpace';
import './suivi.css';
import { DeliveryStats } from './DeliveryStats';
import { SuiviTabStats, type StatsTab } from './TabStats';
import { colDrag, ColumnMenu, DensitySwitch, useDensity, useResizable, useTableColumns } from '../../ui/ColumnMenu';
import { TabletColsButton, useTabletCols } from '../../ui/tabletCols';
import { AttemptMessageLock, type OpenedMessage } from '../confirmation/AttemptMessage';
import { HistoryButton, PhoneCell } from '../confirmation/History';
import { RotateChip } from '../confirmation/Countdown';
import { store } from '../../lib/store';
import { CopyCode } from '../../ui/CopyCode';
import { useIsPhone } from '../../lib/useMedia';
import { useViewMode, ViewSwitch } from '../../ui/ViewSwitch';
import { CourierRead } from './CourierRead';
import { Reorder } from './Reorder';
import { AlertClock, AlertTries, CancelSheet, ClaimAnswer, ClockChip, TriesChip, ParcelAction, ParcelCards, ParcelPage, MotifChip, SavedChip, SavedTag, type PClaim, type PSaved } from './PhoneSuivi';
import { Traiter } from './Traiter';
import { SuiviSettings } from './Settings';
import { StuckChips, StuckDialog, type StuckInfo } from './Stuck';
import { ScoreChip } from '../../ui/clientScore';
import { AgentFilter, agencyPick, ClearFilters, CompanyFilter, DateFilters, dayIso, LivreurFilter, ProductFilter, useFilterOptions, WilayaFilter } from '../../ui/filters';
import { useDebounced } from '../depot/OrderList';
import type { In } from '../../lib/backend';
import { AllFields, type AllF, allScope, NO_ALLF, useAllMode, type useAllOptions } from '../../layout/AllBoutiques';
import { DemoCourier } from './DemoCourier';
import { rightOn, tabOn } from '../../lib/rights';
import { AssignSwitch, type Assign } from '../../ui/AssignSwitch';
import { DoneScreen } from '../orders';
import { AlertPanel, ClairCards, ClairCounters, ClairTable, clairKey, GiveBar, HistorySheet, isClairTab, RappelSheet, StatusMenu, type ClairHandlers, type ClairPick, type ClairTab, type ClairX, type StatusKey } from './Clair';
import { assignPicks, type AssignTo } from '../../ui/assignOptions';
import { PickBar, PickToggle } from '../confirmation/PhoneList';
import { FaultSheet } from '../faults/FaultSheet';
import { DateFilter } from '../../ui/DateRange';

const LIST_TABS = ['enlivraison', 'alertes', 'alertes_new', 'alertes_encours', 'erreurs', 'resolus', 'traites', 'bloques', 'livres', 'annules', 'swap', 'held'] as const;
/** the alert lists: all of them, the new ones (nobody acted yet), the ones in progress */
/** in a confirmation agency's space (its agents, its chief) */
const useInAgency = () => {
  const s = useSession().session;
  return s?.shop?.kind === 'agency' || !!s?.profile.agencyId;
};
const isAlertTab = (tab: string) => tab === 'alertes' || tab === 'alertes_new' || tab === 'alertes_encours' || tab === 'erreurs';
/**
 * The Suivi row, the same for everyone (the owner, 30 Nov 2026: « follow the agency view… apply it to all users »):
 * Nouvelles alertes › Alertes en cours › Commandes sauvées › Réclamation — a store, an agency (one seller or « Tous les
 * vendeurs ») and « Toutes les boutiques ». Only the numbers change: each one his own parcels, a manager his team's.
 * (Erreurs, Résolu and Annulés left it: the problems are with the alerts, a parcel cancelled is in Terminé › Annulé where
 * its Swap is.)
 */
// « Swap » (the owner, 1 Dec 2026: « in suivi we should add swap in all users' views where they can swap »); « Bloqué »
// (2 Dec 2026: « this in alert should go to new tab named blocked »)
export const ALERT_ROW = ['alertes_new', 'alertes_encours', 'held', 'swap', 'traites', 'reclamation'] as const;
export type AlertRowTab = (typeof ALERT_ROW)[number];
export const isAlertRowTab = (tab: string): tab is AlertRowTab => (ALERT_ROW as readonly string[]).includes(tab);
/** each tab's name and number, the same everywhere */
export const alertRowKey = (k: AlertRowTab) => (k === 'traites' ? 'suivi.tabs.traitesAlert' : `suivi.tabs.${k}`);
export const alertRowCount = (c: object | null | undefined, k: AlertRowTab) => {
  const n = c as Record<string, unknown> | null | undefined;
  return Number((k === 'reclamation' ? n?.claims : n?.[k]) ?? 0);
};
/** the menu « Suivi »'s row: its tabs, and the old addresses that open one of them */
const inAlertBar = (tab: string) => isAlertTab(tab) || isAlertRowTab(tab) || ['resolus', 'annules', 'swap'].includes(tab);
type ListTab = (typeof LIST_TABS)[number];
type Sub = ListTab | 'reclamation' | 'messages';
/** the tabs that show orders (« Messages » shows the journal) */
type ListSub = Exclude<Sub, 'messages'>;
// The bar is drawn by hand (Alertes and its parts, an agency's steps), but its tabs are the menu's (MENU_TABS.suivi,
// packages/shared/src/menu.ts, shared with Utilisateurs › Rôles): a tab added on one side only stops the build here.
type MenuSuivi = (typeof MENU_TABS.suivi)[number];
// (« Bloqué », 'held', is a part of Alertes like Nouvelles / En cours: the same right, menu.ts › tabAlias.)
const sameTabs: [Exclude<MenuSuivi, Sub | 'reglages' | 'stats'>, Exclude<Sub, MenuSuivi | 'alertes_new' | 'alertes_encours' | 'erreurs' | 'resolus' | 'held'>] extends [never, never] ? true : false = true;
void sameTabs;

/** « Suivi »: this boutique's, or every boutique's with « Toutes les boutiques ». */
export function Suivi(p: PageProps) {
  const all = useAllMode();
  if (!all.on) return <SuiviOne {...p} />;
  return (
    <Suspense fallback={<PageSkeleton page="suivi" />}>
      <AllSuiviPage {...p} />
    </Suspense>
  );
}
/** An old address that now lives elsewhere: replaced at once (the back button does not return to it). */
function GoTo({ href }: { href: string }) {
  useEffect(() => location.replace(href), [href]);
  return null;
}
const AllSuiviPage = lazy(() => import('../boutiques/all').then((m) => ({ default: m.BoutiquesSuivi })));

function SuiviOne({ sub: asked0, rest }: PageProps) {
  // « alertes-encours » is « alertes_encours » (the Deploy page's « Essayer » links carry dashes, never « _ »)
  const sub = asked0?.replace(/-/g, '_');
  const agency = useInAgency();
  const { has } = useSession();
  if (sub === 'stats') return <><SuiviBar tab="enlivraison" statsActive /><DeliveryStats /></>;
  // « Messages » left Suivi (the owner, 25 Nov 2026): it is Pilot Automations › Messages; the old address opens it
  if (sub === 'messages' && !agency) return <GoTo href="#/notify/messages" />;
  // « Réglages »: every setting of Suivi (a store's own; an agency has its own settings page)
  if (sub === 'reglages' && !agency && tabOn('suivi', 'reglages'))
    return (
      <>
        <SuiviBar tab="alertes_new" cfgOn />
        <SuiviSettings />
      </>
    );
  // the claims with couriers and the swaps: the store's suivi agents and the agencies (on their own orders)
  const tabs: readonly string[] = (!has('suivi') && !has('confirmation') ? LIST_TABS.filter((k) => k !== 'swap') : [...LIST_TABS, 'reclamation']).filter((k) => tabOn('suivi', k));
  const asked: ListSub = tabs.includes(sub ?? '') ? (sub as ListSub) : 'enlivraison';
  // an agency's confirmation agent (no suivi): En livraison, Livré, Annulé — to watch its orders move (no alert, claim, swap)
  const tab0: ListSub = agency && !has('suivi') && !['enlivraison', 'livres', 'annules', 'alertes', 'alertes_new', 'alertes_encours', 'erreurs', 'resolus', 'swap', 'held', 'reclamation'].includes(asked) ? 'enlivraison' : asked;
  // The old addresses (the owner, 30 Nov 2026: one row for everyone, the agency's): « Alertes » and « Erreurs » (the
  // problems are with the alerts now) open Nouvelles alertes, « Résolu » Commandes sauvées; a store's « Bloqués » En
  // livraison. Its « Annulés » left Suivi: Terminé › Annulé holds them (nothing to do with a parcel coming back).
  const OLD: Partial<Record<ListSub, ListSub>> = { alertes: 'alertes_new', erreurs: 'alertes_new', resolus: 'traites', ...(agency ? {} : { bloques: 'enlivraison' as const }) };
  // (Swap is Suivi's again since 1 Dec 2026: the parcels ZR can still swap, in the alerts' row)
  if (!agency && tab0 === 'annules') return <GoTo href="#/commandes/annulees" />;
  const tab: ListSub = OLD[tab0] ?? tab0;
  // each tab's own « Statistiques » (#/suivi/<tab>/stats), the chart next to the gear (the owner, 1 Dec 2026)
  // (« Bloqué » has no statistics of its own: its réclamations are counted in Réclamation's)
  if (rest?.[0] === 'stats' && isAlertRowTab(tab) && tab !== 'held')
    return (
      <>
        <SuiviBar tab={tab} statsTab />
        <SuiviTabStats key={tab} tab={tab as StatsTab} />
      </>
    );
  return (
    <>
      <SuiviBar tab={tab} />
      {tab === 'reclamation' ? (
        <Reclamation />
      ) : tab === 'annules' ? (
        // an agency: « Annulé » is the same screen as everywhere (owner's choice, 24 Nov 2026), on its returns
        <DoneScreen sub="annulees" start="back" showLastCall />
      ) : (
        isClairTab(tab) ? (
          <>
            <ClairList key={tab} tab={tab} />
          </>
        ) : (!agency && tab === 'enlivraison') || isAlertRowTab(tab) ? (
          // the menu « En livraison »: one list of every parcel on the road, no Suivi tab or counter over it (the owner,
          // 25 Nov 2026); its title, « Actualiser » and one sentence are in the list's own head. « Alertes traitées »: the
          // list alone under the row, as the agency's (30 Nov 2026)
          <List key={tab} tab={tab} />
        ) : (
          <>
            <Head tab={tab} />
            <List key={tab} tab={tab} />
          </>
        )
      )}
    </>
  );
}

/** A phone shows a few tabs of a row at a time: the current one is brought into view (before the gear at the end). */
function useActiveInView(bar: { current: HTMLElement | null }, deps: unknown[]) {
  useEffect(() => {
    const el = bar.current;
    const on = el?.querySelector<HTMLElement>('.bjm-p.on');
    if (!el || !on || el.scrollWidth <= el.clientWidth + 1) return;
    const r = el.getBoundingClientRect();
    const b = on.getBoundingClientRect();
    // the gear « Réglages » stays at the end, over the steps: the step must show before it
    const gear = el.querySelector<HTMLElement>('.bjm-cfg');
    const right = r.right - (gear ? gear.getBoundingClientRect().width : 0) - 8;
    if (b.left >= r.left + 8 && b.right <= right) return;
    el.scrollBy({ left: b.left + b.width / 2 - (r.left + (right - r.left) / 2) });
    // again once the counts are in: they widen the steps
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, deps);
}

/**
 * The alerts' row (ALERT_ROW: Nouvelles alertes · Alertes en cours · Commandes sauvées · Réclamation), drawn the same
 * everywhere (the owner, 30 Nov 2026): a store, an agency with one seller or « Tous les vendeurs », « Toutes les
 * boutiques ». `counts`: suivi.counts of what this screen shows; `end`: a store's gear « Réglages » (who may change them).
 */
export function AlertRowBar({ tab, counts, end, statsOn = false }: { tab: string; counts: object | null | undefined; end?: ReactNode; /** this tab's statistics are shown */ statsOn?: boolean }) {
  const { t } = useTranslation();
  const { has } = useSession();
  const bar = useRef<HTMLElement>(null);
  useActiveInView(bar, [tab, counts]);
  return (
    <nav ref={bar} className="bjm-bar flow" aria-label={t('suivi.tabs.alertes')} data-g="suivi-alertes">
      {ALERT_ROW.map((k) =>
        // (a tab taken from the role in Utilisateurs › Rôles is not drawn; the réclamations: suivi and confirmation; Swap:
        // who may swap, Utilisateurs › Rôles « Swap »)
        !tabOn('suivi', k) || (k === 'reclamation' && !has('suivi', 'confirmation')) || (k === 'swap' && !(has('suivi', 'confirmation') && rightOn('act:suivi.swap'))) ? null : (
          <a key={k} className={`bjm-p ${tab === k ? 'on' : ''} ${k === 'reclamation' ? 'x' : ''}`} href={`#/suivi/${k}${statsOn ? '/stats' : ''}`} data-k={k} aria-current={tab === k ? 'page' : undefined}>
            <span className="bjm-l">{t(alertRowKey(k))}</span>
            <b className="bjm-n ltr">{alertRowCount(counts, k)}</b>
          </a>
        ),
      )}
      {end}
    </nav>
  );
}

/** The menu « Suivi »'s row (AlertRowBar), the same in a store and in an agency; an agency's other steps (En livraison,
 *  Annulé), the menu « En livraison »'s statistics. */
function SuiviBar({ tab, cfgOn = false, statsActive = false, statsTab = false }: { tab: Sub; cfgOn?: boolean; statsActive?: boolean; /** the alerts' row: this tab's statistics shown */ statsTab?: boolean }) {
  const { t } = useTranslation();
  const agency = useInAgency();
  const { has, session } = useSession();
  // the gear only for who has something to change there (not a page that says « nothing for your role »): an
  // administrator, or a person allowed to share the alerts (« Affectation »); a store's, not an agency's
  const cfg = !agency && tabOn('suivi', 'reglages') && (!!session?.isAdmin || !!session?.profile.canAffect);
  const c = useRpc('suivi.counts', {}, { refetchInterval: 60_000 }).data;
  const deliveryTab = tab === 'enlivraison' || tab === 'bloques';
  const stats = useRpc('suivi.statsOn', {}, { enabled: deliveryTab && tabOn('suivi', 'stats'), retry: false, staleTime: 300000 }).data?.on;
  const chart = stats && <a className={`bjm-p bjm-ico${statsActive ? ' on' : ''}`} href="#/suivi/stats" aria-label={t('suivi.tabs.stats')} title={t('suivi.tabs.stats')} aria-current={statsActive?'page':undefined}><Icon name="chart"/></a>;
  const bar = useRef<HTMLElement>(null);
  useActiveInView(bar, [tab, c]);
  const active = (k: Sub) => !cfgOn && !statsActive && tab === k;
  // (a tab taken from the role in Utilisateurs › Rôles is not drawn)
  const item = (k: Sub, count?: number, x = false) => !tabOn('suivi', k) ? null : (
    <a key={k} className={`bjm-p ${active(k) ? 'on' : ''} ${x ? 'x' : ''}`} href={`#/suivi/${k}`} data-k={k} aria-current={active(k) ? 'page' : undefined}>
      <span className="bjm-l">{t(`suivi.tabs.${k}`)}</span>
      {count !== undefined && <b className="bjm-n ltr">{count}</b>}
    </a>
  );
  // a confirmation agency: the tabs of the step chosen in its menu (En livraison · Alertes · Livré · Annulé)
  const step = !agency ? null : ['alertes', 'alertes_new', 'alertes_encours', 'erreurs', 'swap', 'resolus', 'traites', 'reclamation'].includes(tab) ? 'alert' : tab === 'bloques' || tab === 'enlivraison' ? 'road' : tab;
  const gear = cfg && (
    <a className={`bjm-p bjm-cfg ${cfgOn ? 'on' : ''}`} href="#/suivi/reglages" aria-label={t('suivi.tabs.reglages')} title={t('suivi.tabs.reglages')} aria-current={cfgOn ? 'page' : undefined}>
      <Icon name="settings" />
      <span className="bjm-l">{t('suivi.tabs.reglages')}</span>
    </a>
  );
  // The owner (25 Nov 2026): the menu's « Suivi » shows only the alerts and the réclamations; the menu's « En livraison »
  // everything about the delivery. One row each, never mixed. Since 30 Nov 2026 its row is the agency's (ALERT_ROW), for
  // everyone. (« Messages » is Pilot Automations › Messages: its address still opens.)
  if (step === 'alert' || (!agency && (inAlertBar(tab) || cfgOn)))
    // « Réglages »: apart at the end, with a gear (Utilisateurs › Rôles: the owners and the agent managers by default)
  {
    // « Statistiques » of the tab shown, a chart pinned with the gear at the end (the owner, 1 Dec 2026: « statistique
    // beside paramètre… all the tab should be there to be pressed »)
    const st = isAlertRowTab(tab) && tab !== 'held' && !cfgOn ? tab : null;
    const tabChart = st && (
      <a className={`bjm-p bjm-ico${statsTab ? ' on' : ''}`} href={statsTab ? `#/suivi/${st}` : `#/suivi/${st}/stats`} aria-label={t('suivi.tabs.stats')} title={t('suivi.tabs.stats')} aria-current={statsTab ? 'page' : undefined}>
        <Icon name="chart" />
      </a>
    );
    return <AlertRowBar tab={cfgOn || statsActive ? '' : tab} statsOn={statsTab} counts={c} end={(tabChart || gear) && <span className="bjm-end">{tabChart}{gear}</span>} />;
  }
  if (agency)
    return (
      <nav ref={bar} className="bjm-bar flow" aria-label="Étapes" data-g="suivi">
        {step === 'road' ? (
          <>
            {item('enlivraison', c?.enlivraison ?? 0)}
            {has('suivi') && <span className="bjm-sep" aria-hidden="true" />}
            {has('suivi') && item('bloques', c?.bloquesTodo ?? 0, true)}
          </>
        ) : step === 'annules' ? (
          item('annules', c?.annules ?? 0)
        ) : (
          item(tab, c?.livres ?? 0)
        )}
        {deliveryTab && chart && <span className="bjm-end">{chart}</span>}
      </nav>
    );
  if (deliveryTab && (chart || statsActive))
    return (
      <nav ref={bar} className="bjm-bar flow" aria-label={t('suivi.tabs.enlivraison')} data-g="suivi-livraison">
        {item('enlivraison')}
        {chart && <span className="bjm-end">{chart}</span>}
      </nav>
    );
  return null;
}

/** « Actualiser »: asks the delivery companies for their news (the demo simulates them). */
function SyncButton() {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const [busy, setBusy] = useState(false);
  const sync = async () => {
    setBusy(true);
    try {
      // built by the delivery feature; the demo simulates the couriers
      const r = (await (rpc as unknown as (n: string, i: unknown) => Promise<any>)('delivery.sync', {})) ?? {};
      toast(t('suivi.syncDone', { checked: r.checked ?? 0, changed: r.changed ?? 0 }), 'ok');
      const problems = syncProblems(r);
      if (problems.length) toast(t('suivi.syncProblems', { count: problems.length, list: problems.slice(0, 4).join(' · ') }), 'bad');
      qc.invalidateQueries();
    } catch (e: any) {
      toast(t('suivi.syncFail', { msg: e?.message ?? '' }), 'bad');
    } finally {
      setBusy(false);
    }
  };
  return (
    <button className="btn sv-sync" onClick={sync} disabled={busy}>
      <Icon name="refresh" /> {t('suivi.sync')}
    </button>
  );
}

function Head({ tab }: { tab: ListTab }) {
  const { t } = useTranslation();
  const agency = useInAgency();
  const { has } = useSession();
  const c = useRpc('suivi.counts', {}).data;
  const kpis: [ListTab, 'warn' | ''][] = [
    ['enlivraison', ''],
    ['alertes', c?.alertes ? 'warn' : ''],
    ['traites', ''],
    ['bloques', c?.bloquesTodo ? 'warn' : ''],
    ['livres', ''],
    ['annules', ''],
  ];
  return (
    <div className="card">
      <div className="card-head">
        <h2>{t('suivi.title')}</h2>
        {!agency && has('suivi') && <SyncButton />}
      </div>
      <div className="kpis bjsv-kpis">
        {kpis.map(([k, tone]) => (
          <a key={k} className={`kpi${k === tab ? ' bjsv-on' : ''}${tone ? ` t-${tone}` : ''}`} href={`#/suivi/${k}`}>
            <span className="l">{t(`suivi.tabs.${k}`)}</span>
            <span className="v ltr">{c ? (k === 'bloques' ? c.bloquesTodo : c[k]) : '—'}</span>
            <span className="s">{t(`suivi.kpiSub.${k}`)}</span>
          </a>
        ))}
      </div>
      {!!c?.lateCall && (
        <a className="sv-late" href="#/suivi/alertes">
          <Icon name="alert" /> {t('suivi.clock.lateCount', { count: c.lateCall })}
        </a>
      )}
      <p className="muted small">{t(agency && tab === 'enlivraison' ? 'suivi.help.enlivraisonAgency' : `suivi.help.${tab}`)}</p>
    </div>
  );
}

type Extra = { rotateAt?: number | null; stuck?: StuckInfo | null; motif?: { outcome: 'resolved' | 'lost'; label: string } | null; clock?: AlertClock | null; tries?: AlertTries | null; companyKind: string | null; livreurPhone: string | null; alertReason: string | null; claim: PClaim | null } & PSaved;

/** What the courier or the livreur said: the alert note while in alert, else the courier's own status. */
const reasonOf = (o: Order, x?: Extra) => (o.followStatus === 'alert' ? x?.alertReason || o.extStatus : o.extStatus);

/** Suivi columns. Keys shared with Confirmation, so one saved preset works in both. */
type SCol = 'order' | 'name' | 'phone' | 'wilaya' | 'product' | 'variant' | 'tracking' | 'follow' | 'agent' | 'fagent' | 'since' | 'passed' | 'status';
const SCOLS: SCol[] = ['order', 'name', 'phone', 'wilaya', 'product', 'variant', 'tracking', 'follow', 'agent', 'fagent', 'since', 'passed', 'status'];
const SDEFAULT: SCol[] = ['order', 'name', 'phone', 'wilaya', 'product', 'variant', 'follow', 'agent', 'fagent', 'since', 'passed', 'status'];
const SKEY = 'suivi-cols';
/** The columns a suivi agent works with, most useful first (a tablet shows the first 6 the table has). */
const SUIVI_USEFUL: SCol[] = ['name', 'phone', 'follow', 'since', 'wilaya', 'status', 'product', 'order'];

export type ParcelRow = Order & { seller?: { id: number; name: string }; extra?: Extra | null };
export const parcelKey = (o: ParcelRow) => `${o.seller?.id ?? 0}:${o.id}`;
const extraOf = (o: ParcelRow, extra: Record<number, Extra>) => o.seller ? o.extra ?? undefined : extra[o.id];
function ParcelScope({ order, children, ambient = true }: { order: ParcelRow; children: ReactNode; ambient?: boolean }) {
  return order.seller ? <SellerScope seller={order.seller.id} ambient={ambient}>{children}</SellerScope> : <>{children}</>;
}
/** The alert taken with « Alerte suivante » in « Tous les vendeurs »: it talks to its own seller. */
function FocusScope({ seller, children }: { seller?: number; children: ReactNode }) {
  return seller ? <SellerScope seller={seller}>{children}</SellerScope> : <>{children}</>;
}

/** The table shared by every Suivi list, with the column menu and the shared presets. */
export function ParcelTable({ rows, actions, empty, extra = {} }: { rows: ParcelRow[]; actions?: (o: ParcelRow) => ReactNode; empty: string; extra?: Record<number, Extra> }) {
  const { t } = useTranslation();
  // the seller sees his agency on its orders, never its agents
  const who = useAgentName();
  const { has } = useSession();
  const qc = useQueryClient();
  const unFollow = useAction('suivi.unassign', { success: (o) => t('suivi.agentRemoved', { ref: o.ref }) });
  // columns saved with the account; a chosen preset is used by every list until the columns are changed by hand
  const tc = useTableColumns<SCol>('suivi', SCOLS, { defaults: SDEFAULT, legacy: () => ({ cols: store.json<SCol[] | null>(SKEY, null), order: store.json<SCol[] | null>('suivi-order', null) }) });
  const visible = tc.visible;
  const [menu, setMenu] = useState(false);
  const label: Record<SCol, string> = {
    order: t('suivi.col.order'), name: t('suivi.col.client'), phone: t('suivi.col.phone'), wilaya: t('suivi.col.wilaya'), product: t('suivi.col.products'), variant: t('suivi.col.variant'),
    tracking: t('suivi.col.tracking'), follow: t('suivi.col.delivery'), agent: t('suivi.col.agent'), fagent: t('suivi.col.fagent'), since: t('confirmation.col.time'), passed: t('confirmation.col.passed'), status: t('suivi.col.status'),
  };
  const { order, setOrder } = tc;
  // on a tablet: the 6 columns a suivi agent works with, « +N colonnes » shows the others (ui/tabletCols)
  const tcols = useTabletCols(order.filter((k) => visible.has(k)), (k) => k, SUIVI_USEFUL);
  const cols = tcols.cols;
  const drag = colDrag(order, setOrder);
  // column widths: each user's own
  const wkeys: string[] = [...cols, ...(actions ? ['_act'] : [])];
  const [dens, setDens] = useDensity();
  const rs = useResizable(tc.widths, tc.setWidths, t('common.resizeCol'), wkeys, dens);
  const cell = (o: ParcelRow, k: SCol): ReactNode => {
    switch (k) {
      case 'order':
        return (
          <>
            <b className="ltr">{o.ref}</b>
            <small>{when(o.createdAt)}</small>
            {o.seller && <small>{o.seller.name}</small>}
          </>
        );
      case 'name':
        return (
          <>
            {o.customerName}
            {o.clientScore && <ScoreChip s={o.clientScore} short />}
          </>
        );
      case 'phone':
        return <PhoneCell order={o} />;
      case 'wilaya':
        return (
          <>
            {wilayaName(o.wilayaId)}
            <small>{o.commune}</small>
          </>
        );
      case 'product':
        return <div className="px-clamp">{namesOf(o.items)}</div>;
      case 'variant':
        return <div className="px-clamp">{variantsOf(o.items)}</div>;
      case 'tracking':
        return <CopyCode code={trackOf(o)} />;
      case 'follow':
        return (
          <>
            {o.companyName || o.livreurName || '—'}
            <small>
              {trackOf(o) && <CopyCode code={trackOf(o)} />}
              {reasonOf(o, extraOf(o, extra)) ? ` · ${reasonOf(o, extraOf(o, extra))}` : ''}
            </small>
          </>
        );
      case 'agent':
        return who.confAgency(o) ? <AgencyChip name={who.confAgency(o)!} /> : <RemovableChip name={o.agentName} />;
      case 'fagent':
        if (who.storeSide && o.followAgencyId) return <AgencyChip name={who.follow(o)!} />;
        return <RemovableChip name={o.followAgentName} removeLabel={t('suivi.removeAgent')} disabled={unFollow.isPending} onRemove={has('suivi') ? () => {
          if (o.seller) void rpc('suivi.unassign', { id: o.id }, o.seller.id).then(() => qc.invalidateQueries(), (e) => toast(e.message, 'bad'));
          else unFollow.mutate({ id: o.id });
        } : undefined} />;
      case 'since': {
        return (
          <>
            <LastCallCell at={o.lastRecordedCallAt} />
            {extraOf(o, extra)?.clock && <ClockChip c={extraOf(o, extra)!.clock} />}
            {extraOf(o, extra)?.tries && <TriesChip tr={extraOf(o, extra)!.tries} />}
            {o.followStatus === 'alert' && <RotateChip at={extraOf(o, extra)?.rotateAt} />}
            {extraOf(o, extra)?.stuck && <StuckChips s={extraOf(o, extra)!.stuck} />}
          </>
        );
      }
      case 'passed':
        return (
          <HistoryButton orderId={o.id} refLabel={o.ref} className="px-histcell" title={t('confirmation.hist.open', { ref: o.ref })} label={t('confirmation.hist.open', { ref: o.ref })}>
            <Icon name="history" />
            <span className="muted">{t('confirmation.hist.see')}</span>
          </HistoryButton>
        );
      case 'status':
        return (
          <>
            <StatusBadge kind="follow" status={o.followStatus} sub={o.subStatus} />
            <SavedTag x={extraOf(o, extra)} />
            {extraOf(o, extra)?.motif && <MotifChip m={extraOf(o, extra)!.motif} />}
            <ClaimAnswer o={o} c={extraOf(o, extra)?.claim} />
            <SavedChip x={extraOf(o, extra)} />
          </>
        );
    }
  };
  return (
    <>
      <div className="px-scols">
        <DensitySwitch value={dens} onChange={setDens} />
        <ColumnMenu
          order={order}
          onOrder={setOrder}
          cols={SCOLS.map((k) => ({ k, label: label[k] }))}
          visible={visible}
          onChange={tc.setVisible}
          onReset={tc.reset}
          presetId={tc.presetId}
          teamId={tc.teamId}
          presetShows={tc.presetShows}
          onPreset={tc.applyPreset}
          widthsSet={Object.keys(tc.widths).length > 0}
          onResetWidths={tc.resetWidths}
          open={menu}
          onToggle={() => setMenu((v) => !v)}
        />
        <TabletColsButton more={tcols.more} all={tcols.all} toggle={tcols.toggle} />
      </div>
      {!rows.length ? (
        <Empty>{empty}</Empty>
      ) : (
        <div className={`tbl-wrap px-d-${dens}`} ref={rs.wrapRef}>
          <table className={`tbl${rs.fixed ? ' px-fixed' : ''}`} style={rs.tableStyle()}>
            {rs.cols()}
            <thead>
              <tr>
                {cols.map((k) => (
                  <th key={k} {...drag(k)} title={t('common.dragCol')} className={`px-drag px-c-${k} ${k === 'product' ? 'wide' : k === 'since' ? 'num' : ''}`}>
                    {label[k]}
                    {rs.handle(k)}
                  </th>
                ))}
                {actions && <th data-col="_act" />}
              </tr>
            </thead>
            <tbody>
              {rows.map((o) => (
                <ParcelScope key={parcelKey(o)} order={o} ambient={false}><tr className="clickable" onClick={() => openOrder(o.id, o.seller?.id)}>
                  {cols.map((k) => (
                    <td key={k} data-l={label[k]} className={`px-c-${k}${k === 'product' ? ' wide px-cw' : k === 'since' ? ' num' : ''}`}>
                      {cell(o, k)}
                    </td>
                  ))}
                  {actions && (
                    <td data-l="" onClick={(e) => e.stopPropagation()}>
                      {actions(o)}
                    </td>
                  )}
                </tr></ParcelScope>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </>
  );
}

type Dialog =
  | { kind: 'treat'; o: ParcelRow }
  | { kind: 'cancel'; o: Order }
  | { kind: 'swap'; o: ParcelRow }
  | { kind: 'claim'; o: ParcelRow; toLivreur: boolean }
  | { kind: 'sheet'; data: SwapResult & { fresh?: boolean }; seller?: ParcelRow['seller'] }
  | { kind: 'stuck'; o: Order }
  | null;

/** The filters of the Suivi lists ('' = all), kept in this browser from one tab to another (the search apart). */
interface SuiviF {
  q: string;
  fagent: string;
  /** « Agent manager » (the owner, 9 Dec 2026): his alerts and his whole team's */
  fmanager: string;
  product: string;
  variant: string;
  company: string;
  livreur: string;
  wilaya: string;
  from: string;
  to: string;
}
const NO_SF: SuiviF = { q: '', fagent: '', fmanager: '', product: '', variant: '', company: '', livreur: '', wilaya: '', from: '', to: '' };

/** The filters as suivi.list reads them. */
function suiviInput(f: SuiviF, q: string): Partial<In<'suivi.list'>> {
  const x: Partial<In<'suivi.list'>> = {};
  if (q.trim()) x.q = q.trim();
  // (the seller's agency line: the parcels it follows)
  if (agencyPick(f.fagent)) x.followAgencyId = agencyPick(f.fagent)!;
  else if (f.fagent) x.followAgentId = f.fagent === 'none' ? 'none' : Number(f.fagent);
  if (f.fmanager) x.followManagerId = Number(f.fmanager);
  if (f.product) x.productId = Number(f.product);
  if (f.product && f.variant) x.variantId = Number(f.variant);
  if (f.company) x.companyId = f.company === 'none' ? 'none' : Number(f.company);
  if (f.livreur) x.livreurId = Number(f.livreur);
  if (f.wilaya) x.wilayaId = Number(f.wilaya);
  if (f.from) x.from = dayIso(f.from);
  if (f.to) x.to = dayIso(f.to, true);
  return x;
}

/**
 * « Agent manager » (the owner, 9 Dec 2026): the alerts of this manager and of his whole team. One seller: his store's
 * chefs; an agency's « Tous les vendeurs »: its chefs by their id in the agency (each seller finds its own account).
 */
function ManagerFilter({ value, onChange, all }: { value: string; onChange: (v: string) => void; all?: boolean }) {
  const { t } = useTranslation();
  const one = useRpc('suivi.giveTo', {}, { enabled: !all, staleTime: 5 * 60_000, retry: false });
  const many = useRpcFor(null, 'agency.givePeople', { task: 'suivi' }, { enabled: !!all, staleTime: 5 * 60_000, retry: false });
  const opts = all ? (many.data ?? []).filter((p) => p.chef && /^\d+$/.test(p.key)).map((p) => ({ id: Number(p.key), name: p.name })) : one.data?.managers ?? [];
  if (!opts.length && !value) return null;
  return (
    <label className="field more-f">
      <span className="lab">{t('suivi.col.fmanager')}</span>
      <select value={value} onChange={(e) => onChange(e.target.value)}>
        <option value="">{t('confirmation.f.allM')}</option>
        {opts.map((m) => (
          <option key={m.id} value={m.id}>
            {m.name}
          </option>
        ))}
      </select>
    </label>
  );
}

/** Recherche, Agent suivi (for the managers), Produit, Société, Livreur, Wilaya, Du / Au. */
function SuiviFilters({ f, set, combined }: { f: SuiviF; set: (patch: Partial<SuiviF>) => void; combined?: boolean }) {
  const { t } = useTranslation();
  const { session, has } = useSession();
  const [open, setOpen] = useState(false);
  const boss = managesAgents(session);
  const on = (Object.keys(NO_SF) as (keyof SuiviF)[]).filter((k) => k !== 'q' && k !== 'to' && f[k]).length;
  return (
    <div className={`filters px-sv-f${open ? ' open' : ''}`}>
      <label className="field search-f">
        <span className="lab">{t('filters.search')}</span>
        <input type="search" aria-label={t('filters.searchPh')} placeholder={t('filters.searchPh')} value={f.q} onChange={(e) => set({ q: e.target.value })} />
      </label>
      <button type="button" className="btn filters-toggle" aria-expanded={open} onClick={() => setOpen(!open)}>
        {t('filters.toggle')}
        {on > 0 && <b className="ltr"> · {on}</b>}
      </button>
      {!combined && boss && <AgentFilter kind="follow" value={f.fagent} onChange={(v) => set({ fagent: v })} />}
      {!combined && boss && <ManagerFilter value={f.fmanager} onChange={(v) => set({ fmanager: v })} />}
      {!combined && <>
        <ProductFilter product={f.product} variant={f.variant} onChange={(v) => set(v)} />
        <CompanyFilter value={f.company} onChange={(v) => set({ company: v })} />
        <LivreurFilter value={f.livreur} onChange={(v) => set({ livreur: v })} />
      </>}
      <WilayaFilter value={f.wilaya} onChange={(v) => set({ wilaya: v })} />
      <DateFilters from={f.from} to={f.to} onChange={(v) => set(v)} />
      <ClearFilters on={on > 0} onClear={() => set({ ...NO_SF, q: f.q })} />
    </div>
  );
}

/** An agency's « Tous les vendeurs »: each seller's own lists (filters.options › boutiques, fanout.ts). */
/** (the same shape as « Toutes les boutiques »' lists: boutique by boutique) */
type SellersOptions = NonNullable<ReturnType<typeof useAllOptions>>;
const useSellersOptions = (on: boolean) => useRpcFor('all', 'filters.options', {}, { enabled: on, staleTime: 5 * 60_000 }).data as unknown as SellersOptions | undefined;

/** The product, company and livreur of a « Tous les vendeurs » filter, seller by seller (allScope › byShop). */
const sellersF = (f: SuiviF): AllF => ({ ...NO_ALLF, product: f.product, variant: f.variant, company: f.company, livreur: f.livreur });

/**
 * « Suivi · Clair » filters (the owner's design): on a computer one line without labels — a wide search, the wilaya, the
 * product, the period — and « Filtres » (a small panel) for the agent, the company and the livreur; on a phone the
 * search and « Filtres » only. An agency's « Tous les vendeurs » has the same ones (the owner, 1 Dec 2026: « same as
 * admin »): each seller's products, companies and livreurs (« seller:id », sent seller by seller), and the agency's own
 * people for « Agent » (their id in the agency, the same for every seller).
 */
function ClairFilters({ f, set, phone, all }: { f: SuiviF; set: (patch: Partial<SuiviF>) => void; phone: boolean; all?: boolean }) {
  const { t } = useTranslation();
  const { session } = useSession();
  const [open, setOpen] = useState(false);
  // who has an « Agent » filter: the managers who give alerts (as « Toutes / Non affectées / Affectées »), an agency's
  // chief and chefs d'équipe too — its choices follow the owner's rule (30 Nov 2026: an agency its own people)
  const boss = managesAgents(session) || !!session?.profile.agencyLead;
  const opts = useFilterOptions();
  const sellers = useSellersOptions(!!all)?.boutiques ?? [];
  const inPanel: (keyof SuiviF)[] = phone ? ['fagent', 'fmanager', 'product', 'variant', 'company', 'livreur', 'wilaya', 'from'] : ['fagent', 'fmanager', 'variant', 'company', 'livreur'];
  const on = inPanel.filter((k) => f[k]).length;
  const anyOn = (Object.keys(NO_SF) as (keyof SuiviF)[]).some((k) => k !== 'q' && f[k]);
  const [pSeller, pId] = f.product.split(':');
  const variants = (all ? sellers.find((b) => String(b.id) === pSeller)?.options.products.find((p) => String(p.id) === pId) : opts?.products.find((p) => String(p.id) === f.product))?.variants ?? [];
  // the fields of « Tous les vendeurs » that are each seller's own (layout/AllBoutiques.tsx)
  const setSellers = (p: Partial<AllF>) =>
    set({ ...(p.product !== undefined ? { product: p.product } : {}), ...(p.variant !== undefined ? { variant: p.variant } : {}), ...(p.company !== undefined ? { company: p.company } : {}), ...(p.livreur !== undefined ? { livreur: p.livreur } : {}) });
  return (
    <div className="svc-fbar">
      <label className="svc-fs">
        <Icon name="search" />
        <input type="search" aria-label={t('filters.searchPh')} placeholder={t('filters.searchPh')} value={f.q} onChange={(e) => set({ q: e.target.value })} />
      </label>
      {!phone && (
        <>
          <select className="svc-fsel" aria-label={t('filters.wilaya')} value={f.wilaya} onChange={(e) => set({ wilaya: e.target.value })}>
            <option value="">{t('suivi.clair.f.allWilayas')}</option>
            {WILAYAS.map((_, i) => (
              <option key={i + 1} value={i + 1}>
                {wilayaName(i + 1)}
              </option>
            ))}
          </select>
          <select className="svc-fsel" aria-label={t('filters.product')} value={f.product} onChange={(e) => set({ product: e.target.value, variant: '' })}>
            <option value="">{t('filters.allProducts')}</option>
            {all
              ? sellers.map((b) => (
                  <optgroup key={b.id} label={b.name}>
                    {b.options.products.map((p) => (
                      <option key={p.id} value={`${b.id}:${p.id}`}>
                        {p.active ? p.name : `${p.name} ${t('filters.off')}`}
                      </option>
                    ))}
                  </optgroup>
                ))
              : (opts?.products ?? []).map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.active ? p.name : `${p.name} ${t('filters.off')}`}
                  </option>
                ))}
          </select>
          <DateFilter inline from={f.from} to={f.to} onChange={(v) => set(v)} />
        </>
      )}
      <span className="svc-fmore">
        <button type="button" className={`px-fbtn svc-fbtn${on ? ' on' : ''}`} aria-expanded={open} onClick={() => setOpen(!open)}>
          <Icon name="sliders" /> {t('filters.toggle')}
          {on > 0 && <b className="ltr">{on}</b>}
        </button>
        {open && (
          <div className="filters open svc-fpanel">
            {phone && <WilayaFilter value={f.wilaya} onChange={(v) => set({ wilaya: v })} />}
            {phone && (all ? <AllFields f={sellersF(f)} set={setSellers} show={['product']} /> : <ProductFilter product={f.product} variant={f.variant} onChange={(v) => set(v)} />)}
            {phone && <DateFilters from={f.from} to={f.to} onChange={(v) => set(v)} />}
            {!phone && !!variants.length && (
              <label className="field more-f">
                <span className="lab">{t('filters.variant')}</span>
                <select value={f.variant} onChange={(e) => set({ variant: e.target.value })}>
                  <option value="">{t('filters.allF')}</option>
                  {variants.map((v) => (
                    <option key={v.id} value={v.id}>
                      {v.title}
                    </option>
                  ))}
                </select>
              </label>
            )}
            {/* « Tous les vendeurs »: the agency's own people, once each (filters.options over the sellers) */}
            {boss && <AgentFilter kind="follow" value={f.fagent} onChange={(v) => set({ fagent: v })} />}
            {boss && <ManagerFilter value={f.fmanager} onChange={(v) => set({ fmanager: v })} all={all} />}
            {all ? (
              <AllFields f={sellersF(f)} set={setSellers} show={['company', 'livreur']} />
            ) : (
              <>
                <CompanyFilter value={f.company} onChange={(v) => set({ company: v })} />
                <LivreurFilter value={f.livreur} onChange={(v) => set({ livreur: v })} />
              </>
            )}
            <ClearFilters on={anyOn} onClear={() => set({ ...NO_SF, q: f.q })} />
          </div>
        )}
      </span>
    </div>
  );
}

export type CombinedSuivi = { input?: Record<string, unknown>; bar?: ReactNode; chip: ReactNode; canWork?: (sellerId: number) => boolean };
export function List({ tab, combined }: { tab: ListTab; combined?: CombinedSuivi }) {
  const { t } = useTranslation();
  const agency = useInAgency();
  const { has, session } = useSession();
  const canFollow = has('suivi');
  const qc = useQueryClient();
  const canTreat = (o: ParcelRow) => canFollow && (!o.seller || !combined?.canWork || combined.canWork(o.seller.id));
  const canHandle = canFollow || has('confirmation');
  // Utilisateurs › Rôles: « Traiter les alertes » (treat, back to alert, stuck parcels)
  const treats = rightOn('act:suivi.treat');
  const [page, setPage] = useState(1);
  // « Toutes / Non affectées / Affectées » on the alerts (ui/AssignSwitch): the owner, the agent managers, an agency's
  // chiefs; never a suivi agent. It starts on « Toutes »; the « Agent suivi » filter and it never fight
  const showAssign = isAlertTab(tab) && (managesAgents(session) || !!session?.profile.agencyLead);
  const [assign, setAssignState] = useState<Assign>('all');
  const [f, setF] = useState<SuiviF>(() => ({ ...NO_SF, ...store.json<Partial<SuiviF>>('suivi-f', {}), q: '' }));
  const setFilter = (patch: Partial<SuiviF>) => {
    if (patch.fagent) setAssignState('all');
    setF((x) => {
      const nx = { ...x, ...patch };
      const { q: _q, ...keep } = nx;
      store.set('suivi-f', JSON.stringify(keep));
      return nx;
    });
    setPage(1);
  };
  const dq = useDebounced(f.q);
  const scopeKey = JSON.stringify(combined?.input ?? {});
  useEffect(() => setPage(1), [scopeKey]);
  const agencyFilters = combined ? { ...NO_SF, q: f.q, wilaya: f.wilaya, from: f.from, to: f.to } : f;
  const setAssign = (v: Assign) => {
    setAssignState(v);
    if (v !== 'all' && f.fagent) setFilter({ fagent: '' });
    setPage(1);
  };
  // « Commandes sauvées »: its counters Réclamation · Swap · Toutes, a tap shows only those (the owner, 30 Nov 2026)
  const [saved, setSaved] = useState<'reclamation' | 'swap' | null>(null);
  const pickSaved = (k: string | null) => {
    setSaved(k === 'reclamation' || k === 'swap' ? k : null);
    setPage(1);
  };
  const q = useRpc('suivi.list', { tab, page, pageSize: 100, ...suiviInput(agencyFilters, dq), ...(showAssign && assign !== 'all' ? { assigned: assign } : {}), ...(tab === 'traites' && saved ? { bucket: saved } : {}), ...combined?.input });
  const [dlg, setDlg] = useState<Dialog>(null);
  const act = useAction('suivi.act');
  // phones: journey cards; a tap opens the parcel full screen. Computers: the same cards, the parcel in a side panel
  // (« Tableau » goes back to the table)
  const phone = useIsPhone();
  const [mode, setMode] = useViewMode('suivi');
  const cards = phone || mode === 'cards';
  const [openId, setOpenId] = useState<ParcelRow | null>(null);
  // « Alerte suivante »: the most urgent alert, taken (15 minutes) by this agent; when it leaves the alerts, the next one
  const [focus, setFocus] = useState<{ id: number; x: Extra | null; kind: 'alert' | 'stuck' } | null>(null);
  const [nexting, setNexting] = useState(false);
  const skip = useRef<number[]>([]);
  const nextAlert = async () => {
    setNexting(true);
    try {
      const r = await rpc('suivi.next', { skip: skip.current.slice(-200), release: focus?.id ?? null, ...(tab === 'bloques' ? { only: 'stuck' as const } : {}) });
      if (!r.id) {
        setFocus(null);
        toast(t('suivi.nextNone'), 'ok');
        return;
      }
      skip.current.push(r.id);
      setFocus({ id: r.id, x: (r.extra as Extra | null) ?? null, kind: r.kind === 'stuck' ? 'stuck' : 'alert' });
    } catch (e: any) {
      toast(e?.message ?? String(e), 'bad');
    } finally {
      setNexting(false);
    }
  };
  const closeFocus = () => {
    if (focus) rpc('suivi.release', { id: focus.id }).catch(() => {});
    setFocus(null);
    skip.current = [];
  };
  const run = (o: ParcelRow, action: 'cancel' | 'delivered' | 'realert', details?: { by?: 'client' | 'early'; note?: string | null }) => {
    const input = { id: o.id, action, ...details };
    const done = () => toast(t(`suivi.msg.${action === 'cancel' ? 'cancelled' : action}`, { ref: o.ref }), 'ok');
    if (o.seller) void rpc('suivi.act', input, o.seller.id).then(() => { done(); void qc.invalidateQueries(); }, (e) => toast(e.message, 'bad'));
    else act.mutate(input, { onSuccess: done });
  };

  const extra = (q.data?.extra ?? {}) as Record<number, Extra>;
  let actions: ((o: ParcelRow) => ReactNode) | undefined;
  if (isAlertTab(tab))
    actions = (o) => (
      <div className="row nowrap px-sv-acts">
        {!agency && <AlertClaim o={o} x={extraOf(o, extra)} onClaim={(toLivreur) => setDlg({ kind: 'claim', o, toLivreur })} />}
        {treats && (
          <button type="button" className="btn small primary" onClick={() => setDlg({ kind: 'treat', o })}>
            {t('suivi.act.treat')}
          </button>
        )}
      </div>
    );
  if (tab === 'enlivraison')
    actions = (o) => (
      <div className="row nowrap px-sv-acts">
        {!treats ? null : o.followStatus === 'alert' ? <button type="button" className="btn small primary" onClick={() => setDlg({ kind: 'treat', o })}>{t('suivi.act.treat')}</button> :
          <button type="button" className="btn small" disabled={act.isPending} onClick={() => run(o, 'realert')}><Icon name="alert" /> {t('suivi.act.toAlert')}</button>}
      </div>
    );
  if (tab === 'bloques' && treats)
    actions = (o) => (
      <div className="row nowrap px-sv-acts">
        <button type="button" className="btn small primary" onClick={() => setDlg({ kind: 'stuck', o })}>
          {t('suivi.stuck.btn')}
        </button>
      </div>
    );
  // « Commandes sauvées » (the row's « traites »): delivered orders, nothing to press (the owner, 30 Nov 2026)
  // Swap (the owner, 1 Dec 2026): « Continuer dans ZR », Pilotix's own swap « bientôt »; Annulés: nothing any more (a
  // parcel coming back cannot be saved: Terminé's rule)
  if (tab === 'swap') actions = (o) => <SwapButton o={o} x={extraOf(o, extra)} />;
  // the same buttons on the cards (Réclamation on each alert, Swap on a parcel coming back), without opening them
  const cardAct = (o: ParcelRow): ReactNode => {
    if (!canHandle) return null;
    if (isAlertTab(tab)) return !agency ? <AlertClaim o={o} x={extraOf(o, extra)} onClaim={(toLivreur) => setDlg({ kind: 'claim', o, toLivreur })} /> : null;
    if (tab === 'swap') return <SwapButton o={o} x={extraOf(o, extra)} stack />;
    return null;
  };

  return (
    <div className={`card${cards && !phone ? ' px-wide' : ''}`}>
      <div className={`card-head${showAssign ? ' px-ahead' : ''}`}>
        <h2>{tab === 'swap' ? t('suivi.toSwap') : isAlertRowTab(tab) ? t(alertRowKey(tab)) : t(`suivi.tabs.${tab}`)}</h2>
        {showAssign && <AssignSwitch value={assign} onChange={setAssign} counts={q.data?.assign} />}
        {combined?.chip}
        {/* all the parcels of the list, not the page's (« 100 colis » with 154: the owner, 1 Dec 2026) */}
        <span className="muted small">{q.data ? t('suivi.parcels', { count: q.data.total }) : ''}</span>
        {/* no « Alerte suivante » button (the owner, 27 Nov 2026): the alerts are opened from the list; « Bloqué
            suivant » stays */}
        {!combined && canFollow && tab === 'bloques' && !cards && !!q.data?.rows.length && (
          <button type="button" className="btn primary sv-next" disabled={nexting} onClick={nextAlert}>
            {t('suivi.stuck.next')} <Icon name="chevr" />
          </button>
        )}
        {!agency && !combined && tab === 'enlivraison' && canFollow && <SyncButton />}
        {!phone && <ViewSwitch mode={mode} onChange={setMode} />}
      </div>
      {!agency && !combined && tab === 'enlivraison' && <p className="muted small sv-help">{t('suivi.help.enlivraisonStore')}</p>}
      {!agency && !combined && tab === 'enlivraison' && <CourierRead />}
      {combined?.bar}
      <SuiviFilters f={agencyFilters} set={setFilter} combined={!!combined} />
      {tab === 'traites' && <ClairCounters tab="resolus" counts={q.data?.buckets} value={saved} onPick={pickSaved} />}
      {!agency && !combined && <DemoCourier rows={q.data?.rows ?? []} />}
      {q.isLoading ? (
        <Skeleton kind={cards ? 'cards' : 'table'} wide={cards && !phone} />
      ) : q.error ? (
        <ErrorBox error={q.error} onRetry={() => q.refetch()} />
      ) : cards ? (
        (() => {
          const rows: ParcelRow[] = q.data?.rows ?? [];
          const cur = rows.find((r) => openId && parcelKey(r) === parcelKey(openId)) ?? null;
          const phoneActions = (o: ParcelRow): ParcelAction[] => {
            if (combined?.canWork && o.seller && !combined.canWork(o.seller.id)) return [];
            if (!canFollow) {
              if (!canHandle) return [];
              // (Pilotix's own swap « bientôt », 1 Dec 2026: Suivi › Swap sends to ZR)
              if (isAlertTab(tab) && !agency && rightOn('act:suivi.claim')) return [{ key: 'claim', label: t('suivi.ph.claimBtn'), run: () => setDlg({ kind: 'claim', o, toLivreur: extraOf(o, extra)?.companyKind === 'own' }) }];
              return [];
            }
            const claim: ParcelAction = { key: 'claim', label: t('suivi.ph.claimBtn'), run: () => setDlg({ kind: 'claim', o, toLivreur: extraOf(o, extra)?.companyKind === 'own' }) };
            if (!treats) return isAlertTab(tab) && !agency && rightOn('act:suivi.claim') ? [claim] : [];
            if (tab === 'enlivraison') return [o.followStatus === 'alert'
              ? { key: 'treat', label: t('suivi.act.treat'), tone: 'main', run: () => setDlg({ kind: 'treat', o }) }
              : { key: 'realert', label: t('suivi.act.toAlert'), run: () => run(o, 'realert') }];
            // (Pilotix's own swap « bientôt », 1 Dec 2026: Suivi › Swap sends to ZR, from its cards)
            if (isAlertTab(tab))
              return [{ key: 'treat', label: t('suivi.ph.treat'), tone: 'main', run: () => setDlg({ kind: 'treat', o }) }, ...(!agency && rightOn('act:suivi.claim') ? [claim] : [])];
            if (tab === 'bloques') return [{ key: 'stuck', label: t('suivi.stuck.btn'), tone: 'main', run: () => setDlg({ kind: 'stuck', o }) }];
            return [];
          };
          return (
            <>
              <ParcelCards rows={rows} extra={extra} reasonOf={reasonOf} empty={t(`suivi.empty.${tab}`)} onOpen={setOpenId} act={cardAct} />
              {!combined && canFollow && tab === 'bloques' && rows.length > 0 && (
                <button type="button" className="pxp-next" disabled={nexting} onClick={nextAlert}>
                  {t('suivi.stuck.next')}
                  <Icon name="chevr" />
                </button>
              )}
              {cur && (
                <ParcelScope order={cur}><ParcelPage
                  o={cur}
                  x={extraOf(cur, extra)}
                  reason={reasonOf(cur, extraOf(cur, extra))}
                  actions={phoneActions(cur)}
                  onClaim={agency || !canHandle || !isAlertTab(tab) ? undefined : () => setDlg({ kind: 'claim', o: cur, toLivreur: extraOf(cur, extra)?.companyKind === 'own' })}
                  onClose={() => setOpenId(null)}
                /></ParcelScope>
              )}
            </>
          );
        })()
      ) : (
        <ParcelTable rows={q.data?.rows ?? []} extra={extra} actions={actions && canFollow ? (o) => canTreat(o) ? actions(o) : null : canHandle && tab === 'swap' ? actions : canHandle ? cardAct : undefined} empty={t(`suivi.empty.${tab}`)} />
      )}
      {q.data && <Pager page={page} pageSize={100} total={q.data.total} onPage={setPage} />}
      {focus && (
        <FocusAlert
          kind={focus.kind}
          id={focus.id}
          x={extra[focus.id] ?? focus.x}
          onLeft={nextAlert}
          onClose={closeFocus}
          actions={(o) => ([
            focus.kind === 'stuck'
              ? { key: 'stuck', label: t('suivi.stuck.btn'), tone: 'main', run: () => setDlg({ kind: 'stuck', o }) }
              : { key: 'treat', label: t('suivi.ph.treat'), tone: 'main', run: () => setDlg({ kind: 'treat', o }) },
            ...(!agency && focus.kind === 'alert' && rightOn('act:suivi.claim') ? [{ key: 'claim', label: t('suivi.ph.claimBtn'), run: () => setDlg({ kind: 'claim', o, toLivreur: focus.x?.companyKind === 'own' }) }] : []),
          ] as ParcelAction[]).filter((a) => treats || a.key === 'claim')}
          onClaim={agency || focus.kind !== 'alert' || !rightOn('act:suivi.claim') ? undefined : (o) => setDlg({ kind: 'claim', o, toLivreur: focus.x?.companyKind === 'own' })}
        />
      )}
      {dlg?.kind === 'stuck' && (
        <ParcelScope order={dlg.o}><StuckDialog
          o={dlg.o}
          s={extraOf(dlg.o, extra)?.stuck ?? (focus?.id === dlg.o.id ? focus.x?.stuck : null)}
          own={(extraOf(dlg.o, extra) ?? (focus?.id === dlg.o.id ? focus.x : null))?.companyKind === 'own'}
          onClose={() => setDlg(null)}
          onDone={() => (focus?.id === dlg.o.id ? void nextAlert() : undefined)}
        /></ParcelScope>
      )}
      {dlg?.kind === 'treat' && (
        <ParcelScope order={dlg.o}><Traiter
          o={dlg.o}
          reason={reasonOf(dlg.o, extraOf(dlg.o, extra) ?? (focus?.id === dlg.o.id ? focus.x ?? undefined : undefined))}
          tries={extraOf(dlg.o, extra)?.tries ?? (focus?.id === dlg.o.id ? focus.x?.tries : null)}
          own={(extraOf(dlg.o, extra) ?? (focus?.id === dlg.o.id ? focus.x : null))?.companyKind === 'own'}
          onClose={() => setDlg(null)}
        /></ParcelScope>
      )}
      {dlg?.kind === 'cancel' && (
        <ParcelScope order={dlg.o}><CancelSheet
          o={dlg.o}
          tries={dlg.o.followStatus === 'alert' ? extraOf(dlg.o, extra)?.tries ?? (focus?.id === dlg.o.id ? focus.x?.tries : null) : null}
          busy={act.isPending}
          onClose={() => setDlg(null)}
          onOk={(by, note) => {
            run(dlg.o, 'cancel', { by, note: note ?? null });
            setDlg(null);
          }}
        /></ParcelScope>
      )}
      {dlg?.kind === 'swap' && <ParcelScope order={dlg.o}><SwapModal o={dlg.o} onClose={() => setDlg(null)} onDone={(data) => setDlg({ kind: 'sheet', data: { ...data, fresh: true }, seller: dlg.o.seller })} /></ParcelScope>}
      {dlg?.kind === 'sheet' && (dlg.seller ? <SellerScope seller={dlg.seller.id}><SwapSheetModal {...dlg.data} onClose={() => setDlg(null)} /></SellerScope> : <SwapSheetModal {...dlg.data} onClose={() => setDlg(null)} />)}
      {dlg?.kind === 'claim' && <NewClaimModal pre={dlg.o} toLivreur={dlg.toLivreur} reason="relivrer" onClose={() => setDlg(null)} />}
    </div>
  );
}

type CDialog =
  | { kind: 'treat'; o: ParcelRow; start?: 'resolved' }
  /** a réclamation; `reason`: « Livré mais annulé » (delivpaid, the alert's green button), else « Relivrer »'s */
  | { kind: 'claim'; o: ParcelRow; toLivreur: boolean; reason?: 'delivpaid' }
  | { kind: 'swap'; o: ParcelRow }
  | { kind: 'sheet'; data: SwapResult & { fresh?: boolean }; seller?: ParcelRow['seller'] }
  | { kind: 'rappel'; o: ParcelRow }
  | { kind: 'fault'; o: ParcelRow }
  /** « Recommander » (the owner, 8 Dec 2026): the customer refused the parcel — a new order or a cancel, the fault, what is in it */
  | { kind: 'reorder'; o: ParcelRow }
  | { kind: 'hist'; o: ParcelRow }
  /** the customer's message before the call is saved (Suivi › Réglages › « Messages au client »): after the alert's first
   *  call without an answer, or the cancel one with its link at the last « Pas de réponse » */
  | { kind: 'msg'; o: ParcelRow; k: 'no_answer' | 'busy'; cancelling: boolean }
  | null;

/**
 * Suivi · « Clair » (the owner's design 1, 25 Nov 2026): Nouvelles alertes · En cours · Résolu · Swap. Three counters on
 * top that filter, one line per parcel (a card on a phone), the alert opened under its line (a page on a phone) with
 * « Statut » and « Relivrer ». Résolu fills itself when the company delivers; « Client annule » sends it to Swap.
 */
/**
 * `allSellers`: an agency's « Tous les vendeurs » (owner's choice, 27 Nov 2026: the same design as a store's): every
 * seller's lines in one list, each one talking to its own seller; « Alerte suivante » takes the most urgent alert of any
 * seller the agency follows.
 */
export function ClairList({ tab, allSellers }: { tab: ClairTab; allSellers?: { canWork?: (sellerId: number) => boolean } }) {
  const { t } = useTranslation();
  const agency = useInAgency();
  const { has, session } = useSession();
  const qc = useQueryClient();
  const canFollow = has('suivi');
  const canHandle = canFollow || has('confirmation');
  const treats = rightOn('act:suivi.treat');
  const phone = useIsPhone();
  const [page, setPage] = useState(1);
  const [bucket, setBucketState] = useState<string | null>(null);
  const setBucket = (k: string | null) => (setBucketState(k), setPage(1));
  const working = tab === 'alertes_new' || tab === 'alertes_encours' || tab === 'erreurs';
  // Suivi › Swap's lines open too (their history, Relivrer · Annuler · Modifier), never given to agents from there
  const opensHere = working || tab === 'swap';
  const showAssign = working && (managesAgents(session) || !!session?.profile.agencyLead);
  // « Attribuer » (the owner, 26 Nov 2026: like Confirmation's, in Nouvelles alertes and En cours): the managers tick
  // alerts and give them to a suivi agent (a phone: « Sélectionner », then the bar at the bottom)
  const [sel, setSel] = useState<Set<string>>(new Set());
  const [picking, setPicking] = useState(false);
  // whom to give them to (the owner, 30 Nov 2026: « we can assign to the agency directly or our team agents »): the
  // seller's agency doing his Suivi as one line, then the giver's own people — never an agency's agents (the server's
  // list; « Toutes les boutiques » has none: each boutique has its own people)
  const who = useAgentName();
  const scope = useScope();
  const giveList = useRpc('suivi.giveTo', {}, { enabled: showAssign && !allSellers && scope !== 'all', staleTime: 5 * 60_000, retry: false });
  // an agency's « Tous les vendeurs » (the owner, 1 Dec 2026: « same as admin »): its own suivi agents, each with their
  // account in every seller's store — an alert goes to the one of its own seller's store (as Confirmation's)
  const agencyPeople = useRpcFor(null, 'agency.givePeople', { task: 'suivi' }, { enabled: showAssign && !!allSellers, staleTime: 5 * 60_000, retry: false });
  const giveTo: AssignTo = allSellers
    ? {
        agencies: [],
        agents: (agencyPeople.data ?? []).map((p, i) => ({ id: i + 1, name: p.name })),
        // « Assigner un manager » (the owner's design 1, 9 Dec 2026): the agency's chefs d'équipe (not me)
        managers: (agencyPeople.data ?? []).map((p, i) => ({ id: i + 1, name: p.name, chef: !!p.chef, key: p.key })).filter((p) => p.chef && p.key !== String(session?.profile.id)).map(({ id, name }) => ({ id, name })),
      }
    : { agencies: giveList.data?.agencies ?? [], agents: giveList.data?.agents ?? [], managers: giveList.data?.managers ?? [] };
  // the admin gives to the managers, each manager to his own agents (the owner, 10 Dec 2026: « NO ADMIN GIVE TO
  // MANAGER »): with chefs d'équipe, only a chef has « Assigner un agent » (the admin keeps the agency and « Désassigner »)
  const giveShown: AssignTo = !giveTo.managers?.length || isChef(session) ? giveTo : { ...giveTo, agents: [] };
  const giveOpts = assignPicks(t, giveShown);
  // an agency's alert (the store's side) keeps the agency: « Désassigner » never takes it back
  const atAgency = (o: ParcelRow) => who.storeSide && !!o.followAgencyId;
  const [assign, setAssignState] = useState<Assign>('all');
  // « Tous les vendeurs » keeps its own filters: there a product, a company or a livreur is the seller's own (« seller:id »)
  const fKey = allSellers ? 'suivi-f-all' : 'suivi-f';
  const [f, setF] = useState<SuiviF>(() => ({ ...NO_SF, ...store.json<Partial<SuiviF>>(fKey, {}), q: '' }));
  const setFilter = (patch: Partial<SuiviF>) => {
    if (patch.fagent) setAssignState('all');
    setF((x) => {
      const nx = { ...x, ...patch };
      const { q: _q, ...keep } = nx;
      store.set(fKey, JSON.stringify(keep));
      return nx;
    });
    setPage(1);
  };
  const dq = useDebounced(f.q);
  // « Tous les vendeurs »: the product, the company and the livreur go seller by seller (byShop: a seller without them is
  // left out), the rest to every seller — the « Agent » too, by the person's id in the agency (agencywork.ts)
  const sellersOpts = useSellersOptions(!!allSellers);
  const listIn = allSellers ? { ...suiviInput({ ...f, product: '', variant: '', company: '', livreur: '' }, dq), ...allScope(sellersF(f), sellersOpts, null, 'followAgentId') } : suiviInput(f, dq);
  const setAssign = (v: Assign) => {
    setAssignState(v);
    if (v !== 'all' && f.fagent) setFilter({ fagent: '' });
    setPage(1);
  };
  const q = useRpc('suivi.list', { tab, page, pageSize: 100, ...listIn, ...(showAssign && assign !== 'all' ? { assigned: assign } : {}), ...(bucket ? { bucket: bucket as any } : {}) });
  const rows = (q.data?.rows ?? []) as ParcelRow[];
  const extra = (q.data?.extra ?? {}) as Record<number, ClairX>;
  // a line of « Tous les vendeurs » carries its own details (order numbers repeat from one seller to another)
  // (the opened alert found again in « Alertes en cours », `again` below: its own details)
  const extraAgain = useRef<Record<number, ClairX>>({});
  const xOf = (o: ParcelRow): ClairX | undefined => (o.seller ? ((o.extra ?? undefined) as ClairX | undefined) : (extra[o.id] ?? extraAgain.current[o.id]));
  const picked = rows.filter((o) => sel.has(clairKey(o)));
  const give = async (all: ParcelRow[], agentId: number | null) => {
    // « Désassigner » leaves the agency's alerts with it: the seller takes one back by giving it to one of his people
    const rs = agentId === null ? all.filter((o) => !atAgency(o)) : all;
    if (!rs.length) {
      toast(t('suivi.give.agencyKeeps'), 'bad');
      return;
    }
    try {
      // « Toutes les boutiques », « Tous les vendeurs »: each boutique (seller) gives its own alerts
      const bySeller = new Map<number | undefined, number[]>();
      for (const o of rs) bySeller.set(o.seller?.id, [...(bySeller.get(o.seller?.id) ?? []), o.id]);
      // an agency's « Tous les vendeurs »: the person's own account in that seller's store
      const person = allSellers && agentId !== null ? agencyPeople.data?.[agentId - 1] : undefined;
      let n = 0;
      for (const [seller, ids] of bySeller) {
        const to = allSellers && agentId !== null ? (seller === undefined ? undefined : person?.at[seller]) : agentId;
        if (to === undefined) {
          toast(t('agency.work.giveNotThere', { name: person?.name ?? '', sellers: rs.find((o) => o.seller?.id === seller)?.seller?.name ?? '' }), 'bad');
          continue;
        }
        await rpc('suivi.assign', { ids, agentId: to }, seller);
        n += ids.length;
      }
      if (!n) return;
      const name = giveTo.agents.find((a) => a.id === agentId)?.name ?? '';
      toast(agentId ? t('suivi.give.done', { count: n, name }) : t('suivi.give.undone', { count: n }), 'ok');
      setSel(new Set());
      setPicking(false);
      void qc.invalidateQueries();
    } catch (e: any) {
      toast(e?.message ?? String(e), 'bad');
    }
  };
  // « Assigner un agent » › the agency: the seller gives the alerts to his agency, never to one of its agents
  const giveAgency = async (rs: ParcelRow[], agencyId: number) => {
    try {
      const r = await rpc('suivi.giveAgency', { ids: rs.map((o) => o.id), agencyId });
      toast(t('suivi.give.done', { count: r.given, name: giveTo.agencies.find((a) => a.id === agencyId)?.name ?? '' }), 'ok');
      setSel(new Set());
      setPicking(false);
      void qc.invalidateQueries();
    } catch (e: any) {
      toast(e?.message ?? String(e), 'bad');
    }
  };
  // « Assigner un manager » (the owner, 10 Dec 2026: two assignments): into the agent manager's Suivi box, never as the agent
  const giveManager = async (rs: ParcelRow[], managerId: number | null) => {
    try {
      const bySeller = new Map<number | undefined, number[]>();
      for (const o of rs) bySeller.set(o.seller?.id, [...(bySeller.get(o.seller?.id) ?? []), o.id]);
      const person = allSellers && managerId !== null ? agencyPeople.data?.[managerId - 1] : undefined;
      let n = 0;
      for (const [seller, ids] of bySeller) {
        const to = allSellers && managerId !== null ? (seller === undefined ? undefined : person?.at[seller]) : managerId;
        if (to === undefined) {
          toast(t('agency.work.giveNotThere', { name: person?.name ?? '', sellers: rs.find((o) => o.seller?.id === seller)?.seller?.name ?? '' }), 'bad');
          continue;
        }
        await rpc('suivi.assignManager', { ids, managerId: to }, seller);
        n += ids.length;
      }
      if (!n) return;
      const name = giveTo.managers?.find((m) => m.id === managerId)?.name ?? '';
      toast(managerId ? t('confirmation.toManager', { n, name }) : t('confirmation.managerOff', { n }), 'ok');
      setSel(new Set());
      setPicking(false);
      void qc.invalidateQueries();
    } catch (e: any) {
      toast(e?.message ?? String(e), 'bad');
    }
  };
  const giveChoice = (rs: ParcelRow[], v: string | null) => (v?.startsWith('a') ? giveAgency(rs, Number(v.slice(1))) : v?.startsWith('m') ? giveManager(rs, Number(v.slice(1))) : give(rs, v ? Number(v) : null));
  // giving alerts out, « Tous les vendeurs » too (the owner, 1 Dec 2026: « same as admin »): each one in its own seller
  const pickOf: ClairPick | undefined = showAssign && (!phone || picking)
    ? {
        picked: sel,
        toggle: (o) => setSel((s0) => {
          const s1 = new Set(s0);
          if (s1.has(clairKey(o))) s1.delete(clairKey(o));
          else s1.add(clairKey(o));
          return s1;
        }),
        all: (on) => setSel(on ? new Set(rows.map(clairKey)) : new Set()),
        removeAgent: (o) => void give([o as ParcelRow], null),
        removeManager: (o) => void giveManager([o as ParcelRow], null),
      }
    : undefined;
  const [openKey, setOpenKey] = useState<string | null>(null);
  const [menu, setMenu] = useState(false);
  const [dlg, setDlg] = useState<CDialog>(null);
  // The opened alert stays open when it leaves this list (the owner, 5 Dec 2026, a video: an agent called from a new alert,
  // the call moved it to « Alertes en cours », and back from the call the alert was gone — no « Pas de réponse » to save).
  // It shows its last known line until the agent closes it.
  // Pilotix looks for it in « Alertes en cours » (fresh: its tries, its last call) and keeps it open there; an alert
  // that left the alerts (Relivrer, Modifier, cancelled) closes as before.
  const seen = useRef<ParcelRow | null>(null);
  const found = rows.find((r) => parcelKey(r) === openKey) ?? null;
  if (found) seen.current = found;
  else if (!openKey || (seen.current && parcelKey(seen.current) !== openKey)) seen.current = null;
  const lost = !found ? seen.current : null;
  const again = useRpc(
    'suivi.list',
    { ...listIn, tab: 'alertes_encours', page: 1, pageSize: 20, q: lost?.ref ?? '' },
    { enabled: !!lost && tab === 'alertes_new' },
  );
  const fresh = lost ? (((again.data?.rows ?? []) as ParcelRow[]).find((r) => parcelKey(r) === parcelKey(lost)) ?? null) : null;
  if (again.data?.extra) extraAgain.current = again.data.extra as Record<number, ClairX>;
  const looking = !!lost && tab === 'alertes_new' && (again.isPending || again.isFetching);
  const opened = found ?? fresh ?? (looking ? lost : null);
  // « Alerte suivante »: the most urgent alert, taken (15 minutes) by this agent (as before)
  const [focus, setFocus] = useState<{ id: number; x: Extra | null; seller?: number } | null>(null);
  const [nexting, setNexting] = useState(false);
  const skip = useRef<number[]>([]);
  const skipBy = useRef(new Map<number, number[]>());
  const nextAlert = async () => {
    setNexting(true);
    try {
      if (allSellers) {
        // the sellers in the order of the list (its most urgent line first), the ones the agency follows; an alert first
        // everywhere, then a Bloqué
        if (focus?.seller) await rpc('suivi.release', { id: focus.id }, focus.seller).catch(() => {});
        const sellers = [...new Set(rows.map((o) => o.seller?.id).filter((s): s is number => !!s && (!allSellers.canWork || allSellers.canWork(s))))];
        for (const only of ['alerts', undefined] as const) {
          for (const s of sellers) {
            const sk = skipBy.current.get(s) ?? [];
            const r = await rpc('suivi.next', { skip: sk.slice(-200), release: null, ...(only ? { only } : {}) }, s);
            if (!r.id) continue;
            skipBy.current.set(s, [...sk, r.id]);
            setFocus({ id: r.id, x: (r.extra as Extra | null) ?? null, seller: s });
            return;
          }
        }
        setFocus(null);
        toast(t('suivi.nextNone'), 'ok');
        return;
      }
      const r = await rpc('suivi.next', { skip: skip.current.slice(-200), release: focus?.id ?? null });
      if (!r.id) {
        setFocus(null);
        toast(t('suivi.nextNone'), 'ok');
        return;
      }
      skip.current.push(r.id);
      setFocus({ id: r.id, x: (r.extra as Extra | null) ?? null });
    } catch (e: any) {
      toast(e?.message ?? String(e), 'bad');
    } finally {
      setNexting(false);
    }
  };
  const closeFocus = () => {
    if (focus) rpc('suivi.release', { id: focus.id }, focus.seller).catch(() => {});
    setFocus(null);
    skip.current = [];
    skipBy.current = new Map();
  };
  // an agent manager (the owner, 10 Dec 2026, « Only his own alerts »): an alert given to him, as its suivi agent — the
  // calls, « Relivrer », « Annuler », « Modifier », « Livré mais annulé »; « Recommander » stays with the suivi agents (the
  // server checks it too: core agencyscope.ts › ownAlertCtx)
  const myAlert = (o: Order) => !canFollow && !agency && has('agent_manager') && o.followStatus === 'alert' && !o.followAgencyId && o.followAgentId === Number(session?.profile.id);
  const worksOn = (o: Order) => treats && (canFollow || myAlert(o));
  const h: ClairHandlers = {
    onOpen: (o) => {
      if (!opensHere) return openOrder(o.id, o.seller?.id);
      setMenu(false);
      setOpenKey((k) => (k === parcelKey(o) ? null : parcelKey(o)));
    },
    onSwap: (o) => setDlg({ kind: 'swap', o }),
    canSwap: (o) => canHandle && !!o.swapWay && rightOn('act:suivi.swap'),
    canWork: (o) => worksOn(o) && (!o.seller || !allSellers?.canWork || allSellers.canWork(o.seller.id)),
  };
  // « Pas de réponse » / « Occupé » saved (with the message sent to the customer, when one went)
  const saveCall = async (o: ParcelRow, k: 'no_answer' | 'busy', m?: OpenedMessage) => {
    const r = await rpc('suivi.callResult', { id: o.id, result: k, ...(m ? { messageSentVia: m.channel, note: m.text, ...(m.reorderToken ? { reorderToken: m.reorderToken } : {}) } : {}) }, o.seller?.id);
    // the last « Pas de réponse » cancelled the alert by itself (the owner, 1 Dec 2026): it leaves the list — back,
    // or in Swap while ZR still takes it
    if (r.cancelled) {
      toast(t(r.cancelled.swap ? 'suivi.clair.done.autoSwap' : 'suivi.clair.done.autoCancel', { ref: o.ref, n: r.cancelled.tries }), 'ok', 8000);
      setOpenKey(null);
    } else toast(t(`suivi.clair.done.${k}`, { ref: o.ref }), 'ok');
    void qc.invalidateQueries();
  };
  const [msg, setMsg] = useState({ text: '', busy: false, error: undefined as string | undefined });
  const pick = async (o: ParcelRow, k: StatusKey) => {
    if (k === 'no_answer' || k === 'busy') {
      // like Confirmation (the owner, 1 Dec 2026): the customer gets a message first — after the alert's first call
      // without an answer (once), and before the last « Pas de réponse » cancels it, the cancel one with its link
      const x = xOf(o);
      const last = k === 'no_answer' && !!x?.tries && x.tries.done + 1 >= x.tries.need;
      if (o.phone && (last || !x?.msgSent)) {
        setMenu(false);
        setMsg({ text: '', busy: false, error: undefined });
        setDlg({ kind: 'msg', o, k, cancelling: last });
        return;
      }
      try {
        await saveCall(o, k);
      } catch (e: any) {
        toast(e?.message ?? String(e), 'bad');
      }
      return;
    }
    if (k === 'callback') setDlg({ kind: 'rappel', o });
  };
  const finishMsg = async (o: ParcelRow, k: 'no_answer' | 'busy', m: OpenedMessage) => {
    setMsg((v) => ({ ...v, busy: true, error: undefined }));
    try {
      await saveCall(o, k, m);
      setDlg(null);
    } catch (e: any) {
      setMsg((v) => ({ ...v, busy: false, error: e?.message ?? String(e) }));
    }
  };
  // « Annuler » (the owner, 1 Dec 2026: its own button, it was « Client annule » in the « Statut » menu): the problems
  // report first (who is responsible; no photo, the customer never had it), then Annulés (a swap can still take it)
  const cancelOf = (o: ParcelRow) => (h.canWork(o) ? () => (setMenu(false), setDlg({ kind: 'fault', o })) : undefined);
  // « Recommander » (the owner, 8 Dec 2026): on an alert the customer refused, the same people as « Annuler »
  const reorderOf = (o: ParcelRow) => (canFollow && h.canWork(o) && o.followStatus === 'alert' ? () => (setMenu(false), setDlg({ kind: 'reorder', o })) : undefined);
  const cancelClient = (o: ParcelRow) =>
    rpc('suivi.act', { id: o.id, action: 'cancel', by: 'client' }, o.seller?.id).then(
      () => {
        toast(t('suivi.clair.done.cancel', { ref: o.ref }), 'ok');
        setOpenKey(null);
        void qc.invalidateQueries();
      },
      (e) => toast(e.message, 'bad'),
    );
  const menuFor = (o: ParcelRow) => <StatusMenu o={o} x={xOf(o)} onPick={(k) => void pick(o, k)} onClose={() => setMenu(false)} />;
  const relivrer = (o: ParcelRow) => (worksOn(o) && o.followStatus === 'alert' ? () => setDlg({ kind: 'treat', o, start: 'resolved' }) : undefined);
  // an agency's « Tous les vendeurs »: the sellers that give it their Suivi (as « Relivrer »)
  const sellerWorks = (o: ParcelRow) => !o.seller || !allSellers?.canWork || allSellers.canWork(o.seller.id);
  // (« Réclamation » has no button of its own since 1 Dec 2026: « Relivrer » always sends it first)
  // « Modifier » (the owner, 30 Nov 2026): address, home ↔ bureau, price, phone — requests to the parcel's delivery company
  // (Utilisateurs › Rôles: « Modifier le colis »); our own livreur has none. An agency's people too, on its own alerts (the
  // owner, 1 Dec 2026: « same as admin »; the server keeps them to the agency's parcels: agencyscope.ts). On an alert, the
  // company taking it sends the parcel back « En livraison » (parcels.ts › backOnRoad)
  const modOf = (o: ParcelRow) => (canFollow || myAlert(o)) && rightOn('act:suivi.parcel') && sellerWorks(o) && !!o.tracking && !!o.companyId && xOf(o)?.companyKind !== 'own';
  // « Livré mais annulé » (the owner, 2 Dec 2026, choice 5): the customer received and paid, the company says « Annulé » —
  // its réclamation (description only, « Mise à jour des situations » at ZR), then the parcel waits in Bloqué (no swap)
  const paidOf = (o: ParcelRow) =>
    worksOn(o) && o.followStatus === 'alert' && rightOn('act:suivi.claim') && sellerWorks(o) ? () => (setMenu(false), setDlg({ kind: 'claim', o, toLivreur: xOf(o)?.companyKind === 'own', reason: 'delivpaid' })) : undefined;
  const title = t(`suivi.clair.tab.${tab}`);
  return (
    <div className="card">
      <div className={`card-head${showAssign ? ' px-ahead' : ''}`}>
        <h2>{title}</h2>
        {showAssign && <AssignSwitch value={assign} onChange={setAssign} counts={q.data?.assign} />}
        <span className="muted small">{q.data ? t('suivi.parcels', { count: q.data.total }) : ''}</span>
        {/* no « Alerte suivante » button (the owner, 27 Nov 2026): an alert is opened from its line; one treated still
            opens the next (nextAlert) */}
      </div>
      {!agency && !allSellers && scope !== 'all' && (tab === 'alertes_new' || tab === 'alertes_encours') && <CourierRead />}
      {/* a phone: the counters first, under the title (seen without scrolling); a computer: as the design, under the filters */}
      {phone && <ClairCounters tab={tab} counts={q.data?.buckets} value={bucket} onPick={setBucket} />}
      <ClairFilters f={f} set={setFilter} phone={phone} all={!!allSellers} />
      {!phone && <ClairCounters tab={tab} counts={q.data?.buckets} value={bucket} onPick={setBucket} />}
      {/* Suivi › Swap (1 Dec 2026): what is here, and where a parcel goes once swapped */}
      {tab === 'swap' && <p className="svc-swhint">{t('suivi.swapZr.hint')}</p>}
      {/* Suivi › Bloqué (2 Dec 2026): why these parcels are here, and when they leave */}
      {tab === 'held' && <p className="svc-swhint">{t('suivi.clair.heldIntro')}</p>}
      {phone && showAssign && (picking || rows.length > 0) && (
        <div className="pxp-sum">
          <PickToggle
            on={picking}
            allOn={rows.length > 0 && rows.every((o) => sel.has(clairKey(o)))}
            onToggle={() => {
              setPicking((v) => !v);
              setSel(new Set());
            }}
            onAll={() => setSel(rows.every((o) => sel.has(clairKey(o))) ? new Set() : new Set(rows.map(clairKey)))}
          />
        </div>
      )}
      {!phone && showAssign && rows.length > 0 && (
        <GiveBar
          rows={picked}
          to={giveShown}
          removable={picked.some((o) => o.followAgentId && !atAgency(o as ParcelRow))}
          onGive={(rs, id) => void give(rs as ParcelRow[], id)}
          onGiveAgency={(rs, id) => void giveAgency(rs as ParcelRow[], id)}
          onManager={(rs, id) => void giveManager(rs as ParcelRow[], id)}
          onClear={() => setSel(new Set())}
        />
      )}
      {q.isLoading ? (
        <Skeleton kind={phone ? 'cards' : 'table'} />
      ) : q.error ? (
        <ErrorBox error={q.error} onRetry={() => q.refetch()} />
      ) : phone ? (
        <ClairCards tab={tab} rows={rows} extra={extra} reasonOf={reasonOf} h={h} pick={pickOf} showWho={showAssign} />
      ) : (
        <ClairTable
          tab={tab}
          rows={rows}
          extra={extra}
          reasonOf={reasonOf}
          openKey={openKey}
          h={h}
          pick={pickOf}
          open={(o) =>
            // Bloqué: nothing to do there but wait for ZR (its réclamation is in Réclamation)
            tab !== 'held' && (o.followStatus === 'alert' || xOf(o)?.bucket === 'zr' || tab === 'swap') ? (
              <ParcelScope order={o}>
                <AlertPanel
                  o={o}
                  x={xOf(o)}
                  reason={reasonOf(o, xOf(o))}
                  statusOpen={menu}
                  onStatus={() => setMenu((v) => !v)}
                  menu={h.canWork(o) ? menuFor(o) : null}
                  onRelivrer={h.canWork(o) ? relivrer(o) : undefined}
                  onCancel={cancelOf(o)}
                  onReorder={reorderOf(o)}
                  onPaid={paidOf(o)}
                  modify={modOf(o)}
                />
              </ParcelScope>
            ) : null
          }
        />
      )}
      {phone && picking && (
        <PickBar
          n={picked.length}
          options={giveOpts}
          placeholderHidden
          anyAgent={picked.some((o) => o.followAgentId && !atAgency(o))}
          onGive={(v) => giveChoice(picked, v)}
        />
      )}
      {q.data && <Pager page={page} pageSize={100} total={q.data.total} onPage={setPage} />}
      {/* the demo's carrier simulation: after the list (the counters and the lines come first) */}
      {!agency && <DemoCourier rows={rows} />}
      {phone && opened && opensHere && (
        <ParcelScope order={opened}><ParcelPage
          o={opened}
          x={xOf(opened)}
          reason={reasonOf(opened, xOf(opened))}
          actions={[]}
          onClose={() => (setOpenKey(null), setMenu(false))}
          clair={
            h.canWork(opened)
              ? { statusLabel: t('suivi.clair.status'), menuOpen: menu, onStatus: () => setMenu((v) => !v), menu: menuFor(opened), onRelivrer: relivrer(opened), onCancel: cancelOf(opened), onReorder: reorderOf(opened), onPaid: paidOf(opened), onHistory: () => setDlg({ kind: 'hist', o: opened }), modify: modOf(opened) }
              : { statusLabel: t('suivi.clair.status'), menuOpen: false, onStatus: () => {}, menu: null, onHistory: () => setDlg({ kind: 'hist', o: opened }), modify: modOf(opened) }
          }
        /></ParcelScope>
      )}
      {focus && (
        <FocusScope seller={focus.seller}><FocusAlert
          kind="alert"
          id={focus.id}
          x={(focus.seller ? null : extra[focus.id]) ?? focus.x}
          onLeft={nextAlert}
          onClose={closeFocus}
          actions={(o) => (treats ? [{ key: 'treat', label: t('suivi.ph.treat'), tone: 'main', run: () => setDlg({ kind: 'treat', o: o as ParcelRow }) }] : []) as ParcelAction[]}
          onClaim={!rightOn('act:suivi.claim') ? undefined : (o) => setDlg({ kind: 'claim', o: o as ParcelRow, toLivreur: focus.x?.companyKind === 'own' })}
        /></FocusScope>
      )}
      {dlg?.kind === 'treat' && (
        <ParcelScope order={dlg.o}><Traiter o={dlg.o} reason={reasonOf(dlg.o, xOf(dlg.o) ?? (focus?.id === dlg.o.id ? focus.x ?? undefined : undefined))} tries={(xOf(dlg.o) ?? (focus?.id === dlg.o.id ? focus.x : null))?.tries} own={(xOf(dlg.o) ?? (focus?.id === dlg.o.id ? focus.x : null))?.companyKind === 'own'} start={dlg.start} onClose={() => setDlg(null)} /></ParcelScope>
      )}
      {dlg?.kind === 'rappel' && <ParcelScope order={dlg.o}><RappelSheet o={dlg.o} onClose={() => setDlg(null)} /></ParcelScope>}
      {dlg?.kind === 'hist' && <ParcelScope order={dlg.o}><HistorySheet o={dlg.o} onClose={() => setDlg(null)} /></ParcelScope>}
      {dlg?.kind === 'msg' && (
        <ParcelScope order={dlg.o}><AttemptMessageLock
          key={`${parcelKey(dlg.o)}:${dlg.k}`}
          source="suivi"
          phone={dlg.o.phone}
          orderId={dlg.o.id}
          cancelling={dlg.cancelling}
          message={msg.text}
          onMessage={(text) => setMsg((v) => ({ ...v, text }))}
          busy={msg.busy}
          error={msg.error}
          onFinish={(m) => void finishMsg(dlg.o, dlg.k, m)}
        /></ParcelScope>
      )}
      {dlg?.kind === 'reorder' && (
        <ParcelScope order={dlg.o}><Reorder
          o={dlg.o}
          onClose={() => setDlg(null)}
          onDone={() => setOpenKey(null)}
        /></ParcelScope>
      )}
      {dlg?.kind === 'fault' && (
        <ParcelScope order={dlg.o}><FaultSheet
          orderId={dlg.o.id}
          moment="swap"
          cancel
          onClose={() => setDlg(null)}
          onDone={() => {
            const o = dlg.o;
            void cancelClient(o);
          }}
        /></ParcelScope>
      )}
      {dlg?.kind === 'swap' && <ParcelScope order={dlg.o}><SwapModal o={dlg.o} onClose={() => setDlg(null)} onDone={(data) => setDlg({ kind: 'sheet', data: { ...data, fresh: true }, seller: dlg.o.seller })} /></ParcelScope>}
      {dlg?.kind === 'sheet' && (dlg.seller ? <SellerScope seller={dlg.seller.id}><SwapSheetModal {...dlg.data} onClose={() => setDlg(null)} /></SellerScope> : <SwapSheetModal {...dlg.data} onClose={() => setDlg(null)} />)}
      {dlg?.kind === 'claim' && <ParcelScope order={dlg.o}><NewClaimModal pre={dlg.o} toLivreur={dlg.toLivreur} reason={dlg.reason ?? 'relivrer'} onClose={() => setDlg(null)} /></ParcelScope>}
    </div>
  );
}

/** The parcel taken with « Alerte suivante », kept fresh; once it is no longer an alert (treated, cancelled…), the next one. */
function FocusAlert({ kind, id, x, actions, onClaim, onLeft, onClose }: { kind: 'alert' | 'stuck'; id: number; x: Extra | null; actions: (o: Order) => ParcelAction[]; onClaim?: (o: Order) => void; onLeft: () => void; onClose: () => void }) {
  const q = useRpc('orders.get', { id }, { refetchInterval: 20_000 });
  const o = q.data;
  const left = !!o && o.id === id && (kind === 'alert' ? o.followStatus !== 'alert' : !['shipped', 'out_for_delivery', 'failed', 'in_exchange'].includes(String(o.followStatus)));
  useEffect(() => {
    if (left) onLeft();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [left, id]);
  if (!o || o.id !== id || left) return null;
  return <ParcelPage o={o} x={x ?? undefined} reason={reasonOf(o, x ?? undefined)} actions={actions(o)} onClaim={onClaim ? () => onClaim(o) : undefined} onClose={onClose} onSkip={onLeft} />;
}

/** On every alert, always: « Réclamation ». To the delivery company: by its API when it has one, otherwise the message
 *  to send. To our own livreur: written to him (his number shown to call too). A réclamation already sent since the
 *  alert is shown next to it, and another one can still be sent. */
function AlertClaim({ o, x, onClaim }: { o: Order; x?: Extra; onClaim: (toLivreur: boolean) => void }) {
  const { t } = useTranslation();
  if (!x) return null;
  const own = x.companyKind === 'own';
  if (!own && !o.companyId) return null;
  const sentAfterAlert = x.claim && x.claim.status !== 'resolved' && x.claim.sentAt && Date.parse(x.claim.createdAt) >= Date.parse(o.updatedAt) - 7 * 86_400_000;
  return (
    <span className="bjr-al">
      {own && x.livreurPhone && (
        <a className="bjr-call c" href={`tel:${x.livreurPhone}`}>
          <Icon name="phone" />
          <span>
            <b>{t('suivi.act.call')} </b>
            <span className="ltr">{x.livreurPhone}</span>
          </span>
        </a>
      )}
      {sentAfterAlert && (
        <span className="bjr-sentat">
          <span className="badge t-ok bjr-sent">{t('suivi.act.claimSent')}</span>
          <small className="muted">{when(x.claim!.sentAt)}</small>
        </span>
      )}
      {rightOn('act:suivi.claim') && (
        <button type="button" className="btn small bjr-recb" title={own ? t('suivi.act.write', { name: o.livreurName ?? '' }) : undefined} onClick={() => onClaim(own)}>
          <span className="bjr-ic">
            <Icon name={own ? 'message' : 'copy'} />
          </span>
          {t('suivi.act.claim')}
        </button>
      )}
    </span>
  );
}

/** « Swap » on a parcel the customer cancelled: with ZR while ZR takes a swap (« Commande annulée » or « Ne répond pas 3 »,
 *  before its return — ZR makes it by API in one click), with the others on a parcel coming back. Not while the owner's
 *  rule says not yet (`swapBlock`: the customer did not cancel and the team's calls are not all made, 30 Nov 2026). */
/** Swap on a parcel of the older lists (« Toutes les boutiques »): as Suivi › Swap — « Continuer dans ZR », Pilotix's own
 *  swap « bientôt » (the owner, 1 Dec 2026), only while ZR takes it. */
function SwapButton({ o, x, stack }: { o: Order; x?: PSaved | null; stack?: boolean }) {
  if (o.swapWay !== 'api' || x?.swapBlock || !rightOn('act:suivi.swap')) return null;
  return <SwapInZr o={o} stack={stack} />;
}

/** Below the swap list: parcels already swapped, with « Copier pour ZR ». */
function SwappedList() {
  const { t } = useTranslation();
  const q = useRpc('suivi.list', { tab: 'swapped' });
  const [sheet, setSheet] = useState<SwapResult | null>(null);
  const extra = (q.data?.extra ?? {}) as Record<number, Extra>;
  if (!q.data?.rows.length) return null;
  const open = async (o: Order) => {
    try {
      setSheet(await rpc('suivi.swapTarget', { id: o.id }));
    } catch (e: any) {
      toast(e.message, 'bad');
    }
  };
  return (
    <div className="card">
      <div className="card-head">
        <h2>{t('suivi.swapped')}</h2>
        <span className="muted small">{t('suivi.parcels', { count: q.data.total })}</span>
      </div>
      <ParcelTable
        rows={q.data.rows}
        extra={extra}
        empty=""
        actions={(o) => (
          <button type="button" className="btn small" onClick={() => open(o)}>
            {extra[o.id]?.companyKind === 'zr' ? t('suivi.act.seeSwap') : t('suivi.act.copyFor', { who: extra[o.id]?.companyKind === 'own' ? t('suivi.theLivreur') : o.companyName || t('suivi.zr') })}
          </button>
        )}
      />
      {sheet && <SwapSheetModal {...sheet} onClose={() => setSheet(null)} />}
    </div>
  );
}
