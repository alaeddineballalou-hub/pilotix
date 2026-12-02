// Changing the confirmation status of one or more orders, with the small questions of the original:
// callback / postponed → date (+2 h / tomorrow 10:00) + note; cancelled / fake / wrong number → reason + note.
// Confirmed / confirmed without stock → the order form opens instead (check the order, then confirm).
import { CANCEL_REASONS, CONF_NEEDS_REASON, CONF_NEEDS_WHY, ConfStatus, FAKE_REASONS, ORDER_LIMITS, WHY_MIN_WORDS, whyOk } from '@pilotix/shared';
import { WhyBox } from './WhyBox';
import { useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { rpc } from '../../lib/backend';
import { fromLocalInput } from '../../lib/format';
import { openOrderForm } from '../../lib/modals';
import { Field } from '../../ui/kit';
import { Modal } from '../../ui/modal';
import { toast } from '../../ui/toast';
import { toastUndo } from '../../lib/undo';
import { choiceLabel, defaultNext, StatusChoice } from './shared';
import { AttemptMessageLock, finalAttempt, messageAttempt, type MessageChannel } from './AttemptMessage';
import { useRpc } from '../../lib/query';
import './confirmation.css';

interface Target {
  id: number;
  ref: string;
  attempts?: number;
  phone?: string;
}
interface Ask {
  rows: Target[];
  choice: StatusChoice;
  resolve: (ok: boolean) => void;
  cancelling: boolean;
  /** this call is the try of the shop's first message (or the cancel one): it opens the message to send */
  message: boolean;
}

const needsAttemptMessage = (rows: Target[], choice: StatusChoice, at: number) =>
  (choice === 'no_answer' || choice.startsWith('try')) && rows.some(({ attempts }) => attempts !== undefined && messageAttempt(attempts, at));
type ChangeDetails = { nextCallAt?: string; note?: string | null; reason?: string | null; messageSentVia?: MessageChannel | null; reorderToken?: string };

/** Returns `change(rows, choice)` (resolves true when saved) and the dialog element to render. */
export function useStatusChange() {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const [ask, setAsk] = useState<Ask | null>(null);
  const limits = useRpc('orders.uiMeta', {}, { staleTime: 60_000 });

  const apply = async (rows: Target[], choice: StatusChoice, extra: ChangeDetails = {}) => {
    const ids = rows.map((r) => r.id);
    const refresh = () => qc.invalidateQueries();
    // the orders really changed (« ↶ Annuler » puts them back)
    let changed: number[] = ids;
    try {
      if (choice.startsWith('try')) {
        const r = await rpc('confirmation.setTry', { ids, n: Number(choice.slice(3)), note: extra.note ?? null, messageSentVia: extra.messageSentVia, reorderToken: extra.reorderToken });
        // « Annuler après N appels sans réponse »: say it was cancelled, not « Tentative 0N »
        if (r.autoCancelled.length) {
          const a = r.autoCancelled[0];
          toastUndo(r.autoCancelled.length === 1 ? t('confirmation.autoCancelled', { ref: a.ref, n: a.attempts }) : t('confirmation.autoCancelledN', { n: r.autoCancelled.length }), r.changed, refresh, 'bad');
          refresh();
          return true;
        }
        changed = r.changed;
      } else {
        const r = await rpc('orders.setConf', { ids, status: choice as ConfStatus, nextCallAt: extra.nextCallAt ?? null, note: extra.note ?? null, reason: extra.reason ?? null, messageSentVia: extra.messageSentVia, reorderToken: extra.reorderToken });
        if (r.autoCancelled.length) {
          const a = r.autoCancelled[0];
          toastUndo(r.autoCancelled.length === 1 ? t('confirmation.autoCancelled', { ref: a.ref, n: a.attempts }) : t('confirmation.autoCancelledN', { n: r.autoCancelled.length }), r.changed, refresh, 'bad');
          refresh();
          return true;
        }
        changed = r.changed;
        // confirming: the blocked ones stay (a product switched off, no delivery there), nothing left → « sans stock »
        if ((choice === 'confirmed' || choice === 'no_stock') && (r.blocked.length || r.noStock.length)) {
          const sum = t('confirmation.chk.bulkDone', { ok: r.changed.length, sans: r.noStock.length, bl: r.blocked.length });
          toastUndo(r.blocked.length ? `${sum} — ${r.blocked[0].reason}${r.blocked.length > 1 ? ` (+${r.blocked.length - 1})` : ''}` : sum, r.changed, refresh, r.blocked.length ? 'bad' : 'ok');
          refresh();
          return true;
        }
      }
      const label = choiceLabel(t, choice);
      const message = rows.length === 1 ? `${rows[0].ref} → ${label}` : t('confirmation.bulkDone', { n: rows.length, label });
      if (choice === 'busy') toast(message, 'ok');
      else toastUndo(message, changed, refresh, (CONF_NEEDS_REASON as readonly string[]).includes(choice) ? 'bad' : 'ok');
      refresh();
      return true;
    } catch (e: any) {
      toast(e?.message ?? t('common.error'), 'bad');
      return false;
    }
  };

  const change = (rows: Target[], choice: StatusChoice, opts: { onSaved?: () => void; onMessageDone?: () => void } = {}): Promise<boolean> => {
    if (!rows.length) return Promise.resolve(false);
    if (choice === 'confirmed' || choice === 'no_stock') {
      toast(t('confirmation.checkThenConfirm', { ref: rows[0].ref }));
      openOrderForm({
        orderId: rows[0].id,
        onSaved: () => {
          qc.invalidateQueries();
          opts.onSaved?.();
        },
      });
      return Promise.resolve(false);
    }
    const cancelling = (choice === 'no_answer' || choice.startsWith('try')) && rows.some(({ attempts }) =>
      attempts !== undefined && finalAttempt(attempts, limits.data?.cancelAfterNoAnswer ?? 0));
    const requiresMessage = needsAttemptMessage(rows, choice, limits.data?.messageAtTry ?? 3) || cancelling;
    if (requiresMessage && (rows.length !== 1 || !rows[0].phone)) {
      toast(t('confirmation.attemptMessageOneOrder'), 'bad');
      return Promise.resolve(false);
    }
    if (choice === 'callback' || choice === 'postponed' || CONF_NEEDS_REASON.includes(choice as ConfStatus) || requiresMessage)
      return new Promise((resolve) => setAsk({ rows, choice, resolve: (ok) => {
        if (ok && requiresMessage && opts.onMessageDone) {
          opts.onMessageDone();
          resolve(false);
        } else resolve(ok);
      }, cancelling, message: requiresMessage }));
    return apply(rows, choice);
  };

  const dialog = ask ? (
    <AskDialog
      ask={ask}
      onClose={() => {
        ask.resolve(false);
        setAsk(null);
      }}
      onSubmit={async (extra) => {
        const ok = await apply(ask.rows, ask.choice, extra);
        if (ok) {
          ask.resolve(true);
          setAsk(null);
        }
        return ok;
      }}
    />
  ) : null;
  return { change, dialog };
}

function AskDialog({ ask, onClose, onSubmit }: { ask: Ask; onClose: () => void; onSubmit: (x: ChangeDetails) => Promise<boolean> }) {
  const { t } = useTranslation();
  const isDate = ask.choice === 'callback' || ask.choice === 'postponed';
  const attemptMessage = ask.message;
  const [when, setWhen] = useState(isDate ? defaultNext(ask.choice as 'callback' | 'postponed') : '');
  const [reason, setReason] = useState('');
  const [note, setNote] = useState('');
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);
  const label = choiceLabel(t, ask.choice);
  /** a fake order: its own reasons (« concurrent » blocks the landing page's device for good) */
  const fake = ask.choice === 'fake';
  const reasons: readonly string[] = fake ? FAKE_REASONS : CANCEL_REASONS;
  // a cancel or a fake says why, in a few words (the owner, 1 Dec 2026)
  const needsWhy = (CONF_NEEDS_WHY as readonly string[]).includes(ask.choice);
  const title = ask.rows.length === 1 ? `${label} — ${ask.rows[0].ref}` : t('confirmation.askTitleMany', { label, n: ask.rows.length });
  const submit = async () => {
    if (isDate && !when) return setErr(t('confirmation.ask.needDate'));
    if (!isDate && !reason) return setErr(t('confirmation.ask.needReason'));
    if (needsWhy && !whyOk(note)) return setErr(t('confirmation.d6.whyNeed', { n: WHY_MIN_WORDS }));
    setBusy(true);
    const reasonText = reason ? t(`status.${fake ? 'fakeReason' : 'cancelReason'}.${reason}`) : null;
    await onSubmit(isDate ? { nextCallAt: fromLocalInput(when), note: note.trim() || null } : { reason: reasonText, note: note.trim() || null });
    setBusy(false);
  };
  if (attemptMessage) return <AttemptMessageLock
    phone={ask.rows[0].phone} orderId={ask.rows[0].id} message={note} onMessage={setNote} cancelling={ask.cancelling}
    busy={busy} error={err} onFinish={async ({ text, channel, reorderToken }) => {
      setBusy(true);
      setErr('');
      if (!(await onSubmit({ note: text, messageSentVia: channel, reorderToken }))) setErr(t('common.error'));
      setBusy(false);
    }} />;
  return (
    <Modal
      title={title}
      className="conf-modal"
      onClose={onClose}
      footer={
        <>
          <button type="button" className="btn" onClick={onClose}>
            {isDate ? t('common.cancel') : t('confirmation.ask.back')}
          </button>
          <button type="button" className={`btn ${isDate ? 'primary' : 'danger'}`} disabled={busy} onClick={submit}>
            {isDate ? t('common.save') : label}
          </button>
        </>
      }
    >
      <form
        onSubmit={(e) => {
          e.preventDefault();
          submit();
        }}
        style={{ display: 'flex', flexDirection: 'column', gap: 12 }}
      >
        {isDate ? (
          <Field label={ask.choice === 'callback' ? t('confirmation.ask.callWhen') : t('confirmation.ask.postponeWhen')}>
            <input type="datetime-local" required value={when} onChange={(e) => (setWhen(e.target.value), setErr(''))} />
          </Field>
        ) : (
          <Field label={t('confirmation.ask.reason')}>
            <select required value={reason} onChange={(e) => (setReason(e.target.value), setErr(''))}>
              <option value="">{t('confirmation.ask.choose')}</option>
              {reasons.map((r) => (
                <option key={r} value={r}>
                  {t(`status.${fake ? 'fakeReason' : 'cancelReason'}.${r}`)}
                </option>
              ))}
            </select>
          </Field>
        )}
        {needsWhy ? (
          <WhyBox fake={fake} note={note} onNote={(v) => (setNote(v), setErr(''))} max={ORDER_LIMITS.statusNoteMax} />
        ) : (
          <Field label={t('common.note')}>
            <input value={note} maxLength={ORDER_LIMITS.statusNoteMax} placeholder={t(isDate ? 'confirmation.ask.notePh' : 'confirmation.ask.detailPh')} onChange={(e) => setNote(e.target.value)} />
          </Field>
        )}
        {err && <p className="form-err">{err}</p>}
        <button type="submit" hidden />
      </form>
    </Modal>
  );
}
