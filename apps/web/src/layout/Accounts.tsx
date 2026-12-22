// The screens of an account on a multi-shop server: the store picker (after the password, or from the account menu),
// « Ajouter une boutique » (or « Créer mon agence », « Créer mon espace marketer »), « Créer un compte » (a store, a
// confirmation agency or a marketer: confirmed by e-mail before anything is made), the sign-up e-mail's link, the
// e-mail check link, and the terms of use and privacy page.
import { FormEvent, ReactNode, useEffect, useRef, useState } from 'react';
import { ACCOUNT_LIMITS, type Business, BUSINESSES, isBusiness } from '@pilotix/shared';
import { useTranslation } from 'react-i18next';
import { ApiError, DEMO_ONLY, isCode, isPhone, LegalInfo, legalText, phoneCheck, publisherName, publisherOf, PhoneSent, requestPasswordReset, server, signup, signupCode, SignupInfo, signupInfo, StoreChoice, storeNameCheck, verifyEmail } from '../lib/backend';
import { usePhoneProblem } from '../lib/phoneCheck';
import { useRpcFor } from '../lib/query';
import { addressShop, go, leaveAddress } from '../lib/route';
import { useSession } from '../lib/session';
import { Icon } from '../ui/kit';

import { Modal } from '../ui/modal';
import { toast } from '../ui/toast';
import { APP_CODE_DIGITS, BACKUP_CODE_CHARS, TWO_STEP_CODE_MAX } from '../lib/twoStep';
import { AuthShell, AuthTabs, AuthTitle, PasswordInput } from './AuthShell';
import { SOCIAL_KIND, SocialButtons } from './SocialButtons';
import { BrandBig } from './PxWordmark';

/** the WhatsApp code's box: exactly its digits */
const CODE_PATTERN = `[0-9]{${ACCOUNT_LIMITS.phoneCodeDigits}}`;

/** Leaves a page opened from an e-mail (its secret leaves the address bar and the history). */
const home = (to = '') => leaveAddress(to);

/** What an account can be: a store (a seller), a confirmation agency, a marketer. */
type Kind = 'store' | 'agency' | 'marketer';
const KINDS: Kind[] = ['store', 'agency', 'marketer'];

/**
 * A seller's kind of business chosen on the sign-up page (shared business.ts), kept in this tab for the first boutique's
 * form (after Google, or the e-mail's link opened here); the server keeps it too, with the sign-up.
 */
const SIGNUP_BUSINESS = 'px-signup-business';
function chosenBusiness(): Business | null {
  try {
    const b = sessionStorage.getItem(SIGNUP_BUSINESS);
    return isBusiness(b) ? b : null;
  } catch {
    return null;
  }
}
function keepBusiness(b: Business) {
  try {
    sessionStorage.setItem(SIGNUP_BUSINESS, b);
  } catch {}
}

/**
 * « Votre activité »: what the seller sells, products or a service (the owner, 21 Dec 2026). Chosen once: every boutique
 * of the seller has it and it never changes (`fixed`: shown, not changed).
 */
function BusinessField({ value, onChange, fixed }: { value: Business; onChange?: (b: Business) => void; fixed?: boolean }) {
  const { t } = useTranslation();
  return (
    <label className="field pxa-kind">
      <span className="lab">{t('auth.biz.label')}</span>
      <select value={value} disabled={fixed} onChange={(e) => isBusiness(e.target.value) && onChange?.(e.target.value)}>
        {BUSINESSES.map((b) => (
          <option key={b} value={b}>
            {t(`auth.biz.${b}.t`)}
          </option>
        ))}
      </select>
      <span className="hint">{fixed ? t('auth.biz.fixed') : t(`auth.biz.${value}.d`)}</span>
    </label>
  );
}
const KIND_ICON: Record<Kind, string> = { store: 'store', agency: 'headset', marketer: 'megaphone' };
/** The words of a partner's account (agency.*, a marketer's own agency.mk.* first). */
function useKindT(kind: Kind) {
  const { t } = useTranslation();
  return (key: string, o?: Record<string, unknown>) => (kind === 'marketer' ? t(`agency.mk.${key}`, { ...o, defaultValue: t(`agency.${key}`, o) }) : t(`agency.${key}`, o));
}

/** The account pages (sign-up, store picker, e-mail links): the sign-in frame and its design, a title with an optional marked word. */
function Page({ title, mark, sub, children, wide }: { title: string; mark?: string; sub?: ReactNode; children: ReactNode; wide?: boolean }) {
  return (
    <AuthShell wide={wide}>
      <AuthTitle a={title} b={mark} sub={sub} />
      {children}
    </AuthShell>
  );
}

// ---------------------------------------------------------------- the store picker
function StoreList({ stores, onPick, busy }: { stores: StoreChoice[]; onPick: (id: number) => void; busy: number | null }) {
  const { t } = useTranslation();
  return (
    <ul className="px-stores">
      {stores.map((s) => (
        <li key={s.id}>
          <button type="button" disabled={busy !== null} onClick={() => onPick(s.id)}>
            <span className={`px-stores-ic ${s.kind === 'agency' ? 'agx-ic' : s.kind === 'marketer' ? 'mkx-ic' : ''}`}>
              <Icon name={KIND_ICON[s.kind ?? 'store']} />
            </span>
            <span className="px-stores-t">
              <b>{s.name}</b>
              <small className="ltr">{s.slug}</small>
            </span>
            {s.kind === 'agency' && <span className="chip agx-chip">{t('agency.badge')}</span>}
            {s.kind === 'marketer' && <span className="chip mkx-chip">{t('agency.mk.badge')}</span>}
            {s.owner && <span className="chip">{t('shop.acc.owner')}</span>}
            {s.locked && <span className="chip px-chip-bad">{t('shop.acc.locked')}</span>}
            <span className="px-stores-go">{busy === s.id ? '…' : <Icon name="chevr" />}</span>
          </button>
        </li>
      ))}
    </ul>
  );
}

