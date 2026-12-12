// « Ce qui manque » on an SAV ticket (the owner, 12 Dec 2026: « we never guess so the one who entered the ticket should
// enter the qty and choose the original variant product for that part »): the lines of the order a « Pièce ou article
// manquant » ticket names — the whole article (how many) or its parts (each with its quantity) — as the person who
// made the ticket typed them (shared › SavMissingLine). Empty on the old tickets: nothing is filled in for them.
// Safe on any server.
export default `
ALTER TABLE complaints ADD COLUMN IF NOT EXISTS missing jsonb;
`;
