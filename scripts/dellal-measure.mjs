#!/usr/bin/env node
// R-13: measure a cheaper model for Dellal (docs/dellal-models.md). Calls no model and no server: it only reads and
// writes files on this machine. Needs `npm run build -w @pilotix/shared -w @pilotix/core` first.
//
//   node scripts/dellal-measure.mjs demo                         the made-up chats, two made-up « models »
//   node scripts/dellal-measure.mjs anonymize <in.json> <out.json>
//        in.json: [MeasureChat…] → out.json with made-up names, phones, e-mails, addresses; refuses (exit 1, nothing
//        written) when anything personal is left in a chat; prints only chat ids and kinds, never the values
//   node scripts/dellal-measure.mjs score <run.json> [<modelA>,<modelB>]
//        run.json: { chats: [MeasureChat…] (anonymized), replies: { model: { chatId: MeasureReply } },
//                    prices: { model: { inCents, outCents } } }  → the result table; with two models, also
//        <run>.blind.json (the sheet read blind) and <run>.blind-key.json (which model wrote answer 1: open it after)
import { readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const m = require('../packages/core/dist/modules/dellalmeasure.js');
const [cmd, a1, a2] = process.argv.slice(2);
const read = (f) => JSON.parse(readFileSync(f, 'utf8'));

if (cmd === 'demo') {
  const s = require('../packages/core/dist/modules/dellalmeasure-sample.js');
  const chats = s.SAMPLE_CHATS.map((c) => m.anonymize(c));
  console.log(m.measureMarkdown(m.summarize(chats, s.SAMPLE_REPLIES, s.SAMPLE_PRICES)));
} else if (cmd === 'anonymize' && a1 && a2) {
  const real = read(a1);
  const made = real.map((c) => m.anonymize(c));
  const bad = real.map((c, i) => ({ id: c.id, kinds: [...new Set(m.leaks(c, made[i]).map((l) => l.split(':')[0]))] })).filter((x) => x.kinds.length);
  if (bad.length) {
    for (const b of bad) console.error(`${b.id}: still holds ${b.kinds.join(', ')}`);
    console.error(`${bad.length} chat(s) not clean: nothing written. Add the missing values to their « personal » lists.`);
    process.exit(1);
  }
  writeFileSync(a2, JSON.stringify(made, null, 1));
  console.log(`${made.length} chats written to ${a2}, nothing personal left.`);
} else if (cmd === 'score' && a1) {
  const run = read(a1);
  const bad = run.chats
    .map((c) => ({ id: c.id, kinds: m.notMadeUp([...c.turns.map((x) => x.text), ...Object.values(run.replies).flatMap((r) => (r[c.id] ? [r[c.id].text, r[c.id].order?.phone ?? ''] : []))]) }))
    .filter((x) => x.kinds.length);
  if (bad.length) {
    for (const b of bad) console.error(`${b.id}: still holds a real-looking ${b.kinds.join(', ')}`);
    console.error('Run « anonymize » first: nothing scored.');
    process.exit(1);
  }
  console.log(m.measureMarkdown(m.summarize(run.chats, run.replies, run.prices ?? {})));
  if (a2) {
    const [x, y] = a2.split(',');
    const { sheet, key } = m.blindSheet(run.chats, run.replies, x, y, 40);
    const base = a1.replace(/\.json$/, '');
    writeFileSync(`${base}.blind.json`, JSON.stringify(sheet, null, 1));
    writeFileSync(`${base}.blind-key.json`, JSON.stringify(key, null, 1));
    console.log(`\n${sheet.length} answers to read blind: ${base}.blind.json (the key: ${base}.blind-key.json, open it after).`);
  }
} else {
  console.error('usage: dellal-measure.mjs demo | anonymize <in.json> <out.json> | score <run.json> [<modelA>,<modelB>]');
  process.exit(2);
}
