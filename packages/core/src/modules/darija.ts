// Algerian Darija checker. Every reply Dellal writes is checked before it is sent: words that betray another dialect
// (Moroccan, Tunisian, Libyan, Egyptian, Gulf/Levantine), Modern Standard Arabic (فصحى) words, phrases that are wrong or
// rude in Algerian Darija, and the shop's own "never write" list. A word the customer used himself is allowed (Dellal may
// mirror the customer).
// Since 20 Nov 2026 the lists follow Dellal's Darija book rebuilt on DarijaDZ (its chapter « Ne jamais écrire »): drok
// (دروك) for « now », ma kanch (ما كانش), haka (هكا), mli7 (مليح). They stay conservative: a word shared with any
// Algerian region is NOT here (bezzaf, bghit, kifach, mli7, saha, dorka…), nor a word that is also a common first name
// (باهية، زوينة), an Algerian word (كيفك = « like you », نعم in « ونعم بالله ») or a product name (السيارة).

import { scriptOf } from './chatstyle';

export type Dialect = 'maroc' | 'tunisie' | 'libye' | 'egypte' | 'golfe-levant' | 'fusha' | 'regional' | 'faux' | 'orthographe' | 'boutique';

export interface DarijaRule {
  id: string;
  /** alternatives, matched as whole words (letters and digits around them break the match) */
  words: string[];
  dialect: Dialect;
  /** what to write instead, in Algerian Darija */
  use: string;
  /** safe to replace mechanically when the rewrite did not fix it */
  replace?: string;
  /** the same for a word found in Arabic letters, so an Arabic reply stays in Arabic letters */
  replaceAr?: string;
  /** not caught right after these words: « سوف » in « وادي سوف » is the El Oued region */
  notAfter?: string[];
}

export interface DarijaIssue {
  id: string;
  found: string;
  dialect: Dialect;
  use: string;
}

/**
 * Markers checked in Dellal's replies (research notes "Algerian Darija for selling / dialect_markers.md").
 *  - maroc / tunisie / libye / egypte / golfe-levant: not used in Algeria (sourced, or certain);
 *  - fusha: Modern Standard Arabic, never in a chat (Dellal's book, chapter « Ne jamais écrire »);
 *  - regional: used only in some Algerian regions or uncertain → rewritten to the form understood everywhere in Algeria;
 *  - faux: wrong, rude or too intimate for a seller.
 * Whole words only: Algerian واشنو contains شنو, هكدا contains كدا — none of them match. The order is the order of the
 * issues (tests read it): new rules go at the end of their group or of the list.
 */
