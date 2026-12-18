// Paie et tarifs (owner, 7 Dec 2026: « for each admin he have three things: fees — he can do his fees template and
// assign people to it — and for agency the same plus the invoices prices … all in one place »; his choice 1: one menu,
// the same for the seller and the agency). The admin, and the people he chose in « Accès ».
//   - Modèles: the fee templates (confirmation, suivi, salaire…)
//   - Personnes: who is on which template, and paying them (the pay board)
//   - Prix vendeurs (an agency): what each seller pays the agency
//     (its admin also sees the profit, here and in Personnes: the owner, 18 Dec 2026, Profit.tsx)
//   - Agences (a seller): the agencies' prices, used only on the orders given to them; his own agents keep his fees
//   - Charges (an agency's admin only; the owner, 9–10 Dec 2026): the month's charges and net profit, and the
//     Directeur's share of it
//   - Accès (the admin): who else manages the pay
// A marketing agency (a marketer's space; the owner's choices of 17 Dec 2026) has the same page: its plans per job
// (MarketingPlans: salary, per ad set réussi, % of the profit, bonus), its people, its charges, the access — its
// sellers' prices stay in Vendeurs.
import { lazy, Suspense } from 'react';
import { useTranslation } from 'react-i18next';
import { useAction, useRpc } from '../../lib/query';
import { useSession } from '../../lib/session';
import { ErrorBox, Loading, StageBar } from '../../ui/kit';
import type { PageProps } from '../registry';
import '../agency/agency.css';
import './paie.css';

const PaieBoard = lazy(() => import('../caisse/PaieBoard').then((m) => ({ default: m.PaieBoard })));
const AgencyPaymentPlans = lazy(() => import('../admin/AgencyPaymentPlans').then((m) => ({ default: m.AgencyPaymentPlans })));
const ManagementPlans = lazy(() => import('../admin/ManagementPlans').then((m) => ({ default: m.ManagementPlans })));
const Charges = lazy(() => import('./Charges').then((m) => ({ default: m.Charges })));
const MarketingPlans = lazy(() => import('./MarketingPlans').then((m) => ({ default: m.MarketingPlans })));
const SellersProfit = lazy(() => import('./Profit').then((m) => ({ default: m.SellersProfit })));

type Tab = 'modeles' | 'personnes' | 'prix' | 'agences' | 'charges' | 'acces';

function Page({ sub, agency, marketer = false }: PageProps & { agency: boolean; marketer?: boolean }) {
  const { t } = useTranslation();
  const { session } = useSession();
  const admin = !!session?.isAdmin;
  // Charges: the agency's admin only (the owner, 10 Dec 2026: its profit and the Directeur's share are his alone); a
  // marketing agency has no « Prix vendeurs » here (its prices are in Vendeurs)
  const tabs: Tab[] = ['modeles', 'personnes', ...(marketer ? [] : [agency ? ('prix' as const) : ('agences' as const)]), ...(agency && admin ? (['charges'] as const) : []), ...(admin ? (['acces'] as const) : [])];
  const tab: Tab = tabs.includes(sub as Tab) ? (sub as Tab) : 'modeles';
  const L = (k: string) => t(`paie.tarifs.${k}`);
  return (
    <>
      <StageBar flow={false} current={tab} items={tabs.map((k) => ({ key: k, label: L(`tab.${k}`), href: `#/paie/${k}` }))} />
      <div className="ptx">
        <p className="ptx-lead">{marketer && tab === 'modeles' ? L('lead.modelesMk') : L(`lead.${tab}`)}</p>
        <Suspense fallback={<Loading />}>
          {tab === 'modeles' ? (
            marketer ? <MarketingPlans /> : agency ? <AgencyPaymentPlans bare noPayroll initialKind="agent" only={['agent']} /> : <ManagementPlans initialKind="agent" agentOnly />
          ) : tab === 'personnes' ? (
            <PaieBoard />
          ) : tab === 'prix' ? (
            <>
              {admin && <SellersProfit />}
              <AgencyPaymentPlans bare noPayroll initialKind="billing" only={['billing', 'assignment']} assign="seller" />
            </>
          ) : tab === 'agences' ? (
            <Agences />
          ) : tab === 'charges' ? (
            <Charges />
          ) : (
            <Acces />
          )}
        </Suspense>
      </div>
    </>
  );
}

export function StorePaie(p: PageProps) {
  return <Page {...p} agency={false} />;
}
export function AgencyPaie(p: PageProps) {
  return <Page {...p} agency />;
}
/** A marketing agency's (a marketer's space): its plans are its jobs' (MarketingPlans). */
export function MarketerPaie(p: PageProps) {
  return <Page {...p} agency marketer />;
}

/** A seller: the agencies' prices are theirs (read only, in Partenaires › Agences); they apply to the orders given to them. */
function Agences() {
  const { t } = useTranslation();
  return (
    <section className="card ptx-card">
      <p>{t('paie.tarifs.agences.text')}</p>
      <a className="btn" href="#/agences">
        {t('paie.tarifs.agences.open')}
      </a>
    </section>
  );
}

/** The admin: who else manages the pay (never an admin: he already does). */
function Acces() {
  const { t } = useTranslation();
  const q = useRpc('pay.access', {});
  const set = useAction('pay.accessSet', { success: t('paie.tarifs.acces.saved') });
  if (q.error) return <ErrorBox error={q.error} onRetry={() => q.refetch()} />;
  if (!q.data) return <Loading />;
  return (
    <section className="card ptx-card">
      <h3>{t('paie.tarifs.acces.title')}</h3>
      <p className="muted small">{t('paie.tarifs.acces.help')}</p>
      <ul className="ptx-people">
        {q.data.people.map((p) => (
          <li key={p.id}>
            <span>
              <b>{p.name}</b>
              <small className="muted"> · {p.roles.map((r) => t(`roles.${r}`, { defaultValue: r })).join(', ')}</small>
            </span>
            <label className="ptx-switch">
              <input type="checkbox" checked={p.on} disabled={set.isPending} onChange={(e) => set.mutate({ personId: p.id, on: e.target.checked }, { onSuccess: () => q.refetch() })} />
              <span>{t('paie.tarifs.acces.can')}</span>
            </label>
          </li>
        ))}
      </ul>
    </section>
  );
}
