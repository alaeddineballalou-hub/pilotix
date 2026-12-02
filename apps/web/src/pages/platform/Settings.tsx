// The platform's settings: free trial and grace days, « Bientôt » (features closed for now), sign-ups (open, stores per person), reminders e-mailed before the
// end, the referral reward, the control room's two-step login, the automatic backup door, how shops pay you (and the
// receipts' header), a message to every shop, the terms of use and privacy page. (No demo button any more: the demo lives
// only in the Pilotix artifact, 25 Nov 2026.)
import { PLATFORM_SETTINGS_LIMITS as SL, PLATFORM_SHOP_LIMITS, type ShopInfo } from '@pilotix/shared';
import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { PayInfo } from '../../layout/ShopBanner';
import { POut, Staff, usePAction, usePRpc } from '../../lib/platform';
import { Card, ErrorBox, Field, Loading } from '../../ui/kit';
import { AppBox } from './AppBox';
import { CloudflareBox } from './CloudflareBox';
import { OtpBox } from './OtpBox';
import { SoonBox } from './SoonBox';

type S = POut<'p.settings.get'>;

export function Settings({ staff }: { staff: Staff }) {
  const { t } = useTranslation();
  const q = usePRpc('p.settings.get', {});
  const plans = usePRpc('p.plans.list', {});
  const [f, setF] = useState<S | null>(null);
  useEffect(() => {
    if (q.data) setF(structuredClone(q.data));
  }, [q.data]);
  const save = usePAction('p.settings.save', { success: t('platform.saved') });
  const owner = staff.role === 'owner';
  if (q.isLoading || !f) return <Loading />;
  if (q.error) return <ErrorBox error={q.error} onRetry={() => q.refetch()} />;
  const dirty = JSON.stringify(f) !== JSON.stringify(q.data);
  // how a shop sees the payment details (the banner and the lock screen)
  const sample: ShopInfo = {
    id: 0,
    slug: 'ma-boutique',
    name: t('platform.set.sampleShop'),
    primary: false,
    demo: false,
    state: 'grace',
    plan: plans.data?.find((p) => p.code === f.trial.planCode)?.name ?? null,
    planPrice: plans.data?.find((p) => p.code === f.trial.planCode)?.priceMonth ?? null,
    trialEndsAt: null,
    paidUntil: null,
    daysLeft: 2,
    locked: false,
    features: null,
    maxUsers: null,
    maxDrivers: null,
    maxOrdersMonth: null,
    ordersMonth: null,
    planPriceYear: null,
    payment: f.payment.text.trim() || f.payment.phone.trim() || f.payment.whatsapp.trim() ? f.payment : null,
    notice: null,
    owner: true,
    ownerProfileId: null,
    stores: 0,
    canAddStore: false,
    supportUnread: 0,
  };
  const num = (v: string, min: number, max: number) => Math.max(min, Math.min(max, Number(v) || 0));
  return (
    <div className="pp-stack">
      <div className="pp-head">
        <div>
          <h1>{t('platform.nav.settings')}</h1>
          <p className="muted">{t('platform.settingsSub')}</p>
        </div>
        {owner && (
          <button type="button" className="btn primary" disabled={!dirty || save.isPending} onClick={() => save.mutate(f)}>
            {t('common.save')}
          </button>
        )}
      </div>
      <CloudflareBox owner={owner} />
      <OtpBox owner={owner} manager={staff.role === 'manager'} />
      <AppBox owner={owner} />
      <div className="pp-grid">
        <Card title={t('platform.set.trialTitle')} help={t('platform.set.trialHelp')}>
          <div className="grid2 pp-form">
            <Field label={t('platform.set.trialDays')}>
              <input disabled={!owner} type="number" min={0} max={SL.trialDaysMax} value={f.trial.days} onChange={(e) => setF({ ...f, trial: { ...f.trial, days: Math.max(0, Math.min(SL.trialDaysMax, Number(e.target.value) || 0)) } })} />
            </Field>
            <Field label={t('platform.set.graceDays')} hint={t('platform.set.graceHint')}>
              <input disabled={!owner} type="number" min={0} max={SL.graceDaysMax} value={f.trial.graceDays} onChange={(e) => setF({ ...f, trial: { ...f.trial, graceDays: Math.max(0, Math.min(SL.graceDaysMax, Number(e.target.value) || 0)) } })} />
            </Field>
            <Field label={t('platform.set.defaultPlan')}>
              <select disabled={!owner} value={f.trial.planCode} onChange={(e) => setF({ ...f, trial: { ...f.trial, planCode: e.target.value } })}>
                {(plans.data ?? [])
                  .filter((p) => !p.system && p.active)
                  .map((p) => (
                    <option key={p.code} value={p.code}>
                      {p.name}
                    </option>
                  ))}
              </select>
            </Field>
          </div>
        </Card>
        <SoonBox owner={owner} list={f.soon?.features ?? []} onChange={(features) => setF({ ...f, soon: { features } })} />
        <Card title={t('platform.set.signupTitle')} help={t('platform.set.signupHelp')}>
          <label className="check">
            <input disabled={!owner} type="checkbox" checked={f.signup.open} onChange={(e) => setF({ ...f, signup: { ...f.signup, open: e.target.checked } })} /> {t('platform.set.signupOpen')}
          </label>
          <Field label={t('platform.set.maxStores')} hint={t('platform.set.maxStoresHint')}>
            <input disabled={!owner} type="number" min={PLATFORM_SHOP_LIMITS.maxStoresMin} max={PLATFORM_SHOP_LIMITS.maxStoresMax} value={f.signup.maxStores} onChange={(e) => setF({ ...f, signup: { ...f.signup, maxStores: num(e.target.value, PLATFORM_SHOP_LIMITS.maxStoresMin, PLATFORM_SHOP_LIMITS.maxStoresMax) } })} />
          </Field>
          <p className="small muted">
            <a href="#/inscription" target="_blank" rel="noreferrer">
              {t('platform.set.signupLink')}
            </a>
          </p>
        </Card>
        <Card title={t('platform.set.remindTitle')} help={t('platform.set.remindHelp')}>
          <label className="check">
            <input disabled={!owner} type="checkbox" checked={f.reminders.on} onChange={(e) => setF({ ...f, reminders: { ...f.reminders, on: e.target.checked } })} /> {t('platform.set.remindOn')}
          </label>
          <Field label={t('platform.set.remindDays')}>
            <input disabled={!owner} type="number" min={SL.reminderDaysMin} max={SL.reminderDaysMax} value={f.reminders.daysBefore} onChange={(e) => setF({ ...f, reminders: { ...f.reminders, daysBefore: num(e.target.value, SL.reminderDaysMin, SL.reminderDaysMax) } })} />
          </Field>
        </Card>
        <Card title={t('platform.set.refTitle')} help={t('platform.set.refHelp')}>
          <label className="check">
            <input disabled={!owner} type="checkbox" checked={f.referral.on} onChange={(e) => setF({ ...f, referral: { ...f.referral, on: e.target.checked } })} /> {t('platform.set.refOn')}
          </label>
          <Field label={t('platform.set.refMonths')}>
            <input disabled={!owner} type="number" min={0} max={SL.referralMonthsMax} value={f.referral.months} onChange={(e) => setF({ ...f, referral: { ...f.referral, months: num(e.target.value, 0, SL.referralMonthsMax) } })} />
          </Field>
        </Card>
        <Card title={t('platform.pro.setTitle')} help={t('platform.pro.setHelp')}>
          <label className="check">
            <input disabled={!owner} type="checkbox" checked={f.pro.on} onChange={(e) => setF({ ...f, pro: { ...f.pro, on: e.target.checked } })} /> {t('platform.pro.setOn')}
          </label>
          <Field label={t('platform.pro.setPrice')}>
            <input disabled={!owner} type="number" min={0} max={SL.proPriceMax} value={f.pro.price} onChange={(e) => setF({ ...f, pro: { ...f.pro, price: num(e.target.value, 0, SL.proPriceMax) } })} />
          </Field>
          <p className="small muted">
            <a href="#/pro" target="_blank" rel="noreferrer">
              {t('platform.pro.setLink')}
            </a>
          </p>
        </Card>
        <Card title={t('platform.set.secTitle')} help={t('platform.set.secHelp')}>
          <label className="check">
            <input disabled={!owner} type="checkbox" checked={f.security.twoStep} onChange={(e) => setF({ ...f, security: { twoStep: e.target.checked } })} /> {t('platform.set.secTwoStep')}
          </label>
        </Card>
        {/* the backup door (web lib/door): browsers move to direct.<site> by themselves when the site does not answer */}
        <Card title={t('platform.set.doorTitle')} help={t('platform.set.doorHelp', { site: location.host, direct: `direct.${location.host.replace(/^www\./, '')}` })}>
          <label className="check">
            <input disabled={!owner} type="checkbox" checked={f.door?.on ?? true} onChange={(e) => setF({ ...f, door: { on: e.target.checked } })} /> {t('platform.set.doorOn')}
          </label>
        </Card>
        <Card title={t('platform.set.socialTitle')} help={t('platform.set.socialHelp')}>
          <div className="pp-form">
            <Field label={t('platform.set.socialGoogle')} hint={t('platform.set.socialGoogleHint', { site: location.origin })}>
              <input disabled={!owner} dir="ltr" maxLength={SL.googleClientIdMax} value={f.social?.googleClientId ?? ''} onChange={(e) => setF({ ...f, social: { googleClientId: e.target.value.trim(), facebookAppId: '' } })} placeholder="1234567890-abc.apps.googleusercontent.com" />
            </Field>
          </div>
        </Card>
      </div>
      <Card title={t('platform.set.payTitle')} help={t('platform.set.payHelp')}>
        <div className="pp-pay-edit">
          <div className="pp-form">
            <Field label={t('platform.set.payText')} hint={t('platform.set.payTextHint')}>
              <textarea disabled={!owner} rows={6} maxLength={SL.payTextMax} value={f.payment.text} onChange={(e) => setF({ ...f, payment: { ...f.payment, text: e.target.value } })} placeholder={t('platform.set.payTextPh')} />
            </Field>
            <div className="grid2">
              <Field label={t('platform.set.payPhone')}>
                <input disabled={!owner} dir="ltr" maxLength={SL.payPhoneMax} value={f.payment.phone} onChange={(e) => setF({ ...f, payment: { ...f.payment, phone: e.target.value } })} placeholder="0550 12 34 56" />
              </Field>
              <Field label={t('platform.set.payWa')} hint={t('platform.set.payWaHint')}>
                <input disabled={!owner} dir="ltr" maxLength={SL.payPhoneMax} value={f.payment.whatsapp} onChange={(e) => setF({ ...f, payment: { ...f.payment, whatsapp: e.target.value } })} placeholder="0550 12 34 56" />
              </Field>
            </div>
          </div>
          <div className="pp-pay-prev">
            <span className="lab">{t('platform.set.preview')}</span>
            <PayInfo shop={sample} preview />
          </div>
        </div>
        <PayAlertBox owner={owner} value={f.payment.alert} onChange={(alert) => setF({ ...f, payment: { ...f.payment, alert } })} />
      </Card>
      <Card title={t('platform.set.companyTitle')} help={t('platform.set.companyHelp')}>
        <div className="grid2 pp-form">
          <Field label={t('platform.set.coName')}>
            <input disabled={!owner} dir="auto" maxLength={SL.companyNameMax} value={f.company.name} onChange={(e) => setF({ ...f, company: { ...f.company, name: e.target.value } })} />
          </Field>
          <Field label={t('platform.set.coNameAr')} hint={t('platform.set.coNameArHint')}>
            <input disabled={!owner} dir="rtl" lang="ar" maxLength={SL.companyNameMax} value={f.company.nameAr ?? ''} onChange={(e) => setF({ ...f, company: { ...f.company, nameAr: e.target.value } })} />
          </Field>
          <Field label={t('platform.set.coAddress')} wide>
            <input disabled={!owner} dir="auto" maxLength={SL.companyAddressMax} value={f.company.address} onChange={(e) => setF({ ...f, company: { ...f.company, address: e.target.value } })} />
          </Field>
          <Field label={t('platform.set.coTax')}>
            <input disabled={!owner} dir="ltr" maxLength={SL.companyTaxIdMax} value={f.company.taxId} onChange={(e) => setF({ ...f, company: { ...f.company, taxId: e.target.value } })} />
          </Field>
          <Field label={t('platform.set.payPhone')}>
            <input disabled={!owner} dir="ltr" maxLength={SL.companyPhoneMax} value={f.company.phone} onChange={(e) => setF({ ...f, company: { ...f.company, phone: e.target.value } })} />
          </Field>
          <Field label={t('login.email')}>
            <input disabled={!owner} dir="ltr" maxLength={SL.companyEmailMax} value={f.company.email} onChange={(e) => setF({ ...f, company: { ...f.company, email: e.target.value } })} />
          </Field>
        </div>
      </Card>
      <Card title={t('platform.set.legalTitle')} help={t('platform.set.legalHelp')}>
        <Field label={t('platform.set.legalText')} hint={t('platform.set.legalHint')}>
          <textarea disabled={!owner} rows={8} maxLength={SL.legalMax} value={f.legal.text} onChange={(e) => setF({ ...f, legal: { text: e.target.value } })} placeholder={t('platform.set.legalPh')} />
        </Field>
        <p className="small muted">
          <a href="#/conditions" target="_blank" rel="noreferrer">
            {t('platform.set.legalLink')}
          </a>
        </p>
      </Card>
      <Card title={t('platform.set.noticeTitle')} help={t('platform.set.noticeHelp')}>
        <div className="pp-form">
          <Field label={t('platform.set.noticeText')}>
            <textarea disabled={!owner} rows={2} maxLength={SL.noticeMax} value={f.notice.text} onChange={(e) => setF({ ...f, notice: { ...f.notice, text: e.target.value } })} placeholder={t('platform.set.noticePh')} />
          </Field>
          <div className="grid2">
            <Field label={t('platform.set.noticeTone')}>
              <select disabled={!owner} value={f.notice.tone} onChange={(e) => setF({ ...f, notice: { ...f.notice, tone: e.target.value as 'info' | 'warn' } })}>
                <option value="info">{t('platform.set.toneInfo')}</option>
                <option value="warn">{t('platform.set.toneWarn')}</option>
              </select>
            </Field>
            <Field label={t('platform.set.noticeUntil')} hint={t('platform.set.noticeUntilHint')}>
              <input disabled={!owner} type="date" value={f.notice.until ? f.notice.until.slice(0, 10) : ''} onChange={(e) => setF({ ...f, notice: { ...f.notice, until: e.target.value ? new Date(`${e.target.value}T23:00:00Z`).toISOString() : null } })} />
            </Field>
          </div>
          {f.notice.text.trim() && <div className={`px-ban ${f.notice.tone === 'warn' ? 'px-ban-warn' : 'px-ban-info'}`}>{f.notice.text}</div>}
        </div>
      </Card>
    </div>
  );
}

