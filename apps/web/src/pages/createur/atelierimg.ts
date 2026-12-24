// Studio photo › Atelier, in the browser: the ad's words are drawn here on the picture, with Pilotix's own title, price,
// age (always, from the sales guide), strengths, button and logo — the AI never writes a word or a number. 1080×1350
// (4:5), Arabic, right to left. In the preview (no AI there) the picture is an EXAMPLE made of the variant's own photo.
// The 4-second video carries the same words without the strengths (the owner, 22 Dec 2026: « Title, price, age and
// button, like the pub »): they are drawn once on a clear layer, laid on every frame (ateliervideo.ts).
import { canvas, cover, fit, FONT, loadImage, OUT_H, OUT_W, picturesFont, pill } from './studioimg';

export interface AdWords {
  /** the title, in Arabic (the team's) */
  title: string;
  /** Pilotix's price, in DA (null: none drawn) */
  price: number | null;
  /** « دج » */
  currency: string;
  /** the age, in Arabic: always on the ad (« من 1 إلى 5 سنوات ») */
  age: string;
  /** up to 3 strengths, in Arabic */
  strengths: string[];
  /** the button (« اطلب الآن ») */
  cta: string;
  /** « الدفع عند الاستلام », or empty: not drawn */
  cod: string;
  /** the shop's logo picture, or null: its name instead (empty: nothing) */
  logo: string | null;
  shop: string;
}

const NAVY = '#1B2A47';
const BLUE = '#1F6FD1';
const RED_A = '#F0443A';
const RED_B = '#C81E1E';
const YELLOW = '#FFE14D';
const GREEN = '#22A559';

/** The words cut into lines that fit `max` px with the current font (by whole words). */
function wrap(g: CanvasRenderingContext2D, text: string, max: number): string[] {
  const out: string[] = [];
  let line = '';
  for (const w of text.split(/\s+/).filter(Boolean)) {
    const next = line ? `${line} ${w}` : w;
    if (line && g.measureText(next).width > max) {
      out.push(line);
      line = w;
    } else line = next;
  }
  if (line) out.push(line);
  return out;
}

/** The biggest size where the text holds in `lines` lines of `max` px (smaller and smaller down to `min`). */
function fitLines(g: CanvasRenderingContext2D, text: string, weight: number, size: number, max: number, lines: number, min: number): { size: number; lines: string[]; ok: boolean } {
  for (let s = size; s >= min; s -= 2) {
    g.font = `${weight} ${s}px ${FONT}`;
    const ls = wrap(g, text, max);
    if (ls.length <= lines && ls.every((l) => g.measureText(l).width <= max)) return { size: s, lines: ls, ok: true };
  }
  g.font = `${weight} ${min}px ${FONT}`;
  return { size: min, lines: wrap(g, text, max).slice(0, lines), ok: false };
}

function redPill(g: CanvasRenderingContext2D, x: number, y: number, w: number, h: number) {
  const grad = g.createLinearGradient(0, y, 0, y + h);
  grad.addColorStop(0, RED_A);
  grad.addColorStop(1, RED_B);
  g.save();
  g.shadowColor = 'rgba(0,0,0,0.22)';
  g.shadowBlur = 18;
  g.shadowOffsetY = 6;
  g.fillStyle = grad;
  pill(g, x, y, w, h, h / 2);
  g.fill();
  g.restore();
  g.lineWidth = 7;
  g.strokeStyle = '#fff';
  pill(g, x, y, w, h, h / 2);
  g.stroke();
}

function check(g: CanvasRenderingContext2D, cx: number, cy: number, r: number) {
  g.fillStyle = GREEN;
  g.beginPath();
  g.arc(cx, cy, r, 0, Math.PI * 2);
  g.fill();
  g.strokeStyle = '#fff';
  g.lineWidth = r * 0.22;
  g.lineCap = 'round';
  g.lineJoin = 'round';
  g.beginPath();
  g.moveTo(cx - r * 0.42, cy + r * 0.02);
  g.lineTo(cx - r * 0.1, cy + r * 0.34);
  g.lineTo(cx + r * 0.46, cy - r * 0.3);
  g.stroke();
}