// ---------------------------------------------------------------- the second login step
/** After the password (or Google, or the sign-up link) of a person who turned it on: their app's code, or a backup code. */
export function CodeStep() {
  const { t } = useTranslation();
  const { codeStep: info, afterLogin, cancelPick } = useSession();
  const [code, setCode] = useState('');
  const [backup, setBackup] = useState(false);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const ref = useRef<HTMLInputElement>(null);
  if (!info) return null;
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setError('');
    setBusy(true);
    try {
      afterLogin(await server.twoStep({ ticket: info.ticket, code: code.trim(), shop: info.shop }));
    } catch (err: any) {
      setError(err?.message || t('common.error'));
      setCode('');
      setBusy(false);
      ref.current?.focus();
    }
  };
  const first = (info.account.name || '').split(' ')[0] || info.account.email;
  const ready = backup ? code.replace(/[\s-]/g, '').length === BACKUP_CODE_CHARS : code.length === APP_CODE_DIGITS;
  return (
    <Page title={t(backup ? 'auth.stepBackup1' : 'auth.step1')} mark={t(backup ? 'auth.stepBackup2' : 'auth.step2')} sub={t(backup ? 'auth.stepBackupText' : 'auth.stepText', { name: first })}>
      <form className="px-acc-form" onSubmit={submit}>
        <label className="field">
          <span className="lab">{t(backup ? 'auth.stepBackup' : 'auth.code')}</span>
          {backup ? (
            <input key="backup" ref={ref} dir="ltr" className="px-otp px-otp-backup" autoFocus required autoComplete="off" autoCapitalize="characters" spellCheck={false} maxLength={TWO_STEP_CODE_MAX} value={code} onChange={(e) => setCode(e.target.value.toUpperCase())} placeholder="XXXXX-XXXXX" />
          ) : (
            <input key="app" ref={ref} dir="ltr" className="px-otp" autoFocus required inputMode="numeric" autoComplete="one-time-code" maxLength={TWO_STEP_CODE_MAX} value={code} onChange={(e) => setCode(e.target.value.replace(/\D/g, '').slice(0, APP_CODE_DIGITS))} placeholder="••••••" />
          )}
          <span className="hint">{t(backup ? 'auth.stepBackupHint' : 'auth.stepHint')}</span>
        </label>
        {error && (
          <p className="form-err" role="alert">
            {error}
          </p>
        )}
        <button className="pxa-submit" disabled={busy || !ready}>
          {busy ? '…' : t('auth.codeCheck')}
        </button>
        <p className="pxa-alt">
          <button
            type="button"
            className="login-link"
            disabled={busy}
            onClick={() => {
              setBackup(!backup);
              setCode('');
              setError('');
            }}
          >
            {t(backup ? 'auth.stepUseApp' : 'auth.stepUseBackup')}
          </button>
        </p>
        <p className="pxa-note">{t('auth.stepLost')}</p>
      </form>
      <button type="button" className="pxa-back" onClick={cancelPick}>
        {t('login.backToLogin')}
      </button>
    </Page>
  );
}

// ---------------------------------------------------------------- « Vérifiez votre numéro »
/**
 * After the password (or Google / Facebook, or the sign-up link): every account has its own number. Code off: the
 * person types it and goes on. Code on: a 6-digit code leaves by WhatsApp, the person types it, the number is proven.
 */
