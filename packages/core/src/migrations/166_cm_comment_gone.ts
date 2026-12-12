// Pilot Comments: a comment deleted on Facebook or Instagram leaves Pilotix (the owner, 12 Dec 2026, his choice 5):
// when it went (deleted_at: Facebook says it at once, Instagram is checked every few minutes, gone_checked_at), and a
// comment hidden directly on Facebook (meta_hidden_at: « Masqué directement sur Facebook »). Only new columns and an
// index: nothing changes in what is there.
export default `
ALTER TABLE cm_comments ADD COLUMN IF NOT EXISTS deleted_at TIMESTAMPTZ;
ALTER TABLE cm_comments ADD COLUMN IF NOT EXISTS meta_hidden_at TIMESTAMPTZ;
ALTER TABLE cm_comments ADD COLUMN IF NOT EXISTS gone_checked_at TIMESTAMPTZ;
CREATE INDEX IF NOT EXISTS cm_comments_ig_check ON cm_comments (gone_checked_at NULLS FIRST) WHERE channel = 'instagram' AND deleted_at IS NULL;
`;
