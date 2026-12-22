// « Application d'authentification » (the control room's account menu): add it (its QR code, then its first code) or
// remove it (with a code it shows). On, the login asks its code instead of the e-mailed one (packages/core/src/platform/totp.ts).
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { usePAction, usePRpc } from '../../lib/platform';
import { Field, Loading } from '../../ui/kit';
import { Modal } from '../../ui/modal';
import { QrCode } from '../../ui/QrCode';

export function TotpModal({ onClose }: { onClose: () => void }) {
  const { t } = useTranslation();
  const K = 'platform.totp.';
  const state = usePRpc('p.me.totp', {});
  const [setup, setSetup] = useState<{ secret: string; uri: string } | null>(null);
  const [code, setCode] = useState('');
  const start = usePAction('p.me.totp.start', { onDone: (r) => (setSetup(r), setCode('')) });
  const confirm = usePAction('p.me.totp.confirm', { success: t(K + 'added'), onDone: onClose });
  const off = usePAction('p.me.totp.off', { success: t(K + 'removed'), onDone: onClose });
  const on = !!state.data?.on;
  const busy = start.isPending || confirm.isPending || off.isPending;
  const codeField = (
    <Field label={t(K + 'code')}>
      <input autoFocus inputMode="numeric" autoComplete="one-time-code" dir="ltr" maxLength={6} value={code} onChange={(e) => setCode(e.target.value.replace(/\D/g, ''))} className="pp-code" />
    </Field>
  );
  let body;
  let action = null;
  if (state.isLoading) body = <Loading />;
  else if (on) {
    body = (
      <>
        <p>{t(K + 'onText')}</p>
        {codeField}
      </>
    );
    action = (
      <button className="btn danger" disabled={code.length !== 6 || busy} onClick={() => off.mutate({ code })}>
        {t(K + 'remove')}
      </button>
    );
  } else if (setup) {
    body = (
      <>
        <p>{t(K + 'scan')}</p>
        <QrCode text={setup.uri} />
        <details>
          <summary>{t(K + 'manual')}</summary>
          <code dir="ltr" style={{ display: 'block', wordBreak: 'break-all', userSelect: 'all', padding: '8px 0' }}>
            {setup.secret.replace(/(.{4})/g, '$1 ').trim()}
          </code>
        </details>
        {codeField}
      </>
    );
    action = (
      <button className="btn primary" disabled={code.length !== 6 || busy} onClick={() => confirm.mutate({ code })}>
        {t(K + 'confirm')}
      </button>
    );
  } else {
    body = <p>{t(K + 'offText')}</p>;
    action = (
      <button className="btn primary" disabled={busy} onClick={() => start.mutate({})}>
        {t(K + 'add')}
      </button>
    );
  }
  return (
    <Modal
      title={t(K + 'title')}
      onClose={onClose}
      footer={
        <>
          <button className="btn" onClick={onClose}>
            {t('common.cancel')}
          </button>
          {action}
        </>
      }
    >
      <div style={{ display: 'grid', gap: 12 }}>{body}</div>
    </Modal>
  );
}
