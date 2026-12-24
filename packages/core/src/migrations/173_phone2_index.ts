// The second phone gets its index (ledger S-06, docs/slow-queries.md). Opening or saving an order, the search by phone,
// the parcels swapped and the old phones all ask « phone = X OR phone2 = X »: without it PostgreSQL read every order of
// the shop. Few orders have a second phone, so it is small. An index only, no data changes. Safe to run on any server;
// px_tenantize puts shop_id in front of it, like the others.
export default `
CREATE INDEX IF NOT EXISTS orders_phone2 ON orders (phone2) WHERE phone2 IS NOT NULL;
`;
