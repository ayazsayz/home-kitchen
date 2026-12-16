import { roundMoney } from "./format";
import type { DealConfig, DealSlot, MenuItem, OptionGroup, PickedOption } from "./types";

export type DealPart = { item_id: string; name: string; qty: number };
export type OptionResult =
  | { ok: true; picked: PickedOption[]; extra: number; choiceIds: string[]; parts?: DealPart[]; partsCost?: number | null }
  | { ok: false; error: string };

/** Minimal dish info a deal needs to look up what's inside it. */
export type MenuLite = { id: string; name: string; price: number; available: boolean; cost?: number | null };
export const DEAL_GROUP = "In the deal";
export const menuLite = (menu: Pick<MenuItem, "id" | "name" | "price" | "available" | "cost">[]) =>
  new Map<string, MenuLite>(menu.map((m) => [m.id, { id: m.id, name: m.name, price: Number(m.price), available: m.available, cost: m.cost ?? null }]));
export const isDeal = (m: { deal?: DealConfig | null }) => !!m.deal && Array.isArray(m.deal.slots) && m.deal.slots.length > 0;
export const isChoiceSlot = (s: DealSlot) => !s.item_id && Array.isArray(s.choices) && s.choices.length > 0;
/** One pick in a choice slot, carried in choiceIds: "<slot>.<n>:<dish id>" (n = 0 … qty-1). */
export const dealPick = (slotId: string, n: number, itemId: string) => `${slotId}.${n}:${itemId}`;

/**
 * Validates a deal's picks against its slots and the current menu; returns what's inside (for the kitchen ticket,
 * stock and reports), the extra price of upgrades, and the combined cost of the dishes inside (null if any is unknown).
 */
export function resolveDeal(item: { name: string; deal?: DealConfig | null }, choiceIds: string[], menu: Map<string, MenuLite>): OptionResult {
  const slots = item.deal?.slots ?? [];
  const given = new Set(choiceIds);
  const used: string[] = [];
  const counts = new Map<string, DealPart>();
  let extra = 0;
  let cost: number | null = 0;
  const addPart = (m: MenuLite, qty: number) => {
    const p = counts.get(m.id) ?? { item_id: m.id, name: m.name, qty: 0 };
    p.qty += qty;
    counts.set(m.id, p);
    cost = cost === null || m.cost == null ? null : cost + Number(m.cost) * qty;
  };
  for (const s of slots) {
    const qty = Math.max(1, Math.round(Number(s.qty) || 1));
    if (!isChoiceSlot(s)) {
      const m = s.item_id ? menu.get(s.item_id) : undefined;
      if (!m) return { ok: false, error: `${item.name} has changed. Please add it again.` };
      if (!m.available) return { ok: false, error: `${m.name} in ${item.name} is sold out today.` };
      addPart(m, qty);
      continue;
    }
    for (let n = 0; n < qty; n++) {
      const pick = [...given].find((x) => x.startsWith(`${s.id}.${n}:`));
      if (!pick) return { ok: false, error: `Please choose ${s.label || "an option"}${qty > 1 ? ` ${n + 1}` : ""} for ${item.name}` };
      given.delete(pick);
      const itemId = pick.slice(pick.indexOf(":") + 1);
      const c = s.choices!.find((x) => x.item_id === itemId);
      const m = menu.get(itemId);
      if (!c || !m) return { ok: false, error: `${item.name} has changed. Please add it again.` };
      if (!m.available) return { ok: false, error: `${m.name} is sold out — choose another ${s.label || "option"}.` };
      extra += Number(c.extra) || 0;
      used.push(pick);
      addPart(m, 1);
    }
  }
  if (given.size) return { ok: false, error: `${item.name} has changed. Please add it again.` };
  const parts = [...counts.values()];
  return {
    ok: true,
    picked: parts.map((p) => ({ group: DEAL_GROUP, name: `${p.qty}× ${p.name}`, price: 0 })),
    extra: roundMoney(extra, 3),
    choiceIds: used.sort(),
    parts,
    partsCost: cost === null ? null : roundMoney(cost, 3),
  };
}

