// An agency's charges of a month (the owner, 9 Dec 2026: the Directeur takes « salaire + 30 % from net profit after all
// charge »; 10 Dec: the charges are typed by the agency — rent, internet, phone credit…): Paie et tarifs › Charges.
// The month's net profit (modules/agencyprofit.ts) takes them off. New table only; nothing else changes. Safe to run on
// any server (IF NOT EXISTS).
export default `
CREATE TABLE IF NOT EXISTS agency_charges (
  id         bigint      GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  month      text        NOT NULL CHECK (month ~ '^[0-9]{4}-(0[1-9]|1[0-2])$'),
  label      text        NOT NULL CHECK (length(label) BETWEEN 1 AND 80),
  amount     integer     NOT NULL CHECK (amount > 0),
  note       text,
  created_by bigint,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS agency_charges_month ON agency_charges (month);
`;
