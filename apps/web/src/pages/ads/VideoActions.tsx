// A video's buttons, on its line of « Résultats par produit », its card on the phone and the product's page (the owner,
// 10 Dec 2026: « we will be able to turn ad off from here and raise budget or minus the budget »): the ad itself on or
// off (ads.ctl.act on the ad), and its ad set's daily budget (its campaign's, when the campaign holds the budget): « − »
// and « + » open « Changer le budget » at −20 % / +20 %, with the owner's limits as everywhere (a big rise asks him).
import { useState } from 'react';
import { createPortal } from 'react-dom';
import { useTranslation } from 'react-i18next';
import { ADS_PILOT_LIMITS as PL } from '@pilotix/shared';
import { useAction } from '../../lib/query';
import { Icon } from '../../ui/kit';
import { BudgetModal, clientId, useControls } from './pilot/Hub';
import './videoActions.css';

const usd = (v: number) => `${v.toLocaleString('fr-FR', { maximumFractionDigits: 2 })} $`;

export function VideoActions({ ad }: { ad: { id: string; status: string | null; adsetId: string } }) {
  const { t } = useTranslation();
  const { ctl, byId } = useControls();
  const act = useAction('ads.ctl.act', { success: (r) => (r.status === 'waiting_yes' ? t('pilotads.sentToOwner') : t('pilotads.doneToast')) });
  const [suggest, setSuggest] = useState<number | null>(null);
  // the buttons' state (ads.ctl.state) not read yet, or not allowed: no buttons
  if (!ctl) return null;
  const o = byId.get(ad.adsetId) ?? null;
  const live = ad.status === 'ACTIVE';
  const stopped = !!ctl.guard.stopped;
  const fixed = !o || !o.budgetLevel || o.budgetUsd === null;
  const step = (k: number) => setSuggest(Math.max(PL.dailyUsdMin, Math.round((o?.budgetUsd ?? 0) * k * 10) / 10));
  return (
    <span className="vact" onClick={(e) => e.stopPropagation()}>
      <button
        type="button"
        className={`vact-on${live ? '' : ' is-off'}`}
        disabled={act.isPending || ad.status === 'ARCHIVED' || ad.status === 'DELETED' || (!live && stopped)}
        title={!live && stopped ? t('pilotads.stop.isOn') : live ? t('ads.vTurnOffTip') : t('ads.vTurnOnTip')}
        onClick={() => act.mutate({ objectId: ad.id, op: live ? 'pause' : 'resume', clientId: clientId() })}
      >
        <Icon name={live ? 'pause' : 'play'} />
        {live ? t('ads.vTurnOff') : t('ads.vTurnOn')}
      </button>
      {o && (
        <span className="vact-bud" title={o.budgetLevel === 'campaign' ? t('pilotads.budget.campaign', { name: o.campaignName ?? '' }) : t('ads.vBudgetTip')}>
          <small>{o.budgetLevel === 'campaign' ? t('ads.vBudgetCampaign') : t('ads.vBudgetAdset')}</small>
          <button type="button" aria-label={t('ads.vBudgetDown')} disabled={act.isPending || fixed || o.waiting} onClick={() => step(0.8)}>
            −
          </button>
          <b className="ltr">{fixed ? t('ads.vBudgetMeta') : t('ads.vBudgetDay', { v: usd(o.budgetUsd ?? 0) })}</b>
          <button type="button" aria-label={t('ads.vBudgetUp')} disabled={act.isPending || fixed || o.waiting} onClick={() => step(1.2)}>
            +
          </button>
          {o.waiting && (
            <span className="vact-wait" title={t('pilotads.waitingYes')}>
              <Icon name="clock" />
            </span>
          )}
        </span>
      )}
      {/* (over the whole screen: the table's own box would hold it) */}
      {suggest !== null && o && createPortal(<BudgetModal o={o} ctl={ctl} suggested={suggest} onClose={() => setSuggest(null)} />, document.body)}
    </span>
  );
}
