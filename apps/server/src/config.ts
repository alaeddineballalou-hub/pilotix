import { DB_POOLS, poolsFor, processRole, readOldLoginKey, secondCopy } from '@pilotix/core';
// server-only (node:crypto): at its own path, never through the package's index (integrity.ts)
import { integrityMode } from '@pilotix/core/dist/appintegrity';
import { resolve } from 'path';
const prod = process.env.NODE_ENV === 'production';

function need(name: string, devDefault?: string): string {
  const v = process.env[name] ?? (prod ? undefined : devDefault);
  if (!v) throw new Error(`Missing environment variable ${name}`);
  return v;
}

/**
 * The secrets written in clear in `.github/workflows/build.yml` (the CI's own server): public, so never accepted in
 * production (issues L4, ledger P1-07a). `scripts/security-night-test.mjs` checks this list against build.yml.
 */
export const CI_ONLY_SECRETS = {
  JWT_SECRET: ['ci-only-secret-0123456789abcdefghijklmnop'],
  DATA_KEY: ['Y2ktb25seS1kYXRhLWtleS0wMTIzNDU2Nzg5YWJjZGU='],
};

/** DATA_KEY's 32 bytes, read as `secretbox.ts › dataKey` reads it (64 hex characters, else base64). */
function keyBytes(raw: string): string {
  const s = raw.trim();
  return (/^[0-9a-f]{64}$/i.test(s) ? Buffer.from(s, 'hex') : Buffer.from(s, 'base64')).toString('hex');
}

// the CI's DATA_KEY, also written another way (hex), would seal the shops' saved secrets with a public key
if (prod && process.env.DATA_KEY?.trim() && CI_ONLY_SECRETS.DATA_KEY.some((k) => keyBytes(k) === keyBytes(process.env.DATA_KEY!))) {
  throw new Error('DATA_KEY is the CI value written in build.yml: set the random key of deploy/.env');
}

/** The proxies Pilotix's own installation has: Caddy on the same machine or in Docker's private network. */
export const PRIVATE_PROXIES = 'loopback,linklocal,uniquelocal';

/** Values anyone can read in the code: never a key in production. */
const publicKey = (s: string) => /change-me|dev-only|example/i.test(s) || CI_ONLY_SECRETS.JWT_SECRET.includes(s.trim());

/** S-01: this process's database connections, fewer each when a second copy of the website runs (core dbpools.ts) */
const pools = poolsFor(processRole(process.env.PROCESS_ROLE), secondCopy(process.env.SECOND_COPY));