/** The Meta template the owner submits (Utility, IMAGE header): the same words as the server's 5 variables. */
const TEMPLATE_BODY = 'Nouveau paiement Pilotix. Boutique : {{1}}. Plan : {{2}}. Période : {{3}}. Montant : {{4}} DA. Envoyé par : {{5}}. Vérifiez dans la salle de contrôle › Paiements.';

/** « Prévenir sur WhatsApp quand une boutique paie »: the team's numbers, the template's name and language. */
function PayAlertBox({ owner, value, onChange }: { owner: boolean; value: S['payment']['alert']; onChange: (v: S['payment']['alert']) => void }) {
  const { t } = useTranslation();
  const [num, setNum] = useState('');
  const add = () => {
    const n = num.trim();
    if (!n || value.numbers.includes(n)) return setNum('');
    onChange({ ...value, numbers: [...value.numbers, n].slice(0, SL.alertNumbersMax) });
    setNum('');
  };
  return (
    <div className="pp-form" style={{ marginTop: 16 }}>
      <h3>{t('platform.set.alertTitle')}</h3>
      <p className="small muted">{t('platform.set.alertHelp')}</p>
      <Field label={t('platform.set.alertNumbers')} hint={t('platform.set.alertNumbersHint')}>
        <div className="row" style={{ gap: 8, flexWrap: 'wrap' }}>
          {value.numbers.map((n) => (
            <span key={n} className="chip ltr">
              {n}
              {owner && (
                <button type="button" className="px-ban-x" aria-label={t('platform.set.alertRemove')} title={t('platform.set.alertRemove')} onClick={() => onChange({ ...value, numbers: value.numbers.filter((x) => x !== n) })}>
                  ×
                </button>
              )}
            </span>
          ))}
          {!value.numbers.length && <span className="small muted">{t('platform.set.alertNone')}</span>}
        </div>
      </Field>
      {owner && value.numbers.length < SL.alertNumbersMax && (
        <div className="row" style={{ gap: 8 }}>
          <input
            dir="ltr"
            maxLength={SL.alertNumberMax}
            value={num}
            onChange={(e) => setNum(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') {
                e.preventDefault();
                add();
              }
            }}
            placeholder="0550 12 34 56"
          />
          <button type="button" className="btn" disabled={!num.trim()} onClick={add}>
            {t('platform.set.alertAdd')}
          </button>
        </div>
      )}
      <div className="grid2">
        <Field label={t('platform.set.alertTemplate')}>
          <input disabled={!owner} dir="ltr" maxLength={SL.alertTemplateMax} value={value.template} onChange={(e) => onChange({ ...value, template: e.target.value.trim().toLowerCase() })} placeholder="pilotix_paiement" />
        </Field>
        <Field label={t('platform.set.alertLang')}>
          <input disabled={!owner} dir="ltr" maxLength={SL.alertLangMax} value={value.lang} onChange={(e) => onChange({ ...value, lang: e.target.value.trim() })} placeholder="fr" />
        </Field>
      </div>
      <p className="small">{t('platform.set.alertMeta')}</p>
      <pre className="px-pay-text" dir="ltr">
        {`${t('platform.set.alertMetaHeader')}\n\n${TEMPLATE_BODY}`}
      </pre>
      <p className="small muted">{t('platform.set.alertMetaNote')}</p>
    </div>
  );
}