function cart(g: CanvasRenderingContext2D, x: number, y: number) {
  g.strokeStyle = '#fff';
  g.fillStyle = '#fff';
  g.lineWidth = 6;
  g.lineCap = 'round';
  g.lineJoin = 'round';
  g.beginPath();
  g.moveTo(x - 24, y - 18);
  g.lineTo(x - 14, y - 18);
  g.lineTo(x - 6, y + 8);
  g.lineTo(x + 18, y + 8);
  g.lineTo(x + 24, y - 10);
  g.lineTo(x - 10, y - 10);
  g.stroke();
  for (const dx of [-2, 14]) {
    g.beginPath();
    g.arc(x + dx, y + 19, 4.5, 0, Math.PI * 2);
    g.fill();
  }
}

function banknote(g: CanvasRenderingContext2D, cx: number, cy: number) {
  g.fillStyle = '#2BB673';
  pill(g, cx - 27, cy - 17, 54, 34, 7);
  g.fill();
  g.fillStyle = '#fff';
  g.beginPath();
  g.arc(cx, cy, 8, 0, Math.PI * 2);
  g.fill();
}

/** The ad: the picture, then Pilotix's words on it. */
export async function drawAtelierAd(baseSrc: string, w: AdWords): Promise<string> {
  await picturesFont();
  const base = await loadImage(baseSrc);
  const logo = w.logo ? await loadImage(w.logo).catch(() => null) : null;
  const [c, g] = canvas(OUT_W, OUT_H);
  cover(g, base, OUT_W, OUT_H);
  paintWords(g, w, logo, true);
  return c.toDataURL('image/jpeg', 0.92);
}

/** The video's words, on a clear 1080×1350 layer: the pub's, without the strengths (they would hide the moving child). */
export async function atelierWordsLayer(w: AdWords): Promise<HTMLCanvasElement> {
  await picturesFont();
  const logo = w.logo ? await loadImage(w.logo).catch(() => null) : null;
  const [c, g] = canvas(OUT_W, OUT_H);
  paintWords(g, w, logo, false);
  return c;
}