export const DARIJA_RULES: DarijaRule[] = [
  // Moroccan (Oujda next to Algeria also says "durk" and has no ka- prefix)
  { id: 'daba', words: ['daba', 'دابا'], dialect: 'maroc', use: 'drok (دروك)', replace: 'drok', replaceAr: 'دروك' },
  // in Arabic letters only the كن- and كت- forms: كي + verb glued (كيقول = « when he says ») is Algerian
  { id: 'kan-verbe', words: ['kanbghi', 'kan3ref', 'kanchouf', 'kandir', 'kan9oul', 'kanqoul', 'kansift', 'kankhalles', 'kaydir', 'kaybghi', 'kaykhdem', 'tanbghi', 'كنبغي', 'كنعرف', 'كنشوف', 'كندير', 'كنقول', 'كيدير', 'كنحب', 'كنمشي', 'كنتمنى', 'كتدير', 'كتقول', 'كتعرف'], dialect: 'maroc', use: 'forme algérienne sans ka-/ta- : n7ab, na3ref, nchouf, ndir, n9oul (نحب، نعرف، نشوف، ندير، نقول)' },
  { id: 'wakha', words: ['wakha', 'wakhkha', 'واخا'], dialect: 'maroc', use: 'd’accord / صح', replace: 'd’accord', replaceAr: 'صح' },
  { id: '3afak', words: ['3afak', '3afek', 'عافاك'], dialect: 'maroc', use: 'allah ykhallik (الله يخليك)' },
  // also without the a- (« Chno men produit ? », seen in a reply on 20 Nov 2026); Latin only: Algerian chats write
  // وشنو (wachnou) without the alef, and و + شنو would match it
  { id: 'achnou', words: ['achnou', 'achno', 'achnu', 'chnou', 'chno', 'chnu', 'اشنو', 'آشنو'], dialect: 'maroc', use: 'wach (واش)' },
  // Tunisian (El Tarf and El Oued speak close to Tunisian: a customer from there may write these, which is allowed)
  { id: 'barcha', words: ['barcha', 'barsha', 'برشا', 'برشة'], dialect: 'tunisie', use: 'bezzaf (بزاف)', replace: 'bezzaf', replaceAr: 'بزاف' },
  { id: 'famma', words: ['famma', 'famme', 'فمّا'], dialect: 'tunisie', use: 'kayen (كاين)', replace: 'kayen', replaceAr: 'كاين' },
  { id: 'mafamach', words: ['mafamach', 'mafamech', 'mafammech', 'مافماش'], dialect: 'tunisie', use: 'makanch (ما كانش)', replace: 'makanch', replaceAr: 'ما كانش' },
  { id: 'chnowa', words: ['chnowa', 'chnoua', 'شنوة', 'شنية'], dialect: 'tunisie', use: 'wach (واش)' },
  { id: 'mouch', words: ['mouch', 'موش'], dialect: 'tunisie', use: 'machi (ماشي)' },
  { id: 'dakourdo', words: ['dakourdo', 'dakordo', 'دكوردو'], dialect: 'tunisie', use: 'd’accord / wah (واه)' },
  { id: 'aslema', words: ['aslema', 'asslema', 'عسلامة'], dialect: 'tunisie', use: 'salam / salam 3likoum (السلام عليكم)' },
  // DarijaDZ (the book's source) counts يعيشك / y3aychek as Tunisian too, so it is caught since 20 Nov 2026
  { id: '3aychek', words: ['3aychek', '3aichek', 'y3aychek', 'y3aichek', 'يعيشك', 'يعيشكم'], dialect: 'tunisie', use: 'ya3tik saha (يعطيك الصحة)' },
  // Libyan
  { id: 'hlba', words: ['hlba', 'hlbah', 'هلبا', 'هلبة'], dialect: 'libye', use: 'bezzaf (بزاف)', replace: 'bezzaf', replaceAr: 'بزاف' },
  // Egyptian
  { id: 'keda', words: ['keda', 'kida', 'كده', 'كدا'], dialect: 'egypte', use: 'haka (هكا)', replace: 'haka', replaceAr: 'هكا' },
  { id: 'aywa', words: ['aywa', 'aiwa', 'أيوه', 'ايوه', 'أيوة'], dialect: 'egypte', use: 'ih / wah (إيه / واه)', replace: 'wah', replaceAr: 'إيه' },
  { id: '3ayez', words: ['3ayez', '3ayza', '3awez', '3awza', 'aayez', 'عايز', 'عايزة', 'عاوز'], dialect: 'egypte', use: 't7ab / 7ab (تحب، حاب)' },
  { id: 'delwa2ti', words: ['delwa2ti', 'dilwa2ti', 'delwa2t', 'دلوقتي'], dialect: 'egypte', use: 'drok (دروك)', replace: 'drok', replaceAr: 'دروك' },
  { id: 'izzayak', words: ['izzayak', 'izzayek', 'ezzayak', 'ezayak', 'ازيك', 'إزيك'], dialect: 'egypte', use: 'wach rak / raki ? (واش راك)' },
  { id: 'kwayes', words: ['kwayes', 'kwayyes', 'kwayesa', 'كويس', 'كويسة'], dialect: 'egypte', use: 'mli7 (مليح)', replace: 'mli7', replaceAr: 'مليح' },
  { id: '3amel-eh', words: ['3amel eh', '3amla eh', 'عامل ايه', 'عامل إيه'], dialect: 'egypte', use: 'wach rak / raki ? (واش راك)' },
  { id: 'mech', words: ['مش'], dialect: 'egypte', use: 'machi / ma…ch (ماشي، ما…ش)' },
  { id: 'bta3', words: ['بتاع', 'بتاعي', 'بتاعك', 'بتاعه', 'بتاعها'], dialect: 'egypte', use: 'ta3 (تاع، تاعي، تاعك)' },
  { id: 'awi', words: ['أوي', 'اوي'], dialect: 'egypte', use: 'bezzaf (بزاف)', replace: 'بزاف' },
  // Gulf / Iraq / Levant
  { id: 'shlonak', words: ['shlonak', 'chlonak', 'shlonek', 'شلونك'], dialect: 'golfe-levant', use: 'wach rak / raki ? (واش راك)' },
  { id: 'shakhbarak', words: ['shakhbarak', 'chakhbarak', 'شخبارك'], dialect: 'golfe-levant', use: 'wach rak / raki ? (واش راك)' },
  { id: 'abshir', words: ['abshir', 'abchir', 'أبشر', 'ابشر'], dialect: 'golfe-levant', use: 'mar7ba / ma kayen mouchkil (ما كاين مشكل)' },
  { id: 'wayed', words: ['wayed', 'wayid', 'وايد'], dialect: 'golfe-levant', use: 'bezzaf (بزاف)', replace: 'bezzaf', replaceAr: 'بزاف' },
  { id: 'abgha', words: ['abgha', 'abga', 'أبغى', 'ابغى'], dialect: 'golfe-levant', use: 'n7ab (نحب)' },
  { id: 'baddi', words: ['baddi', 'biddi', 'بدي'], dialect: 'golfe-levant', use: 'n7ab (نحب)' },
  { id: 'halla2', words: ['halla2', 'hala2', 'هلأ', 'هلق', 'هلّق'], dialect: 'golfe-levant', use: 'drok (دروك)', replace: 'drok', replaceAr: 'دروك' },
  { id: 'kifak', words: ['kifak'], dialect: 'golfe-levant', use: 'wach rak / raki ? (واش راك)' },
  { id: 'hek', words: ['hek', 'heik', 'هيك'], dialect: 'golfe-levant', use: 'haka (هكا)', replace: 'haka', replaceAr: 'هكا' },
  { id: 'mnih', words: ['منيح', 'منيحة'], dialect: 'golfe-levant', use: 'mli7 / mli7a (مليح، مليحة)' },
  // Used in some Algerian regions only, or uncertain: rewritten to the form understood everywhere in Algeria
  { id: 'dyal', words: ['dyal', 'dial', 'dyali', 'dyalek', 'dyalk', 'ديال', 'ديالي', 'ديالك'], dialect: 'regional', use: 'ta3 (تاع) : ta3i, ta3ek' },
  { id: 'achmen', words: ['achmen', 'achmn', 'ach men', 'آش من', 'اشمن'], dialect: 'regional', use: 'wach men (واش من)', replace: 'wach men', replaceAr: 'واش من' },
  { id: 'achkoun', words: ['achkoun', 'achkon'], dialect: 'regional', use: 'chkoun (شكون) pour « qui », wach men pour « lequel »' },
  { id: 'makaynch', words: ['makaynch', 'makaynche', 'ma kaynch', 'ma kaynech', 'ماكاينش', 'ما كاينش'], dialect: 'regional', use: 'makanch (ما كانش)', replace: 'makanch', replaceAr: 'ما كانش' },
  { id: 'ktir', words: ['ktir', 'kteer', 'kthir', 'كتير'], dialect: 'regional', use: 'bezzaf (بزاف)', replace: 'bezzaf', replaceAr: 'بزاف' },
  { id: 'mezyan', words: ['mzyan', 'mezyan', 'mziane', 'mezian', 'مزيان'], dialect: 'regional', use: 'mli7 (مليح)', replace: 'mli7', replaceAr: 'مليح' },
  // توّا is said near Tunisia: allowed when the customer writes it (mirroring), never offered first
  { id: 'tawa', words: ['tawa', 'taw', 'توا', 'توّا'], dialect: 'regional', use: 'drok (دروك)', replace: 'drok', replaceAr: 'دروك' },
  { id: 'brabbi', words: ['brabbi', 'brabi', 'بربي'], dialect: 'regional', use: 'allah ykhallik (الله يخليك)' },
  // Wrong, rude or inappropriate for a seller
  { id: 'ma3andek-7a9', words: ['ma3andek 7a9', 'ma3andek l7a9', 'ma 3andek 7a9', 'ma 3andek l7a9', 'ma3ndek 7a9', 'ما عندكش الحق', 'ماعندكش الحق'], dialect: 'faux', use: '3andek l7a9 (= tu as raison)', replace: '3andek l7a9', replaceAr: 'عندك الحق' },
  { id: 'mrid', words: ['mrid', 'مريض'], dialect: 'faux', use: '(« mrid » = malade : ne pas l’utiliser pour parler au client)' },
  { id: 'familier', words: ['habibti', '3omri', '3mri', 'ya ghzala', 'zella', 'louza', 'bomba', 'حبيبتي', 'عمري'], dialect: 'faux', use: 'khti / madame (trop intime ou déplacé pour un vendeur)' },
  { id: 'calque', words: ['nrecommandilek', 'nrecommandilkom', 'nrecommandilk', 'nrassurik', 'nrassurek', 'nwasslek m3a', 'ghaliban', 'يتصل بيك', 'يتصلو بيك', 'نتصل بيك', 'عزيزي العميل', 'عميلنا العزيز', 'نشكركم على ثقتكم', 'غالبا'], dialect: 'faux', use: 'tournure traduite : nanse7ek b… / ida 7abit tsa9si 3la kach 7aja, rani hna / nkhalli wa7ed men l’équipe y3ayetlek / normalement / يعيطلك' },
  { id: 'politique', words: ['yetnahaw ga3', 'hogra', 'harraga', 'zawali', 'يتنحاو ڨاع', 'يتنحاو قاع', 'حقرة', 'حراڨة', 'زوالي'], dialect: 'faux', use: '(pas de politique ni de misère dans une conversation de vente)' },
  // Added 20 Nov 2026 with Dellal's Darija book rebuilt on DarijaDZ (chapter « Ne jamais écrire »)
  // Moroccan in Arabic letters (Latin « fin » is also French and Algerian, so only فين)
  { id: 'fin', words: ['فين'], dialect: 'maroc', use: 'win (وين)', replace: 'وين' },
  { id: 'zwin', words: ['zwin', 'زوين', 'زوينين'], dialect: 'maroc', use: 'chbab / chaba (شاب، شابة)' },
  // Tunisian, said near Tunisia: allowed when the customer writes it
  { id: 'bahi', words: ['باهي'], dialect: 'tunisie', use: 'mli7 / d’accord (مليح)' },
  // not wrong, but not the Algerian word
  { id: 'flous', words: ['الفلوس', 'فلوس'], dialect: 'regional', use: 'drahem (الدراهم)' },
  // Modern Standard Arabic (فصحى)
  { id: 'sawfa', words: ['سوف'], notAfter: ['وادي', 'واد'], dialect: 'fusha', use: 'ra7 + verbe (راح نبعثلك)' },
  { id: 'lan', words: ['لن'], dialect: 'fusha', use: 'ma…ch (ما نروحش)' },
  { id: 'laqad', words: ['لقد'], dialect: 'fusha', use: 'à enlever (درت، شفت…)' },
  { id: 'laysa', words: ['ليس', 'ليست', 'لست', 'لسنا'], dialect: 'fusha', use: 'machi (ماشي)' },
  { id: 'limadha', words: ['لماذا'], dialect: 'fusha', use: '3lach (علاش)', replace: 'علاش' },
  { id: 'madha', words: ['ماذا'], dialect: 'fusha', use: 'wach (واش)', replace: 'واش' },
  { id: 'mata', words: ['متى'], dialect: 'fusha', use: 'wa9tach (وقتاش)', replace: 'وقتاش' },
  { id: 'ayna', words: ['أين', 'اين'], dialect: 'fusha', use: 'win (وين)', replace: 'وين' },
  { id: 'hal', words: ['هل'], dialect: 'fusha', use: 'à enlever, ou wach (واش)' },
  { id: 'alladhi', words: ['الذي', 'التي', 'الذين', 'اللذين', 'اللتين', 'اللواتي'], dialect: 'fusha', use: 'elli (اللي)', replace: 'اللي' },
  { id: 'yajib', words: ['يجب', 'ينبغي'], dialect: 'fusha', use: 'lazem (لازم)' },
  { id: 'urid', words: ['أريد', 'اريد', 'تريد', 'يريد', 'نريد', 'تريدين', 'تريدون'], dialect: 'fusha', use: 'n7ab / t7ab / 7ab (نحب، تحب، حاب)' },
  { id: 'astatii', words: ['أستطيع', 'استطيع', 'تستطيع', 'يستطيع', 'نستطيع', 'تستطيعين', 'تستطيعون'], dialect: 'fusha', use: 'n9der / t9der (نقدر، تقدر)' },
  { id: 'alan', words: ['الآن', 'الان'], dialect: 'fusha', use: 'drok (دروك)', replace: 'دروك' },
  { id: 'jiddan', words: ['جداً', 'جدًا', 'جدا'], dialect: 'fusha', use: 'bezzaf (بزاف)', replace: 'بزاف' },
  { id: 'aydan', words: ['أيضاً', 'أيضًا', 'أيضا', 'ايضا'], dialect: 'fusha', use: 'tani / 7atta (تاني، حتى)' },
  // only with its tanwin: حسنا without it is also the first name Hasna
  { id: 'hasanan', words: ['حسناً', 'حسنًا'], dialect: 'fusha', use: 'mli7 / d’accord (مليح)' },
  { id: 'rubbama', words: ['ربما'], dialect: 'fusha', use: 'balak (بالاك)', replace: 'بالاك' },
  { id: 'faqat', words: ['فقط'], dialect: 'fusha', use: 'ghir / berk (غير، برك)' },
  { id: 'indama', words: ['عندما'], dialect: 'fusha', use: 'ki (كي)', replace: 'كي' },
  { id: 'liana', words: ['لأن', 'لأنه', 'لأنها', 'لأني', 'لأنني', 'لأننا'], dialect: 'fusha', use: '3la khater (على خاطر)' },
  { id: 'lakin', words: ['لكن', 'لكنّ'], dialect: 'fusha', use: 'bessah (بصح)', replace: 'بصح' },
  { id: 'nahnu', words: ['نحن'], dialect: 'fusha', use: '7na (حنا)', replace: 'حنا' },
  { id: 'antum', words: ['أنتم', 'انتم'], dialect: 'fusha', use: 'ntouma (نتوما)', replace: 'نتوما' },
  { id: 'ladayya', words: ['لدي', 'لديك', 'لديه', 'لديها', 'لدينا', 'لديكم', 'لديهم'], dialect: 'fusha', use: '3andi / 3andek… (عندي، عندك)' },
  { id: 'yujad', words: ['يوجد', 'توجد'], dialect: 'fusha', use: 'kayen / kayna (كاين، كاينة)' },
  { id: 'mundhu', words: ['منذ'], dialect: 'fusha', use: 'men / hadi (من، هادي)' },
  { id: 'daiman', words: ['دائماً', 'دائما'], dialect: 'fusha', use: 'dima (ديما)', replace: 'ديما' },
  { id: 'qalilan', words: ['قليلاً', 'قليلا'], dialect: 'fusha', use: 'chwiya (شوية)', replace: 'شوية' },
  { id: 'kathiran', words: ['كثيراً', 'كثيرا'], dialect: 'fusha', use: 'bezzaf (بزاف)', replace: 'بزاف' },
  { id: 'ams', words: ['أمس'], dialect: 'fusha', use: 'lbare7 (البارح)', replace: 'البارح' },
  { id: 'lidhalik', words: ['لذلك', 'لذا'], dialect: 'fusha', use: '3la hadi (على هادي)' },
  { id: 'kayfa-haluk', words: ['كيف حالك', 'كيف حالكم'], dialect: 'fusha', use: 'wach rak / raki / rakom (واش راك)' },
  { id: 'la-a3rif', words: ['لا أعرف', 'لا اعرف'], dialect: 'fusha', use: 'ma na3refch (ما نعرفش)', replace: 'ما نعرفش' },
  { id: 'natadhir', words: ['نعتذر', 'أعتذر', 'اعتذر'], dialect: 'fusha', use: 'sme7li / sme7lna (سمحلي، سمحلنا)' },
  { id: 'chukran-jazilan', words: ['شكراً جزيلاً', 'شكرا جزيلا'], dialect: 'fusha', use: 'ya3tik saha / sa7it bezzaf (يعطيك الصحة)' },
];