export function PhoneStep() {
  const { t } = useTranslation();
  const { phoneStep: info, afterLogin, cancelPick } = useSession();
  const [phone, setPhone] = useState(info?.current ?? '');
  const [code, setCode] = useState('');
  const [sent, setSent] = useState<PhoneSent | null>(null);
  const [wait, setWait] = useState(0);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const codeRef = useRef<HTMLInputElement>(null);
  // wrong or already used: said under the field while it is typed
  const check = usePhoneProblem(phone, DEMO_ONLY || !info ? undefined : (p) => phoneCheck(p, info.ticket));
  // the seconds before another code can be asked
  useEffect(() => {
    if (wait <= 0) return;
    const id = window.setTimeout(() => setWait((w) => w - 1), 1000);
    return () => window.clearTimeout(id);
  }, [wait]);
  if (!info) return null;
  const go = async (withCode: boolean) => {
    setError('');
    setBusy(true);
    try {
      const r = await server.phone({ ticket: info.ticket, phone: sent && withCode ? sent.phone : phone, code: withCode ? code : undefined, shop: info.shop });
      if ('sent' in r) {
        setSent(r);
        setCode('');
        setWait(r.wait);
        window.setTimeout(() => codeRef.current?.focus(), 50);
      } else afterLogin(r);
    } catch (e: any) {
      setError(e?.message || t('common.error'));
    } finally {
      setBusy(false);
    }
  };
  const submit = (e: FormEvent) => {
    e.preventDefault();
    void go(!!sent);
  };
  const first = (info.account.name || '').split(' ')[0] || info.account.email;
  return (
    <Page title={t('auth.phone1')} mark={t('auth.phone2')} sub={info.otp ? t('auth.phoneOtpText', { name: first }) : t('auth.phoneText', { name: first })}>
      <form className="px-acc-form" onSubmit={submit}>
        {!sent ? (
          <label className="field">
            <span className="lab">{t('auth.phone')}</span>
            <input dir="ltr" inputMode="tel" required minLength={9} maxLength={ACCOUNT_LIMITS.phoneMax} autoComplete="tel" autoFocus aria-invalid={!!check.problem} value={phone} onChange={(e) => setPhone(e.target.value)} placeholder="0555 12 34 56" />
            {check.problem ? <span className="form-err">{t(`auth.phoneErr.${check.problem}`)}</span> : <span className="hint">{info.otp ? t('auth.phoneOtpHint') : t('auth.phoneUnique')}</span>}
          </label>
        ) : (
          <>
            <p className="pxa-note">
              <Icon name="phone" /> {t('auth.codeSent', { phone: sent.masked })}
            </p>
            <label className="field">
              <span className="lab">{t('auth.code')}</span>
              <input
                ref={codeRef}
                dir="ltr"
                className="px-otp"
                inputMode="numeric"
                autoComplete="one-time-code"
                required
                pattern={CODE_PATTERN}
                maxLength={ACCOUNT_LIMITS.phoneCodeDigits}
                value={code}
                onChange={(e) => setCode(e.target.value.replace(/\D/g, '').slice(0, ACCOUNT_LIMITS.phoneCodeDigits))}
                placeholder="••••••"
              />
              <span className="hint">{t('auth.codeHint', { min: Math.round(sent.ttl / 60) })}</span>
            </label>
          </>
        )}
        {error && <p className="form-err">{error}</p>}
        <button className="pxa-submit" disabled={busy || (!!sent && code.length !== ACCOUNT_LIMITS.phoneCodeDigits) || (!sent && !!check.problem)}>
          {busy ? '…' : sent ? t('auth.codeCheck') : info.otp ? t('auth.codeSend') : t('auth.phoneSave')}
        </button>
        {sent && (
          <p className="pxa-alt">
            <button type="button" className="login-link" disabled={busy || wait > 0} onClick={() => void go(false)}>
              {wait > 0 ? t('auth.codeAgainIn', { s: wait }) : t('auth.codeAgain')}
            </button>{' '}
            ·{' '}
            <button
              type="button"
              className="login-link"
              disabled={busy}
              onClick={() => {
                setSent(null);
                setCode('');
                setError('');
              }}
            >
              {t('auth.phoneChange')}
            </button>
          </p>
        )}
      </form>
      <button type="button" className="pxa-back" onClick={cancelPick}>
        {t('login.backToLogin')}
      </button>
    </Page>
  );
}

/** After the password: the person's stores (or « create your first store » when none is left). */
export function StorePicker() {
  const { t } = useTranslation();
  const { picker, pick, cancelPick, enter } = useSession();
  const [busy, setBusy] = useState<number | null>(null);
  // a new account (no store yet): the first store's form straight away
  const first = !!picker && !picker.stores.length && picker.canAddStore;
  // after Google/Facebook on the sign-up page: the account type chosen there
  const [adding, setAdding] = useState<Kind | null>(() => {
    if (!first) return null;
    let k: string | null = null;
    try {
      k = sessionStorage.getItem(SOCIAL_KIND);
      sessionStorage.removeItem(SOCIAL_KIND);
    } catch {}
    if (k === 'agency' && picker?.canAddAgency) return 'agency';
    if (k === 'marketer' && picker?.canAddMarketer) return 'marketer';
    return 'store';
  });
  const go = async (id: number) => {
    setBusy(id);
    try {
      await pick(id);
    } catch (e: any) {
      toast(e?.message ?? t('common.error'), 'bad');
      setBusy(null);
    }
  };
  // the address names one of these boutiques (a bookmark, a link: pilotix.online/<boutique>/…): it opens by itself
  const named = picker?.stores.find((s) => s.slug === addressShop() && !s.locked)?.id ?? null;
  useEffect(() => {
    // once per picker
    if (named !== null) void go(named);
  }, [named, picker?.ticket]);
  if (!picker) return null;
  return (
    <Page
      title={first ? t('auth.firstStore1') : t('shop.acc.pickTitle')}
      mark={first ? t('auth.firstStore2') : undefined}
      sub={first ? t('auth.firstStoreText', { name: (picker.account.name || '').split(' ')[0] || picker.account.email }) : undefined}
    >
      {!first && <p className="pxa-note">{picker.stores.length ? t('shop.acc.pickText', { name: picker.account.name || picker.account.email }) : t('shop.acc.noStore')}</p>}
      <StoreList stores={picker.stores} onPick={go} busy={busy} />
      {adding ? (
        <AddStoreForm
          ticket={picker.ticket}
          email={picker.account.email}
          kind={adding}
          business={{ value: picker.business ?? null, fixed: !!picker.businessFixed }}
          onDone={enter}
          onCancel={first && adding === 'store' ? undefined : () => setAdding(null)}
        />
      ) : (
        <>
          {picker.canAddStore && (
            <button type="button" className="btn big" onClick={() => setAdding('store')}>
              + {t('shop.acc.addStore')}
            </button>
          )}
          {picker.canAddAgency && (
            <button type="button" className="login-link" onClick={() => setAdding('agency')}>
              <Icon name="headset" /> {t('agency.create')}
            </button>
          )}
          {picker.canAddMarketer && (
            <button type="button" className="login-link" onClick={() => setAdding('marketer')}>
              <Icon name="megaphone" /> {t('agency.mk.create')}
            </button>
          )}
        </>
      )}
      <button type="button" className="pxa-back" onClick={cancelPick}>
        {t('login.backToLogin')}
      </button>
    </Page>
  );
}

