// R-15 — one answer at a time for one person, whatever the process: the website and the worker (or two copies of the
// website) could each answer the same person at the same moment, two private messages or two answers. Whose turn it is
// is written here for the time of the answer (core › modules/turns.ts): `ends_at` is moved on while the answer is being
// written, so the turn of a process that died ends by itself. A new table only; nothing already there changes. Safe to
// run on any server.
export default `
CREATE TABLE IF NOT EXISTS answer_turns (
  key     text        PRIMARY KEY,
  holder  text        NOT NULL,
  ends_at timestamptz NOT NULL
);
`;
