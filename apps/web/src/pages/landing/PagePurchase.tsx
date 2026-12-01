// A landing page's own Meta choices, like « Où vit cette page »: when its orders count as a « Purchase » (« à la
// commande » or « à la confirmation ») and whether its abandoned orders (a number left without sending the form) count.
// « Par défaut » follows Réglages › Pixel Meta: picking the shop's choice follows it, not a copy of today's choice.
import { useId } from 'react';
import { useTranslation } from 'react-i18next';
import { useRpc } from '../../lib/query';
import { Icon } from '../../ui/kit';

/** 'default' = as the boutique chose (Réglages), else this page's own */
export type PagePurchaseAt = 'default' | 'order' | 'confirmed';
export type AbandonedPurchase = 'default' | 'count' | 'skip';

/** two cards, the boutique's one marked « par défaut »; its own choice shows a way back */
function Choice<K extends string>({ title, keys, shop, value, label, help, onChange }: { title: string; keys: K[]; shop: K; value: K | 'default'; label: (k: K) => string; help: (k: K) => string; onChange: (v: K | 'default') => void }) {
  const { t } = useTranslation();
  const id = useId();
  const eff: K = value === 'default' ? shop : value;
  return (
    <>
      <span className="lp-addr-h" id={`${id}-h`}>
        {title}
      </span>
      <div className="lp-addr-list" role="radiogroup" aria-labelledby={`${id}-h`}>
        {keys.map((k) => (
          <label key={k} className={`lp-level lp-addr-opt ${eff === k ? 'on' : ''}`}>
            <input type="radio" name={`${id}-c`} checked={eff === k} onChange={() => onChange(k === shop ? 'default' : k)} />
            <span className="lp-radio" aria-hidden="true" />
            <span className="lp-addr-txt">
              <b>
                {label(k)}
                {k === shop && <span className="chip lp-def">{t('landing.where.default')}</span>}
              </b>
              <small>{help(k)}</small>
            </span>
          </label>
        ))}
      </div>
      {eff !== shop && (
        <button type="button" className="lp-where-back" onClick={() => onChange('default')}>
          <Icon name="refresh" /> {t('landing.pm.back')}
        </button>
      )}
    </>
  );
}

export function PagePurchase({ at, abandoned, onAt, onAbandoned }: { at: PagePurchaseAt; abandoned: AbandonedPurchase; onAt: (v: PagePurchaseAt) => void; onAbandoned: (v: AbandonedPurchase) => void }) {
  const { t } = useTranslation();
  const s = useRpc('landing.settings.get', {}, { staleTime: 60_000, refetchOnWindowFocus: false }).data?.settings;
  if (!s) return null;
  return (
    <div className="lp-addr lp-where lp-pm">
      <Choice
        title={t('landing.set.purchaseAt')}
        keys={['order', 'confirmed']}
        shop={s.purchaseAt}
        value={at}
        label={(k) => t(`landing.set.pa.${k}`)}
        help={(k) => t(`landing.set.paHelp.${k}`)}
        onChange={onAt}
      />
      <Choice
        title={t('landing.pm.abTitle')}
        keys={['count', 'skip']}
        shop={s.abandonedPurchase ? 'count' : 'skip'}
        value={abandoned}
        label={(k) => t(`landing.pm.${k}`)}
        help={(k) => t(`landing.pm.${k}Help`)}
        onChange={onAbandoned}
      />
      <p className="lp-addr-note">
        <span>{t('landing.pm.note', { where: `${t('landing.tabs.reglages')} › ${t('landing.set.meta')}` })}</span>
      </p>
    </div>
  );
}