// ---------------------------------------------------------------- the name of a new store (checked while typed)
function useStoreName(name: string, slug: string, slugTouched: boolean) {
  const [check, setCheck] = useState<{ slug: string; free: boolean; reason: string | null } | null>(null);
  const seq = useRef(0);
  useEffect(() => {
    if (name.trim().length < 2 && !slugTouched) return setCheck(null);
    const n = ++seq.current;
    const id = setTimeout(() => {
      storeNameCheck(name.trim(), slugTouched ? slug.trim() : undefined)
        .then((r) => n === seq.current && setCheck(r))
        .catch(() => n === seq.current && setCheck(null));
    }, 350);
    return () => clearTimeout(id);
  }, [name, slug, slugTouched]);
  return check;
}

/**
 * The link of a new boutique, agency or marketer space (pilotix.online/<link>/…): made from its name until the person
 * types their own, checked while typed. It is chosen once and never changes, so the form sends the one shown.
 */
function useNewLink(name: string) {
  const [slug, setSlug] = useState('');
  const [touched, setTouched] = useState(false);
  const check = useStoreName(name, slug, touched);
  const shown = touched ? slug.replace(/^-+|-+$/g, '') : check?.slug ?? '';
  return { slug, setSlug, touched, setTouched, check, shown, taken: !!check && !check.free };
}
type NewLink = ReturnType<typeof useNewLink>;

function StoreNameFields({ name, setName, link, label, placeholder, linkLabel }: { name: string; setName: (v: string) => void; link: NewLink; label?: string; placeholder?: string; linkLabel?: string }) {
  const { t } = useTranslation();
  const { check, touched, slug } = link;
  const site = (location.host || 'pilotix.online').replace(/^www\./, '');
  return (
    <>
      <label className="field">
        <span className="lab">{label ?? t('shop.acc.storeName')}</span>
        <input required minLength={ACCOUNT_LIMITS.storeNameMin} maxLength={ACCOUNT_LIMITS.storeNameMax} value={name} onChange={(e) => setName(e.target.value)} placeholder={placeholder ?? t('shop.acc.storeNamePh')} />
      </label>
      <label className="field">
        <span className="lab">{linkLabel ?? t('shop.acc.storeLink')}</span>
        <div className="px-slug" dir="ltr">
          <span className="ltr">{site}/</span>
          <input className="ltr" maxLength={ACCOUNT_LIMITS.slugMax} value={touched ? slug : link.shown} onChange={(e) => (link.setTouched(true), link.setSlug(e.target.value.toLowerCase().replace(/[^a-z0-9-]/g, '-')))} />
        </div>
        <span className={`hint ${check && !check.free ? 'px-bad' : ''}`}>{check ? (check.free ? t('shop.acc.linkFree') : check.reason) : t('shop.acc.linkHint')}</span>
        <span className="hint px-slug-forever">
          <Icon name="lock" /> {t('shop.acc.linkForever')}
        </span>
      </label>
    </>
  );
}

/**
 * « Ajouter une boutique » (its name and link), « Créer mon agence » or « Créer mon espace marketer » (its name): the
 * person owns it and enters it.
 */
