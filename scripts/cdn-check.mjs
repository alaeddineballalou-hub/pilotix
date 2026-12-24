// How much Cloudflare answers by itself on the live site (ledger S-02b, docs/cdn.md): a few public files read as any
// visitor does, twice each, and what Cloudflare says of each answer (its `cf-cache-status` header).
//
// It only reads, through the one reader of the security exam (scripts/security-real.mjs › readOnlyReader): GET only, no
// body, no cookie, no login, no key, redirects not followed, marked, only the site's own address, at most MAX_REQUESTS.
// No landing page is opened (a visit would be counted): a product photo or a planned post's video is measured only when
// its public address is given with --file, and the report says its kind, never its address (it names a shop).
//
//   node --experimental-strip-types scripts/cdn-check.mjs [--file <address of a photo or video>]… [--out <file>]
// When Cloudflare asks for a robot check, the file is « not measured »: never counted, never worked around. The two
// reads say whether a file CAN be kept near this machine; the share of all visitors' requests is in Cloudflare's own
// page (Caching › Overview), not here. A measure, not a guard: it never fails the run, and says when nothing was measured.
// Rollback: delete .github/workflows/cdn-check.yml.
import { writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const { readOnlyReader, scriptsOf } = await import(pathToFileURL(join(ROOT, 'scripts/security-real.mjs')).href);
const { EXAM_REAL_SITE } = await import(pathToFileURL(join(ROOT, 'packages/shared/src/security-exam.ts')).href);

export const MAX_REQUESTS = 20;
export const MAX_FILES = 3;

/** The files read: `kept` = what docs/cdn.md says Cloudflare does with it. */
export const FILES = [
  { kind: 'icon', path: '/favicon.ico', kept: true },
  { kind: "courier's picture", path: '/couriers/yalidine.webp', kept: true },
  { kind: "app's video", path: '/videos/installer-extension-whatsapp.mp4', kept: true },
  { kind: "wilaya's communes", path: '/api/lp/geo/16', kept: false },
  { kind: "shop's tab icon", path: '/api/lp/icon/1', kept: false },
];

const FROM_COPY = new Set(['HIT', 'STALE', 'UPDATING', 'REVALIDATED']);
const FETCHED = new Set(['MISS', 'EXPIRED']);
const NOT_KEPT = new Set(['DYNAMIC', 'BYPASS']);
/** Cloudflare's word for one answer: `copy` (its own copy), `fetched` (asked us, may keep it), `not kept`, or null (no word, or one not known here: not measured). */
export function meaning(status) {
  const s = String(status ?? '').trim().toUpperCase();
  return FROM_COPY.has(s) ? 'copy' : FETCHED.has(s) ? 'fetched' : NOT_KEPT.has(s) ? 'not kept' : null;
}

/** A --file address: a public photo or video door only, on the site itself; its kind, never its shop. */
export function fileOf(address, base) {
  if (!URL.canParse(address, base)) throw new Error('--file: not an address');
  const u = new URL(address, base);
  if (u.origin !== new URL(base).origin) throw new Error('--file: only an address of the site itself');
  if (u.search) throw new Error('--file: an address without « ? »');
  const m = u.pathname.match(/^\/api\/(?:s\/[a-z0-9-]{2,40}\/)?lp\/(hd|pp|img|pic|vid|dp|spyvid)\/[\w./-]+\.(webp|jpg|png|gif|mp4|mov)$/);
  if (!m) throw new Error('--file: only a photo or a video of a page (/api/lp/… or /api/s/<shop>/lp/…)');
  return { kind: `${m[1]} .${m[2]}`, path: u.pathname, kept: m[2] !== 'mov' };
}

/** Reads each file twice. Each: state `copy` | `fetched` | `not kept` | `unknown`, first (was the first read a copy). */
export async function measure({ base, files = [] }) {
  const site = String(base).replace(/\/+$/, '');
  if (files.length > MAX_FILES) throw new Error(`--file: ${MAX_FILES} at most`);
  const extra = files.map((f) => fileOf(f, site));
  const { read, log } = readOnlyReader({ base: site, httpBase: site, max: MAX_REQUESTS });
  const list = [...FILES];
  const out = [];
  try {
    const page = await read(site + '/');
    const scripts = page.status === 200 ? scriptsOf(page.body).slice(0, 1) : [];
    if (!scripts.length) throw new Error(`the app's page answered ${page.status} and names no script`);
    for (const path of scripts) list.unshift({ kind: "app's file", path, kept: true });
  } catch (e) {
    out.push({ kind: "app's file", kept: true, state: 'unknown', why: String(e?.message || e) });
  }
  for (const f of [...list, ...extra]) {
    const row = { kind: f.kind, kept: f.kept };
    try {
      const words = [];
      for (let i = 0; i < 2; i++) {
        const r = await read(site + f.path);
        if (r.status !== 200) throw new Error(`answered ${r.status}`);
        if (/text\/html/i.test(r.headers.get('content-type') || '')) throw new Error('answered a page, not the file');
        const word = r.headers.get('cf-cache-status');
        if (!meaning(word)) throw new Error(word ? 'a cf-cache-status not known here' : 'no cf-cache-status (not answered through Cloudflare)');
        words.push(word.trim().toUpperCase());
      }
      const seen = words.map(meaning);
      row.words = words;
      row.first = seen[0] === 'copy';
      row.state = seen.includes('copy') ? 'copy' : seen.includes('fetched') ? 'fetched' : 'not kept';
      row.asWritten = (row.state !== 'not kept') === f.kept;
    } catch (e) {
      row.state = 'unknown';
      // an error can name the address: a shop's file keeps only its kind
      row.why = String(e?.message || e).split(f.path).join(f.kind);
    }
    out.push(row);
  }
  return { files: out, requests: log.length };
}

/** The result in one line. */
export function summary({ files, requests }) {
  const measured = files.filter((f) => f.state !== 'unknown');
  if (!measured.length) return `nothing measured (${requests} reads): ${files[0]?.why ?? 'no file'}`;
  const keep = measured.filter((f) => f.kept);
  const n = (state) => keep.filter((f) => f.state === state).length;
  const others = measured.filter((f) => !f.kept);
  const differ = measured.filter((f) => !f.asWritten).map((f) => f.kind);
  return [
    `measured ${measured.length} of ${files.length} files`,
    keep.length && `to keep: ${n('copy')} of ${keep.length} from Cloudflare's copy (${keep.filter((f) => f.first).length} at the first read), ${n('fetched')} only fetched, ${n('not kept')} not kept`,
    others.length && `not to keep: ${others.filter((f) => f.state === 'not kept').length} of ${others.length} not kept`,
    differ.length ? `not as docs/cdn.md says: ${differ.join(', ')}` : 'those measured are as docs/cdn.md says',
    measured.length < files.length && `not measured: ${files.filter((f) => f.state === 'unknown').map((f) => `${f.kind} (${f.why})`).join(', ')}`,
  ].filter(Boolean).join('; ');
}

/** What a run prints. Anyone can read a run and its notice (the repository is public): kinds and counts only. */
export function lines(result, github = false) {
  const line = summary(result);
  return [
    ...result.files.map((f) => `${f.state === 'unknown' ? '?' : f.asWritten ? '✓' : '✗'} ${f.kind}: ${f.state === 'unknown' ? `not measured (${f.why})` : `${f.words.join(', then ')}${f.asWritten ? '' : ' (docs/cdn.md says otherwise)'}`}`),
    line,
    ...(github ? [`::notice title=Cloudflare cache (S-02b)::${line}`] : []),
  ];
}

async function main() {
  const args = process.argv.slice(2);
  const files = args.flatMap((a, i) => (a === '--file' ? [args[i + 1] ?? ''] : []));
  const o = args.indexOf('--out');
  const result = await measure({ base: EXAM_REAL_SITE.base, files });
  for (const l of lines(result, !!process.env.GITHUB_ACTIONS)) console.log(l);
  if (o >= 0 && args[o + 1]) writeFileSync(args[o + 1], JSON.stringify({ at: new Date().toISOString(), site: EXAM_REAL_SITE.base, summary: summary(result), ...result }, null, 2) + '\n');
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) await main();
