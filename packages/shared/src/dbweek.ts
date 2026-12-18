// S-08a: the database's week, read from the Doctor's own measures (one every 10 minutes, 7 days kept, server
// `watchers.ts › addSample`). Plain arithmetic, no AI, no new table: the sharding trigger of docs/scaling.md
// « When it is time » is read from these numbers.

/** One Doctor measure, as far as the database goes (the counters are PostgreSQL's own, they only grow until a reset). */
export interface DbWeekSample {
  at: number;
  /** the database's size, MB */
  db: number | null;
  /** pg_stat_database.xact_commit (transactions committed since the last stats reset) */
  xc?: number | null;
  /** pg_stat_database.blks_hit (blocks found in memory) */
  bh?: number | null;
  /** pg_stat_database.blks_read (blocks read from the disk) */
  br?: number | null;
}

export interface DbWeek {
  /** the newest size, MB (null: never measured) */
  sizeMb: number | null;
  /** newest size − oldest size within the 7 days, MB */
  growthMb: number | null;
  /** how many days the oldest and newest size measures are apart (growth is over this many days) */
  days: number;
  /** blks_hit ÷ (blks_hit + blks_read) over the week, 0–1 (null: not enough measures) */
  cacheHit: number | null;
  /** commits per second in the busiest hour of the week (null: not enough measures) */
  busiestCommitsPerS: number | null;
  /** when that busiest hour started (ISO, null with it) */
  busiestAt: string | null;
}

const WEEK_MS = 7 * 86_400_000;
const HOUR_MS = 3_600_000;

const isNum = (x: unknown): x is number => typeof x === 'number' && Number.isFinite(x);

/**
 * Increases of a counter between two measures in a row. A counter that went down (stats reset, the database restored)
 * starts again from 0: that step counts as nothing rather than as a negative number.
 */
function steps(s: DbWeekSample[], key: 'xc' | 'bh' | 'br'): { from: number; to: number; d: number }[] {
  const out: { from: number; to: number; d: number }[] = [];
  for (let i = 1; i < s.length; i++) {
    const a = s[i - 1][key];
    const b = s[i][key];
    if (!isNum(a) || !isNum(b) || b < a) continue;
    out.push({ from: s[i - 1].at, to: s[i].at, d: b - a });
  }
  return out;
}

/** The database's week from the Doctor's measures (any order; only the last 7 days before `now` count). */
export function dbWeek(samples: DbWeekSample[], now = Date.now()): DbWeek {
  const s = samples.filter((x) => x && isNum(x.at) && x.at <= now && now - x.at < WEEK_MS).sort((a, b) => a.at - b.at);
  const sized = s.filter((x) => isNum(x.db));
  const first = sized[0];
  const last = sized[sized.length - 1];
  const sizeMb = last ? (last.db as number) : null;
  const growthMb = first && last && first !== last ? (last.db as number) - (first.db as number) : null;
  const days = first && last ? Math.round(((last.at - first.at) / 86_400_000) * 10) / 10 : 0;

  const hit = steps(s, 'bh').reduce((a, x) => a + x.d, 0);
  const read = steps(s, 'br').reduce((a, x) => a + x.d, 0);
  const cacheHit = hit + read > 0 ? hit / (hit + read) : null;

  // busiest hour: every window of one hour that starts on a measure, made of the commit steps inside it; it counts only
  // when its steps cover at least 50 minutes (a gap in the measures — the server was stopped — is not a quiet hour)
  const c = steps(s, 'xc');
  let busiest: number | null = null;
  let busiestAt: number | null = null;
  for (let i = 0; i < c.length; i++) {
    let commits = 0;
    let covered = 0;
    for (let j = i; j < c.length && c[j].to - c[i].from <= HOUR_MS; j++) {
      commits += c[j].d;
      covered += c[j].to - c[j].from;
    }
    if (covered < 50 * 60_000) continue;
    const perS = commits / (covered / 1000);
    if (busiest === null || perS > busiest) {
      busiest = perS;
      busiestAt = c[i].from;
    }
  }
  return {
    sizeMb,
    growthMb,
    days,
    cacheHit,
    busiestCommitsPerS: busiest === null ? null : Math.round(busiest * 100) / 100,
    busiestAt: busiestAt === null ? null : new Date(busiestAt).toISOString(),
  };
}

/** One shop's share of the shared tables (p.health.db): rows and an estimate of bytes, from the biggest tables. */
export interface DbShopSize {
  id: number;
  name: string;
  rows: number;
  bytes: number;
}

/**
 * The « Base de données » line of the weekly file (RUNNER §8), in plain words. `shops` are the biggest first; only the
 * first five are written.
 */
export function dbWeekMarkdown(w: DbWeek, shops: DbShopSize[] = []): string {
  const mb = (x: number) => `${Math.round(x).toLocaleString('en-US')} MB`;
  const parts = [
    `size ${w.sizeMb === null ? '—' : mb(w.sizeMb)}`,
    `growth ${w.growthMb === null ? '—' : `${w.growthMb >= 0 ? '+' : ''}${mb(w.growthMb)} in ${w.days} days`}`,
    `cache hit ${w.cacheHit === null ? '—' : `${(Math.floor(w.cacheHit * 1000) / 10).toFixed(1)} %`}`,
    `busiest hour ${w.busiestCommitsPerS === null ? '—' : `${w.busiestCommitsPerS} commits/s (${w.busiestAt})`}`,
  ];
  const top = shops.slice(0, 5).map((x) => `${x.name} ${x.rows.toLocaleString('en-US')} rows ≈ ${mb(x.bytes / 1048576)}`);
  return `**Base de données**: ${parts.join(' · ')}${top.length ? ` · biggest shops: ${top.join(', ')}` : ''}`;
}
