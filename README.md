# artifact-devpage — plain words for the « Development Pilotix » page

Data only, no code, never merged into `main` (no CI runs here).

`words.json` holds the plain-words line the owner reads for each task (`tasks`), each question (`decisions`) and each
part of the plan (`sections`). `hash` is the plan text the line was written for: `scripts/devpage-state.mjs --words`
uses a line only for that text and lists the rest in `missing`. The hourly scheduled task « Pilotix — page
Développement » writes the missing lines here. See `docs/autopilot/RUNNER.md` §10 on `main`.