/** Is the deal orderable right now (every fixed dish available, every choice slot has something available)? */
export function dealAvailable(item: { deal?: DealConfig | null }, menu: Map<string, MenuLite>) {
  return (item.deal?.slots ?? []).every((s) =>
    isChoiceSlot(s) ? s.choices!.some((c) => menu.get(c.item_id)?.available) : !!(s.item_id && menu.get(s.item_id)?.available),
  );
}

/** What the same dishes cost on their own (cheapest choice per slot) — for "Save Rs X". */
export function dealValue(item: { deal?: DealConfig | null }, menu: Map<string, MenuLite>) {
  let v = 0;
  for (const s of item.deal?.slots ?? []) {
    const qty = Math.max(1, Number(s.qty) || 1);
    const prices = isChoiceSlot(s) ? s.choices!.map((c) => menu.get(c.item_id)?.price).filter((x): x is number => x != null) : [menu.get(s.item_id ?? "")?.price ?? 0];
    v += (prices.length ? Math.min(...prices) : 0) * qty;
  }
  return roundMoney(v, 3);
}

/** Text of what's inside a deal, e.g. "2× Crumbed Chick · Fries · 2 drinks of your choice". */
export function dealSummary(item: { deal?: DealConfig | null }, menu: Map<string, MenuLite>) {
  return (item.deal?.slots ?? [])
    .map((s) => {
      const q = Math.max(1, Number(s.qty) || 1);
      if (isChoiceSlot(s)) return `${q > 1 ? `${q}× ` : ""}${s.label || "choice"}`;
      const n = menu.get(s.item_id ?? "")?.name ?? "?";
      return `${q > 1 ? `${q}× ` : ""}${n}`;
    })
    .join(" + ");
}

/**
 * Validates chosen option ids against a dish's option groups and prices them.
 * Used by both the browser (to show the price) and the server (the source of truth).
 */
export function resolveOptions(
  item: Pick<MenuItem, "name" | "option_groups"> & { deal?: DealConfig | null },
  choiceIds: string[],
  menu?: Map<string, MenuLite>,
): OptionResult {
  if (isDeal(item)) return menu ? resolveDeal(item, choiceIds, menu) : { ok: false, error: `${item.name} needs the menu to check` };
  const groups: OptionGroup[] = Array.isArray(item.option_groups) ? item.option_groups : [];
  const chosen = new Set(choiceIds);
  const picked: PickedOption[] = [];
  const ids: string[] = [];
  let extra = 0;

  for (const g of groups) {
    const hits = g.choices.filter((c) => chosen.has(c.id));
    const max = Math.max(1, Number(g.max) || 1);
    if (g.required && hits.length === 0) return { ok: false, error: `Please choose ${g.name} for ${item.name}` };
    if (hits.length > max) return { ok: false, error: `Too many choices for ${g.name} on ${item.name}` };
    for (const c of hits) {
      if (c.available === false) return { ok: false, error: `${c.name} is not available for ${item.name}` };
      const price = Number(c.price) || 0;
      picked.push({ group: g.name, name: c.name, price });
      ids.push(c.id);
      extra += price;
      chosen.delete(c.id);
    }
  }
  if (chosen.size) return { ok: false, error: `Some options for ${item.name} have changed. Please add it again.` };
  return { ok: true, picked, extra: roundMoney(extra, 3), choiceIds: ids };
}

export function cartKey(itemId: string, choiceIds: string[]) {
  return [itemId, ...[...choiceIds].sort()].join("|");
}

export function optionsText(opts: PickedOption[] | undefined) {
  return (opts ?? []).map((o) => o.name).join(", ");
}

/** Short random id for option groups/choices created in the admin. */
export function newId() {
  return Math.random().toString(36).slice(2, 10);
}
