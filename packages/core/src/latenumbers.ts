// The numbers of Pilotix that may be late on purpose, and by how much (ledger S-10a, docs/ROADMAP.md idea 10). On a
// shop's screens, money, stock and the order statuses saved in Pilotix are read from the database at each question
// (test/nocache.test.ts): only the team boards are here. `docs/late-numbers.md` is written from here; `test/latenumbers.test.ts` fails when the two
// differ, when a delay is no longer the code's, or when a cache or a background job has no line. Nothing here decides
// anything: it only says.
import type { CacheName } from '@pilotix/shared';

/** Where the code sets a delay. `job`: its timer in apps/server/src/jobs.ts, `every` so many seconds; `cache`: CACHE_MS; `code`: this text in this file. */
export type LateSource = { job: string; every: number } | { cache: CacheName } | { code: [file: string, text: string] };

export interface LateNumber {
  what: string;
  /** the screens that show it */
  where: string;
  /** late by this much at most when all goes well, in seconds: the delay of the first source */
  seconds: number;
  /** said with it: when it is less, when it is more */
  note?: string;
  source: [LateSource, ...LateSource[]];
  /** the screen that says when it was read (file, a text of it); null: no screen says it yet (ledger S-10b) */
  shown: [file: string, text: string] | null;
}

const MIN = 60;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;

