import { FormEvent, useEffect, useState } from 'react';
import { ACCOUNT_LIMITS } from '@pilotix/shared';
import { useTranslation } from 'react-i18next';
import { linkKind, resetPasswordWithLink } from '../lib/backend';
import { leaveAddress } from '../lib/route';
import { AuthShell, AuthTitle, PasswordInput } from './AuthShell';
import { openForgotNext } from './Login';

/**
 * The page opened from the "mot de passe oublié" e-mail (#/reset/<secret>), or from an invitation (#/invite/<secret>):
 * the person chooses their password, for every store they work in. Only they know it. The link is asked first: a used
 * or too old one says so with « demander un nouveau lien », never the form (ledger R-01).
 */
export function ResetPassword({ token, invite }: { token: string; invite?: boolean }) {
  // 'checking' until the server says what the link is
  const [link, setLink] = useState<LinkState>('checking');
  useEffect(() => {
    let on = true;
    linkKind(token).then((r) => on && setLink(linkState(r.kind)));
    return () => {
      on = false;
    };
  }, [token]);
  return <ResetPasswordPage token={token} invite={invite} link={link} />;
}

export type LinkState = 'checking' | 'ok' | 'dead';
/** What GET /auth/link said: null = used or too old (the dead page); a link, or the server not reached: the form (the server checks again). */
export const linkState = (kind: string | null): LinkState => (kind === null ? 'dead' : 'ok');

/** The page for a link whose state is known (apps/web/test/reset-dead-link.test.mjs renders it). */
export function ResetPasswordPage({ token, invite, link }: { token: string; invite?: boolean; link: LinkState }) {
  const { t } = useTranslation();
  const [password, setPassword] = useState('');
  const [again, setAgain] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState(false);

  async function submit(e: FormEvent) {
    e.preventDefault();
    setError('');
    if (password.length < ACCOUNT_LIMITS.passwordMin) return setError(t('login.resetShort'));
    if (password !== again) return setError(t('login.resetMismatch'));
    setBusy(true);
    try {
      await resetPasswordWithLink(token, password);
      setDone(true);
    } catch (err: any) {
      setError(err?.message || t('common.error'));
    } finally {
      setBusy(false);
    }
  }

  // the secret leaves the address bar and the history
  const toLogin = () => leaveAddress();
  // « demander un nouveau lien »: the login page opens on « Mot de passe oublié »
  const askNew = () => {
    openForgotNext();
    leaveAddress();
  };

  if (link === 'checking')
    return (
      <AuthShell>
        <AuthTitle a={invite ? t('login.inviteTitle') : t('login.resetTitle')} sub="…" />
      </AuthShell>
    );

  if (link === 'dead')
    return (
      <AuthShell>
        <AuthTitle a={t('login.linkDeadTitle')} sub={t('login.linkDeadText')} />
        <button type="button" className="pxa-submit" onClick={askNew}>
          {t('login.linkDeadAsk')}
        </button>
        <button type="button" className="pxa-back" onClick={toLogin}>
          ← {t('login.backToLogin')}
        </button>
      </AuthShell>
    );

  return (
    <AuthShell>
      <form onSubmit={submit} style={{ display: 'contents' }}>
        <AuthTitle a={invite ? t('login.inviteTitle') : t('login.resetTitle')} sub={invite && !done ? t('login.inviteText') : done ? t('login.resetDone') : undefined} />
        {done ? (
          <button type="button" className="pxa-submit" onClick={toLogin}>
            {t('login.submit')}
          </button>
        ) : (
          <>
            <label className="field">
              <span className="lab">{t('login.resetNew')}</span>
              <PasswordInput id="reset-password" autoComplete="new-password" required minLength={ACCOUNT_LIMITS.passwordMin} autoFocus value={password} onChange={(e) => setPassword(e.target.value)} />
              <span className="hint">{t('login.resetHint')}</span>
            </label>
            <label className="field">
              <span className="lab">{t('login.resetAgain')}</span>
              <PasswordInput id="reset-password-again" autoComplete="new-password" required value={again} onChange={(e) => setAgain(e.target.value)} />
            </label>
            {error && <p className="form-err">{error}</p>}
            <button className="pxa-submit" disabled={busy}>
              {busy ? '…' : t('login.resetSave')}
            </button>
            <button type="button" className="pxa-back" onClick={toLogin}>
              ← {t('login.backToLogin')}
            </button>
          </>
        )}
      </form>
    </AuthShell>
  );
}
