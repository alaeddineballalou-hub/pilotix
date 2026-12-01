// « Pourquoi il annule ? »: what the client said, in a few words (WHY_MIN_WORDS at least). Asked on every cancel by a
// person and every fake, on every screen that cancels (the opened order, the list's window, the phone's sheet, the
// orders' cards) — the owner, 1 Dec 2026: Terminé › Annulé shows it under the reason. The server asks it too.
import { WHY_MIN_WORDS, whyOk } from '@pilotix/shared';
import { useTranslation } from 'react-i18next';

export function WhyBox({ fake, note, onNote, max = 300 }: { fake?: boolean; note: string; onNote: (v: string) => void; max?: number }) {
  const { t } = useTranslation();
  // red once something is typed but still too short
  const short = note.trim() !== '' && !whyOk(note);
  return (
    <label className="qd6-why">
      <span className="qd6-lab">{fake ? t('confirmation.d6.whyFake') : t('confirmation.d6.why')}</span>
      <textarea
        className={`qd6-in qd6-wta${short ? ' bad' : ''}`}
        rows={2}
        value={note}
        maxLength={max}
        required
        placeholder={fake ? t('confirmation.d6.whyFakePh') : t('confirmation.d6.whyPh')}
        onChange={(e) => onNote(e.target.value)}
      />
      <span className="qd6-cnt">
        <span>{t('confirmation.d6.whyMin', { n: WHY_MIN_WORDS })}</span>
        <span className="ltr">
          {note.length} / {max}
        </span>
      </span>
    </label>
  );
}
