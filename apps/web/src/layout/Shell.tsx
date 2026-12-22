import { CALLERS, cmOnly, CONF_DONE_BAD, CONF_TODO, Language, LANGUAGES, LOOKUP_DIGITS, lookupDigits, lookupReady, normalizePhone, CONF_CONFIRMED, FOLLOW_TO_PREPARE, sellsService } from '@pilotix/shared';
import { useSwipeMenu } from './swipeMenu';
import { lazy, ReactNode, Suspense, useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { backend, rpc } from '../lib/backend';
import { startCallSync } from '../lib/callSync';
import { compact, when } from '../lib/format';
import { applyLanguage } from '../lib/i18n';
import { openAddLead, openOrder, openOrderForm } from '../lib/modals';
import { useAction, useRpc, useRpcFor } from '../lib/query';
import { Seller, SellerScope, setSeller, useSeller } from '../lib/seller';
import { ownerGroups, useSellers } from '../lib/sellers';
import { confViewOf, useSeesAll, useSession } from '../lib/session';
import { PxLogo } from './PxLogo';
import { PxMenuFace } from './PxMenuFace';
import { chime, unlockAudio } from '../lib/sound';
import { store } from '../lib/store';
import { toast } from '../ui/toast';
import { Field, Icon, StageBar, TicketTag } from '../ui/kit';
import { Modal } from '../ui/modal';
import { PhoneOf } from '../ui/PhoneOf';
import { canSee, canSeeChild, payBossSees, isSoonItem, isSoonLine, menuView, NAV, NavChild, NavItem, SpaceId } from './nav';
import { useCanRules } from '../lib/pilot';
import { AccountMenu } from './AccountMenu';
import { Bell } from './Bell';
import { BoutiqueSwitch, useBoutiques } from './Boutiques';
import { ShopBanner } from './ShopBanner';
import { DoorChip } from '../ui/DoorChip';
import { PubFooter } from './PubFooter';
import { AllBanner, useAllMode } from './AllBoutiques';
import { rightOn, tabOn } from '../lib/rights';
const DepotAlert = lazy(() => import('./DepotAlert').then((m) => ({ default: m.DepotAlert })));
const AutoPushAsk = lazy(() => import('./AutoPushAsk').then((m) => ({ default: m.AutoPushAsk })));

const AgentBanner = lazy(() => import('../pages/confirmation/AgentBanner').then((m) => ({ default: m.AgentBanner })));

type Theme = 'light' | 'dark' | null;
const darkQuery = typeof window !== 'undefined' && window.matchMedia ? window.matchMedia('(prefers-color-scheme: dark)') : null;
let followSystem = false;
darkQuery?.addEventListener?.('change', () => followSystem && document.documentElement.setAttribute('data-theme', darkQuery.matches ? 'dark' : 'light'));
/** Light, dark or "like the phone" (null). The page always carries the theme it shows, so the styles need one rule per theme. */
export function applyTheme(t: Theme) {
  followSystem = !t;
  document.documentElement.setAttribute('data-theme', t ?? (darkQuery?.matches ? 'dark' : 'light'));
  store.set('theme', t);
}


/**
 * Menu counts, refreshed every minute and on live updates (an agency's space: its chosen seller's, or all of them; a
 * marketer's space has none).
 */
export function useMenuCounts(seller: Seller | null = null, enabled = true) {
  const q = useRpcFor(seller, 'orders.counts', {}, { refetchInterval: 60_000, enabled });
  return useMemo(() => {
    const c = q.data;
    if (!c) return {} as Record<string, number>;
    const sum = (o: Record<string, number>, keys: string[]) => keys.reduce((s, k) => s + (o[k] ?? 0), 0);
    // SAV ticket parcels are not orders, but the depot, scanner, livreurs and caisse handle them too
    const tk = c.tickets ?? { toShip: 0, prepared: 0, onRoad: 0, uncashed: 0 };
    return {
      conf: sum(c.conf, CONF_TODO),
      new: c.conf.new ?? 0,
      attente: sum(c.conf, CONF_TODO.filter((k) => k !== 'new')),
      confirmees: sum(c.conf, [...CONF_CONFIRMED]),
      depot: sum(c.follow, [...FOLLOW_TO_PREPARE]) + tk.toShip,
      // Suivi and SAV: what the person's own pages show — an agent only hers (a server older than `alerts`: the shop's)
      suivi: c.alerts ?? sum(c.follow, ['alert']),
      // En livraison: the parcels the person's En livraison page lists — an agent his own, an agent manager his team's,
      // the owner every one (the owner, 1 Dec 2026); none from a server that does not count it yet
      ...(typeof c.enlivraison === 'number' ? { enlivraison: c.enlivraison } : {}),
      // Livré, Annulé: the orders their lists show this person (each one his own, an agent manager his team's); Annulé
      // counts what its screen counts: cancelled at the confirmation, and the parcels coming back or back
      // the Community manager's Confirmées and En livraison (her own orders: the lists' numbers)
      mineConfirmed: c.lists?.confirmees ?? 0,
      mineRoad: c.lists?.road ?? 0,
      delivered: c.lists ? c.lists.delivered : c.follow.delivered ?? 0,
      cancelled: c.lists ? c.lists.cancelledConf + c.lists.returning + c.lists.returned : sum(c.conf, CONF_DONE_BAD) + (c.follow.returned ?? 0),
      sav: c.sav,
      uncashed: c.uncashed + tk.uncashed,
      late: c.lateCalls,
      toShip: (c.follow.prepared ?? 0) + tk.prepared,
      onRoad: sum(c.follow, ['shipped', 'out_for_delivery', 'failed']) + tk.onRoad,
      lowStock: (c as { lowStock?: number }).lowStock ?? 0,
      msgs: c.ai?.messages ?? 0,
      cm: c.ai?.cm ?? 0,
      notify: c.ai?.notify ?? 0,
      // Pilot Content: posts that did not go out (to post again or delete)
      posts: (c.ai as { posts?: number } | undefined)?.posts ?? 0,
      // landing pages (marketers and agents only: undefined hides the badge): blocked + abandoned to handle, and for
      // marketers the products still without a page
      ...(c.landing ? { landing: c.landing.blocked + c.landing.abandoned + c.landing.noPage } : {}),
      // Rendez-vous (a module): the bookings still to call
      ...('rdv' in c && typeof c.rdv === 'number' ? { rdv: c.rdv } : {}),
      // a service seller's Leads: À filtrer and Qualifiés still to call (new, or a call back that is due)
      ...('leads' in c && c.leads ? { leadsFiltre: c.leads.filtre, leadsQualifies: c.leads.qualifies, leadsRdvs: c.leads.rdvs, leadsNego: c.leads.nego } : {}),
    } as Record<string, number>;
  }, [q.data]);
}

/** Live count shown on each menu item: [count key, colour]. */
const STORE_COUNT: Record<string, [string, string]> = {
  accueil: ['new', 'nc-n'],
  dashboard: ['late', 'nc-a'],
  scanner: ['toShip', 'nc-n'],
  sav: ['sav', 'nc-a'],
  tournee: ['onRoad', 'nc-n'],
  produits: ['lowStock', 'nc-a'],
  landing: ['landing', 'nc-a'],
  rendezvous: ['rdv', 'nc-n'],
  caisse: ['uncashed', 'nc-c'],
  livraison: ['toShip', 'nc-n'],
};

/** An agency's « Caisse » is its money page (prices − fees), not a store's cash still outside: no count there. */
const countOf = (id: string, agency: boolean): [string, string] | undefined => (agency && id === 'caisse' ? undefined : STORE_COUNT[id]);

function Count({ v, tone }: { v: number; tone: string }) {
  return (
    <span className={`nav-count ${tone} ${v === 0 ? 'zero' : ''}`} title={String(v)}>
      {compact(v)}
    </span>
  );
}

/** « Bientôt » (control room › Réglages): a menu line Pilotix keeps closed for now, greyed with its tag; it opens nothing. */
function SoonLine({ icon, label, sub = false }: { icon: string; label: string; sub?: boolean }) {
  const { t } = useTranslation();
  return (
    <span className={`nav-item${sub ? ' nav-sub-item' : ''} px-soon`} aria-disabled="true" title={`${label} · ${t('nav.soon')}`}>
      <Icon name={icon} className={sub ? 'ic px-sub-ic' : 'ic'} />
      <span className="nav-l">{label}</span>
      <span className="px-soon-tag">{t('nav.soon')}</span>
    </span>
  );
}

/** A menu with more lines than this starts with its groups folded (Shell). */
const BIG_MENU = 20;

type ShellProps = { page: string; sub?: string; children: ReactNode; nav?: NavItem[]; space?: 'store' | 'agency' | 'marketer' };

export function Shell(props: ShellProps) {
  return <WorkspaceShell {...props} />;
}

function WorkspaceShell({ page, sub, children, nav = NAV, space = 'store' }: ShellProps) {
  const { t, i18n } = useTranslation();
  const { session, logout, has: hasRole } = useSession();
  const canRules = useCanRules();
  const agency = space === 'agency';
  // a partner's space (agency, marketer): no store-wide search nor « new order »; the seller picker instead
  const partner = space !== 'store';
  const has = (...r: Parameters<typeof hasRole>) => !partner && hasRole(...r);
  // a store selling a service (shared business.ts): its Leads, no orders — no orders' search, no « Nouvelle commande »
  const services = sellsService(session?.shop?.business);
  const seller = useSeller();
  const [navOpen, setNavOpen] = useState(false);
  const [pwOpen, setPwOpen] = useState(false);
  // « Toutes les boutiques »: the menu counts every boutique
  const all = useAllMode();
  const counts = useMenuCounts(agency ? seller : all.on ? 'all' : null, space !== 'marketer');
  // a partner: the work its sellers give it (one seller chosen: that one's)
  const work = useSellers(partner);
  const [folded, setFolded] = useState(() => store.get('sidebar') === 'folded');
  const toggleFold = () => {
    // On a phone the logo just closes the menu; on a computer it folds / unfolds the sidebar.
    if (window.matchMedia('(max-width: 900px)').matches) return setNavOpen(false);
    setFolded((f) => {
      store.set('sidebar', f ? null : 'folded');
      return !f;
    });
  };
  const roles = session!.roles;
  const isAdmin = session!.isAdmin;
  /** a menu item's name (a partner's space names some of its pages its own way) */
  const label = (id: string) =>
    partner ? t(`agency.${space === 'marketer' ? 'mnav' : 'nav'}.${id}`, { defaultValue: t(`agency.nav.${id}`, { defaultValue: t(`nav.${id}`, { defaultValue: '' }) }) }) : t(`nav.${id}`);

  // A new order that came by itself (a landing page, the shop's site, Pilot Message): a toast and a chime for the
  // people who confirm orders (sound: once the page was touched) — from any of their boutiques, with its name.
  const boutiques = useBoutiques().data;
  useEffect(
    () =>
      backend.onEvent((e) => {
        const c = (e.data as { created?: { ref: string; channel: string; agency?: number | null } } | undefined)?.created;
        if (space === 'agency' || e.type !== 'orders' || !c || !(isAdmin || roles.includes('confirmation')) || store.get('lp-sound') === 'off') return;
        // a Community manager answers the chats: she confirms her own orders only, not every new one
        if (!isAdmin && cmOnly(session!.profile.roles)) return;
        const other = e.shop !== undefined && session!.shop?.id !== undefined && e.shop !== session!.shop.id;
        // a confirmation agency's agent hears only of its agency's orders; the store's own agents of theirs
        const agency = session!.profile.agencyId ?? null;
        if (!other && !isAdmin && (c.agency ?? null) !== agency && (agency !== null || !roles.includes('agent_manager'))) return;
        if (other && (c.agency ?? null) !== null) return;
        const name = other ? boutiques?.find((b) => b.id === e.shop)?.name : undefined;
        toast(name ? t('shell.newOrderIn', { ref: c.ref, name }) : t(c.channel === 'landing' ? 'shell.newLandingOrder' : 'shell.newOrder', { ref: c.ref }), 'ok', 6000);
        chime();
      }),
    [space, isAdmin, roles, t, session, boutiques],
  );

  // Call recording, step 2: the Pilotix Android app sends the recordings of my calls with my own clients (lib/callSync)
  // — the people who call, in their own space (a store, or their agency's)
  // (their own roles: never the seller, vendeur, by the roles his includes)
  const caller = session!.profile.roles.some((r) => (CALLERS as readonly string[]).includes(r));
  const spaceKey = session!.shop?.slug ?? 'shop';
  const me = session!.profile.id;
  useEffect(() => (caller ? startCallSync(spaceKey, me) : undefined), [caller, spaceKey, me]);

  // Presence heartbeat, every minute (online / idle after 5 min without activity).
  useEffect(() => {
    let last = Date.now();
    const act = () => {
      last = Date.now();
      unlockAudio();
    };
    window.addEventListener('pointerdown', act);
    window.addEventListener('keydown', act);
    const beat = () => rpc('me.seen', { presence: Date.now() - last > 5 * 60_000 ? 'idle' : 'online' }).catch(() => {});
    beat();
    const id = window.setInterval(beat, 60_000);
    return () => {
      window.clearInterval(id);
      window.removeEventListener('pointerdown', act);
      window.removeEventListener('keydown', act);
    };
  }, []);

  // the phone's menu closes on another page, and on another account of the person (the same page: Accueil)
  useEffect(() => setNavOpen(false), [page, sub, session!.shop?.id, all.on]);
  useSwipeMenu(navOpen, setNavOpen);
  useEffect(() => {
    document.body.classList.toggle('nav-open', navOpen);
  }, [navOpen]);

  // a store's team screens (Écrans): the dropdown at the top of the menu shows one team's lines, « Ancien menu » all of them
  const [scrPicked, setScrPicked] = useState<SpaceId>(() => (store.get('screen') as SpaceId) || 'all');
  const pickScreen = (id: SpaceId) => {
    store.set('screen', id === 'all' ? null : id);
    setScrPicked(id);
  };
  // the lines this user sees (a group's: an agency's, the work its sellers give it), on the screen picked (nav.ts)
  const soonItem = (n: NavItem) => isSoonItem(n, roles, isAdmin, !!session!.canManageUsers, canRules, !!session!.profile.canAffect);
  const soonLine = (c: NavChild) => isSoonLine(c, roles, isAdmin, canRules);
  const view = menuView(
    nav,
    {
      // « Bientôt » (control room › Réglages): shown greyed to the people who would see it, opens nothing
      item: (n) => canSee(n, roles, isAdmin, !!session!.canManageUsers, canRules, !!session!.profile.canAffect) || payBossSees(n, session!.canPay) || soonItem(n),
      line: (c) => soonLine(c) || canSeeChild(c, roles, isAdmin, canRules) && (!agency || !work.loaded || (c.id === 'confirmation' ? work.tasks.has('confirmation') : c.id === 'alertes' ? work.tasks.has('suivi') : ['suivi', 'enlivraison', 'livrees'].includes(c.id) ? work.tasks.has('suivi') || work.tasks.has('confirmation') : true)),
    },
    scrPicked,
    space === 'store',
  );
  const { kids, screens, items, kidsOn } = view;
  const scr = view.screen;
  const scrCount = (keys: string[]) => keys.reduce((a, k) => a + (counts[k] ?? 0), 0);
  /** the group of the page on screen: its children show in a bar under the header when the sidebar is folded */
  const curGrp = items.find((n) => n.children && n.pages?.includes(page));
  /** the child of a group shown as current */
  const childOn = (n: NavItem, id: string) => {
    const c = n.children?.find((x) => x.id === id);
    if (c?.match) return page === c.match.page && c.match.subs.includes(sub ?? '');
    // a line that opens another page's tab (Commandes › En livraison: Suivi's tab)
    if (c?.tabOf && c.tabOf !== n.id) return page === c.tabOf && (sub === id || !!c.tabsToo?.includes(sub ?? ''));
    // a page's own line (Suivi), but not on a tab another line of the group opens (« En livraison », its Bloqués, Annulés)
    if (id === page) return !n.children?.some((x) => x.tabOf === page && (x.id === sub || !!x.tabsToo?.includes(sub ?? '')));
    // a line standing for several tabs of its own group's page (« Terminé »: Livré and Annulé)
    return page === n.id && (sub === id || !!c?.tabsToo?.includes(sub ?? ''));
  };
  // each group remembers whether it is open (Commandes keeps its old key)
  const grpKey = (id: string) => (id === 'commandes' ? 'cmdgrp' : `grp-${id}`);
  // a big menu (an owner's: 40 lines and more) starts with its groups folded, except the group of the page open, so a new
  // seller first sees about 18 lines; a group the person opened or closed stays as they left it
  const lines = items.reduce((sum, n) => sum + 1 + (n.children ? kidsOn(n).length : 0), 0);
  const [grpOpen, setGrpOpen] = useState<Record<string, boolean>>(() =>
    Object.fromEntries(
      nav
        .filter((n) => n.children)
        .map((n) => {
          const saved = store.get(grpKey(n.id));
          return [n.id, saved === 'open' || (saved !== 'closed' && (lines <= BIG_MENU || !!n.pages?.includes(page)))];
        }),
    ),
  );
  // going to a page of a folded group opens it (not a group the person closed on purpose)
  useEffect(() => {
    const g = items.find((n) => n.children && n.pages?.includes(page));
    if (g && grpOpen[g.id] === false && store.get(grpKey(g.id)) !== 'closed') setGrpOpen((o) => ({ ...o, [g.id]: true }));
  }, [page]); // eslint-disable-line react-hooks/exhaustive-deps
  const toggleGrp = (id: string) =>
    setGrpOpen((o) => {
      const next = !(o[id] ?? true);
      store.set(grpKey(id), next ? 'open' : 'closed');
      return { ...o, [id]: next };
    });
  const theme = store.get('theme') as Theme;

  return (
    <div className={`shell ${folded ? 'px-folded' : ''}`}>
      <nav className="side" id="side" aria-label={t('nav.menu')}>
        <div className="px-side-head">
          <a
            href="#/accueil"
            className="px-logo-btn"
            aria-label={folded ? t('shell.unfold') : t('shell.fold')}
            aria-expanded={!folded}
            aria-controls="side"
            title={folded ? t('shell.unfold') : t('shell.fold')}
            onClick={(e) => {
              // Desktop: the logo opens and closes the sidebar (folded "p" shows an arrow on hover).
              if (!window.matchMedia('(max-width: 900px)').matches) {
                e.preventDefault();
                toggleFold();
              }
            }}
          >
            <PxLogo />
            <span className="px-logo-open" aria-hidden="true">
              <svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" strokeWidth="2.6" strokeLinecap="round" strokeLinejoin="round">
                <path d="m9 6 6 6-6 6" />
              </svg>
            </span>
          </a>
        </div>
        <div className="px-side-scroll">
        {screens.length > 1 && (
          <label className="px-scr" title={t('nav.screens.title')}>
            <span className="px-scr-l">{t('nav.screens.title')}</span>
            <select value={scr} onChange={(e) => pickScreen(e.target.value as SpaceId)} aria-label={t('nav.screens.title')}>
              <option value="all">{t('nav.screens.all')}</option>
              {screens.map((s) => {
                const v = scrCount(s.counts);
                return (
                  <option key={s.id} value={s.id}>
                    {t(`nav.screens.${s.id}`)}{v > 0 ? ` · ${compact(v)}` : ''}
                  </option>
                );
              })}
            </select>
          </label>
        )}
        {items.map((n) =>
          n.children ? (
            <div key={n.id} className={`nav-group open bjcn ${n.pages?.includes(page) ? 'bjcn-on in' : ''}`} data-grp={n.id}>
              <a
                href={n.href ?? kidsOn(n).find((c) => !soonLine(c))?.href ?? '#/'}
                className="nav-item nav-group-head"
                title={t(`nav.${n.id}`)}
                aria-current={page === n.id && (!sub || sub === 'tout') ? 'page' : undefined}
                aria-expanded={folded ? undefined : grpOpen[n.id] !== false}
                onClick={(e) => {
                  // open sidebar (or phone menu): the parent only shows / hides its children; folded: it opens the group's page
                  if (!folded || window.matchMedia('(max-width: 900px)').matches) {
                    e.preventDefault();
                    toggleGrp(n.id);
                  }
                }}
              >
                <Icon name={n.icon} className="ic" />
                <span className="nav-l">{t(`nav.${n.id}`)}</span>
                <svg className="px-chev" viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="2.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                  <path d={grpOpen[n.id] !== false ? 'm6 15 6-6 6 6' : 'm6 9 6 6 6-6'} />
                </svg>
              </a>
              <div className={`nav-sub${grpOpen[n.id] !== false ? '' : ' px-sub-closed'}`} style={{ display: 'flex' }}>
                {kidsOn(n).map((c) => {
                  if (soonLine(c)) return <SoonLine key={c.id} icon={c.icon ?? 'list'} label={t(c.name ?? `nav.sub.${c.id}`)} sub />;
                  const on = childOn(n, c.id);
                  const v = c.count ? counts[c.count] : undefined;
                  return (
                    <a key={c.id} href={c.href} className={`nav-item nav-sub-item ${on ? 'on' : ''}`} aria-current={on ? 'page' : undefined} title={`${t(c.name ?? `nav.sub.${c.id}`)}${v !== undefined ? ` · ${v}` : ''}`}>
                      <Icon name={c.icon ?? 'list'} className="ic px-sub-ic" />
                      <span className="nav-l">{t(c.name ?? `nav.sub.${c.id}`)}</span>
                      {v !== undefined && <Count v={v} tone={c.tone ?? 'nc-a'} />}
                    </a>
                  );
                })}
              </div>
            </div>
          ) : soonItem(n) ? (
            <SoonLine key={n.id} icon={n.icon} label={label(n.id)} />
          ) : (
            <a key={n.id} href={`#/${n.id}`} className={`nav-item ${page === n.id ? 'on' : ''}`} data-page={n.id} aria-current={page === n.id ? 'page' : undefined} title={`${label(n.id)}${countOf(n.id, agency) && counts[countOf(n.id, agency)![0]] !== undefined ? ` · ${counts[countOf(n.id, agency)![0]]}` : ''}`}>
              <Icon name={n.icon} className="ic" />
              <span className="nav-l">{label(n.id)}</span>
              {countOf(n.id, agency) && counts[countOf(n.id, agency)![0]] !== undefined && <Count v={counts[countOf(n.id, agency)![0]]} tone={countOf(n.id, agency)![1]} />}
            </a>
          ),
        )}
        </div>
        {/* the boutique open now, at the bottom of the menu: the person's other boutiques, « Mes boutiques », « Ajouter » */}
        <BoutiqueSwitch folded={folded} />
      </nav>
      <div className="scrim" onClick={() => setNavOpen(false)} />
      <div className="content">
        <header className="topbar">
          <button className="icon-btn menu-btn px-fold-btn px-mf-btn" aria-label={folded ? t('shell.unfold') : t('nav.menu')} title={folded ? t('shell.unfold') : t('shell.fold')} aria-expanded={!folded} onClick={() => (window.matchMedia('(max-width: 900px)').matches ? setNavOpen(!navOpen) : toggleFold())}>
            <PxMenuFace />
          </button>
          <a className="brand" href="#/accueil" aria-label="Pilotix">
            Pilotix
          </a>
          <span id="page-title" className="page-title">
            {page === 'suivi' && sub === 'stats' ? t('nav.sub.enlivraison') : partner ? label(page) : page === 'livraison' && sub === 'livreurs' ? t('nav.sub.livreurs') : t(`nav.${page}`, { defaultValue: '' })}
          </span>
          {/* the backup door: a chip while Pilotix is opened through it (lib/door) */}
          <DoorChip />
          {partner && SELLER_PAGES[space].has(page) && <SellerSwitch />}
          {has('confirmation', 'suivi', 'depot') && !services && <GlobalSearch />}
          {/* the Community manager: « + Nouvelle commande » for a call (a chat's order: « Créer la commande » in the chat) */}
          {has('confirmation', 'suivi', 'depot', 'cm') && (
            // Confirmation's own « + Nouvelle commande » is on its list (no « Commande suivante » anywhere: the owner,
            // 27 Nov 2026 — agents open their orders from the list)
            page === 'confirmation' && (!sub || sub === 'nouvelles' || sub === 'attente') && has('confirmation') ? null : page === 'sav' ? (
              rightOn('act:sav.create') && tabOn('sav', 'nouveau') && (
                <button type="button" className="btn primary pxs-new" title={t('sav.new').replace(/^\+\s*/, '')} onClick={() => (location.hash = '#/sav/nouveau')}>
                  +<span className="pxs-t"> {t('sav.new').replace(/^\+\s*/, '')}</span>
                </button>
              )
            ) : services ? (
              // a seller of a service: « + Nouveau lead » (a lead taken on the phone or in person) in its place
              rightOn('act:pipeline.add') && (
                <button type="button" className="btn primary pxs-new" title={t('leadadd.title')} onClick={openAddLead}>
                  +<span className="pxs-t"> {t('leadadd.title')}</span>
                </button>
              )
            ) : (
              rightOn('act:orders.create') && (
                <button type="button" className="btn primary pxs-new" title={t('orders.new')} onClick={() => openOrderForm()}>
                  +<span className="pxs-t"> {t('orders.new')}</span>
                </button>
              )
            )
          )}
          <span className="icon-btn px-hdr-lang px-lang" title={t('shell.language')}>
            <Icon name="languages" />
            <select
              className="px-lang-sel"
              aria-label={t('shell.language')}
              value={i18n.language}
              onChange={(e) => {
                applyLanguage(e.target.value as Language);
                rpc('me.language', { language: e.target.value as Language }).catch(() => {});
              }}
            >
              {LANGUAGES.map((l) => (
                <option key={l} value={l}>
                  {l.toUpperCase()}
                </option>
              ))}
            </select>
          </span>
          <button
            className="icon-btn theme-btn px-hdr-theme"
            aria-label={t('shell.theme')}
            title={t('shell.theme')}
            onClick={() => {
              const dark = document.documentElement.getAttribute('data-theme') === 'dark' || (!theme && matchMedia('(prefers-color-scheme: dark)').matches);
              applyTheme(dark ? 'light' : 'dark');
            }}
          >
            <Icon name="moon" />
          </button>
          {/* the bell: what is new for this person (a new order, a callback, a delivery…) */}
          {space !== 'marketer' && <Bell key={session?.shop?.id} />}
          <AccountMenu
            session={session!}
            onLogout={logout}
            lang={{
              value: i18n.language,
              options: [...LANGUAGES],
              onChange: (l) => {
                applyLanguage(l as Language);
                rpc('me.language', { language: l as Language }).catch(() => {});
              },
            }}
            onTheme={() => {
              const dark = document.documentElement.getAttribute('data-theme') === 'dark' || (!theme && matchMedia('(prefers-color-scheme: dark)').matches);
              applyTheme(dark ? 'light' : 'dark');
            }}
          />
        </header>
        <ShopBanner session={session!} />
        {/* the red « Appels en retard » banner: Confirmation's Agent view only (owner's choice, 27 Nov 2026) — a store's
            agent or community manager, and an agency's agent (his sellers' orders: the seller picked at the top, or all
            of them); never the Super admin and Admin views (the owner, the administrators, the managers, an agency's
            chiefs) */}
        {(space === 'store' || agency) && hasRole('confirmation') && confViewOf(session) === 'agent' && (
          <Suspense fallback={null}>
            {agency ? (
              <SellerScope seller={seller} ambient={false}>
                <AgentBanner />
              </SellerScope>
            ) : (
              <AgentBanner />
            )}
          </Suspense>
        )}
        {!partner && !isAdmin && roles.includes('depot') && (
          <Suspense fallback={null}>
            <DepotAlert />
          </Suspense>
        )}
        {!partner && !isAdmin && (
          <Suspense fallback={null}>
            <AutoPushAsk />
          </Suspense>
        )}
        <main id="page" className="page">
          {/* Folded sidebar: only the parent items stay in the menu; a group's children move into a bar under the header. */}
          {folded && curGrp && (
            <div className="px-grp-bar">
              <StageBar
                flow={false}
                current={kids(curGrp).find((c) => childOn(curGrp, c.id))?.id ?? ''}
                items={kids(curGrp).filter((c) => !soonLine(c)).map((c) => ({ key: c.id, label: t(c.name ?? `nav.sub.${c.id}`), href: c.href, count: c.count ? counts[c.count] : undefined }))}
              />
            </div>
          )}
          {all.on && !ALL_PAGES.has(page) && <AllBanner />}
          {children}
          <PubFooter />
        </main>
      </div>
      {pwOpen && <PasswordModal onClose={() => setPwOpen(false)} />}
    </div>
  );
}

/** The pages that show every boutique together with « Toutes les boutiques » (the others say which one they show). */
const ALL_PAGES = new Set(['accueil', 'dashboard', 'commandes', 'confirmation', 'suivi', 'depot', 'caisse', 'boutiques']);

/** A partner's pages that show one seller or all of them (the picker shows there). */
const SELLER_PAGES: Record<'store' | 'agency' | 'marketer', Set<string>> = {
  store: new Set(),
  // (« commandes »: Livré, Annulé, Toutes les commandes — the store's own screens on the agency's orders)
  agency: new Set(['accueil', 'analyse', 'dashboard', 'commandes', 'confirmation', 'suivi', 'sav', 'produits', 'facturation']),
  marketer: new Set(['accueil', 'marketing', 'facturation']),
};

/**
 * A partner's space: the seller on screen — one of the stores the person works for, or « Tous les vendeurs » (every
 * one of them in the same lists).
 */
function SellerSwitch() {
  const { t } = useTranslation();
  const seller = useSeller();
  const q = useRpcFor(null, 'agency.sellers', {}, { staleTime: 60_000, refetchInterval: 120_000 });
  const list = q.data ?? [];
  // a seller the person no longer works for: back to all of them
  useEffect(() => {
    if (q.data && seller !== 'all' && !q.data.some((s) => s.id === seller)) setSeller('all');
  }, [q.data, seller]);
  return (
    <label className={`px-seller${seller === 'all' ? '' : ' one'}`} title={t('agency.pick.label')}>
      <Icon name="store" />
      <span className="px-seller-l">{t('agency.pick.short')}</span>
      <select value={String(seller)} aria-label={t('agency.pick.label')} onChange={(e) => setSeller(e.target.value === 'all' ? 'all' : Number(e.target.value))}>
        <option value="all">{t('agency.pick.all', { count: list.length })}</option>
        {/* a seller's boutiques together, under their seller */}
        {ownerGroups(list, (x) => x.owner).map((g) =>
          g.owner && g.items.length > 1 ? (
            <optgroup key={`o${g.owner.id}`} label={t('agency.sellerGroup', { name: g.owner.name || g.items[0].name, count: g.items.length })}>
              {g.items.map((x) => (
                <option key={x.id} value={x.id}>
                  {x.name}
                </option>
              ))}
            </optgroup>
          ) : (
            g.items.map((x) => (
              <option key={x.id} value={x.id}>
                {x.name}
              </option>
            ))
          ),
        )}
      </select>
    </label>
  );
}

/** Top bar search: BJ…/PX…, phone, name, tracking — with a keyboard list. */
function GlobalSearch() {
  const { t } = useTranslation();
  // everyone but the seller and the admins: 5 digits of a phone, or a whole reference or tracking code, never a name
  // (owner's rules, 25 Nov 2026: shared lookup.ts), like « Tous »
  const lookup = !useSeesAll();
  const [q, setQ] = useState('');
  const [open, setOpen] = useState(false);
  const [sel, setSel] = useState(0);
  const [debounced, setDebounced] = useState('');
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const id = setTimeout(() => setDebounced(q.trim()), 250);
    return () => clearTimeout(id);
  }, [q]);
  const ready = lookup ? lookupReady(debounced) : debounced.length >= 2;
  const res = useRpc('orders.list', { q: debounced, pageSize: 8, tickets: 'include' }, { enabled: ready });
  const rows = ready ? res.data?.rows ?? [] : [];
  useEffect(() => {
    const close = (e: MouseEvent) => !box.current?.contains(e.target as Node) && setOpen(false);
    document.addEventListener('click', close);
    return () => document.removeEventListener('click', close);
  }, []);
  const go = (id: number) => {
    setOpen(false);
    setQ('');
    openOrder(id);
  };
  return (
    <div className="pxs" ref={box}>
      <Icon name="search" />
      <input
        type="search"
        className="pxs-in"
        placeholder={t(lookup ? 'shell.searchLookup' : 'shell.search')}
        aria-label={t(lookup ? 'shell.searchLookup' : 'shell.search')}
        autoComplete="off"
        value={q}
        onChange={(e) => {
          setQ(e.target.value);
          setOpen(true);
          setSel(0);
        }}
        onFocus={() => setOpen(true)}
        onKeyDown={(e) => {
          if (e.key === 'ArrowDown') setSel((s) => Math.min(rows.length - 1, s + 1));
          else if (e.key === 'ArrowUp') setSel((s) => Math.max(0, s - 1));
          else if (e.key === 'Enter' && rows[sel]) go(rows[sel].id);
          else if (e.key === 'Escape') setOpen(false);
        }}
      />
      {open && lookup && debounced.length > 0 && !ready && (
        <div className="pxs-res" role="status">
          <div className="muted small" style={{ padding: 10 }}>
            {t('orders.lookup.more', { count: LOOKUP_DIGITS - lookupDigits(debounced) })} · {t('shell.searchLookupHint')}
          </div>
        </div>
      )}
      {open && ready && (
        <div className="pxs-res" role="listbox">
          {rows.length === 0 && <div className="muted small" style={{ padding: 10 }}>{res.isFetching ? t('common.loading') : t('shell.noResult')}</div>}
          {rows.map((o, i) => (
            <button key={o.id} type="button" role="option" aria-selected={i === sel} className={`pxs-it ${i === sel ? 'on' : ''}`} onMouseDown={(e) => e.preventDefault()} onClick={() => go(o.id)}>
              <b className="ltr">{o.ref}</b> <TicketTag savRef={o.savRef} /> {o.customerName} <PhoneOf o={o} className="muted" />
              <span className="muted small"> · {when(o.createdAt)}</span>
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

function PasswordModal({ onClose }: { onClose: () => void }) {
  const { t } = useTranslation();
  const [cur, setCur] = useState('');
  const [next, setNext] = useState('');
  const save = useAction('me.password', { success: t('shell.passwordChanged'), onDone: onClose });
  return (
    <Modal
      title={t('shell.changePassword')}
      onClose={onClose}
      footer={
        <>
          <button className="btn" onClick={onClose}>
            {t('common.cancel')}
          </button>
          <button className="btn primary" disabled={next.length < 8 || save.isPending} onClick={() => save.mutate({ current: cur, next })}>
            {t('common.save')}
          </button>
        </>
      }
    >
      <div className="grid2" style={{ display: 'grid', gap: 12 }}>
        <Field label={t('shell.currentPassword')}>
          <input id="pw-cur" type="password" autoComplete="current-password" value={cur} onChange={(e) => setCur(e.target.value)} />
        </Field>
        <Field label={t('shell.newPassword')} hint={t('shell.passwordHint')}>
          <input id="pw-new" type="password" autoComplete="new-password" value={next} onChange={(e) => setNext(e.target.value)} />
        </Field>
      </div>
    </Modal>
  );
}

export { normalizePhone };
