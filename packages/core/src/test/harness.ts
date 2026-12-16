// Shared test setup: a fresh PostgreSQL (PGlite) with the demo shop, and a context per demo user.
import { createHash } from 'node:crypto';
import { mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Ctx, Db, getSetting, HD_MIN_WIDTH, login, migrate, MIGRATIONS, seedDemo, setSetting, TENANTIZE_SQL } from '../index';
import { META_TOKEN_KEY, setRaw } from '../modules/admin';
import { pgliteDb } from '../pglite';
import { DEMO_PASSWORD } from '@pilotix/shared';

/**
 * The migrated, still empty database, made once and reused (ledger P4-04: every setup ran all the database steps
 * again, ~2.5 s each, ~230 times a run). Only the steps are shared, never the demo data: `seedDemo` still runs fresh in
 * each setup, and `migrate` still runs after loading (it finds every step done and redoes only the shared-tables
 * part, as on a server restart). The copy is named by everything that shapes it — the steps' SQL, the shared-tables
 * SQL, the PGlite version — and by the UTC day, so a changed step or a new day makes a new copy. It is kept in the
 * system's temp folder, written whole then renamed, so parallel test files never read a half-written one.
 * `PILOTIX_TEST_FRESH_DB=1` turns it off: every setup migrates on its own, as before.
 * P4-04b: the file ends with the SHA-256 of the copy, so a damaged file is found, deleted and made again; a copy that
 * cannot be made or loaded says so (a warning) and the setup migrates on its own; copies of other days are deleted.
 */
/** Changes when the way the copy is made changes (then old copies are never read). */
const COPY_FORMAT = 3;
const DIGEST = 32; // SHA-256 bytes at the end of the file
export function migratedCopyName(day = new Date().toISOString().slice(0, 10)): string {
  const main = require.resolve('@electric-sql/pglite'); // its package.json is not exported: read beside it
  const home = main.replace(/([\\/]@electric-sql[\\/]pglite)[\\/].*$/, '$1');
  const pgliteVersion = (JSON.parse(readFileSync(join(home, 'package.json'), 'utf8')) as { version: string }).version;
  return createHash('sha256').update(JSON.stringify([COPY_FORMAT, MIGRATIONS, TENANTIZE_SQL, pgliteVersion, day])).digest('hex').slice(0, 32);
}

const warned = new Set<string>();
/** One warning per kind and process (230 setups never print the same line 230 times). */
function warnOnce(kind: string, text: string) {
  if (warned.has(kind)) return;
  warned.add(kind);
  console.warn(`[pilotix tests] ${text}`);
}
const why = (e: unknown) => (e instanceof Error ? e.message : String(e));

/** The copy's bytes when the file is whole (its SHA-256 matches); a damaged file is deleted (null: made again). */
function readCopy(file: string): Uint8Array<ArrayBuffer> | null {
  let raw: Buffer;
  try {
    raw = readFileSync(file);
  } catch {
    return null; // not made yet
  }
  const bytes = raw.subarray(0, raw.length - DIGEST);
  if (raw.length > DIGEST && createHash('sha256').update(bytes).digest().equals(raw.subarray(raw.length - DIGEST))) {
    return new Uint8Array(bytes);
  }
  warnOnce('damaged', `the tests' migrated copy ${file} is damaged: deleted and made again`);
  rmSync(file, { force: true });
  return null;
}

/** Deletes the copies older than a day (a new day always has a new name) and half-written parts older than an hour. */
function cleanOldCopies(dir: string, keep: string, now = Date.now()) {
  let names: string[];
  try {
    names = readdirSync(dir);
  } catch {
    return;
  }
  for (const name of names) {
    if (name === keep) continue;
    try {
      const path = join(dir, name);
      const age = now - statSync(path).mtimeMs;
      if ((name.endsWith('.tar') && age > 86_400_000) || (name.endsWith('.part') && age > 3_600_000)) rmSync(path, { force: true });
    } catch {
      /* another test file cleans at the same time, or a file is in use: left for the next run */
    }
  }
}

/** Makes (or reads) the migrated copy; null when it cannot, and the setup then migrates on its own. */
export async function migratedCopy(dir = join(tmpdir(), 'pilotix-core-tests')): Promise<Uint8Array<ArrayBuffer> | null> {
  if (process.env.PILOTIX_TEST_FRESH_DB === '1') return null;
  const name = `${migratedCopyName()}.tar`;
  const file = join(dir, name);
  const ready = readCopy(file);
  if (ready) return ready;
  try {
    const { PGlite } = await import('@electric-sql/pglite');
    const pg = new PGlite();
    await migrate(pgliteDb(pg as any), async (sql) => {
      await pg.exec(sql);
    });
    // a database loaded from a copy re-arms Postgres' « startup progress » log timer forever, so the test process never
    // ends: the copy starts with it off (a log setting only), and migratedDb takes it out of the saved settings again
    await pg.exec('ALTER SYSTEM SET log_startup_progress_interval = 0');
    const bytes = new Uint8Array(await (await pg.dumpDataDir('none')).arrayBuffer());
    await pg.close();
    mkdirSync(dir, { recursive: true });
    const part = `${file}.${process.pid}.part`;
    writeFileSync(part, Buffer.concat([bytes, createHash('sha256').update(bytes).digest()]));
    try {
      renameSync(part, file);
    } catch {
      rmSync(part, { force: true }); // another test file wrote the same copy first
    }
    cleanOldCopies(dir, name);
    return bytes;
  } catch (e) {
    warnOnce('make', `the tests' migrated copy could not be made (${why(e)}): every setup migrates on its own (slower)`);
    return null;
  }
}

/**
 * The only rows the steps write with the time they ran; a database from the copy gets « now » there, as a fresh
 * migrate would. `migratedcopy.test.ts` fails when a step adds another one (then add it here).
 */
