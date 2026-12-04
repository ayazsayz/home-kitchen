"use client";
import { money, type Currency } from "@/lib/format";
import { isChoiceSlot, newId } from "@/lib/options";
import type { Category, DealConfig, DealSlot, MenuItem } from "@/lib/types";

/** Edits what's inside a combo deal: fixed dishes (2× Crumbed Chick) and choices (Drink: Pepsi / 7up / Sprite). */
export default function DealEditor({
  value,
  onChange,
  dishes,
  categories,
  price,
  cur,
}: {
  value: DealConfig;
  onChange: (v: DealConfig) => void;
  /** the menu without other deals */
  dishes: MenuItem[];
  categories: Category[];
  price: number;
  cur: Currency;
}) {
  const slots = value.slots;
  const set = (id: string, patch: Partial<DealSlot>) => onChange({ slots: slots.map((s) => (s.id === id ? { ...s, ...patch } : s)) });
  const byCat = categories
    .map((c) => ({ c, list: dishes.filter((d) => d.category_id === c.id) }))
    .concat([{ c: { id: "__none", name: "Other", sort: 9999 }, list: dishes.filter((d) => !d.category_id) }])
    .filter((g) => g.list.length);
  const dish = (id?: string | null) => dishes.find((d) => d.id === id);

  // value bought separately (cheapest choice) and cost of what's inside
  let value$ = 0;
  let cost: number | null = 0;
  for (const s of slots) {
    const q = Math.max(1, Number(s.qty) || 1);
    const ds = isChoiceSlot(s) ? s.choices!.map((c) => dish(c.item_id)).filter((d): d is MenuItem => !!d) : [dish(s.item_id)].filter((d): d is MenuItem => !!d);
    if (!ds.length) continue;
    const cheapest = ds.reduce((a, b) => (b.price < a.price ? b : a));
    value$ += cheapest.price * q;
    cost = cost === null || cheapest.cost == null ? null : cost + cheapest.cost * q;
  }

  return (
    <fieldset className="space-y-3 rounded-xl border-2 border-amber-300 bg-amber-50/40 p-3" data-testid="deal-editor">
      <legend className="px-1 text-sm font-semibold">🍔🍟🥤 What&apos;s in the deal</legend>
      {slots.length === 0 && <p className="text-sm text-muted">Add the dishes in this deal, e.g. 2× Crumbed Chick, 1× Fries, and 2 drinks the customer chooses.</p>}
      {slots.map((s, idx) => {
        const choice = isChoiceSlot(s) || (s.choices !== undefined && !s.item_id);
        return (
          <div key={s.id} className="space-y-2 rounded-lg border border-line bg-paper p-2.5" data-testid="deal-slot">
            <div className="flex flex-wrap items-center gap-2">
              <input className="input !w-16 py-1.5 text-sm" type="number" min={1} max={20} value={s.qty} aria-label={`Quantity ${idx + 1}`}
                onChange={(e) => set(s.id, { qty: Math.max(1, Math.min(20, Number(e.target.value) || 1)) })} />
              <span className="text-sm">×</span>
              <select className="input !w-auto py-1.5 text-sm" value={choice ? "choice" : "fixed"} aria-label={`Type ${idx + 1}`}
                onChange={(e) => set(s.id, e.target.value === "choice" ? { item_id: null, choices: s.choices ?? [], label: s.label || "Drink" } : { item_id: s.item_id ?? "", choices: undefined })}>
                <option value="fixed">Fixed dish</option>
                <option value="choice">Customer chooses</option>
              </select>
              {!choice && (
                <select className="input order-last min-w-0 basis-full py-1.5 text-sm" value={s.item_id ?? ""} aria-label={`Dish ${idx + 1}`} onChange={(e) => set(s.id, { item_id: e.target.value })}>
                  <option value="">Choose dish…</option>
                  {byCat.map((g) => (
                    <optgroup key={g.c.id} label={g.c.name}>
                      {g.list.map((d) => <option key={d.id} value={d.id}>{d.name} — {money(d.price, cur)}</option>)}
                    </optgroup>
                  ))}
                </select>
              )}
              {choice && (
                <input className="input order-last min-w-0 basis-full py-1.5 text-sm" placeholder="e.g. Drink" value={s.label} aria-label={`Choice name ${idx + 1}`}
                  onChange={(e) => set(s.id, { label: e.target.value })} />
              )}
              <button type="button" className="ms-auto px-1 text-red-600" aria-label={`Remove ${idx + 1}`} onClick={() => onChange({ slots: slots.filter((x) => x.id !== s.id) })}>✕</button>
            </div>
            {choice && (
              <div className="max-h-48 space-y-2 overflow-y-auto rounded-lg bg-cream/60 p-2">
                <p className="text-xs text-muted">Tick what the customer can choose from{s.qty > 1 ? ` (they choose ${s.qty} times)` : ""}. Add a price for upgrades.</p>
                {byCat.map((g) => (
                  <div key={g.c.id}>
                    <div className="text-xs font-semibold uppercase text-muted">{g.c.name}</div>
                    {g.list.map((d) => {
                      const c = (s.choices ?? []).find((x) => x.item_id === d.id);
                      return (
                        <div key={d.id} className="flex items-center gap-2 py-0.5 text-sm">
                          <label className="flex flex-1 items-center gap-2">
                            <input type="checkbox" className="h-4 w-4 accent-brand" checked={!!c} aria-label={`${s.label || "Choice"}: ${d.name}`}
                              onChange={(e) => set(s.id, { choices: e.target.checked ? [...(s.choices ?? []), { item_id: d.id, extra: 0 }] : (s.choices ?? []).filter((x) => x.item_id !== d.id) })} />
                            {d.name}
                          </label>
                          {c && (
                            <input className="input !w-24 py-1 text-xs" type="number" min={0} step="any" placeholder="+ price" value={c.extra || ""} aria-label={`Extra for ${d.name}`}
                              onChange={(e) => set(s.id, { choices: (s.choices ?? []).map((x) => (x.item_id === d.id ? { ...x, extra: Math.max(0, Number(e.target.value) || 0) } : x)) })} />
                          )}
                        </div>
                      );
                    })}
                  </div>
                ))}
              </div>
            )}
          </div>
        );
      })}
      <div className="flex flex-wrap gap-3">
        <button type="button" className="text-sm font-semibold text-brand" onClick={() => onChange({ slots: [...slots, { id: newId(), label: "", qty: 1, item_id: "" }] })}>+ Add dish</button>
        <button type="button" className="text-sm font-semibold text-brand" onClick={() => onChange({ slots: [...slots, { id: newId(), label: "Drink", qty: 1, item_id: null, choices: [] }] })}>+ Add a choice (e.g. drink)</button>
      </div>
      {slots.length > 0 && (
        <p className="text-sm" data-testid="deal-value">
          Bought separately: <b>{money(value$, cur)}</b>
          {Number(price) > 0 && value$ > Number(price) && <> · customers save <b className="text-ok">{money(value$ - Number(price), cur)}</b></>}
          {cost !== null && Number(price) > 0 && <> · cost {money(cost, cur)} · margin <b>{Math.round(((Number(price) - cost) / Number(price)) * 100)}%</b></>}
          <span className="block text-xs text-muted">Stock and the kitchen ticket use the dishes inside. The deal is sold out automatically when one of them is.</span>
        </p>
      )}
    </fieldset>
  );
}

/** Ready to save? (every fixed slot has a dish, every choice has a name and at least one dish) */
export function dealProblem(d: DealConfig): string {
  if (!d.slots.length) return "Add the dishes in the deal";
  for (const s of d.slots) {
    if (s.choices !== undefined && !s.item_id) {
      if (!s.label.trim()) return "Give each choice a name, e.g. Drink";
      if (!s.choices.length) return `Tick the dishes customers can choose for "${s.label}"`;
    } else if (!s.item_id) return "Choose a dish for each line of the deal";
  }
  return "";
}
