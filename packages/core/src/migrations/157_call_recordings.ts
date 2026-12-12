// Call recording, step 2 (the owner, 11 Dec 2026): the recordings of the agents' calls with their own clients, made by
// the phone's own recorder and sent by the Pilotix Android app. Each recording lives in the space of the person who
// called: a store's agents in the store, a confirmation agency's agents in the agency (store_id: the seller's store whose
// order it was; the seller's people never hear the agency's calls). The sound itself is in Pilotix's private R2 bucket
// (key); the browser preview keeps it here (data). Kept 30 days, then deleted (modules/callrec.ts › purge).
//  - call_recording_parts: the pieces of a long recording still arriving, removed once it is whole.
//  - call_listens: who listened to which call, and when (only the administrator sees it). It keeps what it shows (the
//    order, the agent, the call's time), so it stays readable after the recording is deleted.
// New, empty tables: nothing already there changes. Safe to run on any server (IF NOT EXISTS).
export default `
CREATE TABLE IF NOT EXISTS call_recordings (
  id          bigserial PRIMARY KEY,
  profile_id  bigint      NOT NULL,
  store_id    integer,
  order_id    bigint      NOT NULL,
  order_ref   text        NOT NULL DEFAULT '',
  direction   text        NOT NULL CHECK (direction IN ('out', 'in')),
  started_at  timestamptz NOT NULL,
  seconds     integer     NOT NULL DEFAULT 0 CHECK (seconds >= 0),
  bytes       integer     NOT NULL CHECK (bytes > 0),
  ext         text        NOT NULL,
  source      text        NOT NULL CHECK (source IN ('android', 'upload')),
  status      text        NOT NULL DEFAULT 'uploading' CHECK (status IN ('uploading', 'ready')),
  store       text,
  key         text,
  data        text,
  created_at  timestamptz NOT NULL DEFAULT now(),
  UNIQUE (profile_id, started_at)
);
CREATE INDEX IF NOT EXISTS call_recordings_order ON call_recordings (order_id, store_id);
CREATE INDEX IF NOT EXISTS call_recordings_started ON call_recordings (started_at);

CREATE TABLE IF NOT EXISTS call_recording_parts (
  recording_id bigint  NOT NULL REFERENCES call_recordings(id) ON DELETE CASCADE,
  n            integer NOT NULL CHECK (n >= 0),
  data         text    NOT NULL,
  PRIMARY KEY (recording_id, n)
);

CREATE TABLE IF NOT EXISTS call_listens (
  id           bigserial PRIMARY KEY,
  recording_id bigint,
  profile_id   bigint      NOT NULL,
  agent_id     bigint      NOT NULL,
  store_id     integer,
  order_id     bigint      NOT NULL,
  order_ref    text        NOT NULL DEFAULT '',
  call_at      timestamptz NOT NULL,
  at           timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS call_listens_at ON call_listens (at);
`;