/** Pilotix's words, drawn on what `g` holds already (the picture, or nothing: a clear layer). */
function paintWords(g: CanvasRenderingContext2D, w: AdWords, logo: HTMLImageElement | null, strengths: boolean) {
  const W = OUT_W;
  const H = OUT_H;
  g.direction = 'rtl';
  g.textBaseline = 'middle';
  // a soft light at the top and the bottom so the words read on any photo
  let grad = g.createLinearGradient(0, 0, 0, 420);
  grad.addColorStop(0, 'rgba(255,255,255,0.6)');
  grad.addColorStop(1, 'rgba(255,255,255,0)');
  g.fillStyle = grad;
  g.fillRect(0, 0, W, 420);
  grad = g.createLinearGradient(0, H - 330, 0, H);
  grad.addColorStop(0, 'rgba(255,255,255,0)');
  grad.addColorStop(1, 'rgba(255,255,255,0.65)');
  g.fillStyle = grad;
  g.fillRect(0, H - 330, W, 330);

  const right = W - 44;
  // the logo (top left): the shop's picture in a white square, else its name
  let titleMax = W - 88;
  if (logo) {
    g.save();
    g.shadowColor = 'rgba(0,0,0,0.18)';
    g.shadowBlur = 16;
    g.fillStyle = '#fff';
    pill(g, 36, 36, 188, 188, 36);
    g.fill();
    g.restore();
    const k = Math.min(160 / logo.width, 160 / logo.height);
    g.drawImage(logo, 36 + (188 - logo.width * k) / 2, 36 + (188 - logo.height * k) / 2, logo.width * k, logo.height * k);
    titleMax = right - 260;
  } else if (w.shop) {
    g.textAlign = 'center';
    fit(g, w.shop, 700, 32, 300);
    const sw = g.measureText(w.shop).width + 48;
    g.fillStyle = '#fff';
    pill(g, 36, 40, sw, 60, 30);
    g.fill();
    g.fillStyle = NAVY;
    g.fillText(w.shop, 36 + sw / 2, 71);
    titleMax = right - 36 - sw - 24;
  }

  // the title (top right, two lines at most)
  let y = 60;
  if (w.title.trim()) {
    const t = fitLines(g, w.title.trim(), 800, 92, titleMax, 2, 44);
    const lh = t.size * 1.22;
    g.textAlign = 'right';
    g.lineJoin = 'round';
    t.lines.forEach((line, k) => {
      const ly = y + lh / 2 + k * lh;
      g.save();
      g.shadowColor = 'rgba(0,0,0,0.18)';
      g.shadowBlur = 10;
      g.shadowOffsetY = 4;
      g.lineWidth = 16;
      g.strokeStyle = '#fff';
      g.strokeText(line, right, ly);
      g.restore();
      g.fillStyle = BLUE;
      g.fillText(line, right, ly);
    });
    y += t.lines.length * lh + 24;
  }

  // the price (under the title): the number, then « دج » on its left
  if (w.price != null && w.price > 0) {
    const n = String(Math.round(w.price));
    g.font = `800 96px ${FONT}`;
    const nw = g.measureText(n).width;
    g.font = `800 54px ${FONT}`;
    const cw = g.measureText(w.currency).width;
    const pw = Math.min(W - 88, nw + cw + 110);
    const ph = 136;
    redPill(g, right - pw, y, pw, ph);
    g.textAlign = 'right';
    g.font = `800 96px ${FONT}`;
    g.lineWidth = 8;
    g.strokeStyle = '#8E1414';
    g.strokeText(n, right - 44, y + ph / 2 + 4);
    g.fillStyle = YELLOW;
    g.fillText(n, right - 44, y + ph / 2 + 4);
    g.font = `800 54px ${FONT}`;
    g.fillStyle = '#fff';
    g.fillText(w.currency, right - 44 - nw - 18, y + ph / 2 + 6);
    y += ph + 30;
  }

  // the strengths (a column on the right, above the bottom row): the pub's only
  const feats = strengths ? w.strengths.map((s) => s.trim()).filter(Boolean).slice(0, 3) : [];
  // one line when it holds at a good size, else two; each pill as wide as its words (it hides less of the photo)
  const fw = 450;
  const rows = feats.map((f) => {
    const one = fitLines(g, f, 700, 36, fw - 112, 1, 30);
    return one.ok ? one : fitLines(g, f, 700, 36, fw - 112, 2, 22);
  });
  const widths = rows.map((r) => {
    g.font = `700 ${r.size}px ${FONT}`;
    return Math.min(fw, Math.max(...r.lines.map((l) => g.measureText(l).width)) + 136);
  });
  const heights = rows.map((r) => (r.lines.length > 1 ? 128 : 88));
  const bottomTop = H - 44 - 136;
  let fy = Math.max(y + 10, bottomTop - 28 - heights.reduce((a, h) => a + h + 18, 0));
  feats.forEach((_, k) => {
    const r = rows[k];
    const h = heights[k];
    g.save();
    g.shadowColor = 'rgba(0,0,0,0.16)';
    g.shadowBlur = 14;
    g.shadowOffsetY = 4;
    g.fillStyle = 'rgba(255,255,255,0.96)';
    pill(g, right - widths[k], fy, widths[k], h, h / 2);
    g.fill();
    g.restore();
    check(g, right - 50, fy + h / 2, 28);
    g.font = `700 ${r.size}px ${FONT}`;
    g.fillStyle = NAVY;
    g.textAlign = 'right';
    const lh = r.size * 1.25;
    r.lines.forEach((line, i) => g.fillText(line, right - 96, fy + h / 2 + (i - (r.lines.length - 1) / 2) * lh + 2));
    fy += h + 18;
  });

  // the bottom row: the age (left, always), the payment (middle), the button (right)
  const rowY = H - 44 - 136;
  const ctaW = 330;
  if (w.cta.trim()) {
    redPill(g, right - ctaW, rowY + 6, ctaW, 124);
    g.textAlign = 'right';
    g.fillStyle = '#fff';
    fit(g, w.cta.trim(), 800, 52, ctaW - 120, 30);
    g.fillText(w.cta.trim(), right - 42, rowY + 6 + 64);
    const tw = g.measureText(w.cta.trim()).width;
    cart(g, right - 42 - tw - 44, rowY + 6 + 60);
  }
  const ageW = 270;
  if (w.age.trim()) {
    const ax = 36;
    g.save();
    g.shadowColor = 'rgba(0,0,0,0.22)';
    g.shadowBlur = 16;
    g.shadowOffsetY = 6;
    g.fillStyle = NAVY;
    pill(g, ax, rowY, ageW, 136, 30);
    g.fill();
    g.restore();
    g.lineWidth = 6;
    g.strokeStyle = '#fff';
    pill(g, ax, rowY, ageW, 136, 30);
    g.stroke();
    const parts = w.age.includes(' إلى ') ? [w.age.slice(0, w.age.indexOf(' إلى ') + 5).trim(), w.age.slice(w.age.indexOf(' إلى ') + 5).trim()] : [w.age.trim()];
    g.textAlign = 'center';
    g.fillStyle = '#fff';
    const size = Math.min(...parts.map((p) => fit(g, p, 800, parts.length > 1 ? 46 : 50, ageW - 40, 26)));
    g.font = `800 ${size}px ${FONT}`;
    parts.forEach((p, i) => g.fillText(p, ax + ageW / 2, rowY + 68 + (i - (parts.length - 1) / 2) * size * 1.2 + 2));
  }
  if (w.cod.trim()) {
    const left = (w.age.trim() ? 36 + ageW : 36) + 18;
    const end = (w.cta.trim() ? right - ctaW : right) - 18;
    const cw = end - left;
    if (cw > 180) {
      g.save();
      g.shadowColor = 'rgba(0,0,0,0.14)';
      g.shadowBlur = 12;
      g.fillStyle = '#fff';
      pill(g, left, rowY + 22, cw, 92, 46);
      g.fill();
      g.restore();
      g.textAlign = 'right';
      g.fillStyle = NAVY;
      fit(g, w.cod.trim(), 700, 36, cw - 96, 22);
      const tw = g.measureText(w.cod.trim()).width;
      const tx = left + (cw + tw + 64) / 2;
      g.fillText(w.cod.trim(), tx, rowY + 22 + 47);
      banknote(g, tx - tw - 40, rowY + 22 + 46);
    }
  }
}

