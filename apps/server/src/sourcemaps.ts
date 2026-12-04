/**
 * S-15e2: a browser error back to the real file and line.
 *
 * The site sends « Erreur : … — fn (/assets/index-AbCdEf1234.js:1:48213) » (web lib/watch.ts › firstLine): a place in the
 * minified file. The site's build also makes its source maps (deploy/web.Dockerfile, `WEB_PRIVATE_MAPS=1`), but they are
 * never sent to browsers: they sit outside the site's folder in the web box, and its Caddy hands them only to this server,
 * on a port of the boxes' own network (deploy/Caddyfile › :8079, not published by docker-compose). Here the place is
 * turned into « src/pages/Orders.tsx:120:7 » before the Doctor keeps the error.
 *
 * Plain code, no package: the « mappings » of a source map (Base64 VLQ, the source map v3 format) read as written.
 * Without WEB_MAPS_URL (local, CI, the demo) or when a map is missing (a browser still on an older version), the text
 * stays as it came.
 */

/** A source map as the build writes it (only what is read). */
export interface RawMap {
  version: number;
  sources: string[];
  sourceRoot?: string;
  mappings: string;
}

export interface Spot {
  source: string;
  /** 1-based, as editors and stacks count */
  line: number;
  column: number;
}

const B64 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
const B64_VALUE = new Map([...B64].map((c, i) => [c, i]));

/** Only a site file's own name (`/assets/<name>.js`): nothing else is ever asked from the web box. */
const FILE_RE = /^[A-Za-z0-9_-][A-Za-z0-9_.-]{0,120}\.js$/;
/** A place in a site file, as a stack line writes it (Chrome « (/assets/x.js:1:2) », Firefox « @/assets/x.js:1:2 »). */
const PLACE_RE = /\/assets\/([A-Za-z0-9_.-]{1,124}\.js):(\d{1,7}):(\d{1,9})/g;

/**
 * The original place of a generated one (line and column 1-based, as a browser's stack gives them), or null when the
 * map says nothing there. Throws on a map that is not one.
 */
export function lookup(map: RawMap, line: number, column: number): Spot | null {
  if (!map || map.version !== 3 || typeof map.mappings !== 'string' || !Array.isArray(map.sources)) throw new Error('not a source map');
  const wantLine = line - 1;
  const wantCol = column - 1;
  if (wantLine < 0 || wantCol < 0) return null;
  // every field but the generated column runs on from one line to the next: read from the start, keep the best
  let genLine = 0;
  let genCol = 0;
  let src = 0;
  let oLine = 0;
  let oCol = 0;
  let best: { src: number; line: number; col: number } | null = null;
  const m = map.mappings;
  let i = 0;
  const fields: number[] = [];
  while (i < m.length) {
    const c = m[i];
    if (c === ';') {
      if (genLine === wantLine) break;
      genLine++;
      genCol = 0;
      i++;
      continue;
    }
    if (c === ',') {
      i++;
      continue;
    }
    // one segment: 1, 4 or 5 VLQ numbers
    fields.length = 0;
    while (i < m.length && m[i] !== ',' && m[i] !== ';') {
      let value = 0;
      let shift = 0;
      for (;;) {
        const d = B64_VALUE.get(m[i++]);
        if (d === undefined) throw new Error('bad mappings');
        value += (d & 31) * 2 ** shift;
        if (!(d & 32)) break;
        shift += 5;
        if (shift > 30) throw new Error('bad mappings');
      }
      const half = Math.floor(value / 2);
      fields.push(value % 2 ? -half : half);
    }
    genCol += fields[0] ?? 0;
    if (fields.length >= 4) {
      src += fields[1];
      oLine += fields[2];
      oCol += fields[3];
    }
    if (genLine === wantLine && genCol <= wantCol) best = fields.length >= 4 ? { src, line: oLine, col: oCol } : null;
    else if (genLine > wantLine) break;
  }
  if (!best) return null;
  const name = map.sources[best.src];
  if (typeof name !== 'string') return null;
  return { source: cleanSource(name, map.sourceRoot), line: best.line + 1, column: best.col + 1 };
}

/** Where the site's maps sit in the repository when the build writes them (apps/web/dist/assets/<file>.map). */
const MAP_DIR = ['apps', 'web', 'dist', 'assets'];

/**
 * A map's source name as a path from the repository's root: « ../../src/pages/x.tsx » → « apps/web/src/pages/x.tsx »,
 * « ../../../../packages/shared/src/doctor.ts » → « packages/shared/src/doctor.ts »; a package from « node_modules/ ».
 * Never a full path of the build box.
 */
