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
export function extraPieces(orig: OrigLine[], lines: Line[], services: ReadonlySet<number> = NONE): PiecesAt[] {
  return orderPieces(orig, lines, services).extras;
}

/** Pieces of one product at one unit price. */
export interface PiecesAt {
  productId: number;
  price: number;
  qty: number;
}
/**
 * An order cut in two, piece by piece, whatever the order of its lines:
 * - `base`: the products that stand for what the customer first ordered, each once, at its dearest piece's price, the
 *   dearest product first (the owner, 22 Dec 2026: 2 pieces he ordered himself are 1 confirmation, 2 different products
 *   he ordered himself are 1 each). A piece changed for another one is there as the new one;
 * - `extras`: the pieces sold in addition, each at its own price;
 * - `swapped`: a product was changed for another one.
 */
export function orderPieces(orig: OrigLine[], lines: Line[], services: ReadonlySet<number> = NONE): { base: PiecesAt[]; extras: PiecesAt[]; swapped: boolean } {
  const paid = (l: Line) => l.qty > 0 && l.unitPrice > 0 && !services.has(l.productId);
  const key = (l: Line) => `${l.productId}:${l.variantId ?? ''}`;
  const sum = (m: Map<string | number, number>, k: string | number, n: number) => m.set(k, (m.get(k) ?? 0) + n);
  // what he first ordered and is not found again yet, by variant and by product
  const byVariant = new Map<string | number, number>();
  const byProduct = new Map<string | number, number>();
  for (const o of orig) if (paid(o)) (sum(byVariant, key(o), o.qty), sum(byProduct, o.productId, o.qty));
  const first = new Set(byProduct.keys());
  const kept: PiecesAt[] = [];
  let rest: (PiecesAt & { at: number })[] = [];
  const dear = (x: { price: number; productId: number }, y: { price: number; productId: number }) => y.price - x.price || x.productId - y.productId;
  const take = (l: PiecesAt, n: number) => {
    if (n > 0) kept.push({ productId: l.productId, price: l.price, qty: n });
    return l.qty - n;
  };
  // 1. the very pieces he ordered
  lines.forEach((l, at) => {
    if (!paid(l)) return;
    const n = Math.min(l.qty, byVariant.get(key(l)) ?? 0);
    sum(byVariant, key(l), -n);
    sum(byProduct, l.productId, -n);
    const left = take({ productId: l.productId, price: l.unitPrice, qty: l.qty }, n);
    if (left > 0) rest.push({ productId: l.productId, price: l.unitPrice, qty: left, at });
  });
  // 2. the same product in another colour or size; 3. a product changed for another one: a new product first, then more
  // of one he ordered — the dearest first
  const fill = (xs: typeof rest, room: (p: number) => number, used: (p: number, n: number) => void) => {
    for (const x of xs) {
      const n = Math.min(x.qty, room(x.productId));
      used(x.productId, n);
      x.qty = take(x, n);
    }
    rest = rest.filter((x) => x.qty > 0);
  };
  fill([...rest].sort(dear), (p) => byProduct.get(p) ?? 0, (p, n) => sum(byProduct, p, -n));
  let gone = [...byProduct.values()].reduce((n, q) => n + q, 0);
  const swapped = gone > 0 && rest.length > 0;
  fill([...rest].sort((x, y) => Number(first.has(x.productId)) - Number(first.has(y.productId)) || dear(x, y)), () => gone, (_p, n) => (gone -= n));
  const base = new Map<number, PiecesAt>();
  for (const x of kept.sort(dear)) {
    const e = base.get(x.productId);
    if (e) e.qty += x.qty;
    else base.set(x.productId, { ...x });
  }
  return { base: [...base.values()], extras: rest.sort((x, y) => x.at - y.at).map(({ productId, price, qty }) => ({ productId, price, qty })), swapped };
}

/**
 * The upsell of an order: the pieces sold in addition (extraPieces), at their price — never more than what the customer
 * now pays above his first order (a remise given since comes off; nothing when he pays no more than before, a product
 * changed for a cheaper one apart).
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
  const { extras, swapped } = orderPieces(orig, lines, services);
  const sold = extras.reduce((s, x) => s + x.price * x.qty, 0);
  // (a product changed for a cheaper one never hides what was sold in addition)
  const v = Math.max(0, Math.round(swapped ? sold - Math.max(0, discount - origDiscount) : Math.min(gain, sold)));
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
