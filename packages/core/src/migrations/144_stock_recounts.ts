// « Mauvaise quantité » (the owner, 30 Nov 2026: « mark if something was sent with a wrong quantity: we minus the
// quantity and the price so the calculation in Pilotix never mismatches »; the stock: « it goes to errors and asks to
// recalculate the quantity »). The pieces the customer did not get never left the depot, but Pilotix took the order's
// whole quantity out of the stock when the parcel left: each order line concerned (`item_id`) gets one line here, shown
// in Dépôt › Erreurs de livraison, until the depot counts that product on its shelf (`counted`); the stock is then set to
// what was counted (a « count » movement), with what Pilotix showed before (`stock_before`). `ordered`: the line's pieces
// when it was reported — while the order still says them (the company has not accepted the lower quantity), a return
// puts back only the pieces that really left, and the depot counts that product again (`why` = 'returned', orders.ts).
// On the live server (shared tables), tenantization adds shop_id to this table and to its keys, like every other (no
// link to orders: there its key is (shop_id, id)).
export default `
CREATE TABLE IF NOT EXISTS stock_recounts (
  id           bigserial   PRIMARY KEY,
  order_id     bigint      NOT NULL,
  item_id      bigint      NOT NULL,
  variant_id   bigint      NOT NULL,
  warehouse_id bigint      NOT NULL,
  ordered      integer     NOT NULL,
  missing      integer     NOT NULL,
  why          text        NOT NULL DEFAULT 'wrong_qty',
  created_by   bigint,
  created_at   timestamptz NOT NULL DEFAULT now(),
  stock_before integer,
  counted      integer,
  counted_by   bigint,
  counted_at   timestamptz
);
CREATE INDEX IF NOT EXISTS stock_recounts_open ON stock_recounts (variant_id, warehouse_id) WHERE counted_at IS NULL;
CREATE INDEX IF NOT EXISTS stock_recounts_order ON stock_recounts (order_id);
`;