export const config = {
  port: Number(process.env.PORT || 3000),
  databaseUrl: need('DATABASE_URL', 'postgres://pilotix:pilotix_dev_only@localhost:5432/pilotix'),
  dbPoolMax: Number(process.env.DB_POOL_MAX || pools.team),
  /**
   * connections kept for the customers (landing pages, their orders): busy screens never make a customer wait for them
   * (0: none). R-08a: 20 (was 6, the first thing to break at 1 000 people at once, docs/load.md); both pools on every
   * server copy stay under PostgreSQL's max_connections (core dbpools.ts › copiesThatFit)
   */
  dbPublicPoolMax: Math.max(0, Number(process.env.DB_PUBLIC_POOL_MAX ?? pools.customers)),
  /** R-08a: a customer's page waits at most this long for one of those connections, then answers « réessayez » (0: no limit, the default: docs/load.md) */
  dbPublicWaitMs: Math.max(0, Number(process.env.DB_PUBLIC_WAIT_MS ?? DB_POOLS.customersWaitMs) || 0),
  /**
   * A database connection keeps notes on every shop schema it has opened (~1.5 MB each, never forgotten while it lives):
   * with many shops it grows until PostgreSQL runs out of memory. So a connection is closed after this many queries or
   * seconds, and a fresh one (small again) takes its place.
   */
  dbConnMaxUses: Number(process.env.DB_CONN_MAX_USES || 1000),
  dbConnMaxSeconds: Number(process.env.DB_CONN_MAX_SECONDS || 300),
  /** Background jobs: how many shops one job works on at the same time. */
  jobShopsParallel: Math.max(1, Number(process.env.JOB_SHOPS_PARALLEL || 4)),
  /** Background jobs skip a sleeping shop: nobody used the app and no order came in for this many days. */
  jobSleepDays: Math.max(1, Number(process.env.JOB_SLEEP_DAYS || 21)),
  redisUrl: process.env.REDIS_URL || '',
  /**
   * S-11a: what this process runs (@pilotix/core › processrole.ts): `all` (unset, the default: the website and the jobs,
   * as before), `web` (the website only) or `worker` (the background jobs only, no HTTP port; needs REDIS_URL).
   */
  processRole: processRole(process.env.PROCESS_ROLE),
  /**
   * S-11e2, read by the worker only: what the server's box runs (SERVER_ROLE, deploy/docker-compose.yml). `all`: it runs the
   * jobs itself, so the worker rests (never the jobs twice).
   */
  serverRole: processRole(process.env.SERVER_ROLE || 'web'),
  /** S-11e2: the worker starts once this address answers: the server has then done the database steps (empty: at once) */
  workerWaitsFor: (process.env.WORKER_WAITS_FOR || '').trim(),
  /** S-01, the second copy of the website only: the same wait (the first copy does the database steps) */
  waitsForSite: (process.env.WAITS_FOR_SITE || '').trim(),
  jwtSecret: (() => {
    const s = need('JWT_SECRET', 'dev-only-secret-change-me-0123456789abcdef');
    if (prod && s.length < 32) throw new Error('JWT_SECRET must be at least 32 characters');
    // the example / development values are public: anyone could sign an admin token with them
    if (prod && /change-me|dev-only|example/i.test(s)) throw new Error('JWT_SECRET is still the example value: set a long random secret');
    if (prod && CI_ONLY_SECRETS.JWT_SECRET.includes(s.trim())) throw new Error('JWT_SECRET is the CI value written in build.yml: set a long random secret');
    return s;
  })(),
  /**
   * R-11a: during a planned change of JWT_SECRET, the old key still reads the logins it signed, until its end date
   * (core loginkeys.ts; never after a leak). Both lines empty, the default: one key, as before.
   */
  oldLoginKey: readOldLoginKey(process.env.JWT_SECRET_OLD, process.env.JWT_SECRET_OLD_UNTIL, process.env.JWT_SECRET ?? '', Date.now(), publicKey),
  /** '12h', '7d', or seconds */
  jwtExpires: (process.env.JWT_EXPIRES || '12h') as `${number}${'s' | 'm' | 'h' | 'd'}` | number,
  corsOrigins: (process.env.CORS_ORIGINS || 'http://localhost:5173,capacitor://localhost,https://localhost')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean),
  /**
   * Proxies in front of the server whose X-Forwarded-For is trusted (the client address used by the login limit).
   * Default none: without a proxy, anyone could write that header and dodge the limit. Behind a reverse proxy (nginx,
   * Caddy, a load balancer) give the proxy's addresses: an address, a range, or the names loopback, linklocal and
   * uniquelocal (the private ranges: Docker's network). Fastify 5.12 no longer accepts a hop count (it trusts nobody
   * then, and every visitor has the proxy's address): an old TRUST_PROXY=1 means the private ranges.
   */
  trustProxy: (() => {
    const v = (process.env.TRUST_PROXY || '').trim();
    if (!v || v === 'false' || v === '0') return false;
    if (/^\d+$/.test(v)) return PRIVATE_PROXIES;
    return v;
  })(),
  /** Where the nightly database backups are (the control room shows the last one and the disk space left). */
  backupsDir: (process.env.BACKUPS_DIR || '/backups').replace(/\/+$/, ''),
  /**
   * This server's IPv4 addresses, for shops' own domains (their A record). Empty: those of PUBLIC_URL's name in the DNS
   * (wrong behind Cloudflare: set PUBLIC_IP then).
   */
  publicIps: (process.env.PUBLIC_IP || '')
    .split(',')
    .map((s) => s.trim())
    .filter((s) => /^\d{1,3}(\.\d{1,3}){3}$/.test(s)),
  /** Emergency switch: PLATFORM_TWO_STEP=off lets the control room in with the password only (e-mails broken). */
  twoStepOff: (process.env.PLATFORM_TWO_STEP || '').trim().toLowerCase() === 'off',
  /** Public address of this server (used to show webhook URLs). */
  publicUrl: (process.env.PUBLIC_URL || '').replace(/\/+$/, ''),
  /** where the shops' videos wait for their post (CM AI agent › Planner): a volume that survives updates (deploy/docker-compose.yml) */
  mediaDir: process.env.MEDIA_DIR || (prod ? '/data/media' : resolve('media')),
  /**
   * The landing pages' own address (LANDING_URL, https://go.<domain>): customers' pages never run on the app's address
   * (their scripts could reach a logged-in person's session there). Used once it answers (CoreService.checkLanding).
   */
  landingUrl: (process.env.LANDING_URL || '').replace(/\/+$/, ''),
  /**
   * Optional: where the check of that address connects (LANDING_CHECK_VIA=web, Caddy's container in deploy/), with the
   * same name and the same certificate check: Cloudflare's bot protection stops robots like it on the way through
   * Cloudflare. The public DNS record is checked apart. Unset: straight to LANDING_URL.
   */
  landingCheckVia: (process.env.LANDING_CHECK_VIA || '').trim(),
  /** Optional: a GitHub token (no rights needed) for « Changements API » to read the open-source couriers' code more often. */
  githubToken: (process.env.GITHUB_TOKEN || '').trim(),
  /**
   * The Firebase project's service account key (the Pilotix Android app's notifications: fcm.ts), as JSON text:
   * FIREBASE_SERVICE_ACCOUNT_B64 (the key file in base64, put into deploy/.env by the Deploy button from the GitHub secret
   * FIREBASE_SERVICE_ACCOUNT: deploy/update.sh › secrets), else FIREBASE_SERVICE_ACCOUNT (the JSON itself, a server set up
   * by hand). Empty: no notifications to the app's phones.
   */
  firebaseServiceAccount: (() => {
    const b64 = (process.env.FIREBASE_SERVICE_ACCOUNT_B64 || '').trim();
    if (b64) return Buffer.from(b64, 'base64').toString('utf8').trim();
    return (process.env.FIREBASE_SERVICE_ACCOUNT || '').trim();
  })(),
  /**
   * The phone app's proof (P1-07c2a, D37 A, core appintegrity.ts): PLAY_INTEGRITY_MODE off (default: the user agent
   * alone, as before), watch (proof checked and logged, the user agent still decides) or required (the phone session
   * only with a good proof). Google reads the proof with the Firebase service account above (it needs the Play
   * Integrity permission in the Play Console). PLAY_INTEGRITY_CERTS: the app's signing certificates (SHA-256, base64url,
   * comma-separated) the proof must name; empty: any certificate the Play Store recognizes.
   */
  playIntegrity: {
    mode: integrityMode(process.env.PLAY_INTEGRITY_MODE),
    certs: (process.env.PLAY_INTEGRITY_CERTS || '')
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean),
  },
  /**
   * E-mails ("mot de passe oublié"). Any SMTP server: Gmail (smtp.gmail.com, 465, an app password), Microsoft 365
   * (smtp.office365.com, 587), Brevo (smtp-relay.brevo.com, 587)… MAIL_FROM: "Pilotix <contact@your-shop.dz>".
   */
  smtp: {
    host: (process.env.SMTP_HOST || '').trim(),
    port: Number(process.env.SMTP_PORT || 587),
    user: (process.env.SMTP_USER || '').trim(),
    pass: process.env.SMTP_PASS || '',
    from: (process.env.MAIL_FROM || process.env.SMTP_USER || '').trim(),
  },
};