export function AddStoreForm({
  ticket,
  email,
  onDone,
  onCancel,
  kind = 'store',
  business,
}: {
  ticket?: string;
  email?: string;
  onDone: (s: import('@pilotix/shared').Session) => void;
  onCancel?: () => void;
  kind?: Kind;
  /** the seller's kind of business: their first boutique's (fixed), else the sign-up's choice (null: none yet) */
  business?: { value: Business | null; fixed: boolean };
}) {
  const { t } = useTranslation();
  const tk = useKindT(kind);
  const me = useSession().session?.profile.email;
  const [name, setName] = useState('');
  // a store's kind of business (products or a service): the seller's own when fixed, else chosen here
  const [biz, setBiz] = useState<Business>(() => business?.value ?? chosenBusiness() ?? 'produits');
  const link = useNewLink(name);
  const [error, setError] = useState('');
  // the e-mail to confirm first; or the person's own password first (theirs was chosen by a store's admin)
  const [verify, setVerify] = useState<'need' | 'sent' | 'own' | 'ownSent' | null>(null);
  const [busy, setBusy] = useState(false);
  // « Commencer avec les réglages de … » (a person already in one of their boutiques): 0 = nothing copied
  const [copyFrom, setCopyFrom] = useState<{ id: number; name: string }>({ id: 0, name: '' });
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setError('');
    setBusy(true);
    try {
      // its link: the one shown (chosen now, it never changes)
      const r = await server.addStore(
        {
          name: name.trim(),
          ...(link.shown ? { slug: link.shown } : {}),
          ...(kind !== 'store' ? { kind } : copyFrom.id ? { copyFrom: copyFrom.id } : {}),
          // the server keeps the seller's first boutique's anyway (never mixed)
          ...(kind === 'store' && !business?.fixed ? { business: biz } : {}),
        },
        ticket,
      );
      if (r.copied === true) toast(t('shop.acc.copied', { name: copyFrom.name }), 'ok');
      else if (r.copied === false) toast(t('shop.acc.copyFailed'), 'bad', 8000);
      onDone(r.session);
      go('#/accueil');
    } catch (err: any) {
      if (err instanceof ApiError && err.message === 'VERIFY_EMAIL') setVerify('need');
      else if (err instanceof ApiError && err.message === 'OWN_PASSWORD') setVerify('own');
      else setError(err?.message || t('common.error'));
    } finally {
      setBusy(false);
    }
  };
  if (verify === 'own' || verify === 'ownSent') {
    const to = email ?? me;
    return (
      <div className="px-acc-box">
        <p>{verify === 'ownSent' ? t('shop.acc.ownSent') : t('shop.acc.ownNeed')}</p>
        {verify === 'own' && to && (
          <button
            type="button"
            className="btn primary"
            onClick={async () => {
              try {
                await requestPasswordReset(to);
                setVerify('ownSent');
              } catch (e: any) {
                toast(e?.message ?? t('common.error'), 'bad');
              }
            }}
          >
            <Icon name="mail" /> {t('shop.acc.ownSend')}
          </button>
        )}
      </div>
    );
  }
  if (verify)
    return (
      <div className="px-acc-box">
        <p>{verify === 'sent' ? t('shop.acc.verifySent') : t('shop.acc.verifyNeed')}</p>
        {verify === 'need' && (
          <button
            type="button"
            className="btn primary"
            onClick={async () => {
              try {
                await server.verifySend(ticket);
                setVerify('sent');
              } catch (e: any) {
                toast(e?.message ?? t('common.error'), 'bad');
              }
            }}
          >
            <Icon name="mail" /> {t('shop.acc.verifySend')}
          </button>
        )}
      </div>
    );
  return (
    <form className="px-acc-form" onSubmit={submit}>
      {kind !== 'store' ? (
        <StoreNameFields name={name} setName={setName} link={link} label={tk('name')} placeholder={tk('namePh')} linkLabel={tk('link')} />
      ) : (
        <>
          {business && <BusinessField value={business.fixed && business.value ? business.value : biz} onChange={setBiz} fixed={business.fixed && !!business.value} />}
          <StoreNameFields name={name} setName={setName} link={link} />
          {!ticket && <CopyFromField value={copyFrom.id} onChange={setCopyFrom} />}
        </>
      )}
      <p className="small muted">{kind !== 'store' ? tk('addText') : t('shop.acc.addText')}</p>
      {error && <p className="form-err">{error}</p>}
      <div className="row" style={{ gap: 8, justifyContent: 'flex-end' }}>
        {onCancel && (
          <button type="button" className="btn" onClick={onCancel}>
            {t('common.cancel')}
          </button>
        )}
        <button className="btn primary" disabled={busy || name.trim().length < 2 || link.taken}>
          {busy ? '…' : t('shop.acc.create')}
        </button>
      </div>
    </form>
  );
}

/**
 * « Commencer avec les réglages de … »: one of the person's own boutiques (the one open first) gives the new one its
 * delivery companies (same keys), prices, statuses, messages and work rules; or nothing.
 */
function CopyFromField({ value, onChange }: { value: number; onChange: (v: { id: number; name: string }) => void }) {
  const { t } = useTranslation();
  const q = useRpcFor(null, 'boutiques.list', {}, { staleTime: 60_000 });
  const mine = (q.data ?? []).filter((b) => b.owner && b.kind === 'store');
  const chosen = useRef(false);
  useEffect(() => {
    if (chosen.current || !mine.length) return;
    chosen.current = true;
    const b = mine.find((x) => x.current) ?? mine[0];
    onChange({ id: b.id, name: b.name });
  }, [mine, onChange]);
  if (!mine.length) return null;
  return (
    <label className="field">
      <span className="lab">{t('shop.acc.copyFrom')}</span>
      <select
        value={value}
        onChange={(e) => {
          chosen.current = true;
          const b = mine.find((x) => x.id === Number(e.target.value));
          onChange({ id: b?.id ?? 0, name: b?.name ?? '' });
        }}
      >
        {mine.map((b) => (
          <option key={b.id} value={b.id}>
            {b.current ? t('shop.acc.thisOne', { name: b.name }) : b.name}
          </option>
        ))}
        <option value={0}>{t('shop.acc.copyNone')}</option>
      </select>
      <span className="hint">{t('shop.acc.copyHint')}</span>
      <span className="hint">{t('shop.acc.followsPlan')}</span>
    </label>
  );
}

export function AddStoreModal({ onClose, kind = 'store' }: { onClose: () => void; kind?: Kind }) {
  const { t } = useTranslation();
  const tk = useKindT(kind);
  const { enter, session } = useSession();
  // from one of the seller's own boutiques: theirs, fixed (a seller never mixes two kinds of business); else chosen
  const shop = session?.shop;
  const own = shop?.kind === 'store' && shop.owner ? (shop.business ?? 'produits') : null;
  return (
    <Modal title={kind !== 'store' ? tk('create') : t('shop.acc.addStore')} onClose={onClose}>
      <AddStoreForm kind={kind} business={{ value: own, fixed: !!own }} onDone={(s) => (enter(s), onClose())} onCancel={onClose} />
    </Modal>
  );
}

