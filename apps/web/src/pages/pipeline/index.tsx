// « Leads »: a service seller's road till the person pays (the owner, 21 Dec 2026: « we have steps leads qualify leads rdv
// negotiation done we have closed and loss »), in the place of « Commandes » (shared business.ts). One page per step, each
// with its own tabs like Confirmation (« 1 but like in confirmation »): À filtrer (the score and the filter agent, design
// 5 « Matrice »), Qualifiés (the closer fixes the RDV during the call, design 1), RDV, Négociation (Formation and École
// only: business.ts › NEGOTIATES), Terminé (« Closés » = the person paid, « Perdus »). The server: core modules/pipeline.ts.
import { MENU_TABS, menuTabName } from '@pilotix/shared';
import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useRpc } from '../../lib/query';
import { tabOn } from '../../lib/rights';
import { ErrorBox, Icon, Loading, StageBar } from '../../ui/kit';
import type { PageProps } from '../registry';
import { CloserList } from './CloserList';
import { FilterList } from './FilterList';
import { SimpleList } from './OtherLists';
import { FilterSettings, ScriptSettings } from './Settings';
import './pipeline.css';

type Step = 'filtre' | 'qualifies' | 'rdvs' | 'nego' | 'closes';

/** Each step's icon (the menu's) on its empty tabs. */
const ICON: Record<Step, string> = { filtre: 'filter', qualifies: 'userplus', rdvs: 'calendar', nego: 'handshake', closes: 'checkcircle' };
/** The tabs whose tools come in the next parts (the door, the agenda, the follow-ups of a negotiation). */
const NEXT = new Set(['rdvs/venus', 'rdvs/absents', 'rdvs/agenda', 'rdvs/reglages', 'nego/relancer', 'nego/accord', 'nego/reglages']);

function StepPage({ step, sub }: { step: Step; sub?: string }) {
  const { t } = useTranslation();
  const all = MENU_TABS[step] as readonly string[];
  // the tabs in the bar; « Réglages » apart at the end, with its gear, for who may change them (like Confirmation)
  const tabs = all.filter((k) => k !== 'reglages' && tabOn(step, k));
  const cfg = all.includes('reglages') && tabOn(step, 'reglages') ? { key: 'reglages', label: t(menuTabName(step, 'reglages')), href: `#/${step}/reglages` } : null;
  const view = sub === 'reglages' && cfg ? 'reglages' : sub && tabs.includes(sub) ? sub : (tabs[0] ?? '');
  const [typed, setTyped] = useState('');
  const [q, setQ] = useState('');
  useEffect(() => {
    const k = window.setTimeout(() => setQ(typed.trim()), 300);
    return () => window.clearTimeout(k);
  }, [typed]);
  const [more, setMore] = useState(0);
  useEffect(() => setMore(0), [view, q]);
  const listed = view !== 'reglages' && view !== 'agenda';
  const rows = useRpc('pipeline.list', { page: step, tab: view, ...(q ? { q } : {}), ...(more ? { offset: more } : {}) }, { enabled: listed && !!view });
  const set = useRpc('pipeline.settings', {});
  const counts = rows.data?.counts ?? {};
  const settings = set.data?.settings;
  return (
    <div className="ldf">
      <StageBar flow={step === 'filtre' || step === 'qualifies'} current={view} end={cfg} items={tabs.map((k) => ({ key: k, label: t(menuTabName(step, k)), href: `#/${step}/${k}`, count: counts[k] }))} />
      {listed && (
        <div className="ldf-tools">
          <p className="ldf-intro">{t(`leadsflow.empty.${step}.${view}`)}</p>
          <label className="ldf-search">
            <Icon name="search" />
            <input type="search" value={typed} onChange={(e) => setTyped(e.target.value)} placeholder={t('leadsflow.search')} aria-label={t('leadsflow.search')} />
          </label>
        </div>
      )}
      {set.error ? (
        <ErrorBox error={set.error} onRetry={() => set.refetch()} />
      ) : !settings ? (
        <Loading />
      ) : view === 'reglages' ? (
        NEXT.has(`${step}/reglages`) ? (
          <Next step={step} view={view} />
        ) : step === 'qualifies' ? (
          <ScriptSettings settings={settings} />
        ) : (
          <FilterSettings settings={settings} />
        )
      ) : NEXT.has(`${step}/${view}`) ? (
        <Next step={step} view={view} />
      ) : rows.error ? (
        <ErrorBox error={rows.error} onRetry={() => rows.refetch()} />
      ) : !rows.data ? (
        <Loading />
      ) : !rows.data.rows.length ? (
        <section className="ldf-empty">
          <span className="ldf-empty-ic">
            <Icon name={ICON[step]} />
          </span>
          <p className="ldf-empty-t">{q ? t('leadsflow.noneFound') : t(`leadsflow.none.${step}.${view}`)}</p>
        </section>
      ) : (
        <>
          {step === 'filtre' ? (
            <FilterList rows={rows.data.rows} tab={view as 'nouveaux' | 'encours' | 'nonqualifies'} settings={settings} />
          ) : step === 'qualifies' ? (
            <CloserList rows={rows.data.rows} settings={settings} />
          ) : (
            <SimpleList rows={rows.data.rows} kind={step === 'rdvs' ? 'rdv' : step === 'nego' ? 'nego' : view === 'perdus' ? 'lost' : 'closed'} />
          )}
          {(rows.data.total > rows.data.rows.length + more || more > 0) && (
            <div className="ldf-more">
              <span>{t('leadsflow.shown', { from: more + 1, to: more + rows.data.rows.length, total: rows.data.total })}</span>
              {more > 0 && (
                <button type="button" className="btn small" onClick={() => setMore(Math.max(0, more - 50))}>
                  {t('leadsflow.prev')}
                </button>
              )}
              {rows.data.total > more + rows.data.rows.length && (
                <button type="button" className="btn small" onClick={() => setMore(more + 50)}>
                  {t('leadsflow.next')}
                </button>
              )}
            </div>
          )}
          {step === 'filtre' && view !== 'nonqualifies' && (
            <p className="ldf-legendp">
              <span className="ldf-ask">
                <span className="ldf-ask-l">{t('leadsflow.ask')}</span>
              </span>{' '}
              {t('leadsflow.legend')}
            </p>
          )}
        </>
      )}
    </div>
  );
}

/** A tab whose tools come in the next part: what it will hold. */
function Next({ step, view }: { step: Step; view: string }) {
  const { t } = useTranslation();
  return (
    <section className="ldf-empty">
      <span className="ldf-empty-ic">
        <Icon name={ICON[step]} />
      </span>
      <p className="ldf-empty-t">{t(`leadsflow.empty.${step}.${view}`)}</p>
      <p className="ldf-empty-n">{t('leadsflow.nextPart')}</p>
    </section>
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
