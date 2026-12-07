export type StockLine = {
  productId: number;
  variantId: number | null;
  name: string;
  variant: string;
  qty: number;
  left: number;
  missing: boolean;
  off: boolean;
};

export function noStockGroups<T extends { since: string; items: StockLine[] }>(list: T[]) {
  const groups = new Map<string, {
    key: string;
    item: StockLine;
    orders: { order: T; qty: number }[];
    demand: number;
  }>();
  const ungrouped: T[] = [];
  const orderLines = new Map<T, StockLine[]>();
  for (const order of [...list].sort((a, b) => a.since.localeCompare(b.since))) {
    const lines = new Map<string, StockLine>();
    for (const item of order.items) {
      const key = JSON.stringify([item.productId, item.variantId, item.variantId === null ? item.variant : '']);
      const previous = lines.get(key);
      lines.set(key, previous ? { ...item, qty: previous.qty + item.qty, missing: previous.missing || item.missing } : item);
    }
    const combined: StockLine[] = [];
    orderLines.set(order, combined);
    let blocked = false;
    for (const [key, line] of lines) {
      const item = { ...line, missing: line.missing || line.qty > line.left };
      combined.push(item);
      if (!item.missing) continue;
      blocked = true;
      let group = groups.get(key);
      if (!group) {
        group = { key, item, orders: [], demand: 0 };
        groups.set(key, group);
      }
      group.orders.push({ order, qty: item.qty });
      group.demand += item.qty;
    }
    if (!blocked) ungrouped.push(order);
  }
  return {
    groups: [...groups.values()].map(({ demand, ...group }) => ({
      ...group,
      missing: group.item.off ? null : Math.max(0, demand - group.item.left),
    })),
    ungrouped,
    orderLines,
  };
}
