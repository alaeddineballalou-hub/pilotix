// Utilisateurs: the Rôles table and one list per role, with the create / edit form (users.create / users.update).
import { ACCOUNT_LIMITS, ADMIN_LIMITS, type AgencyJob, LEADING_JOBS, AgencySellerWork, jobFromRoles, CUSTOM_ID, expandRoles, LANGUAGES, payTasksIn, planShown, Profile, RIGHTS, RIGHTS_ROLES, type RightsRole, Role, type RoleRights, roleRightsSet, ROLES, roleSummary, type PayTask } from '@pilotix/shared';
import { FormEvent, type ReactNode, useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { canSee, NAV } from '../../layout/nav';
import { backend, rpc, server } from '../../lib/backend';
import { currentShop, pageIsOn, payOn, rightInShop } from '../../lib/features';
import { usePhoneProblem } from '../../lib/phoneCheck';
import { useAction, useRpc } from '../../lib/query';
import { useSession } from '../../lib/session';
import { when } from '../../lib/format';
import { Card, copyText, Empty, ErrorBox, Field, Icon, Loading, StageBar } from '../../ui/kit';
import { Modal } from '../../ui/modal';
import { toast } from '../../ui/toast';
import { ConfirmButton, PlanSelect } from './bits';
import { LeaveConfirm } from './LeaveConfirm';
import { BoutiquesField, usePersonBoutiques } from './PersonBoutiques';
import { TeamEditor } from '../dashboard/Teams';
import { RoleRightsPage } from './RoleRights';
import { CustomRolePage, DeleteRoleButton, NewRoleModal } from './CustomRole';
import './rolerights.css';
import { usePartnerKind, useTp } from '../agency/parts';
import { BossField, JobAlso, JobField, type JobPick, JobsPage, jobsUnder, Pyramid, rolesOfPick, useJobName, useJobs } from '../agency/Jobs';
import { useAllMode } from '../../layout/AllBoutiques';
import { BoutiqueLogo } from '../../layout/Boutiques';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';

// no « Vendeurs »: a seller never adds another seller (each seller has his own Pilotix account, with his boutiques)
// no « Marketeurs » either: a marketer has his own Pilotix account (Partenaires › Marketers)
export const USER_SUBS = ['roles', 'admins', 'agents', 'managers'] as const;
/** WhatsApp with a ready message, to the person's number when it is known (0550… → 213550…). */
const waLink = (phone: string | null | undefined, text: string) => {
  const d = String(phone ?? '').replace(/\D/g, '');
  return `https://wa.me/${d.startsWith('00') ? d.slice(2) : d.startsWith('0') ? `213${d.slice(1)}` : d}?text=${encodeURIComponent(text)}`;
};
const SUB_ROLE: Record<string, Role> = { admins: 'admin', agents: 'confirmation', managers: 'agent_manager' };
/**
 * Never given to a new person: a seller does not add another seller. The people who already have it keep it (their
 * list opens from the Rôles table) and it can be taken away from them.
 */
const NO_NEW: Role[] = ['vendeur', 'marketer'];
/** the sentence under a role nobody new is given */
const noNewKey = (r: Role | null) => (r === 'marketer' ? 'admin.users.noNewMarketer' : 'admin.users.noNewSeller');
/** A confirmation agency's Utilisateurs: everyone, then one list per role of an agency. */
// (each agent's pay plan is chosen in his form and in Équipe › Paie: one place writes it)
// « Rôles » (the owner, 9 Dec 2026): the agency's administrator turns its jobs on or off (Jobs.tsx)
const AGENCY_SUBS = ['equipe', 'roles', 'agents', 'suivi', 'managers', 'admins'] as const;
const AGENCY_SUB_ROLE: Record<string, Role> = { agents: 'confirmation', suivi: 'suivi', managers: 'agent_manager', admins: 'admin' };
/** The roles of an agency's people: its chief, its supervisors, its agents. */
const AGENCY_ROLES: Role[] = ['admin', 'agent_manager', 'confirmation', 'suivi', 'sav'];
/**
 * A marketing agency's Équipe › Personnes (the owner's choice 1, 17 Dec 2026: « same as agency confirmation »): everyone
 * with its pyramid, its jobs (Rôles), its media buyers, its chefs, its administrators.
 */
const MARKETER_SUBS = ['equipe', 'roles', 'marketeurs', 'managers', 'admins'] as const;
const MARKETER_SUB_ROLE: Record<string, Role> = { marketeurs: 'marketer', managers: 'agent_manager', admins: 'admin' };
const MARKETER_ROLES: Role[] = ['admin', 'marketer'];
const ROLE_SUB: Partial<Record<Role, string>> = { admin: 'admins', confirmation: 'agents', agent_manager: 'managers' };
/** Rôles table order, as in the original. */
const ROLE_ORDER: Role[] = ['admin', 'vendeur', 'agent_manager', 'confirmation', 'suivi', 'depot', 'livreur', 'cm', 'marketer'];
/** Every page in menu order, with the hidden Livrées / Retournées pages of the original. */
const PAGE_ORDER = ['accueil', 'dashboard', 'commandes', 'confirmation', 'depot', 'scanner', 'suivi', 'livrees', 'retournees', 'sav', 'tournee', 'produits', 'messages', 'cm', 'clients', 'marketing', 'caisse', 'macaisse', 'livraison', 'utilisateurs', 'management', 'reglages'];

/** Pages a role opens (its own roles + what they include), computed from the menu rules. */
export function pagesOf(role: Role): string[] {
  const roles = expandRoles([role]);
  const isAdmin = role === 'admin';
  return PAGE_ORDER.filter((id) => {
    if (id === 'livrees' || id === 'retournees') return isAdmin || roles.some((r) => ['confirmation', 'suivi', 'depot'].includes(r));
    const item = NAV.find((n) => n.id === id);
    if (!item) return false;
    if (id === 'tournee') return isAdmin || roles.includes('livreur');
    return canSee(item, roles, isAdmin);
  });
}

const subOf = (sub: string | undefined, rest: string[] | undefined): { sub: string; role: Role | null } => {
  if (sub === 'role' && rest?.[0] && (ROLES as readonly string[]).includes(rest[0])) return { sub: 'role', role: rest[0] as Role };
  if (sub && SUB_ROLE[sub]) return { sub, role: SUB_ROLE[sub] };
  return { sub: 'roles', role: null };
};

export function UsersPage({ sub, rest, agency }: { sub?: string; rest?: string[]; agency?: boolean }) {
  const { t } = useTranslation();
  const cur = subOf(sub, rest);
  /** `under`: added from the pyramid (choice 5), under this chef (null: at the top); left out: the usual form */
  const [form, setForm] = useState<{ user: Profile | null; role: Role | null; under?: Under } | null>(null);
  const { session } = useSession();
  const tp = useTp();
  const mk = usePartnerKind() === 'marketer';
  if (agency) {
    // a partner (agency, marketer): its whole team first, then each role; each person with their sellers and products
    const all: readonly string[] = mk ? MARKETER_SUBS : AGENCY_SUBS;
    const k = all.includes(sub ?? '') ? sub! : 'equipe';
    const role = (mk ? MARKETER_SUB_ROLE : AGENCY_SUB_ROLE)[k] ?? null;
    const subs = all.filter((x) => session?.isAdmin || (x !== 'admins' && x !== 'roles'));
    const kk = subs.includes(k) ? k : 'equipe';
    // a partner (a confirmation or a marketing agency): Équipe › Personnes, its role lists as small filters
    const base = '#/equipe/personnes';
    return (
      <>
        <nav className="agx-filters" aria-label={tp('users.title.all')}>
          {subs.map((x) => (
            <a key={x} href={`${base}/${x}`} className={`agx-filter ${kk === x ? 'on' : ''}`} aria-current={kk === x ? 'page' : undefined}>
              {x === 'equipe' ? t('agency.teamTabs.tous') : tp(`users.subs.${x}`)}
            </a>
          ))}
        </nav>
        {kk === 'roles' ? (
          <JobsPage />
        ) : (
          <>
            {kk === 'equipe' && <TeamPyramid onEdit={(u) => setForm({ user: u, role })} onAdd={(under) => setForm({ user: null, role: null, under })} />}
            <RoleList agency role={role} onNew={kk === 'equipe' ? undefined : () => setForm({ user: null, role })} onEdit={(u) => setForm({ user: u, role })} />
          </>
        )}
        {form && <UserForm agency user={form.user} role={form.role} under={form.under} onClose={() => setForm(null)} />}
      </>
    );
  }
  // people allowed to handle the team's accounts (not administrators) do not see the administrators' list
  const subs = USER_SUBS.filter((k) => session?.isAdmin || k !== 'admins');
  // Utilisateurs › Rôles › <role>: what the role sees and does (the boutique's administrators)
  const editing = sub === 'roles' && session?.isAdmin && (RIGHTS_ROLES as readonly string[]).includes(rest?.[0] ?? '') ? rest![0] : null;
  // Utilisateurs › Rôles › a role made in the boutique (its maker, or an administrator)
  const custom = sub === 'roles' && (session?.isAdmin || session?.canManageUsers) && CUSTOM_ID.test(rest?.[0] ?? '') ? rest![0] : null;
  return (
    <>
      <StageBar flow={false} current={cur.sub} items={subs.map((k) => ({ key: k, label: t(`admin.subs.${k}`), href: `#/utilisateurs/${k}` }))} />
      {custom ? (
        <CustomRolePage id={custom} onEditPerson={(user) => setForm({ user, role: null })} />
      ) : editing ? (
        <RoleRightsPage role={editing} />
      ) : cur.role ? (
        <>
          <RoleList role={cur.role} onNew={() => setForm({ user: null, role: cur.role })} onEdit={(u) => setForm({ user: u, role: cur.role })} />
          {cur.role === 'agent_manager' && <ManagersTeams />}
        </>
      ) : (
        <RolesTable onNew={() => setForm({ user: null, role: null })} />
      )}
      {form && <UserForm user={form.user} role={form.role} onClose={() => setForm(null)} />}
    </>
  );
}

/** Rights beyond the job (agency jobs): folded away, opened on demand. */
function ExtrasBox({ folded, label, children }: { folded: boolean; label: string; children: ReactNode }) {
  if (!folded) return <>{children}</>;
  return (
    <details className="agx-extras">
      <summary>{label}</summary>
      {children}
    </details>
  );
}

/** A Client manager's one client (agency jobs): a single choice, never « every seller ». */
function ClientField({ value, onChange }: { value: AgencySellerWork[] | null; onChange: (v: AgencySellerWork[] | null) => void }) {
  const tp = useTp();
  const choices = useRpc('agency.sellerChoices', {}, { staleTime: 60_000 });
  const cur = value?.length === 1 ? value[0].store : '';
  return (
    <Field label={tp('jobs.client')} hint={tp('jobs.oneClient')}>
      <select value={cur} required onChange={(e) => onChange(e.target.value ? [{ store: Number(e.target.value), products: null }] : null)}>
        <option value="">…</option>
        {(choices.data ?? []).map((c) => (
          <option key={c.store.id} value={c.store.id}>
            {c.store.name}
          </option>
        ))}
      </select>
    </Field>
  );
}

/** Équipe › Personnes of a confirmation agency: the pyramid above the list (Jobs.tsx). */
type Under = { id: number; name: string; job: AgencyJob } | null;
function TeamPyramid({ onEdit, onAdd }: { onEdit: (u: Profile) => void; onAdd: (under: Under) => void }) {
  const { session } = useSession();
  const can = !!session?.isAdmin || !!session?.canManageUsers;
  const q = useRpc('users.list', {});
  const choices = useRpc('agency.sellerChoices', {}, { staleTime: 60_000 });
  const sellerName = (id: number) => choices.data?.find((c) => c.store.id === id)?.store.name ?? '…';
  if (!q.data) return null;
  return <Pyramid users={q.data} sellerName={sellerName} onEdit={onEdit} onAdd={can ? onAdd : undefined} />;
}

/**
 * Utilisateurs › Agent managers: « Composer les équipes », which agent manager each confirmation agent (and Community
 * manager) works with — the owner and the administrators (the owner's choice, 25 Nov 2026: it was in Dashboard ›
 * Confirmation, which owners and managers no longer open).
 */
function ManagersTeams() {
  const { session, has } = useSession();
  const can = !!session?.isAdmin || has('vendeur');
  const meta = useRpc('stats.dashMeta', {}, { enabled: can });
  if (!can || !meta.data?.canEditTeams) return null;
  return <TeamEditor meta={meta.data} />;
}

/** A role's name: a partner names its own (Chef d'agence, Superviseur, Agent de confirmation, Marketeur…). */
function useRoleName(agency?: boolean) {
  const { t } = useTranslation();
  const tp = useTp();
  return (r: Role) => r === 'sav' ? t('agency.task.sav') : agency ? tp(`team.r.${r}`, { defaultValue: t(`roles.${r}`) }) : t(`roles.${r}`);
}

function RolesTable({ onNew }: { onNew: () => void }) {
  const { t } = useTranslation();
  const { session } = useSession();
  const q = useRpc('admin.roles', {});
  // the boutique's rights (its administrators): each role's « Ce qu'il fait » and its pages come from them
  const rq = useRpc('rights.get', {}, { enabled: !!session?.isAdmin });
  const rr = rq.data?.rights as RoleRights | undefined;
  // the roles made in the boutique (« + Nouveau rôle »): an administrator sees them all, a maker the ones they made
  const maker = !!session?.isAdmin || !!session?.canManageUsers;
  const cq = useRpc('roles.custom.list', {}, { enabled: maker });
  const custom = cq.data?.roles ?? [];
  const bases = cq.data?.bases ?? [];
  const [newRole, setNewRole] = useState(false);
  return (
    <>
      <Card
        title={t('admin.users.rolesTitle')}
        help={t('admin.users.rolesHelp')}
        actions={
          <>
            {maker && bases.length > 0 && (
              <button className="btn primary" onClick={() => setNewRole(true)}>
                {t('rights.custom.newBtn')}
              </button>
            )}
            <button className={`btn${maker && bases.length > 0 ? '' : ' primary'}`} onClick={onNew}>
              {t('admin.users.newUser')}
            </button>
          </>
        }
      />
      {newRole && <NewRoleModal bases={bases} onClose={() => setNewRole(false)} />}
      <div className="card">
        {q.isLoading ? (
          <Loading />
        ) : q.error ? (
          <ErrorBox error={q.error} onRetry={() => q.refetch()} />
        ) : (
          <div className="tbl-wrap">
            <table className="tbl">
              <thead>
                <tr>
                  <th>{t('admin.users.colRole')}</th>
                  <th className="wide">{t('admin.users.colWhat')}</th>
                  <th className="wide">{t('admin.users.colPages')}</th>
                  <th>{t('admin.users.colUsers')}</th>
                  <th />
                </tr>
              </thead>
              <tbody>
                {ROLE_ORDER.filter((r) => (session?.isAdmin || r !== 'admin') && (!NO_NEW.includes(r) || (q.data?.[r]?.total ?? 0) > 0)).map((r) => {
                  const c = q.data?.[r] ?? { active: 0, total: 0, names: [] };
                  const names = c.names.slice(0, 4).join(', ') + (c.names.length > 4 ? '…' : '');
                  const rights = rr && r !== 'admin' ? roleRightsSet(r as RightsRole, rr) : null;
                  const pages = rights ? RIGHTS.filter((d) => d.kind === 'page' && rights.has(d.id) && !d.locked && rightInShop(d)).map((d) => t(d.label)) : pagesOf(r).map((p) => t(`nav.${p}`));
                  const sum = rights ? roleSummary(r as RightsRole, rr!, currentShop()?.business ?? null) : null;
                  const changedN = rr && r !== 'admin' ? (rr.roles[r as RightsRole]?.off?.length ?? 0) + (rr.roles[r as RightsRole]?.on?.length ?? 0) : 0;
                  return (
                    <tr key={r}>
                      <td data-l={t('admin.users.colRole')}>
                        <b>{t(`roles.${r}`)}</b>
                        <small>{r}</small>
                      </td>
                      <td className="wide px-cw" data-l={t('admin.users.colWhat')} title={t(`admin.users.desc.${r}`)}>
                        <div className="px-clamp">{t(`admin.users.desc.${r}`)}</div>
                        {sum && (
                          <small className="rr-sum muted">
                            {[t('rights.nPages', { count: sum.pages.on }), t('rights.nTabs', { count: sum.tabs.on }), t('rights.nActs', { count: sum.acts.on })].join(' · ')}
                            {sum.extra.on > 0 && t('rights.sumExtra', { count: sum.extra.on })}
                            {changedN > 0 && t('rights.sumChanged', { count: changedN })}
                          </small>
                        )}
                        {r === 'admin' && session?.isAdmin && <small className="muted">{t('rights.adminAll')}</small>}
                        {NO_NEW.includes(r) && <small className="muted">{t(noNewKey(r))}</small>}
                        {sum && (
                          <a className="btn small" href={`#/utilisateurs/roles/${r}`}>
                            {t('rights.editRole')}
                          </a>
                        )}
                      </td>
                      <td className="wide px-cw" data-l={t('admin.users.colPages')} title={pages.join(' · ')}>
                        <div className="px-clamp">
                          <div>
                            {pages.map((p) => (
                              <span key={p} className="chip">
                                {p}
                              </span>
                            ))}
                          </div>
                        </div>
                      </td>
                      <td data-l={t('admin.users.colUsers')}>
                        <b>{t('admin.users.active', { count: c.active })}</b>
                        <small>{names}</small>
                      </td>
                      <td data-l="">
                        <a className="btn small" href={ROLE_SUB[r] ? `#/utilisateurs/${ROLE_SUB[r]}` : `#/utilisateurs/role/${r}`}>
                          {t('admin.users.see')}
                        </a>
                      </td>
                    </tr>
                  );
                })}
                {custom.length > 0 && (
                  <tr className="rr-custom-h">
                    <td colSpan={5}>{session?.isAdmin ? t('rights.custom.tableAll') : t('rights.custom.tableMine')}</td>
                  </tr>
                )}
                {custom.map((c) => {
                  const has = new Set(c.rights);
                  const pages = RIGHTS.filter((d) => d.kind === 'page' && has.has(d.id) && !d.locked && rightInShop(d)).map((d) => t(d.label));
                  const on = c.people.filter((p) => p.active);
                  const names = on.slice(0, 4).map((p) => p.name).join(', ') + (on.length > 4 ? '…' : '');
                  return (
                    <tr key={c.id}>
                      <td data-l={t('admin.users.colRole')}>
                        <b>{c.name}</b>
                        <small>{t('rights.custom.from', { base: t(`roles.${c.base}`) })}</small>
                      </td>
                      <td className="wide px-cw" data-l={t('admin.users.colWhat')}>
                        <div className="px-clamp">{t('rights.custom.like', { base: t(`roles.${c.base}`) })}</div>
                        <small className="rr-sum muted">
                          {[t('rights.custom.less', { count: c.off.length }), t('rights.custom.more', { count: c.on.length })].join(' · ')}
                        </small>
                        <small className="rr-by">{c.mine ? t('rights.custom.byYou') : t('rights.custom.by', { name: c.byName ?? '—' })}</small>
                        <a className="btn small" href={`#/utilisateurs/roles/${c.id}`}>
                          {t('rights.editRole')}
                        </a>
                      </td>
                      <td className="wide px-cw" data-l={t('admin.users.colPages')} title={pages.join(' · ')}>
                        <div className="px-clamp">
                          <div>
                            {pages.map((p) => (
                              <span key={p} className="chip">
                                {p}
                              </span>
                            ))}
                          </div>
                        </div>
                      </td>
                      <td data-l={t('admin.users.colUsers')}>
                        <b>{t('admin.users.active', { count: on.length })}</b>
                        <small>{names}</small>
                      </td>
                      <td data-l="">
                        <DeleteRoleButton role={c} />
                        {c.people.length > 0 && <small>{t('rights.custom.deleteFirst')}</small>}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </>
  );
}

function RoleList({ role, onNew, onEdit, agency }: { role: Role | null; onNew?: () => void; onEdit: (u: Profile) => void; agency?: boolean }) {
  const { t } = useTranslation();
  const tp = useTp();
  const { session, me } = useSession();
  const roleName = useRoleName(agency);
  const q = useRpc('users.list', role ? { role } : {});
  // a confirmation agency: each person's job (Jobs.tsx) in place of the role underneath
  const jobs = useJobs().data;
  const jobName = useJobName();
  const choices = useRpc('agency.sellerChoices', {}, { enabled: !!agency, staleTime: 60_000 });
  const sellerName = (id: number) => choices.data?.find((c) => c.store.id === id)?.store.name ?? '…';
  /** the store's owner (who created it): only they change their own account */
  const ownerId = session?.shop?.ownerProfileId ?? null;
  /** accounts only the administrator may change (administrators, people with the accounts right, oneself); the owner's: only the owner */
  const locked = (u: Profile) => (u.id === ownerId && u.id !== me) || (!session?.isAdmin && (u.roles.includes('admin') || !!u.canManageUsers || u.id === me));
  // archived accounts are in Management › Archives (users.list still names them, for the history)
  const rows = (q.data ?? []).filter((u) => !u.archived);
  // « Boutiques »: where each person also works (an owner with several boutiques)
  const all = useAllMode();
  const showWhere = !agency && all.can && (!!session?.isAdmin || !!session?.canManageUsers);
  // the pay plan of each job (a red mark: a job without a plan, the person is not paid for it)
  const payCol = payOn() && (!!session?.isAdmin || !!session?.canManageUsers);
  const payQ = useRpc('pay.teamPlans', {}, { enabled: payCol });
  const payOf = new Map((payQ.data ?? []).map((x) => [x.id, x]));
  const where = useRpc('users.boutiques', {}, { enabled: showWhere, staleTime: 60_000 }).data;
  const archives = !agency && !!session?.isAdmin && pageIsOn('management', 'archive');
  // each person's role made in the boutique (« + Nouveau rôle »), by name
  const customOf = useRpc('roles.custom.list', {}, { enabled: !agency && (!!session?.isAdmin || !!session?.canManageUsers) }).data?.of;
  // users.list matches own roles; vendeurs also count as agents etc. only through their own roles (as in the original)
  return (
    <>
      <Card
        title={agency ? tp(`users.title.${role ?? 'all'}`) : t(`admin.users.listTitle.${role}`)}
        help={agency ? tp('users.help') : role && NO_NEW.includes(role) ? t(noNewKey(role)) : t('admin.users.listHelp')}
        actions={
          <>
            {archives && (
              <a className="btn" href="#/management/archive/users">
                <Icon name="archive" /> {t('admin.users.archives')}
              </a>
            )}
            {onNew && (agency || !role || !NO_NEW.includes(role)) && (
              <button className="btn primary" onClick={onNew}>
                {agency ? t('agency.users.new') : t(`admin.users.newBtn.${role}`)}
              </button>
            )}
          </>
        }
      />
      <div className="card">
        {q.isLoading ? (
          <Loading />
        ) : q.error ? (
          <ErrorBox error={q.error} onRetry={() => q.refetch()} />
        ) : !rows.length ? (
          <Empty>{t('admin.users.empty')}</Empty>
        ) : (
          <div className="tbl-wrap">
            <table className="tbl">
              <thead>
                <tr>
                  <th>{t('admin.users.colName')}</th>
                  <th>{t('admin.users.colPhone')}</th>
                  <th>{t('admin.users.colRoles')}</th>
                  {payCol && <th>{t('admin.users.colPay')}</th>}
                  {agency && <th>{t('agency.users.colSellers')}</th>}
                  {showWhere && <th>{t('admin.users.colBoutiques')}</th>}
                  <th>{t('admin.users.colLast')}</th>
                  <th>{t('admin.users.colState')}</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((u) => (
                  <tr
                    key={u.id}
                    className={`${locked(u) ? '' : 'clickable'} ${u.active ? '' : 'dim'}`}
                    title={locked(u) ? (u.id === ownerId ? t('admin.users.ownerHint') : t('admin.users.lockedHint')) : undefined}
                    onClick={() => !locked(u) && onEdit(u)}
                    tabIndex={locked(u) ? -1 : 0}
                    onKeyDown={(e) => e.key === 'Enter' && !locked(u) && onEdit(u)}
                  >
                    <td data-l={t('admin.users.colName')}>
                      <b>
                        {locked(u) && '🔒 '}
                        {u.name}
                      </b>
                      <small className="ltr">{u.email}</small>
                    </td>
                    <td data-l={t('admin.users.colPhone')}>
                      <span className="ltr">{u.phone || '—'}</span>
                    </td>
                    <td data-l={t('admin.users.colRoles')}>
                      {agency && jobs?.people[String(u.id)] ? (
                        <span className="chip">{jobName(jobs.people[String(u.id)] as AgencyJob)}</span>
                      ) : (
                        u.roles.map((r) => (
                          <span key={r} className="chip">
                            {roleName(r)}
                          </span>
                        ))
                      )}
                      {customOf?.[String(u.id)] && (
                        <span className="chip px-chip-custom" title={t('rights.custom.chipHint')}>
                          ★ {customOf[String(u.id)].name}
                        </span>
                      )}
                      {u.canManageUsers && (
                        <span className="chip" title={t('admin.users.manageUsersHint')}>
                          🔑 {t('admin.users.manageChip')}
                        </span>
                      )}
                      {u.canAssign && (
                        <span className="chip" title={t('admin.users.canAssignHint')}>
                          {t('admin.users.canAssignChip')}
                        </span>
                      )}
                      {u.canAffect && (
                        <span className="chip" title={t('admin.users.canAffectHint')}>
                          {t('admin.users.canAffectChip')}
                        </span>
                      )}
                      {u.id === ownerId && (
                        <span className="chip px-chip-owner" title={t('admin.users.ownerHint')}>
                          👑 {t('admin.users.owner')}
                        </span>
                      )}
                    </td>
                    {payCol && (
                      <td data-l={t('admin.users.colPay')} className="px-paytd">
                        {(() => {
                          const p = payOf.get(u.id);
                          if (!p || (!p.plans.length && !p.missing.length)) return <span className="muted">—</span>;
                          return (
                            <div className="px-paycell">
                              {p.plans.map((x) => (
                                <span key={x.task} className="chip px-paychip" title={t(`paie.tasks.${x.task}`)}>
                                  <small>{t(`paie.tasks.${x.task}`)}</small> {x.name}
                                </span>
                              ))}
                              {p.missing.map((k) => (
                                <span key={k} className="chip px-paychip-none" title={t('admin.users.payMissingHint')}>
                                  ⚠ {t(`paie.tasks.${k}`)} · {t('admin.users.payMissing')}
                                </span>
                              ))}
                            </div>
                          );
                        })()}
                      </td>
                    )}
                    {agency && (
                      <td data-l={t('agency.users.colSellers')} className="agx-users-sellers">
                        {!u.agencySellers ? (
                          <span className="chip agx-all-chip">{t('agency.users.allSellers')}</span>
                        ) : !u.agencySellers.length ? (
                          <span className="muted">{t('agency.users.noSeller')}</span>
                        ) : (
                          u.agencySellers.map((w) => (
                            <span key={w.store} className="chip" title={w.products ? t('agency.nProducts', { count: w.products.length }) : t('agency.allProducts')}>
                              {sellerName(w.store)}
                              {w.products && <small>{'\u00a0·\u00a0'}{t('agency.nProducts', { count: w.products.length })}</small>}
                            </span>
                          ))
                        )}
                      </td>
                    )}
                    {showWhere && (
                      <td data-l={t('admin.users.colBoutiques')}>
                        <span className="bq-where">
                          {(where?.[String(u.id)] ?? []).map((id) => {
                            const b = all.boutiques.find((x) => x.id === id);
                            return b ? (
                              <span key={id} title={b.name}>
                                <BoutiqueLogo name={b.name} logo={b.logo} size={22} />
                              </span>
                            ) : null;
                          })}
                        </span>
                      </td>
                    )}
                    <td data-l={t('admin.users.colLast')}>{u.lastSeenAt ? when(u.lastSeenAt) : t('admin.users.never')}</td>
                    <td data-l={t('admin.users.colState')}>
                      <span className={`badge t-${u.active ? 'ok' : 'off'}`}>{u.active ? t('admin.users.activeBadge') : t('admin.users.inactiveBadge')}</span>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </>
  );
}

function UserForm({ user, role, onClose, agency, under }: { user: Profile | null; role: Role | null; onClose: () => void; agency?: boolean; under?: Under }) {
  const { t } = useTranslation();
  const mk = usePartnerKind() === 'marketer';
  const tp = useTp();
  const { me, session } = useSession();
  const isAdmin = !!session?.isAdmin;
  const roleName = useRoleName(agency);
  // in a boutique, someone who is not an administrator gives only the roles they have themselves (the server says so too)
  const mineRoles = expandRoles(session?.profile.roles ?? []);
  const giveable = (r: Role) => isAdmin || !!agency || mineRoles.includes(r) || !!user?.roles.includes(r);
  // a role made in the boutique (« + Nouveau rôle »): an administrator gives any, a maker the ones they made
  const maker = !agency && (isAdmin || !!session?.canManageUsers);
  const cq = useRpc('roles.custom.list', {}, { enabled: maker });
  const customNow = user ? (cq.data?.of[String(user.id)] ?? null) : null;
  const [customPick, setCustomPick] = useState<string | null | undefined>(undefined);
  const customVal = customPick !== undefined ? customPick : (customNow?.id ?? null);
  // someone else's role on this person: only its maker or an administrator changes it
  const customLocked = !!customNow && !customNow.mine;
  /** an agency's person: the sellers they work for and, for each, the products (null: every seller) */
  const [sellers, setSellers] = useState<AgencySellerWork[] | null>(user ? (user.agencySellers ?? null) : null);
  const [manage, setManage] = useState(!!user?.canManageUsers);
  const [assign, setAssign] = useState(!!user?.canAssign);
  const [affect, setAffect] = useState(!!user?.canAffect);
  const [name, setName] = useState(user?.name ?? '');
  const [phone, setPhone] = useState(user?.phone ?? '');
  // wrong, another person of the team, another Pilotix account: said under the field while it is typed
  const phoneBad = usePhoneProblem(phone, (p) => rpc('users.phoneCheck', { phone: p, id: user?.id ?? null, email: email.trim() }));
  const [email, setEmail] = useState(user?.email ?? '');
  const [password, setPassword] = useState('');
  const [roles, setRoles] = useState<Role[]>(() => {
    if (user) return user.roles;
    // added from the pyramid: the roles of the job picked next (set again once the jobs are known)
    if (under !== undefined) return mk ? ['marketer'] : under?.job === 'directeur' ? ['agent_manager'] : under?.job === 'superviseur' ? ['confirmation'] : ['agent_manager'];
    const first: Role = role ?? (agency && mk ? 'marketer' : 'confirmation');
    return giveable(first) ? [first] : [];
  });
  // a partner's space (the owner, 9 Dec 2026; a marketing agency too, 17 Dec 2026): one « Poste » in place of the role
  // ticks; the server sets the roles from it
  const kind = mk ? 'marketer' : 'agency';
  const jobsHere = !!agency;
  const jobsQ = useJobs();
  // added from the pyramid (choice 5): only the jobs that sit under that chef, the first open one picked
  const fromPyramid = under !== undefined && !user;
  const allowedJobs = fromPyramid ? jobsUnder(under ? under.job : null, kind) : undefined;
  const firstOpen = allowedJobs?.find((j) => jobsQ.data && !jobsQ.data.soon.includes(j) && !jobsQ.data.off.includes(j)) ?? allowedJobs?.[0] ?? null;
  const savedJob: JobPick | null = user
    ? user.roles.includes('admin')
      ? 'admin'
      : ((jobsQ.data?.people[String(user.id)] as AgencyJob | undefined) ?? jobFromRoles(user.roles, kind))
    : fromPyramid
      ? firstOpen
      : jobFromRoles(role ? [role] : [mk ? 'marketer' : 'confirmation'], kind);
  const [jobPick, setJobPick] = useState<JobPick | null | undefined>(undefined);
  useEffect(() => {
    if (fromPyramid && jobPick === undefined && savedJob) setRoles(rolesOfPick(savedJob, kind));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [savedJob]);
  const job: JobPick | null = jobPick !== undefined ? jobPick : savedJob;
  const pickJob = (v: JobPick) => {
    // leaving Client manager: his one client is not kept (the new job works for its own sellers)
    if (job === 'client_manager' && v !== 'client_manager') setSellers(null);
    if (v === 'client_manager' && sellers?.length !== 1) setSellers(null);
    setJobPick(v);
    setRoles(rolesOfPick(v, kind));
  };
  const [language, setLanguage] = useState(user?.language ?? 'fr');
  const [company, setCompany] = useState<number | null>(user?.livreurCompanyId ?? null);
  const [err, setErr] = useState('');
  const [newPw, setNewPw] = useState<string | null>(null);
  // an owner with several boutiques: the ones this person works in (a new person, or someone already here, never oneself)
  const boutiques = usePersonBoutiques(user, !agency && isAdmin && (!user || (user.active && user.id !== me && !user.agencyId)), roles);
  const qc = useQueryClient();
  const companies = useRpc('admin.companies', {}, { enabled: !agency });
  // a person who already has a Pilotix account (another store) keeps their own password: the one typed here does nothing
  const create = useAction('users.create', { success: (r) => ((r as { existingAccount?: boolean }).existingAccount ? t('admin.users.createdExisting') : t('admin.users.created')), onDone: onClose });
  const update = useAction('users.update', { success: t('admin.users.saved'), onDone: onClose });
  const toggle = useAction('users.update', { success: (r) => (r.active ? t('admin.users.activated') : t('admin.users.deactivated')), onDone: onClose });
  const reset = useAction('admin.users.resetPassword', { onDone: (r) => setNewPw(r.password) });
  const archive = useAction('archive.set', { success: (r) => (r.done ? t('admin.users.archivedDone', { name: user?.name ?? '' }) : t('admin.users.archiveRefused')), onDone: onClose });
  const ownerId = session?.shop?.ownerProfileId ?? null;
  const canArchive = !agency && !!user && isAdmin && user.id !== me && user.id !== ownerId && pageIsOn('management', 'archive');
  const busy = create.isPending || update.isPending;
  // agent pay: a plan for each job ticked (required when the shop has a plan for that job)
  const payHere = payOn() && (isAdmin || !!session?.canManageUsers);
  const payQ = useRpc('pay.planChoices', { personId: user?.id ?? null }, { enabled: payHere });
  // an agency: Pilotix makes the plan of each job that has none (management.rolePlans), once the choices are loaded
  const payListed = payQ.isSuccess && !payQ.isFetching;
  const rolePlansAsked = useRef(false);
  const refetchPay = payQ.refetch;
  useEffect(() => {
    if (!agency || !payHere || !payListed || rolePlansAsked.current) return;
    rolePlansAsked.current = true;
    rpc('management.rolePlans', {})
      .then((r) => r.made && void refetchPay())
      .catch(() => 0);
  }, [agency, payHere, payListed, refetchPay]);
  const [plans, setPlans] = useState<Partial<Record<PayTask, number | null>>>({});
  // turned off or archived: from which day his pay plans stop (the owner's choice 1, 11 Dec 2026)
  // (his plans still loading, or those of the person seen before: « Désactiver » and « Archiver » wait, so the day is
  // always asked when he has some)
  const leaveWait = payHere && !!session?.canPay && !!user && (payQ.isLoading || payQ.isPlaceholderData);
  const leavePlans = payHere && !!session?.canPay && user && !leaveWait ? (payQ.data?.current ?? []).map((c) => ({ task: c.task, name: c.name })) : [];
  // not picked yet: the plan he has, else the only one of a job that needs it (an agency: Pilotix makes one for each role)
  const planOf = (k: PayTask) => (k in plans ? (plans[k] ?? null) : planShown(k, { need: payNeed.includes(k), current: payQ.data?.current ?? [], plans: payQ.data?.plans ?? [] }));
  const payKind = payQ.data?.kind ?? 'store';
  // an agency person is paid for their job (Directeur, Client manager, SAV…), not only their role
  // (the administrator: his Directeur job when he named himself the Directeur, the owner, 10 Dec 2026)
  const payJob = jobsHere && job && job !== 'admin' ? job : jobsHere && job === 'admin' && user && jobsQ.data?.people[String(user.id)] === 'directeur' ? 'directeur' : null;
  const payJobs = payHere && payQ.data ? payTasksIn(payKind, roles, true, payJob) : [];
  const payNeed = payHere && payQ.data ? payTasksIn(payKind, roles, false, payJob) : [];
  const plansFor = (k: PayTask) => (payQ.data?.plans ?? []).filter((p) => p.task === k);

  // team levels (the owner, 8 Dec 2026, choice 1 « Dans la fiche »): his boss and, for a chef, the people under him
  // (a marketing agency's media buyers sit in its pyramid too, the owner's choice 1 of 17 Dec 2026)
  const teamHere = (isAdmin || !!session?.canManageUsers) && !roles.includes('admin') && !roles.includes('vendeur') && roles.some((r) => TEAM_ROLES.includes(r) || (mk && r === 'marketer'));
  const [team, setTeam] = useState<TeamPick>({ boss: under !== undefined ? (under?.id ?? null) : undefined, people: undefined });
  const placeTeam = async (id: number) => {
    if (!teamHere || (team.boss === undefined && team.people === undefined)) return;
    const cur = await rpc('teams.of', { id });
    await rpc('teams.place', { id, boss: team.boss !== undefined ? team.boss : cur.boss, people: roles.includes('agent_manager') ? (team.people ?? cur.people) : null });
    void qc.invalidateQueries();
  };

  // under a Client manager (anywhere above him): his client is this person's, filled in by itself
  const inherits = jobsHere && !!job && job !== 'admin' && job !== 'directeur' && job !== 'client_manager';
  const usersQ = useRpc('users.list', {}, { enabled: inherits });
  const treeQ = useRpc('teams.of', { id: user?.id ?? null }, { enabled: jobsHere && teamHere, staleTime: 30_000 });
  const clientMgr = (() => {
    if (!inherits || !treeQ.data || !usersQ.data || !jobsQ.data) return null;
    const bossOf = new Map(treeQ.data.all.map((p) => [p.id, p.boss] as const));
    let b: number | null = team.boss !== undefined ? team.boss : treeQ.data.boss;
    for (let n = 0; b !== null && n < 30; n++) {
      if (jobsQ.data.people[String(b)] === 'client_manager') return usersQ.data.find((u) => u.id === b) ?? null;
      b = bossOf.get(b) ?? null;
    }
    return null;
  })();
  const clientOf = clientMgr?.agencySellers?.length === 1 ? clientMgr.agencySellers : null;
  useEffect(() => {
    if (clientOf && JSON.stringify(clientOf) !== JSON.stringify(sellers)) setSellers(clientOf);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [JSON.stringify(clientOf)]);

  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (jobsHere && !job) return setErr(t('admin.users.needRole'));
    if (!roles.length) return setErr(t('admin.users.needRole'));
    const missing = [...payNeed.filter((k) => !planOf(k) && plansFor(k).length > 0).map((k) => t(`paie.tasks.${k}`)), ...boutiques.missing];
    if (missing.length) return setErr(t('admin.users.payNeed', { jobs: missing.join(', ') }));
    setErr('');
    const payPlans = payJobs.flatMap((k) => {
      const id = planOf(k);
      return id ? [{ task: k, planId: id }] : [];
    });
    const base = {
      name: name.trim(),
      email: email.trim(),
      phone: phone.trim(),
      roles,
      language,
      livreurCompanyId: roles.includes('livreur') ? company : null,
      // only the administrator gives (or takes back) the right to handle accounts — a partner's space only: a store sets
      // them in Utilisateurs › Rôles › Une personne à part
      ...(isAdmin && agency ? { canManageUsers: manage && !roles.includes('admin'), canAssign: assign && !roles.includes('admin'), canAffect: affect && !roles.includes('admin') } : {}),
      ...(agency ? { sellers } : {}),
      ...(jobsHere && job && job !== 'admin' ? { job } : {}),
      ...(payHere && payPlans.length ? { plans: payPlans } : {}),
    };
    // this boutique's own role made here (never sent to the other boutiques: it does not exist there)
    const customPart = maker && customPick !== undefined ? { customRole: customPick } : {};
    const teamErr = (x: unknown) => toast(x instanceof Error ? x.message : t('common.error'), 'bad', 8000);
    if (user && jobsHere)
      // the job first: the pyramid checks the chef against the new job (teams.place)
      void update
        .mutateAsync({ id: user.id, ...base, ...customPart, ...(password ? { password } : {}) })
        .then(() => placeTeam(user.id))
        .catch(teamErr);
    else if (user)
      void placeTeam(user.id)
        .then(() =>
          update.mutateAsync({ id: user.id, ...base, ...customPart, ...(password ? { password } : {}) }).then(
            () => boutiques.save(user.id, base.name),
            () => {}, // said by the action itself
          ),
        )
        .catch(teamErr);
    else
      void create
        .mutateAsync({ ...base, ...customPart, password })
        .then(async (made) => {
          const id = Number((made as { id: number }).id);
          await placeTeam(id).catch(teamErr);
          await boutiques.save(id, base.name).catch(teamErr);
        })
        .catch(() => {});
  };
  const flip = (r: Role) => setRoles((cur) => (cur.includes(r) ? cur.filter((x) => x !== r) : [...cur, r]));

  return (
    <Modal
      title={user ? t('admin.users.formEdit', { name: user.name }) : fromPyramid ? (under ? tp('jobs.newUnder', { name: under.name }) : tp('jobs.newTop')) : t('admin.users.formNew')}
      onClose={onClose}
      footer={
        <>
          <button type="button" className="btn" onClick={onClose}>
            {t('admin.cancel')}
          </button>
          <button type="submit" form="px-user-form" className="btn primary" disabled={busy || !!phoneBad.problem}>
            {user ? t('admin.users.save') : t('admin.users.create')}
          </button>
        </>
      }
    >
      <form id="px-user-form" onSubmit={submit}>
        <div className="grid2">
          <Field label={t('admin.users.name')}>
            <input value={name} onChange={(e) => setName(e.target.value)} required minLength={ADMIN_LIMITS.teamNameMin} maxLength={ADMIN_LIMITS.teamNameMax} autoComplete="off" />
          </Field>
          <Field label={t('admin.users.phone')} hint={phoneBad.problem ? <span className="form-err">{t(`auth.phoneErr.${phoneBad.problem}`)}</span> : t('admin.users.phoneHint')}>
            <input required minLength={9} aria-invalid={!!phoneBad.problem} value={phone} onChange={(e) => setPhone(e.target.value)} inputMode="tel" maxLength={ACCOUNT_LIMITS.phoneMax} className="ltr" placeholder="0550 00 00 00" />
          </Field>
          <Field label={t('admin.users.email')}>
            <input type="email" value={email} onChange={(e) => setEmail(e.target.value)} required className="ltr" autoComplete="off" />
          </Field>
          <Field label={t('admin.users.password')} hint={user ? t('admin.users.passwordKeep') : `${t('admin.users.passwordHint')} ${t('admin.users.passwordAccount')}`}>
            <input type="password" value={password} onChange={(e) => setPassword(e.target.value)} required={!user} minLength={ACCOUNT_LIMITS.passwordMin} autoComplete="new-password" />
          </Field>
        </div>
        {jobsHere ? (
          <>
            <JobField value={job} onChange={pickJob} canAdmin={isAdmin} had={user ? savedJob : null} allowed={allowedJobs} />
            <JobAlso job={job} roles={roles} onChange={setRoles} />
          </>
        ) : (
        <Field label={t('admin.users.roles')} hint={t('admin.users.rolesHint')}>
          <div className="row" style={{ flexWrap: 'wrap', gap: '6px 14px' }}>
            {(agency ? (mk ? MARKETER_ROLES : AGENCY_ROLES) : ROLE_ORDER)
              .filter((r) => (isAdmin || r !== 'admin') && (!!agency || !NO_NEW.includes(r) || !!user?.roles.includes(r)) && giveable(r))
              .map((r) => (
                <label key={r} className="row nowrap" style={{ gap: 6 }}>
                  <input type="checkbox" checked={roles.includes(r)} onChange={() => flip(r)} disabled={user?.id === me && r === 'admin'} />
                  {roleName(r)}
                </label>
              ))}
          </div>
        </Field>
        )}
        {maker && ((cq.data?.roles.length ?? 0) > 0 || !!customNow) && (
          <Field label={t('rights.custom.field')} hint={customLocked ? t('rights.custom.fieldLocked', { name: customNow?.name ?? '' }) : t('rights.custom.fieldHint')}>
            <select
              value={customVal ?? ''}
              disabled={customLocked}
              onChange={(e) => {
                const v = e.target.value || null;
                setCustomPick(v);
                // the role it starts from comes with it
                const c = cq.data?.roles.find((x) => x.id === v);
                if (c && !roles.includes(c.base)) setRoles((cur) => [...cur, c.base]);
              }}
            >
              <option value="">{t('rights.custom.none')}</option>
              {customNow && !cq.data?.roles.some((x) => x.id === customNow.id) && <option value={customNow.id}>{customNow.name}</option>}
              {(cq.data?.roles ?? []).map((c) => (
                <option key={c.id} value={c.id}>
                  {c.name} · {t('rights.custom.from', { base: t(`roles.${c.base}`) })}
                </option>
              ))}
            </select>
          </Field>
        )}
        <BoutiquesField of={boutiques} customRole={customVal ? (cq.data?.roles.find((c) => c.id === customVal)?.name ?? customNow?.name ?? null) : null} />
        {payJobs.length > 0 && (
          <Field label={t('admin.users.payPlans')} hint={t(roles.includes('admin') ? 'admin.users.payPlansHintAdmin' : 'admin.users.payPlansHint')}>
            <div className="px-payplans">
              {payJobs.map((k) => {
                const list = plansFor(k);
                const need = payNeed.includes(k);
                return (
                  <label key={k} className="px-payplan">
                    <span>
                      <b>{t(`paie.tasks.${k}`)}</b> <em className={need ? 'px-payplan-req' : 'muted'}>{need ? t('paie.board.plans.required') : t('paie.board.plans.optional')}</em>
                    </span>
                    {list.length ? (
                      <PlanSelect need={need} plans={list} value={planOf(k)} onChange={(id) => setPlans((x) => ({ ...x, [k]: id }))} />
                    ) : (
                      <span className="form-err">
                        {t('admin.users.payNoPlanYet')} {payQ.data && <a href={payQ.data.plansUrl}>{t('paie.board.plans.create')}</a>}
                      </span>
                    )}
                  </label>
                );
              })}
            </div>
          </Field>
        )}
        {jobsHere && job && job !== 'admin' ? (
          <BossField
            userId={user?.id ?? null}
            job={job}
            value={team.boss !== undefined ? team.boss : (treeQ.data?.boss ?? null)}
            onChange={(b) => setTeam({ ...team, boss: b })}
            fixed={fromPyramid && under ? { name: under.name, job: under.job } : null}
          />
        ) : (
          teamHere && <TeamField userId={user?.id ?? null} chef={roles.includes('agent_manager')} value={team} onChange={setTeam} />
        )}
        {jobsHere && job === 'client_manager' ? (
          <ClientField value={sellers} onChange={setSellers} />
        ) : clientOf && clientMgr ? (
          <p className="muted small">{tp('jobs.clientFrom', { name: clientMgr.name })}</p>
        ) : (
          agency && <SellersField value={sellers} onChange={setSellers} />
        )}
        {isAdmin && !agency && !roles.includes('admin') && (
          <p className="muted small">
            {t('rights.formExtras')} <a href="#/utilisateurs/roles/confirmation">{t('rights.formExtrasLink')}</a>
          </p>
        )}
        {jobsHere && job && job !== 'admin' && !LEADING_JOBS.includes(job) ? null : (
        <ExtrasBox folded={jobsHere} label={tp('jobs.extras')}>
        {isAdmin && agency && !roles.includes('admin') && (
          <Field label={t('admin.users.manageUsers')} hint={t('admin.users.manageUsersHint')}>
            <label className="row nowrap" style={{ gap: 8 }}>
              <input type="checkbox" checked={manage} onChange={(e) => setManage(e.target.checked)} />
              🔑 {t('admin.users.manageUsersLabel')}
            </label>
          </Field>
        )}
        {isAdmin && agency && !mk && !roles.includes('admin') && (
          <Field label={t('admin.users.canAssign')} hint={t('admin.users.canAssignHint')}>
            <label className="row nowrap" style={{ gap: 8 }}>
              <input type="checkbox" checked={assign} onChange={(e) => setAssign(e.target.checked)} />
              {t('admin.users.canAssignLabel')}
            </label>
          </Field>
        )}
        </ExtrasBox>
        )}
        <div className="grid2">
          {roles.includes('livreur') && (
            <Field label={t('admin.users.company')}>
              <select value={company ?? ''} onChange={(e) => setCompany(e.target.value ? Number(e.target.value) : null)}>
                <option value="">{t('admin.users.companyNone')}</option>
                {companies.data?.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.name}
                  </option>
                ))}
              </select>
            </Field>
          )}
          <Field label={t('admin.users.language')}>
            <select value={language} onChange={(e) => setLanguage(e.target.value as typeof language)}>
              {LANGUAGES.map((l) => (
                <option key={l} value={l}>
                  {l === 'fr' ? 'Français' : l === 'en' ? 'English' : 'العربية'}
                </option>
              ))}
            </select>
          </Field>
        </div>
        {err && <p className="error">{err}</p>}
      </form>
      {user && user.id !== me && user.id !== ownerId && isAdmin && <TwoStepReset id={user.id} />}
      {user && (
        <div className="row" style={{ marginTop: 14, gap: 8, flexWrap: 'wrap', borderTop: '1px solid var(--line)', paddingTop: 12 }}>
          {newPw ? (
            <div className="okbox px-newpw">
              <p>{t('admin.users.resetDone')}</p>
              <div className="px-newpw-row">
                <code className="ltr px-newpw-code">{newPw}</code>
                <button type="button" className="btn small" onClick={async () => toast((await copyText(newPw)) ? t('admin.users.copied') : t('common.error'), 'ok')}>
                  <Icon name="copy" /> {t('admin.users.copy')}
                </button>
                <a className="btn small" target="_blank" rel="noreferrer" href={waLink(user.phone, t('admin.users.waText', { name: user.name, email: user.email, password: newPw, site: location.origin }))}>
                  <Icon name="whatsapp" /> WhatsApp
                </a>
              </div>
              <p className="small muted">{t('admin.users.resetNote')}</p>
            </div>
          ) : (
            <ConfirmButton question={t('admin.users.resetConfirm')} onConfirm={() => reset.mutate({ id: user.id })}>
              {t('admin.users.reset')}
            </ConfirmButton>
          )}
          {user.id !== me &&
            (user.active ? (
              leavePlans.length ? (
                <LeaveConfirm
                  label={t('admin.users.deactivate')}
                  question={t('admin.users.deactivateConfirm')}
                  yes={t('admin.users.leave.yesOff')}
                  plans={leavePlans}
                  paidUntil={payQ.data?.paidUntil ?? null}
                  keep
                  busy={toggle.isPending}
                  onConfirm={(from) => toggle.mutate({ id: user.id, active: false, ...(from ? { plansFrom: from } : {}) })}
                />
              ) : (
                <ConfirmButton className="btn small danger" disabled={leaveWait} question={t('admin.users.deactivateConfirm')} onConfirm={() => toggle.mutate({ id: user.id, active: false })}>
                  {t('admin.users.deactivate')}
                </ConfirmButton>
              )
            ) : (
              <button type="button" className="btn small ok" onClick={() => toggle.mutate({ id: user.id, active: true })}>
                {t('admin.users.activate')}
              </button>
            ))}
          {canArchive && leavePlans.length > 0 && (
            <LeaveConfirm
              className="btn small ghost"
              label={t('admin.users.archive')}
              question={t('admin.users.archiveConfirm')}
              yes={t('admin.users.leave.yesArchive')}
              plans={leavePlans}
              paidUntil={payQ.data?.paidUntil ?? null}
              keep={false}
              busy={archive.isPending}
              onConfirm={(from) => archive.mutate({ kind: 'users', ids: [user.id], archived: true, ...(from ? { plansFrom: from } : {}) })}
            />
          )}
          {canArchive && !leavePlans.length && (
            <ConfirmButton className="btn small ghost" disabled={archive.isPending || leaveWait} question={t('admin.users.archiveConfirm')} onConfirm={() => archive.mutate({ kind: 'users', ids: [user.id], archived: true })}>
              <Icon name="archive" /> {t('admin.users.archive')}
            </ConfirmButton>
          )}
        </div>
      )}
    </Modal>
  );
}

/** The roles that sit in a team (team levels): a chef d'équipe and the people who work orders. */
const TEAM_ROLES: Role[] = ['agent_manager', 'confirmation', 'suivi', 'sav', 'cm'];
/** undefined: unchanged (the server keeps what it has) */
type TeamPick = { boss: number | null | undefined; people: number[] | undefined };

/**
 * « Son équipe » in the form (the owner, 8 Dec 2026, choice 1 « Dans la fiche »): his level (Agent, Chef d'équipe,
 * Manager = a chef with chefs under him), his boss and, for a chef, the people right under him. One boss each: picking
 * someone who is with another chef moves him (teamtree.ts › place).
 */
function TeamField({ userId, chef, value, onChange }: { userId: number | null; chef: boolean; value: TeamPick; onChange: (v: TeamPick) => void }) {
  const { t } = useTranslation();
  const q = useRpc('teams.of', { id: userId }, { staleTime: 30_000 });
  if (!q.data) return null;
  const d = q.data;
  const byId = new Map(d.all.map((p) => [p.id, p]));
  const under = new Set(d.under);
  const boss = value.boss !== undefined ? value.boss : d.boss;
  const people = value.people ?? d.people;
  const hasChefUnder = people.some((id) => byId.get(id)?.chef);
  const level = !chef ? 'levelAgent' : hasChefUnder ? 'levelManager' : 'levelChef';
  // everyone under him with the ticks of now: each one picked and the people under them
  const liveUnder = people.reduce((n, id) => n + 1 + (byId.get(id)?.under ?? 0), 0);
  // a boss: a chef who is not him and not under him (a loop); a limited chef: only inside his tree
  const bosses = d.all.filter((p) => p.chef && p.id !== userId && !under.has(p.id) && p.mine);
  // under him: anyone but him and his own boss line
  const pickable = d.all.filter((p) => p.id !== userId && p.id !== boss && (p.mine || p.boss === null));
  const flip = (id: number) => onChange({ ...value, people: people.includes(id) ? people.filter((x) => x !== id) : [...people, id] });
  return (
    <Field label={t('admin.users.team.teamField')} hint={t('admin.users.team.teamHint')}>
      <div className="px-team">
        <div className="px-team-level">
          {(['levelAgent', 'levelChef', 'levelManager'] as const).map((k) => (
            <span key={k} className={`px-team-chip${k === level ? ' on' : ''}`}>
              {t(`admin.users.team.${k}`)}
            </span>
          ))}
          {chef && liveUnder > 0 && <span className="muted small">{t('admin.users.team.under', { n: liveUnder })}</span>}
        </div>
        <label className="px-team-row">
          <span>{t('admin.users.team.boss')}</span>
          <select value={boss ?? ''} onChange={(e) => onChange({ ...value, boss: e.target.value ? Number(e.target.value) : null })}>
            <option value="">{t('admin.users.team.bossNone')}</option>
            {bosses.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name} · {t(p.under > 0 && d.all.some((x) => x.boss === p.id && x.chef) ? 'admin.users.team.levelManager' : 'admin.users.team.levelChef')}
              </option>
            ))}
          </select>
        </label>
        {chef ? (
          <div className="px-team-row">
            <span>{t('admin.users.team.people')}</span>
            <div className="px-team-people">
              {pickable.map((p) => {
                const on = people.includes(p.id);
                const other = !on && p.boss !== null && p.boss !== userId ? byId.get(p.boss)?.name : null;
                return (
                  <button type="button" key={p.id} className={`px-team-chip${on ? ' on' : ''}`} aria-pressed={on} onClick={() => flip(p.id)}>
                    {on && <Icon name="check" />} {p.name}
                    {p.chef && <em> · {t('admin.users.team.levelChef')}</em>}
                    {other && <em> · {t('admin.users.team.at', { name: other })}</em>}
                  </button>
                );
              })}
            </div>
            <small className="muted">{t('admin.users.team.peopleHint')}</small>
          </div>
        ) : (
          <small className="muted">{t('admin.users.team.teamOnlyChef')}</small>
        )}
      </div>
    </Field>
  );
}

/**
 * An agency's person: every seller (also the new ones), or some sellers — and for each one, all the agency's products
 * there or some of them.
 */
function SellersField({ value, onChange }: { value: AgencySellerWork[] | null; onChange: (v: AgencySellerWork[] | null) => void }) {
  const { t } = useTranslation();
  const tp = useTp();
  const q = useRpc('agency.sellerChoices', {}, { staleTime: 60_000 });
  const list = q.data ?? [];
  const some = value !== null;
  const of = (store: number) => value?.find((w) => w.store === store);
  const set = (store: number, w: AgencySellerWork | null) => onChange([...(value ?? []).filter((x) => x.store !== store), ...(w ? [w] : [])]);
  return (
    <Field label={t('agency.users.sellers')} hint={tp('users.sellersHint')}>
      <div className="agx-sellers">
        <label className="agx-radio">
          <input type="radio" name="agx-sellers" checked={!some} onChange={() => onChange(null)} />
          <span>
            <b>{t('agency.users.allSellers')}</b>
            <small className="muted">{t('agency.users.allSellersSub')}</small>
          </span>
        </label>
        <label className="agx-radio">
          <input type="radio" name="agx-sellers" checked={some} onChange={() => onChange(list.filter((c) => c.status === 'active').map((c) => ({ store: c.store.id, products: null })))} />
          <span>
            <b>{t('agency.users.someSellers')}</b>
            <small className="muted">{t('agency.users.someSellersSub')}</small>
          </span>
        </label>
        {some && (
          <ul className="agx-seller-list">
            {!list.length && <li className="muted small">{q.isLoading ? t('common.loading') : t('agency.home.noSeller')}</li>}
            {list.map((c) => {
              const w = of(c.store.id);
              return (
                <li key={c.store.id} className={w ? 'on' : ''}>
                  <label className="agx-seller-row">
                    <input type="checkbox" checked={!!w} onChange={(e) => set(c.store.id, e.target.checked ? { store: c.store.id, products: null } : null)} />
                    <b>{c.store.name}</b>
                    {c.status === 'pending' && <small className="muted">{t('agency.lst.pending')}</small>}
                  </label>
                  {w && (
                    <div className="agx-seller-prod">
                      <select value={w.products ? 'some' : 'all'} aria-label={t('agency.users.productsOf', { store: c.store.name })} onChange={(e) => set(c.store.id, { store: c.store.id, products: e.target.value === 'all' ? null : [] })}>
                        <option value="all">{t('agency.users.allProducts')}</option>
                        <option value="some">{t('agency.users.someProducts')}</option>
                      </select>
                      {w.products && <ProductsPick store={c.store.id} value={w.products} onChange={(p) => set(c.store.id, { store: c.store.id, products: p })} />}
                    </div>
                  )}
                </li>
              );
            })}
          </ul>
        )}
      </div>
    </Field>
  );
}

/** Some of a seller's products (the agency's there). */
function ProductsPick({ store, value, onChange }: { store: number; value: number[]; onChange: (v: number[]) => void }) {
  const { t } = useTranslation();
  const q = useRpc('agency.products', { store }, { staleTime: 60_000 });
  if (q.isLoading) return <small className="muted">{t('common.loading')}</small>;
  return (
    <div className="agx-prods">
      {(q.data ?? []).map((p) => {
        const on = value.includes(p.id);
        return (
          <label key={p.id} className={`chip agx-prod${on ? ' on' : ''}`}>
            <input type="checkbox" checked={on} onChange={() => onChange(on ? value.filter((x) => x !== p.id) : [...value, p.id])} />
            {p.name}
          </label>
        );
      })}
      {!value.length && <small className="form-err">{t('agency.users.pickProduct')}</small>}
    </div>
  );
}

/**
 * The person's second login step (they lost their phone and their backup codes): shown only when it is on. The server
 * refuses it for someone who also works elsewhere, and says so.
 */
function TwoStepReset({ id }: { id: number }) {
  const { t } = useTranslation();
  const real = backend.kind !== 'demo';
  const q = useQuery({ queryKey: ['auth.twostep.of', id], queryFn: () => server.twoStepOf(id), enabled: real });
  const reset = useMutation({
    mutationFn: () => server.request<{ ok: true }>('/auth/twostep/reset', { id }),
    onSuccess: () => {
      toast(t('admin.users.twoStep.done'), 'ok');
      void q.refetch();
    },
    onError: (e) => toast(e.message || t('common.error'), 'bad', 8000),
  });
  if (!q.data?.on) return null;
  return (
    <div className="row" style={{ marginTop: 14, gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
      <span className="small">
        <Icon name="lock" /> {t('admin.users.twoStep.on')}
      </span>
      <ConfirmButton question={t('admin.users.twoStep.confirm')} disabled={reset.isPending} onConfirm={() => reset.mutate()}>
        {t('admin.users.twoStep.reset')}
      </ConfirmButton>
    </div>
  );
}
