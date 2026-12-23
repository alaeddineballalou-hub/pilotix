# Accessibility of the pages the browser tests open (ledger R-10)

What a person who sees badly, or who uses a keyboard or a screen reader, cannot read or reach. The browser tests
([`scripts/browser-journeys.mjs`](../scripts/browser-journeys.mjs)) look at each page they open, at phone and computer
sizes, with [`scripts/a11y.mjs`](../scripts/a11y.mjs): axe-core's WCAG 2.1 A and AA rules, and the keyboard.

- **Today's problems are warnings**: listed below, they stop nothing.
- **A page's number may not go up**: one more than listed turns the CI job « Browser journeys » red, and it names the
  problem. Fix the page; never raise the number here (`--write` refuses to).
- **A fix is its own change**, with pictures for the owner. Then `node scripts/browser-journeys.mjs --write` writes the
  lower number, so that the problem cannot come back.

## The rules met here

| Rule | In plain words |
|---|---|
| `color-contrast` | a text too pale for its background (4.5 to 1 asked, 3 to 1 for a big one) |
| `label-content-name-mismatch` | a screen reader says another name than the one written: « click on … » by voice misses it |
| `nested-interactive` | a button inside something that is itself a button: a screen reader may hide the inner one |
| `label`, `select-name`, `button-name`, `link-name` | a field, a button with only an icon or a link without a name |
| `tabindex` | an order of the Tab key forced by hand |
| `keyboard-order` | the Tab key goes backwards between two neighbours: the order drawn is not the page's |
| `keyboard-reach` | it answers a click, and the Tab key never gets there |

## The numbers

The rows of a list repeat the same problem: it is counted once per list, as in its worst row. A window open over a page
(« Nouvelle commande », « Rappel ») is looked at alone.

<!-- written by scripts/a11y.mjs: start -->

| Page | Phone | Computer |
|---|---:|---:|
| Confirmation › Nouvelle commande | 1 | 0 |
| Confirmation › Nouvelles commandes | 2 | 2 |
| Confirmation › une commande ouverte | 2 | 3 |
| Connexion | 0 | 0 |
| Dépôt › À attribuer | 1 | 2 |
| Dépôt › À préparer | 2 | 3 |
| Suivi › Alertes | 1 | 2 |
| Suivi › En cours | 0 | 2 |
| Suivi › Rappel | 0 | 0 |
| Suivi › une alerte ouverte | 2 | 4 |

