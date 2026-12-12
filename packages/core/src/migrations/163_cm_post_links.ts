// Pilot Comments finds the product of a post by its link (the owner, 12 Dec 2026: « check always the link on the post
// and get the product and talk about it »): each post keeps the link it was read with, when it was read (once) and how
// its product was found; each ad keeps the post Meta shows it with (« effective_object_story_id »), so a comment under
// an ad gets that ad's product. Only new columns and an index: nothing changes in what is there.
export default `
ALTER TABLE cm_posts ADD COLUMN IF NOT EXISTS link TEXT;
ALTER TABLE cm_posts ADD COLUMN IF NOT EXISTS link_read_at TIMESTAMPTZ;
ALTER TABLE cm_posts ADD COLUMN IF NOT EXISTS product_from TEXT;
ALTER TABLE ads ADD COLUMN IF NOT EXISTS story_id TEXT;
CREATE INDEX IF NOT EXISTS ads_story_id_idx ON ads (story_id) WHERE story_id IS NOT NULL;
`;
