// The logo box: drop a picture on it or choose a file; the picture becomes a small square logo. « Mes boutiques », and the
// Réglages of an agency's or a marketer's space.
import { DragEvent, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { BoutiqueLogo } from '../../layout/Boutiques';
import { Icon } from '../../ui/kit';
import { toast } from '../../ui/toast';
import './boutiques.css';

/** A picture chosen by the seller, made a small square logo (256 px at most, WebP or PNG), as the server keeps it. */
async function toLogo(file: File, t: (k: string) => string): Promise<string> {
  if (!/^image\//.test(file.type)) throw new Error(t('boutiques.logoType'));
  if (file.size > 5 * 1024 * 1024) throw new Error(t('boutiques.logoBig'));
  const url = URL.createObjectURL(file);
  try {
    const img = new Image();
    img.src = url;
    await img.decode();
    const w = img.naturalWidth || 256;
    const h = img.naturalHeight || 256;
    for (const size of [256, 192, 128]) {
      const c = document.createElement('canvas');
      c.width = size;
      c.height = size;
      const g = c.getContext('2d');
      if (!g) break;
      const k = Math.min(size / w, size / h);
      g.drawImage(img, (size - w * k) / 2, (size - h * k) / 2, w * k, h * k);
      let out = c.toDataURL('image/webp', 0.9);
      if (!out.startsWith('data:image/webp')) out = c.toDataURL('image/png');
      if (out.length <= 150_000) return out;
    }
    throw new Error(t('boutiques.logoBig'));
  } catch (e: any) {
    throw new Error(e?.message && e.message !== 'EncodingError' ? e.message : t('boutiques.logoType'));
  } finally {
    URL.revokeObjectURL(url);
  }
}

/** The logo now, with « Changer » and « Retirer »; `onChange` gets the new logo (null: none). */
export function LogoBox({ name, logo, onChange, labelledBy, label, busy = false }: { name: string; logo: string | null; onChange: (logo: string | null) => void; labelledBy?: string; label?: string; busy?: boolean }) {
  const { t } = useTranslation();
  const [drag, setDrag] = useState(false);
  const file = useRef<HTMLInputElement>(null);
  const pick = async (f: File | undefined | null) => {
    if (!f || busy) return;
    try {
      onChange(await toLogo(f, t));
    } catch (e: any) {
      toast(e?.message ?? t('boutiques.logoType'), 'bad');
    }
  };
  const onDrop = (e: DragEvent) => {
    e.preventDefault();
    setDrag(false);
    void pick(e.dataTransfer.files?.[0]);
  };
  return (
    <div
      className={`bqp-drop${drag ? ' drag' : ''}`}
      role="group"
      onDragOver={(e) => (e.preventDefault(), setDrag(true))}
      onDragLeave={() => setDrag(false)}
      onDrop={onDrop}
      aria-labelledby={labelledBy}
      aria-label={label}
    >
      <BoutiqueLogo name={name} logo={logo} size={84} className="bqp-drop-logo" />
      <div className="bqp-drop-t">
        <b>{t('boutiques.dropHere')}</b>
        <div className="bqp-drop-btns">
          <button type="button" className="btn small" disabled={busy} onClick={() => file.current?.click()}>
            <Icon name="upload" /> {logo ? t('boutiques.changeLogo') : t('boutiques.chooseFile')}
          </button>
          {logo && (
            <button type="button" className="btn small ghost bqp-remove" disabled={busy} onClick={() => onChange(null)}>
              <Icon name="trash" /> {t('boutiques.removeLogo')}
            </button>
          )}
        </div>
        <span className="bqp-hint">{t('boutiques.logoHint')}</span>
      </div>
      <input ref={file} type="file" accept="image/png,image/jpeg,image/webp,image/svg+xml,image/gif" hidden onChange={(e) => (void pick(e.target.files?.[0]), (e.target.value = ''))} />
    </div>
  );
}
