// Réclamations, the same on a computer and a phone (the owner, 30 Nov 2026): which ones the « Relivrer » button made
// (with the motif chosen there), and the filters of the list — by team in a store, by seller with every seller.
import { useTranslation } from 'react-i18next';
import { Icon } from '../../ui/kit';
import { TeamFilter } from '../../ui/filters';
import type { ClaimRow, useClaimList } from './claimKit';

/** What the réclamation is about: « Relivrer » and its motif, or « Réclamation » and its problem (made by hand). */
export function ClaimWhat({ c }: { c: ClaimRow }) {
  const { t } = useTranslation();
  const reason = t(`suivi.rec.reasons.${c.reason}`, { defaultValue: c.reason });
  return (
    <span className="bjr-what">
      <span className={`bjr-via${c.byRelivrer ? ' rel' : ''}`} title={t(c.byRelivrer ? 'suivi.rec.via.relivrerTip' : 'suivi.rec.via.handTip')}>
        {c.byRelivrer && <Icon name="refresh" />}
        {t(c.byRelivrer ? 'suivi.rec.via.relivrer' : 'suivi.rec.via.hand')}
      </span>{' '}
      <span dir="auto">{c.byRelivrer ? c.details.trim() || reason : reason}</span>
    </span>
  );
}

/** « Vendeur » with every seller together (each seller's own numbers), « Équipe » in a store (Utilisateurs › Équipes). */
export function ClaimFilters({ L }: { L: ReturnType<typeof useClaimList> }) {
  const { t } = useTranslation();
  if (!L.all) return <div className="bjr-filters"><TeamFilter value={L.team} onChange={L.setTeam} /></div>;
  if (L.sellers.length < 2) return null;
  return (
    <div className="bjr-filters">
      <label className="field more-f">
        <span className="lab">{t('suivi.rec.seller')}</span>
        <select value={L.seller} onChange={(e) => L.setSeller(Number(e.target.value))}>
          <option value={0}>{t('suivi.rec.allSellers')}</option>
          {L.sellers.map((x) => (
            <option key={x.id} value={x.id}>
              {x.name}
            </option>
          ))}
        </select>
      </label>
    </div>
  );
}
