import { useEffect, useState } from 'react';
import { Loading } from './kit';

/** A text (an authenticator app's secret) as a QR code (ZXing, loaded on first use; the label printer's encoder), black squares on white. */
export function QrCode({ text }: { text: string }) {
  const [d, setD] = useState<{ path: string; size: number } | null>(null);
  useEffect(() => {
    let live = true;
    void import('@zxing/library').then((z) => {
      const m = z.QRCodeEncoder.encode(text, z.QRCodeDecoderErrorCorrectionLevel.M).getMatrix();
      const n = m.getWidth();
      const q = 4;
      let path = '';
      for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) if (m.get(x, y) === 1) path += `M${x + q} ${y + q}h1v1h-1z`;
      if (live) setD({ path, size: n + 2 * q });
    });
    return () => {
      live = false;
    };
  }, [text]);
  if (!d) return <Loading />;
  return (
    <svg viewBox={`0 0 ${d.size} ${d.size}`} width={200} height={200} shapeRendering="crispEdges" role="img" aria-label="QR" style={{ background: '#fff', borderRadius: 8, display: 'block', margin: '0 auto' }}>
      <path d={d.path} fill="#000" />
    </svg>
  );
}