| Page | Size | Rule | Where | Count |
|---|---|---|---|---:|
| Confirmation › Nouvelle commande | phone | `keyboard-order` | `div.modal.wide > div.modal-foot > button.btn.primary` | 1 |
| Confirmation › Nouvelles commandes | phone | `color-contrast` | `span.cf-sc > span.cf-sc-new.cs-chip.cs-new.short > small.ltr` | 1 |
| Confirmation › Nouvelles commandes | phone | `nested-interactive` | `div.card.px-d-m.qcard > ul.pxp-list > div.pxp-card` | 1 |
| Confirmation › Nouvelles commandes | computer | `color-contrast` | `span.cf-sc > span.cf-sc-new.cs-chip.cs-new.short > small.ltr` | 1 |
| Confirmation › Nouvelles commandes | computer | `label-content-name-mismatch` | `header.topbar > div.px-me > button.px-me-btn` | 1 |
| Confirmation › une commande ouverte | phone | `color-contrast` | `span.cf-sc > span.cf-sc-new.cs-chip.cs-new.short > small.ltr` | 1 |
| Confirmation › une commande ouverte | phone | `nested-interactive` | `div.card.px-d-m.qcard > ul.pxp-list > div.pxp-card` | 1 |
| Confirmation › une commande ouverte | computer | `color-contrast` | `span.cf-sc > span.cf-sc-new.cs-chip.cs-new.short > small.ltr` | 1 |
| Confirmation › une commande ouverte | computer | `label-content-name-mismatch` | `div.qd6-pn > div.qd6-meta > button.qd6-var` | 1 |
| Confirmation › une commande ouverte | computer | `label-content-name-mismatch` | `header.topbar > div.px-me > button.px-me-btn` | 1 |
| Dépôt › À attribuer | phone | `color-contrast` | `div.content > div.pxda-ask > button` | 1 |
| Dépôt › À attribuer | computer | `color-contrast` | `div.content > div.pxda-ask > button` | 1 |
| Dépôt › À attribuer | computer | `label-content-name-mismatch` | `header.topbar > div.px-me > button.px-me-btn` | 1 |
| Dépôt › À préparer | phone | `color-contrast` | `button.pxd-top > span.pk.pxd-pn > span.dark.has.pk-var` | 1 |
| Dépôt › À préparer | phone | `color-contrast` | `div.content > div.pxda-ask > button` | 1 |
| Dépôt › À préparer | computer | `color-contrast` | `button.pxd-top > span.pk.pxd-pn > span.dark.has.pk-var` | 1 |
| Dépôt › À préparer | computer | `color-contrast` | `div.content > div.pxda-ask > button` | 1 |
| Dépôt › À préparer | computer | `label-content-name-mismatch` | `header.topbar > div.px-me > button.px-me-btn` | 1 |
| Suivi › Alertes | phone | `label-content-name-mismatch` | `div.svc-card-m > div.svc-card-s > button.svc-zr.z-red` | 1 |
| Suivi › Alertes | computer | `label-content-name-mismatch` | `header.topbar > div.px-me > button.px-me-btn` | 1 |
| Suivi › Alertes | computer | `label-content-name-mismatch` | `td.svc-c-zr > span.svc-zrc > button.svc-zr.z-red` | 1 |
| Suivi › En cours | computer | `label-content-name-mismatch` | `header.topbar > div.px-me > button.px-me-btn` | 1 |
| Suivi › En cours | computer | `label-content-name-mismatch` | `td.svc-c-zr > span.svc-zrc > button.svc-zr.z-red` | 1 |
| Suivi › une alerte ouverte | phone | `color-contrast` | `div.pxp-order.pxs-page > div.pxs-bar.svc-pbar.two > button.svc-reliv` | 1 |
| Suivi › une alerte ouverte | phone | `label-content-name-mismatch` | `div.svc-card-m > div.svc-card-s > button.svc-zr.z-red` | 1 |
| Suivi › une alerte ouverte | computer | `color-contrast` | `div.svc-panel > section.svc-pl > span.svc-pzr.z-red` | 1 |
| Suivi › une alerte ouverte | computer | `label-content-name-mismatch` | `header.topbar > div.px-me > button.px-me-btn` | 1 |
| Suivi › une alerte ouverte | computer | `label-content-name-mismatch` | `section.svc-pr > div.svc-ph > button.svc-hall` | 1 |
| Suivi › une alerte ouverte | computer | `label-content-name-mismatch` | `td.svc-c-zr > span.svc-zrc > button.svc-zr.z-red` | 1 |

<!-- written by scripts/a11y.mjs: end -->

« Connexion » is drawn by chance among its designs: the form of every design is looked at, each kind counted as in its worst design. The
moving pictures beside the form are left out (hidden from screen readers): the contrast of the words
drawn in them is not checked, and design 8 has a pale one (`pxn08-chip`, seen 23 Dec 2026).

## What it does not see

- Only these pages, in the state the journeys leave them, in French, in light colours.
- axe-core takes a `title` or a `placeholder` for a name; a real label is better. It leaves out the contrast it cannot
  work out (a text over a picture or a gradient).
- The keyboard part reads the page, it does not press Tab: a window that lets the Tab key out behind it, or a focus that
  cannot be seen, is not found. An element that answers a click and holds a button of its own, or
  sits inside one, is left out.
- A page's number is its total: one problem fixed and another one added in the same change stays green. The same problem
  in another row of a list, or in another design of « Connexion », does not raise it.
- No automatic check replaces a person trying with a screen reader.
