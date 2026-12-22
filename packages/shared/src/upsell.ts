// Upsell, counted by Pilotix itself (no box to tick): every order keeps a copy of what the customer first ordered,
// and the upsell is the pieces he pays for above that copy.

/** A product line as the customer first ordered it (kept on the order when it is created). */
export interface OrigLine {
  productId: number;
  variantId: number | null;
  qty: number;
  unitPrice: number;
}

type Line = { productId: number; variantId: number | null; qty: number; unitPrice: number };

const NONE: ReadonlySet<number> = new Set();

const value = (L: Line[], pid?: number) => L.reduce((s, l) => (pid === undefined || l.productId === pid ? s + l.qty * l.unitPrice : s), 0);

/**
 * The pieces sold in addition, product by product — the one rule of the upsell, for the « upsell » mark, the stats and
 * the pay (the owner, 10 Dec 2026: « the upsell is only when the client pay for another product or more qti, changing
 * the product is not upsell »; 22 Dec 2026, of the swaps the stats still counted: « remove this it does not count as
 * upsell we count confirmation more for that product only »):
 * - a colour or a size changed is the same product, even a dearer one: its variants count together;
 * - a product changed for another, piece for piece, is no upsell, even a dearer one: the new product takes its place;
 * - what is left is the upsell: more pieces of a product, or another product added, each at its own product's price;
 * - a gift (0 DA) and a service (« Montage ») never count.
 */
export function extraPieces(orig: OrigLine[], lines: Line[], services: ReadonlySet<number> = NONE): { productId: number; price: number; qty: number }[] {
  const paid = (l: Line) => l.qty > 0 && l.unitPrice > 0 && !services.has(l.productId);
  const first = new Map<number, number>();
  for (const o of orig) if (paid(o)) first.set(o.productId, (first.get(o.productId) ?? 0) + o.qty);
  const now = new Map<number, { q: number; value: number }>();
  for (const l of lines) {
    if (!paid(l)) continue;
    const e = now.get(l.productId) ?? { q: 0, value: 0 };
    e.q += l.qty;
    e.value += l.qty * l.unitPrice;
    now.set(l.productId, e);
  }
  // the pieces first ordered that are gone: changed for another product (or taken off)
  let swap = 0;
  for (const [p, q] of first) swap += Math.max(0, q - (now.get(p)?.q ?? 0));
  // a product changed takes the new products' pieces first (in the order of the lines), then more of one first ordered
  const left: { productId: number; price: number; qty: number; at: number }[] = [];
  const grew = [...now]
    .map(([productId, e], at) => ({ productId, price: Math.round(e.value / e.q), more: e.q - (first.get(productId) ?? 0), isNew: !first.has(productId), at }))
    .filter((g) => g.more > 0);
  for (const g of grew.sort((a, b) => Number(b.isNew) - Number(a.isNew) || a.at - b.at)) {
    const taken = Math.min(swap, g.more);
    swap -= taken;
    if (g.more > taken) left.push({ productId: g.productId, price: g.price, qty: g.more - taken, at: g.at });
  }
  return left.sort((a, b) => a.at - b.at).map(({ productId, price, qty }) => ({ productId, price, qty }));
}

/**
 * The upsell of an order: the pieces sold in addition (extraPieces), at their price — never more than what the customer
 * now pays above his first order (a remise given since comes off; nothing when he pays no more than before).
 * `flags`: for each line, whether it carries the upsell.
 */
export function upsellOf(orig: OrigLine[], origDiscount: number, lines: Line[], discount: number, services: ReadonlySet<number> = NONE): { value: number; flags: boolean[] } {
  // the same pieces (same product, same variants, same quantities) typed at a higher price are no upsell — nothing was
  // sold in addition (a price raised by 1 DA, or the delivery moved into the price, earns no bonus)
  const shape = (L: Line[], pid: number) =>
    L.filter((l) => l.productId === pid)
      .map((l) => `${l.variantId ?? ''}:${l.qty}`)
      .sort()
      .join(',');
  const same = new Set([...new Set(lines.map((l) => l.productId))].filter((pid) => orig.some((o) => o.productId === pid) && shape(lines, pid) === shape(orig, pid)));
  const bumps = [...same].reduce((s, pid) => s + Math.max(0, value(lines, pid) - value(orig, pid)), 0);
  const gain = value(lines) - value(orig) - bumps - Math.max(0, discount - origDiscount);
  const extras = extraPieces(orig, lines, services);
  const v = Math.max(0, Math.round(Math.min(gain, extras.reduce((s, x) => s + x.price * x.qty, 0))));
  const flags = lines.map(() => false);
  if (v <= 0) return { value: 0, flags };
  // the lines that carry it: those that grew — a variant not first ordered first, then the last typed — up to the
  // pieces sold in addition
  for (const x of extras) {
    let need = x.qty;
    const had = (l: Line) => orig.reduce((n, o) => n + (o.productId === l.productId && (o.variantId ?? null) === (l.variantId ?? null) && o.unitPrice > 0 ? o.qty : 0), 0);
    const grown = lines
      .map((l, at) => ({ at, l, had: had(l) }))
      .filter((g) => g.l.productId === x.productId && g.l.unitPrice > 0 && g.l.qty > g.had)
      .sort((a, b) => Number(a.had > 0) - Number(b.had > 0) || b.at - a.at);
    for (const g of grown) {
      if (need <= 0) break;
      flags[g.at] = true;
      need -= g.l.qty - g.had;
    }
  }
  return { value: v, flags };
}

/** The copy kept when an order is created: its lines, without those already marked as sold in addition (an order typed during a call). */
export const origOf = (lines: (Line & { isUpsell?: boolean })[]): OrigLine[] =>
  lines.filter((l) => !l.isUpsell).map((l) => ({ productId: l.productId, variantId: l.variantId ?? null, qty: l.qty, unitPrice: l.unitPrice }));
