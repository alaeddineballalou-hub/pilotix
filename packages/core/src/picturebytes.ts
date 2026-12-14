// What a picture really is: its first bytes say it, never its name and never the type it was sent as (ledger P1-07d,
// docs/security-quickwins.md §3). One rule for every picture Pilotix keeps from a screen: the shop's logo, a product's
// or a colour's photo (the landing pages serve it, landing.ts › productPhotoFile), the SAV / « Erreur de qui ? » photos,
// the Studio's small copies, and the files an AI assistant sends (photo-prepare.ts › photoKind). No Node-only API: the
// browser build reads this file too.

export type PictureKind = 'jpeg' | 'png' | 'webp' | 'gif';

/** the picture's kind from its first bytes (null: not a JPEG, PNG, WebP or GIF picture) */
export function pictureKind(b: Uint8Array): PictureKind | null {
  if (b.length >= 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return 'jpeg';
  if (b.length >= 8 && b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47 && b[4] === 0x0d && b[5] === 0x0a && b[6] === 0x1a && b[7] === 0x0a) return 'png';
  if (b.length >= 12 && String.fromCharCode(b[0], b[1], b[2], b[3]) === 'RIFF' && String.fromCharCode(b[8], b[9], b[10], b[11]) === 'WEBP') return 'webp';
  if (b.length >= 6 && /^GIF8[79]a$/.test(String.fromCharCode(b[0], b[1], b[2], b[3], b[4], b[5]))) return 'gif';
  return null;
}

/** the first bytes of a data: URL's base64 data (empty when it is not base64 data) */
function firstBytes(url: string): Uint8Array {
  const m = /^data:[^,]*;base64,([A-Za-z0-9+/]{4,16})/.exec(url);
  if (!m) return new Uint8Array();
  try {
    const s = atob(m[1].slice(0, m[1].length - (m[1].length % 4)));
    return Uint8Array.from(s, (c) => c.charCodeAt(0));
  } catch {
    return new Uint8Array();
  }
}

/** the kind of picture a data:…;base64,… URL holds, by its bytes (null: not a picture, or not base64 data) */
export function dataUrlPictureKind(url: string): PictureKind | null {
  return pictureKind(firstBytes(url));
}

/** true when the data URL's bytes are one of these kinds (the type written in front of the data is not trusted) */
export function pictureOk(url: string, kinds: readonly PictureKind[]): boolean {
  const k = dataUrlPictureKind(url);
  return k !== null && kinds.includes(k);
}

/** the pictures a product, a colour or a size may keep as a data: URL (the types landing.ts › productPhotoFile serves) */
export const PRODUCT_PHOTO_KINDS: readonly PictureKind[] = ['png', 'jpeg', 'webp', 'gif'];
const PRODUCT_PHOTO_DATA = /^data:image\/(?:png|jpeg|webp|gif);base64,/;

/**
 * A product's / variant's photo as the form sends it: a link, a drawing (data:image/svg+xml, the demo's) or a picture.
 * Only a picture the landing pages serve as a file (data:image/png|jpeg|webp|gif;base64) has its bytes checked; the
 * photo it already has passes as it is (a photo saved before this check is never refused when the form sends it back).
 */
export function productPhotoOk(photo: string | null | undefined, saved: unknown): boolean {
  if (!photo || photo === saved || !PRODUCT_PHOTO_DATA.test(photo)) return true;
  return pictureOk(photo, PRODUCT_PHOTO_KINDS);
}
