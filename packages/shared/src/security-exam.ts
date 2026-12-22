// Security exam (ledger P1-03b, ROADMAP Phase 1 item 10): the exam's points and the server's doors, in one place.
//
// A plain list, no AI. Each point says what is checked, the value expected, where it is (or will be) checked and which
// part of P1-03 builds that check. A change made on purpose updates its point here in the same commit (fix 3 of P1-03).
//
// The doors (fix 5): every HTTP route of the server (`apps/server/src/api.ts`, `mcp.ts`, `platform.ts`) with the guard
// that stands in front of it. `core/src/test/securityexam.test.ts` reads the routes from the code: a new route missing
// here, a route gone but still here, or a route made public (or no longer public) without this list saying so, fails
// the build. The shop actions behind `POST /api/rpc/:name` are one door; each of them is in `docs/access-matrix.md`,
// pinned by its own test.
import type { DoctorItem, DoctorLine } from './doctor';

/** The part of P1-03 (or the earlier task) that builds the check of a point. */
export type ExamPart = 'P1-02a' | 'P1-02b' | 'P1-02c' | 'P1-03a' | 'P1-03b' | 'P1-03c' | 'P1-03d' | 'P1-03d2' | 'P1-03e' | 'phase1';

export interface ExamPoint {
  /** what the point is about, in a few words */
  subject: string;
  /** what the check does */
  check: string;
  /** the value or the answer the check expects */
  expected: string;
  /** files that hold the rule or its check today (each must exist: the exam's test reads them) */
  where: readonly string[];
  /** the part that builds (or built) the automatic check */
  part: ExamPart;
  /** true once the automatic check exists and runs in the build or at night */
  built: boolean;
}

/** The security headers every page of the app carries (deploy/Caddyfile, the app's own site block). */
export const EXAM_HEADERS = {
  'Strict-Transport-Security': 'max-age=31536000; includeSubDomains',
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'strict-origin-when-cross-origin',
  'X-Frame-Options': 'DENY',
} as const;

/** Files that must never be served: each answers « not found » (P1-03e reads them on the real site, GET only). */
export const EXAM_HIDDEN_FILES = ['/.env', '/.git/config', '/backup.sql'] as const;

/**
 * The build's quick checks (ledger P1-03c, fix 1 of P1-03): plain reads of a few files, seconds, no install, no server,
 * no network; none for a change that touches only docs (`docs/…` or a `.md` file). Run by `scripts/security-quick.mjs`
 * (CI job « Security exam (quick checks) »). Each says the exam points it guards in the code; the night exam (P1-03d)
 * and the real site's checks (P1-03e) still check the same points on a running copy.
 */
export const EXAM_QUICK_CHECKS = {
  'raw-html': {
    what: 'The web app writes raw HTML only in the reviewed places (EXAM_RAW_HTML), as many times as listed.',
    points: ['text-not-script'],
  },
  headers: {
    what: "The app's site block of deploy/Caddyfile carries EXAM_HEADERS and a Content-Security-Policy with EXAM_CSP_REQUIRED and no script source of EXAM_CSP_SCRIPT_REFUSED.",
    points: ['https', 'header-csp', 'header-nosniff', 'header-frame', 'header-referrer'],
  },
  'hidden-files': {
    what: "No settings, key, database or source map file in the site's own files (apps/web/public); the web build makes source maps only hidden (never sent to browsers).",
    points: ['hidden-env', 'hidden-git', 'hidden-backup', 'hidden-sourcemaps'],
  },
} as const;