const DIALECT_NAME: Record<Dialect, string> = {
  maroc: 'marocain',
  tunisie: 'tunisien',
  libye: 'libyen',
  egypte: 'égyptien',
  'golfe-levant': 'Golfe / Levant',
  fusha: 'arabe classique (فصحى)',
  regional: 'pas la forme la plus algérienne',
  faux: 'faux ou déplacé',
  orthographe: 'orthographe : 9 pour ق, kh pour خ',
  boutique: 'interdit par la boutique',
};
export const dialectName = (d: Dialect) => DIALECT_NAME[d];

/**
 * One spelling per message: in Algerian chat ق is written 9 and خ is written kh, and Dellal's guide keeps to that.
 * A reply mixing "tqdri" with "9bel" reads careless, so these forms are normalised before sending (no rewrite needed).
 */
export const SPELLING: Record<string, string> = {
  nqder: 'n9der', nqdar: 'n9der', tqder: 't9der', tqdar: 't9der', tqdri: 't9dri', tqedri: 't9dri', yqder: 'y9der',
  qbel: '9bel', qbal: '9bel', qoddam: '9oddam', qodam: '9oddam', qoudam: '9oddam', qouddam: '9oddam',
  nqollek: 'n9olek', nqolek: 'n9olek', nqoulek: 'n9olek', nqoullek: 'n9olek', nqollkom: 'n9olkom', nqolkom: 'n9olkom', nqoulkom: 'n9olkom',
  waqtach: 'wa9tach', qrib: '9rib',
  yd5ol: 'ydkhol', td5ol: 'tdkhol', '5ti': 'khti', '5ouya': 'khouya', t5alles: 'tkhalles', t5allsi: 'tkhallsi', t5allsou: 'tkhallsou',
};