export const LATE_NUMBERS: readonly LateNumber[] = [
  {
    what: 'The team boards (each member next to the team, day by day, what is late)',
    where: 'Dashboard, Accueil',
    seconds: 20,
    note: 'the server may set another time (`BOARD_CACHE_MS`)',
    source: [{ cache: 'boards' }],
    shown: ['apps/web/src/pages/dashboard/board/Board.tsx', '<Fresh at={boardAt(q)}'],
  },
  {
    what: 'A parcel’s status at its delivery company',
    where: 'Suivi, Commandes, Dépôt, Livraison',
    seconds: 5 * MIN,
    note: 'a company that calls Pilotix itself (webhook): at once, and read again every 30 minutes in case a call was lost, its open alerts every 5 minutes. Suivi (En livraison, Nouvelles alertes, Alertes en cours) says when the company’s parcels were last all read (1 in 20 left out at most), and which company is not read. The status saved in Pilotix is read exact: only the company’s news can be late',
    source: [{ job: 'courier-sync', every: 5 * MIN }, { code: ['apps/server/src/jobs.ts', 'getMinutes() % 30 >= 5'] }],
    shown: ['apps/web/src/pages/suivi/CourierRead.tsx', "t('suivi.read.ago'"],
  },
  {
    what: 'The company’s own money figures (its balance, its payment requests)',
    where: 'Caisse › a company',
    seconds: 5 * MIN,
    note: 'the payments a company writes on its parcels (NOEST): every 30 minutes. The caisses and the money still outside are counted by Pilotix, exact',
    source: [{ job: 'courier-sync', every: 5 * MIN }, { code: ['packages/core/src/modules/delivery.ts', 'payRunAll(ctx, { lines: !i.fast })'] }],
    shown: ['apps/web/src/pages/caisse/Overview.tsx', "t('caisse.dk.balanceAt'"],
  },
  {
    what: 'Meta Ads: spend, views, clicks, and every cost or profit counted from them',
    where: 'Marketing › Publicité',
    seconds: DAY,
    note: 'read every night for the last 3 days; where Pilote auto runs (every 15 minutes), again once the last reading is 30 minutes old; at once with « Actualiser ». The orders beside them are exact',
    source: [{ job: 'meta-sync', every: DAY }, { job: 'ads-pilot', every: 15 * MIN }, { code: ['packages/core/src/modules/ads.ts', 'SYNC_EVERY_MS = 30 * 60_000'] }],
    shown: ['apps/web/src/pages/ads/index.tsx', "t('ads.stamp'"],
  },
  {
    what: 'Meta Ads: how many people were reached over a period',
    where: 'Marketing › Publicité',
    seconds: 30 * MIN,
    note: 'asked from Meta when the page opens',
    source: [{ code: ['packages/core/src/modules/ads.ts', 'SYNC_EVERY_MS = 30 * 60_000'] }],
    shown: null,
  },
  {
    what: 'Meta Ads: how many people are in each audience',
    where: 'Marketing › Publicité › the audiences',
    seconds: DAY,
    note: 'sent again and counted by Meta about once a day (after 20 hours)',
    source: [{ code: ['packages/core/src/modules/adsmgr.ts', '> 20 * 3_600_000'] }, { job: 'ads-pilot', every: 15 * MIN }],
    shown: ['apps/web/src/pages/ads/pilot/Audiences.tsx', "t('pilotads.aud.syncedAt'"],
  },
  {
    what: 'Meta’s word on the events of the landing pages (match quality)',
    where: 'Landing pages › Événements',
    seconds: 6 * HOUR,
    note: 'at once with its refresh button',
    source: [{ code: ['packages/core/src/modules/landing.ts', 'QUALITY_TTL_MS = 6 * 3_600_000'] }],
    shown: ['apps/web/src/pages/landing/Events.tsx', "t('landing.evs.q.help', { at: dateTime(q.data.at)"],
  },
  {
    what: 'The planned posts’ results (views, likes, comments) and the followers',
    where: 'CM AI agent › Results',
    seconds: DAY,
    note: 'a post of the last 6 hours every 10 minutes, of the last 2 days every hour, of the last week every 6 hours, older ones once a day, up to 60 days; posts open on the screen are asked again at once',
    source: [{ code: ['packages/core/src/modules/cmsocial.ts', 'age < 6 * HOUR ? 10 * 60_000 : age < 2 * DAY ? HOUR : age < 7 * DAY ? 6 * HOUR : DAY'] }, { job: 'cm-plan', every: MIN }],
    shown: ['apps/web/src/pages/social/Results.tsx', "t('social.res.updated'"],
  },
  {
    what: 'The Pilotix network’s word on a customer (how many other sellers had a fake order)',
    where: 'a new order’s risk, Clients',
    seconds: 30 * MIN,
    note: 'the shop’s own history with the customer is exact',
    source: [{ job: 'fraud-reputation', every: 30 * MIN }],
    shown: null,
  },
  {
    what: 'The protection’s numbers (orders and refused parcels of all the stores)',
    where: 'Control room › Protection',
    seconds: 30 * MIN,
    source: [{ job: 'fraud-reputation', every: 30 * MIN }],
    shown: ['apps/web/src/pages/platform/Protection.tsx', "t('platform.prot.updated'"],
  },
  {
    what: 'The orders written in a Google Sheet',
    where: 'Commandes, Canaux',
    seconds: 2 * MIN,
    source: [{ job: 'sheets-sync', every: 2 * MIN }],
    shown: ['apps/web/src/pages/admin/Canaux.tsx', "t('admin.channels.lastAt'"],
  },
  {
    what: 'The leads of the ads’ forms that Meta did not send by itself',
    where: 'Marketing › Formulaires',
    seconds: 10 * MIN,
    note: 'usually Meta sends each lead at once',
    source: [{ job: 'leads-catchup', every: 10 * MIN }],
    shown: null,
  },
  {
    what: 'The chat messages that Meta did not send by itself, and the comments deleted on Instagram (so the numbers waiting)',
    where: 'Dellal, CM AI agent',
    seconds: 3 * MIN,
    note: 'usually Meta sends each message at once; the deleted comments are asked a few at a time, so later, and only those of the last 3 days',
    source: [{ job: 'dellal-catchup', every: 3 * MIN }, { job: 'cm-sweep', every: 3 * MIN }],
    shown: null,
  },
  {
    what: 'The competitors’ ads',
    where: 'Marketing › AI Spy',
    seconds: DAY,
    note: 'once a day after the chosen hour (the job looks every hour)',
    source: [{ code: ['packages/core/src/modules/spy.ts', "=== dzDay(now)) return { ran: false, why: 'done today' }"] }, { job: 'spy-scan', every: HOUR }],
    shown: ['apps/web/src/pages/ads/Spy.tsx', "t('spy.liveAt'"],
  },
  {
    what: 'The delivery companies’ prices',
    where: 'Livraison › Couverture',
    seconds: DAY,
    note: 'the price kept on an order does not change by itself',
    source: [{ job: 'coverage-refresh', every: DAY }],
    shown: ['apps/web/src/pages/livraison/ToFix.tsx', "t('livraison.cov.lastAt'"],
  },
  {
    what: 'The delivery companies’ bureaus (stop desks)',
    where: 'Livraison, the order form',
    seconds: DAY,
    note: 'ZR’s every hour',
    source: [{ job: 'coverage-refresh', every: DAY }, { job: 'desks-refresh', every: HOUR }],
    shown: ['apps/web/src/pages/livraison/ToFix.tsx', "t('livraison.cov.lastAt'"],
  },
  {
    what: 'The communes each delivery company serves',
    where: 'Livraison, the order form',
    seconds: DAY,
    source: [{ job: 'communes-guard', every: DAY }],
    shown: null,
  },
  {
    what: 'What changed at the delivery companies’ APIs',
    where: 'Control room › the delivery companies',
    seconds: DAY,
    source: [{ job: 'courier-watch', every: DAY }],
    shown: ['apps/web/src/pages/platform/Couriers.tsx', "'platform.co.lastLookAuto'"],
  },
  {
    what: 'Price and stock shown in the shop’s Meta and TikTok catalogues',
    where: 'on Facebook, Instagram and TikTok, not in Pilotix',
    seconds: 10 * MIN,
    note: 'the lists « mises à jour toutes seules » only; the stock in Pilotix is exact',
    source: [{ job: 'catalog-run', every: 10 * MIN }],
    shown: null,
  },
  {
    what: 'Each store’s orders and users',
    where: 'Control room › the stores',
    seconds: MIN,
    source: [{ code: ['packages/core/src/platform/procs.ts', 'ctx.now() - hit.at < 60_000) return hit.v'] }],
    shown: null,
  },
  {
    what: 'Each store’s rows in the database',
    where: 'Control room › Serveur',
    seconds: 30 * MIN,
    source: [{ code: ['packages/core/src/platform/dbsize.ts', 'DB_COUNT_KEEP_MS = 30 * 60_000'] }],
    shown: null,
  },
  {
    what: 'A Pro marketer’s results',
    where: 'the public page of the Pro marketers',
    seconds: 6 * HOUR,
    note: 'and the page itself is kept 1 minute',
    source: [{ code: ['packages/core/src/modules/pro.ts', 'STATS_HOURS = 6;'] }, { code: ['apps/server/src/api.ts', 'prosCache.at > 60_000'] }],
    shown: null,
  },
  {
    what: 'The stock and the money compared with their movements (the differences found)',
    where: 'Control room › Doctor',
    seconds: DAY,
    note: 'it only looks: the stock and the money themselves are exact',
    source: [{ job: 'reconcile', every: DAY }],
    shown: null,
  },
  {
    what: 'The team boards and the stats compared with the orders (the differences found)',
    where: 'Control room › Doctor',
    seconds: DAY,
    note: 'over the last 30 whole days, by the same job, right after the stock and the money; read only',
    source: [{ job: 'reconcile', every: DAY }],
    shown: null,
  },
  {
    what: 'The Doctor’s own checks (outside services, orders with a wrong total…)',
    where: 'Control room › Doctor',
    seconds: 30 * MIN,
    note: 'the job runs every 10 minutes, the check of the orders one time in three',
    source: [{ code: ['apps/server/src/watchers.ts', 'watchState.runs % 3 === 0'] }, { job: 'doctor-watch', every: 10 * MIN }],
    shown: null,
  },
];

