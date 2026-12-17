"use client";
import { planLimitMessage } from "@/lib/plans";
import { IMAGE_SIZES, shrinkImage } from "@/lib/image";
import { uid } from "@/lib/uid";
import { useCallback, useEffect, useMemo, useState } from "react";
import { supabaseBrowser } from "@/lib/supabase";
import { money, normalise } from "@/lib/format";
import { useShop } from "@/lib/use-currency";
import { bizDate, bizStartIso, bizToday } from "@/lib/tz";
import type { Category, DishTag, I18nText, Lang, MenuItem } from "@/lib/types";
import { LANGS } from "@/lib/i18n";
import { fmtQty, recipeCost } from "@/lib/inventory";
import type { StockItem } from "@/lib/types";
import OptionGroupsEditor from "./OptionGroupsEditor";
import DealEditor, { dealProblem } from "./DealEditor";
import { dealSummary, isDeal, menuLite } from "@/lib/options";
import { clientBranchId, clientRestaurantId } from "@/lib/restaurant-client";

const TAGS: { key: DishTag; label: string }[] = [
  { key: "spicy", label: "🌶️ Spicy" },
  { key: "chef", label: "⭐ Chef's pick" },
  { key: "new", label: "🆕 New" },
  { key: "suggest", label: "✨ Suggest at checkout" },
];

type Draft = Omit<MenuItem, "id"> & { id?: string };
type BranchRow = { branch_id: string; menu_item_id: string; price: number | null; price_foodpanda: number | null; available: boolean | null };
const EMPTY: Draft = {
  category_id: null, name: "", description: "", price: 0, image_url: "", available: true, sort: 0, option_groups: [], daily_limit: null,
  cost: null, name_i18n: {}, description_i18n: {}, tags: [],
};

