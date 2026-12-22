// A confirmed order given to another agent, or another agent manager (the owner, 22 Dec 2026: « Take it back from A, pay
// B »): until now both were paid for it, the first by the pay already made, the second by the next one. One line here each
// time, in the store that holds the order: who held it, who holds it now (the agent, and the agent manager's box), and
// when it moved (`at`). The pay (modules/pay.ts) reads it: the one already paid for it gets it back as a minus line on
// `at`; the new one, whose pay for that period is already made, gets it on `at`. Only from this step on: nothing already
// paid changes.
// On the live server (shared tables), tenantization adds shop_id to this table and to its keys, like pay_takebacks.
export default `
CREATE TABLE IF NOT EXISTS pay_moves (
  id           bigserial   PRIMARY KEY,
  order_id     bigint      NOT NULL,
  from_id      bigint,
  from_manager bigint,
  to_id        bigint,
  to_manager   bigint,
  moved_by     bigint,
  at           timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS pay_moves_at ON pay_moves (at);
CREATE INDEX IF NOT EXISTS pay_moves_order ON pay_moves (order_id, at);
`;
