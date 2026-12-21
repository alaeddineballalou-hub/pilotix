// « Leads »: a service seller's road till the person pays (the owner, 21 Dec 2026: « we have steps leads qualify leads rdv
// negotiation done we have closed and loss »), in the place of « Commandes » (shared business.ts). One page per step, each
// with its own tabs like Confirmation (« 1 but like in confirmation »): À filtrer (the score, the filter agent), Qualifiés
// (the closer fixes the RDV during the call), RDV, Négociation (Formation and École only: business.ts › NEGOTIATES),
// Terminé (« Closés » = the person paid, « Perdus »).
// Part 1 of 4: the pages and their tabs, each saying what it will hold; the leads and their buttons come in part 2.
import { MENU_TABS, menuTabName } from '@pilotix/shared';
import { useTranslation } from 'react-i18next';
import { tabOn } from '../../lib/rights';
import { Icon, StageBar } from '../../ui/kit';
import type { PageProps } from '../registry';
import './pipeline.css';

type Step = 'filtre' | 'qualifies' | 'rdvs' | 'nego' | 'closes';

/** Each step's icon (the menu's) on its empty tabs. */
const ICON: Record<Step, string> = { filtre: 'filter', qualifies: 'userplus', rdvs: 'calendar', nego: 'handshake', closes: 'checkcircle' };

function StepPage({ step, sub }: { step: Step; sub?: string }) {
  const { t } = useTranslation();
  const all = MENU_TABS[step] as readonly string[];
  // the tabs in the bar; « Réglages » apart at the end, with its gear, for who may change them (like Confirmation)
  const tabs = all.filter((k) => k !== 'reglages' && tabOn(step, k));
  const cfg = all.includes('reglages') && tabOn(step, 'reglages') ? { key: 'reglages', label: t(menuTabName(step, 'reglages')), href: `#/${step}/reglages` } : null;
  const view = sub === 'reglages' && cfg ? 'reglages' : sub && tabs.includes(sub) ? sub : (tabs[0] ?? '');
  return (
    <div className="pxl">
      <StageBar flow={step === 'filtre' || step === 'qualifies'} current={view} end={cfg} items={tabs.map((k) => ({ key: k, label: t(menuTabName(step, k)), href: `#/${step}/${k}` }))} />
      {view && (
        <section className="pxl-empty" aria-live="polite">
          <span className="pxl-empty-ic">
            <Icon name={ICON[step]} />
          </span>
          <p className="pxl-empty-t">{t(`leadsflow.empty.${step}.${view}`)}</p>
          <p className="pxl-empty-n">{t('leadsflow.next')}</p>
        </section>
      )}
    </div>
  );
}

export function Filtre({ sub }: PageProps) {
  return <StepPage step="filtre" sub={sub} />;
}
export function Qualifies({ sub }: PageProps) {
  return <StepPage step="qualifies" sub={sub} />;
}
export function Rdvs({ sub }: PageProps) {
  return <StepPage step="rdvs" sub={sub} />;
}
export function Nego({ sub }: PageProps) {
  return <StepPage step="nego" sub={sub} />;
}
export function Closes({ sub }: PageProps) {
  return <StepPage step="closes" sub={sub} />;
}