// ---------------------------------------------------------------- « Créer un compte »
/**
 * The sign-up page: the account to make first (a store, a confirmation agency, a marketer: each one its own space),
 * then its name and the person. `kind`: chosen already (#/inscription-agence, #/inscription-marketer).
 */
export function Signup({ referral, kind: chosen }: { referral?: string; kind?: 'agency' | 'marketer' }) {
  const { t, i18n } = useTranslation();
  const [kind, setKind] = useState<Kind>(chosen ?? 'store');
  const tk = useKindT(kind);
  const partner = kind !== 'store';
  // « Votre activité » (a seller only): products, or the service they sell — kept in this tab for the first boutique
  const [business, setBusiness] = useState<Business>(() => chosenBusiness() ?? 'produits');
  const pickBusiness = (b: Business) => (setBusiness(b), keepBusiness(b));
  const [info, setInfo] = useState<SignupInfo | null>(null);
  // the phone's WhatsApp code (when the server asks it): sent to which number, typed, seconds before another
  const [codeSent, setCodeSent] = useState<PhoneSent | null>(null);
  const [code, setCode] = useState('');
  const [wait, setWait] = useState(0);
  const [codeBusy, setCodeBusy] = useState(false);
  useEffect(() => {
    if (wait <= 0) return;
    const id = window.setTimeout(() => setWait((w) => w - 1), 1000);
    return () => window.clearTimeout(id);
  }, [wait]);
  const askCode = async () => {
    setError('');
    setCodeBusy(true);
    try {
      const r = await signupCode(f.phone.trim());
      setCodeSent(r);
      setCode('');
      setWait(r.wait);
    } catch (err: any) {
      setError(err?.message || t('common.error'));
    } finally {
      setCodeBusy(false);
    }
  };
  // the referral code comes from the link (#/inscription/CODE): kept, not shown
  const [f, setF] = useState({ name: '', email: '', password: '', phone: '', referral: (referral ?? '').toUpperCase() });
  const [storeName, setStoreName] = useState('');
  // a partner's link (pilotix.online/<link>/…), chosen now: it never changes
  const link = useNewLink(partner ? storeName : '');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [sent, setSent] = useState(false);
  // wrong or already used: said under the field while it is typed
  const check = usePhoneProblem(f.phone, DEMO_ONLY ? undefined : (p) => phoneCheck(p));
  useEffect(() => {
    // the preview (no server): the form is shown, nothing can be created
    if (DEMO_ONLY) setInfo({ open: true, trialDays: 14, site: '' });
    else signupInfo().then(setInfo);
  }, []);
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setError('');
    if (DEMO_ONLY) return setError(t('auth.demoNoSignup'));
    setBusy(true);
    try {
      await signup({
        name: f.name.trim(),
        email: f.email.trim(),
        password: f.password,
        phone: f.phone.trim(),
        ...(info?.phoneCode ? { phoneCode: code } : {}),
        // a store sign-up opens the account only: the first store is created right after, inside
        storeName: partner ? storeName.trim() : '',
        ...(partner && link.shown ? { slug: link.shown } : {}),
        language: (['fr', 'en', 'ar'].includes(i18n.language) ? i18n.language : 'fr') as 'fr' | 'en' | 'ar',
        ...(!partner && f.referral.trim() ? { referral: f.referral.trim() } : {}),
        terms: true,
        ...(partner ? { kind } : { business }),
      });
      setSent(true);
    } catch (err: any) {
      setError(err?.message || t('common.error'));
    } finally {
      setBusy(false);
    }
  };
  if (info && !info.open)
    return (
      <Page title={t('shop.acc.signupTitle')}>
        <p className="pxa-note">{t('shop.acc.signupClosed')}</p>
        <a className="pxa-back" href="#/">
          {t('login.backToLogin')}
        </a>
      </Page>
    );
  if (sent)
    return (
      <Page title={t('shop.acc.checkMail')}>
        <p className="pxa-note">{t('shop.acc.checkMailText', { email: f.email.trim() })}</p>
        <p className="small muted">{t('shop.acc.checkMailSpam')}</p>
        <a className="pxa-back" href="#/">
          {t('login.backToLogin')}
        </a>
      </Page>
    );
  return (
    <Page title={t('auth.signup1')} mark={t('auth.signup2')} sub={partner ? tk('signupText') : t('auth.signupSub')}>
      <AuthTabs on="signup" />
      {!partner && (
        <p className="pxa-badge">
          <Icon name="gift" /> {t('auth.trialBadge', { days: info?.trialDays ?? 14 })}
        </p>
      )}
      <form className="px-acc-form" onSubmit={submit}>
        <label className="field pxa-kind">
          <span className="lab">{t('auth.kind')}</span>
          <select value={kind} onChange={(e) => setKind(e.target.value as Kind)}>
            {KINDS.map((k) => (
              <option key={k} value={k}>
                {t(`agency.acct.${k}.t`)}
              </option>
            ))}
          </select>
          {/* « Je vends mes produits… »: not under a seller of a service (its own road is said just below) */}
          {(partner || business === 'produits') && <span className="hint">{t(`agency.acct.${kind}.d`)}</span>}
        </label>
        {!partner && <BusinessField value={business} onChange={pickBusiness} />}
        <SocialButtons mode="signup" kind={kind} onError={setError} />
        {partner && <StoreNameFields name={storeName} setName={setStoreName} link={link} label={tk('name')} placeholder={tk('namePh')} linkLabel={tk('link')} />}
        <label className="field">
          <span className="lab">{t('auth.fullName')}</span>
          <input required minLength={ACCOUNT_LIMITS.nameMin} maxLength={ACCOUNT_LIMITS.nameMax} autoComplete="name" value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} placeholder={t('auth.fullNamePh')} />
        </label>
        <label className="field">
          <span className="lab">{t('login.email')}</span>
          <input type="email" dir="ltr" required maxLength={ACCOUNT_LIMITS.emailMax} autoComplete="email" value={f.email} onChange={(e) => setF({ ...f, email: e.target.value })} placeholder="vous@exemple.com" />
        </label>
        <label className="field">
          <span className="lab">{t('auth.phone')}</span>
          <input
            dir="ltr"
            inputMode="tel"
            required
            minLength={9}
            maxLength={ACCOUNT_LIMITS.phoneMax}
            autoComplete="tel"
            value={f.phone}
            onChange={(e) => {
              setF({ ...f, phone: e.target.value });
              // another number: its own code
              if (codeSent) setCodeSent(null);
            }}
            placeholder="0555 12 34 56"
            aria-invalid={!!check.problem}
          />
          {check.problem ? <span className="form-err">{t(`auth.phoneErr.${check.problem}`)}</span> : <span className="hint">{info?.phoneCode ? t('auth.phoneOtpHint') : t('auth.phoneHint')}</span>}
        </label>
        {info?.phoneCode && (
          <div className="px-signup-otp">
            <button type="button" className="btn" disabled={codeBusy || wait > 0 || f.phone.trim().length < 9 || !!check.problem || check.checking} onClick={() => void askCode()}>
              <Icon name="phone" /> {codeBusy ? '…' : wait > 0 ? t('auth.codeAgainIn', { s: wait }) : codeSent ? t('auth.codeAgain') : t('auth.codeSend')}
            </button>
            {codeSent && (
              <label className="field">
                <span className="lab">{t('auth.codeSent', { phone: codeSent.masked })}</span>
                <input
                  dir="ltr"
                  className="px-otp"
                  inputMode="numeric"
                  autoComplete="one-time-code"
                  required
                  pattern={CODE_PATTERN}
                  maxLength={ACCOUNT_LIMITS.phoneCodeDigits}
                  value={code}
                  onChange={(e) => setCode(e.target.value.replace(/\D/g, '').slice(0, ACCOUNT_LIMITS.phoneCodeDigits))}
                  placeholder="••••••"
                />
                <span className="hint">{t('auth.codeHint', { min: Math.round(codeSent.ttl / 60) })}</span>
              </label>
            )}
          </div>
        )}
        <label className="field">
          <span className="lab">{t('login.password')}</span>
          <PasswordInput required minLength={ACCOUNT_LIMITS.passwordMin} maxLength={ACCOUNT_LIMITS.passwordMax} autoComplete="new-password" value={f.password} onChange={(e) => setF({ ...f, password: e.target.value })} />
          <span className={`pxa-hint${f.password.length >= ACCOUNT_LIMITS.passwordMin ? ' ok' : ''}`}>
            <i /> {t('auth.pwMin')}
          </span>
        </label>
        {error && <p className="form-err">{error}</p>}
        <button className="pxa-submit" disabled={busy || !!check.problem || (partner && link.taken) || (!!info?.phoneCode && (!codeSent || code.length !== ACCOUNT_LIMITS.phoneCodeDigits))}>
          {busy ? '…' : partner ? tk('signupSubmit') : t('auth.createAccount')}
        </button>
        <p className="pxa-legalnote">
          {t('auth.accept1')}{' '}
          <a href="#/conditions" target="_blank" rel="noreferrer">
            {t('auth.terms')}
          </a>{' '}
          {t('auth.accept2')}{' '}
          <a href="#/conditions" target="_blank" rel="noreferrer">
            {t('auth.privacyFull')}
          </a>
          .
        </p>
      </form>
      <p className="pxa-alt">
        {t('auth.haveAccountQ')} <a href="#/">{t('auth.signIn')}</a>
      </p>
    </Page>
  );
}