/** The paths of a change that never need the quick checks (docs only): the change runs none when every path matches. */
export const EXAM_DOCS_ONLY = [/^docs\//, /\.md$/i] as const;

/**
 * The shapes of raw HTML written into a page of the web app (point « text-not-script »): text put in a page this way is
 * read as HTML, so a customer's text in it could run a script. Read in every `.ts`, `.tsx`, `.js`, `.jsx`, `.mjs` file of
 * `apps/web/src`, comments included (a regex read: a guard against ordinary edits, not a deliberate disguise).
 */
export const RAW_HTML_SHAPES = {
  'react-raw-html': { re: /dangerouslySetInnerHTML/, label: 'dangerouslySetInnerHTML' },
  'inner-html': { re: /\.(?:inner|outer)HTML\s*\+?=(?!=)/, label: '.innerHTML / .outerHTML =' },
  'insert-html': { re: /insertAdjacentHTML/, label: 'insertAdjacentHTML' },
  'document-write': { re: /\b(?:document|doc)\??\.write(?:ln)?\s*\(/, label: 'document.write' },
  'src-doc': { re: /\bsrc[dD]oc\s*=/, label: 'srcdoc / srcDoc =' },
  fragment: { re: /createContextualFragment/, label: 'createContextualFragment' },
  'code-from-text': { re: /(?<![\w$.])(?:(?:window|globalThis|self)\.)?eval\s*\(|\bnew\s+Function\s*\(/, label: 'eval / new Function' },
} as const;

/**
 * The reviewed places of the web app that write raw HTML (point « text-not-script »): the file, how many times it does
 * (any shape of RAW_HTML_SHAPES), and why no customer's text runs there. A new place, or one more in a listed file, fails
 * the build until it is reviewed and listed here in the same commit; a place gone is taken off the list.
 */
export const EXAM_RAW_HTML: Record<string, { count: number; why: string }> = {
  'apps/web/src/lib/files.ts': { count: 2, why: 'printHtml: the print page in its own frame or window; its title escaped (escapeHtml), its callers escape their text' },
  'apps/web/src/pages/landing/Preview.tsx': { count: 1, why: 'the demo only (no server): a landing page in a sandboxed frame (scripts, no same-origin), never the app' },
  'apps/web/src/pages/orders/OrderForm.tsx': { count: 1, why: "the section icons, SVG written in this file (IC)" },
  'apps/web/src/pages/platform/learn/LearnBench.tsx': { count: 1, why: "the bench drawing, the app's own files (art-ltr / art-rtl)" },
  'apps/web/src/pages/pos/Settings.tsx': { count: 1, why: "the ticket's preview (ticket.ts › ticketHtml: the shop's words escaped)" },
  'apps/web/src/ui/edgeScroll.ts': { count: 1, why: 'a fixed arrow icon written in this file' },
  'apps/web/src/ui/kit.tsx': { count: 1, why: "Icon: the app's own icons (lucide's and EXTRA, written in the code)" },
};

/** What the app's Content-Security-Policy (deploy/Caddyfile) must say (points « header-csp » and « text-not-script »). */
export const EXAM_CSP_REQUIRED = ["object-src 'none'", "frame-ancestors 'none'"] as const;
/** What its script-src (and script-src-elem / script-src-attr) must never allow: a script written in a page, code made
 *  from text, or scripts from any site (a bare `*`, any https: or http: address, data:, blob:). */
export const EXAM_CSP_SCRIPT_REFUSED = ["'unsafe-inline'", "'unsafe-eval'", '*', 'https:', 'http:', 'data:', 'blob:'] as const;

/** Files of the site's own folder (apps/web/public, copied as they are) that must never be there: a settings, database,
 *  copy or source map file (the key files of `secret-scan.ts › isSecretFile` too). */
export const EXAM_NEVER_PUBLIC = [/(^|\/)\.env(\.|$)/i, /(^|\/)\.git(\/|$)/, /\.sql(\.gz)?$/i, /\.map$/i, /\.(bak|dump|sqlite3?|db)$/i] as const;

export const EXAM_POINTS = {
  'login-lockout': {
    subject: 'Login lockout',
    check: 'Wrong passwords are counted per account and address; above the limit the login is refused for 15 minutes, on every copy of the server (Redis).',
    expected: 'refused after the limit, counted again after an update',
    where: ['apps/server/src/limits.ts', 'scripts/ratelimit-test.mjs', 'scripts/robot-test.mjs'],
    part: 'P1-03d',
    built: true,
  },
  'password-storage': {
    subject: 'Password storage',
    check: 'Passwords are kept as bcrypt hashes, never readable.',
    expected: 'bcrypt, cost 12',
    where: ['packages/core/src/modules/users.ts', 'scripts/security-night.mjs'],
    part: 'P1-03d',
    built: true,
  },
  'keys-server-only': {
    subject: 'Keys only on the server',
    check: 'No secret reaches the web site, the Chrome extension or the phone app; a downloaded copy carries only the trap alarm’s fake keys.',
    expected: 'no key shape in the built files',
    where: ['packages/shared/src/trap.ts', 'scripts/trap-test.mjs', 'scripts/security-night.mjs'],
    part: 'P1-03d',
    built: true,
  },
  'shop-isolation': {
    subject: 'Each shop sees only its own rows',
    check: 'A session of shop A asking for an id of shop B is refused (row level security, every action that takes an id).',
    expected: 'refused',
    where: ['packages/core/src/accessmatrix.ts', 'docs/access-matrix.md'],
    part: 'phase1',
    built: false,
  },
  https: {
    subject: 'HTTPS only',
    check: 'Plain HTTP is sent to HTTPS and the browser is told to keep HTTPS (HSTS).',
    expected: `Strict-Transport-Security: ${EXAM_HEADERS['Strict-Transport-Security']}`,
    where: ['deploy/Caddyfile'],
    part: 'P1-03e',
    built: true,
  },
  'text-not-script': {
    subject: 'User text shown as text',
    check: 'Text typed by customers and staff is shown as text: no script of theirs runs (no raw HTML but the reviewed places).',
    expected: 'raw HTML only in the reviewed places (EXAM_RAW_HTML)',
    where: ['apps/web/src', 'scripts/security-quick.mjs'],
    part: 'P1-03c',
    built: true,
  },
  'admin-doors': {
    subject: 'Admin doors',
    check: 'The platform’s doors need a staff session with its second step; the administrator-only shop actions are refused to other roles.',
    expected: 'refused without a staff session; matrix unchanged',
    where: ['apps/server/src/platform.ts', 'docs/access-matrix.md', 'scripts/security-night.mjs'],
    part: 'P1-03d',
    built: true,
  },
  'env-vars': {
    subject: 'Environment variables',
    check: 'In production the server refuses to start with a missing, short or example secret.',
    expected: 'start refused',
    where: ['apps/server/src/config.ts', 'scripts/security-night.mjs'],
    part: 'P1-03d',
    built: true,
  },
  cors: {
    subject: 'Allowed domains (CORS)',
    check: 'Only the configured addresses may call the API from a browser with a login.',
    expected: 'another origin gets no Access-Control-Allow-Origin',
    where: ['apps/server/src/main.ts', 'apps/server/src/config.ts', 'scripts/security-night.mjs'],
    part: 'P1-03d',
    built: true,
  },
  'header-csp': {
    subject: 'Security header: Content-Security-Policy',
    check: 'The app’s pages carry a Content-Security-Policy that refuses other sites’ scripts and framing.',
    expected: "present, with object-src 'none' and frame-ancestors 'none'",
    where: ['deploy/Caddyfile'],
    part: 'P1-03e',
    built: true,
  },
  'header-nosniff': {
    subject: 'Security header: X-Content-Type-Options',
    check: 'The browser never guesses a file’s type.',
    expected: EXAM_HEADERS['X-Content-Type-Options'],
    where: ['deploy/Caddyfile'],
    part: 'P1-03e',
    built: true,
  },
  'header-frame': {
    subject: 'Security header: X-Frame-Options',
    check: 'The app cannot be shown inside another site’s frame.',
    expected: EXAM_HEADERS['X-Frame-Options'],
    where: ['deploy/Caddyfile'],
    part: 'P1-03e',
    built: true,
  },
  'header-referrer': {
    subject: 'Security header: Referrer-Policy',
    check: 'Another site never receives the app’s full addresses.',
    expected: EXAM_HEADERS['Referrer-Policy'],
    where: ['deploy/Caddyfile'],
    part: 'P1-03e',
    built: true,
  },
  csrf: {
    subject: 'Forged forms (CSRF)',
    check: 'A login travels in the Authorization header, never in a cookie the browser sends by itself, so another site cannot act in a person’s name.',
    expected: 'no action accepted on a cookie alone',
    where: ['apps/server/src/api.ts', 'scripts/security-night.mjs'],
    part: 'P1-03d',
    built: true,
  },
  'upload-type-size': {
    subject: 'Upload type and size',
    check: 'Each door that takes a file has its list of types and its size limit (EXAM_UPLOADS); everything else keeps the server’s 5 MB.',
    expected: 'the types and limits of apps/server/src/main.ts = EXAM_UPLOADS',
    where: ['apps/server/src/main.ts', 'packages/shared/src/security-exam.ts'],
    part: 'P1-03b',
    built: true,
  },
  'debug-off': {
    subject: 'Debug off',
    check: 'An error answers a short message, never a stack trace or the server’s files.',
    expected: 'no stack trace in an answer',
    where: ['apps/server/src/main.ts', 'scripts/security-night.mjs'],
    part: 'P1-03d',
    built: true,
  },
  'server-prices': {
    subject: 'Prices checked on the server',
    check: 'A landing page order’s total is computed by the server from the product and the delivery grid; a price sent by the browser is not used.',
    expected: 'the server’s total',
    where: ['apps/server/src/api.ts', 'packages/core/src/modules/landing.ts', 'packages/core/src/test/landing-serverprice.test.ts'],
    part: 'P1-03d2',
    built: true,
  },
  'packages-guard': {
    subject: 'Packages: checked before they come in',
    check: 'A new or upgraded package is checked (name, age, downloads, install script) by the build.',
    expected: 'a doubtful package fails the build',
    where: ['scripts/package-guard.mjs'],
    part: 'P1-02a',
    built: true,
  },
  'packages-age': {
    subject: 'Packages: no version younger than 7 days',
    check: '.npmrc, the workflows and Dependabot keep the same 7 days.',
    expected: '7 days',
    where: ['scripts/release-age-check.mjs', '.npmrc'],
    part: 'P1-02b',
    built: true,
  },
  'packages-scripts': {
    subject: 'Packages: installs run no script and see no secret',
    check: 'Every install gives --ignore-scripts, then only the allowed rebuilds; no secret in an install step.',
    expected: 'only the allowed packages rebuild',
    where: ['scripts/install-scripts-check.mjs'],
    part: 'P1-02c',
    built: true,
  },
  'hidden-env': {
    subject: 'Exposed files: /.env',
    check: 'The server’s settings file is never served.',
    expected: 'not found',
    where: ['deploy/Caddyfile'],
    part: 'P1-03e',
    built: true,
  },
  'hidden-git': {
    subject: 'Exposed files: /.git/config',
    check: 'The Git folder is never served.',
    expected: 'not found',
    where: ['deploy/Caddyfile'],
    part: 'P1-03e',
    built: true,
  },
  'hidden-backup': {
    subject: 'Exposed files: /backup.sql',
    check: 'No database copy is served.',
    expected: 'not found',
    where: ['deploy/Caddyfile'],
    part: 'P1-03e',
    built: true,
  },
  'hidden-sourcemaps': {
    subject: 'Exposed files: source maps',
    check: 'The site’s source maps stay on the server (read by the Doctor only), never served.',
    expected: 'not found',
    where: ['apps/server/src/sourcemaps.ts', 'deploy/Caddyfile'],
    part: 'P1-03e',
    built: true,
  },
  'git-history': {
    subject: 'Git history',
    check: 'A change that carries a real key fails the build; the whole history was scanned once.',
    expected: 'no key',
    where: ['packages/shared/src/secret-scan.ts', 'scripts/secret-scan.mjs', 'scripts/secret-scan-test.mjs'],
    part: 'P1-03a',
    built: true,
  },
  'key-replacement': {
    subject: 'Key replacement steps',
    check: 'The steps to replace a leaked key are written for the owner.',
    expected: 'written',
    where: ['docs/security-exam.md'],
    part: 'P1-03a',
    built: true,
  },
  doors: {
    subject: 'Every door has its check',
    check: 'Every route of the server is in EXAM_DOORS with its guard; a new, removed or newly public route without this list fails the build.',
    expected: 'the routes in the code = the list',
    where: ['packages/shared/src/security-exam.ts', 'packages/core/src/test/securityexam.test.ts'],
    part: 'P1-03b',
    built: true,
  },
} as const satisfies Record<string, ExamPoint>;

export type ExamPointId = keyof typeof EXAM_POINTS;

/**
 * The night exam (ledger P1-03d, fixes 1 and 7 of P1-03): run once a night by `scripts/security-night.mjs`
 * (workflow « Security exam (night) », `.github/workflows/security-night.yml`) on a local test copy with the synthetic
 * demo shop, the real `deploy/Caddyfile` in front of it. Never on pilotix.online (that is P1-03e), never a real key.
 */
export const EXAM_NIGHT_CHECKS = {
  headers: {
    what: 'A page through Caddy carries EXAM_HEADERS with their exact values and a Content-Security-Policy with EXAM_CSP_REQUIRED and no script source of EXAM_CSP_SCRIPT_REFUSED.',
    points: ['https', 'header-csp', 'header-nosniff', 'header-frame', 'header-referrer'],
  },
  'hidden-files': {
    what: 'Through Caddy, EXAM_HIDDEN_FILES and a source map answer « not found », or the app page itself (the same page as « / »): never the file, never anything else.',
    points: ['hidden-env', 'hidden-git', 'hidden-backup', 'hidden-sourcemaps'],
  },
  cors: {
    what: 'A preflight from another site gets no Access-Control-Allow-Origin; one from an allowed address gets it (the check is not empty).',
    points: ['cors'],
  },
  csrf: {
    what: 'A shop action sent with the login in a cookie only is refused (401); the same login in the Authorization header works.',
    points: ['csrf'],
  },
  'admin-doors': {
    what: "The platform's actions are refused without a session and with a shop administrator's session (401 / 403).",
    points: ['admin-doors'],
  },
  'debug-off': {
    what: 'A broken request body, an unknown action and a wrong login answer a short message: no stack trace, no file of the server.',
    points: ['debug-off'],
  },
  'env-vars': {
    what: 'The built server, started in production with a missing, short or example JWT_SECRET or no DATABASE_URL, stops before it listens.',
    points: ['env-vars'],
  },
  'password-storage': {
    what: "Every password_hash of the test copy's database is a bcrypt hash of cost 12 or more.",
    points: ['password-storage'],
  },
  'keys-server-only': {
    what: "The built web app (apps/web/dist) carries no key shape of secret-scan.ts › SECRET_SHAPES (built one-line files read in pieces).",
    points: ['keys-server-only'],
  },
} as const satisfies Record<string, { what: string; points: readonly ExamPointId[] }>;

/**
 * The real site's checks (ledger P1-03e, fix 4 of P1-03): once a night (workflow « Security exam (real site) »,
 * `.github/workflows/security-real.yml`), `scripts/security-real.mjs` reads pilotix.online with plain GET requests only
 * (never a login, never a form, never a cookie or a key, no body), each marked by `marker` and `userAgent`, at most
 * `maxRequests` in all, only the paths below (and the app's own script files named by its page). Its own test
 * (`scripts/security-real-test.mjs`) proves on a made-up site that it only reads.
 */
export const EXAM_REAL_SITE = {
  base: 'https://pilotix.online',
  marker: { name: 'X-Pilotix-Exam', value: 'night-read-only' },
  userAgent: 'PilotixSecurityExam/1 (read-only GET, ledger P1-03e)',
  maxRequests: 20,
  /** pages of the app whose headers are read */
  pages: ['/', '/orders', '/conditions'],
  /** source maps that must never be served, besides the one of each script the app's page names */
  maps: ['/assets/index.js.map', '/sw.js.map'],
  /** how many of the page's own script files are read (each: the file, then its « .map ») */
  scripts: 3,
} as const;

export const EXAM_REAL_CHECKS = {
  https: {
    what: 'http://pilotix.online/ answers a redirect to the same address in https:// (and the pages carry Strict-Transport-Security, read by « headers »).',
    points: ['https'],
  },
  headers: {
    what: "The app's pages (EXAM_REAL_SITE.pages) carry EXAM_HEADERS with their exact values and a Content-Security-Policy with EXAM_CSP_REQUIRED and no script source of EXAM_CSP_SCRIPT_REFUSED.",
    points: ['https', 'header-csp', 'header-nosniff', 'header-frame', 'header-referrer'],
  },
  'hidden-files': {
    what: "EXAM_HIDDEN_FILES answer « not found » or the app page itself (the same scripts as « / »): never the file, never anything else.",
    points: ['hidden-env', 'hidden-git', 'hidden-backup'],
  },
  'hidden-sourcemaps': {
    what: "No source map is served (EXAM_REAL_SITE.maps and the « .map » of each script the app's page names) and no script points browsers to one (no sourceMappingURL).",
    points: ['hidden-sourcemaps'],
  },
} as const satisfies Record<string, { what: string; points: readonly ExamPointId[] }>;

/** A result read from Pilotix CI (`.github/workflows/build.yml` on main): a job, or one step of it. */
export interface ExamScore {
  /** the job's name, as build.yml writes it */
  job: string;
  /** one step's name, as build.yml writes it (no step: the whole job) */
  step?: string;
}

/**
 * The scoreboard (fix 7 of P1-03): points that Phase 1's own tests already check are never tested again at night. The
 * night exam reads their latest result on main (the newest run of build.yml where every listed job / step ran: a
 * skipped step, as the quick checks on a docs-only change, counts for nothing). A renamed job or step fails the night
 * exam's own test (`scripts/security-night-test.mjs`): change it here in the same commit.
 */
export const EXAM_SCOREBOARD = {
  'login-lockout': [
    { job: 'Server (PostgreSQL 16 + end-to-end test)', step: "Landing pages' rate limits shared by every server copy in Redis, kept across a restart (S-04a)" },
    { job: 'Server (PostgreSQL 16 + end-to-end test)', step: "End-to-end test of Cloudflare's robot check after a few wrong passwords (a second server on port 3040)" },
  ],
  'text-not-script': [{ job: 'Security exam (quick checks)', step: 'Quick checks (raw HTML, security headers, files never served)' }],
  'upload-type-size': [{ job: 'Core rules (tests on PostgreSQL in-process)' }],
  doors: [{ job: 'Core rules (tests on PostgreSQL in-process)' }],
  'server-prices': [{ job: 'Core rules (tests on PostgreSQL in-process)' }],
  'packages-guard': [{ job: 'Package guard (new packages and versions)', step: "The guard's own test (a made-up registry)" }],
  'packages-age': [{ job: 'Package guard (new packages and versions)', step: 'Release age (7 days) in step' }],
  'packages-scripts': [{ job: 'Package guard (new packages and versions)', step: 'Install scripts and secrets' }],
  'git-history': [
    { job: 'Secret scan (no key in the code)', step: "The scan's own test (planted fake keys fail it)" },
    { job: 'Secret scan (no key in the code)', step: 'No key in the files or the new commits' },
  ],
} as const satisfies Partial<Record<ExamPointId, readonly ExamScore[]>>;

/** What stands in front of a door, and the exam point that covers it. */
export const DOOR_GUARDS = {
  /** a shop login (`AuthGuard`); then the action's roles and rights (`docs/access-matrix.md`) */
  session: { public: false, point: 'shop-isolation', what: 'a shop session, then its roles and rights' },
  /** a platform staff session (`PlatformGuard`, second step at login) */
  platform: { public: false, point: 'admin-doors', what: 'a platform staff session' },
  /** login, sign-up, reset and their codes: failures counted (`limits.ts`), 64 KB body */
  login: { public: true, point: 'login-lockout', what: 'failures counted and limited per address and account' },
  /** a public page or file that only reads: `DOOR_RATE_LIMITS.page` / `.picture` per address */
  page: { public: true, point: 'doors', what: 'reads only; rate limit per address' },
  /** a landing page's or website's form: `LANDING_RATE_LIMITS` per address (and per phone for an order), 64 KB body */
  form: { public: true, point: 'server-prices', what: 'rate limit per address (and phone); the server computes the price' },
  /** a webhook: `DOOR_RATE_LIMITS.webhook` per key and sender, 1 MB body; the sender's key or signature checked in it */
  webhook: { public: true, point: 'doors', what: "the sender's key or signature; rate limit per key and sender" },
  /** a long random code or a signed ticket in the address or the body, made by Pilotix for one use or one person */
  token: { public: true, point: 'doors', what: 'a random code or signed ticket made by Pilotix' },
  /** the AI assistants' link (OAuth 2: its own bearer token, read in `mcp.ts`), 256 KB body */
  mcp: { public: true, point: 'doors', what: "the assistant's own OAuth token" },
  /** a file sent as it is: its type list and size limit in `EXAM_UPLOADS` */
  upload: { public: true, point: 'upload-type-size', what: 'its types and size limit (EXAM_UPLOADS)' },
} as const satisfies Record<string, { public: boolean; point: ExamPointId; what: string }>;

export type DoorGuard = keyof typeof DOOR_GUARDS;

/**
 * Every route of the server, `<METHOD> <first path>` as written on the route (one route can answer on two paths, e.g.
 * `lp/:slug` and `s/:shop/lp/:slug`: the second one is listed in `paths` when there is one), and its guard.
 */
export const EXAM_DOORS: Record<string, { guard: DoorGuard; paths?: readonly string[] }> = {
  // apps/server/src/api.ts
  'GET /api/reorder/:id/:token': { guard: 'token', paths: ['/api/s/:shop/reorder/:id/:token'] },
  'POST /api/reorder/:id/:token': { guard: 'token', paths: ['/api/s/:shop/reorder/:id/:token'] },
  'GET /api/r/:code': { guard: 'token', paths: ['/api/s/:shop/r/:code'] },
  'POST /api/r/:code': { guard: 'token', paths: ['/api/s/:shop/r/:code'] },
  'GET /api/domain/r/:code': { guard: 'token' },
  'POST /api/domain/r/:code': { guard: 'token' },
  'GET /api/health': { guard: 'page' },
  'POST /api/auth/app-nonce': { guard: 'page' },
  'POST /api/auth/phone': { guard: 'login' },
  'POST /api/auth/login': { guard: 'login' },
  'POST /api/auth/social': { guard: 'login' },
  'POST /api/auth/twostep': { guard: 'login' },
  'GET /api/auth/twostep/state': { guard: 'session' },
  'GET /api/auth/twostep/of': { guard: 'session' },
  'POST /api/auth/twostep/start': { guard: 'session' },
  'POST /api/auth/twostep/confirm': { guard: 'session' },
  'POST /api/auth/twostep/codes': { guard: 'session' },
  'POST /api/auth/twostep/off': { guard: 'session' },
  'POST /api/auth/twostep/reset': { guard: 'session' },
  'POST /api/auth/pick': { guard: 'login' },
  'POST /api/auth/switch': { guard: 'session' },
  'GET /api/door': { guard: 'page' },
  'POST /api/auth/door/ticket': { guard: 'session' },
  'POST /api/auth/door': { guard: 'login' },
  'GET /api/auth/stores': { guard: 'session' },
  'POST /api/shop/domain/get': { guard: 'session' },
  'POST /api/shop/domain': { guard: 'session' },
  'POST /api/client-report': { guard: 'session' },
  'POST /api/shop/domain/check': { guard: 'session' },
  'GET /api/domain-check': { guard: 'page' },
  'GET /api/domain-echo': { guard: 'page' },
  'GET /api/domain': { guard: 'page', paths: ['/api/domain/:page'] },
  'GET /api/domain/*': { guard: 'page' },
  'GET /api/s/:store/llms.txt': { guard: 'page' },
  'GET /api/auth/forgot': { guard: 'login' },
  'POST /api/auth/logout': { guard: 'login' },
  'POST /api/auth/forgot': { guard: 'login' },
  'GET /api/auth/link/:token': { guard: 'token' },
  'POST /api/auth/reset': { guard: 'login' },
  'POST /api/auth/verify': { guard: 'login' },
  'POST /api/auth/verify/send': { guard: 'session' },
  'POST /api/auth/verify/send/ticket': { guard: 'login' },
  'GET /api/auth/signup': { guard: 'login' },
  'GET /api/auth/store-name': { guard: 'login' },
  'POST /api/auth/signup': { guard: 'login' },
  'POST /api/auth/phone-check': { guard: 'login' },
  'POST /api/auth/signup/code': { guard: 'login' },
  'POST /api/auth/signup/confirm': { guard: 'login' },
  'POST /api/auth/add-store': { guard: 'session' },
  'POST /api/auth/add-store/ticket': { guard: 'login' },
  'POST /api/auth/delete-store': { guard: 'session' },
  'GET /api/support': { guard: 'session' },
  'GET /api/support/:id': { guard: 'session' },
  'POST /api/support': { guard: 'session' },
  'POST /api/support/:id': { guard: 'session' },
  'GET /api/legal': { guard: 'page' },
  'GET /api/app': { guard: 'page' },
  'GET /api/pro': { guard: 'page' },
  'GET /api/pro/:code': { guard: 'page' },
  // a planned post's video, in pieces: a shop session (marketer) and the bytes themselves (EXAM_UPLOADS)
  'PUT /api/cm/video/:id/:key': { guard: 'session' },
  'POST /api/rpc/:name': { guard: 'session' },
  'POST /api/hooks/orders/:channel': { guard: 'webhook', paths: ['/api/s/:shop/hooks/orders/:channel'] },
  'GET /api/s/:store/:slug': { guard: 'page' },
  'GET /api/lp/preview-host': { guard: 'page' },
  'GET /api/lp/:slug': { guard: 'page', paths: ['/api/s/:shop/lp/:slug'] },
  'GET /api/landing-ready': { guard: 'page' },
  'GET /api/llms.txt': { guard: 'page' },
  'GET /api/pages-robots.txt': { guard: 'page' },
  'GET /api/lp/geo/:wilaya': { guard: 'page', paths: ['/api/s/:shop/lp/geo/:wilaya'] },
  'GET /api/lp/hd/:id/:file': { guard: 'page', paths: ['/api/s/:shop/lp/hd/:id/:file'] },
  'GET /api/lp/pp/:id/:file': { guard: 'page', paths: ['/api/s/:shop/lp/pp/:id/:file'] },
  'GET /api/lp/icon/:v': { guard: 'page', paths: ['/api/s/:shop/lp/icon/:v'] },
  'GET /api/lp/img/:id/:file': { guard: 'page', paths: ['/api/s/:shop/lp/img/:id/:file'] },
  'GET /api/lp/vid/:id/:file': { guard: 'page', paths: ['/api/s/:shop/lp/vid/:id/:file'] },
  'GET /api/lp/spyvid/:file': { guard: 'page', paths: ['/api/s/:shop/lp/spyvid/:file'] },
  'GET /api/lp/pic/:id/:file': { guard: 'page', paths: ['/api/s/:shop/lp/pic/:id/:file'] },
  'GET /api/lp/dp/:id/:file': { guard: 'page', paths: ['/api/s/:shop/lp/dp/:id/:file'] },
  'GET /api/lp/ph/:id/:key': { guard: 'page', paths: ['/api/s/:shop/lp/ph/:id/:key'] },
  'POST /api/lp/:slug/order': { guard: 'form', paths: ['/api/s/:shop/lp/:slug/order'] },
  'POST /api/site/book': { guard: 'form', paths: ['/api/s/:shop/site/book'] },
  'POST /api/lp/:slug/code': { guard: 'form', paths: ['/api/s/:shop/lp/:slug/code'] },
  'POST /api/lp/:slug/optin': { guard: 'form', paths: ['/api/s/:shop/lp/:slug/optin'] },
  'POST /api/lp/:slug/lead': { guard: 'form', paths: ['/api/s/:shop/lp/:slug/lead'] },
  'POST /api/lp/:slug/seen': { guard: 'form', paths: ['/api/s/:shop/lp/:slug/seen'] },
  'POST /api/push/ack/:code': { guard: 'form', paths: ['/api/s/:shop/push/ack/:code'] },
  'GET /api/hooks/courier/:companyId': { guard: 'webhook', paths: ['/api/s/:shop/hooks/courier/:companyId'] },
  'POST /api/hooks/courier/:companyId': { guard: 'webhook', paths: ['/api/s/:shop/hooks/courier/:companyId'] },
  'GET /api/hooks/meta': { guard: 'webhook', paths: ['/api/s/:shop/hooks/meta'] },
  'POST /api/hooks/meta': { guard: 'webhook', paths: ['/api/s/:shop/hooks/meta'] },
  'GET /api/oauth/meta/callback': { guard: 'token' },
  'GET /api/oauth/tiktok/callback': { guard: 'token' },
  'POST /api/oauth/confirm': { guard: 'login' },
  'GET /api/hooks/meta-app': { guard: 'webhook' },
  'POST /api/hooks/meta-app': { guard: 'webhook' },
  'POST /api/hooks/meta-deletion': { guard: 'webhook' },
  'GET /api/hooks/meta-deletion/:code': { guard: 'token' },
  'POST /api/hooks/sms': { guard: 'webhook', paths: ['/api/s/:shop/hooks/sms'] },
  'POST /api/hooks/tiktok': { guard: 'webhook', paths: ['/api/s/:shop/hooks/tiktok'] },
  'POST /api/hooks/cron': { guard: 'webhook', paths: ['/api/s/:shop/hooks/cron'] },
  // apps/server/src/mcp.ts
  'GET /api/mcp/resource': { guard: 'page' },
  'GET /api/mcp/server': { guard: 'page' },
  'POST /api/mcp/register': { guard: 'mcp' },
  'GET /api/mcp/authorize': { guard: 'mcp' },
  'POST /api/mcp/token': { guard: 'mcp' },
  'POST /api/mcp': { guard: 'mcp' },
  'GET /api/mcp': { guard: 'mcp' },
  'DELETE /api/mcp': { guard: 'mcp' },
  'POST /api/mcp/upload/:ticket': { guard: 'upload' },
  'POST /api/mcp/ask': { guard: 'session' },
  'POST /api/mcp/answer': { guard: 'session' },
  'POST /api/mcp/links': { guard: 'session' },
  'POST /api/mcp/cut': { guard: 'session' },
  'POST /api/mcp/write': { guard: 'session' },
  'POST /api/mcp/log': { guard: 'session' },
  // apps/server/src/platform.ts
  'POST /api/platform/auth/login': { guard: 'login' },
  'POST /api/platform/auth/totp': { guard: 'login' },
  'POST /api/platform/auth/code': { guard: 'login' },
  'POST /api/platform/rpc/:name': { guard: 'platform' },
  'POST /api/platform/doctor': { guard: 'platform' },
  'POST /api/platform/doctor/watch': { guard: 'platform' },
  'POST /api/platform/doctor/dismiss': { guard: 'platform' },
  'POST /api/platform/turnstile/:action': { guard: 'platform' },
  'POST /api/platform/otp/:action': { guard: 'platform' },
  'POST /api/platform/backup/:action': { guard: 'platform' },
  'POST /api/platform/couriers/test': { guard: 'platform' },
  'POST /api/platform/couriers/check': { guard: 'platform' },
  'POST /api/platform/couriers/checkAll': { guard: 'platform' },
  'POST /api/platform/couriers/watch': { guard: 'platform' },
  'GET /api/platform/health': { guard: 'platform' },
  'POST /api/platform/open/:id': { guard: 'platform' },
};

/**
 * The doors whose body is a file sent as it is (not JSON): its types (the server's content-type parsers) and its size
 * limit in bytes (the route's body limit, `apps/server/src/main.ts`). The test reads both from main.ts.
 */
export const EXAM_UPLOADS = {
  /** a planned post's video, in pieces of 8 MB (CM AI agent › Planner) */
  'PUT /api/cm/video/:id/:key': { types: ['application/octet-stream'], maxBytes: 9 * 1024 * 1024 },
  /** a photo an AI assistant sends for a product (`mcp.ts › photo`): 15 MB at most and a little room */
  'POST /api/mcp/upload/:ticket': { types: ['image/jpeg', 'image/png', 'image/webp'], maxBytes: 16 * 1024 * 1024 },
} as const satisfies Record<string, { types: readonly string[]; maxBytes: number }>;

/** The size limit of any other request body (`apps/server/src/main.ts`, FastifyAdapter `bodyLimit`). */
export const EXAM_DEFAULT_BODY_LIMIT = 5 * 1024 * 1024;

// ------------------------------------------------------------------------------------ the score in Doctor (P1-03f)

/**
 * Where the night's reports are kept (ledger P1-03f, fixes 2 and 3 of P1-03): after each run, the job « Keep the
 * report » of `security-night.yml` / `security-real.yml` adds the run's report to its file on the data-only branch
 * `branch` (`scripts/security-keep.mjs`; never `main`, no code there), the last `keep` nights each. The server's Doctor
 * reads both files (`apps/server/src/securityexam.ts`, at most once every `readEveryMs`) and shows the score.
 */
export const EXAM_KEEP = {
  branch: 'security-exam',
  files: { night: 'night.json', real: 'real.json' },
  /** nights kept in each file */
  keep: 14,
  /** a report older than this: the exam did not run last night (yellow, never an alert by itself) */
  staleMs: 36 * 3600_000,
  /** two reports at most this far apart are two nights in a row */
  inARowMs: 48 * 3600_000,
  /** two nightly (scheduled) reports less than this apart are one night (never two in the same day) */
  sameNightMs: 16 * 3600_000,
  /** a report dated later than now by more than this is not believed (dropped) */
  futureMs: 3600_000,
  /** the server reads the files again at most this often */
  readEveryMs: 30 * 60_000,
} as const;

/** The states a point can have in a kept report (security-night.mjs / security-real.mjs). */
export const EXAM_STATES = ['pass', 'fail', 'unknown', 'later', 'not-read'] as const;
export type ExamState = (typeof EXAM_STATES)[number];

/** One night's report as kept on the branch: only known points and states (whatever the run wrote). */
export interface ExamNight {
  at: string;
  sha: string | null;
  /** false: the run ended without a report (it broke before the end) */
  ran: boolean;
  /** true: the nightly run of the schedule (one a night: only these count as nights); false: a run started by hand,
   *  which can only clear a point (the newest report decides what is red now), never add a night */
  scheduled: boolean;
  points: Partial<Record<ExamPointId, ExamState>>;
}

/**
 * A run's report (the JSON security-night.mjs or security-real.mjs wrote; null: none) → what is kept. Anything not a
 * known point or state is dropped, so no report can add text to Doctor. The time and commit are never the report's own
 * (it comes from a run that installed packages): the keep job gives the run's start time and commit from GitHub.
 */
export function examKeepOf(report: unknown, at: string, sha: string | null, scheduled = true): ExamNight {
  const sha1 = typeof sha === 'string' && /^[0-9a-f]{7,40}$/.test(sha) ? sha : null;
  const when = Number.isFinite(Date.parse(at)) ? new Date(Date.parse(at)).toISOString() : new Date(0).toISOString();
  const r = report && typeof report === 'object' ? (report as { points?: unknown }) : null;
  if (!r || !r.points || typeof r.points !== 'object') return { at: when, sha: sha1, ran: false, scheduled, points: {} };
  const points: ExamNight['points'] = {};
  for (const [id, p] of Object.entries(r.points as Record<string, unknown>)) {
    if (!Object.prototype.hasOwnProperty.call(EXAM_POINTS, id)) continue;
    // a run's report: { state, detail }; a kept file: the state alone
    const s = typeof p === 'string' ? p : p && typeof p === 'object' ? (p as { state?: unknown }).state : undefined;
    points[id as ExamPointId] = (EXAM_STATES as readonly unknown[]).includes(s) ? (s as ExamState) : 'unknown';
  }
  return { at: when, sha: sha1, ran: true, scheduled, points };
}

/** A kept file as read (from the branch, or from GitHub by the server): entries checked one by one, unreadable ones
 *  dropped, newest first, the last EXAM_KEEP.keep nights. */
export function examKeepClean(kept: unknown, now = Date.now()): ExamNight[] {
  const old = Array.isArray(kept) ? kept : [];
  const dateOk = (at: string) => Number.isFinite(Date.parse(at)) && Date.parse(at) <= now + EXAM_KEEP.futureMs;
  return old
    .filter((n): n is { at: string; sha?: unknown; ran?: unknown } => !!n && typeof n === 'object' && typeof (n as { at?: unknown }).at === 'string' && dateOk((n as { at: string }).at))
    .map((n) => examKeepOf(n.ran === false ? null : n, n.at, typeof n.sha === 'string' ? n.sha : null, (n as { scheduled?: unknown }).scheduled !== false))
    .sort((a, b) => Date.parse(b.at) - Date.parse(a.at))
    .slice(0, EXAM_KEEP.keep);
}

/** The kept file after a new night. */
export function examKeepAdd(kept: unknown, night: ExamNight, now = Date.now()): ExamNight[] {
  return examKeepClean([night, ...(Array.isArray(kept) ? kept : [])], now);
}

const isRed = (s: ExamState | undefined) => s === 'fail' || s === 'unknown';

export interface ExamVerdict {
  /** no report read yet (the branch or the files do not exist, GitHub did not answer) */
  none: boolean;
  /** the newest night report is older than EXAM_KEEP.staleMs, or that run broke before its report */
  stale: boolean;
  /** points that pass on the newest night report and are not red on the newest real-site report */
  passed: number;
  total: number;
  /** red now (the newest night or real-site report), each with how many reports in a row and where */
  red: { point: ExamPointId; nights: number; real: boolean; failReal: boolean; inARow: number }[];
  /** the alert (P0-07): a point red 2 nights in a row (either exam), or failed on the real site */
  alert: boolean;
  lastNight: string | null;
  lastReal: string | null;
}

/**
 * How many nights in a row `point` is red, newest first. Only the nightly (scheduled) runs count as nights, one per
 * day (two less than EXAM_KEEP.sameNightMs apart are one: the newer decides), and two nights more than
 * EXAM_KEEP.inARowMs apart are not « in a row »; a night that broke before its report stops the row. A run started by
 * hand never adds a night: when it is the newest report and the point is green there, the row is 0.
 */
function redInARow(list: ExamNight[], point: ExamPointId): number {
  const newest = list[0];
  if (newest && newest.ran && !isRed(newest.points[point])) return 0;
  let n = 0;
  let anchor: number | null = null;
  for (const x of list) {
    if (!x.scheduled) continue;
    const at = Date.parse(x.at);
    if (anchor !== null && anchor - at < EXAM_KEEP.sameNightMs) continue;
    if (anchor !== null && anchor - at > EXAM_KEEP.inARowMs) break;
    if (!x.ran || !isRed(x.points[point])) break;
    n++;
    anchor = at;
  }
  return n;
}

/**
 * The verdict Doctor shows (fixes 2 and 3 of P1-03), from the kept files (newest first; null: not read). « Red » is a
 * point that failed or could not be proven (unknown). The alert only when a point is red on 2 nights in a row (the
 * night exam, or the real site's checks), or failed on the real site (at once). A real site that only showed
 * Cloudflare's robot check (unknown) one night is yellow.
 */
export function examVerdict(night: ExamNight[] | null, real: ExamNight[] | null, now = Date.now()): ExamVerdict {
  const total = Object.keys(EXAM_POINTS).length;
  const ok = (x: ExamNight) => Number.isFinite(Date.parse(x.at)) && Date.parse(x.at) <= now + EXAM_KEEP.futureMs;
  const n = (night ?? []).filter(ok).sort((a, b) => Date.parse(b.at) - Date.parse(a.at));
  const r = (real ?? []).filter(ok).sort((a, b) => Date.parse(b.at) - Date.parse(a.at));
  const fresh = (x: ExamNight | undefined) => !!x && now - Date.parse(x.at) <= EXAM_KEEP.staleMs;
  const n0 = fresh(n[0]) && n[0].ran ? n[0] : null;
  const r0 = fresh(r[0]) && r[0].ran ? r[0] : null;
  const red: ExamVerdict['red'] = [];
  let passed = 0;
  for (const id of Object.keys(EXAM_POINTS) as ExamPointId[]) {
    const sn = n0?.points[id];
    const sr = r0?.points[id];
    if (sn === 'pass' && !isRed(sr)) passed++;
    if (!isRed(sn) && !isRed(sr)) continue;
    const nights = Math.max(n0 ? redInARow(n, id) : 0, r0 ? redInARow(r, id) : 0);
    // red now on a run started by hand only: shown as 1, never an alert by itself
    red.push({ point: id, nights: Math.max(1, nights), real: isRed(sr), failReal: sr === 'fail', inARow: nights });
  }
  return {
    none: !n.length && !r.length,
    stale: !n0,
    passed,
    total,
    red,
    alert: red.some((x) => x.failReal || x.inARow >= 2),
    lastNight: n[0]?.at ?? null,
    lastReal: r[0]?.at ?? null,
  };
}

/**
 * The Doctor's « securityExam » line: « N of 27 known checks passed — not a guarantee ». Red (an e-mail and WhatsApp
 * through P0-07) only when examVerdict says alert; yellow for a point red one night, or no report last night; never a
 * guarantee when green.
 */
export function examDoctorItem(v: ExamVerdict): DoctorItem {
  const list: DoctorLine[] = v.red
    .slice()
    .sort((a, b) => Number(b.failReal) - Number(a.failReal) || b.nights - a.nights)
    .slice(0, 10)
    .map((x) => ({ label: `${EXAM_POINTS[x.point].subject}${x.real ? ' · pilotix.online' : ''}${x.failReal ? ' ✗' : ''}`, n: x.nights, unit: 'n' }));
  const params = { passed: v.passed, total: v.total, red: v.red.length, night: v.lastNight ?? '', real: v.lastReal ?? '' };
  if (v.none) return { id: 'securityExamNone', level: 'info', area: 'server' };
  if (v.alert) return { id: 'securityExam', level: 'bad', area: 'server', params, list };
  if (v.stale) return { id: 'securityExamStale', level: 'warn', area: 'server', params, ...(list.length ? { list } : {}) };
  return { id: 'securityExam', level: v.red.length ? 'warn' : 'ok', area: 'server', params, ...(list.length ? { list } : {}) };
}
