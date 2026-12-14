// The security exam's score in Doctor (ledger P1-03f, fixes 2 and 3 of P1-03; docs/security-exam.md). Each night the
// exam on a test copy (security-night.yml) and the read-only checks of pilotix.online (security-real.yml) keep their
// report on the data-only branch « security-exam » of the public GitHub copy of Pilotix; this reads both files, at most
// once every EXAM_KEEP.readEveryMs (a plain GET with no key, 5 s at most), and Doctor shows « N of 27 known checks passed
// — not a guarantee ». Red (an e-mail and WhatsApp through watchers.ts › alertStaff, P0-07) only when a point is red 2
// nights in a row or failed on the real site (`@pilotix/shared › examVerdict`). GitHub not answering keeps the last
// files read; never any read: a grey line, no alert.
//   SECURITY_EXAM_URL: where the two files are (default: the branch on GitHub); « off » turns the read off.
//   Rollback: remove the `examItem()` line of doctor.ts.
import { EXAM_KEEP, examDoctorItem, examKeepClean, examVerdict, type DoctorItem, type ExamNight } from '@pilotix/shared';

export const EXAM_URL_DEFAULT = `https://raw.githubusercontent.com/alaeddineballalou-hub/pilotix/${EXAM_KEEP.branch}`;

type Fetcher = (url: string) => Promise<{ ok: boolean; status: number; headers?: { get(name: string): string | null }; text: () => Promise<string> }>;

/** a kept file is a few kB (14 nights of point names); anything bigger is not read */
const MAX_BYTES = 1_000_000;

interface Read {
  at: number;
  night: ExamNight[] | null;
  real: ExamNight[] | null;
}

/** The two kept files, read at most once every EXAM_KEEP.readEveryMs (one read at a time). */
export class ExamReader {
  private last: Read | null = null;
  private running: Promise<Read | null> | null = null;
  constructor(
    private base: string = (process.env.SECURITY_EXAM_URL || EXAM_URL_DEFAULT).trim().replace(/\/+$/, ''),
    private get: Fetcher = (u) => fetch(u, { redirect: 'error', signal: AbortSignal.timeout(5_000) }),
  ) {}

  private async file(name: string, now: number): Promise<ExamNight[] | null> {
    const r = await this.get(`${this.base}/${name}`);
    if (r.status === 404) return [];
    if (!r.ok) throw new Error(`GitHub answered ${r.status}`);
    if (Number(r.headers?.get('content-length') ?? 0) > MAX_BYTES) throw new Error('file too big');
    const text = await r.text();
    if (text.length > MAX_BYTES) throw new Error('file too big');
    const v = JSON.parse(text);
    return examKeepClean(v, now);
  }

  /** The files last read; once there are some, a new read runs in the background and never holds the Doctor up. */
  async read(now = Date.now()): Promise<Read | null> {
    if (!this.base || this.base === 'off') return null;
    if (this.last && now - this.last.at < EXAM_KEEP.readEveryMs) return this.last;
    const had = this.last;
    if (!this.running) {
      this.running = (async () => {
        try {
          const [night, real] = await Promise.all([this.file(EXAM_KEEP.files.night, now), this.file(EXAM_KEEP.files.real, now)]);
          this.last = { at: now, night, real };
        } catch {
          // GitHub did not answer: the last files read stay, asked again at the next report
          this.last = { night: null, real: null, ...this.last, at: now - EXAM_KEEP.readEveryMs + 5 * 60_000 };
        }
        return this.last;
      })().finally(() => {
        this.running = null;
      });
    }
    return had ?? this.running;
  }
}

export const examReader = new ExamReader();

/** The Doctor's line (never throws; never read → grey « not read yet »). */
export async function examItem(reader: ExamReader = examReader, now = Date.now()): Promise<DoctorItem> {
  const r = await reader.read(now).catch(() => null);
  return examDoctorItem(examVerdict(r?.night ?? null, r?.real ?? null, now));
}