/** What a small memory cache may hold back that is no number: the most a change can take to be seen everywhere. */
export const LATE_CACHES: Readonly<Record<Exclude<CacheName, 'boards'>, string>> = {
  sessions: 'who is logged in and with which role',
  shops: 'the store’s plan and state',
  settings: 'the shop’s settings',
  rights: 'Utilisateurs › Rôles',
  system: 'the stores’ own account, used by the background jobs',
};

/** The background jobs that make no number late: they do something (send, assign, cancel, clean). */
export const JOBS_WITHOUT_NUMBER: readonly string[] = [
  'dellal-followups', 'dellal-autoorders', 'notify-run', 'auto-run', 'depot-push', 'pilot-run',
  'assign-run', 'noanswer-sweep', 'inbox-run', 'callrec-purge', 'atelier-settle', 'landing-run', 'spy-videos', 'campaigns-run', 'ready-sync',
  'turnstile-sync', 'offsite-backup', 'partitions', 'pilot-ai-night', 'platform-reminders', 'pay-plan-alert',
];

export const lateText = (s: number): string =>
  s % DAY === 0 ? (s === DAY ? '1 day' : `${s / DAY} days`) : s % HOUR === 0 ? `${s / HOUR} h` : s % MIN === 0 ? `${s / MIN} min` : `${s} s`;

