// The server's doors open without a login (`@Public()` in apps/server: api.ts, mcp.ts, platform.ts), read from the
// server's own files (ledger P1-04, 14 Dec 2026). `docs/public-routes.md` is written from here and
// `test/publicroutes.test.ts` fails when the two differ, or when a `@Public()` door has no line in PUBLIC_DOORS: a new
// door without a login always shows in that file's diff, with what it reads or writes, its key and its limit.
// Nothing here decides anything: it only reads (and the descriptions below are written by hand from each handler).
import { DOOR_RATE_LIMITS, doorRateKind, LANDING_PHONE_RATE_LIMITS, LANDING_RATE_LIMITS, type RateLimit } from '@pilotix/shared';
import { PUBLIC_DOORS, type PublicDoor } from './publicdoors';

export { PUBLIC_DOORS, type PublicDoor };

/** The server files that hold `@Public()` doors, and the prefix their controller adds (after the global `/api`). */
export const PUBLIC_FILES: readonly { file: string; prefix: string }[] = [
  { file: 'apps/server/src/api.ts', prefix: '' },
  { file: 'apps/server/src/mcp.ts', prefix: '' },
  { file: 'apps/server/src/platform.ts', prefix: 'platform/' },
];

/**
 * The calls that count or stop requests, as they are written in a handler (apps/server: `limits.ts`, `ratelimit.ts`,
 * `robot.ts`, `turnstile.ts`). Only the handler's own body is read: a limit inside a helper it calls is
 * in the hand-written « Limit » column.
 */
export const LIMIT_CALLS: readonly string[] = [
  'checkLogin',
  'failedLogin',
  'overLanding',
  'overLandingPhone',
  'overRate',
  'overUser',
  'robotGate',
  'syncTurnstile',
];

export interface ScannedDoor {
  file: string;
  /** 1-based line of the route decorator */
  line: number;
  method: 'GET' | 'POST' | 'PUT' | 'DELETE' | 'PATCH' | 'ALL';
  /** the paths, as the router serves them under /api */
  paths: string[];
  handler: string;
  /** LIMIT_CALLS written in the handler's own body */
  limits: string[];
  /** the counted door every request of it goes through first (`@pilotix/shared › doorRateKind`, S-04c), or null */
  door: ReturnType<typeof doorRateKind>;
}

