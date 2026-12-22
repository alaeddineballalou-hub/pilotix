// Security quick wins (ledger P1-07b, 14 Dec 2026; docs/security-quickwins.md): the page's login lifetimes, webhook
// proofs, body limits and picture types are what the code says, and a new kind of token or a new body limit cannot be
// added without its line on the page. Read from the source files, like webhookkeys.test.ts.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';

// dist/test → repo root
const ROOT = join(__dirname, '..', '..', '..', '..');
const read = (p: string) => readFileSync(join(ROOT, p), 'utf8').replace(/\r\n/g, '\n');
const PAGE = 'docs/security-quickwins.md';

/** Each lifetime the page gives: the file that sets it, what sets it there, and how the page writes it. */
const LIFETIMES: { file: string; code: RegExp; page: string }[] = [
  { file: 'apps/server/src/config.ts', code: /jwtExpires: \(process\.env\.JWT_EXPIRES \|\| '12h'\)/, page: "`12h` (`JWT_EXPIRES`, default `'12h'`)" },
  { file: 'apps/server/src/api.ts', code: /const phone = await phoneLogin\(this\.httpRequest\.headers, this\.core\);/, page: '| A shop session, in the phone app | `7d` (`APP_EXPIRES`), again at each use |' },
  { file: 'apps/server/src/api.ts', code: /phone \? \{ expiresIn: core\.APP_EXPIRES \} : \{\}/, page: '| A shop session, in the phone app | `7d` (`APP_EXPIRES`), again at each use |' },
  { file: 'packages/core/src/appsession.ts', code: /idleDays: 7,/, page: '| A shop session, in the phone app | `7d` (`APP_EXPIRES`), again at each use |' },
  { file: 'apps/server/src/api.ts', code: /const token = await this\.jwt\.signAsync\(next, \{ expiresIn: core\.APP_EXPIRES \}\);/, page: '| A phone session renewed at use (AuthGuard) | `7d` from that use |' },
  { file: 'apps/server/src/api.ts', code: /typ: 'pick' \}, \{ secret: pickSecret\(\), expiresIn: '15m' \}/, page: "| The store picker's ticket | `15m` |" },
  { file: 'apps/server/src/api.ts', code: /typ: 'two-step' \}, \{ secret: twoStepSecret\(\), expiresIn: '10m' \}/, page: "| The login's second-step ticket | `10m` |" },
  { file: 'packages/core/src/appintegrity.ts', code: /maxAgeSeconds: 300,/, page: "| The phone app's Play Integrity nonce (P1-07c2a) | `300` s (`PLAY_INTEGRITY.maxAgeSeconds`), once |" },
  { file: 'apps/server/src/api.ts', code: /const DOOR_TICKET_LIFE = '2m';/, page: '`2m` (`DOOR_TICKET_LIFE`), opens once' },
  { file: 'apps/server/src/platform.ts', code: /typ: 'staff' \}, \{ secret: staffSecret\(\), expiresIn: '12h' \}/, page: '| A platform staff session | `12h` |' },
  { file: 'apps/server/src/platform.ts', code: /typ: 'staff-totp' \}, \{ secret: staffSecret\(\), expiresIn: '10m' \}/, page: "| The staff's second-step ticket (code app or WhatsApp code) | `10m` |" },
  { file: 'apps/server/src/platform.ts', code: /typ: 'staff-code' \}, \{ secret: staffSecret\(\), expiresIn: '10m' \}/, page: "| The staff's second-step ticket (code app or WhatsApp code) | `10m` |" },
  { file: 'apps/server/src/platform.ts', code: /typ: 'device' \}, \{ secret: staffSecret\(\), expiresIn: '30d' \}/, page: "| The staff's « remember this device » | `30d` |" },
  { file: 'packages/core/src/mcp-server.ts', code: /export const ACCESS_SECONDS = 3600;/, page: '`3600` s (`ACCESS_SECONDS`)' },
  { file: 'packages/core/src/mcp-server.ts', code: /export const CODE_SECONDS = 300;/, page: '`300` s (`CODE_SECONDS`)' },
  { file: 'packages/core/src/mcp-server.ts', code: /export const ASK_SECONDS = 600;/, page: '`600` s (`ASK_SECONDS`)' },
  { file: 'packages/core/src/mcp-tools.ts', code: /export const PHOTO_SECONDS = 600;/, page: '`600` s (`PHOTO_SECONDS`)' },
  { file: 'packages/core/src/mcp-server.ts', code: /export const IDLE_DAYS = 90;/, page: '`90` days (`IDLE_DAYS`)' },
  { file: 'packages/core/src/passwordReset.ts', code: /export const RESET_MINUTES = 30;/, page: '`30` minutes (`RESET_MINUTES`)' },
  { file: 'packages/core/src/platform/phone.ts', code: /PHONE_CODE = \{ ttlMs: 10 \* 60_000, tries: 5,/, page: '`10 * 60_000` ms (`PHONE_CODE.ttlMs`), 5 tries' },
];