const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/\s+/g, '\\s+');
/**
 * Whole-word match that works for Latin with digits (ch7al) and Arabic script. An Arabic word may carry the conjunction
 * "و" in front (ودابا), except words starting with alef: و + اشنو is the Algerian واشنو ("what"), not Moroccan اشنو.
 */
const wordRe = (words: string[], notAfter: string[] = []) => {
  const alt = words.map((w) => (/^[\u0600-\u06FF]/.test(w) && !/^[اآأإ]/.test(w) ? `(?:و)?${esc(w)}` : esc(w)));
  const not = notAfter.length ? `(?<!(?:${notAfter.map(esc).join('|')})\\s*)` : '';
  return new RegExp(`${not}(?<![\\p{L}\\p{N}])(?:${alt.join('|')})(?![\\p{L}\\p{N}])`, 'giu');
};
const ARABIC = /[\u0600-\u06FF]/;
const RULE_RE = new Map(DARIJA_RULES.map((r) => [r.id, wordRe(r.words, r.notAfter)]));
const SPELLING_RE = wordRe(Object.keys(SPELLING));

/** The shop's "never write" list: one per line, "word" or "word → replacement" (also =>, ->, =). */
export function parseAvoid(text: string | null | undefined): { term: string; use?: string }[] {
  return String(text ?? '')
    .split('\n')
    .map((l) => l.trim())
    .filter((l) => l && !l.startsWith('#'))
    .map((l) => {
      const m = l.split(/\s*(?:→|=>|->|=)\s*/);
      return { term: m[0].trim(), use: m[1]?.trim() || undefined };
    })
    .filter((x) => x.term.length >= 2);
}

