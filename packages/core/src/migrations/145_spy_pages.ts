// AI Spy: each competitor's Facebook page as Facebook's ad library shows it (the owner, 1 Dec 2026: « can I bring the
// photos of the profile of the competitors », and their likes « next to the name »). One line per page (page_key: its
// Facebook id, or « n:<its name> » for a page without one, as everywhere in AI Spy):
//  - pic: Pilotix's own small copy of its profile photo (data:image/jpeg;base64,…): Facebook's links to pictures expire
//    after a few days. Made by the extension (the user's Chrome) or downloaded by the server (paid sources); pic_at: when.
//  - pic_url: Facebook's last link to that photo, for the server's download (it works a few days).
//  - likes: the page's likes as the library showed them; seen_at: the last time Pilotix saw the page in the library.
// A page with no line: its initials, as before. On the live server (shared tables), tenantization adds shop_id to this
// table and to its key, like every other.
export default `
CREATE TABLE IF NOT EXISTS spy_page (
  page_key  text        PRIMARY KEY,
  page_name text        NOT NULL DEFAULT '',
  pic       text,
  pic_at    timestamptz,
  pic_url   text,
  likes     integer,
  seen_at   timestamptz NOT NULL DEFAULT now()
);
`;