/** The sign-up e-mail's link: the store is made and the person enters it. */
export function SignupConfirm({ token }: { token: string }) {
  const { t } = useTranslation();
  const { enter, afterLogin } = useSession();
  const [state, setState] = useState<'busy' | 'exists' | 'error'>('busy');
  const [msg, setMsg] = useState('');
  const once = useRef(false);
  useEffect(() => {
    if (once.current) return;
    once.current = true;
    server
      .confirmSignup(token)
      .then((r) => {
        if ('exists' in r) return setState('exists');
        // the second login step's code (an account that turned it on), the number's WhatsApp code first (when Pilotix asks it), or (account-only sign-up) the picker, where the
        // first store is created
        if (isCode(r) || isPhone(r) || 'pick' in r) {
          afterLogin(r);
          return home('#/');
        }
        enter(r);
        home('#/accueil');
      })
      .catch((e) => {
        setMsg(e?.message ?? t('common.error'));
        setState('error');
      });
  }, [token, enter, afterLogin, t]);
  return (
    <Page title={state === 'busy' ? t('shop.acc.making') : state === 'exists' ? t('shop.acc.haveAccountTitle') : t('shop.acc.linkBad')}>
      <p className="pxa-note">{state === 'busy' ? t('shop.acc.makingText') : state === 'exists' ? t('shop.acc.haveAccountText') : msg}</p>
      {state !== 'busy' && (
        <button type="button" className="pxa-submit" onClick={() => home()}>
          {t('login.submit')}
        </button>
      )}
    </Page>
  );
}

