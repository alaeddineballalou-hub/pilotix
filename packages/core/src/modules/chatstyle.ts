// How Dellal's messages look before they leave (the owner's report « Dellal: how she talks », 12 Dec 2026, « fix all 11 »):
// one alphabet per message (the customer's), plain text (Messenger and Instagram show « ** » and « - » as they are), no
// « khouya/khti » guess, a greeting only once, and few emojis. The AI is asked for all of it (styleNote, the system
// prompt); the small model does not always listen, so these pure functions also apply it to the text itself.

const AR = /[؀-ۿ]/g;
const LA = /[A-Za-zÀ-ÿ]/g;
const count = (s: string, re: RegExp) => (s.match(re) ?? []).length;

export type Script = 'ar' | 'lat' | 'mix' | 'none';

/** Which alphabet a text is written in: Arabic or Latin letters (70 % of its letters or more), a mix, or no letters. */
export function scriptOf(text: string): Script {
  const a = count(text, AR);
  const l = count(text, LA);
  if (a + l < 3) return 'none';
  if (a / (a + l) >= 0.7) return 'ar';
  if (l / (a + l) >= 0.7) return 'lat';
  return 'mix';
}

/** A customer's words, without Pilotix's own labels (« [photo] … », « [message vocal …] »). */
const ownWords = (t: string) => (/^\s*\[/.test(t) ? '' : t);

/** The alphabet the customer writes in: his last three messages with words, read together. */
export function customerScript(said: string[]): Script {
  const words = said.map(ownWords).filter((t) => count(t, AR) + count(t, LA) >= 3);
  return scriptOf(words.slice(-3).join(' '));
}

/** Words in the other alphabet than the message's own (« Pour le توصيل à Tébessa » has 1). */
export function foreignWords(text: string): number {
  const main = scriptOf(text);
  if (main !== 'ar' && main !== 'lat') return 0;
  const words = text.split(/\s+/).filter(Boolean);
  return words.filter((w) => (main === 'lat' ? count(w, AR) > 0 : count(w, LA) >= 2 && !/^(DA|stop|desk|ok)$/i.test(w.replace(/[^A-Za-zÀ-ÿ]/g, '')))).length;
}

/** Plain text: no « **bold** », no « - » or « • » list marks, no « # » titles. The lines and the words stay. */
export function plainChat(text: string): string {
  return text
    .replace(/\*\*(.+?)\*\*/gs, '$1')
    .replace(/__(.+?)__/gs, '$1')
    .replace(/\*\*/g, '')
    .replace(/^[ \t]*(?:[-•–*]|\d+[.)])[ \t]+/gm, '')
    .replace(/^[ \t]*#{1,6}[ \t]+/gm, '')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

/** Both forms at once (« khouya/khti », « خويا/ختي », « monsieur/madame »): a guess shown to the customer, taken out. */
export function dropGenderSlash(text: string): string {
  return tidy(
    text
      .replace(/(?<![\p{L}\p{N}])(?:khouya|kho|monsieur)\s*\/\s*(?:khti|okhti|madame)(?![\p{L}\p{N}])/giu, '')
      .replace(/(?<![\p{L}\p{N}])(?:khti|okhti|madame)\s*\/\s*(?:khouya|kho|monsieur)(?![\p{L}\p{N}])/giu, '')
      .replace(/(?:خويا|خويه)\s*\/\s*(?:ختي|أختي|اختي)/gu, '')
      .replace(/(?:ختي|أختي|اختي)\s*\/\s*(?:خويا|خويه)/gu, ''),
  );
}

const EMOJI = /\p{Extended_Pictographic}(?:️|‍\p{Extended_Pictographic}|[\u{1F3FB}-\u{1F3FF}])*️?/gu;
export const hasEmoji = (t: string) => new RegExp(EMOJI.source, 'u').test(t);

/** Few emojis: none when one of her last messages had one, else the first one only. */
export function capEmojis(text: string, recentHadEmoji: boolean): string {
  let seen = false;
  const out = text.replace(new RegExp(EMOJI.source, 'gu'), (m) => {
    if (recentHadEmoji || seen) return '';
    seen = true;
    return m;
  });
  return out === text ? text : tidy(out) || text;
}

/** A greeting at the start of a message (« Salam khouya 😊 », « Wa 3likoum salam, », « السلام عليكم ، »). */
const GREETING =
  /^\s*(?:(?:wa\s*)?(?:3|a)?(?:alikoum|likoum|alaykoum)\s+(?:e?s?salam)|salam(?:\s+(?:3likoum|alikoum|alaykoum|3alaykoum))?|slm|bonjour|bonsoir|salut|coucou|hello|ahlan(?:\s+wa\s+sahlan)?|وعليكم\s+السلام|السلام\s+عليكم|سلام(?:\s+عليكم)?|أهلا|اهلا)(?![\p{L}\p{N}])(?:[\s,،]+(?:khouya|khti|kho|madame|monsieur|خويا|ختي|أختي|اختي)(?![\p{L}\p{N}]))?(?:[\s,،!.:؛]|\p{Extended_Pictographic}|️)*/iu;

/** Words in a customer's message that greet (then a « wa 3likoum salam » back is polite, not a repeat). */
export const greets = (t: string) => /(?<![\p{L}])(salam|slm|bonjour|bonsoir|salut|السلام|سلام|ahlan|أهلا|اهلا)(?![\p{L}])/iu.test(t);

/** No « Salam » again in a chat Dellal already greeted, unless the customer greets her again. */
export function greetOnce(text: string, greeted: boolean, customerGreets: boolean): string {
  if (!greeted || customerGreets) return text;
  const m = text.match(GREETING);
  if (!m || !m[0].trim()) return text;
  const rest = text.slice(m[0].length).trim();
  if (rest.length < 3) return text;
  return /^[a-zà-ÿ]/.test(rest) ? rest[0].toUpperCase() + rest.slice(1) : rest;
}

/** A « wa 3likoum salam » answers a salam: to a customer who did not greet, it becomes « Mar7ba bik » (owner's review,
 * 12 Dec 2026: « Wa 3likoum salam » to « Prix », « شحال », « . »). */
const REPLY_SALAM = /^\s*(?:(?:wa\s*)?(?:3|a)?(?:alikoum|likoum|alaykoum)\s+(?:e?s?salam)|و?عليكم\s+السلام)(?![\p{L}\p{N}])/iu;
export function noUnaskedSalam(text: string, customerGreets: boolean): string {
  if (customerGreets) return text;
  const m = text.match(REPLY_SALAM);
  if (!m) return text;
  const rest = text.slice(m[0].length);
  return (scriptOf(text) === 'ar' ? 'مرحبا بيك' : 'Mar7ba bik') + rest;
}

/** Calling the customer « khouya » or « khti » guesses man or woman: with a woman's name « khti », else neither (owner's
 * review, 12 Dec 2026: « Khouya » to women, « khti » to men). */
const ADDRESS = /(?<![\p{L}\p{N}])(?:khouya|khoya|khouia|kho|khti|okhti|خويا|خوي|ختي|اختي|أختي)(?![\p{L}\p{N}])/giu;
export function dropAddress(text: string, woman: boolean): string {
  const out = text.replace(ADDRESS, (w) => (woman ? (/[\u0600-\u06FF]/.test(w) ? 'ختي' : 'khti') : ''));
  if (out === text) return text;
  const t = tidy(out.replace(/^\s*[,،]\s*/, '').replace(/([,،])\s*[,،]/g, '$1'));
  return /^[a-zà-ÿ]/.test(t) && /^[A-ZÀ-Ý]/.test(text.trim()) ? t[0].toUpperCase() + t.slice(1) : t;
}

/** Spaces left by a word taken out: no double space, no space before « , » or « . ». */
function tidy(t: string): string {
  return t
    .replace(/[ \t]{2,}/g, ' ')
    .replace(/[ \t]+([,.،])/g, '$1')
    .replace(/^[ \t]+|[ \t]+$/gm, '')
    .trim();
}

export interface ChatStyle {
  /** the alphabet the customer writes in */
  script: Script;
  /** Dellal already wrote in this chat in the last 12 hours */
  greeted: boolean;
  /** the customer's newest words greet her */
  customerGreets: boolean;
  /** one of her last three messages had an emoji */
  recentEmoji: boolean;
  /** the customer's first name says « woman » (isWomanName) */
  woman: boolean;
}

/** The message, as it leaves: plain text, no gender guess, one greeting per chat, few emojis. */
export function styleReply(text: string, s: ChatStyle): string {
  const out = capEmojis(dropAddress(greetOnce(noUnaskedSalam(dropGenderSlash(plainChat(text)), s.customerGreets), s.greeted, s.customerGreets), s.woman), s.recentEmoji);
  return out.trim() || text;
}

/** What the AI is told for this one message (after the customer's words, as the follow-ups' note is). */
export function styleNote(s: ChatStyle, name: string | null): string {
  const lines = [
    s.script === 'ar'
      ? 'Le client écrit en lettres arabes : réponds en lettres arabes (darija), sans phrase en lettres latines ; seuls les noms de produits, DA et stop desk peuvent rester en lettres latines.'
      : s.script === 'lat'
        ? 'Le client écrit en lettres latines : réponds en lettres latines (en français s’il écrit en français, sinon en darija avec des chiffres : 3, 7, 9), sans aucun mot en lettres arabes.'
        : 'Le client n’a pas encore écrit de mots (photo, sticker, pièce jointe) : réponds en darija en lettres latines, jamais en anglais.',
    s.woman
      ? `La cliente s’appelle « ${String(name ?? '').slice(0, 40)} » : c’est une femme, formes féminines (khti, raki, -i), jamais khouya.`
      : 'Homme ou femme : si son prénom ou ses messages ne le disent pas clairement, écris au pluriel ou en formes neutres (mar7ba bikom, rakom, tkhallsou), jamais khouya ni khti, jamais « khouya/khti ».',
    s.greeted && !s.customerGreets ? 'Tu as déjà salué ce client : ne commence pas par « Salam » ni par une autre salutation.' : '',
    s.recentEmoji ? 'Pas d’emoji dans ce message.' : 'Un emoji au plus dans ce message.',
    'Texte simple : pas de ** ni de listes à tirets (Messenger et Instagram les montrent tels quels).',
  ];
  return `(Note système : ${lines.filter(Boolean).join(' ')})`;
}

/** The prompt that puts a message in the customer's alphabet when the AI answered in the other one. */
export function alphabetPrompt(reply: string, script: 'ar' | 'lat', customer: string): string {
  return [
    'Message d’un vendeur algérien :',
    '«',
    reply,
    '»',
    '',
    `Dernier message du client : « ${customer.slice(0, 300)} »`,
    '',
    script === 'ar'
      ? 'Réécris ce message en lettres arabes, en darija algérienne simple (pas d’arabe classique). Seuls les noms de produits, DA et stop desk peuvent rester en lettres latines.'
      : 'Réécris ce message en lettres latines : en français si le client écrit en français, sinon en darija algérienne en lettres latines avec des chiffres (3 = ع, 7 = ح, 9 = ق). Aucun mot en lettres arabes.',
    'Même sens, mêmes prix et mêmes chiffres, même longueur. Pas de ** ni de listes. Réponds seulement avec le message réécrit, sans guillemets.',
  ].join('\n');
}

export const ALPHABET_SYSTEM =
  'Tu réécris des messages de vente algériens dans une autre écriture (lettres arabes ou latines). Tu ne changes ni le sens, ni les prix, ni les chiffres, ni les noms de produits, ni le ton.';

/** The numbers of a text, in order (« 5 950 DA » → 5950): a rewrite must keep every one. */
export const numbersOf = (t: string) => (t.match(/\d[\d\s.,]*\d|\d/g) ?? []).map((n) => n.replace(/[\s.,]/g, '')).sort();

/**
 * Meta's own line at the top of a chat opened from a comment (« You are responding to a user comment to a post on your
 * Page. View comment. (…comment_id=…) »): the Page's echo of it is not a reply of the team.
 */
export function isMetaCommentNote(text: string): boolean {
  return /comment_id=\d+/.test(text) && /(responding to a user comment|commentaire d.un utilisateur|répondez à un commentaire|تعليق)/i.test(text);
}
