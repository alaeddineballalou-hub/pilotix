import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Modal } from '../../ui/modal';

/**
 * « Assigner » an order already being worked (the owner, 8 Dec 2026, design 5 « Coché + résumé »): the new agent and a
 * box « Envoyer comme nouvelle ». Ticked, an orange summary says what starts again: the status (« Nouvelle »), the
 * tries (0) and the old history (hidden; the administrator still sees it). The server decides who may (orders.assignAgent).
 */
export function AsNewDialog(p: { n: number; name: string; onClose: () => void; onConfirm: (asNew: boolean) => Promise<void> | void }) {
  const { t } = useTranslation();
  const [asNew, setAsNew] = useState(false);
  const [busy, setBusy] = useState(false);
  return (
    <Modal
      sheet
      title={t('confirmation.asNew.title', { count: p.n })}
      className="conf-modal asnew-modal"
      onClose={p.onClose}
      footer={
        <>
          <button type="button" className="btn" onClick={p.onClose}>
            {t('common.cancel')}
          </button>
          <button
            type="button"
            className="btn primary"
            disabled={busy}
            onClick={async () => {
              setBusy(true);
              await p.onConfirm(asNew);
              setBusy(false);
            }}
          >
            {t('confirmation.asNew.go')}
          </button>
        </>
      }
    >
      <div className="asnew">
        <p className="asnew-to">
          {t('confirmation.asNew.to')} <b>{p.name}</b>
        </p>
        <label className="asnew-check">
          <input type="checkbox" checked={asNew} onChange={(e) => setAsNew(e.target.checked)} />
          <span>{t('confirmation.asNew.box')}</span>
        </label>
        {asNew && (
          <ul className="asnew-sum">
            <li>{t('confirmation.asNew.status')}</li>
            <li>{t('confirmation.asNew.tries')}</li>
            <li>{t('confirmation.asNew.history')}</li>
          </ul>
        )}
      </div>
    </Modal>
  );
}
