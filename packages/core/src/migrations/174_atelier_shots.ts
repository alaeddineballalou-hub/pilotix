// Studio photo › Atelier: each picture Higgsfield made for the shop, so a picture made with credits can be made again
// once for free (the owner, 22 Dec 2026: « pilotix pays », and « OKK » to « once for free, then the next remake costs
// credits »). A remake (free or paid) never gives a free one. Its fingerprint (image_sha) lets a 4-second video start
// only from a picture the Atelier made (the owner, 22 Dec 2026: step 3, Seedance 2.5 with sound). Each video asked of
// Higgsfield is followed by its request (Higgsfield takes a minute or two: the page asks again until it is ready), with
// the credits taken, given back if Higgsfield fails. New tables only: every shop's database takes them the same way;
// safe to run again.
export default `
CREATE TABLE IF NOT EXISTS atelier_shots (
  id         bigserial   PRIMARY KEY,
  product_id bigint      NOT NULL REFERENCES products(id) ON DELETE CASCADE,
  made_at    timestamptz NOT NULL DEFAULT now(),
  made_by    bigint,
  remake     boolean     NOT NULL DEFAULT false,
  free_used  boolean     NOT NULL DEFAULT false,
  image_sha  text
);
CREATE TABLE IF NOT EXISTS atelier_videos (
  id         bigserial   PRIMARY KEY,
  shot_id    bigint      NOT NULL REFERENCES atelier_shots(id) ON DELETE CASCADE,
  request_id text        NOT NULL,
  model      text        NOT NULL,
  seconds    integer     NOT NULL DEFAULT 4,
  status     text        NOT NULL DEFAULT 'making',
  error      text,
  spent      jsonb,
  payer_shop bigint,
  made_by    bigint,
  made_at    timestamptz NOT NULL DEFAULT now(),
  done_at    timestamptz
);
`;