export function cleanSource(name: string, root?: string): string {
  let s = `${root && !/^\.?\/?$/.test(root) ? `${root.replace(/\/+$/, '')}/` : ''}${name}`.replace(/\\/g, '/');
  s = s.replace(/^[a-z][a-z0-9+.-]*:\/\/\/?/i, '');
  const nm = s.lastIndexOf('node_modules/');
  if (nm >= 0) return s.slice(nm, nm + 160);
  if (s.startsWith('/')) {
    // an absolute path: from the repository's own folders (the build box's /app is never shown)
    const at = s.search(/\/(?:apps|packages)\//);
    return (at >= 0 ? s.slice(at + 1) : (s.split('/').pop() ?? s)).slice(0, 160);
  }
  const out = [...MAP_DIR];
  for (const part of s.split('/')) {
    if (part === '..') out.pop();
    else if (part && part !== '.') out.push(part);
  }
  return out.join('/').slice(0, 160);
}

export type MapReader = (file: string) => Promise<RawMap | null>;

/**
 * Every « /assets/<file>.js:L:C » of a message (at most 3) turned into its original place; a place the maps do not know
 * stays as it was. Never throws.
 */
export async function mapPlaces(text: string, read: MapReader): Promise<string> {
  const found = [...text.matchAll(PLACE_RE)].slice(0, 3);
  if (!found.length) return text;
  const done = new Map<string, string>();
  for (const f of found) {
    const [whole, file, l, c] = f;
    if (done.has(whole) || !FILE_RE.test(file)) continue;
    try {
      const map = await read(file);
      const spot = map ? lookup(map, Number(l), Number(c)) : null;
      if (spot) done.set(whole, `${spot.source}:${spot.line}:${spot.column}`);
    } catch {
      // a map that cannot be read: the place stays as it came
    }
  }
  if (!done.size) return text;
  return text.replace(PLACE_RE, (whole) => done.get(whole) ?? whole);
}

/** Maps kept in memory (a few: one file per site version is asked again and again); a missing one remembered a while. */
const KEEP = 4;
const MISSING_MS = 10 * 60_000;
/** The web box did not answer at all (a timeout, a refused connection, e.g. during an update): asked again soon. */
const NO_ANSWER_MS = 30_000;
/** A map bigger than this is not read (the site's biggest is a few MB). */
const MAX_BYTES = 40 * 1024 * 1024;
const kept = new Map<string, RawMap>();
/** file → until when it is not asked again */
const missing = new Map<string, number>();

/** Reads `<WEB_MAPS_URL>/assets/<file>.map` from the web box (deploy/Caddyfile › :8079); null without the setting. */
export function webMapReader(base = process.env.WEB_MAPS_URL ?? '', fetcher: typeof fetch = fetch): MapReader {
  const root = base.replace(/\/+$/, '');
  return async (file) => {
    if (!root || !FILE_RE.test(file)) return null;
    const hit = kept.get(file);
    if (hit) {
      kept.delete(file);
      kept.set(file, hit);
      return hit;
    }
    const miss = missing.get(file);
    if (miss && Date.now() < miss) return null;
    let answered = false;
    try {
      const r = await fetcher(`${root}/assets/${file}.map`, { signal: AbortSignal.timeout(3000), redirect: 'error' });
      answered = true;
      const size = Number(r.headers.get('content-length') ?? 0);
      if (!r.ok || size > MAX_BYTES) throw new Error(`HTTP ${r.status}`);
      const body = await r.text();
      if (body.length > MAX_BYTES) throw new Error('too big');
      const map = JSON.parse(body) as RawMap;
      if (map?.version !== 3 || typeof map.mappings !== 'string' || !Array.isArray(map.sources)) throw new Error('not a map');
      kept.set(file, { version: 3, sources: map.sources, sourceRoot: map.sourceRoot, mappings: map.mappings });
      while (kept.size > KEEP) kept.delete(kept.keys().next().value as string);
      return kept.get(file)!;
    } catch {
      // a real answer (404, not a map, too big) is remembered 10 minutes; no answer at all (box down, timeout) 30 seconds
      missing.set(file, Date.now() + (answered ? MISSING_MS : NO_ANSWER_MS));
      if (missing.size > 200) for (const [k, t] of missing) if (Date.now() >= t) missing.delete(k);
      return null;
    }
  };
}

/** The server's own reader (api.ts › client-report). */
export const siteMaps: MapReader = (file) => webMapReader()(file);
