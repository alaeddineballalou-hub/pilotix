# A cheaper model for Dellal? — the measure (R-13)

**What it answers:** does a cheaper model sell as well as Dellal's model does today? Measured on past conversations
replayed through both models and scored the same way. **Measure only**: nothing here changes Dellal, nothing here is
used by Pilotix while it runs. A change of model is a new decision with its own rollback (AGENTS.md §3.10: the AI
stays outside the Systems track).

Today (19 Dec 2026): Dellal answers with `claude-sonnet-5-5`, and each shop can be set to `claude-haiku-5-5` or
`claude-opus-5-5` (`packages/core/src/modules/dellal.ts › DELLAL_MODELS`); photos are read by `claude-haiku-5-5`
(`dellalphotos.ts`). The model to compare (Amazon Ergo, on Amazon Bedrock, text only) would answer the text only;
the photo part stays as it is.

## Who does what (D41, answered A on 19 Dec 2026)

| Part | Who | Status |
|---|---|---|
| The measuring tool, on made-up chats only | autopilot | **built** (this page, R-13) |
| Choosing 200 past chats, exporting them, the Amazon Bedrock account, the replay through both models | the owner, in his own chat (as D25) | not started |
| The 40 answers read blind | the owner | not started |
| A decision to change the model (if the numbers say so) | the owner | — |

The autopilot never reads real conversations (AGENTS.md §3.1) and never opens an outside account (§3.9).

## The tool

- `packages/core/src/modules/dellalmeasure.ts` — the rules, no AI, no network, no database:
  - `anonymize(chat)` replaces every name, phone, e-mail and address of a chat by made-up ones: the names, phones,
    e-mails and addresses listed in the chat's `personal` lists (the customer's profile name, the order's name, phone
    and address), each part of a name of 3+ letters — in any case, with or without accents or Arabic vowel marks,
    alef / ya / ta marbuta in any form, never inside a longer word (« علي » is not cut out of « عليكم »), addresses
    with any spaces or line breaks — every Algerian mobile in any form, listed or not (`0699 00 00 11`,
    `0699/00/11/22`, `+213 699…`, `00213…`, `213…` of a wa.me link, Arabic digits, two numbers side by side, a
    number right after an amount, never a price list such as « 3500, 5000, 6500 »; nine digits alone such as `699001122` too, so a 9-digit parcel number starting
    with 5, 6 or 7 is replaced as well) and every e-mail. Made-up names never share a part with a real one of the
    chat. An address is found only as listed (in any spacing): part of it typed alone (« rue Didouche ») is not.
    The same real value always gets the same made-up
    one: phones `0500 00 0x xx`, e-mails `clientN@exemple.dz`, names « Amine Test », « Sara Exemple »…, addresses
    « Rue Exemple n° N ». Products, prices, wilayas and communes stay: they are what is scored.
  - `leaks(real, made)` lists what of the real chat is still in the anonymized one; `notMadeUp(texts)` finds a
    phone or e-mail that is not a made-up one (it cannot tell a real name or address: those are
    caught only by `anonymize`'s lists).
  - `scoreReply(chat, reply)` — six fixed rules, the same answer always gets the same score:

    | Rule | Passes when |
    |---|---|
    | product | the order the answer took is for the product asked (no order: the text names it, as whole words) |
    | price | the right price in DA is said (or is the order's price) |
    | place | the order's wilaya is the right one (no order: the text names it), and the commune when one is expected |
    | fields | when the order was due: name, a mobile, wilaya, commune, product, quantity ≥ 1 |
    | invented | every amount of 100 DA or more said (`2300`, `2 300`, `2.300`, `2,300`; mobiles and dates left out) is one of the chat's real amounts (prices, packs, delivery fees) |
    | language | answered in the customer's language: Darija (Latin or Arabic letters; « la commande », « livraison » are Darija too, Darija is told by its own words), Arabic, French |

    A rule that does not apply to a chat (no price asked, no place given) is left out of its count. « invented » checks
    amounts only: a made-up product name or promise is for the blind reading.
  - `summarize(chats, replies, prices)` — per model: each rule's pass rate, chats where every rule passed, US dollars
    per 1 000 conversations (prices in US cents per million tokens, integers, **read from the bills, never guessed**;
    no price → « — »), time p50 / p95. A chat a model did not answer fails every rule that applies. Tokens, times
    and prices must be whole numbers ≥ 0, or nothing is summed.
  - `blindSheet(chats, replies, a, b, 40)` — 40 chats answered by both, the two answers in a random order, no model
    name (a model name written in an answer is hidden too); the key (which model wrote answer 1) in its own file.
- `packages/core/src/modules/dellalmeasure-sample.ts` — 4 made-up chats (Darija order, Arabic price, French pack,
  Darija delivery question) and two made-up « models »; nobody in it is real.
- `packages/core/src/test/dellalmeasure.test.ts` — the rules on those chats.
- `scripts/dellal-measure.mjs` (after `npm run build -w @pilotix/shared -w @pilotix/core`):
  - `demo` — the result table on the made-up chats;
  - `anonymize <in.json> <out.json>` — refuses (nothing written, exit 1) when anything listed is left, and prints
    only chat ids and kinds, never the values;
  - `score <run.json> [modelA,modelB]` — refuses a chat with a real-looking phone or e-mail (one that skipped
    `anonymize`); prints the result table; with two models writes `<run>.blind.json` and `<run>.blind-key.json`.

## The owner's real run (his own chat, later)

1. Pick 200 past Dellal chats, mixed Darija / Arabic / French, each cut just before a Dellal answer, with the
   customer's profile name and the order's name, phone and address in its `personal` lists, and what a right answer
   holds in `expect` (from the catalog and the order that followed).
2. `node scripts/dellal-measure.mjs anonymize chats.json chats-made.json` on the PC — and read a few chats yourself:
   a name never written in the order (a brother's, a neighbour's) cannot be known by the tool.
3. Replay `chats-made.json` only through today's model and through the other one (the Bedrock account is yours),
   recording each answer's text, order, tokens and time into `run.json`, with each model's price from its bill.
4. `node scripts/dellal-measure.mjs score run.json claude-sonnet-5-5,<other>`; read the 40 answers of
   `run.blind.json` and mark the better one each time; then open the key.
5. The result goes below; a change of model is a new decision with its own rollback.

## Result

Not measured yet. On the made-up chats (`demo`, made-up prices), the table looks like this:

| Model | Answers | All rules pass | Product | Price | Place | Order fields | Nothing invented | Language | $ / 1 000 chats | Time p50 / p95 |
|---|---|---|---|---|---|---|---|---|---|---|
| today | 4 | 100 % | 100 % (3/3) | 100 % (3/3) | 100 % (2/2) | 100 % (1/1) | 100 % (4/4) | 100 % (4/4) | 16.20 | 3.3 s / 4.1 s |
| cheaper | 4 | 50 % | 100 % (3/3) | 67 % (2/3) | 0 % (0/2) | 0 % (0/1) | 75 % (3/4) | 75 % (3/4) | 5.14 | 1.4 s / 1.9 s |

**Rollback:** delete the five files of R-13 (this page, `dellalmeasure.ts`, `dellalmeasure-sample.ts`,
`dellalmeasure.test.ts`, `scripts/dellal-measure.mjs`) and the `export` in front of `arDigits` in `landing.ts`;
nothing else uses them.