export function lateNumbersMarkdown(cacheMs: Record<CacheName, number>): string {
  const src = (s: LateSource) => ('job' in s ? `job \`${s.job}\` (${lateText(s.every)})` : 'cache' in s ? `\`CACHE_MS.${s.cache}\`` : `\`${s.code[0].split('/').pop()}\``);
  const rows = LATE_NUMBERS.map((n) => `| ${n.what} | ${n.where} | ${lateText(n.seconds)} | ${n.note ?? ''} | ${n.shown ? 'yes' : 'not yet'} | ${n.source.map(src).join(', ')} |`);
  const caches = (Object.keys(LATE_CACHES) as (keyof typeof LATE_CACHES)[]).map((k) => `| ${LATE_CACHES[k]} | ${lateText(cacheMs[k] / 1000)} | \`CACHE_MS.${k}\` |`);
  return `# Late on purpose: which numbers, and by how much

> Written from \`packages/core/src/latenumbers.ts\` (ledger S-10a). Do not edit here: change that file, then
> \`UPDATE_LATE_NUMBERS=1 npm test\`. A test fails when this page, the delays of the code or the background jobs differ.

## Never late

On a shop's own screens, money (orders' totals, caisses, versements, pay), stock and the order statuses saved in Pilotix
are read from the database at each question, never from a memory or a copy: \`packages/core/src/test/nocache.test.ts\` changes them in the
database and wants the very next answer right. The team boards are the one exception there, for
${lateText(cacheMs.boards / 1000)}. Outside a shop, totals counted from orders may be late: the control room (orders per store, the protection) and the public
page of the Pro marketers, each with its line below.

## May be late

« Late by » is the most when all goes well. It is more when the other side (a delivery company, Meta, Google) does not
answer, when the server was stopped, or for a shop where nobody came and no order arrived for weeks (its background
jobs rest until someone opens it or an order comes in). A page left open also waits for its own next refresh.

| Number | Where | Late by | More about it | Its screen says when it was read | Set in |
|---|---|---|---|---|---|
${rows.join('\n')}

## Changes that take a few seconds to be seen

No number here. On the same server a change is seen at once, and it is told to the other copies at once (S-03b); these
are the longest waits if that message is lost.

| What | At most | Set in |
|---|---|---|
${caches.join('\n')}
`;
}
