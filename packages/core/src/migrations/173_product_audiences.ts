// Publicité › Audiences, per product (the owner, 23 Dec 2026: « i wanna exlude the people who bought i product from that
// only product not all product and look like show it too »): the people who received a product, left out of that
// product's ads only (kind « buyers »), and the people who look like them (kind « lookalike »), each on or off, with the
// list Meta made for it. A new table: nothing already there changes. Safe to run on any server (IF NOT EXISTS).
export default `
CREATE TABLE IF NOT EXISTS ad_product_audiences (
  product_id bigint      NOT NULL,
  kind       text        NOT NULL,
  is_on      boolean     NOT NULL DEFAULT false,
  meta_id    text,
  size       integer     NOT NULL DEFAULT 0,
  status     text        NOT NULL DEFAULT 'waiting',
  error      text,
  synced_at  timestamptz,
  PRIMARY KEY (product_id, kind),
  CONSTRAINT ad_product_audiences_kind_check CHECK (kind IN ('buyers', 'lookalike'))
);
`;