/** The preview's picture (no AI there): the variant's own photo (or the colours side by side), marked EXEMPLE across. */
export async function exampleBase(srcs: string[], label: string): Promise<string> {
  await picturesFont();
  const imgs = (await Promise.all(srcs.slice(0, 3).map((s) => loadImage(s).catch(() => null)))).filter((x): x is HTMLImageElement => !!x);
  const [c, g] = canvas(OUT_W, OUT_H);
  if (!imgs.length) {
    const grad = g.createLinearGradient(0, 0, 0, OUT_H);
    grad.addColorStop(0, '#EAF4FB');
    grad.addColorStop(0.62, '#FFF7EE');
    grad.addColorStop(0.62, '#E9D9C4');
    grad.addColorStop(1, '#D9C2A3');
    g.fillStyle = grad;
    g.fillRect(0, 0, OUT_W, OUT_H);
  } else {
    const sw = OUT_W / imgs.length;
    imgs.forEach((img, k) => {
      g.save();
      g.beginPath();
      g.rect(k * sw, 0, sw, OUT_H);
      g.clip();
      cover(g, img, sw, OUT_H, k * sw, 0);
      g.restore();
    });
  }
  // EXEMPLE across the middle: it is not what the AI makes
  g.save();
  g.translate(OUT_W / 2, OUT_H / 2);
  g.rotate(-0.32);
  g.textAlign = 'center';
  g.textBaseline = 'middle';
  g.font = `800 58px ${FONT}`;
  for (const dy of [-260, 0, 260]) {
    g.lineWidth = 6;
    g.strokeStyle = 'rgba(27,42,71,0.35)';
    g.strokeText(label, 0, dy);
    g.fillStyle = 'rgba(255,255,255,0.7)';
    g.fillText(label, 0, dy);
  }
  g.restore();
  return c.toDataURL('image/jpeg', 0.9);
}
