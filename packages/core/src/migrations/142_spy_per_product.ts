// AI Spy per product (the owner, 30 Nov 2026: « what I save I save per product, do not mix products with each other,
// even shops »). A shop is a competitor of a product on its own: Prix Choc Bébé can be a competitor of the stroller and of
// the travel cot, each with its own list. A shop becomes one by sorting the new ads of « Tous » (modules/spy.ts › sortAds):
//  - Identique / Similaire: a competitor of this product; Autre produit: of the product chosen;
//  - « On ne l'a pas »: the ad stays on the shop's own page (spy_shop), on no product of the shop;
//  - « Pas intéressé »: the ad is gone for good (tag 'other'), even when its shop edits it later.
// spy_ads.sorted_at: when a person sorted the ad (null: not yet). spy_ads.changed: what changed since Pilotix last saw the
// ad (its text, link or price), shown as « Modifiée ». spy_ads.kept_at: « Garder » (a person saved this ad for this
// product; null: not saved). spy_watch.niche: the product's niche as the shop set it (null:
// Pilotix puts the product in a niche from its name).
// The pages followed before (spy_follow, one product each) become competitors of their product in the app itself, one
// shop at a time (spy.ts › movedFollows): no data is moved here.
// On the live server (shared tables), products' key is already (shop_id, id): the link to the product is made with
// shop_id there (like 123_inbox). A fresh or older database still has the original key, which tenantization converts later.
export default `
CREATE TABLE IF NOT EXISTS spy_comp (
  product_id bigint      NOT NULL,
  page_key   text        NOT NULL,
  page_name  text        NOT NULL DEFAULT '',
  how        text        NOT NULL DEFAULT 'manual',
  in_search  boolean     NOT NULL DEFAULT false,
  created_by bigint,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (product_id, page_key)
);
DO $spycomp$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conrelid = 'spy_comp'::regclass AND conname = 'spy_comp_product_id_fkey'
  ) THEN
    IF EXISTS (
      SELECT 1 FROM pg_attribute
      WHERE attrelid = 'products'::regclass AND attname = 'shop_id' AND NOT attisdropped
    ) THEN
      ALTER TABLE spy_comp ADD COLUMN IF NOT EXISTS shop_id integer NOT NULL DEFAULT public.px_shop_id();
      ALTER TABLE spy_comp ADD CONSTRAINT spy_comp_product_id_fkey
        FOREIGN KEY (shop_id, product_id) REFERENCES products(shop_id, id) ON DELETE CASCADE;
    ELSE
      ALTER TABLE spy_comp ADD CONSTRAINT spy_comp_product_id_fkey
        FOREIGN KEY (product_id) REFERENCES products(id) ON DELETE CASCADE;
    END IF;
  END IF;
END $spycomp$;
CREATE INDEX IF NOT EXISTS spy_comp_page ON spy_comp (page_key);

CREATE TABLE IF NOT EXISTS spy_shop (
  page_key   text        PRIMARY KEY,
  page_name  text        NOT NULL DEFAULT '',
  created_by bigint,
  created_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE spy_ads ADD COLUMN IF NOT EXISTS sorted_at timestamptz;
ALTER TABLE spy_ads ADD COLUMN IF NOT EXISTS changed jsonb;
ALTER TABLE spy_ads ADD COLUMN IF NOT EXISTS kept_at timestamptz;
ALTER TABLE spy_watch ADD COLUMN IF NOT EXISTS niche text;
`;
