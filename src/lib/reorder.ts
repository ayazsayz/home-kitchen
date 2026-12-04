import { dealPick, isChoiceSlot, isDeal, menuLite, resolveOptions } from "./options";
import type { CartLine, Lang, MenuItem, OrderItem } from "./types";
import { localize } from "./i18n";

export type ReorderLine = Omit<CartLine, "key">;

/**
 * Rebuilds cart lines from a past order using TODAY's menu: current prices, current options.
 * Dishes that were removed, are sold out, or whose options no longer exist are skipped.
 */
export function reorderLines(items: OrderItem[], menu: MenuItem[], lang: Lang = "en"): { lines: ReorderLine[]; skipped: string[] } {
  const lines: ReorderLine[] = [];
  const skipped: string[] = [];
  const lite = menuLite(menu);
  for (const it of items) {
    const m = menu.find((x) => x.id === it.menu_item_id) ?? menu.find((x) => x.name === it.name);
    if (!m || !m.available) {
      skipped.push(it.name);
      continue;
    }
    const choiceIds: string[] = [];
    let missing = false;
    if (isDeal(m)) {
      // the same picks as last time (e.g. Pepsi + Sprite), by dish
      const pool = (it.deal_items ?? []).flatMap((d) => Array(d.qty).fill(d.item_id) as string[]);
      for (const sl of m.deal!.slots.filter(isChoiceSlot)) {
        for (let n = 0; n < Math.max(1, sl.qty); n++) {
          const i = pool.findIndex((id) => sl.choices!.some((c) => c.item_id === id));
          if (i < 0) { missing = true; break; }
          choiceIds.push(dealPick(sl.id, n, pool[i]));
          pool.splice(i, 1);
        }
      }
    }
    for (const p of isDeal(m) ? [] : it.options ?? []) {
      const g = m.option_groups.find((x) => x.name === p.group);
      const c = g?.choices.find((x) => x.name === p.name && x.available !== false);
      if (c) choiceIds.push(c.id);
      else missing = true;
    }
    const res = resolveOptions(m, choiceIds, lite);
    if (missing || !res.ok) {
      skipped.push(it.name);
      continue;
    }
    lines.push({
      id: m.id,
      name: localize(m.name, m.name_i18n, lang),
      price: Math.round((m.price + res.extra) * 1000) / 1000,
      qty: it.qty,
      choiceIds: res.choiceIds,
      optionLabels: res.picked.map((p) => p.name),
    });
  }
  return { lines, skipped };
}