export default function MenuAdmin() {
  const db = useMemo(() => supabaseBrowser(), []);
  const { cur, tz, dayEnd, ready } = useShop();
  const [soldToday, setSoldToday] = useState<Record<string, number>>({});
  const [cats, setCats] = useState<Category[]>([]);
  const [items, setItems] = useState<MenuItem[]>([]);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [newCat, setNewCat] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const [langs, setLangs] = useState<Lang[]>([]); // extra customer languages turned on in Settings
  const [stock, setStock] = useState<StockItem[]>([]);
  const [recipes, setRecipes] = useState<{ menu_item_id: string; stock_item_id: string; qty: number }[]>([]);
  const [recipe, setRecipe] = useState<{ key: string; stock_item_id: string; qty: string }[]>([]); // recipe of the dish being edited
  // branches: each can have its own price / foodpanda price / sold-out for a dish
  const [branchList, setBranchList] = useState<{ id: string; name: string }[]>([]);
  const [overrides, setOverrides] = useState<BranchRow[]>([]);
  const [bEdit, setBEdit] = useState<Record<string, { price: string; fp: string; soldOut: boolean }>>({}); // for the dish being edited
  const here = branchList.length > 1 ? branchList.find((b) => b.id === clientBranchId()) ?? null : null; // branch chosen in the menu bar
  const ovOf = (branchId: string, itemId: string) => overrides.find((o) => o.branch_id === branchId && o.menu_item_id === itemId);

  const load = useCallback(async () => {
    const [c, i, st] = await Promise.all([
      db.from("categories").select("*").eq("restaurant_id", clientRestaurantId()).order("sort"),
      db.from("menu_items").select("*").eq("restaurant_id", clientRestaurantId()).order("sort"),
      db.from("settings").select("languages").eq("restaurant_id", clientRestaurantId()).single(),
    ]);
    setLangs(((st.data?.languages ?? []) as Lang[]).filter((l) => l === "ar" || l === "ur"));
    const [si, rl] = await Promise.all([db.from("stock_items").select("*").eq("active", true).order("name"), db.from("recipe_lines").select("*")]);
    setStock((si.data ?? []).map((x) => normalise(x) as StockItem));
    const [bl, bo] = await Promise.all([
      db.from("branches").select("id, name, is_main").eq("restaurant_id", clientRestaurantId()).eq("active", true).order("is_main", { ascending: false }).order("sort"),
      db.from("branch_menu").select("*").eq("restaurant_id", clientRestaurantId()),
    ]);
    setBranchList(bl.data ?? []);
    setOverrides((bo.data ?? []) as BranchRow[]);
    setRecipes((rl.data ?? []).map((x) => ({ ...x, qty: Number(x.qty) })));
    setCats(c.data ?? []);
    setItems((i.data ?? []).map((x) => ({ ...normalise(x), option_groups: x.option_groups ?? [], tags: x.tags ?? [] }) as MenuItem));
    if (!ready) return;
    // Sold today (for daily limits): orders whose service day is today in the shop's time zone.
    const today = bizToday(tz, dayEnd);
    const from = bizStartIso(today, tz, dayEnd);
    const { data: os } = await db
      .from("orders")
      .select("status, created_at, scheduled_for, order_items(menu_item_id, qty)")
      .or(`created_at.gte.${from},scheduled_for.gte.${from}`)
      .neq("status", "rejected");
    const sold: Record<string, number> = {};
    for (const o of os ?? []) {
      if (bizDate(o.scheduled_for ?? o.created_at, tz, dayEnd) !== today) continue;
      for (const it of (o.order_items ?? []) as { menu_item_id: string | null; qty: number }[]) {
        if (it.menu_item_id) sold[it.menu_item_id] = (sold[it.menu_item_id] ?? 0) + it.qty;
      }
    }
    setSoldToday(sold);
  }, [db, tz, dayEnd, ready]);
  useEffect(() => {
    load();
  }, [load]);

  async function addCategory() {
    if (!newCat.trim()) return;
    await db.from("categories").insert({ name: newCat.trim(), sort: cats.length + 1 });
    setNewCat("");
    load();
  }
  async function renameCategory(c: Category) {
    const name = prompt("Category name", c.name);
    if (!name?.trim()) return;
    const name_i18n: I18nText = { ...(c.name_i18n ?? {}) };
    for (const l of langs) {
      const v = prompt(`Category name in ${LANGS.find((x) => x.lang === l)?.label} (optional)`, name_i18n[l] ?? "");
      if (v !== null) name_i18n[l] = v.trim();
    }
    await db.from("categories").update({ name: name.trim(), name_i18n }).eq("id", c.id);
    load();
  }
  async function deleteCategory(c: Category) {
    if (!confirm(`Delete "${c.name}"? Its dishes move to "Other".`)) return;
    await db.from("categories").delete().eq("id", c.id);
    load();
  }
  async function moveCategory(c: Category, dir: -1 | 1) {
    const idx = cats.findIndex((x) => x.id === c.id);
    const swap = cats[idx + dir];
    if (!swap) return;
    await Promise.all([
      db.from("categories").update({ sort: swap.sort }).eq("id", c.id),
      db.from("categories").update({ sort: c.sort }).eq("id", swap.id),
    ]);
    load();
  }

  /** Sold-out switch: for the branch chosen in the menu bar, or the whole menu when "All branches". */
  async function toggle(i: MenuItem) {
    if (here) {
      const o = ovOf(here.id, i.id);
      const soldOut = !(o?.available === false);
      const row = { branch_id: here.id, menu_item_id: i.id, price: o?.price ?? null, price_foodpanda: o?.price_foodpanda ?? null, available: soldOut ? false : null };
      setOverrides((cur) => [...cur.filter((x) => !(x.branch_id === here.id && x.menu_item_id === i.id)), row]);
      if (row.price == null && row.price_foodpanda == null && row.available == null) await db.from("branch_menu").delete().eq("branch_id", here.id).eq("menu_item_id", i.id);
      else await db.from("branch_menu").upsert(row);
      return;
    }
    setItems((cur) => cur.map((x) => (x.id === i.id ? { ...x, available: !x.available } : x)));
    await db.from("menu_items").update({ available: !i.available }).eq("id", i.id);
  }

  async function uploadImage(original: File) {
    setBusy(true);
    setErr("");
    const file = await shrinkImage(original, IMAGE_SIZES.dish);
    const ext = file.name.split(".").pop() || "jpg";
    const path = `${clientRestaurantId()}/${uid()}.${ext}`;
    const { error } = await db.storage.from("menu").upload(path, file, { cacheControl: "31536000", contentType: file.type });
    setBusy(false);
    if (error) return setErr(error.message);
    const { data } = db.storage.from("menu").getPublicUrl(path);
    setDraft((d) => (d ? { ...d, image_url: data.publicUrl } : d));
  }

  async function save(e: React.FormEvent) {
    e.preventDefault();
    if (!draft) return;
    setBusy(true);
    setErr("");
    const { id, ...row } = draft;
    if (row.deal) {
      const problem = dealProblem(row.deal);
      if (problem) {
        setBusy(false);
        return setErr(problem);
      }
    }
    const payload = {
      ...row,
      price: Number(row.price) || 0,
      cost: row.cost === null || row.cost === undefined || (row.cost as unknown) === "" ? null : Math.max(0, Number(row.cost) || 0),
      ...("price_foodpanda" in row
        ? { price_foodpanda: row.price_foodpanda == null || (row.price_foodpanda as unknown) === "" ? null : Math.max(0, Number(row.price_foodpanda) || 0) }
        : {}),
      sort: Number(row.sort) || 0,
      daily_limit: row.daily_limit === null || (row.daily_limit as unknown) === "" ? null : Math.max(0, Math.round(Number(row.daily_limit))),
      // drop empty choices / groups
      option_groups: row.option_groups
        .map((g) => ({ ...g, name: g.name.trim(), choices: g.choices.filter((c) => c.name.trim()) }))
        .filter((g) => g.name && g.choices.length),
    };
    if (row.deal) {
      // a deal's cost = the dishes inside (cheapest choice); stock is taken from those dishes
      const lite = menuLite(items);
      let c: number | null = 0;
      for (const sl of row.deal.slots) {
        const ids = sl.item_id ? [sl.item_id] : (sl.choices ?? []).map((x) => x.item_id);
        const costs = ids.map((x) => lite.get(x)?.cost).filter((x): x is number => x != null);
        c = c === null || costs.length < ids.length || !costs.length ? null : c + Math.min(...costs) * Math.max(1, sl.qty);
      }
      payload.cost = c;
      payload.option_groups = [];
    } else if ("deal" in row) payload.deal = null;
    // With a recipe, the dish cost comes from its ingredients.
    const lines = row.deal ? [] : recipe.filter((l) => l.stock_item_id && Number(l.qty) > 0).map((l) => ({ stock_item_id: l.stock_item_id, qty: Number(l.qty) }));
    if (lines.length) payload.cost = recipeCost(lines, stock);
    const res = id
      ? await db.from("menu_items").update(payload).eq("id", id).select("id").single()
      : await db.from("menu_items").insert(payload).select("id").single();
    if (res.error) {
      setBusy(false);
      return setErr(planLimitMessage(res.error.message) ?? res.error.message);
    }
    const dishId = res.data.id as string;
    // branch prices / sold-out: save only what differs from the menu
    for (const b of branchList.length > 1 ? branchList : []) {
      const e = bEdit[b.id];
      const price = e?.price === "" || e?.price == null ? null : Number(e.price);
      const fpp = e?.fp === "" || e?.fp == null ? null : Number(e.fp);
      const available = e?.soldOut ? false : null;
      const { error: berr } = price == null && fpp == null && available == null
        ? await db.from("branch_menu").delete().eq("branch_id", b.id).eq("menu_item_id", dishId)
        : await db.from("branch_menu").upsert({ branch_id: b.id, menu_item_id: dishId, price, price_foodpanda: fpp, available });
      if (berr) {
        setBusy(false);
        return setErr(berr.message);
      }
    }
    const had = recipes.some((r) => r.menu_item_id === dishId);
    if (had || lines.length) {
      await db.from("recipe_lines").delete().eq("menu_item_id", dishId);
      if (lines.length) {
        const merged = Object.values(lines.reduce<Record<string, { stock_item_id: string; qty: number }>>((acc, l) => {
          acc[l.stock_item_id] = { stock_item_id: l.stock_item_id, qty: (acc[l.stock_item_id]?.qty ?? 0) + l.qty };
          return acc;
        }, {}));
        const { error: rerr } = await db.from("recipe_lines").insert(merged.map((l) => ({ ...l, menu_item_id: dishId })));
        if (rerr) {
          setBusy(false);
          return setErr(rerr.message);
        }
      }
    }
    setBusy(false);
    setDraft(null);
    load();
  }

  async function remove() {
    if (!draft?.id || !confirm(`Delete "${draft.name}"? Past orders keep their copy.`)) return;
    await db.from("menu_items").delete().eq("id", draft.id);
    setDraft(null);
    load();
  }

  const groups = [...cats, { id: "__none", name: "Other", sort: 9999 }]
    .map((c) => ({ c, list: items.filter((i) => (i.category_id ?? "__none") === c.id) }))
    .filter((g) => g.c.id !== "__none" || g.list.length);

  return (
    <div className="grid grid-cols-1 gap-6 lg:grid-cols-[260px_minmax(0,1fr)]">
      <aside className="space-y-3">
        <h2 className="font-semibold">Categories</h2>
        <ul className="card divide-y divide-line">
          {cats.map((c, idx) => (
            <li key={c.id} className="flex items-center gap-1 px-3 py-2 text-sm">
              <span className="flex-1">{c.name}</span>
              <button className="px-1 text-muted disabled:opacity-30" disabled={idx === 0} onClick={() => moveCategory(c, -1)}>↑</button>
              <button className="px-1 text-muted disabled:opacity-30" disabled={idx === cats.length - 1} onClick={() => moveCategory(c, 1)}>↓</button>
              <button className="px-1 text-muted" onClick={() => renameCategory(c)}>Edit</button>
              <button className="px-1 text-red-600" onClick={() => deleteCategory(c)}>✕</button>
            </li>
          ))}
        </ul>
        <div className="flex gap-2">
          <input className="input py-2" placeholder="New category" value={newCat} onChange={(e) => setNewCat(e.target.value)} />
          <button className="btn-ghost" onClick={addCategory}>Add</button>
        </div>
      </aside>

      <section className="space-y-5">
        <div className="flex items-center justify-between">
          <h1 className="text-2xl font-bold">Menu</h1>
          <div className="flex gap-2">
            <button className="btn-ghost" onClick={() => {
              const dealCat = cats.find((c) => /deal|combo/i.test(c.name));
              setDraft({ ...EMPTY, category_id: dealCat?.id ?? cats[0]?.id ?? null, deal: { slots: [] } });
              setRecipe([]);
              setBEdit({});
            }}>+ Add deal</button>
            <button className="btn" onClick={() => { setDraft({ ...EMPTY, category_id: cats[0]?.id ?? null }); setRecipe([]); setBEdit({}); }}>+ Add dish</button>
          </div>
        </div>

        {groups.map(({ c, list }) => (
          <div key={c.id}>
            <h3 className="mb-2 text-sm font-semibold uppercase tracking-wide text-muted">{c.name}</h3>
            <ul className="card divide-y divide-line">
              {list.length === 0 && <li className="px-3 py-3 text-sm text-muted">No dishes yet</li>}
              {list.map((i) => (
                <li key={i.id} className="flex items-center gap-3 px-3 py-2">
                  {i.image_url ? (
                    // eslint-disable-next-line @next/next/no-img-element
                    <img src={i.image_url} alt="" className="h-10 w-10 rounded-lg object-cover" />
                  ) : (
                    <div className="h-10 w-10 rounded-lg bg-cream" />
                  )}
                  <button className="min-w-0 flex-1 text-left" onClick={() => { setDraft(i); setBEdit(Object.fromEntries(overrides.filter((o) => o.menu_item_id === i.id).map((o) => [o.branch_id, { price: o.price == null ? "" : String(o.price), fp: o.price_foodpanda == null ? "" : String(o.price_foodpanda), soldOut: o.available === false }]))); setRecipe(recipes.filter((r) => r.menu_item_id === i.id).map((r) => ({ key: uid(), stock_item_id: r.stock_item_id, qty: String(r.qty) }))); }}>
                    <div className="font-medium">{i.name}</div>
                    <div className="truncate text-sm text-muted">
                      {isDeal(i) && <span className="mr-1 rounded bg-amber-100 px-1.5 text-xs font-semibold text-amber-900">Deal · {dealSummary(i, menuLite(items))}</span>}
                      {i.option_groups.length > 0 && (
                        <span className="mr-1 rounded bg-cream px-1.5 text-xs">{i.option_groups.map((g) => g.name).join(" · ")}</span>
                      )}
                      {i.description}
                    </div>
                  </button>
                  {i.daily_limit != null && (
                    <span
                      className={`whitespace-nowrap rounded-md px-2 py-0.5 text-xs font-medium ${
                        (soldToday[i.id] ?? 0) >= i.daily_limit ? "bg-red-100 text-red-800" : "bg-cream text-muted"
                      }`}
                      title="Sold today / daily limit"
                    >
                      {soldToday[i.id] ?? 0}/{i.daily_limit} today
                    </span>
                  )}
                  <span className="w-24 text-right">
                    {money(here ? ovOf(here.id, i.id)?.price ?? i.price : i.price, cur)}
                    {i.cost != null && i.price > 0 && (
                      <span className={`block text-xs ${margin(i.price, i.cost) < 30 ? "text-red-700" : "text-muted"}`} title="Profit margin">
                        {margin(i.price, i.cost)}% margin
                      </span>
                    )}
                  </span>
                  <label className="flex items-center gap-1.5 text-sm">
                    {(() => {
                      const on = here ? i.available && ovOf(here.id, i.id)?.available !== false : i.available;
                      return (
                        <>
                          <input type="checkbox" className="h-4 w-4 accent-ok" checked={on} onChange={() => toggle(i)} aria-label={`${i.name} available${here ? ` at ${here.name}` : ""}`} disabled={!!here && !i.available} />
                          {on ? "Available" : "Sold out"}{here && <span className="text-xs text-muted">· {here.name}</span>}
                        </>
                      );
                    })()}
                  </label>
                </li>
              ))}
            </ul>
          </div>
        ))}
      </section>

      {draft && (
        <div className="fixed inset-0 z-30 grid place-items-center bg-black/40 p-4" onClick={() => setDraft(null)}>
          <form onSubmit={save} onClick={(e) => e.stopPropagation()} className="card max-h-[92dvh] w-full max-w-lg space-y-3 overflow-y-auto p-5">
            <h2 className="text-lg font-bold">{draft.deal ? (draft.id ? "Edit deal" : "New deal") : draft.id ? "Edit dish" : "New dish"}</h2>
            <div>
              <label className="label">Name</label>
              <input className="input" required value={draft.name} onChange={(e) => setDraft({ ...draft, name: e.target.value })} />
            </div>
            <div>
              <label className="label">Description</label>
              <input className="input" value={draft.description} onChange={(e) => setDraft({ ...draft, description: e.target.value })} />
            </div>
            {langs.map((l) => {
              const label = LANGS.find((x) => x.lang === l)?.label;
              return (
                <div key={l} className="grid grid-cols-1 gap-2 rounded-xl bg-cream p-3 sm:grid-cols-2" dir="rtl" lang={l}>
                  <div>
                    <label className="label" htmlFor={`name-${l}`}>Name · {label}</label>
                    <input id={`name-${l}`} className="input" value={draft.name_i18n?.[l] ?? ""}
                      onChange={(e) => setDraft({ ...draft, name_i18n: { ...draft.name_i18n, [l]: e.target.value } })} />
                  </div>
                  <div>
                    <label className="label" htmlFor={`desc-${l}`}>Description · {label}</label>
                    <input id={`desc-${l}`} className="input" value={draft.description_i18n?.[l] ?? ""}
                      onChange={(e) => setDraft({ ...draft, description_i18n: { ...draft.description_i18n, [l]: e.target.value } })} />
                  </div>
                </div>
              );
            })}
            {langs.length > 0 && <p className="-mt-1 text-xs text-muted">Leave empty to show the English text.</p>}
            <div className="grid grid-cols-2 gap-3 sm:grid-cols-3">
              <div>
                <label className="label" htmlFor="dish-price">Price</label>
                <input id="dish-price" className="input" type="number" min={0} step="any" required value={draft.price}
                  onChange={(e) => setDraft({ ...draft, price: e.target.value as unknown as number })} />
              </div>
              <div>
                <label className="label" htmlFor="dish-cost">Cost to make</label>
                <input id="dish-cost" className="input disabled:bg-cream disabled:text-muted" type="number" min={0} step="any" placeholder="optional" value={draft.cost ?? ""}
                  disabled={recipe.some((l) => l.stock_item_id && Number(l.qty) > 0)} title="Worked out from the recipe below"
                  onChange={(e) => setDraft({ ...draft, cost: e.target.value === "" ? null : (e.target.value as unknown as number) })} />
              </div>
              <div>
                <label className="label" htmlFor="dish-fp-price">foodpanda price</label>
                <input id="dish-fp-price" className="input" type="number" min={0} step="any" placeholder="same as menu" value={draft.price_foodpanda ?? ""}
                  onChange={(e) => setDraft({ ...draft, price_foodpanda: e.target.value === "" ? null : (e.target.value as unknown as number) })} />
              </div>
              <div className="col-span-2 sm:col-span-1">
                <label className="label">Category</label>
                <select className="input" value={draft.category_id ?? ""}
                  onChange={(e) => setDraft({ ...draft, category_id: e.target.value || null })}>
                  <option value="">Other</option>
                  {cats.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
                </select>
              </div>
            </div>
            {draft.cost != null && (draft.cost as unknown) !== "" && Number(draft.price) > 0 && (
              <p className="-mt-1 text-sm" data-testid="margin-hint">
                Profit per dish: <b>{money(Number(draft.price) - Number(draft.cost), cur)}</b> · margin <b>{margin(Number(draft.price), Number(draft.cost))}%</b>
                <span className="text-muted"> (base price; options not included)</span>
              </p>
            )}
            <div className="grid grid-cols-3 gap-3">
              <div>
                <label className="label">Sort order</label>
                <input className="input" type="number" value={draft.sort}
                  onChange={(e) => setDraft({ ...draft, sort: e.target.value as unknown as number })} />
              </div>
              <div className="col-span-2">
                <label className="label">Photo</label>
                <input type="file" accept="image/*" className="text-sm"
                  onChange={(e) => e.target.files?.[0] && uploadImage(e.target.files[0])} />
              </div>
            </div>
            {draft.image_url && (
              <div className="flex items-center gap-3">
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img src={draft.image_url} alt="" className="h-16 w-16 rounded-lg object-cover" />
                <button type="button" className="text-sm text-red-600" onClick={() => setDraft({ ...draft, image_url: "" })}>Remove photo</button>
              </div>
            )}
            <div>
              <label className="label" htmlFor="daily-limit">Daily limit (leave empty for no limit)</label>
              <input id="daily-limit" className="input" type="number" min={0} step={1} placeholder="e.g. 20"
                value={draft.daily_limit ?? ""}
                onChange={(e) => setDraft({ ...draft, daily_limit: e.target.value === "" ? null : (e.target.value as unknown as number) })} />
              <p className="mt-1 text-xs text-muted">How many you can make per day. The menu shows &quot;only N left&quot; and marks it sold out at 0. Resets every day.</p>
            </div>
            {draft.deal && (
              <DealEditor value={draft.deal} onChange={(deal) => setDraft({ ...draft, deal })} dishes={items.filter((x) => !isDeal(x) && x.id !== draft.id)}
                categories={cats} price={Number(draft.price) || 0} cur={cur} />
            )}
            {!draft.deal && <fieldset className="space-y-2 rounded-xl border border-line p-3" data-testid="recipe-editor">
              <legend className="px-1 text-sm font-semibold">🧾 Recipe — what goes into one portion</legend>
              {stock.length === 0 ? (
                <p className="text-xs text-muted">Add your ingredients on the <a className="text-brand underline" href="/admin/stock">Stock</a> page first. Then stock goes down automatically when this dish is sold, and its cost is worked out for you.</p>
              ) : (
                <>
                  {recipe.map((l, idx) => {
                    const it = stock.find((s) => s.id === l.stock_item_id);
                    return (
                      <div key={l.key} className="grid grid-cols-[minmax(0,1fr)_6rem_1.5rem] items-center gap-2">
                        <select className="input py-1.5 text-sm" value={l.stock_item_id} aria-label={`Ingredient ${idx + 1}`}
                          onChange={(e) => setRecipe(recipe.map((x) => (x.key === l.key ? { ...x, stock_item_id: e.target.value } : x)))}>
                          <option value="">Choose ingredient…</option>
                          {stock.map((s) => <option key={s.id} value={s.id}>{s.name} ({s.unit})</option>)}
                        </select>
                        <input className="input py-1.5 text-sm" type="number" min={0} step="any" placeholder={it?.unit ?? "qty"} value={l.qty} aria-label={`Ingredient qty ${idx + 1}`}
                          onChange={(e) => setRecipe(recipe.map((x) => (x.key === l.key ? { ...x, qty: e.target.value } : x)))} />
                        <button type="button" className="text-red-600" aria-label={`Remove ingredient ${idx + 1}`} onClick={() => setRecipe(recipe.filter((x) => x.key !== l.key))}>✕</button>
                      </div>
                    );
                  })}
                  <button type="button" className="text-sm text-brand" onClick={() => setRecipe([...recipe, { key: uid(), stock_item_id: "", qty: "" }])}>+ Add ingredient</button>
                  {recipe.some((l) => l.stock_item_id && Number(l.qty) > 0) && (() => {
                    const lines = recipe.filter((l) => l.stock_item_id && Number(l.qty) > 0).map((l) => ({ stock_item_id: l.stock_item_id, qty: Number(l.qty) }));
                    const c = recipeCost(lines, stock);
                    const missing = lines.filter((l) => !stock.find((s) => s.id === l.stock_item_id)?.avg_cost).length;
                    return (
                      <p className="text-sm" data-testid="recipe-cost">
                        Cost from recipe: <b>{money(c, cur)}</b>
                        {Number(draft.price) > 0 && <> · margin <b>{margin(Number(draft.price), c)}%</b></>}
                        <span className="block text-xs text-muted">
                          {lines.map((l) => { const s = stock.find((x) => x.id === l.stock_item_id); return `${s?.name} ${fmtQty(l.qty, s?.unit)}`; }).join(" + ")}.
                          Saved as the dish cost, and updated when ingredient prices change.{missing ? ` ${missing} ingredient${missing > 1 ? "s have" : " has"} no price yet.` : ""}
                        </span>
                      </p>
                    );
                  })()}
                </>
              )}
            </fieldset>}
            {!draft.deal && <OptionGroupsEditor value={draft.option_groups} onChange={(option_groups) => setDraft({ ...draft, option_groups })} />}
            <fieldset>
              <legend className="label">Badges</legend>
              <div className="flex flex-wrap gap-2">
                {TAGS.map((tg) => {
                  const on = draft.tags?.includes(tg.key) ?? false;
                  return (
                    <label key={tg.key} className={`flex cursor-pointer items-center gap-1.5 rounded-full border px-3 py-1 text-sm ${on ? "border-brand bg-brand/10 text-brand-dark" : "border-line"}`}>
                      <input type="checkbox" className="sr-only" checked={on} aria-label={tg.label}
                        onChange={(e) => setDraft({ ...draft, tags: e.target.checked ? [...(draft.tags ?? []), tg.key] : (draft.tags ?? []).filter((x) => x !== tg.key) })} />
                      {tg.label}
                    </label>
                  );
                })}
              </div>
              <p className="mt-1 text-xs text-muted">🔥 Bestseller is added automatically to your top sellers. &quot;Suggest at checkout&quot; offers this dish as a one-tap extra (works for dishes without options).</p>
            </fieldset>
            {branchList.length > 1 && (
              <fieldset className="space-y-2 rounded-xl border border-line p-3" data-testid="branch-prices">
                <legend className="px-1 text-sm font-semibold">🏬 Branches</legend>
                <p className="text-xs text-muted">Leave blank to use the prices above. Sold out here only affects that branch.</p>
                {branchList.map((b) => {
                  const e = bEdit[b.id] ?? { price: "", fp: "", soldOut: false };
                  const setE = (patch: Partial<typeof e>) => setBEdit((cur) => ({ ...cur, [b.id]: { ...e, ...patch } }));
                  return (
                    <div key={b.id} className="grid grid-cols-[1fr_5.5rem_5.5rem_auto] items-center gap-2 text-sm">
                      <span className="truncate font-medium">{b.name}</span>
                      <input className="input py-1.5" type="number" min={0} step="any" placeholder={String(draft.price || "Price")} value={e.price}
                        aria-label={`Price at ${b.name}`} onChange={(ev) => setE({ price: ev.target.value })} />
                      <input className="input py-1.5" type="number" min={0} step="any" placeholder="foodpanda" value={e.fp}
                        aria-label={`foodpanda price at ${b.name}`} onChange={(ev) => setE({ fp: ev.target.value })} />
                      <label className="flex items-center gap-1.5 whitespace-nowrap">
                        <input type="checkbox" className="h-4 w-4 accent-brand" checked={e.soldOut} aria-label={`Sold out at ${b.name}`} onChange={(ev) => setE({ soldOut: ev.target.checked })} />
                        Sold out
                      </label>
                    </div>
                  );
                })}
              </fieldset>
            )}
            <label className="flex items-center gap-2 text-sm">
              <input type="checkbox" className="h-4 w-4 accent-ok" checked={draft.available}
                onChange={(e) => setDraft({ ...draft, available: e.target.checked })} />
              Available to order
            </label>
            {err && <p className="text-sm text-red-700">{err}</p>}
            <div className="flex gap-2 pt-2">
              {draft.id && <button type="button" className="btn-ghost text-red-600" onClick={remove}>Delete</button>}
              <span className="flex-1" />
              <button type="button" className="btn-ghost" onClick={() => setDraft(null)}>Cancel</button>
              <button className="btn" disabled={busy}>{busy ? "Saving…" : "Save"}</button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
}

/** Profit margin %, e.g. price 30, cost 12 → 60. */
const margin = (price: number, cost: number) => (price > 0 ? Math.round(((price - cost) / price) * 100) : 0);
