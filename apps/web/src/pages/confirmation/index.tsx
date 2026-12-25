// Confirmation: Nouvelles › En cours › Confirmées (+ Terminées). Same screens as the original app.
import { CONF_CONFIRMED, MENU_TABS, menuTabName, ORDER_LIMITS, REQUEST_LIMITS, SALES_CHANNELS, SalesChannel, WILAYAS } from '@pilotix/shared';
import { useQueryClient } from '@tanstack/react-query';
import { AsNewDialog } from './AsNewDialog';
import { Fragment, lazy, ReactNode, Suspense, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { rpc } from '../../lib/backend';
import { downloadCsv } from '../../lib/files';
import { da, dateTime, n, when, wilaya, wilayaName } from '../../lib/format';
import { openOrderForm } from '../../lib/modals';
import { useRpc, useRpcFor } from '../../lib/query';
import { SellerScope } from '../../lib/seller';
import { isChef, seesAll as seesEveryOrder, useConfView, useSession } from '../../lib/session';
import { store } from '../../lib/store';
import { AgencyChip, ErrorBox, Field, Help, Icon, Pager, RemovableChip, SortTh, StageBar, StatusBadge } from '../../ui/kit';
import { PageSkeleton, Skeleton } from '../../ui/Skeleton';
import { DoublonFlag } from '../../ui/doublon';
import { AgentFilter, agencyPick, DateFilters } from '../../ui/filters';
import { useAgentName } from '../../lib/agentName';
import { AssignOptions, assignPicks } from '../../ui/assignOptions';
import { Modal } from '../../ui/modal';
import { toast } from '../../ui/toast';
import { colDrag, ColumnMenu, DensitySwitch, useDensity, useResizable, useTableColumns } from '../../ui/ColumnMenu';
import { TabletColsButton, useTabletCols } from '../../ui/tabletCols';
import { HistoryButton, PhoneCell } from './History';
import { namesOf, variantsOf, trackOf } from '../../lib/items';
import type { PageProps } from '../registry';
import { Countdown, RotateChip } from './Countdown';
import { LastCallCell } from '../../ui/LastCallCell';
import { Detail } from './Detail';
import { Focus } from './Focus';
import { useIsPhone } from '../../lib/useMedia';
import { CancelAskFor, notShipped, PhoneCards, PhoneOrder, PickBar, PickToggle } from './PhoneList';
import { type ConfStage, StageTag, stageName } from './stages';
import { type CounterItem, Counters, NextAction, TryDots } from './counters';
import { OldBox, type OldPerson, SinceTag } from './OldBox';
import { currentLabel, StatusChoice, Sub, SUB_STATUSES, SUB_TONE, SUBS, telHref, toneOf, useCanGive, waHref } from './shared';
import { ConfirmedStatsPage, StatsSection } from './Stats';
import { ConfSettings } from './Settings';
import { CopyCode } from '../../ui/CopyCode';
import { ScoreChip } from '../../ui/clientScore';
import { ScoreCell } from './ScoreCell';
import { type AllKey, useAllMode } from '../../layout/AllBoutiques';
import { rightOn, tabOn } from '../../lib/rights';
import { makerName, OriginChip } from '../orders/OrderPath';
import { AssignSwitch, assignedInput, type Assign } from '../../ui/AssignSwitch';

type Source = { id: number; name: string };
type Row = NonNullable<ReturnType<typeof useList>['data']>['rows'][number] & { seller?: Source };
const rowKey = (r: { id: number; seller?: Source }) => `${r.seller?.id ?? 0}:${r.id}`;
/** What « Assigner » needs of an order: the list's rows, and the red box's orders (some may be on another page). */
type Held = Pick<Row, 'id' | 'agentId' | 'attempts' | 'confStatus' | 'confAgencyId' | 'seller'>;
export type CombinedConfirmation = {
  input?: Record<string, unknown>;
  chip: ReactNode;
  bar?: ReactNode;
  source?: (s: Source) => ReactNode;
  next: (onClose: () => void) => ReactNode;
  agency: boolean;
  /**
   * « Toutes les boutiques »: the filters over every boutique, shown in the list's « Filtres » in place of one
   * boutique's — each boutique's own agents, teams and products (pages/boutiques/all.tsx). One boutique's lists are not
   * loaded there, so its « Agent » and « Produit » had nothing to pick (the owner, 30 Nov 2026).
   */
  filters?: { fields: (show: AllKey[]) => ReactNode; count: number; clear: () => void };
};
type SortKey = 'created_at' | 'confirmed_at' | 'next_call_at' | 'total' | 'customer_name' | 'deadline' | 'score' | 'last_recorded_call_at';
type ColKey = 'order' | 'source' | 'tracking' | 'creator' | 'channel' | 'product' | 'variant' | 'sku' | 'chrono' | 'tries' | 'name' | 'score' | 'phone' | 'wilaya' | 'commune' | 'manager' | 'agent' | 'fagent' | 'total' | 'time' | 'created' | 'stock' | 'desk' | 'passed' | 'confirmed' | 'follow' | 'next' | 'status';
interface Filters {
  wilayaId?: number;
  agentId?: number | 'none';
  /** « Agent manager » (the owner, 9 Dec 2026): his orders and his whole team's */
  managerId?: number;
  /** the seller's agency line of « Agent »: the orders given to it */
  confAgencyId?: number;
  teamId?: string;
  productId?: number;
  variantId?: number;
  channel?: SalesChannel;
  status?: string;
  from?: string;
  to?: string;
}

const DEFAULT_SORT: Record<Sub, { sort: SortKey; dir: 'asc' | 'desc' }> = {
  nouvelles: { sort: 'deadline', dir: 'asc' },
  attente: { sort: 'deadline', dir: 'asc' },
  confirmees: { sort: 'confirmed_at', dir: 'desc' },
  livrees: { sort: 'confirmed_at', dir: 'desc' },
  terminees: { sort: 'created_at', dir: 'desc' },
};
const columnsOf = (sub: Sub): { k: ColKey; sort?: SortKey }[] => [
  { k: 'order' },
  { k: 'source' },
  { k: 'tracking' },
  { k: 'creator' },
  { k: 'channel' },
  { k: 'product' },
  { k: 'variant' },
  { k: 'sku' },
  ...(sub === 'nouvelles' || sub === 'attente' ? [{ k: 'chrono' as const, sort: 'deadline' as const }] : []),
  // En cours: the tries as dots right after the chrono, in place of the « Statut » column (the owner's design, 25 Nov 2026)
  ...(sub === 'attente' ? [{ k: 'tries' as const }] : []),
  { k: 'name', sort: 'customer_name' },
  // « Score client »: the score, and under it whether the order is an abandoned form (the owner's choice 1, 26 Nov 2026)
  { k: 'score', sort: 'score' },
  // Confirmées: where the parcel is (À préparer, Préparée) right after the client
  ...(sub === 'confirmees' || sub === 'livrees' ? [{ k: 'follow' as const }] : []),
  { k: 'phone' },
  { k: 'wilaya' },
  { k: 'commune' },
  // « Agent manager » then « Agent confirmation » (the owner's design 1, 9 Dec 2026)
  { k: 'manager' },
  { k: 'agent' },
  { k: 'fagent' },
  { k: 'total', sort: 'total' },
  { k: 'time', sort: 'last_recorded_call_at' },
  { k: 'created', sort: 'created_at' },
  { k: 'stock' },
  { k: 'desk' },
  { k: 'passed' },
  ...(sub === 'confirmees' || sub === 'livrees' ? [{ k: 'confirmed' as const, sort: 'confirmed_at' as const }] : [{ k: 'next' as const, sort: 'next_call_at' as const }]),
  ...(sub === 'attente' ? [] : [{ k: 'status' as const }]),
];

/**
 * The columns a confirmation agent works with, most useful first (a tablet shows the first 6 the table has). « D'où
 * vient » took Wilaya's place (the owner's choice, 24 Nov 2026): Wilaya is one tap away, behind « +N colonnes ».
 * « Score client » sits right after the client (26 Nov 2026): the sixth column goes behind « +N colonnes » (Statut in
 * Nouvelles and Confirmées, « D'où vient » in En cours).
 */
const CONF_USEFUL = ['chrono', 'time', 'name', 'score', 'phone', 'product', 'source', 'status', 'wilaya', 'order', 'total'];
/** En cours on a tablet: the tries right after the chrono (its « Statut » is gone) */
const CONF_USEFUL_WAIT = ['chrono', 'tries', 'time', 'name', 'score', 'phone', 'product', 'source', 'wilaya', 'order', 'total'];
type Bucket = 'late' | 'soon' | 'ontime' | 'old' | 'now' | 'later' | 'postponed';
/** the counters of Nouvelles and En cours, in the order of the design, with their colour */
const BUCKETS: Partial<Record<Sub, { k: Bucket; tone: CounterItem<Bucket>['tone'] }[]>> = {
  nouvelles: [
    { k: 'late', tone: 'late' },
    { k: 'soon', tone: 'soon' },
    { k: 'ontime', tone: 'ok' },
  ],
  attente: [
    // « Plus de 36 h » (the owner, 18 Dec 2026): solid red, green when there is none
    { k: 'old', tone: 'fire' },
    { k: 'now', tone: 'late' },
    { k: 'later', tone: 'soon' },
    { k: 'postponed', tone: 'off' },
  ],
};

function useList(sub: Sub, input: { q: string; f: Filters; sort: SortKey; dir: 'asc' | 'desc'; page: number; size: number; assigned?: 'free' | 'given'; stage?: ConfStage | null; bucket?: Bucket | null }, scope?: Record<string, unknown>) {
  return useRpc(
    'confirmation.list',
    { sub, q: input.q || undefined, ...input.f, status: (input.f.status as any) || undefined, assigned: input.assigned, stage: (sub === 'confirmees' && input.stage) || undefined, bucket: input.bucket || undefined, sort: input.sort, dir: input.dir, page: input.page, pageSize: input.size, ...scope },
    { refetchInterval: 60_000 },
  );
}

/** « Confirmation »: this boutique's, or every boutique's with « Toutes les boutiques ». */
export function Confirmation(p: PageProps) {
  const all = useAllMode();
  if (!all.on) return <ConfirmationOne {...p} />;
  return (
    <Suspense fallback={<PageSkeleton page="confirmation" />}>
      <AllConf {...p} />
    </Suspense>
  );
}
const AllConf = lazy(() => import('../boutiques/all').then((m) => ({ default: m.BoutiquesConfirmation })));

function ConfirmationOne({ sub: rawSub, rest }: PageProps) {
  const { t } = useTranslation();
  const sub: Sub = SUBS.includes(rawSub as Sub) ? (rawSub as Sub) : 'nouvelles';
  const { session } = useSession();
  const counts = useRpc('confirmation.counts', {}, { refetchInterval: 60_000 });
  // the three views (lib/session › confViewOf): « Statistiques » for the Super admin view (the shop's numbers) and the
  // Admin view (his team's: the same orders as his list, 27 Nov 2026) — an agency's chief and its chefs d'équipe too,
  // on the agency's orders and people (owner's choice, 28 Nov 2026: every view, every screen)
  const view = useConfView();
  const stats = view !== 'agent';
  const manager = stats && !session?.profile.agencyId;
  const c = counts.data;
  // the menu's tabs; « Terminées » only while on it (reached from the numbers); « Réglages » apart at the end, with a gear
  const items = MENU_TABS.confirmation.filter((k) => k !== 'reglages' && (k !== 'terminees' || sub === 'terminees') && tabOn('confirmation', k)).map((k) => ({ key: k, label: t(menuTabName('confirmation', k)), href: `#/confirmation/${k}`, count: c?.[k as Sub] }));
  // (the gear only for who has something to change there: an administrator, a person allowed to share the orders, or the
  // store's own managers and owners (« Bloquer jusqu'à l'appel »; not a confirmation agency's people))
  // (+ every chef d'équipe, an agency's too: « Affectation de mon équipe », the owner 9 Dec 2026)
  const mine = !!session?.isAdmin || !!session?.profile.canAffect || manager || isChef(session);
  const cfg = tabOn('confirmation', 'reglages') && mine ? { key: 'reglages', label: t(menuTabName('confirmation', 'reglages')), href: '#/confirmation/reglages' } : null;
  // « Statistiques » of this tab (#/confirmation/<tab>/stats): behind the chart next to the gear, never over the list (the
  // owner, 1 Dec 2026: the box above the list and the « Liste / Statistiques » switch of Confirmées left for it)
  const statsOpen = stats && rest?.[0] === 'stats';
  const chart = stats ? { on: statsOpen, href: statsOpen ? `#/confirmation/${sub}` : `#/confirmation/${sub}/stats`, label: t('confirmation.cview.stats') } : null;
  const focusId = rest?.[0] && rest[0] !== 'stats' ? Number(rest[0]) : null;
  // Confirmées: one stage of the dépôt at a time (all when none) — its counters over the list (Queue › stageCtl)
  const [stage, setStage] = useState<ConfStage | null>(null);
  const stageCtl = { counts: c?.stages, onChange: setStage };
  // « Réglages »: every setting of Confirmation (« Bloquer l'agent jusqu'à l'appel » is there now, in « Appels »)
  if (rawSub === 'reglages' && cfg)
    return (
      <>
        <StageBar items={items} current="reglages" end={cfg} chart={chart && { ...chart, on: false }} />
        <ConfSettings />
      </>
    );
  return (
    <>
      <StageBar items={items} current={sub} end={cfg} chart={chart} />
      {statsOpen ? (
        sub === 'confirmees' ? <ConfirmedStatsPage /> : <StatsSection sub={sub} shown onClose={() => (location.hash = `#/confirmation/${sub}`)} />
      ) : (
        <Queue key={sub} sub={sub} focusId={focusId} stage={sub === 'confirmees' ? stage : null} stageCtl={sub === 'confirmees' ? stageCtl : undefined} />
      )}
    </>
  );
}

export function Queue({
  sub,
  focusId,
  combined,
  stage = null,
  stageCtl,
}: {
  sub: Sub;
  focusId: number | null;
  combined?: CombinedConfirmation;
  stage?: ConfStage | null;
  /** Confirmées: its counters are the dépôt's stages (the page keeps which one is on) */
  stageCtl?: { counts?: Partial<Record<ConfStage, number>>; onChange: (s: ConfStage | null) => void };
}) {
  const phone = useIsPhone();
  const { t } = useTranslation();
  // session first: « Assigner un manager » below reads it (10 Dec 2026: read before its line, an agency's Confirmation
  // with a chef d'équipe crashed « Cannot access … before initialization »; test/render-order.test.mjs)
  const { has, session } = useSession();
  const qc = useQueryClient();
  // « Attribuer »: the store's managers and owner — and a confirmation agency's chief and chefs d'équipe
  const canGive = useCanGive();
  const manager = canGive && (!combined || combined.agency);
  // an order confirmed (or gone) keeps its agent manager and its agent: only the administrator changes them (the owner,
  // 11 Dec 2026, « Admin only »; ordermanagers.ts › fixesLocked)
  const lockedFor = (r: Row) => !session?.isAdmin && ((CONF_CONFIRMED as string[]).includes(r.confStatus) || !!r.shippedAt);
  const meta = useRpc('confirmation.meta', {}, { enabled: !combined, staleTime: 5 * 60_000 });
  // who works each order (the seller sees his agency, never its agents)
  const who = useAgentName();
  const catalog = useRpc('confirmation.catalog', {}, { enabled: !combined, staleTime: 5 * 60_000 });
  const agencyPeople = useRpcFor(null, 'agency.givePeople', {}, { enabled: !!combined?.agency && manager });
  const options = combined ? (agencyPeople.data ?? []).map((p, i) => ({ id: i + 1, name: p.name })) : meta.data?.agents ?? [];
  // « Assigner un manager » (the owner's design 1, 9 Dec 2026): the chefs d'équipe the orders go to first (a chef: the
  // chefs under him); « Assigner un agent » keeps the others (himself too: he can take an order back)
  const managerOpts = combined
    ? (agencyPeople.data ?? []).map((p, i) => ({ id: i + 1, name: p.name, chef: !!p.chef, key: p.key })).filter((p) => p.chef && p.key !== String(session?.profile.id)).map(({ id, name }) => ({ id, name }))
    : meta.data?.managers ?? [];
  const agentOpts = options.filter((a) => !managerOpts.some((m) => m.id === a.id));
  // the admin gives to the managers, each manager to his own agents (the owner, 10 Dec 2026: « NO ADMIN GIVE TO
  // MANAGER »): with chefs d'équipe, only a chef has « Assigner un agent » (the admin keeps the agency and « Désassigner »)
  const agentPick = !managerOpts.length || isChef(session);
  // the « Agent manager » filter: this store's chefs, or in an agency's « Tous les vendeurs » its chefs by their id in the
  // agency (each seller's store finds its own account: agencywork.ts › localPeople)
  const managerFilterOpts = combined
    ? (agencyPeople.data ?? []).filter((p) => p.chef && /^\d+$/.test(p.key)).map((p) => ({ id: Number(p.key), name: p.name }))
    : meta.data?.managers ?? [];
  const COLS = useMemo(() => columnsOf(sub), [sub]);
  const colsKey = `conf-cols3-${sub}`;
  // columns saved with the account; a chosen preset is used by every list until the columns are changed by hand
  const tc = useTableColumns<ColKey>(
    `conf-${sub}`,
    COLS.map((c) => c.k),
    {
      legacy: () => {
        let cols = store.json<ColKey[] | null>(colsKey, null);
        // the Chrono column came later: show it in older column choices (unless it was hidden since)
        if (cols && COLS.some((c) => c.k === 'chrono') && !cols.includes('chrono') && !store.get(`${colsKey}-chrono`)) cols = [...cols, 'chrono'];
        // « Score client » came later still: those choices were made without it
        if (cols && !cols.includes('score')) cols = [...cols, 'score'];
        return { cols, order: store.json<ColKey[] | null>(`conf-order-${sub}`, null) };
      },
    },
  );
  const visible = tc.visible;
  const [q, setQ] = useState('');
  const [qd, setQd] = useState('');
  const [f, setF] = useState<Filters>({});
  const [panel, setPanel] = useState<'f' | 'c' | null>(null);
  const [{ sort, dir }, setSort] = useState(DEFAULT_SORT[sub]);
  const [page, setPage] = useState(1);
  const [size, setSize] = useState(() => Number(store.get('conf-size')) || 50);
  const [sel, setSel] = useState<Set<string>>(new Set());
  // phones: « Sélectionner » is on (a tap ticks an order instead of opening it)
  const [picking, setPicking] = useState(false);
  const [open, setOpen] = useState<Set<string>>(new Set());
  // Confirmées on a tablet or a computer: the order whose ✕ was pressed (its « why? » opens over the table)
  const [cancelling, setCancelling] = useState<Row | null>(null);
  const [focus, setFocus] = useState<number | null | 'ask'>(focusId ?? null);
  const [showCombinedFocus, setShowCombinedFocus] = useState(false);
  const [blockAsk, setBlockAsk] = useState<Row[] | null>(null);
  const [delAsk, setDelAsk] = useState<Row[] | null>(null);
  const seesAllNow = seesEveryOrder(session);
  useEffect(() => {
    const id = setTimeout(() => (setQd(q.trim()), setPage(1)), 350);
    return () => clearTimeout(id);
  }, [q]);
  const scopeKey = JSON.stringify(combined?.input ?? {});
  useEffect(() => setPage(1), [scopeKey, stage]);
  // « Toutes / Non affectées / Affectées »: the managers' switch in Nouvelles and En cours (ui/AssignSwitch); it starts
  // on « Toutes » each time, and the « Agent » filter and it never fight (picking one clears the other)
  const showAssign = manager && (sub === 'nouvelles' || sub === 'attente');
  const [side, setSideState] = useState<Assign>('all');
  const setSide = (v: Assign) => {
    setSideState(v);
    if (v !== 'all') setF((cur) => (cur.agentId === undefined && cur.confAgencyId === undefined ? cur : { ...cur, agentId: undefined, confAgencyId: undefined }));
    setPage(1);
  };
  // the counters over Nouvelles and En cours: one on = only its orders (the server counts and filters the whole list)
  const [bucket, setBucketState] = useState<Bucket | null>(null);
  const setBucket = (v: Bucket | null) => {
    setBucketState(v);
    setPage(1);
  };
  const list = useList(sub, { q: qd, f, sort, dir, page, size, assigned: showAssign ? assignedInput(side) : undefined, stage, bucket: BUCKETS[sub] ? bucket : null }, combined?.input);
  const rows: Row[] = list.data?.rows ?? [];
  // the counters over the list (the owner's design, 25 Nov 2026): Nouvelles and En cours counted by the server over the
  // whole list, Confirmées the dépôt's stages (« Sans stock » only when there is one)
  const counterItems: CounterItem<string>[] = (() => {
    if (stageCtl) {
      const c = stageCtl.counts;
      if (!c) return [];
      const tone: Record<ConfStage, CounterItem<string>['tone']> = { nostock: 'late', preparer: 'soon', prepares: 'info', dispatchees: 'ok' };
      const ks: ConfStage[] = [...((c.nostock ?? 0) > 0 || stage === 'nostock' ? ['nostock' as const] : []), 'preparer', 'prepares', 'dispatchees'];
      return ks.map((k) => ({ k, n: c[k] ?? 0, tone: tone[k], label: stageName(t, k) }));
    }
    const b = list.data?.buckets;
    const def = BUCKETS[sub];
    if (!def || !b) return [];
    const { oldHours, missed } = list.data!;
    return def
      // (0 hours: the shop turned « plus de 36 h » off)
      .filter((x) => x.k !== 'old' || !!oldHours)
      .map((x) => ({
        k: x.k,
        n: b[x.k] ?? 0,
        tone: x.k === 'old' && !b.old ? 'ok' : x.tone,
        label: t(`confirmation.counters.${x.k}`, { h: oldHours }),
        // of « À rappeler », the calls already missed: they are first in the list
        sub: x.k === 'now' && missed ? t('confirmation.counters.missed', { count: missed }) : undefined,
      }));
  })();
  const counters = <Counters items={counterItems} value={stageCtl ? stage : bucket} onChange={(k) => (stageCtl ? stageCtl.onChange(k as ConfStage | null) : setBucket(k as Bucket | null))} className={phone ? `pxp-cfk${sub === 'attente' ? ' two' : ''}` : undefined} />;
  useEffect(() => {
    const ids = new Set(rows.map(rowKey));
    setSel((s) => new Set([...s].filter((x) => ids.has(x))));
  }, [list.data]); // eslint-disable-line react-hooks/exhaustive-deps

  const { order, setOrder } = tc;
  // on a tablet: the 6 columns an agent calls with, « +N colonnes » shows the others (ui/tabletCols)
  // (Confirmées: where each order is in the dépôt — the « Livraison » column — before the rest)
  const tcols = useTabletCols(order.map((k) => COLS.find((c) => c.k === k)!).filter((c) => c && visible.has(c.k)), (c) => c.k, sub === 'confirmees' ? ['follow', ...CONF_USEFUL] : sub === 'attente' ? CONF_USEFUL_WAIT : CONF_USEFUL);
  const cols = tcols.cols;
  // « Score client » drawn: the score leaves the « Client » cell (it shows there again when the column is hidden)
  const scoreCol = cols.some((c) => c.k === 'score');
  const drag = colDrag(order, setOrder);
  // column widths: each user's own
  const wkeys = ['_exp', '_ck', ...cols.map((c) => c.k), '_act'];
  const [dens, setDens] = useDensity();
  const rs = useResizable(tc.widths, tc.setWidths, t('common.resizeCol'), wkeys, dens);
  const selected = rows.filter((r) => sel.has(rowKey(r)));
  // (« Toutes les boutiques »: its filters over every boutique count too)
  // (the dates are one filter: their first day counts)
  const nFilters = Object.entries(f).filter(([k, v]) => k !== 'to' && v !== undefined && v !== '').length + (combined?.filters?.count ?? 0);
  const clearFilters = () => {
    setF({});
    setPage(1);
    combined?.filters?.clear();
  };
  const shop = meta.data?.shopName ?? 'Pilotix';
  const tpl = meta.data?.whatsappTemplate ?? 'Bonjour {nom}, ici {boutique} à propos de votre commande {ref}.';
  const wa = (r: Row) => waHref(r.phone, tpl, { nom: r.customerName, boutique: r.seller?.name ?? shop, ref: r.ref });
  const setFilter = (p: Partial<Filters>) => {
    setF((cur) => ({ ...cur, ...p }));
    setPage(1);
  };
  const onSort = (k: SortKey) => {
    setSort((cur) => (cur.sort === k ? { sort: k, dir: cur.dir === 'asc' ? 'desc' : 'asc' } : { sort: k, dir: k === 'total' ? 'desc' : 'asc' }));
    setPage(1);
  };
  // the seller's confirmation agency, one line of « Assigner un agent » (owner's rule, 26 Nov 2026)
  const agencies = combined ? [] : (meta.data?.agencies ?? []);
  const giveAgency = async (rs: Held[], agencyId: number) => {
    try {
      const r = await rpc('orders.giveAgency', { ids: rs.map((x) => x.id), agencyId });
      toast(t('confirmation.givenAgency', { n: r.given, name: agencies.find((a) => a.id === agencyId)?.name ?? '' }), 'ok');
      setSel(new Set());
      qc.invalidateQueries();
    } catch (e: any) {
      toast(e.message, 'bad');
    }
  };
  // an order already being worked (« En cours »: tried, or not new any more) moved to someone else: the window asks
  // whether it goes as new (the owner, 8 Dec 2026, design 5)
  const [asNewAsk, setAsNewAsk] = useState<{ rs: Held[]; agentId: number } | null>(null);
  const assign = async (rs: Held[], agentId: number | null) => {
    const working = rs.filter((r) => r.agentId && r.agentId !== agentId && (r.attempts > 0 || !['new', 'to_check'].includes(r.confStatus)) && ['to_check', 'new', 'no_answer', 'busy', 'callback', 'postponed'].includes(r.confStatus));
    if (agentId !== null && working.length) {
      setAsNewAsk({ rs, agentId });
      return;
    }
    await giveNow(rs, agentId, false);
  };
  // « Assigner un manager » (the owner, 10 Dec 2026: two assignments): into the agent manager's box — never his agent box
  const giveManager = async (rs: Held[], managerId: number | null) => {
    try {
      if (combined) {
        const person = managerId === null ? null : agencyPeople.data?.[managerId - 1];
        const shops = [...new Set(rs.flatMap((r) => (r.seller ? [r.seller.id] : [])))];
        for (const seller of shops) {
          if (managerId !== null && !person?.at[seller]) {
            toast(t('agency.work.giveNotThere', { name: person?.name, sellers: rs.find((r) => r.seller?.id === seller)?.seller?.name }), 'bad');
            continue;
          }
          await rpc('orders.assignManager', { ids: rs.filter((r) => r.seller?.id === seller).map((r) => r.id), managerId: person?.at[seller] ?? null }, seller);
        }
      } else await rpc('orders.assignManager', { ids: rs.map((r) => r.id), managerId });
      const name = managerOpts.find((m) => m.id === managerId)?.name ?? '';
      toast(managerId ? t('confirmation.toManager', { n: rs.length, name }) : t('confirmation.managerOff', { n: rs.length }), 'ok');
      setSel(new Set());
      qc.invalidateQueries();
    } catch (e: any) {
      toast(e.message, 'bad');
    }
  };
  const giveNow = async (rs: Held[], agentId: number | null, asNew: boolean) => {
    try {
      if (combined) {
        const person = agentId === null ? null : agencyPeople.data?.[agentId - 1];
        const shops = [...new Set(rs.flatMap((r) => r.seller ? [r.seller.id] : []))];
        for (const seller of shops) {
          if (agentId !== null && !person?.at[seller]) {
            toast(t('agency.work.giveNotThere', { name: person?.name, sellers: rs.find((r) => r.seller?.id === seller)?.seller?.name }), 'bad');
            continue;
          }
          await rpc('orders.assignAgent', { ids: rs.filter((r) => r.seller?.id === seller).map((r) => r.id), agentId: person?.at[seller] ?? null, ...(asNew ? { asNew } : {}) }, seller);
        }
      } else {
        // « Désassigner » leaves the agency's orders with it: the seller takes them back by giving them to his people
        const mine = agentId === null && who.storeSide ? rs.filter((r) => !r.confAgencyId) : rs;
        if (!mine.length) {
          toast(t('confirmation.agencyKeeps'), 'bad');
          return;
        }
        await rpc('orders.assignAgent', { ids: mine.map((r) => r.id), agentId, ...(asNew ? { asNew } : {}) });
        rs = mine;
      }
      const name = options.find((a) => a.id === agentId)?.name;
      toast(agentId ? t('confirmation.assigned', { n: rs.length, name }) : t('confirmation.unassigned', { n: rs.length }), 'ok');
      setSel(new Set());
      qc.invalidateQueries();
    } catch (e: any) {
      toast(e.message, 'bad');
    }
  };
  // the red box over En cours (OldBox.tsx, the owner, 18 Dec 2026): « Voir » shows that person's orders there for more
  // than 36 h, again shows them all; « Donner à… » passes them to the same people as « Assigner »
  const seeing = (p: OldPerson) =>
    bucket === 'old' && (p.kind === 'agency' ? f.confAgencyId === p.id : p.kind === 'none' ? f.agentId === 'none' : f.agentId === p.id && f.confAgencyId === undefined);
  const [seen, setSeen] = useState<OldPerson | null>(null);
  const seeOld = (p: OldPerson) => {
    const off = seeing(p);
    setSeen(off ? null : p);
    setSideState('all');
    setFilter({ agentId: off || p.kind === 'agency' ? undefined : p.kind === 'none' ? 'none' : p.id!, confAgencyId: off || p.kind !== 'agency' ? undefined : p.id! });
    setBucket(off ? null : 'old');
  };
  /** the person shown has none left (given to someone else, or called): the whole list again, never an empty one */
  const oldLoaded = (people: OldPerson[]) => {
    if (seen && !people.some((p) => p.key === seen.key)) {
      if (seeing(seen)) seeOld(seen);
      else setSeen(null);
    }
  };
  const oldOptions = (p: OldPerson) =>
    assignPicks(t, {
      agencies: agencies.filter((a) => p.kind !== 'agency' || a.id !== p.id),
      agents: agentPick ? agentOpts.filter((a) => (combined ? agencyPeople.data?.[a.id - 1]?.key !== String(p.id) : p.kind !== 'agent' || a.id !== p.id)) : [],
      managers: managerOpts,
    });
  const giveOld = async (p: OldPerson, v: string) => {
    const held: Held[] = (p.at ?? [{ seller: undefined, ids: p.ids }]).flatMap((x) =>
      x.ids.map((id): Held => ({ id, seller: x.seller, agentId: p.kind === 'none' ? null : p.kind === 'agency' ? -1 : p.id, attempts: 1, confStatus: 'no_answer', confAgencyId: p.kind === 'agency' ? p.id : null })),
    );
    // the server takes 500 orders at once (an older shop can have more waiting): the oldest first, then again
    const rs = held.slice(0, 500);
    if (v.startsWith('a')) await giveAgency(rs, Number(v.slice(1)));
    else if (v.startsWith('m')) await giveManager(rs, Number(v.slice(1)));
    else await assign(rs, Number(v));
  };
  const doExport = async () => {
    try {
      const all = await rpc('confirmation.list', { sub, q: qd || undefined, ...f, status: (f.status as any) || undefined, sort, dir, page: 1, pageSize: REQUEST_LIMITS.rows, ...combined?.input });
      const H = ['ref', 'created', 'client', 'phone', 'phone2', 'wilaya', 'commune', 'address', 'desk', 'products', 'pieces', 'productsDa', 'feeDa', 'discount', 'totalDa', 'conf', 'follow', 'company', 'tracking', 'agent', 'deliveryNote'];
      downloadCsv(`confirmation-${sub}-${new Date().toISOString().slice(0, 10)}`, [
        H.map((h) => t(`confirmation.csv.${h}`)),
        ...all.rows.map((o) => [
          o.ref,
          dateTime(o.createdAt),
          o.customerName,
          o.phone,
          o.phone2 ?? '',
          wilayaName(o.wilayaId),
          o.commune,
          o.address,
          o.isStopdesk ? t('common.yes') : t('common.no'),
          o.items.map((i) => `${i.qty} × ${i.name}${i.variantTitle ? ` ${i.variantTitle}` : ''}`).join(' + '),
          o.items.reduce((s, i) => s + i.qty, 0),
          o.subtotal,
          o.deliveryFee,
          o.discount,
          o.total,
          t(`status.conf.${o.confStatus}`),
          o.followStatus ? t(`status.follow.${o.followStatus}`) : '',
          o.companyName ?? '',
          trackOf(o),
          who.conf(o) ?? '',
          o.deliveryNote ?? '',
        ]),
      ]);
      // more orders than one file takes: said, never silent
      if (all.cut || all.total > all.rows.length) toast(t('confirmation.exportCut', { n: all.rows.length }), 'bad', 9000);
    } catch (e: any) {
      toast(e.message, 'bad');
    }
  };

  const title = t(`confirmation.title.${sub}`);
  const colLabel = (k: ColKey) => t(`confirmation.col.${k}`);

  const cell = (r: Row, k: ColKey): ReactNode => {
    switch (k) {
      case 'order':
        return (
          <>
            <b className="ltr">{r.ref}</b>
            <small>{when(r.createdAt)}</small>
            {r.seller && (combined?.source?.(r.seller) ?? <small>{r.seller.name}</small>)}
          </>
        );
      case 'source':
        return <OriginChip o={r} />;
      case 'tracking':
        return <CopyCode code={trackOf(r)} />;
      case 'creator':
        // the customer, Dellal, Pilotix or the person who typed it (never the account Pilotix acts with)
        return makerName(t, r);
      case 'channel':
        return t(`status.channel.${r.channel}`, { defaultValue: r.channel });
      case 'product':
        return (
          <div className="px-clamp">
            <div className="qprod">{namesOf(r.items)}</div>
          </div>
        );
      case 'variant':
        return <div className="px-clamp">{variantsOf(r.items)}</div>;
      case 'sku':
        return r.skus.join(', ') || '—';
      case 'name':
        return (
          <>
            <b>{r.customerName}</b>
            {r.clientScore && !scoreCol && <ScoreChip s={r.clientScore} short />}
            {r.possibleDuplicate && <DoublonFlag o={r} label={t('confirmation.dup')} />}
            {r.blacklisted && <span className="flag">{t('confirmation.blacklist')}</span>}
          </>
        );
      case 'score':
        return <ScoreCell o={r} />;
      case 'phone':
        return <PhoneCell order={r} />;
      case 'wilaya':
        return wilayaName(r.wilayaId);
      case 'commune':
        return r.commune || '—';
      case 'manager': {
        // its agent manager's box (an older order: its agent's chef); the seller sees his agency's orders as the agency's
        if (who.confAgency(r) || !r.managerName) return <span className="muted">—</span>;
        // ✕ empties the box (an older order held by its manager as its agent: takes it back) — once confirmed, only the
        // administrator (the owner, 11 Dec 2026: the box is the pay; the server says the same)
        const off = !manager || lockedFor(r) ? undefined : r.agentIsManager ? () => assign([r], null) : r.confManagerId ? () => giveManager([r], null) : undefined;
        return <RemovableChip name={r.managerName} tone="mgr" removeLabel={t('confirmation.removeManager')} onRemove={off} />;
      }
      case 'agent': {
        // the seller never sees his agency's agents: its orders show the agency (taken back from « Assigner un agent »)
        const ag = who.confAgency(r);
        if (ag) return <AgencyChip name={ag} />;
        // in its manager's box, not given to an agent yet (« à donner »)
        if ((r.agentId && r.agentIsManager) || (!r.agentId && r.confManagerId)) return <span className="muted">— {t('confirmation.toGive')}</span>;
        return r.agentId ? <RemovableChip name={r.agentName ?? '—'} removeLabel={t('confirmation.removeAgent')} onRemove={manager && !lockedFor(r) ? () => assign([r], null) : undefined} /> : <span className="muted">—</span>;
      }
      case 'fagent':
        return who.storeSide && r.followAgencyId ? <AgencyChip name={who.follow(r)!} /> : <RemovableChip name={who.follow(r)} />;
      case 'total':
        return <span className="ltr">{da(r.total)}</span>;
      case 'chrono':
        return r.deadline || r.rotateAt || r.old ? (
          <span className="bj-clocks">
            {r.deadline && <Countdown d={r.deadline} short />}
            <RotateChip at={r.rotateAt} />
            {r.old && <SinceTag at={r.since} />}
          </span>
        ) : (
          <span className="muted">—</span>
        );
      case 'tries':
        // the try, then what happens next (« Rappel 18:00 », « Occupé »: actions, not statuses — 25 Nov 2026)
        return (
          <span className="cftries">
            {/* (each row: its own shop's number, « Tous les vendeurs » and « Toutes les boutiques » mix shops) */}
            <TryDots made={r.attempts} max={r.tries ?? list.data?.tries ?? 3} />
            <NextAction status={r.confStatus} nextCallAt={r.nextCallAt} lastBusy={r.lastBusy} />
          </span>
        );
      case 'time':
        return <LastCallCell at={r.lastRecordedCallAt} />;
      case 'created':
        return when(r.createdAt);
      case 'stock':
        return r.stock === null ? <span className="muted">—</span> : <span className={`badge t-${r.stock === 'ok' ? 'ok' : 'bad'}`}>{t(`confirmation.stock.${r.stock}`)}</span>;
      case 'desk':
        return r.isStopdesk ? <span className="badge t-info">{t('confirmation.desk')}</span> : <span className="muted">{t('confirmation.home')}</span>;
      case 'passed':
        return (
          <HistoryButton orderId={r.id} refLabel={r.ref} className="px-histcell" title={t('confirmation.hist.open', { ref: r.ref })} label={[...r.passed.map((s) => t(`status.conf.${s}`)), t('confirmation.hist.open', { ref: r.ref })].join(' ')}>
            <Icon name="history" />
            {r.passed.length ? (
              <span className="px-passed">
                {r.passed.map((s, k) => (
                  <StatusBadge key={k} kind="conf" status={s} />
                ))}
              </span>
            ) : (
              <span className="muted">{t('confirmation.hist.see')}</span>
            )}
          </HistoryButton>
        );
      case 'confirmed':
        return when(r.confirmedAt);
      case 'follow':
        return (
          <>
            {/* Confirmées: its stage in the dépôt (Sans stock, À préparer, Préparée, Partie: the words of its counters) */}
            {sub === 'confirmees' ? <StageTag o={r} /> : <StatusBadge kind="follow" status={r.followStatus} sub={r.subStatus} />}
            {r.companyName && (
              <small>
                {r.companyName}
                {trackOf(r) && (
                  <>
                    {' · '}
                    <CopyCode code={trackOf(r)} />
                  </>
                )}
              </small>
            )}
          </>
        );
      case 'next':
        return r.nextCallAt ? (
          <>
            {when(r.nextCallAt)}
            {Date.parse(r.nextCallAt) <= Date.now() && <small>{t('confirmation.callNow')}</small>}
          </>
        ) : (
          '—'
        );
      case 'status': {
        const cur: StatusChoice = r.confStatus === 'no_answer' ? (`try${Math.min(ORDER_LIMITS.tryMax, Math.max(1, r.attempts))}` as StatusChoice) : r.confStatus;
        return <span className={`badge t-${toneOf(cur)}`}>{currentLabel(t, r.confStatus, r.attempts)}</span>;
      }
    }
  };

  /** Opens one order in the table and brings it under the header; the others close. */
  const openOnly = (id: string | null) => {
    setOpen(id === null ? new Set() : new Set([id]));
    if (id === null) return;
    setTimeout(() => {
      const tr = document.querySelector(`tr[data-oid="${id}"]`);
      if (tr) window.scrollTo({ top: tr.getBoundingClientRect().top + window.scrollY - 76, behavior: 'smooth' });
    }, 60);
  };
  /** « Commande suivante »: the server picks the next order to call and keeps it for me 10 minutes (orders.next), so
   *  two agents never get the same customer; it opens in the table when it is on this page, else on its own. */
  const nextSkip = useRef<number[]>([]);
  const nextBusy = useRef(false);
  const goNext = async (fromKey?: string) => {
    if (combined) { openOnly(null); setShowCombinedFocus(true); return; }
    const fromId = rows.find((r) => rowKey(r) === fromKey)?.id;
    if (nextBusy.current) return;
    nextBusy.current = true;
    try {
      if (fromId !== undefined) nextSkip.current.push(fromId);
      const r = await rpc('orders.next', { skip: nextSkip.current.slice(-200) });
      if (!r.id) {
        openOnly(null);
        toast(t('confirmation.noNext'), 'ok');
        return;
      }
      nextSkip.current.push(r.id);
      if (rows.some((x) => x.id === r.id)) openOnly(rowKey({ id: r.id }));
      else {
        openOnly(null);
        setFocus(r.id);
      }
    } catch (e: any) {
      toast(e.message, 'bad');
    } finally {
      nextBusy.current = false;
    }
  };
  const toggleOpen = (id: string) => setOpen((s) => s.has(id) ? new Set() : new Set([id]));
  const allOn = rows.length > 0 && rows.every((r) => sel.has(rowKey(r)));
  const canNext = (sub === 'nouvelles' || sub === 'attente') && has('confirmation');
  /** an agent sees only the orders given to him; managers and the owner see more (an agency's chiefs: all of its own) */
  const seesAll = manager;

  return (
    <>
      {showCombinedFocus && combined?.next(() => setShowCombinedFocus(false))}
      {focus !== null && <Focus initialId={focus === 'ask' ? null : focus} onClose={() => setFocus(null)} />}
      {/* the page around this table takes the whole width of the screen, like every page (styles/legacy.css › .page) */}
      <div className={`card qcard px-d-${dens}`}>
        <div className={`card-head px-qhead${showAssign ? ' px-ahead' : ''}`}>
          <h2>
            {title} <span className={`badge t-${SUB_TONE[sub]} ltr`}>{n(list.data?.total ?? 0)}</span>
            <Help text={t(`confirmation.help.${sub}`)} label={title} />
          </h2>
          {showAssign && <AssignSwitch value={side} onChange={setSide} counts={list.data?.assign} />}
          <div className="row">
            {combined?.chip}
            {!combined && has('confirmation') && !session?.profile.agencyId && rightOn('act:orders.create') && (
              <button type="button" className="btn primary" onClick={() => openOrderForm({ onSaved: () => qc.invalidateQueries() })}>
                + {t('confirmation.newOrder')}
              </button>
            )}
            {/* no « Commande suivante » button (the owner, 27 Nov 2026): agents open their orders from the list; a call
                saved still opens the next one (goNext) */}
          </div>
        </div>
        {combined?.bar}
        <Toolbar
          rows={selected}
          manager={manager}
          agents={agentPick ? agentOpts : []}
          managers={managerOpts}
          onManager={(rs, id) => giveManager(rs, id)}
          agencies={agencies}
          waHref={wa}
          onClear={() => setSel(new Set())}
          onAssign={assign}
          onGiveAgency={giveAgency}
          onBlock={combined ? undefined : () => setBlockAsk(selected)}
          onDelete={!combined && session?.isAdmin ? () => setDelAsk(selected) : undefined}
          // a confirmation agency's agent does not make orders in the store
          onDuplicate={combined || session?.profile.agencyId ? undefined : async () => {
            try {
              const r = await rpc('orders.duplicate', { ids: [selected[0].id] });
              toast(t('confirmation.duplicated', { ref: selected[0].ref }), 'ok');
              qc.invalidateQueries();
              if (r.ids[0]) openOrderForm({ orderId: r.ids[0], onSaved: () => qc.invalidateQueries() });
            } catch (e: any) {
              toast(e.message, 'bad');
            }
          }}
        />
        <div className="px-qtools">
          <label className="px-qsearch">
            <Icon name="search" />
            <input type="search" placeholder={t('confirmation.searchPh')} aria-label={t('common.search')} value={q} onChange={(e) => setQ(e.target.value)} />
          </label>
          <div className="px-qbtns">
            <button type="button" className={`px-qb px-qb-l ${panel === 'f' || nFilters ? 'on' : ''}`} aria-expanded={panel === 'f'} onClick={() => setPanel(panel === 'f' ? null : 'f')}>
              <Icon name="filter" />
              <span className="px-qb-tx">{t('common.filters')}</span>
              {nFilters ? <b className="px-qb-n">{nFilters}</b> : null}
            </button>
            {/* the best customers first (a customer known good, then a new one, then the ones to watch); again: back to the clock */}
            <button
              type="button"
              className={`px-qb px-qb-l ${sort === 'score' ? 'on' : ''}`}
              aria-pressed={sort === 'score'}
              title={t('confirmation.bestFirstHelp')}
              onClick={() => {
                setSort(sort === 'score' ? DEFAULT_SORT[sub] : { sort: 'score', dir: 'desc' });
                setPage(1);
              }}
            >
              <Icon name="medal" />
              <span className="px-qb-tx">{t('confirmation.bestFirst')}</span>
            </button>
            <DensitySwitch value={dens} onChange={setDens} />
            <ColumnMenu
              order={order}
              onOrder={setOrder}
              cols={COLS.map((c) => ({ k: c.k, label: colLabel(c.k) }))}
              visible={visible}
              onChange={tc.setVisible}
              onReset={tc.reset}
              presetId={tc.presetId}
              teamId={tc.teamId}
              presetShows={tc.presetShows}
              onPreset={tc.applyPreset}
              widthsSet={Object.keys(tc.widths).length > 0}
              onResetWidths={tc.resetWidths}
              open={panel === 'c'}
              onToggle={() => setPanel(panel === 'c' ? null : 'c')}
            />
            <TabletColsButton more={tcols.more} all={tcols.all} toggle={tcols.toggle} />
            {/* export: the seller and the admins only (owner, 25 Nov 2026) */}
            {rightOn('act:orders.export') && seesAllNow && (
              <button type="button" className="px-qb px-qb-dl" title={t('common.export')} aria-label={t('common.export')} onClick={doExport}>
                <Icon name="download" />
              </button>
            )}
            <button type="button" className={`px-qb ${list.isFetching ? 'spin' : ''}`} title={t('confirmation.refresh')} aria-label={t('confirmation.refresh')} onClick={() => list.refetch()}>
              <Icon name="refresh" />
            </button>
            <span className="px-qrange ltr">
              {list.data?.total ? `${(page - 1) * size + 1}–${Math.min(page * size, list.data.total)} / ${list.data.total}` : '0'}
            </span>
            <button type="button" className="px-qb" disabled={page <= 1} aria-label={t('common.prev')} title={t('common.prev')} onClick={() => setPage(page - 1)}>
              <Icon name="chevl" />
            </button>
            <button type="button" className="px-qb" disabled={page >= Math.max(1, Math.ceil((list.data?.total ?? 0) / size))} aria-label={t('common.next')} title={t('common.next')} onClick={() => setPage(page + 1)}>
              <Icon name="chevr" />
            </button>
          </div>
        </div>
        {panel === 'f' && (
          // (« open »: on a phone, the shared filter fields — « more-f », as « Agent » — show only in an open bar)
          <div className="filters qpanel open">
            {combined?.filters ? (
              // « Toutes les boutiques »: each boutique's agents, teams and products (wilayas and channels are the same)
              combined.filters.fields(['agent', 'team', 'product', 'wilaya', 'channel'])
            ) : (
              <>
                <Field label={t('confirmation.f.wilaya')}>
                  <select value={f.wilayaId ?? ''} onChange={(e) => setFilter({ wilayaId: e.target.value ? Number(e.target.value) : undefined })}>
                    <option value="">{t('confirmation.f.allF')}</option>
                    {WILAYAS.map((_, i) => (
                      <option key={i + 1} value={i + 1}>
                        {wilaya(i + 1)}
                      </option>
                    ))}
                  </select>
                </Field>
                {/* « Agent »: the owner's rule (30 Nov 2026) — the seller his people and his agency (one line), a manager
                    his team and himself, an agency's chiefs its people (« Tous les vendeurs » too), an agent none */}
                <AgentFilter
                  kind="conf"
                  label={t('confirmation.col.agent')}
                  value={f.confAgencyId ? `agency:${f.confAgencyId}` : f.agentId !== undefined ? String(f.agentId) : ''}
                  onChange={(v) => {
                    if (v) setSideState('all');
                    setFilter({ agentId: v === 'none' ? 'none' : v && !agencyPick(v) ? Number(v) : undefined, confAgencyId: agencyPick(v) ?? undefined });
                  }}
                />
                {(managerFilterOpts.length > 0 || !!f.managerId) && (
                  <Field label={t('confirmation.col.manager')}>
                    <select value={f.managerId ?? ''} onChange={(e) => setFilter({ managerId: e.target.value ? Number(e.target.value) : undefined })}>
                      <option value="">{t('confirmation.f.allM')}</option>
                      {managerFilterOpts.map((m) => (
                        <option key={m.id} value={m.id}>
                          {m.name}
                        </option>
                      ))}
                    </select>
                  </Field>
                )}
                {(meta.data?.teams.length ?? 0) > 0 && (
                  <Field label={t('confirmation.f.team')}>
                    <select value={f.teamId ?? ''} onChange={(e) => setFilter({ teamId: e.target.value || undefined })}>
                      <option value="">{t('confirmation.f.allT')}</option>
                      {meta.data?.teams.map((x) => (
                        <option key={x.id} value={x.id}>
                          {x.id === 'none' ? t('dashboard.tb.noManager') : x.name}
                        </option>
                      ))}
                    </select>
                  </Field>
                )}
                <Field label={t('confirmation.f.product')}>
                  <select value={f.productId ?? ''} onChange={(e) => setFilter({ productId: e.target.value ? Number(e.target.value) : undefined, variantId: undefined })}>
                    <option value="">{t('confirmation.f.allP')}</option>
                    {catalog.data?.map((p) => (
                      <option key={p.id} value={p.id}>
                        {p.name}
                      </option>
                    ))}
                  </select>
                </Field>
                <Field label={t('confirmation.f.variant')}>
                  <select value={f.variantId ?? ''} disabled={!f.productId} title={f.productId ? undefined : t('confirmation.f.pickP')} onChange={(e) => setFilter({ variantId: e.target.value ? Number(e.target.value) : undefined })}>
                    <option value="">{f.productId ? t('confirmation.f.allV') : t('confirmation.f.pickP')}</option>
                    {catalog.data
                      ?.find((p) => p.id === f.productId)
                      ?.variants.map((v) => (
                        <option key={v.id} value={v.id}>
                          {v.title || v.sku}
                        </option>
                      ))}
                  </select>
                </Field>
                <Field label={t('confirmation.col.channel')}>
                  <select value={f.channel ?? ''} onChange={(e) => setFilter({ channel: (e.target.value || undefined) as SalesChannel | undefined })}>
                    <option value="">{t('common.all')}</option>
                    {SALES_CHANNELS.map((c) => (
                      <option key={c} value={c}>
                        {t(`status.channel.${c}`)}
                      </option>
                    ))}
                  </select>
                </Field>
              </>
            )}
            {/* no « Score client » filter (the owner, 30 Nov 2026: not needed; the « Score client » column stays) */}
            {sub !== 'nouvelles' && (
              <Field label={t('confirmation.col.status')}>
                <select value={f.status ?? ''} onChange={(e) => setFilter({ status: e.target.value || undefined })}>
                  <option value="">{t(`confirmation.f.allSt.${sub}`)}</option>
                  {SUB_STATUSES[sub].map((s) => (
                    <option key={s} value={s}>
                      {/* (a « Tentative »: its only status while it waits — « Rappel » and « Occupé » are actions) */}
                      {s === 'no_answer' ? t('orders.f.attempt') : t(`status.conf.${s}`)}
                    </option>
                  ))}
                </select>
              </Field>
            )}
            {combined?.filters ? (
              combined.filters.fields(['dates'])
            ) : (
              <DateFilters from={f.from ?? ''} to={f.to ?? ''} onChange={(d) => setFilter({ from: d.from || undefined, to: d.to || undefined })} />
            )}
            {nFilters > 0 && (
              <button type="button" className="btn ghost" onClick={clearFilters}>
                {t('confirmation.f.clear')}
              </button>
            )}
          </div>
        )}
        {/* who leads, En cours: who holds the orders there for too long (not on a seller's « Toutes les boutiques ») */}
        {sub === 'attente' && manager && <OldBox options={oldOptions} onGive={(p, v) => void giveOld(p, v)} onSee={seeOld} seeing={seeing} onLoaded={oldLoaded} />}
        {counters}
        {list.error ? (
          <ErrorBox error={list.error} onRetry={() => list.refetch()} />
        ) : !list.data ? (
          <Skeleton kind={phone ? 'cards' : 'table'} />
        ) : (
          <>
            {phone ? (
              <>
                {/* the counters above replace the small « N en retard · N à traiter » badges; « Assigner » several
                    orders at once stays (the managers, the owner, an agency's chiefs) */}
                {manager && (picking || rows.length > 0) && (
                  <div className="pxp-sum">
                    <PickToggle
                      on={picking}
                      allOn={allOn}
                      onToggle={() => {
                        setPicking((v) => !v);
                        setSel(new Set());
                      }}
                      onAll={() => setSel(allOn ? new Set() : new Set(rows.map(rowKey)))}
                    />
                  </div>
                )}
                <PhoneCards
                  rows={rows}
                  empty={canNext && !seesAll ? t('confirmation.mineEmpty') : t('confirmation.ph.empty')}
                  onOpen={(id) => setOpen(new Set([id]))}
                  pick={picking ? { picked: sel, toggle: (id) => setSel((s) => (s.has(id) ? (s.delete(id), new Set(s)) : new Set(s).add(id))) } : undefined}
                  showAgent={manager}
                  rowKey={rowKey}
                  edit={sub === 'confirmees'}
                  stages={sub === 'confirmees'}
                  dots={sub === 'attente' ? list.data.tries ?? 3 : undefined}
                />
                {picking && (
                  <PickBar
                    n={selected.length}
                    // the seller's agency first (its orders go to the agency, never to one of its agents), then his team
                    options={assignPicks(t, { agencies, agents: agentPick ? agentOpts : [], managers: managerOpts })}
                    placeholderHidden
                    anyAgent={selected.some((r) => r.agentId && !who.confAgency(r))}
                    onGive={(v) => (v?.startsWith('a') ? giveAgency(selected, Number(v.slice(1))) : v?.startsWith('m') ? giveManager(selected, Number(v.slice(1))) : assign(selected, v ? Number(v) : null))}
                  />
                )}
                {(() => {
                  const cur = rows.find((r) => open.has(rowKey(r)));
                  if (!cur) return null;
                  const card = <PhoneOrder order={cur} onClose={() => setOpen(new Set())} onDone={() => void goNext(rowKey(cur))} />;
                  return cur.seller ? <SellerScope seller={cur.seller.id}>{card}</SellerScope> : card;
                })()}
              </>
            ) : (
            <div className="tbl-wrap" ref={rs.wrapRef}>
              <table className={`tbl qtbl${rs.fixed ? ' px-fixed' : ''}`} style={rs.tableStyle()}>
                {rs.cols()}
                <thead>
                  <tr>
                    <th className="ck" data-col="_exp">
                      <span className="sr-only">{t('confirmation.detail')}</span>
                    </th>
                    <th className="ck" data-col="_ck">
                      <input type="checkbox" aria-label={t('confirmation.selectAll')} checked={allOn} onChange={(e) => setSel(e.target.checked ? new Set(rows.map(rowKey)) : new Set())} />
                    </th>
                    {cols.map((c) =>
                      c.sort ? (
                        <SortTh key={c.k} k={c.sort} sort={sort} dir={dir} onSort={onSort} num={c.k === 'total'} extra={{ ...drag(c.k), title: t('common.dragCol'), className: 'px-drag' }} after={rs.handle(c.k)}>
                          {colLabel(c.k)}
                        </SortTh>
                      ) : (
                        <th key={c.k} {...drag(c.k)} title={t('common.dragCol')} className={`px-drag ${c.k === 'total' ? 'num' : ''}`}>
                          {colLabel(c.k)}
                          {rs.handle(c.k)}
                        </th>
                      ),
                    )}
                    <th data-col="_act" />
                  </tr>
                </thead>
                <tbody>
                  {!rows.length && (
                    <tr>
                      <td colSpan={cols.length + 3} className="empty">
                        {canNext && !seesAll ? t('confirmation.mineEmpty') : t(`confirmation.empty.${sub}`)}
                      </td>
                    </tr>
                  )}
                  {rows.map((r) => {
                    const op = open.has(rowKey(r));
                    return (
                      <Fragment key={rowKey(r)}>
                        <tr
                          className={`clickable ${r.old ? 'is-old ' : ''}${sel.has(rowKey(r)) ? 'qsel' : ''}`}
                          data-oid={rowKey(r)}
                          onClick={(e) => {
                            if ((e.target as HTMLElement).closest('a,button,input,select,label')) return;
                            toggleOpen(rowKey(r));
                          }}
                        >
                          <td className="ck qexp">
                            <button type="button" className="icon-btn qic" aria-expanded={op} aria-label={t(op ? 'confirmation.hideDetail' : 'confirmation.showDetail', { ref: r.ref })} onClick={() => toggleOpen(rowKey(r))}>
                              <Icon name="chevron" />
                            </button>
                          </td>
                          <td className="ck">
                            <input
                              type="checkbox"
                              aria-label={t('confirmation.select', { ref: r.ref })}
                              checked={sel.has(rowKey(r))}
                              onChange={(e) => setSel((s) => (e.target.checked ? new Set(s).add(rowKey(r)) : (s.delete(rowKey(r)), new Set(s))))}
                            />
                          </td>
                          {cols.map((c) => (
                            <td key={c.k} data-l={colLabel(c.k)} className={`px-c-${c.k} ${c.k === 'total' ? 'num' : c.k === 'product' ? 'wide px-cw' : ''}`}>
                              {r.seller ? <SellerScope seller={r.seller.id} ambient={false}>{cell(r, c.k)}</SellerScope> : cell(r, c.k)}
                            </td>
                          ))}
                          <td className="qact" data-l="">
                            <div className="qrowacts">
                              <ScopedRow seller={r.seller}><HistoryButton orderId={r.id} refLabel={r.ref} className="qo qo-hist" title={t('confirmation.hist.open', { ref: r.ref })}>
                                <Icon name="history" />
                              </HistoryButton></ScopedRow>
                              <button type="button" className={`qo qo-edit${sub === 'confirmees' ? ' qo-ink' : ''}`} aria-label={t('confirmation.editRef', { ref: r.ref })} title={t('confirmation.edit')} onClick={() => openOrderForm({ orderId: r.id, onSaved: () => qc.invalidateQueries() }, r.seller?.id)}>
                                <Icon name="pencil" />
                              </button>
                              {/* Confirmées: ✕ cancels after asking why, like on a phone (« Annuler une commande », before the parcel leaves) */}
                              {sub === 'confirmees' && rightOn('act:orders.cancel') && notShipped(r) && (
                                <button type="button" className="qo qo-x" aria-label={`${t('confirmation.ph.cancelOrder')} ${r.ref}`} title={t('confirmation.ph.cancelOrder')} onClick={() => setCancelling(r)}>
                                  <Icon name="x" />
                                </button>
                              )}
                            </div>
                          </td>
                        </tr>
                        {op && (
                          <tr className="qdetail">
                            <td colSpan={cols.length + 3} className="wide">
                              <ScopedRow seller={r.seller} active><Detail order={r} onDone={() => void goNext(rowKey(r))} onMessageDone={() => openOnly(null)} /></ScopedRow>
                            </td>
                          </tr>
                        )}
                      </Fragment>
                    );
                  })}
                </tbody>
              </table>
            </div>
            )}
            <Pager
              page={page}
              pageSize={size}
              total={list.data.total}
              onPage={setPage}
              onSize={(s) => {
                setSize(s);
                store.set('conf-size', String(s));
                setPage(1);
              }}
            />
          </>
        )}
      </div>
      {/* next to the other questions of this page (outside the card), like « Supprimer » */}
      {cancelling && <CancelAskFor o={cancelling} onClose={() => setCancelling(null)} />}
      {asNewAsk && (
        <AsNewDialog
          n={asNewAsk.rs.length}
          name={combined ? (agencyPeople.data?.[asNewAsk.agentId - 1]?.name ?? '') : (options.find((a) => a.id === asNewAsk.agentId)?.name ?? '')}
          onClose={() => setAsNewAsk(null)}
          onConfirm={async (asNew) => {
            await giveNow(asNewAsk.rs, asNewAsk.agentId, asNew);
            setAsNewAsk(null);
          }}
        />
      )}
      {delAsk && (
        <Modal
          title={t('confirmation.del.title', { count: delAsk.length })}
          className="conf-modal"
          onClose={() => setDelAsk(null)}
          footer={
            <>
              <button type="button" className="btn" onClick={() => setDelAsk(null)}>
                {t('common.cancel')}
              </button>
              <button
                type="button"
                className="btn danger"
                onClick={async () => {
                  try {
                    const r = await rpc('orders.delete', { ids: delAsk.map((x) => x.id) });
                    toast(t('confirmation.del.done', { count: r.deleted }), 'ok');
                    setSel(new Set());
                    qc.invalidateQueries();
                  } catch (e: any) {
                    toast(e.message, 'bad');
                  }
                  setDelAsk(null);
                }}
              >
                {t('confirmation.del.ok')}
              </button>
            </>
          }
        >
          <p>{t('confirmation.del.text', { refs: delAsk.map((r) => r.ref).join(', ') })}</p>
        </Modal>
      )}
      {blockAsk && (
        <Modal
          title={t('confirmation.block.title', { n: new Set(blockAsk.map((r) => r.phone)).size })}
          className="conf-modal"
          onClose={() => setBlockAsk(null)}
          footer={
            <>
              <button type="button" className="btn" onClick={() => setBlockAsk(null)}>
                {t('common.cancel')}
              </button>
              <button
                type="button"
                className="btn danger"
                onClick={async () => {
                  try {
                    const r = await rpc('confirmation.block', { ids: blockAsk.map((x) => x.id) });
                    toast(r.shared?.length ? `${t('confirmation.block.done', { n: r.customers })} · ${t('clients.alsoIn', { list: r.shared.join(', ') })}` : t('confirmation.block.done', { n: r.customers }), 'ok');
                    setSel(new Set());
                    qc.invalidateQueries();
                  } catch (e: any) {
                    toast(e.message, 'bad');
                  }
                  setBlockAsk(null);
                }}
              >
                {t('confirmation.block.ok')}
              </button>
            </>
          }
        >
          <p>{t('confirmation.block.text')}</p>
        </Modal>
      )}
    </>
  );
}

function ScopedRow({ seller, active = false, children }: { seller?: Source; active?: boolean; children: ReactNode }) {
  return seller ? <SellerScope seller={seller.id} ambient={active}>{children}</SellerScope> : <>{children}</>;
}

/** The ".qacts" toolbar above the list. */
function Toolbar(p: {
  rows: Row[];
  manager: boolean;
  agents: { id: number; name: string }[];
  /** « Assigner un manager » (the owner's design 1, 9 Dec 2026): the chefs d'équipe; none: no button */
  managers?: { id: number; name: string }[];
  /** into the manager's box (orders.assignManager), never as the agent */
  onManager?: (rows: Row[], managerId: number) => void;
  waHref: (r: Row) => string;
  onClear: () => void;
  onAssign: (rows: Row[], id: number | null) => void;
  /** the seller's confirmation agency (« The Closer »): its orders go to it, never to one of its agents */
  agencies?: { id: number; name: string }[];
  onGiveAgency?: (rows: Row[], agencyId: number) => void;
  onBlock?: () => void;
  onDelete?: () => void;
  onDuplicate?: () => void;
}) {
  const { t } = useTranslation();
  const nSel = p.rows.length;
  const one = nSel === 1 ? p.rows[0] : null;
  const none = nSel === 0;
  const tip = t('confirmation.tb.tipNone');
  const tipOne = t('confirmation.tb.tipOne');
  // the admin with managers gives to them or to his agency only (the owner, 10 Dec 2026): the agency joins that menu
  const agencyUp = !p.agents.length && !!p.managers?.length;
  // the bar measures itself: when the labels don't fit on one line, the small buttons become icons
  const barRef = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const el = barRef.current;
    if (!el) return;
    const check = () => {
      el.classList.remove('qa-compact', 'qa-two');
      const over = () => el.scrollWidth > el.clientWidth + 1;
      if (over()) el.classList.add('qa-compact');
      if (over()) el.classList.add('qa-two');
    };
    check();
    const ro = new ResizeObserver(check);
    ro.observe(el);
    return () => ro.disconnect();
  // (the menus' people come later: the bar measures itself again then — « Assigner un manager » can make it wrap)
  }, [nSel, p.manager, !!p.onDelete, p.managers?.length ?? 0, p.agents.length, p.agencies?.length ?? 0]);
  return (
    <div ref={barRef} className="qacts" role="toolbar" aria-label={t('confirmation.tb.label')}>
      <span className={`qa-info ${nSel ? 'on' : ''}`}>
        {nSel ? t('confirmation.tb.selected', { count: nSel }) : t('confirmation.tb.none')}
        {nSel > 0 && (
          <button type="button" className="linkish" onClick={p.onClear}>
            {t('common.unselect')}
          </button>
        )}
      </span>
      <span className="qa-grp">
        {p.manager && !!p.managers?.length && (
          <label className={`btn small qa-btn qa-wrap qa-mgr ${none ? 'is-dis' : ''}`} title={none ? tip : t('confirmation.tb.assignManager')}>
            <span className="qa-ic">
              <Icon name="usercog" />
            </span>
            <select
              className="qa-sel"
              aria-label={t('confirmation.tb.assignManager')}
              disabled={none}
              value=""
              onChange={(e) => {
                const raw = e.target.value;
                if (raw.startsWith('a')) {
                  const ag = Number(raw.slice(1));
                  if (ag) p.onGiveAgency?.(p.rows, ag);
                  return;
                }
                const v = Number(raw);
                if (v) p.onManager?.(p.rows, v);
              }}
            >
              <option value="" hidden>
                {t('confirmation.tb.assignManager')}
              </option>
              <AssignOptions to={{ agencies: agencyUp ? p.agencies ?? [] : [], agents: p.managers }} peopleGroup={t('confirmation.tb.managerGroup')} />
            </select>
          </label>
        )}
        {/* (none for the admin when the team has managers: they give to their agents) */}
        {p.manager && (p.agents.length > 0 || (!agencyUp && !!p.agencies?.length)) && (
          <label className={`btn small qa-btn qa-wrap ${none ? 'is-dis' : ''}`} title={none ? tip : t('confirmation.tb.assign')}>
            <span className="qa-ic">
              <Icon name="userplus" />
            </span>
            <select
              className="qa-sel"
              aria-label={t('confirmation.tb.assign')}
              disabled={none}
              value=""
              onChange={(e) => {
                const raw = e.target.value;
                if (raw.startsWith('a')) {
                  const ag = Number(raw.slice(1));
                  if (ag) p.onGiveAgency?.(p.rows, ag);
                  return;
                }
                const v = Number(raw);
                if (v) p.onAssign(p.rows, v);
              }}
            >
              <option value="" hidden>
                {t('confirmation.tb.assign')}
              </option>
              <AssignOptions to={{ agencies: p.agencies ?? [], agents: p.agents }} />
            </select>
          </label>
        )}
        {p.manager && (
          <button type="button" className="btn small qa-btn qa-danger" aria-label={t('confirmation.tb.removeAgent')} disabled={none || !p.rows.some((r) => r.agentId)} title={none ? tip : t('confirmation.tb.removeAgent')} onClick={() => p.onAssign(p.rows, null)}>
            <span className="qa-ic">
              <Icon name="userminus" />
            </span>
            <span className="qa-tx">{t('confirmation.tb.removeAgent')}</span>
          </button>
        )}
      </span>
      <span className="qa-grp">
        {p.onDuplicate && <button type="button" className="btn small qa-btn" aria-label={t('confirmation.tb.duplicate')} disabled={!one} title={one ? t('confirmation.tb.duplicate') : tipOne} onClick={p.onDuplicate}>
          <span className="qa-ic">
            <Icon name="copy" />
          </span>
          <span className="qa-tx">{t('confirmation.tb.duplicate')}</span>
        </button>}
        {/* a hidden number (3 days after the order is over: oldphones.ts) has nobody to write to */}
        {one && one.phone ? (
          <a className="btn small qa-btn" aria-label={t('confirmation.tb.send')} title={t('confirmation.tb.send')} href={p.waHref(one)} target="_blank" rel="noopener">
            <span className="qa-ic">
              <Icon name="message" />
            </span>
            <span className="qa-tx">{t('confirmation.tb.send')}</span>
          </a>
        ) : (
          <button type="button" className="btn small qa-btn" aria-label={t('confirmation.tb.send')} disabled title={one ? t('orders.phoneHiddenS') : tipOne}>
            <span className="qa-ic">
              <Icon name="message" />
            </span>
            <span className="qa-tx">{t('confirmation.tb.send')}</span>
          </button>
        )}
        {p.onBlock && <button type="button" className="btn small qa-btn" aria-label={t('confirmation.tb.block')} disabled={none} title={none ? tip : t('confirmation.tb.block')} onClick={p.onBlock}>
          <span className="qa-ic">
            <Icon name="ban" />
          </span>
          <span className="qa-tx">{t('confirmation.tb.block')}</span>
        </button>}
      </span>
      {p.onDelete && (
        <span className="qa-grp qa-end">
          <button type="button" className="btn small qa-btn qa-del" aria-label={t('confirmation.tb.delete')} disabled={none} title={none ? tip : t('confirmation.tb.delete')} onClick={p.onDelete}>
            <span className="qa-ic">
              <Icon name="trash" />
            </span>
            <span className="qa-tx">{t('confirmation.tb.delete')}</span>
          </button>
        </span>
      )}
    </div>
  );
}

