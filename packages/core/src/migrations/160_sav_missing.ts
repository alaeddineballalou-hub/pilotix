// « Ce qui manque » on an SAV ticket (the owner, 12 Dec 2026: « we never guess so the one who entered the ticket should
// enter the qty and choose the original variant product for that part »): the lines of the order a « Pièce ou article
// manquant » ticket names — the whole article (how many) or its parts (each with its quantity) — as the person who
// made the ticket typed them (shared › SavMissingLine). Empty on the old tickets: nothing is filled in for them.
// And the article's variant a parts line belongs to (the same day: the depot sees « the photo of the original product
// variant »): only shown, never a stock line — the parts leave without a variant, so no stock moves.
// Safe on any server.
export default `
ALTER TABLE complaints ADD COLUMN IF NOT EXISTS missing jsonb;
ALTER TABLE order_items ADD COLUMN IF NOT EXISTS part_variant_id bigint;
`;
