// How Dellal's messages look before they leave (owner's report « Dellal: how she talks », 12 Dec 2026, « fix all 11 »).
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { capEmojis, customerScript, dropGenderSlash, foreignWords, greetOnce, greets, isMetaCommentNote, numbersOf, plainChat, scriptOf, styleNote, styleReply } from '../modules/chatstyle';

test('the alphabet of a message, and the one the customer writes in (his last three messages with words)', () => {
  assert.equal(scriptOf('Salam, ch7al la poussette ?'), 'lat');
  assert.equal(scriptOf('السلام عليكم، شحال الكرسي؟'), 'ar');
  assert.equal(scriptOf('Pour le توصيل à Tébessa c’est 800 DA'), 'lat', 'one Arabic word in a Latin sentence');
  assert.equal(scriptOf('Bonjour الكرسي متوفر'), 'mix');
  assert.equal(scriptOf('ok 👍'), 'none');
  // Pilotix's own labels (« [photo] … ») are not his words
  assert.equal(customerScript(['Salam', 'شحال الكرسي؟', 'وين راكم', '[photo] poussette grise', 'نحب الرمادي']), 'ar');
  assert.equal(customerScript(['شحال', 'Ok merci', 'livraison l Oran ch7al ?', 'w 9adach yediha ?']), 'lat');
  assert.equal(customerScript([]), 'none');
  // words of the other alphabet: « DA » and « stop desk » are fine in Arabic letters
  assert.equal(foreignWords('Pour le توصيل à Tébessa c’est 800 DA'), 1);
  assert.equal(foreignWords('الكرسي بـ 8900 DA، والتوصيل لولاية وهران 600 DA'), 0);
  assert.equal(foreignWords('الكرسي كاين disponible ونبعثولك اليوم إن شاء الله'), 1);
});

test('plain text: no ** or list marks (Messenger shows them as they are); prices and lines stay', () => {
  assert.equal(plainChat('**Prix :** 5 950 DA\n- Couleur : gris\n• Livraison : 48 wilayas\n\n\n# Commande'), 'Prix : 5 950 DA\nCouleur : gris\nLivraison : 48 wilayas\n\nCommande');
  assert.equal(plainChat('1. Poussette\n2) Siège auto'), 'Poussette\nSiège auto');
  assert.equal(plainChat('Prix 2 300 DA. 5.950 DA aussi, 3 - 4 jours'), 'Prix 2 300 DA. 5.950 DA aussi, 3 - 4 jours');
});

test('no « khouya/khti » guess shown to the customer; one form stays', () => {
  assert.equal(dropGenderSlash('Mar7ba bik khouya/khti, ch7al t7ab ?'), 'Mar7ba bik, ch7al t7ab ?');
  assert.equal(dropGenderSlash('مرحبا بيك خويا/ختي'), 'مرحبا بيك');
  assert.equal(dropGenderSlash('Merci madame/monsieur !'), 'Merci !');
  assert.equal(dropGenderSlash('Saha khouya'), 'Saha khouya');
});

test('few emojis: the first one only, none when one of her last messages had one', () => {
  assert.equal(capEmojis('Wakha 😊 nab3atlek 📦 tout de suite ✅', false), 'Wakha 😊 nab3atlek tout de suite');
  assert.equal(capEmojis('Wakha 😊', true), 'Wakha');
  assert.equal(capEmojis('Merci 🙏🏻 bzaf', true), 'Merci bzaf');
  assert.equal(capEmojis('Prix 5 950 DA', true), 'Prix 5 950 DA');
  assert.equal(capEmojis('😊', true), '😊', 'a message that is only an emoji stays');
});

test('a greeting once per chat, unless the customer greets again', () => {
  assert.equal(greetOnce('Salam khouya 😊 La poussette b 5 950 DA.', true, false), 'La poussette b 5 950 DA.');
  assert.equal(greetOnce('Wa 3likoum salam, mar7ba bik ! La poussette rahi disponible.', true, false), 'Mar7ba bik ! La poussette rahi disponible.');
  assert.equal(greetOnce('وعليكم السلام، الكرسي بـ 8900 دج', true, false), 'الكرسي بـ 8900 دج');
  assert.equal(greetOnce('Bonjour Madame, le siège est disponible.', true, false), 'Le siège est disponible.');
  assert.equal(greetOnce('Salam khouya 😊 La poussette', false, false), 'Salam khouya 😊 La poussette', 'her first message: the greeting stays');
  assert.equal(greetOnce('Wa 3likoum salam 😊 Mar7ba', true, true), 'Wa 3likoum salam 😊 Mar7ba', 'he greeted again: she greets back');
  assert.equal(greetOnce('Salam', true, false), 'Salam', 'nothing else in the message: it stays');
  assert.equal(greetOnce('Salamat l poussette', true, false), 'Salamat l poussette', 'whole words only');
  assert.equal(greets('salam, mazal ?'), true);
  assert.equal(greets('السلام عليكم'), true);
  assert.equal(greets('wach rakom ?'), false);
});

test('the message as it leaves, and the note the AI gets for it', () => {
  const s = { script: 'lat', greeted: true, customerGreets: false, recentEmoji: true, woman: false } as const;
  assert.equal(styleReply('Salam khouya/khti 😊 **La poussette** b 5 950 DA ✅\n- Livraison 48 wilayas', s), 'La poussette b 5 950 DA\nLivraison 48 wilayas');
  assert.equal(styleReply('**', s), '**', 'never an empty message');
  const ar = styleNote({ script: 'ar', greeted: true, customerGreets: false, recentEmoji: false, woman: true }, 'Yasmine');
  assert.match(ar, /lettres arabes/);
  assert.match(ar, /Yasmine.*femme/);
  assert.match(ar, /déjà salué/);
  assert.match(ar, /Un emoji au plus/);
  const lat = styleNote({ script: 'lat', greeted: false, customerGreets: false, recentEmoji: true, woman: false }, null);
  assert.match(lat, /lettres latines/);
  assert.match(lat, /jamais khouya ni khti/);
  assert.match(lat, /Pas d’emoji/);
  assert.doesNotMatch(lat, /déjà salué/);
  // a rewrite in the other alphabet keeps every number
  assert.deepEqual(numbersOf('السعر 5950 دج والتوصيل 600 دج'), numbersOf('Prix 5 950 DA, livraison 600 DA'));
  assert.notDeepEqual(numbersOf('Prix 5 900 DA'), numbersOf('Prix 5 950 DA'));
});

test('Meta’s line on a chat opened from a comment is not a reply of the team', () => {
  assert.equal(isMetaCommentNote('You are responding to a user comment to a post on your Page. View comment. (https://www.facebook.com/123_456?comment_id=789)'), true);
  assert.equal(isMetaCommentNote('Merci pour votre commentaire, on vous appelle'), false);
  assert.equal(isMetaCommentNote('lien : comment_id=12'), false);
});