/** The e-mail check link. */
export function VerifyEmail({ token }: { token: string }) {
  const { t } = useTranslation();
  const [state, setState] = useState<'busy' | 'ok' | 'error'>('busy');
  const [msg, setMsg] = useState('');
  const once = useRef(false);
  useEffect(() => {
    if (once.current) return;
    once.current = true;
    verifyEmail(token)
      .then(() => setState('ok'))
      .catch((e) => {
        setMsg(e?.message ?? t('common.error'));
        setState('error');
      });
  }, [token, t]);
  return (
    <Page title={state === 'ok' ? t('shop.acc.verified') : state === 'busy' ? '…' : t('shop.acc.linkBad')}>
      <p className="pxa-note">{state === 'ok' ? t('shop.acc.verifiedText') : state === 'error' ? msg : ''}</p>
      {state !== 'busy' && (
        <button type="button" className="pxa-submit" onClick={() => home('#/accueil')}>
          {t('shop.acc.continue')}
        </button>
      )}
    </Page>
  );
}

// ---------------------------------------------------------------- terms of use and privacy
/** One part of the terms page: its title, its text, then its steps and its notes when it has some. */
function LegalPart({ k, email }: { k: string; email: string }) {
  const { t, i18n } = useTranslation();
  const list = (x: 'steps' | 'notes') => (i18n.exists(`legal.${k}.${x}`) ? (t(`legal.${k}.${x}`, { returnObjects: true, email }) as string[]) : []);
  return (
    <section id={`legal-${k}`}>
      <h2>{t(`legal.${k}.t`)}</h2>
      <p>{t(`legal.${k}.p`, { email })}</p>
      {list('steps').length > 0 && (
        <ol className="px-legal-steps">
          {list('steps').map((s) => (
            <li key={s}>{s}</li>
          ))}
        </ol>
      )}
      {list('notes').map((s) => (
        <p key={s}>{s}</p>
      ))}
    </section>
  );
}

/** Who publishes Pilotix: its legal name (in Arabic on the page in Arabic), address, phone, tax number and email (control room › Réglages › Société). */
function Publisher({ d }: { d: LegalInfo | null }) {
  const { t, i18n } = useTranslation();
  const p = publisherOf(d);
  if (!p) return null;
  const lines = [p.address, p.phone && `${t('legal.phone')} ${p.phone}`, p.taxId && `NIF ${p.taxId}`, p.email].filter(Boolean) as string[];
  return (
    <section className="px-legal-pub">
      <h2>{t('legal.publisherTitle')}</h2>
      <p>{t('legal.publisher', { company: publisherName(p, i18n.language) })}</p>
      {lines.length > 0 && (
        <p>
          {lines.map((l, i) => (
            <span key={i}>
              {i > 0 && ' · '}
              {l}
            </span>
          ))}
        </p>
      )}
    </section>
  );
}

export function Legal() {
  const { t } = useTranslation();
  const [d, setD] = useState<LegalInfo | null>(null);
  useEffect(() => {
    legalText().then(setD);
  }, []);
  const email = d?.email || 'contact@pilotix.online';
  // the Chrome extension (what it reads, where it goes: the Chrome Web Store asks for it, owner's choice 1 Dec 2026), the
  // linked Facebook / Instagram / TikTok accounts (what Pilotix receives and how to erase it) and the 4 rules for requests
  // from authorities: Meta and TikTok ask for them. They show under Pilotix's own text too. « sproc »: the other companies
  // that receive data, the same list as Meta's data handling answers (App Review, owner's yes 12 Dec 2026).
  const social = ['sext', 'sfb', 'sproc', 'sdel', 'sgov'] as const;
  const sections = ['s1', 's2', 's2ai', 's3', ...social, 's4', 's5', 's6', 's7'] as const;
  return (
    <div className="px-legal">
      <article className="card">
        <BrandBig />
        <h1>{t('legal.title')}</h1>
        {publisherOf(d) && <p><strong>{t('legal.operatedBy', { company: publisherOf(d)!.company.trim() })}</strong></p>}
        {d?.text.trim() ? (
          <>
            <div className="px-legal-own">{d.text}</div>
            {social.map((k) => (
              <LegalPart key={k} k={k} email={email} />
            ))}
          </>
        ) : (
          <>
            <p className="muted">{t('legal.intro', { company: 'Pilotix' })}</p>
            {sections.map((k) => (
              <LegalPart key={k} k={k} email={email} />
            ))}
          </>
        )}
        <Publisher d={d} />
        <p>
          <a className="btn" href="#/" onClick={(e) => (history.length > 1 ? (e.preventDefault(), history.back()) : undefined)}>
            ← {t('legal.back')}
          </a>
        </p>
      </article>
    </div>
  );
}
