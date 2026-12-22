// Mon profil › Sécurité › « Connexion en deux étapes » (core platform/twostep.ts): a person turns it on for their own
// login — their password, the QR code and its first code, then the 10 backup codes, shown once — makes new backup codes
// or turns it off (with a code). The server refuses it while the password may be one an administrator chose, and says
// what to do. Turning it on logs the person's other devices out; this one goes on (lib/backend keeps its new token).
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { ACCOUNT_LIMITS } from '@pilotix/shared';
import { FormEvent, ReactNode, useCallback, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { server } from '../../lib/backend';
import { dateOnly } from '../../lib/format';
import { TWO_STEP_CODE_MAX } from '../../lib/twoStep';
import { copyText, Field, Icon, Loading } from '../../ui/kit';
import { Modal } from '../../ui/modal';
import { QrCode } from '../../ui/QrCode';
import { toast } from '../../ui/toast';

type Ask = 'on' | 'codes' | 'off';
const KEY = ['auth.twostep'];

export function TwoStep({ email }: { email: string }) {
  const { t } = useTranslation();
  const [ask, setAsk] = useState<Ask | null>(null);
  const q = useQuery({ queryKey: KEY, queryFn: () => server.twoStepState() });
  const close = useCallback(() => setAsk(null), []);
  const s = q.data;
  return (
    <section className="card px-pf-card">
      <div className="px-2s-head">
        <h2>{t('profil.ts.title')}</h2>
        {s && <span className={`chip ${s.on ? 'px-2s-on' : ''}`}>{t(s.on ? 'profil.ts.isOn' : 'profil.ts.isOff')}</span>}
      </div>
      <p className="muted px-2s-p">{t(s?.on ? 'profil.ts.onText' : 'profil.ts.offText')}</p>
      {q.isLoading ? (
        <Loading />
      ) : !s ? (
        <p className="form-err">{q.error?.message ?? t('common.error')}</p>
      ) : s.on ? (
        <>
          <p className={`small px-2s-p ${s.backupLeft < 3 ? 'form-err' : 'muted'}`}>
            {s.since ? `${t('profil.ts.since', { date: dateOnly(s.since) })} · ` : ''}
            {t('profil.ts.left', { n: s.backupLeft })}
          </p>
          <div className="row">
            <button type="button" className="btn" onClick={() => setAsk('codes')}>
              <Icon name="key" />
              {t('profil.ts.newCodes')}
            </button>
            <button type="button" className="btn danger" onClick={() => setAsk('off')}>
              {t('profil.ts.off')}
            </button>
          </div>
        </>
      ) : (
        <div className="row">
          <button type="button" className="btn primary" onClick={() => setAsk('on')}>
            <Icon name="lock" />
            {t('profil.ts.on')}
          </button>
        </div>
      )}
      {ask && <TwoStepModal ask={ask} email={email} onClose={close} />}
    </section>
  );
}

function TwoStepModal({ ask, email, onClose }: { ask: Ask; email: string; onClose: () => void }) {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const [password, setPassword] = useState('');
  const [setup, setSetup] = useState<{ secret: string; uri: string } | null>(null);
  const [code, setCode] = useState('');
  const [codes, setCodes] = useState<string[] | null>(null);
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);
  // the backup codes are shown once: Escape, the × or a click outside does not lose them, only the button closes
  const shown = !!codes;
  const leave = useCallback(() => (shown ? setErr(t('profil.ts.keepFirst')) : onClose()), [shown, onClose, t]);
  const run = async (job: () => Promise<void>) => {
    setErr('');
    setBusy(true);
    try {
      await job();
    } catch (e) {
      setErr(e instanceof Error && e.message ? e.message : t('common.error'));
      setCode('');
    } finally {
      setBusy(false);
    }
  };
  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (busy) return;
    void run(async () => {
      if (ask === 'on' && !setup) {
        setSetup(await server.request<{ secret: string; uri: string }>('/auth/twostep/start', { password }));
        setPassword('');
        return;
      }
      const path = ask === 'on' ? 'confirm' : ask;
      const r = await server.request<{ codes?: string[] }>(`/auth/twostep/${path}`, { code: code.trim() });
      void qc.invalidateQueries({ queryKey: KEY });
      if (r.codes) setCodes(r.codes);
      else {
        toast(t('profil.ts.offDone'), 'ok');
        onClose();
      }
    });
  };
  const text = () => `Pilotix · ${email}\n${t('profil.ts.title')} · ${t('profil.ts.codesTitle')}\n\n${(codes ?? []).join('\n')}\n`;
  const download = () => {
    const url = URL.createObjectURL(new Blob([text()], { type: 'text/plain;charset=utf-8' }));
    const a = document.createElement('a');
    a.href = url;
    a.download = 'pilotix-codes.txt';
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  };

  let title = t(ask === 'on' ? 'profil.ts.on' : ask === 'codes' ? 'profil.ts.newCodes' : 'profil.ts.off');
  let body: ReactNode;
  let go: ReactNode;
  if (codes) {
    title = t('profil.ts.codesTitle');
    body = (
      <>
        <p>{t('profil.ts.codesText')}</p>
        <ul className="px-2s-codes ltr">
          {codes.map((c) => (
            <li key={c}>{c}</li>
          ))}
        </ul>
        <div className="row">
          <button type="button" className="btn small" onClick={async () => ((await copyText(text())) ? toast(t('profil.ts.copied'), 'ok') : toast(t('common.error'), 'bad'))}>
            <Icon name="copy" />
            {t('profil.ts.copy')}
          </button>
          <button type="button" className="btn small" onClick={download}>
            <Icon name="download" />
            {t('profil.ts.download')}
          </button>
        </div>
      </>
    );
    go = (
      <button type="button" className="btn primary" onClick={onClose}>
        {t('profil.ts.kept')}
      </button>
    );
  } else if (ask === 'on' && !setup) {
    body = (
      <>
        <p>{t('profil.ts.askPwd')}</p>
        <Field label={t('profil.pwdCur')}>
          <input type="password" autoComplete="current-password" required maxLength={ACCOUNT_LIMITS.passwordMax} value={password} onChange={(e) => setPassword(e.target.value)} />
        </Field>
      </>
    );
    go = (
      <button type="submit" form="px-2s" className="btn primary" disabled={busy || !password}>
        {t('profil.ts.next')}
      </button>
    );
  } else {
    body = (
      <>
        {setup ? (
          <>
            <p>{t('profil.ts.scan')}</p>
            <QrCode text={setup.uri} />
            <details>
              <summary>{t('profil.ts.manual')}</summary>
              <code dir="ltr" className="px-2s-key">
                {setup.secret.replace(/(.{4})/g, '$1 ').trim()}
              </code>
            </details>
          </>
        ) : (
          <p>{t(ask === 'codes' ? 'profil.ts.codesAsk' : 'profil.ts.offAsk')}</p>
        )}
        <Field label={t(setup ? 'auth.code' : 'profil.ts.codeOrBackup')}>
          <input key={setup ? 'first' : 'code'} dir="ltr" className="px-2s-code" autoFocus required inputMode={setup ? 'numeric' : undefined} autoComplete="one-time-code" maxLength={TWO_STEP_CODE_MAX} value={code} onChange={(e) => setCode(e.target.value)} />
        </Field>
      </>
    );
    go = (
      <button type="submit" form="px-2s" className={`btn ${ask === 'off' ? 'danger' : 'primary'}`} disabled={busy || code.trim().length < 6}>
        {t(ask === 'on' ? 'profil.ts.confirm' : ask === 'codes' ? 'profil.ts.make' : 'profil.ts.off')}
      </button>
    );
  }
  return (
    <Modal
      title={title}
      onClose={leave}
      footer={
        <>
          {!codes && (
            <button type="button" className="btn" onClick={onClose}>
              {t('common.cancel')}
            </button>
          )}
          {go}
        </>
      }
    >
      <form id="px-2s" className="px-2s-form" onSubmit={submit}>
        {body}
        {err && (
          <p className="form-err" role="alert">
            {err}
          </p>
        )}
      </form>
    </Modal>
  );
}
