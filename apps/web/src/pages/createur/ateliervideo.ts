// Studio photo › Atelier, in the browser: Pilotix's words written on the 4-second video (the owner, 22 Dec 2026:
// « Arabic words on top », and « AI sound »). Higgsfield's video is played once into a 1080×1350 canvas, the words' clear
// layer (atelierimg.ts › atelierWordsLayer) laid on every frame, and recorded with its sound (MediaRecorder): an MP4 where
// the browser can (Chrome, Edge, Safari), else a WebM. It takes the video's own time (4 s). The sound goes to the file
// only: nothing is heard while it is recorded. In the preview (no Higgsfield) the « video » is the example picture coming
// slowly closer, without sound.
import { canvas, loadImage, OUT_H, OUT_W } from './studioimg';

/** Higgsfield's video (an object URL of its MP4), or the preview's example picture */
export type VideoSource = { video: string } | { still: string };
export interface BurntVideo {
  blob: Blob;
  mime: string;
  ext: 'mp4' | 'webm';
  /** false: the browser did not let the sound be recorded (the file has none) */
  sound: boolean;
}

const TYPES = [
  'video/mp4;codecs=avc1.640028,mp4a.40.2',
  'video/mp4;codecs=avc1.42E01E,mp4a.40.2',
  'video/mp4',
  'video/webm;codecs=vp9,opus',
  'video/webm;codecs=vp8,opus',
  'video/webm',
];

/** The best file this browser can record, or null (no MediaRecorder: an old browser). */
export function recordType(): string | null {
  if (typeof MediaRecorder === 'undefined' || typeof HTMLCanvasElement.prototype.captureStream !== 'function') return null;
  return TYPES.find((x) => MediaRecorder.isTypeSupported(x)) ?? null;
}

/** The still zooms in by this much over the 4 seconds (the preview's example) */
const ZOOM = 0.06;
const sleep = (ms: number) => new Promise((ok) => setTimeout(ok, ms));
const once = (el: HTMLMediaElement, ev: string) => new Promise<void>((ok, no) => {
  el.addEventListener(ev, () => ok(), { once: true });
  el.addEventListener('error', () => no(new Error('video')), { once: true });
});

/** A source drawn to fill the frame (cut, never stretched), `k` times bigger around its middle. */
function fill(g: CanvasRenderingContext2D, src: CanvasImageSource, sw: number, sh: number, k = 1) {
  if (!sw || !sh) return;
  const s = Math.max(OUT_W / sw, OUT_H / sh) * k;
  const w = OUT_W / s;
  const h = OUT_H / s;
  g.drawImage(src, (sw - w) / 2, (sh - h) / 2, w, h, 0, 0, OUT_W, OUT_H);
}

/**
 * The video with the words on it, as a file. `audio`: the page's AudioContext, made on the person's click (browsers
 * let it run only then); without it, or when the browser refuses, the file has no sound (`sound: false`).
 */
export async function burnWords(src: VideoSource, words: HTMLCanvasElement, seconds: number, audio: AudioContext | null): Promise<BurntVideo> {
  const type = recordType();
  if (!type) throw new Error('recorder');
  const [c, g] = canvas(OUT_W, OUT_H);
  g.fillStyle = '#fff';
  g.fillRect(0, 0, OUT_W, OUT_H);
  const stream = c.captureStream(30);
  let video: HTMLVideoElement | null = null;
  let still: HTMLImageElement | null = null;
  let sound = false;
  let unplug = () => undefined as void;
  if ('video' in src) {
    video = document.createElement('video');
    video.playsInline = true;
    video.preload = 'auto';
    video.src = src.video;
    await once(video, 'loadeddata');
    // its sound goes to the file, not to the speakers
    if (audio) {
      try {
        if (audio.state === 'suspended') await audio.resume();
        const node = audio.createMediaElementSource(video);
        const out = audio.createMediaStreamDestination();
        node.connect(out);
        for (const tr of out.stream.getAudioTracks()) stream.addTrack(tr);
        unplug = () => node.disconnect();
        sound = audio.state === 'running';
      } catch {
        sound = false;
      }
    }
  } else still = await loadImage(src.still);

  const t0 = performance.now();
  const draw = () => {
    if (video) fill(g, video, video.videoWidth, video.videoHeight);
    else if (still) fill(g, still, still.naturalWidth, still.naturalHeight, 1 + ZOOM * Math.min(1, (performance.now() - t0) / (seconds * 1000)));
    g.drawImage(words, 0, 0, OUT_W, OUT_H);
  };
  draw();
  const rec = new MediaRecorder(stream, { mimeType: type, videoBitsPerSecond: 8_000_000, audioBitsPerSecond: 128_000 });
  const parts: Blob[] = [];
  rec.ondataavailable = (e) => {
    if (e.data.size) parts.push(e.data);
  };
  const stopped = new Promise<void>((ok) => {
    rec.onstop = () => ok();
  });
  let live = true;
  const tick = () => {
    if (!live) return;
    draw();
    requestAnimationFrame(tick);
  };
  rec.start(250);
  requestAnimationFrame(tick);
  if (video) {
    video.currentTime = 0;
    try {
      await video.play();
    } catch {
      // the browser wants a click for a video with sound: recorded without it
      video.muted = true;
      sound = false;
      await video.play();
    }
    await Promise.race([once(video, 'ended').catch(() => undefined), sleep(seconds * 1000 + 2500)]);
  } else await sleep(seconds * 1000);
  draw();
  live = false;
  rec.stop();
  await stopped;
  video?.pause();
  unplug();
  for (const tr of stream.getTracks()) tr.stop();
  const mime = type.split(';')[0];
  return { blob: new Blob(parts, { type: mime }), mime, ext: mime === 'video/mp4' ? 'mp4' : 'webm', sound };
}

/** Higgsfield's MP4 (base64, from the server) as a playable address in this page. */
export function videoUrl(base64: string, mime: string): string {
  const bin = atob(base64);
  const bytes = new Uint8Array(bin.length);
  for (let k = 0; k < bin.length; k++) bytes[k] = bin.charCodeAt(k);
  return URL.createObjectURL(new Blob([bytes], { type: mime || 'video/mp4' }));
}
