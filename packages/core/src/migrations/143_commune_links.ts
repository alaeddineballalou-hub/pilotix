// Communes « 0 faute » (the owner, 30 Nov 2026: the five locks).
//  - orders.commune_code: the order's commune as its number in the official list (law 26-06, 69 wilayas, 1,541
//    communes; packages/shared/geo.ts › COMMUNE_LIST.code), filled when the order is saved and every night for the
//    ones written before (modules/communelinks.ts › fillCommuneCodes). The commune's name stays what it was: the number
//    sits beside it.
//  - courier_communes: each delivery company's own commune for each official commune (a company that gives its list by
//    API: ZR, Yalidine, Ecotrack…). One line per company and commune: the company's commune (its id and name), how it
//    was linked (« auto »: Pilotix alone, two proofs agreeing; « hand »: a person, kept as it is; « flag »: the company
//    said the commune is wrong, a person links it again) and its state (« ok »,
//    « check »: a person links it once, « none »: the company has no such commune, « gone »: it no longer has the one it
//    was linked to). A parcel leaves only with an « ok » line's commune (couriers/load.ts).
// Safe to run on any server (IF NOT EXISTS). On the live server delivery_companies already has its shop-scoped key
// (shop_id, id): the link to it is made with shop_id there (as 123_inbox); a new or legacy schema uses the plain key,
// which tenantization converts along with the rest (shop_id, the key, the indexes) like every other table.
export default `
ALTER TABLE orders ADD COLUMN IF NOT EXISTS commune_code integer;
-- the two views keep exactly the columns of orders, read with the reader's own filter (as 128_agency_sav: never a
-- moment where one shop's reading shows another's rows)
CREATE OR REPLACE VIEW sales WITH (security_invoker = on) AS SELECT * FROM orders WHERE NOT is_exchange;
CREATE OR REPLACE VIEW ticket_parcels WITH (security_invoker = on) AS SELECT * FROM orders WHERE is_exchange;
CREATE TABLE IF NOT EXISTS courier_communes (
  company_id   bigint      NOT NULL,
  commune_code integer     NOT NULL,
  wilaya_id    integer     NOT NULL,
  how          text        NOT NULL DEFAULT 'auto',
  state        text        NOT NULL DEFAULT 'check',
  ext_id       text,
  ext_name     text,
  ext_ar       text,
  why          text,
  by_id        bigint,
  checked_at   timestamptz NOT NULL DEFAULT now(),
  changed_at   timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (company_id, commune_code)
);
DO $cc$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conrelid = 'courier_communes'::regclass AND conname = 'courier_communes_company_id_fkey'
  ) THEN
    IF EXISTS (
      SELECT 1 FROM pg_attribute
      WHERE attrelid = 'delivery_companies'::regclass AND attname = 'shop_id' AND NOT attisdropped
    ) THEN
      ALTER TABLE courier_communes ADD COLUMN IF NOT EXISTS shop_id integer NOT NULL DEFAULT public.px_shop_id();
      ALTER TABLE courier_communes ADD CONSTRAINT courier_communes_company_id_fkey
        FOREIGN KEY (shop_id, company_id) REFERENCES delivery_companies(shop_id, id) ON DELETE CASCADE;
    ELSE
      ALTER TABLE courier_communes ADD CONSTRAINT courier_communes_company_id_fkey
        FOREIGN KEY (company_id) REFERENCES delivery_companies(id) ON DELETE CASCADE;
    END IF;
  END IF;
END $cc$;
CREATE INDEX IF NOT EXISTS courier_communes_wilaya ON courier_communes (company_id, wilaya_id);
CREATE INDEX IF NOT EXISTS courier_communes_state ON courier_communes (company_id, state);
`;
