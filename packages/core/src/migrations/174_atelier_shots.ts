// Studio photo › Atelier: each picture Higgsfield made for the shop, so a picture made with credits can be made again
// once for free (the owner, 22 Dec 2026: « pilotix pays », and « OKK » to « once for free, then the next remake costs
// credits »). A remake (free or paid) never gives a free one. Its fingerprint (image_sha) lets a 4-second video start
// only from a picture the Atelier made (the owner, 22 Dec 2026: step 3, Seedance 2.5 with sound). Each video asked of
// Higgsfield is followed by its request (Higgsfield takes a minute or two: the page asks again until it is ready), with
// the credits taken, given back if Higgsfield fails. A made video stays on Higgsfield (status 'ready', ready_at: its cost
// counted once) until the page has it ('done'), so a lost answer or a closed page never loses a paid video; the page
// finds its videos again by their idea (`idea`), and the server settles the forgotten ones every 15 minutes (the
// auditor, 24 Dec 2026). New tables only: every shop's database takes them the same way;
// safe to run again.
// On the live server (shared tables), products' key is already (shop_id, id): the link to the product is made with
// shop_id there (like 142_spy_per_product). A fresh or older database still has the original key, which tenantization
// converts later.
export default `
CREATE TABLE IF NOT EXISTS atelier_shots (
  id         bigserial   PRIMARY KEY,
  product_id bigint      NOT NULL,
  made_at    timestamptz NOT NULL DEFAULT now(),
  made_by    bigint,
  remake     boolean     NOT NULL DEFAULT false,
  free_used  boolean     NOT NULL DEFAULT false,
  image_sha  text
);
DO $ateliershots$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conrelid = 'atelier_shots'::regclass AND conname = 'atelier_shots_product_id_fkey'
  ) THEN
    IF EXISTS (
      SELECT 1 FROM pg_attribute
      WHERE attrelid = 'products'::regclass AND attname = 'shop_id' AND NOT attisdropped
    ) THEN
      ALTER TABLE atelier_shots ADD COLUMN IF NOT EXISTS shop_id integer NOT NULL DEFAULT public.px_shop_id();
      ALTER TABLE atelier_shots ADD CONSTRAINT atelier_shots_product_id_fkey
        FOREIGN KEY (shop_id, product_id) REFERENCES products(shop_id, id) ON DELETE CASCADE;
    ELSE
      ALTER TABLE atelier_shots ADD CONSTRAINT atelier_shots_product_id_fkey
        FOREIGN KEY (product_id) REFERENCES products(id) ON DELETE CASCADE;
    END IF;
  END IF;
END $ateliershots$;
CREATE TABLE IF NOT EXISTS atelier_videos (
  id         bigserial   PRIMARY KEY,
  shot_id    bigint      NOT NULL REFERENCES atelier_shots(id) ON DELETE CASCADE,
  request_id text        NOT NULL,
  model      text        NOT NULL,
  seconds    integer     NOT NULL DEFAULT 4,
  status     text        NOT NULL DEFAULT 'making',
  error      text,
  spent      jsonb,
  payer_shop bigint,
  made_by    bigint,
  idea       text,
  made_at    timestamptz NOT NULL DEFAULT now(),
  ready_at   timestamptz,
  done_at    timestamptz
);
CREATE INDEX IF NOT EXISTS atelier_videos_open ON atelier_videos (status, made_at) WHERE status IN ('making', 'ready');
`;
