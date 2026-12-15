# Going back after a bad update — app rollback or forward fix

Ledger P3-06, ROADMAP Phase 3 exit (« rollback rehearsed in staging; documented when app rollback suffices vs forward
fix »). Rehearsed with `bash scripts/rollback-rehearsal.sh` on a throw-away local copy with the synthetic demo shop only
(its own containers and ports; never the server, never real data). `bash scripts/rollback-rehearsal.sh --down` deletes it.

## The one fact everything rests on

**The database never goes back.** Each database step runs once on the server and is written down there
(`schema_migrations`, `platform.migrations`; CLAUDE.md « Database steps »). Putting an older app on the server runs the
older app's steps, finds them all done, and starts: the newer steps (tables, columns) stay. So:

- an **app rollback** changes only the code that runs; the database keeps today's shape and today's data;
- a problem **in the database** (a step that failed, or a step that did something wrong) is never undone by an app
  rollback: it is fixed **going forward**, by a step.

## Which one to use

| What went wrong | Do this | Why |
|---|---|---|
| The new code misbehaves (a screen, a rule, a crash) and every database step since the older version only **adds** (new table, new column with a default or allowing empty, new index that is not `UNIQUE`) | **App rollback** | The older code ignores what it does not know: rehearsed (one additive step, 15 Dec 2026), it starts, reads and writes on the newer database |
| A step since the older version **removes or renames** something, makes a column required (`SET NOT NULL`, or a new column `NOT NULL` with no default), adds a rule the older code does not respect (`CHECK`, `UNIQUE`, a constraint), drops a default, a function, a trigger or a view, changes a column's type, or rewrites rows the older code reads | **Forward fix** (new code, or new step), not an app rollback | The older code would read or write what is no longer there, or write what is now refused: it can fail on every order |
| A database step **failed** during the update (the server does not start, the step is not written down) | **Forward fix of that step**: correct it, `db-step-fix: <step name>` in the commit (CLAUDE.md exception) | It never ran on the server: nothing of it stayed (rehearsed: one step = one all-or-nothing run), and the next start runs the corrected one once |
| A database step **ran but did something wrong** (wrong default, wrong values) | **Forward fix: a new step at the end** that repairs it; the wrong step is never edited | It is written down on the server and never runs again; an edit would reach new servers only |
| Data was lost or damaged | Neither: restore ([recovery.md](recovery.md)) | Rollbacks do not bring data back |

The rehearsal script lists, for the two versions it compares, every step in between and flags the lines of the second row
(`DROP …`, `RENAME`, `NOT NULL`, a type change, `CHECK`, `UNIQUE`, `ADD CONSTRAINT`, `UPDATE`, `DELETE`), in the shop
steps, `db.ts` and every platform file (`schema.ts`, `shared.ts`, `shields.ts`…). It is a list to read, not a proof:
nothing flagged still means reading the steps in between before choosing an app rollback.

## How to do an app rollback on Pilotix today

The Deploy workflow puts live **only the latest `main`** (`deploy.yml` stops when `main` is not the version said yes to).
So going back is a new version of `main` that holds the older code:

1. `git revert <the bad commits>` on a `preview/` branch (never the database step files or their lines in `MIGRATIONS` /
   `PLATFORM_MIGRATIONS`: `test/shopsteps.test.ts` and `test/platformsteps.test.ts` refuse it; the steps stay). A commit
   that holds both code and a step: revert only its code (`git revert --no-commit`, then put the step files back). Checks as
   for any change, then push to `main`.
2. The owner's « Pilotix Deploy » page, his yes, live at 00:00 — or, only when the site cannot wait and the owner asks,
   `gh workflow run deploy.yml -f source=urgent -f sha=<that main>` (CLAUDE.md rule 5).
3. `deploy/update.sh` makes a database backup first, as for every update.

By hand on the server, the owner alone can also run `sudo /opt/pilotix/deploy/update.sh <older main sha>` (the full 40-character sha, a
version that `main` holds): it accepts an older version of `main` (backup first, then that version built and started). The next Deploy puts the latest `main`
back, so the revert of step 1 is still needed.

## How to do a forward fix

(Rehearsed on the shop steps, `MIGRATIONS`; the platform steps, `PLATFORM_MIGRATIONS`, are run the same way: one step's
text sent as one piece, so it is all-or-nothing too, then written down.)

- A failed step: correct the step itself, change its line in the steps test, `db-step-fix: <step name>` in the commit
  message (the deploy refuses a changed line without it). Only for a step that never ran on the server.
- A wrong step: a new step at the end (`migrations/<next>_…` + its line in `MIGRATIONS`, or `p0xx_…` in
  `PLATFORM_MIGRATIONS`), with `IF EXISTS` / `IF NOT EXISTS`, that repairs what the wrong one did.
- A step that rewrites every order is **slow**: rehearsed, `UPDATE orders` over 2,417 demo orders took about 48 s (the
  order triggers run per row). On the live shops that is minutes; `deploy/install.sh` waits for a running `ALTER TABLE`
  before restarting the server, but the site is paused meanwhile. Prefer a fix that touches only the rows concerned.

## Rehearsal record

| Date | Today's version → older version | Result | Times |
|---|---|---|---|
| 15 Dec 2026 | 4c520b329 → 2ba85ef2c (one step between: `167_chat_profile`, additive) | App rollback OK: the older version started on the newer database (« Database is up to date »), read the demo shop's orders (about 2,400), wrote and confirmed one, the shipped smoke-test order still shipped; no step undone (167 shop + 47 platform steps before and after). Forward fix OK: (A) a failing step left nothing behind, was not written down, and its corrected version ran once; (B) a wrong step stayed after an app rollback and was repaired by a new step at the end, both written down. The older version then started again on the fixed database (unknown step names do not stop it), and today's version came back (roll forward) and read and wrote | each start (steps + server up) 3–4 s on this PC; building the older version 49 s (the server builds its own, about 3–5 min per update); forward-fix step over every order 48 s; whole rehearsal 218 s |

Since that run the script also refuses a server already answering on its port or one that did not stop (it would test
the wrong version), gives the programs it starts only its own variables (`env -i`: no key of the caller's shell), lets
`rollback-steps.cjs` run only on its own database (127.0.0.1:55443, started by the script), flags more kinds of lines,
and writes the journeys into its report. Not run again after these guards (no Docker on the PC that day): the next
rehearsal, `bash scripts/rollback-rehearsal.sh`, checks them.

The server's own times are those of an update (`deploy.yml`, about 3–5 minutes, the site paused while the server
restarts): an app rollback costs one update.
