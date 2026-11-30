// Communes « 0 faute » (the owner, 30 Nov 2026: the five locks).
//  - orders.commune_code: the order's commune as its number in the official list (law 26-06, 69 wilayas, 1,541
//    communes; packages/shared/geo.ts › COMMUNE_LIST.code), filled when the order is saved and every night for the
//    ones written before (modules/communelinks.ts › fillCommuneCodes). The commune's name stays what it was: the number
//    sits beside it.
//  - courier_communes: each delivery company's own commune for each official commune (a company that gives its list by
//    API: ZR, Yalidine, Ecotrack…). One line per company and commune: the company's commune (its id and name), how it
//    was linked (« auto »: Pilotix alone, two proofs agreeing; « hand »: a person, kept as it is) and its state (« ok »,
//    « check »: a person links it once, « none »: the company has no such commune, « gone »: it no longer has the one it
//    was linked to). A parcel leaves only with an « ok » line's commune (couriers/load.ts).
// Safe to run on any server (IF NOT EXISTS). On the live server, tenantization adds shop_id to the new table and to
// its key, like every other.
export default `
ALTER TABLE orders ADD COLUMN IF NOT EXISTS commune_code integer;
CREATE TABLE IF NOT EXISTS courier_communes (
  company_id   bigint      NOT NULL REFERENCES delivery_companies(id) ON DELETE CASCADE,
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
CREATE INDEX IF NOT EXISTS courier_communes_wilaya ON courier_communes (company_id, wilaya_id);
CREATE INDEX IF NOT EXISTS courier_communes_state ON courier_communes (company_id, state);
`;