const ROUTE_RE = /^\s*@(Get|Post|Put|Delete|Patch|All)\((.*)\)\s*$/;
const METHOD_RE = /^\s*(?:async\s+)?([A-Za-z_$][\w$]*)\s*\(/;

/** Every `@Public()` door of one server file's text. */
export function scanPublicDoors(file: string, text: string, prefix = ''): ScannedDoor[] {
  const lines = text.replace(/\r\n/g, '\n').split('\n');
  const out: ScannedDoor[] = [];
  for (let i = 0; i < lines.length; i++) {
    if (!/^\s*@Public\(\)\s*$/.test(lines[i])) continue;
    // the decorators that follow, then the method itself
    let j = i + 1;
    const routes: { method: ScannedDoor['method']; paths: string[]; line: number }[] = [];
    for (; j < lines.length && /^\s*@/.test(lines[j]); j++) {
      const m = lines[j].match(ROUTE_RE);
      if (!m) continue;
      const raw = [...m[2].matchAll(/'([^']*)'/g)].map((x) => x[1]);
      routes.push({ method: m[1].toUpperCase() as ScannedDoor['method'], paths: (raw.length ? raw : ['']).map((p) => `/api/${prefix}${p}`.replace(/\/$/, '')), line: j + 1 });
    }
    const sig = lines[j]?.match(METHOD_RE);
    if (!routes.length || !sig) throw new Error(`${file}:${i + 1}: @Public() without a route and a method after it`);
    // the body: up to the closing brace at the method's own indentation
    const indent = lines[j].match(/^\s*/)![0];
    let k = j;
    while (k < lines.length && !(k > j && lines[k] === `${indent}}`) && !(k === j && /\{\s*\}\s*$/.test(lines[k]))) k++;
    const body = lines.slice(j, k + 1).join('\n');
    const limits = LIMIT_CALLS.filter((c) => new RegExp(`\\b${c}\\(`).test(body));
    for (const r of routes) {
      const kinds = [...new Set(r.paths.map(doorRateKind))];
      if (kinds.length > 1) throw new Error(`${file}:${r.line}: its paths are different counted doors (${kinds.join(', ')})`);
      out.push({ file, line: r.line, method: r.method, paths: r.paths, handler: sig[1], limits, door: kinds[0] });
    }
    i = j;
  }
  return out;
}

/** Every mark that opens a door without a login, however it is written (`@Public` in any shape, or its metadata). */
export const looseMarks = (text: string) => (text.match(/@Public\b|SetMetadata\(\s*PUBLIC\b/g) ?? []).length;

/** The register's key of a door: `<file> <METHOD> <handler>`. */
export const doorKey = (d: Pick<ScannedDoor, 'file' | 'method' | 'handler'>) => `${d.file.replace(/^apps\/server\/src\//, '')} ${d.method} ${d.handler}`;

/** Every `@Public()` door of the server, from the files' texts (read by the caller). */
export function scanAllDoors(read: (file: string) => string): ScannedDoor[] {
  return PUBLIC_FILES.flatMap(({ file, prefix }) => scanPublicDoors(file, read(file), prefix));
}

const per = (l: RateLimit) => `${l.max} / ${Math.round(l.windowMs / 60_000)} min`;
const DOOR_TEXT: Record<NonNullable<ScannedDoor['door']>, string> = {
  page: `page: ${per(DOOR_RATE_LIMITS.page)} per address`,
  picture: `picture: ${per(DOOR_RATE_LIMITS.picture)} per address`,
  webhook: `webhook: ${per(DOOR_RATE_LIMITS.webhook)} per webhook and sender, ${per(DOOR_RATE_LIMITS.webhookSender)} per sender`,
};

const cell = (s: string) => s.replace(/\|/g, '\\|').replace(/\n/g, ' ');

/** `docs/public-routes.md`, as the code says today. */
export function publicRoutesMarkdown(doors: ScannedDoor[]): string {
  const byFile = (f: string) => doors.filter((d) => d.file === f).length;
  const strength = (s: string) => doors.filter((d) => (PUBLIC_DOORS[doorKey(d)]?.strength ?? '?') === s).length;
  const gaps = doors.filter((d) => PUBLIC_DOORS[doorKey(d)]?.gap);
  const head = [
    '# Public doors — the routes open without a login',
    '',
    '> Written from the code (`packages/core/src/publicroutes.ts` reads every `@Public()` of `apps/server/src/api.ts`,',
    '> `mcp.ts` and `platform.ts`; the descriptions are in `packages/core/src/publicdoors.ts`, one per handler).',
    '> `packages/core/src/test/publicroutes.test.ts` fails when this file differs from the code, or when a `@Public()` door',
    '> has no description: a new door without a login always shows here. To write it again: `UPDATE_PUBLIC_ROUTES=1 npm test`.',
    '> Ledger P1-04 (14 Dec 2026). A gap found here is its own change with a test (ledger rows P1-04a…).',
    '',
    `**${doors.length} doors** (a route decorator under \`@Public()\`; one door may answer on two paths, e.g. \`/api/lp/…\` and`,
    `\`/api/s/<shop>/lp/…\`): ${PUBLIC_FILES.map(({ file }) => `\`${file.replace(/^apps\/server\/src\//, '')}\` ${byFile(file)}`).join(', ')}.`,
    '',
    '## Keys',
    '',
    'What lets a request through, since no login does (each door\'s own key is in its row).',
    '',
    '| Strength | Meaning | Doors |',
    '|---|---|--:|',
    `| strong | a secret of about 96 bits or more, made by the server or the outside service, signed or compared in constant time | ${strength('strong')} |`,
    `| medium | a shorter secret, or one a person types (a password, a code sent to them) | ${strength('medium')} |`,
    `| open | nothing secret: anyone may call it (a page, a picture, a form, a fixed answer) | ${strength('open')} |`,
    '',
    '## Gaps found',
    '',
    gaps.length
      ? gaps.map((d) => `- \`${d.method} ${d.paths[0]}\` (\`${doorKey(d)}\`): ${PUBLIC_DOORS[doorKey(d)]!.gap}`).join('\n')
      : '- none',
    '',
    '## Limits',
    '',
    'Counted per address = per IPv6 /64 block (`net.ts › ipNet`). Three kinds:',
    '',
    '- **Door limit** (S-04c, `apps/server/src/ratelimit.ts › guardPublicDoors`, before the body is read; 429 above it):',
    '  every request of a page, picture or webhook route, read here from the route by `@pilotix/shared › doorRateKind`.',
    `  ${Object.values(DOOR_TEXT).join(' · ')}.`,
    '- **Landing limits** (`ratelimit.ts › overLanding`, `overLandingPhone`; above them the same answer, nothing done):',
    `  ${Object.entries(LANDING_RATE_LIMITS).map(([k, l]) => `${k} ${per(l)}`).join(' · ')} per address; order ${per(LANDING_PHONE_RATE_LIMITS.order)} per phone and shop.`,
    '- **Login limits** (`limits.ts › checkLogin`, 15 min, shared in Redis): « N calls » = every call counts; « N failures » =',
    '  only wrong tries count; « N tries » = every try counts until it succeeds (login).',
    '',
    '## Every door',
    '',
    '« Own limit » is the handler\'s own, helpers included; « Limit calls » is read from its body (`' + LIMIT_CALLS.join('`, `') + '`).',
    '',
    '| Door | Handler | Reads / writes | Key (strength) | Door limit | Own limit | Limit calls |',
    '|---|---|---|---|---|---|---|',
  ];
  const rows = doors.map((d) => {
    const p = PUBLIC_DOORS[doorKey(d)];
    return `| \`${d.method} ${d.paths.join('` `')}\` | \`${d.file.replace(/^apps\/server\/src\//, '')}\` \`${d.handler}\` | ${cell(p?.does ?? '?')} | ${cell(p ? `${p.key} (${p.strength})` : '?')} | ${d.door ?? '—'} | ${cell(p?.limit ?? '?')} | ${d.limits.length ? d.limits.map((x) => `\`${x}\``).join(' ') : '—'} |`;
  });
  return [...head, ...rows, ''].join('\n');
}
