// Call recording: a phone whose clock is wrong (12 Dec 2026, the owner: « fix everything » after the check of the
// recordings). The app now says how far the phone's clock is from Pilotix's: the call is kept at its real time
// (started_at), and the phone's own time of the call (phone_at) says which call it is when the app sends it again.
// A new empty column and its index: nothing already there changes. Safe to run on any server (IF NOT EXISTS).
export default `
ALTER TABLE call_recordings ADD COLUMN IF NOT EXISTS phone_at timestamptz;
CREATE UNIQUE INDEX IF NOT EXISTS call_recordings_phone_at ON call_recordings (profile_id, phone_at);
`;