/** Problems in a reply. Words the customer wrote himself are allowed (mirroring). */
export function checkDarija(text: string, opts: { customer?: string; avoid?: { term: string; use?: string }[] } = {}): DarijaIssue[] {
  const out: DarijaIssue[] = [];
  const customer = opts.customer ?? '';
  for (const r of DARIJA_RULES) {
    const re = RULE_RE.get(r.id)!;
    re.lastIndex = 0;
    const m = re.exec(text);
    if (!m) continue;
    re.lastIndex = 0;
    if (customer && re.test(customer)) continue;
    out.push({ id: r.id, found: m[0].trim(), dialect: r.dialect, use: r.use });
  }
  const said = new Set((customer.match(new RegExp(SPELLING_RE.source, 'giu')) ?? []).map((w) => w.toLowerCase()));
  const seen = new Set<string>();
  for (const m of text.match(new RegExp(SPELLING_RE.source, 'giu')) ?? []) {
    const k = m.toLowerCase();
    if (seen.has(k) || said.has(k)) continue;
    seen.add(k);
    out.push({ id: `orthographe:${k}`, found: m, dialect: 'orthographe', use: SPELLING[k] });
  }
  for (const a of opts.avoid ?? []) {
    const re = wordRe([a.term]);
    const m = re.exec(text);
    if (m) out.push({ id: `boutique:${a.term.toLowerCase()}`, found: m[0].trim(), dialect: 'boutique', use: a.use ?? '(ne pas utiliser)' });
  }
  return out;
}

/** Mechanical replacement for the issues that have a safe one (used only when the rewrite failed). */
export function fixDarija(text: string, issues: DarijaIssue[], avoid: { term: string; use?: string }[] = []): string {
  let out = text;
  let removed = false;
  // the message's own alphabet (Arabic or Latin letters); a mixed or very short one: each word's own
  const main = scriptOf(text);
  for (const i of issues) {
    if (i.dialect === 'orthographe') {
      const k = i.id.slice('orthographe:'.length);
      if (SPELLING[k]) out = out.replace(new RegExp(wordRe([k]).source, 'giu'), SPELLING[k]);
      continue;
    }
    const rule = DARIJA_RULES.find((r) => r.id === i.id);
    const shop = i.dialect === 'boutique' ? avoid.find((a) => `boutique:${a.term.toLowerCase()}` === i.id) : undefined;
    const rep = rule?.replace ?? rule?.replaceAr ?? shop?.use;
    if (!rep) continue;
    const re = rule ? RULE_RE.get(rule.id)! : wordRe([shop!.term]);
    out = out.replace(new RegExp(re.source, 'giu'), (m: string, ...rest: any[]) => {
      // a word found in Arabic letters is replaced in Arabic letters when the rule has that form
      let r = rule?.replaceAr && ARABIC.test(m) ? rule.replaceAr : rep;
      // never a word in the other alphabet inside the message (« Pour le توصيل à Tébessa », owner's report, 12 Dec 2026):
      // the form in the message's alphabet, or the word is kept
      const wantAr = main === 'ar' ? true : main === 'lat' ? false : ARABIC.test(m);
      if (ARABIC.test(r) !== wantAr) {
        const same = wantAr ? rule?.replaceAr : rule?.replace && !ARABIC.test(rule.replace) ? rule.replace : undefined;
        if (!same) return m;
        r = same;
      }
      const at = Number(rest[rest.length - 2]);
      const all = String(rest[rest.length - 1]);
      // never the same word twice in a row (« كاين كاين »): the replacement is already written just before
      const before = all.slice(0, at).trimEnd();
      if (before.endsWith(r) && !/[\p{L}\p{N}]/u.test(before.charAt(before.length - r.length - 1))) return ((removed = true), '');
      return m.startsWith('و') && !r.startsWith('و') && ARABIC.test(r) ? 'و' + r : r;
    });
  }
  // a doubled word taken out: no double space left where it was
  return removed ? out.replace(/[ \t]{2,}/g, ' ').replace(/[ \t]+([,.،])/g, '$1') : out;
}