/** Every place the server signs a token: a new one needs its line in the page's table and here. */
const SIGNERS: Record<string, number> = { 'apps/server/src/api.ts': 5, 'apps/server/src/platform.ts': 5 };

test('each login lifetime on the page is the one the code sets', () => {
  const page = read(PAGE);
  for (const l of LIFETIMES) {
    assert.match(read(l.file), l.code, `${l.file}: changed — update ${PAGE} (section 1) and this test`);
    assert.ok(page.includes(l.page), `${PAGE}: « ${l.page} » missing`);
  }
});

test('no new kind of token without its line on the page', () => {
  for (const [file, n] of Object.entries(SIGNERS)) {
    const got = (read(file).match(/\.signAsync\(/g) ?? []).length;
    assert.equal(got, n, `${file}: ${got} places sign a token (was ${n}) — add the new one to ${PAGE} (section 1) and to SIGNERS`);
  }
  // every shop-token check refuses a revoked token, an old token version and a disabled account
  const api = read('apps/server/src/api.ts');
  assert.match(api, /if \(await this\.core\.isRevoked\(\(c as \{ jti\?: string \}\)\.jti\)\) throw new UnauthorizedException/);
  assert.match(api, /if \(tv !== cur\) throw new UnauthorizedException/);
  const live = read('apps/server/src/live.ts');
  assert.match(live, /if \(await this\.core\.isRevoked\(c\.jti\)\) throw new Error\('refused'\)/);
  assert.match(live, /Number\(r\.token_version \?\? 0\) !== Number\(c\.tv \?\? 0\)/);
});

test('the Meta doors check a signature over the raw body, in constant time', () => {
  const api = read('apps/server/src/api.ts');
  assert.match(api, /createHmac\('sha256', secret\)\.update\(raw \?\? /);
  assert.match(api, /timingSafeEqual\(Buffer\.from\(sig\), Buffer\.from\(want\)\)/);
  for (const name of ['metaHook', 'metaAppHook']) assert.match(api, new RegExp(`async ${name}\\([^\\n]*@Headers\\('x-hub-signature-256'\\) sig`), name);
  assert.match(read('apps/server/src/main.ts'), /rawBody: true/);
  assert.match(read('packages/core/src/social-server.ts'), /export function parseSignedRequest\(/);
});

test('every body limit of the server is on the page', () => {
  const main = read('apps/server/src/main.ts');
  const page = read(PAGE);
  const limits = [...main.matchAll(/(?:route\.bodyLimit = |bodyLimit: )([0-9 *]+?)(?:;|,| })/g)].map((m) => m[1].trim());
  assert.ok(limits.length >= 7, `main.ts: body limits not found (${limits.length})`);
  for (const l of limits) assert.ok(page.includes(`\`${l}\``), `${PAGE}: body limit ${l} of main.ts missing (section 3)`);
  assert.match(main, /const big = core\.inputTooBig\(req\.body\);/);
});

test('the picture types on the page are the ones the code takes', () => {
  const logo = read('packages/core/src/modules/boutiques.ts');
  assert.match(logo, /export const LOGO_MAX = 160_000;/);
  assert.match(logo, /const LOGO_RE = \/\^data:image\\\/\(png\|jpeg\|webp\);base64,/);
  assert.match(read('packages/core/src/modules/dellalphotos.ts'), /const mime = mimeOf\(data\) \?\? m\[1\]\.toLowerCase\(\);/);
  assert.match(read('packages/core/src/photo-prepare.ts'), /export function photoKind\(b: Uint8Array\): PhotoKind \| null/);
  assert.match(read('packages/core/src/modules/landing.ts'), /\^data:\(image\\\/\(\?:png\|jpeg\|webp\|gif\)\);base64,/);
  assert.match(read('deploy/Caddyfile'), /X-Content-Type-Options "nosniff"/);
});

test("each gap on the page is a ledger row", () => {
  const page = read(PAGE);
  const ledger = read('docs/autopilot/LEDGER.md');
  const rows = [...page.split('## Gaps found')[1].matchAll(/^\| (P1-07[a-z]\d*) \|/gm)].map((m) => m[1]);
  assert.ok(rows.length >= 1, 'no gap rows read');
  for (const r of rows) assert.match(ledger, new RegExp(`^\\| ${r} \\|`, 'm'), `LEDGER.md: row ${r} missing`);
});
