import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { lazy, StrictMode, Suspense, useEffect, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { Legal, CodeStep, PhoneStep, Signup, SignupConfirm, StorePicker, VerifyEmail } from './layout/Accounts';
import { LockScreen } from './layout/LockScreen';
import { Login } from './layout/Login';
import { ResetPassword } from './layout/ResetPassword';
import { AGENCY_NAV, canSee, canSeeChild, payBossSees, homeFor, isPlainAgent, lineFor, MARKETER_NAV, NAV, NavChild, NavItem } from './layout/nav';
import { applyTheme, Shell } from './layout/Shell';
import { ApiError, DEMO_ONLY, inBrowserDemo, sendClientReport, server } from './lib/backend';
import { useMcpTicket } from './lib/mcpAsk';
import { McpAuthorize } from './layout/McpAuthorize';
import { readTryLink, type TryLink } from './lib/tryLink';
import { DEMO_PASSWORD, mayUseRoute, menuRight, tabsOf } from '@pilotix/shared';
import { firstSubOn, hasPlanSubs, pageIsOn } from './lib/features';
import { rightOn, tabOn } from './lib/rights';
import { i18nReady, withTexts } from './lib/i18n';
import { ModalHost } from './lib/modals';
import { addressShop, fixAddress, go, PATHS, useRoute } from './lib/route';
import { startFreshness } from './lib/freshness';
import { startAppUpdates } from './lib/appUpdate';
import { AppUpdateHost } from './ui/AppUpdate';
import { RiskAskHost } from './ui/clientScore';
import { DoublonHost } from './ui/doublon';
import { initSeller } from './lib/seller';
import { SessionProvider, useSession } from './lib/session';
import { useCanRules } from './lib/pilot';
import { useShopModules } from './lib/modules';
import { store } from './lib/store';
import { AGENCY_PAGES, MARKETER_PAGES, PAGES } from './pages/registry';
import { Loading } from './ui/kit';
import { PageSkeleton } from './ui/Skeleton';
import { Toasts } from './ui/toast';
import { ExtBridgeHost } from './ui/ExtBridgeHost';
import { startAppErrors } from './lib/appErrors';
import { installEdgeScroll } from './ui/edgeScroll';
import { installEdgeFade } from './ui/edgeFade';
import { installMotion } from './ui/motion';
import { SelectPicker } from './ui/SelectPicker';
import { PageGuard } from './ui/PageGuard';
import { startWatch } from './lib/watch';
import { arriveThroughDoor, demoDoor, startDoor } from './lib/door';
import { installAppBridge } from './lib/appBridge';
// the app's letters (Rubik for Latin, Alexandria for Arabic), shipped with the app
import './styles/fonts.css';
import './styles/tokens.css';
import './styles/legacy.css';
import './styles/pilotix.css';
import './styles/responsive.css';
import './styles/ux.css';
import './styles/skins.css';
import './styles/app.css';
// lists to choose from and date fields in the Doux look (last: over the older rules)
import './styles/fields.css';
import './styles/motion.css';

// inside the Pilotix phone app: the page's bridge to the phone, before anything asks for it (lib/appBridge)
installAppBridge();
applyTheme(store.get('theme') as 'light' | 'dark' | null);
// the Pilotix look (styles/skins.css); also set in index.html so the first paint already has it
document.documentElement.setAttribute('data-skin', 'doux');
// inside the Pilotix phone app (mobile/: its web view adds « PilotixApp » to the user agent): styles/app.css
if (/\bPilotixApp\b/.test(navigator.userAgent)) document.documentElement.classList.add('in-app');
installEdgeScroll();
// rows that slide sideways on a phone fade out where more is hidden (ui/edgeFade)
installEdgeFade();
installMotion();

const qc = new QueryClient({
  defaultOptions: {
    queries: {
      staleTime: 10_000,
      gcTime: 30 * 60_000,
      retry: (n, e) => n < 2 && e instanceof ApiError && e.status === 0,
      refetchOnWindowFocus: true,
    },
  },
});

/**
 * The boutique named in the address (lib/route: pilotix.online/<boutique>/<page>) is the one open. Opened from a bookmark
 * or a link that names another of the person's boutiques, that boutique opens by itself (once, when the site loads:
 * meanwhile nothing of the other boutique is shown); otherwise, and after that, the address follows the boutique open
 * now and the page shown. True while that boutique is being opened.
 */
function useAddressBoutique(slug: string | null | undefined, logged: boolean, route: string): boolean {
  const { switchStore } = useSession();
  const open = useRef(switchStore);
  open.current = switchStore;
  const first = useRef(true);
  // while that boutique opens, the address keeps naming it
  const busy = useRef(false);
  const [opening, setOpening] = useState(false);
  // decided at the first look with a session: another boutique's address waits for it
  const named = PATHS && logged && first.current ? addressShop() : null;
  const waiting = !!named && !!slug && named !== slug;
  useEffect(() => {
    if (!PATHS || !logged) return;
    const other = addressShop();
    if (first.current && other && slug && other !== slug) {
      first.current = false;
      busy.current = true;
      setOpening(true);
      server
        .stores()
        .then((list) => {
          const s = list.find((x) => x.slug === other && !x.locked);
          // still the page asked for (nothing was clicked meanwhile): its boutique opens
          if (s && addressShop() === other) return open.current(s.id);
        })
        .catch(() => {})
        .finally(() => {
          busy.current = false;
          fixAddress();
          setOpening(false);
        });
      return;
    }
    first.current = false;
    if (!busy.current) fixAddress();
  }, [slug, logged, route]);
  return waiting || opening;
}

const ALIASES: Record<string, [string, string?]> = { livreurs: ['dashboard', 'livreurs'], publicite: ['marketing', 'publicite'], marketer: ['marketing', 'marketer'] };
/** An agency's older links: its team is « Utilisateurs », its prices are in « Réglages ». */
const AGENCY_ALIASES: Record<string, [string, string?]> = { tarifs: ['vendeurs', 'plans'], macaisse: ['gains'], affectation: ['equipe', 'repartition'] };
/**
 * A confirmation agency's menu is sorted by who: « Équipe » (its people: accounts, who gets which order, their pay, their
 * scores) and « Vendeurs » (its sellers: the list, their plans and prices, the bills). An old link opens the new place.
 */
function agencyMoved(page: string | undefined, sub: string | undefined, rest: (string | undefined)[]): string | null {
  if (page === 'utilisateurs') return `#/equipe/personnes${sub && sub !== 'affectations' ? `/${sub}` : ''}`;
  if (page !== 'facturation') return null;
  if (sub === 'paie') return '#/equipe/paie';
  if (sub === 'agents') return '#/equipe/paie';
  if (sub === 'plans') return '#/vendeurs/plans';
  return `#/vendeurs/factures${sub && sub !== 'vendeurs' ? `/${[sub, ...rest].filter(Boolean).join('/')}` : ''}`;
}
/** A marketer's short links: its ads are in « Marketing ». */
const MARKETER_ALIASES: Record<string, [string, string?]> = { tarifs: ['reglages'], publicite: ['marketing', 'publicite'], marketer: ['marketing', 'marketer'], adsets: ['marketing', 'marketer'] };
/** A marketer's team left « Utilisateurs » for « Équipe › Personnes » (17 Dec 2026): an old link opens the new place. */
const marketerMoved = (page: string | undefined, sub: string | undefined): string | null => (page === 'utilisateurs' ? `#/equipe/personnes${sub ? `/${sub}` : ''}` : null);

/** Pilotix's control room (#/platform): its own login and pages, loaded only when opened. */
const PlatformApp = lazy(() => withTexts('pages/platform', () => import('./pages/platform')).then((m) => ({ default: m.PlatformApp })));
/** Pilotix's public list of Pro marketers (#/pro, #/pro/MK-7K2Q), open to everyone. */
const PublicPros = lazy(() => withTexts('pages/pro', () => import('./pages/pro')).then((m) => ({ default: m.PublicPros })));
/** « Aide »: the films for everyone, « Contacter Pilotix » for the administrators. */
const Aide = lazy(() => withTexts('pages/aide', () => import('./pages/aide')).then((m) => ({ default: m.Aide })));

/**
 * The demo build only (lib/tryLink): « #essayer-<account>---<page> » logs in with that demo account, then opens that page
 * (its home without one). True while it logs in. Read when the demo loads and whenever the link changes.
 */
function useTryLink(ready: boolean): boolean {
  const { login } = useSession();
  const [link, setLink] = useState<TryLink | null>(() => readTryLink());
  useEffect(() => {
    if (!DEMO_ONLY) return;
    const on = () => setLink(readTryLink());
    window.addEventListener('hashchange', on);
    return () => window.removeEventListener('hashchange', on);
  }, []);
  useEffect(() => {
    if (!link || !ready) return;
    let gone = false;
    login(link.email, DEMO_PASSWORD)
      .catch(() => {})
      .finally(() => {
        if (gone) return;
        // « …-porte »: the backup door's look-alike (its chip and message), nothing moves
        if (link.door) demoDoor();
        go(link.route ? `#/${link.route}` : '#/accueil', { replace: true });
        setLink(null);
      });
    return () => {
      gone = true;
    };
  }, [link, ready]);
  return !!link;
}
/** pilotix.online has no demo, so no « Essayer » link to follow: the live build leaves this out (25 Nov 2026). */
const useTryLinkHere: (ready: boolean) => boolean = DEMO_ONLY ? useTryLink : () => false;

function App() {
  const { session, ready, picker, codeStep, phoneStep } = useSession();
  // #/page/sub/rest… — on the site: /<boutique>/page/sub/rest… (lib/route)
  const parts = useRoute();
  const canRules = useCanRules();
  // the boutique's modules (Point de vente…): the menu shows their pages once they are on (Management › Modules)
  useShopModules();
  const opening = useAddressBoutique(session?.shop?.slug, !!session && ready, parts.join('/'));
  // the demo only: an « Essayer » link of the Deploy page logs in with its demo account and opens its page. The page
  // changes as a transition (useRoute), a moment after the login ends: until the address shown here is the page's, the
  // link is still on its way (else « #essayer-… » would be read as an unknown page and sent to the home page)
  const onWay = useTryLinkHere(ready);
  const trying = onWay || (DEMO_ONLY && !!readTryLink(`#${parts.join('/')}`));
  // an AI assistant (Claude, ChatGPT) sent the person here to be linked to their account (lib/mcpAsk): the « Autoriser »
  // page comes once they are logged in (the login page says why they are asked to sign in: McpLoginNote)
  const asked = useMcpTicket();
  if (trying) return <Loading />;
  if (parts[0] === 'platform')
    return (
      <Suspense fallback={<Loading />}>
        <PlatformApp parts={parts.slice(1)} />
      </Suspense>
    );
  // the terms of use and privacy page, open to everyone
  if (parts[0] === 'conditions') return <Legal />;
  // the Pro marketers, open to everyone
  if (parts[0] === 'pro')
    return (
      <Suspense fallback={<Loading />}>
        <PublicPros code={parts[1]} />
      </Suspense>
    );
  if (!ready) return <Loading />;
  // the links of e-mails work logged in or not: new password, invitation (choose your password), sign-up, e-mail check
  if (parts[0] === 'reset' && parts[1]) return <ResetPassword token={parts[1]} />;
  if (parts[0] === 'invite' && parts[1]) return <ResetPassword token={parts[1]} invite />;
  if (parts[0] === 'signup' && parts[1]) return <SignupConfirm token={parts[1]} />;
  // the referral link « pilotix.online/signup?ref=CODE » (Referral › Referral): the sign-up with the code filled in
  if (parts[0] === 'signup') return <Signup referral={refParam()} />;
  if (parts[0] === 'verify' && parts[1]) return <VerifyEmail token={parts[1]} />;
  if (parts[0] === 'inscription') return <Signup referral={parts[1]} />;
  // « Créer mon agence » / « Créer mon espace marketer »: a partner signs up the same way (its kind chosen already)
  if (parts[0] === 'inscription-agence') return <Signup kind="agency" />;
  if (parts[0] === 'inscription-marketer') return <Signup kind="marketer" />;
  // the link of the first sign-up e-mails (before accounts): every account counts as confirmed now, the app opens
  if (parts[0] === 'confirmer') go('#/accueil', { replace: true });
  // the second login step's code first (when the person turned it on), the account's own number (« Vérifiez votre
  // numéro »), then the store picker
  if (!session) return codeStep ? <CodeStep key={codeStep.ticket} /> : phoneStep ? <PhoneStep /> : picker ? <StorePicker /> : <Login />;
  // the address names another of the person's boutiques: it opens first
  if (opening) return <Loading />;
  // an assistant asks to be linked: yes or no, before anything else (a closed boutique says so there)
  if (asked && !inBrowserDemo()) return <McpAuthorize ticket={asked} />;
  // unpaid or suspended: the lock screen (how to pay), nothing else
  if (session.shop?.locked) return <LockScreen />;

  // whose space this is: a store's, or a partner's — a confirmation agency (it works on its sellers' orders) or a
  // marketer (on its sellers' ads), one seller or all of them
  const space: 'store' | 'agency' | 'marketer' = session.shop?.kind === 'agency' || session.shop?.kind === 'marketer' ? session.shop.kind : 'store';
  if (space !== 'store') initSeller(session.shop!.id);
  const nav: NavItem[] = space === 'agency' ? AGENCY_NAV : space === 'marketer' ? MARKETER_NAV : NAV;
  // « Aide »: everyone's films (menu › Aide); the administrators also « Contacter Pilotix » there (#/aide/contact,
  // a message: #/aide/<id>), in every kind of space, with that space's menu
  if (parts[0] === 'aide')
    return (
      <Shell page="aide" sub={undefined} nav={nav} space={space}>
        <Suspense fallback={<Loading />}>
          <Aide part={parts[1]} contact={mayUseRoute(session, 'support') && !session.shop?.demo} films={space !== 'marketer'} />
        </Suspense>
      </Shell>
    );
  const pages = space === 'agency' ? AGENCY_PAGES : space === 'marketer' ? MARKETER_PAGES : PAGES;
  // an agency's agent who leads no one has no Accueil: his Dashboard is his home
  const homeOf = () => (space === 'agency' && isPlainAgent(session.roles, session.isAdmin) ? 'dashboard' : space !== 'store' ? 'accueil' : homeFor(session.roles, session.isAdmin, session.profile.roles));
  let [page, sub, ...rest]: (string | undefined)[] = parts;
  if (page && ALIASES[page] && space === 'store') [page, sub] = [ALIASES[page][0], ALIASES[page][1] ?? sub];
  const moved = space === 'agency' ? agencyMoved(page, sub, rest) : space === 'marketer' ? marketerMoved(page, sub) : null;
  if (moved) {
    go(moved, { replace: true });
    [page, sub, ...rest] = moved.slice(2).split('/');
  }
  const partnerAliases = space === 'agency' ? AGENCY_ALIASES : space === 'marketer' ? MARKETER_ALIASES : null;
  if (page && partnerAliases?.[page]) {
    [page, sub] = partnerAliases[page];
    go(`#/${page}${sub ? `/${sub}` : ''}`, { replace: true });
  }
  // Confirmation › Livrées was removed: an old link opens Confirmation › Nouvelles
  if (page === 'confirmation' && sub === 'livrees') {
    go('#/confirmation/nouvelles', { replace: true });
    sub = 'nouvelles';
  }
  // Suivi › Livrés left for the one « Livré » (Commandes › Livré, the same screen everywhere: owner's choice, 24 Nov
  // 2026): an old link (an agency's menu, a bookmark) opens it
  if (page === 'suivi' && sub === 'livres') {
    go('#/commandes/livrees', { replace: true });
    [page, sub] = ['commandes', 'livrees'];
    rest = [];
  }
  // Pilot Auto Assign's rules and the Préférences left Sociétés de livraison: an old link opens Pilot Automations › Auto Pilot Assign
  if (space === 'store' && page === 'livraison' && (sub === 'pilot' || sub === 'preferences')) {
    go('#/notify/assign', { replace: true });
    [page, sub] = ['notify', 'assign'];
  }
  // AI Spy left Marketing for AI Pilot: an old link (#/marketing/spy, #/marketing/spy/reglages) opens #/spy
  if (space === 'store' && page === 'marketing' && sub === 'spy') {
    const more = rest.filter((x): x is string => !!x);
    go(`#/spy${more.length ? `/${more.join('/')}` : ''}`, { replace: true });
    [page, sub, ...rest] = ['spy', ...more];
  }
  // Influenceurs left Marketing for Partenaires: an old link (#/marketing/influenceurs) opens #/influenceurs
  if (space === 'store' && page === 'marketing' && sub === 'influenceurs') {
    go('#/influenceurs', { replace: true });
    page = 'influenceurs';
    sub = undefined;
    rest = [];
  }
  // the agents' pay left Management for Caisse: an old link (#/management/paie) opens #/caisse/paie
  if (space === 'store' && page === 'management' && sub === 'paie') {
    go('#/caisse/paie', { replace: true });
    page = 'caisse';
    rest = [];
  }
  // a group without a page of its own (Pilot AI) opens its first child the user can see
  const group = nav.find((n) => n.id === page && n.children && !pages[n.id]);
  const first = group?.children!.find((c) => canSeeChild(c, session.roles, session.isAdmin, canRules));
  if (first) {
    go(first.href, { replace: true });
    [page, sub] = first.href.replace(/^#\/?/, '').split('/');
  }
  let item = nav.find((n) => n.id === page);
  const extra = space === 'store' && ['livrees', 'retournees'].includes(page ?? '') && pageIsOn(page ?? '');
  const allowed = (item && (canSee(item, session.roles, session.isAdmin, !!session.canManageUsers, canRules, !!session.profile.canAffect) || payBossSees(item, session.canPay))) || (extra && (session.isAdmin || session.roles.some((r) => ['confirmation', 'suivi', 'depot'].includes(r))));
  if (!page || !allowed || !pages[page]) {
    const home = homeOf();
    go(`#/${home}`, { replace: true });
    page = home;
    item = nav.find((n) => n.id === home);
    sub = undefined;
    rest = [];
  }
  if (!sub && item?.subs?.length) {
    const pageId = item.id;
    sub = item.subs.find((candidate) => space !== 'store' || session.isAdmin || tabOn(pageId, candidate));
  }
  // Utilisateurs › Rôles (a store): a page, a group's line or a tab taken from the person's role opens what is left
  if (space === 'store' && !session.isAdmin && page) {
    const seen = (c: NavChild) => canSeeChild(c, session.roles, session.isAdmin, canRules);
    const line = lineFor(nav, page, sub);
    const lines = nav.flatMap((n) => n.children ?? []).filter((c) => c.match?.page === page);
    // a group with a page of its own (Commandes › Toutes): the page itself taken, its first line left
    const group = item?.children && !rightOn(menuRight(page)) ? item.children.find(seen) : undefined;
    const tabsLeft = tabsOf(page).filter((d) => rightOn(d.id)).map((d) => d.id.split('/')[1]);
    let to: string | null = null;
    if (line && !seen(line)) to = lines.find(seen)?.href ?? `#/${homeOf()}`;
    else if (group) to = group.href;
    else if (item?.children && !rightOn(menuRight(page))) to = `#/${homeOf()}`;
    else if (!tabOn(page, sub)) {
      // a line standing for several tabs (« Terminé »: Livré and Annulé): the next one of its own tabs first
      const own = nav.flatMap((n) => n.children ?? []).find((c) => c.tabOf === page && (c.id === sub || !!c.tabsToo?.includes(sub ?? '')));
      const mate = own && [own.id, ...(own.tabsToo ?? [])].find((x) => tabsLeft.includes(x));
      to = mate ? `#/${page}/${mate}` : tabsLeft.length ? `#/${page}/${tabsLeft[0]}` : `#/${homeOf()}`;
    }
    if (to && to !== `#/${[page, sub].filter(Boolean).join('/')}`) {
      go(to, { replace: true });
      [page, sub] = to.replace(/^#\/?/, '').split('/');
      rest = [];
    }
  }
  // a sub-page the shop's plan does not include: its first sub-page that is included
  if (page && sub && hasPlanSubs(page) && !pageIsOn(page, sub)) {
    const first = firstSubOn(page);
    if (first) {
      go(`#/${page}/${first}`, { replace: true });
      sub = first;
    } else {
      const home = homeOf();
      go(`#/${home}`, { replace: true });
      page = home;
      sub = undefined;
      rest = [];
    }
  }
  const Page = pages[page!];
  return (
    <Shell page={page!} sub={sub} nav={nav} space={space}>
      <PageGuard page={page!}>
        <Suspense fallback={<PageSkeleton page={page!} sub={sub} />}>
          <Page key={page} sub={sub} rest={rest as string[]} />
        </Suspense>
      </PageGuard>
    </Shell>
  );
}

// arrived through the backup door with a ticket (#porte=…): this address's own session first (lib/door)
await arriveThroughDoor();

// the browser watcher: errors, loops and slow actions to Control room › Doctor (only on a real server)
startWatch(sendClientReport);
// S-15e4: inside the phone app, its own errors (start page, offline page, Android code) go there too (lib/appErrors)
startAppErrors(sendClientReport);

// English and Arabic texts come in their own file (lib/i18n.ts): draw the app once the reader's language is there
await i18nReady;

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    {/* what no page's own guard catches (the control room, « Aide », a window, a banner whose file did not load): the
        message and « Réessayer », never a blank screen (30 Nov 2026) */}
    <PageGuard page="app">
      <QueryClientProvider client={qc}>
        <SessionProvider>
          <App />
          <ModalHost />
          <DoublonHost />
          <RiskAskHost />
          <Toasts />
          <AppUpdateHost />
          {/* the Pilotix Chrome extension asks this page what needs Pilotix (lib/extBridge) */}
          <ExtBridgeHost />
          {/* every <select> opens our own list (ui/SelectPicker) */}
          <SelectPicker />
        </SessionProvider>
      </QueryClientProvider>
    </PageGuard>
  </StrictMode>,
);

// the site on its own server moves to each new version by itself (lib/freshness); the preview in Claude has none
if (PATHS && import.meta.env.PROD) {
  startFreshness();
  // the backup door: the door keeper told on the main address, the way back on the backup door (lib/door)
  startDoor();
  // inside the phone app: a newer app offered (or required), lib/appUpdate
  startAppUpdates();
}

/** ?ref=CODE of a referral link (letters and digits only). */
function refParam(): string | undefined {
  try {
    const v = new URLSearchParams(window.location.search).get('ref') ?? '';
    return /^[A-Za-z0-9]{3,12}$/.test(v) ? v.toUpperCase() : undefined;
  } catch {
    return undefined;
  }
}
