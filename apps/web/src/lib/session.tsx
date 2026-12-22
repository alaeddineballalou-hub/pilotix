import { isShopManager, isShopOwner } from '@pilotix/shared';
import type { Role, Session } from '@pilotix/shared';
import { useQueryClient } from '@tanstack/react-query';
import { createContext, ReactNode, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { backend, CodeInfo, isCode, isPhone, isPick, LoginResult, PhoneInfo, PickInfo, rpc, server, setOnLocked, setOnUnauthorized } from './backend';
import { allOnRaw } from './allMode';
import { atMost } from './calm';
import { setShop } from './features';
import { setOwnRoles, setRights } from './rights';
import { applyLanguage } from './i18n';
import { setRouteShop } from './route';
import { store } from './store';

interface SessionState {
  session: Session | null;
  ready: boolean;
  /** the password was right and the person has several stores (or none): the picker shows them */
  picker: PickInfo | null;
  /** the person's second login step is on: the code of their phone before anything else */
  codeStep: CodeInfo | null;
  /** the account has no number of its own yet (or not proven): « Vérifiez votre numéro » before anything else */
  phoneStep: PhoneInfo | null;
  /** what the server answered after the person was proven: the number step, the picker, or a store */
  afterLogin: (r: LoginResult) => void;
  login: (email: string, password: string) => Promise<void>;
  /** with Google (its token) */
  loginSocial: (provider: 'google', token: string, kind?: 'id' | 'access') => Promise<void>;
  /** the store chosen in the picker */
  pick: (shop: number) => Promise<void>;
  cancelPick: () => void;
  /** the picker from elsewhere than the login (an account-only sign-up just confirmed) */
  showPicker: (p: PickInfo) => void;
  /** a session the server just gave (a confirmed sign-up, a store added, another store chosen) */
  enter: (s: Session) => void;
  /** another store of the same person, without the password again */
  switchStore: (shop: number) => Promise<void>;
  logout: () => void;
  /** Reload my profile (after I change my name or picture). */
  refresh: () => Promise<void>;
  /** True when the user has one of these roles (admins always). */
  has: (...roles: Role[]) => boolean;
  me: number;
}

const Ctx = createContext<SessionState>(null as unknown as SessionState);
export const useSession = () => useContext(Ctx);

/**
 * The seller and the administrators see every order list, every number and export; the others search « Tous » with
 * 5 digits, see the finished orders of the last 30 days and no number 3 days after an order is over (owner, 25 Nov 2026;
 * the server's own rule: packages/core/src/modules/oldphones.ts).
 */
export const seesAll = (s: Session | null | undefined) => !!s && isShopOwner(s);
export const useSeesAll = () => seesAll(useContext(Ctx).session);

/**
 * Above the agents: the shop's owner, an administrator or an « agent_manager » (`isShopManager`). Same answer as the
 * old `has` check on « agent_manager » or « vendeur », also in an agency's « view-as » space (`AgentView`: never an
 * admin, never these roles there).
 */
export const managesAgents = (s: Session | null | undefined) => !!s && isShopManager(s);

/**
 * The three views of Confirmation (owner's choice, 27 Nov 2026). The look of the page follows the view; which orders each
 * person gets stays the server's rule (all / his team / his own), and a few buttons inside a view still follow
 * Utilisateurs › Rôles (« Supprimer » the administrators only, « Export », « + Nouvelle commande »: never an agency's).
 * - « super » — Super admin: the store's Administrateur and Vendeur, every order and the shop's numbers;
 * - « admin » — Admin: an agent manager, a confirmation agency's chief and its chefs d'équipe: his team, he gives the
 *   orders out (« Toutes / Non affectées / Affectées », « Assigner »);
 * - « agent » — Agent: everyone else who confirms (an agent, a community manager, an agency's agent): his own orders, and
 *   the red « Appels en retard » banner, the only view with it.
 */
export type ConfView = 'super' | 'admin' | 'agent';
export function confViewOf(s: Session | null | undefined): ConfView {
  if (!s) return 'agent';
  // an agency's own space, or a seller's screens opened from there (AgentView): never the store's Super admin
  const inAgency = s.shop?.kind === 'agency' || !!s.profile.agencyId;
  if (!inAgency && isShopOwner(s)) return 'super';
  if (s.roles.includes('agent_manager') || !!s.profile.agencyLead || (inAgency && s.isAdmin)) return 'admin';
  return 'agent';
}
/** A chef d'équipe: in a store (his role), or in an agency's own space (AgentView keeps it apart from the roles). */
export const isChef = (s: Session | null | undefined) => !!s && (s.roles.includes('agent_manager') || !!s.profile.agencyChef);
export const useConfView = () => confViewOf(useContext(Ctx).session);

/**
 * Publicité's reports: each takes the server seconds (months of orders, Meta's days). The shop's live updates come many
 * times a minute: they read these again once a minute at most (until 18 Dec 2026 at every update: the page kept
 * reloading). A person's own button still refreshes them at once (lib/query › useAction). An agency's profit the same
 * (the month's bills and everyone's pay, read by the Caisse and, since 19 Dec 2026, by Paie et tarifs).
 */
const HEAVY = new Set<unknown>(['ads.overview', 'ads.months', 'ads.productAds', 'ads.chart', 'ads.report.where', 'ads.adset', 'mk.overview', 'mk.adset', 'agency.caisse', 'agency.orderProfit']);
const HEAVY_EVERY = 60_000;

/** The session as the browser keeps it for offline use. */
function keep(s: Session | null) {
  store.set('session', s ? JSON.stringify(s) : null);
}

export function SessionProvider({ children }: { children: ReactNode }) {
  const qc = useQueryClient();
  const [session, setSessionState] = useState<Session | null>(null);
  const [ready, setReady] = useState(false);
  const [picker, setPicker] = useState<PickInfo | null>(null);
  const [phoneStep, setPhoneStep] = useState<PhoneInfo | null>(null);
  const [codeStep, setCodeStep] = useState<CodeInfo | null>(null);
  // the shop's menus are known before anything renders with the new session
  const setSession = useCallback((s: Session | null) => {
    setShop(s?.shop);
    // the person's rights in this boutique (Utilisateurs › Rôles): the menu, the tabs and the buttons follow them
    setRights(s?.rights);
    setOwnRoles(s?.roles, s?.profile.roles);
    // the app's links and the address name this boutique (pilotix.online/<boutique>/…)
    setRouteShop(s?.shop?.slug);
    setSessionState(s);
  }, []);

  const logout = useCallback(() => {
    backend.logout();
    keep(null);
    setSession(null);
    setPicker(null);
    setPhoneStep(null);
    setCodeStep(null);
    qc.clear();
  }, [qc, setSession]);

  const refresh = useCallback(async () => {
    const s = await rpc('me.get', {});
    keep(s);
    setSession(s);
  }, [setSession]);

  useEffect(() => {
    setOnUnauthorized(logout);
    // the subscription stopped while the app was open: the lock screen comes from the fresh session
    setOnLocked(() => void refresh().catch(() => {}));
    backend
      .resume()
      .then((s) => {
        if (s) {
          setSession(s);
          keep(s);
        }
      })
      .finally(() => setReady(true));
  }, [logout, refresh, setSession]);

  // Live updates refresh what is on screen.
  useEffect(() => {
    if (!session) return;
    let t: number | undefined;
    const heavy = atMost(() => void qc.invalidateQueries({ predicate: (q) => HEAVY.has(q.queryKey[0]) }), 250, HEAVY_EVERY);
    const here = session.shop?.id;
    const off = backend.onEvent((e) => {
      // a line in someone's bell: only the bell reads it again (layout/Bell)
      if (e.type === 'inbox') return;
      // another of the person's boutiques: its changes show only with « Toutes les boutiques »
      if (e.shop !== undefined && here !== undefined && e.shop !== here && !allOnRaw()) return;
      // the administrator changed what the roles see and do: this screen follows at once
      if (e.type === 'settings' && (e.data as { key?: string } | undefined)?.key === 'roleRights') void refresh().catch(() => {});
      window.clearTimeout(t);
      t = window.setTimeout(() => void qc.invalidateQueries({ predicate: (q) => !HEAVY.has(q.queryKey[0]) }), 250);
      heavy.ask();
    });
    return () => {
      off();
      heavy.stop();
    };
  }, [session, qc, refresh]);

  // a session from a login that did not bring the rights yet (an older server, the preview): ask for them once
  const askedRights = useRef<string | null>(null);
  useEffect(() => {
    const key = session ? `${session.shop?.id ?? 0}:${session.profile.id}` : null;
    if (!session || session.rights !== undefined || askedRights.current === key) return;
    askedRights.current = key;
    void refresh().catch(() => {});
  }, [session, refresh]);

  const enter = useCallback(
    (s: Session) => {
      // another store: nothing of the previous one stays on screen
      qc.clear();
      keep(s);
      setPicker(null);
      setPhoneStep(null);
      setCodeStep(null);
      if (!store.get('lang')) applyLanguage(s.profile.language);
      setSession(s);
    },
    [qc, setSession],
  );
  const afterLogin = (r: LoginResult) => {
    setCodeStep(isCode(r) ? r : null);
    if (isCode(r)) {
      setPicker(null);
      setPhoneStep(null);
    } else if (isPhone(r)) {
      setPicker(null);
      setPhoneStep(r);
    } else if (isPick(r)) {
      setPhoneStep(null);
      setPicker(r);
    } else enter(r);
  };
  const login = async (email: string, password: string) => afterLogin(await backend.login(email, password));
  const loginSocial = async (provider: 'google', token: string, kind: 'id' | 'access' = 'id') => afterLogin(await server.socialLogin(provider, token, store.get('lang') || undefined, kind));
  const pick = async (shop: number) => {
    if (!picker) return;
    enter(await server.pick(picker.ticket, shop));
  };
  // the server, or the in-browser demo (its owner's three boutiques)
  const switchStore = async (shop: number) => enter(await backend.switchStore(shop));

  const has = (...roles: Role[]) => !!session && (session.isAdmin || roles.some((r) => session.roles.includes(r)));

  return (
    <Ctx.Provider value={{ session, ready, picker, codeStep, phoneStep, afterLogin, login, loginSocial, pick, cancelPick: () => {
        setPicker(null);
        setPhoneStep(null);
        setCodeStep(null);
      }, showPicker: setPicker, enter, switchStore, logout, refresh, has, me: session?.profile.id ?? 0 }}>{children}</Ctx.Provider>
  );
}

/**
 * A partner's space, working for its sellers: the store's screens as one of the partner's people sees them there — an
 * agency's chief and supervisors do the confirmation and the suivi, its agents their own task; a marketer's people the
 * ads of their ad sets. Nobody is the store's administrator (no store settings, no new orders). An agency's chief and
 * its chefs d'équipe lead its people (`profile.agencyLead`): they give the agency's orders to its agents (« Attribuer »).
 */
export function AgentView({ children, tasks }: { children: ReactNode; tasks?: readonly string[] }) {
  const s = useContext(Ctx);
  const value = useMemo(() => {
    if (!s.session) return s;
    const own = s.session.roles;
    const lead = s.session.isAdmin || own.includes('agent_manager');
    const roles = (
      s.session.shop?.kind === 'marketer'
        ? lead || own.includes('marketer')
          ? ['marketer']
          : []
        : lead
          ? ['confirmation', 'suivi', 'sav']
          : own.filter((r) => r === 'confirmation' || r === 'suivi' || r === 'sav')
    ).filter((r) => !tasks || tasks.includes(r)) as Role[];
    const agencyLead = s.session.shop?.kind === 'agency' && lead;
    // a real chef d'équipe of the agency (not its chief): his « Affectation de mon équipe » (the owner, 9 Dec 2026)
    const agencyChef = s.session.shop?.kind === 'agency' && own.includes('agent_manager');
    const session: Session = { ...s.session, isAdmin: false, canManageUsers: false, roles, profile: { ...s.session.profile, agencyId: s.session.shop?.id ?? -1, agencyLead, agencyChef } };
    return { ...s, session, has: (...want: Role[]) => want.some((r) => roles.includes(r)) };
  }, [s, tasks]);
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

/** In a confirmation agency's space: its own pages, and a seller's screens opened from there (AgentView). */
export function useInAgency(): boolean {
  const s = useSession().session;
  return s?.shop?.kind === 'agency' || !!s?.profile.agencyId;
}