export const STAMPED = ['public.schema_migrations.applied_at', 'public.settings.updated_at'];

/** Copies that did not load in this process: the next setups migrate on their own instead of trying again. */
const unloadable = new WeakSet<Uint8Array>();

/** A migrated, empty database: from the copy when there is one (then re-stamped), otherwise migrated on its own. */
export async function migratedDb(copy: Uint8Array<ArrayBuffer> | null) {
  const { PGlite } = await import('@electric-sql/pglite');
  if (copy && !unloadable.has(copy)) {
    let loaded: InstanceType<typeof PGlite> | undefined;
    try {
      const pg = (loaded = new PGlite({ loadDataDir: new Blob([copy]) }));
      const db: Db = pgliteDb(pg as any);
      await migrate(db, async (sql) => {
        await pg.exec(sql);
      });
      await pg.exec('ALTER SYSTEM RESET log_startup_progress_interval');
      await db.query('UPDATE schema_migrations SET applied_at = now()');
      await db.query('UPDATE settings SET updated_at = now()');
      return { pg, db };
    } catch (e) {
      unloadable.add(copy);
      warnOnce('load', `the tests' migrated copy did not load (${why(e)}): this setup migrates on its own`);
      await loaded?.close().catch(() => undefined);
    }
  }
  const pg = new PGlite();
  const db: Db = pgliteDb(pg as any);
  await migrate(db, async (sql) => {
    await pg.exec(sql);
  });
  return { pg, db };
}

let migrated: Promise<Uint8Array<ArrayBuffer> | null> | undefined;

export async function setup(orders = 400, expanded = false) {
  const { pg, db } = await migratedDb(await (migrated ??= migratedCopy()));
  await seedDemo(db, { orders, expanded });
  const events: unknown[] = [];
  /** Context for a demo account by email (e.g. 'samira@demo.pilotix.dz'). */
  const as = async (email: string, server?: Ctx['server']): Promise<Ctx> => ({ db, session: await login(db, email, DEMO_PASSWORD), now: () => Date.now(), emit: (e) => events.push(e), server });
  return { db, as, events, pg };
}

export const EMAILS = {
  admin: 'admin@demo.pilotix.dz',
  vendeur: 'vendeur@demo.pilotix.dz',
  manager: 'yacine@demo.pilotix.dz',
  manager2: 'amel@demo.pilotix.dz',
  conf: 'samira@demo.pilotix.dz',
  conf2: 'rania@demo.pilotix.dz',
  suivi: 'nadia@demo.pilotix.dz',
  depot: 'karim@demo.pilotix.dz',
  livreur: 'lamine@demo.pilotix.dz',
  marketer: 'lyes@demo.pilotix.dz',
};

/**
 * Meta's ads as a boutique has them once its Facebook account is linked and its ad account counted (Pilot AI › Comptes
 * writes exactly this: the key under its own name, the ad account in « meta »). Nothing pastes a key any more.
 */
export async function metaAds(db: Db, adAccountId: string, token: string) {
  const id = adAccountId.replace(/^act_/, '');
  await setRaw(db, META_TOKEN_KEY, token);
  await setSetting(db, 'meta', { ...(await getSetting(db, 'meta')), adAccountId: id, adAccountIds: [id], hasToken: true });
}
/** And without them (no ad account counted). */
export async function noMetaAds(db: Db) {
  await db.query('DELETE FROM settings WHERE key = $1', [META_TOKEN_KEY]);
  await setSetting(db, 'meta', { ...(await getSetting(db, 'meta')), hasToken: false });
}

/**
 * Produits › « Prêt »: gives a product what it misses to be sold (an HD main photo, a purchase price, a live landing
 * page, a sales guide — which is its description) and puts it back on sale if Pilotix kept it off, as a shop would
 * before selling a new product. `photo: false` leaves its photos to the test (a test of the photos adds its own).
 */
export async function makeReady(db: Db, productId: number, o: { photo?: boolean } = {}) {
  const jpeg = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.from('JFIF-ready-'.padEnd(64, 'x'))]).toString('base64');
  if (o.photo !== false)
    await db.query(
      `INSERT INTO product_photos (product_id, kind, store, data, w, h, bytes, thumb, position)
       SELECT $1, 'photo', 'local', $2, $3, $4, 70, 'data:image/jpeg;base64,' || $2, 0
        WHERE NOT EXISTS (SELECT 1 FROM product_photos WHERE product_id = $1 AND kind = 'photo')`,
      [productId, jpeg, HD_MIN_WIDTH, Math.round(HD_MIN_WIDTH * 1.25)],
    );
  await db.query(
    `UPDATE products p SET cost = GREATEST(1, round(p.price / 2))
      WHERE p.id = $1 AND COALESCE(p.cost, 0) <= 0
        AND NOT EXISTS (SELECT 1 FROM product_variants v WHERE v.product_id = p.id AND v.active AND COALESCE(v.cost, 0) > 0)`,
    [productId],
  );
  await db.query(
    `INSERT INTO landing_pages (product_id, slug, title) SELECT p.id, 'pret-' || p.id, p.name FROM products p
      WHERE p.id = $1 AND NOT EXISTS (SELECT 1 FROM landing_pages l WHERE l.product_id = p.id AND l.active)`,
    [productId],
  );
  await db.query(`INSERT INTO product_guides (product_id, guide) SELECT $1, $2 WHERE NOT EXISTS (SELECT 1 FROM product_guides WHERE product_id = $1)`, [productId, JSON.stringify({ brief: 'Livré dans les 69 wilayas.' })]);
  await db.query(`UPDATE products SET active = true, ready_off = false WHERE id = $1 AND ready_off`, [productId]);
}
