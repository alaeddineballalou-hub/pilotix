// Call recording, step 1: each person's phone check (the owner, 11 Dec 2026: « A and the app check »). One line per
// person: his phone's last check in the Pilotix app (ok / blocked and why / iPhone), the phone's make and model, Android's
// version and its calling app, and when. Never a phone number or a file name. The line goes with its account (deleted
// with it), linked as the bell's lines are (123_inbox). A new, empty table: nothing already there changes. Safe to run on
// any server (IF NOT EXISTS).
export default `
CREATE TABLE IF NOT EXISTS phone_checks (
  profile_id  bigint PRIMARY KEY,
  status      text NOT NULL CHECK (status IN ('ok', 'blocked', 'iphone')),
  reason      text CHECK (reason IS NULL OR reason IN ('google_dialer', 'no_recording', 'unreadable')),
  brand       text,
  model       text,
  os          text,
  dialer      text,
  dialer_name text,
  app_build   integer,
  folder      text,
  ext         text,
  checked_at  timestamptz NOT NULL DEFAULT now()
);
-- On an upgrade, profiles already has a shop-scoped key. Fresh and legacy schemas
-- still use the original key, which tenantization converts along with this foreign key.
DO $pc$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conrelid = 'phone_checks'::regclass AND conname = 'phone_checks_profile_id_fkey'
  ) THEN
    IF EXISTS (
      SELECT 1 FROM pg_attribute
      WHERE attrelid = 'profiles'::regclass AND attname = 'shop_id' AND NOT attisdropped
    ) THEN
      ALTER TABLE phone_checks ADD COLUMN IF NOT EXISTS shop_id integer NOT NULL DEFAULT public.px_shop_id();
      ALTER TABLE phone_checks ADD CONSTRAINT phone_checks_profile_id_fkey
        FOREIGN KEY (shop_id, profile_id) REFERENCES profiles(shop_id, id) ON DELETE CASCADE;
    ELSE
      ALTER TABLE phone_checks ADD CONSTRAINT phone_checks_profile_id_fkey
        FOREIGN KEY (profile_id) REFERENCES profiles(id) ON DELETE CASCADE;
    END IF;
  END IF;
END $pc$;
`;