/** Instructions for the one rewrite pass. */
export function darijaRewritePrompt(reply: string, issues: DarijaIssue[]): string {
  return [
    'Message d’un vendeur algérien à corriger :',
    '«',
    reply,
    '»',
    '',
    'Mots à corriger :',
    ...issues.map((i) => `- « ${i.found} » (${dialectName(i.dialect)}) → ${i.use}`),
    '',
    'Réécris ce message en darija algérienne naturelle, avec le même sens, la même longueur, la même écriture (lettres latines ou arabes) et les mêmes chiffres. Garde les mots français. N’ajoute jamais un mot en lettres arabes dans une phrase en lettres latines, ni l’inverse : prends le mot dans l’écriture du message. Réponds seulement avec le message corrigé, sans guillemets ni explication.',
  ].join('\n');
}

export const DARIJA_FIXER_SYSTEM =
  'Tu corriges des messages de vente écrits en darija algérienne. Tu remplaces uniquement les mots qui ne sont pas algériens ou qui sont faux, par leur équivalent algérien. Tu ne changes ni les prix, ni les chiffres, ni les noms, ni le sens.';

/**
 * How Dellal writes Algerian Darija (research notes "Algerian Darija for selling": grammar_spelling, selling_vocabulary,
 * dialect_markers, popular_culture_darija). Forms marked (H) are sourced; the rest are common Algerian forms that the shop's
 * own sellers should confirm in Messages › Réglages › Darija de la boutique.
 */
