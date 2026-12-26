// Changing the keys (ledger R-11; docs/secrets.md): every secret the server, GitHub, the control room and the shops keep
// has its line on the page, so a new one cannot be added without saying how it is replaced. Read from the source files,
// like webhookkeys.test.ts.
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { PLATFORM_SECRETS } from '../secretbox';

// dist/test → repo root
const ROOT = join(__dirname, '..', '..', '..', '..');
const read = (p: string) => readFileSync(join(ROOT, p), 'utf8').replace(/\r\n/g, '\n');
const PAGE = 'docs/secrets.md';
const page = read(PAGE);
/** Named between backquotes in the first cell of a table's line of sections 1–5 (a mention elsewhere, the gaps, the rehearsal: not a procedure). */
const firstCells = page
  .split('\n## Gaps found')[0]
  .split('\n')
  .filter((l) => l.startsWith('| '))
  .map((l) => l.split(' | ')[0]);
const named = (name: string) => firstCells.some((c) => c.includes(`\`${name}\``));
const all = (text: string, re: RegExp) => [...new Set([...text.matchAll(re)].map((m) => m[1]))].sort();
const files = (dir: string, ext: string): string[] =>
  readdirSync(join(ROOT, dir), { withFileTypes: true }).flatMap((e) => (e.name === 'test' || e.name === 'node_modules' ? [] : e.isDirectory() ? files(`${dir}/${e.name}`, ext) : e.name.endsWith(ext) ? [`${dir}/${e.name}`] : []));

/** What deploy/.env also gives the boxes and is no secret (a new variable goes here, or on the page). */
const NOT_SECRET = new Set(['DOMAIN', 'PUBLIC_IP', 'APP_VERSION', 'WAL_HOST_DIR', 'PG_ARCHIVE_MODE', 'SMTP_HOST', 'SMTP_PORT', 'MAIL_FROM', 'PLATFORM_TWO_STEP', 'WAL_OFF', 'PLAY_INTEGRITY_MODE', 'PLAY_INTEGRITY_CERTS', 'JWT_SECRET_OLD_UNTIL', 'SERVER_ROLE', 'SECOND_COPY']);

test('every secret of deploy/.env has its line', () => {
  const vars = all(read('deploy/docker-compose.yml'), /\$\{([A-Z][A-Z0-9_]*)/g);
  assert.ok(vars.includes('JWT_SECRET') && vars.includes('DATA_KEY'), 'deploy/docker-compose.yml: variables not read');
  const backup = all(read('deploy/backup.sh') + read('deploy/wal-ship.sh'), /\bsetting ([A-Z][A-Z0-9_]*)\)/g);
  assert.equal(backup.filter((v) => v.startsWith('BACKUP_')).length, 4, 'the 4 BACKUP_… lines');
  for (const v of [...vars, ...backup]) assert.ok(NOT_SECRET.has(v) || named(v), `${v}: add it to ${PAGE} (section 1), or to NOT_SECRET here if it is no secret`);
});

test('every secret of the GitHub workflows has its line', () => {
  const used = all(files('.github/workflows', '.yml').map(read).join('\n'), /\bsecrets(?:\.|\[['"])([A-Za-z_][A-Za-z0-9_]*)/g);
  assert.ok(used.includes('DEPLOY_SSH_KEY'), 'workflows not read');
  for (const s of used) assert.ok(named(s), `${s}: add it to ${PAGE} (section 2)`);
});

test("every secret of the control room and of the shops' settings has its line", () => {
  for (const k of Object.keys(PLATFORM_SECRETS)) assert.ok(named(k), `${k}: add it to ${PAGE} (section 3)`);
  const src = [...files('packages/core/src', '.ts'), ...files('apps/server/src', '.ts')].map(read).join('\n');
  // 'secret_x', "secret_x", and `secret_pixel_${id}` (named « secret_pixel_… »)
  const keys = all(src, /['"`](secret_[a-z0-9_]*[a-z0-9])['"`]/g);
  const families = all(src, /['"`](secret_[a-z0-9_]+_)(?:\$\{|['"`])/g);
  assert.ok(keys.includes('secret_meta_token') && families.includes('secret_pixel_'), "shops' settings not read");
  for (const k of keys) assert.ok(named(k), `${k}: add it to ${PAGE} (section 4)`);
  for (const f of families) assert.ok(named(`${f}…`), `${f}…: add it to ${PAGE} (section 4)`);
  // the text columns sealed at each start (platform/sealing.ts)
  const columns = [...read('packages/core/src/platform/sealing.ts').matchAll(/\['(platform\.\w+)', '(\w+)', '\w+'\]/g)].map((m) => `${m[1]}.${m[2]}`);
  assert.ok(columns.length >= 5, 'platform/sealing.ts: columns not read');
  for (const c of columns) assert.ok(named(c), `${c}: add it to ${PAGE} (section 3)`);
});

test('the 6-month reminder: two dates on the page, read by the weekly checkpoint', () => {
  const day = (label: string) => {
    const d = new RegExp(`^- ${label} of the keys: (\\d{4}-\\d{2}-\\d{2})`, 'm').exec(page)?.[1];
    assert.ok(d && !Number.isNaN(Date.parse(d)), `${PAGE}: « ${label} of the keys: YYYY-MM-DD »`);
    return Date.parse(d);
  };
  const days = (day('Next check') - day('Last check')) / 86_400_000;
  assert.ok(days > 0 && days <= 184, `the next check is ${days} days after the last one (6 months at most)`);
  assert.match(read('docs/autopilot/RUNNER.md'), /docs\/secrets\.md/, 'RUNNER.md §8 no longer reads the date');
});
