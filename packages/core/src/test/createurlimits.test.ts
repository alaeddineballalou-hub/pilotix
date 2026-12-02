// C-06f2b2b2b2b2b3: the limits of the Créateur screens (a credits payment's reference, a Studio background's name, a
// shop's own AI prompt, the idea for an AI background and a piece's length for « Sous-titres IA ») live once in
// `@pilotix/shared › CREATEUR_LIMITS`; the server schemas (createur.ts, studio.ts) and the pages (createur/Credits,
// Studio, mix.ts) read them. Same limits as before the move.
import test from 'node:test';
import assert from 'node:assert/strict';
import { CREATEUR_LIMITS } from '@pilotix/shared';
import { createurProcs } from '../modules/createur';
import { studioProcs } from '../modules/studio';

const s = (n: number) => 'a'.repeat(n);
const L = CREATEUR_LIMITS;

test('CREATEUR_LIMITS keeps the limits the server always had', () => {
  assert.deepEqual(JSON.parse(JSON.stringify(CREATEUR_LIMITS)), {
    buyReferenceMax: 120,
    bgNameMax: 60,
    promptMax: 6000,
    bgNoteMax: 400,
    wordsSecondsMin: 0.2,
    wordsSecondsMax: 180,
  });
});

test('createur.buy: the reference stops at its limit', () => {
  const buy = (n: number) =>
    createurProcs['createur.buy'].input.safeParse({ pack: 'p1', method: 'baridimob', reference: s(n), photo: 'data:image/jpeg;base64,AAAA' }).success;
  assert.deepEqual([buy(L.buyReferenceMax), buy(L.buyReferenceMax + 1)], [true, false]);
});

test('createur.words: the length of a piece stays between its edges', () => {
  const words = (seconds: number) => createurProcs['createur.words'].input.safeParse({ audio: 'AAAA', mime: 'audio/ogg', seconds }).success;
  assert.deepEqual(
    [words(L.wordsSecondsMin - 0.1), words(L.wordsSecondsMin), words(L.wordsSecondsMax), words(L.wordsSecondsMax + 0.1)],
    [false, true, true, false],
  );
});

test('Studio: a background name, the own prompt and the AI background idea stop at their limit', () => {
  const add = (n: number) =>
    studioProcs['createur.studioAddBg'].input.safeParse({ name: s(n), data: s(200), thumb: s(60), w: 1280, h: 1600 }).success;
  assert.deepEqual([add(L.bgNameMax), add(L.bgNameMax + 1)], [true, false]);
  const edit = (n: number) => studioProcs['createur.studioEditBg'].input.safeParse({ id: 1, name: s(n) }).success;
  assert.deepEqual([edit(L.bgNameMax), edit(L.bgNameMax + 1)], [true, false]);
  const prompt = (n: number) => studioProcs['createur.studioPrompt'].input.safeParse({ kind: 'photo', text: s(n) }).success;
  assert.deepEqual([prompt(L.promptMax), prompt(L.promptMax + 1)], [true, false]);
  const note = (n: number) => studioProcs['createur.studioMakeBg'].input.safeParse({ note: s(n) }).success;
  assert.deepEqual([note(L.bgNoteMax), note(L.bgNoteMax + 1)], [true, false]);
});