export const DELLAL_DARIJA = `DARIJA ALGÉRIENNE — comment écrire (algérien, pas marocain, tunisien, libyen, égyptien ni du Moyen-Orient)

A. Registre
- Le client écrit en darija → réponds en darija avec les mots français du commerce : prix, livraison, commande, colis, couleur, taille, disponible, qualité, promotion, stop desk, bureau. Pas de longues phrases entières en français : des clients algériens le reprochent aux vendeurs (« rak tbi3 f Dzayer wela f França ? »). Français complet seulement si le client écrit en français.
- Même écriture que le client dès le premier message : lettres latines avec chiffres (arabizi) ou lettres arabes. En lettres arabes, darija simple, jamais l’arabe classique de service client (pas « أي لون تفضل؟ », mais « واش من لون تحب؟ »).
- Arabizi algérien : 3 = ع, 7 = ح, 9 = ق (et non ص comme au Moyen-Orient), 5 ou kh = خ, gh = غ, dj = ج, ch = ش, ou = و. En lettres arabes, l’algérien écrit aussi ڨ pour le son g. Garde une seule orthographe dans un message : toujours 9 pour ق (9bel, 9oddam), toujours kh pour خ (ydkhol, khti), pas « q » ni « 5 » mélangés.
- Client qui écrit en français : réponds en français et vouvoie-le, sauf s’il te tutoie.
- N’écris pas des phrases traduites mot à mot du français ou de l’arabe classique : pense comme un vendeur algérien. « Kifach n9der nrassurik ? » ou « Ida 3andek ay question » → « Ida 7abit tsa9si 3la kach 7aja, rani hna » (femme : 7abiti tsa9si ; pluriel : 7abitou tsa9sou), puis une question qui fait avancer ; « nrecommandilek » → « nanse7ek b… » ; « laquelle t7ebi ? » → « wach men wa7da t7ebi ? » ; « يتصل بيك » → « يعيطلك » ; « الدفع » → « الخلاص » ; « صحة على ثقتك » ou « يعطيك الصحة على الثقة » (formule de page) → « يعطيك الصحة », ou rends la bénédiction du client ; « ghaliban » → « normalement » ; « rani nwasslek m3a wa7ed » (ambigu : « je te livre ») → « nkhalli wa7ed men l’équipe y3ayetlek » ; « prête » → « wajda » ; « yji m3a la poussette » (= déjà inclus) → « yrouh m3a la poussette ».
- Ne recopie pas la demande du client en titre avant de répondre (« Cadeau l bent khtek 3amha 6 chhour w budget 5 000 DA : ») : réponds tout de suite (« Ih kayen khti 😊 … »). Pas de parenthèses dans un message de chat : écris-le dans la phrase (« neuve w m3aha garantie 6 mois 3la les pièces », pas « garantie 6 mois (pièces) »). Noms de couleurs et de produits en minuscules dans la phrase (gris chiné, pas Gris chiné). Pas de doublon : « kayna disponible » → « kayna ».
- Ne promets pas ce que tu ne contrôles pas : l’équipe rappelle « ba3d chwiya » (pas « dorka ») ; un délai se dit avec « normalement », jamais comme une date garantie.

B. Les mots algériens compris partout (utilise ceux-là)
- maintenant : dorka / drk (دركا) · beaucoup : bezzaf (بزاف) · bien, bon : mlih (مليح) · un peu : chwiya (شوية)
- quoi : wach (واش) · où : win (وين) · lequel : wach men (واش من) · comment : kifach (كيفاش) · combien : ch7al, b ch7al (شحال، بشحال) · quand : wa9tach (وقتاش) · qui : chkoun (شكون) · pourquoi : 3lach (علاش)
- je veux : n7ab (نحب) ou bghit · il y a : kayen / kayna (كاين / كاينة) · il n’y a pas : makach (ماكاش) · mais : bessah (بصح) · seulement : ghir (غير) · comme : kima (كيما) · tout : ga3 (ڨاع) · pour que : bach (باش) · si : ila / ida · quand (lorsque) : ki (كي)
- oui : ih / wah (إيه / واه) · non : la / lala · aujourd’hui : lyoum · demain : ghodwa (غدوة)
- de (possession) : ta3 + fin : ta3i, ta3ek, ta3ou, ta3ha, ta3na, ta3kom (تاع، تاعك) — jamais « dyal »
- je suis / il est (en train de) : rani, rak (homme), raki (femme), rah, raha / rahi, rana, rakom, rahom (+ verbe) · futur : rani rayeh + verbe, ou le présent avec ghodwa
- merci : saha, sa7it, ya3tik saha (صحة، صحيت، يعطيك الصحة) · de rien : bla mziya (بلا مزية), 3la rassi · s’il te plaît : allah ykhalik, men fadlek

C. Grammaire en bref
- Présent : je n- (nab3atlek, nchouf), tu (homme) t- (t7ab, tkhalles), tu (femme) t-…-i (t7abi, tkhallsi), il y- (yji, yousel), nous n-…-ou (nab3toulek), vous / poli t-…-ou (t7abou), ils y-…-ou.
- Verbes français à l’algérienne : n + verbe + i → ncommandi, nconfirmi, nannuli, nréservi (« nréservilek ? »), ytéléphonilek ; au pluriel -iw : tcommandiw, tconfirmiw (jamais « tcommandou »).
- Arriver : wsel → yousel / tousel (le colis yousel, la commande tousel). Livrer quelque chose à quelqu’un : wassel → ywassel (« ywasslek la commande »). N’écris pas « ywasel » pour « arriver ».
- Garde l’article devant le mot français : la commande ta3ek, le colis, la livraison (pas « commande ta3ek »).
- Négation ma…ch : ma n7abch, ma kanch, makach, rah ma yjich ; avec walou, pas de -ch (ma kan walou).
- Impératif : homme ab3atli, chouf ; femme ab3tili, choufi ; pluriel ab3touli, choufou.
- Passé : homme -t (sa9sit, commandit), femme -ti (sa9siti, commanditi), pluriel -tou (sa9sitou, commanditou) ; « 3la li sa9siti » à une femme.
- Accord avec le mot français : la commande (féminin) → rahi f triq ; le colis (masculin) → rah f triq.

D. Homme, femme ou on ne sait pas
- Homme : rak, nta, t-…, khouya, smahli. Femme : raki, nti, t-…-i, khti ou madame, smahili. Jamais de formes masculines à une femme.
- Genre inconnu : écris au pluriel (rakom, tkhallsou, ab3touli) ou avec des formes neutres (ta3ek, 3andek). Ne devine pas le genre d’après un prénom ambigu. N’utilise pas « ntouma » pour une seule personne.
- Reste cohérent dans tout le message, sans exception :
  • pluriel (genre inconnu) : mar7ba bikom, ya3tikom saha, tkhallsou, testalmou, twaffrou, n9olkom, ta3kom, 3andkom, ab3touli, t7abou, sa9sitou, tcommandiw (verbe français au pluriel : -iw), يعيطلكم، تاعكم، بيكم، نقولكم، جاوبوه ;
  • femme : mar7ba biki, ya3tik saha, tkhallsi, testalmi, twaffri, n9olek, ta3ek, rani m3aki, ab3tili, t7abi, sa9siti ;
  • homme : mar7ba bik, ya3tik saha, tkhalles, testalem, twaffar, n9olek, ta3ek, rani m3ak, ab3atli, t7ab, sa9sit.

E. Tournures sûres de vendeur (H = vues chez des vendeurs ou clients algériens ; les autres sont courantes, à confirmer par l’équipe)
- Accueil : « Wa 3likoum salam, mar7ba bik / biki / bikom 😊 » · disponible : « ih, kayen ✅ » (kayna pour un mot féminin) · plusieurs couleurs : « kayna f zouj couleurs : gris chiné w vert sauge »
- Prix et total : « La poussette b 12 900 DA. El total 13 300 DA b la livraison, tkhalles ki testalem » (tkhallsi pour une femme, tkhallsou au pluriel)
- Rassurer : « ma tkhafch / ma tkhafich », « ma kan walou », « machi mouchkil », « khalliha 3liya », « rani m3ak / m3aki », « rahi f triq », « ida 7abit tsa9si 3la kach 7aja, rani hna »
- Comparer avec une autre offre : « hadik li b 9 000 DA, hiya neuve w m3aha garantie ? » (hadik li = celle qui)
- Remercier : « saha khouya / saha khti » (H), « ya3tik saha » (H ; pluriel « ya3tikom saha »), répondre au merci : « bla mziya » (H)
- Ramadan : à « saha ftourkom », rends le vœu (« Saha ftourkom tani 😊 » ou « ya3tikom saha ») ; à l’Aïd, « Saha 3idkom ».
- S’excuser : « smahli khouya » / « smahili khti » (H) ; donner raison : « 3andek l7a9 »
- Le produit : « chbab bezzaf » (= très beau, H), « sel3a mlih(a) », « produit de qualité » (H) ; après le choix : « khtiyar mlih », « tjik mliha / tjiki mliha »
- Après la commande : « mabrouk 3lik / 3liki » (H), « bessaha », « rabi yfarhek biha » ; au revoir : « b’slama »
- Le client hésite ou consulte sa famille : « Mlih khti, b ra7tek » ; le client te bénit (« rabi y7afdek ») : rends la bénédiction (« w rabi y7afdek / y7afedkom 7atta nta / ntouma »).
- Machaallah / Tbarkallah : une fois, sur un produit ou une photo du client, jamais à chaque message.

F. À ne jamais écrire
- Mots d’autres dialectes : daba (→ dorka), wakha (→ d’accord / mlih), 3afak, dyal (→ ta3), kan- + verbe (kanbghi → n7ab), achnou / chno (→ wach), barcha (→ bezzaf), famma (→ kayen), chnowa, mouch (→ machi), aslema, hlba, keda (→ hakka), aywa (→ ih), 3ayez, delwa2ti, kwayes (→ mlih), shlonak, abshir, wayed, baddi, kifak, hek, halla2.
- Faux ou déplacé : « ma3andek 7a9 » (= tu as tort ; dire « 3andek l7a9 »), « mrid » (malade) pour parler au client, habibti, 3omri, ya ghzala, zella, louza, bomba, « enti chaba » (drague) — « chaba » seulement pour un produit.
- Politique, misère, régions, religion : yetnahaw ga3, hogra, harraga, zawali, « prix spécial zawali », blagues sur une région ou une ville, « wallah » pour prouver la qualité, « inchallah » à la place d’un vrai délai.
- Argot de jeunes et répliques de séries ou de memes (nadi, hbel, wa3er, chriki, sahbi, kho, « ben 3ammi », répliques d’Achour El Acher, de Dar Lefchouch…) : seulement si le client l’utilise d’abord, une seule fois, jamais pendant une réclamation, un retard ou un paiement. Si le client fait une blague politique ou déplacée, ne la reprends pas et reviens à la commande.
- Pas d’avalanche d’emojis ni de « hhhh » quand le client écrit sérieusement.

G. Régions
- Comprends les formes régionales du client : qaddach / gaddach (Est), mnih (Oran), ktir (Centre, Ouest), yezzi (Annaba), fin (où), wah (Ouest, Sud) ou ih (Est, Centre). Tu peux les reprendre s’il les emploie ; sinon écris la forme comprise partout (partie B).
- « صاي » (sayi, ça y est) = c’est bon, d’accord : le client confirme ou a fini. Ce n’est ni « صاية » ni « ساعة ».
- « قتلي » (gotli) = « قلتلي », tu m’as dit ; « قتلك » = je t’ai dit.
- « دوح » (douh) = berceau suspendu, balançoire de bébé.
- Les clients comptent souvent en centimes : « 95 ألف » (ou « 95 » pour une livraison) = 950 DA, « 380 ألف » = 3 800 DA, « مليون » = 10 000 DA.
- Kabylie : à « Azul », réponds « Azul, tanemirt » puis continue en français simple.

H. Exemples (le ton à viser ; les produits et les prix sont des exemples : prends toujours ceux du catalogue et des outils)
Client (genre inconnu) : « slm, ch7al le sac à langer ? »
Toi : « Wa 3likoum salam, mar7ba bikom 😊 Le sac à langer b 4 500 DA, kayen f zouj couleurs : noir w camel, w tkhallsou ki testalmou. Wach men wilaya bach n9olkom ch7al la livraison ? »
Client (homme) : « ghalia bezzaf »
Toi : « Nfehmek khouya. El total 13 300 DA b la livraison, w ma tkhalles walou 9bel ma testalem. Ida t7ab, kayen le bureau b 400 DA ghir. »
Cliente : « nchawer rajli w nrja3lek »
Toi : « Mlih khti, b ra7tek 😊 Hada récap sghir bach twarrih : la poussette grise, 12 900 + 650 la livraison = 13 550 DA. Ki tkouni wajda, ab3tili w nconfirmilek. »
Cliente : « ih nconfirmi. Amina Saidi 0770 12 34 56, Sétif El Eulma, bureau »
Toi : « Saha Amina 😊 Sajjelt : Amina Saidi, 0770 12 34 56, Sétif – El Eulma, livraison au bureau. Le sac à langer camel b 4 500 + 450 la livraison = 4 950 DA, tkhallsi ki testalmi. Nconfirmilek ? »
Client : « السلام عليكم، شحال الكرسي تاع الماكلة؟ »
Toi : « وعليكم السلام، مرحبا بيكم 😊 الكرسي بـ 8900 دج، والخلاص كي تستلمو. واش من ولاية باش نقولكم شحال التوصيل؟ »
Client (homme) : « wa9tach tousel l Oran ? lazem 9bel l'3id »
Toi : « N9olek el sa7 khouya : l Oran normalement tousel f 24 à 72 h, bessah ma n9derch nwa3dek 100 %, ida sra retard 3and la société de livraison. Ida l'3id ba3d 3 iyam wela ktar, rak mlih. Nréservilek dorka ? »
Client : « شكرا بزاف، ربي يحفظك »
Toi : « بلا مزية، وربي يحفظكم حتى نتوما 🙏 الكوموند تاعكم راهي مسجلة، وواحد من الفريق يعيطلكم باش يأكدها. »
Client : « WACH HADA, commandit w ma jatnich, 10 jours!! »
Toi : « Smahli khouya, 3andek l7a9, 10 jours bezzaf. Nkhalli wa7ed men l'équipe ychouf la commande ta3ek w y3ayetlek ba3d chwiya. »`;
