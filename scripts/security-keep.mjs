// Keeps one night's security exam report on the data-only branch « security-exam » (ledger P1-03f): the job « Keep the
// report » of `.github/workflows/security-keep.yml` runs it when an exam run ends on main, with the branch's files
// checked out in a folder, then commits and pushes that folder alone. Only known points and states are kept
// (`@pilotix/shared › examKeepOf`), newest first, the last EXAM_KEEP.keep nights; a run that ended without its report is
// kept as « did not run ». The server's Doctor reads the two files (apps/server/src/securityexam.ts).
//   node --experimental-strip-types scripts/security-keep.mjs --kind night|real --report <report.json> --dir <folder>
// No install, no network, no secret. Rollback: drop the « keep » jobs of the two workflows.
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const { EXAM_KEEP, examKeepAdd, examKeepOf } = await import(pathToFileURL(join(ROOT, 'packages/shared/src/security-exam.ts')).href);

/** The kept file's new text (pure: the test calls it). */
export function keepText(oldText, reportText, at, sha, now, scheduled = true) {
  let report = null;
  try {
    report = reportText == null ? null : JSON.parse(reportText);
  } catch {
    report = null;
  }
  let kept = [];
  try {
    kept = oldText == null ? [] : JSON.parse(oldText);
  } catch {
    kept = [];
  }
  // the time and the commit come from GitHub (the run's start, its commit), never from the report itself: a run that
  // installed packages could write any date in it (one in the future would hide the real nights, P1-03f review)
  return JSON.stringify(examKeepAdd(kept, examKeepOf(report, at, sha, scheduled), Date.parse(now ?? at)), null, 1) + '\n';
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const arg = (n) => {
    const i = process.argv.indexOf(n);
    return i > 0 ? process.argv[i + 1] : undefined;
  };
  const kind = arg('--kind');
  const dir = arg('--dir');
  const reportPath = arg('--report');
  if (!Object.prototype.hasOwnProperty.call(EXAM_KEEP.files, kind) || !dir) {
    console.error('usage: --kind night|real --report <file> --dir <folder>');
    process.exit(2);
  }
  const file = join(dir, EXAM_KEEP.files[kind]);
  const oldText = existsSync(file) ? readFileSync(file, 'utf8') : null;
  const reportText = reportPath && existsSync(reportPath) ? readFileSync(reportPath, 'utf8') : null;
  const started = process.env.EXAM_AT && Number.isFinite(Date.parse(process.env.EXAM_AT)) ? process.env.EXAM_AT : new Date().toISOString();
  // only the nightly run of the schedule counts as a night; a run started by hand (workflow_dispatch) can only clear
  const scheduled = process.env.EXAM_EVENT ? process.env.EXAM_EVENT === 'schedule' : true;
  const text = keepText(oldText, reportText, started, process.env.EXAM_SHA || null, new Date().toISOString(), scheduled);
  writeFileSync(file, text);
  const newest = JSON.parse(text)[0];
  const red = Object.entries(newest.points).filter(([, s]) => s === 'fail' || s === 'unknown').map(([p]) => p);
  console.log(`${EXAM_KEEP.files[kind]}: ${newest.ran ? `kept (${red.length ? `red: ${red.join(', ')}` : 'no red point'})` : 'kept as « did not run » (no report)'}`);
}
