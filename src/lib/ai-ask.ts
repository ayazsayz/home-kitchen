import "server-only";
import { AiError, MODEL_SMART, claude, logAi, replyText, type AiMessage, type AiReply, type AiTool } from "./ai";
import { requestDb } from "./tenant";
import { getSettings } from "./data";
import { loadExpenses, loadOrders, channelOf, payOf, type Range } from "./sales";
import { businessDayEnd } from "./schedule";
import { addDays, bizDate, bizToday, zoned } from "./tz";
import { currencyOf, roundMoney } from "./format";
import type { Order } from "./types";

/**
 * "Ask your business": the owner asks in plain words; the model answers from the restaurant's own numbers by
 * calling read-only report tools (below). It never sees raw tables, customer phone numbers or other restaurants.
 */

const DATE = { type: "string", description: "YYYY-MM-DD (business days, in the restaurant's time zone)" };
const TOOLS: AiTool[] = [
  {
    name: "sales_by",
    description: "Orders and revenue for a date range, grouped. Cancelled orders are left out. group_by: day, week, month, weekday, hour, channel (website/WhatsApp/phone/walk-in/foodpanda), payment (cash/card/foodpanda), order_type (delivery/pickup), branch, dish, category.",
    input_schema: { type: "object", properties: { from: DATE, to: DATE, group_by: { type: "string", enum: ["day", "week", "month", "weekday", "hour", "channel", "payment", "order_type", "branch", "dish", "category"] }, top: { type: "integer", description: "Only the biggest N rows (by revenue)" } }, required: ["from", "to", "group_by"] },
  },
  {
    name: "dish_profit",
    description: "Per dish: quantity sold, revenue, food cost (when known), profit and margin %, for a date range.",
    input_schema: { type: "object", properties: { from: DATE, to: DATE }, required: ["from", "to"] },
  },
  {
    name: "expenses_by",
    description: "Expenses for a date range grouped by category, month or vendor.",
    input_schema: { type: "object", properties: { from: DATE, to: DATE, group_by: { type: "string", enum: ["category", "month", "vendor"] } }, required: ["from", "to", "group_by"] },
  },
  {
    name: "stock_status",
    description: "Current stock: each ingredient's quantity, unit, low level, whether it's low, and stock value.",
    input_schema: { type: "object", properties: {} },
  },
  {
    name: "customers",
    description: "Customers in a date range: how many, new vs returning, average orders each, and the top customers by spend (first names only).",
    input_schema: { type: "object", properties: { from: DATE, to: DATE }, required: ["from", "to"] },
  },
  {
    name: "reviews",
    description: "Customer reviews in a date range: count, average rating, count per star, and recent comments.",
    input_schema: { type: "object", properties: { from: DATE, to: DATE }, required: ["from", "to"] },
  },
];

const WEEKDAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
const ymd = (v: unknown) => (typeof v === "string" && /^\d{4}-\d{2}-\d{2}$/.test(v) ? v : null);

type Ctx = { tz: string; h: number; today: string; branches: Map<string, string>; cats: Map<string, string>; dishCat: Map<string, string>; cost: Map<string, number | null> };

function range(input: Record<string, unknown>, today: string): Range {
  let to = ymd(input.to) ?? today;
  let from = ymd(input.from) ?? addDays(to, -29);
  if (from > to) [from, to] = [to, from];
  if ((Date.parse(to) - Date.parse(from)) / 86400000 > 366) from = addDays(to, -366); // a year at most
  return { from, to };
}

async function runTool(name: string, input: Record<string, unknown>, ctx: Ctx, cache: Map<string, Order[]>) {
  const db = await requestDb();
  const sdb = db as unknown as Parameters<typeof loadOrders>[0]; // the tenant-filtered client (same query API)
  const r2 = (n: number) => roundMoney(n, 2);
  const orders = async (r: Range) => {
    const k = `${r.from}|${r.to}`;
    if (!cache.has(k)) cache.set(k, (await loadOrders(sdb, r, ctx.tz, ctx.h)).filter((o) => o.status !== "rejected"));
    return cache.get(k)!;
  };
  if (name === "sales_by") {
    const r = range(input, ctx.today);
    const by = String(input.group_by);
    const rows = new Map<string, { orders: number; revenue: number; qty: number }>();
    const add = (k: string, rev: number, qty = 0, order = 1) => {
      const x = rows.get(k) ?? { orders: 0, revenue: 0, qty: 0 };
      x.orders += order; x.revenue += rev; x.qty += qty;
      rows.set(k, x);
    };
    for (const o of await orders(r)) {
      const d = bizDate(o.created_at, ctx.tz, ctx.h);
      if (by === "dish" || by === "category") {
        for (const i of o.order_items ?? []) {
          const k = by === "dish" ? i.name : ctx.cats.get(ctx.dishCat.get(i.menu_item_id ?? "") ?? "") ?? "Other";
          add(k, Number(i.line_total), i.qty, 0);
        }
        continue;
      }
      const z = zoned(new Date(o.created_at), ctx.tz);
      const k = by === "day" ? d
        : by === "week" ? addDays(d, -new Date(`${d}T00:00:00Z`).getUTCDay())
        : by === "month" ? d.slice(0, 7)
        : by === "weekday" ? WEEKDAYS[new Date(`${d}T00:00:00Z`).getUTCDay()]
        : by === "hour" ? `${String(Math.floor(z.minutes / 60)).padStart(2, "0")}:00`
        : by === "channel" ? channelOf(o)
        : by === "payment" ? payOf(o)
        : by === "order_type" ? o.order_type
        : by === "branch" ? ctx.branches.get((o as unknown as { branch_id?: string }).branch_id ?? "") ?? "Main"
        : "all";
      add(k, Number(o.total));
    }
    let out = [...rows].map(([key, v]) => ({ key, orders: v.orders, ...(v.qty ? { qty: v.qty } : {}), revenue: r2(v.revenue) }));
    out.sort((a, b) => (["day", "week", "month", "hour"].includes(by) ? a.key.localeCompare(b.key) : b.revenue - a.revenue));
    const top = Number(input.top);
    if (top > 0) out = [...out].sort((a, b) => b.revenue - a.revenue).slice(0, top);
    const all = await orders(r);
    return { range: r, total_orders: all.length, total_revenue: r2(all.reduce((s, o) => s + Number(o.total), 0)), rows: out.slice(0, 200) };
  }
  if (name === "dish_profit") {
    const r = range(input, ctx.today);
    const rows = new Map<string, { qty: number; revenue: number; cost: number | null }>();
    for (const o of await orders(r)) for (const i of o.order_items ?? []) {
      const x = rows.get(i.name) ?? { qty: 0, revenue: 0, cost: 0 };
      const unit = i.unit_cost != null ? Number(i.unit_cost) : ctx.cost.get(i.menu_item_id ?? "") ?? null;
      x.qty += i.qty; x.revenue += Number(i.line_total);
      x.cost = x.cost === null || unit === null ? null : x.cost + unit * i.qty;
      rows.set(i.name, x);
    }
    return {
      range: r,
      rows: [...rows].map(([dish, v]) => ({
        dish, qty: v.qty, revenue: r2(v.revenue), food_cost: v.cost === null ? "unknown" : r2(v.cost),
        profit: v.cost === null ? "unknown" : r2(v.revenue - v.cost), margin_pct: v.cost === null || !v.revenue ? "unknown" : Math.round(((v.revenue - v.cost) / v.revenue) * 100),
      })).sort((a, b) => b.revenue - a.revenue).slice(0, 200),
    };
  }
  if (name === "expenses_by") {
    const r = range(input, ctx.today);
    const by = String(input.group_by);
    const ex = await loadExpenses(sdb, r);
    const { data: full } = by === "vendor" ? await db.from("expenses").select("vendor, amount").gte("spent_on", r.from).lte("spent_on", r.to) : { data: null };
    const rows = new Map<string, number>();
    if (by === "vendor") for (const e of full ?? []) rows.set(e.vendor || "(no vendor)", (rows.get(e.vendor || "(no vendor)") ?? 0) + Number(e.amount));
    else for (const e of ex) { const k = by === "month" ? e.spent_on.slice(0, 7) : e.category || "Other"; rows.set(k, (rows.get(k) ?? 0) + e.amount); }
    return { range: r, total: r2(ex.reduce((s, e) => s + e.amount, 0)), rows: [...rows].map(([key, amount]) => ({ key, amount: r2(amount) })).sort((a, b) => b.amount - a.amount) };
  }
  if (name === "stock_status") {
    const { data } = await db.from("stock_items").select("name, unit, qty, low_level, avg_cost, active").eq("active", true).order("name");
    return { items: (data ?? []).map((s) => ({ name: s.name, unit: s.unit, qty: Number(s.qty), low_level: s.low_level == null ? null : Number(s.low_level), low: s.low_level != null && Number(s.qty) <= Number(s.low_level), value: s.avg_cost == null ? null : r2(Number(s.qty) * Number(s.avg_cost)) })) };
  }
  if (name === "customers") {
    const r = range(input, ctx.today);
    const list = await orders(r);
    const by = new Map<string, { name: string; orders: number; spend: number }>();
    for (const o of list) {
      const k = o.customer_phone || o.customer_name || "walk-in";
      const x = by.get(k) ?? { name: (o.customer_name || "Walk-in").split(/\s+/)[0], orders: 0, spend: 0 };
      x.orders++; x.spend += Number(o.total);
      by.set(k, x);
    }
    const phones = [...by.keys()].filter((k) => /\d{6,}/.test(k));
    let returning = 0;
    if (phones.length) {
      const { data: earlier } = await db.from("orders").select("customer_phone").in("customer_phone", phones.slice(0, 1000)).lt("created_at", list[0]?.created_at ?? new Date().toISOString()).neq("status", "rejected");
      returning = new Set((earlier ?? []).map((x) => x.customer_phone)).size;
    }
    return {
      range: r, customers: by.size, returning_customers: returning, new_customers: Math.max(0, phones.length - returning),
      avg_orders_each: by.size ? Math.round((list.length / by.size) * 10) / 10 : 0,
      top: [...by.values()].sort((a, b) => b.spend - a.spend).slice(0, 10).map((x) => ({ first_name: x.name, orders: x.orders, spend: r2(x.spend) })),
    };
  }
  if (name === "reviews") {
    const r = range(input, ctx.today);
    const { data } = await db.from("reviews").select("rating, comment, created_at").gte("created_at", `${r.from}T00:00:00Z`).lte("created_at", `${addDays(r.to, 1)}T00:00:00Z`).order("created_at", { ascending: false }).limit(500);
    const rs = data ?? [];
    const stars: Record<string, number> = {};
    for (const x of rs) stars[x.rating] = (stars[x.rating] ?? 0) + 1;
    return {
      range: r, count: rs.length, average: rs.length ? Math.round((rs.reduce((s, x) => s + Number(x.rating), 0) / rs.length) * 10) / 10 : null, by_stars: stars,
      recent_comments: rs.filter((x) => x.comment).slice(0, 15).map((x) => ({ rating: x.rating, comment: String(x.comment).slice(0, 300) })),
    };
  }
  return { error: `unknown tool ${name}` };
}

export type AskTurn = { q: string; a: string };

export async function askBusiness(question: string, history: AskTurn[], ctxIn: { rid: string; userId: string; restaurant: string }) {
  const s = await getSettings();
  const db = await requestDb();
  const tz = s.timezone;
  const h = businessDayEnd(s);
  const today = bizToday(tz, h);
  const [{ data: branches }, { data: cats }, { data: menu }] = await Promise.all([
    db.from("branches").select("id, name"),
    db.from("categories").select("id, name"),
    db.from("menu_items").select("id, category_id, cost"),
  ]);
  const ctx: Ctx = {
    tz, h, today,
    branches: new Map((branches ?? []).map((b) => [b.id, b.name])),
    cats: new Map((cats ?? []).map((c) => [c.id, c.name])),
    dishCat: new Map((menu ?? []).map((m) => [m.id, m.category_id ?? ""])),
    cost: new Map((menu ?? []).map((m) => [m.id, m.cost == null ? null : Number(m.cost)])),
  };
  const cur = currencyOf(s);
  const system = `You are the business assistant of the restaurant "${ctxIn.restaurant}". The owner or manager asks about their business; answer from their own numbers using the tools — never guess figures.
Today is ${today} (${WEEKDAYS[new Date(`${today}T00:00:00Z`).getUTCDay()]}), time zone ${tz}. Money is in ${cur.code}.
- Pick sensible date ranges yourself ("last month" = the previous calendar month; "this week" = since Monday) and say which range you used.
- Be short and practical: the answer first, then 2–4 bullet points of supporting numbers, then one concrete suggestion when useful.
- Use simple Markdown (bold, bullet lists, small tables). Reply in the language of the question (English, Urdu or Roman Urdu).
- If the data can't answer it (e.g. food cost unknown), say what's missing and how to add it in the app.`;
  const messages: AiMessage[] = [];
  for (const t of history.slice(-6)) {
    messages.push({ role: "user", content: t.q.slice(0, 1000) }, { role: "assistant", content: t.a.slice(0, 3000) });
  }
  messages.push({ role: "user", content: question });

  const cache = new Map<string, Order[]>();
  const used: string[] = [];
  let usage = { input_tokens: 0, output_tokens: 0 };
  let last: AiReply | null = null;
  try {
    for (let round = 0; round < 6; round++) {
      last = await claude({ model: MODEL_SMART(), system, messages, tools: TOOLS, tool_choice: { type: "auto" }, max_tokens: 1500 });
      usage = { input_tokens: usage.input_tokens + (last.usage?.input_tokens ?? 0), output_tokens: usage.output_tokens + (last.usage?.output_tokens ?? 0) };
      const calls = last.content.filter((b) => b.type === "tool_use") as { type: "tool_use"; id: string; name: string; input: Record<string, unknown> }[];
      if (!calls.length || last.stop_reason !== "tool_use") break;
      messages.push({ role: "assistant", content: last.content });
      const results = [];
      for (const c of calls) {
        used.push(c.name);
        const out = await runTool(c.name, c.input ?? {}, ctx, cache).catch((e) => ({ error: String(e?.message ?? e) }));
        results.push({ type: "tool_result", tool_use_id: c.id, content: JSON.stringify(out).slice(0, 60000) });
      }
      messages.push({ role: "user", content: results });
    }
  } catch (e) {
    await logAi(ctxIn.rid, ctxIn.userId, "ask", last ? { ...last, usage } : null, false);
    throw e;
  }
  await logAi(ctxIn.rid, ctxIn.userId, "ask", last ? { ...last, usage } : null);
  const answer = last ? replyText(last) : "";
  if (!answer) throw new AiError("The AI didn't answer — try asking another way");
  return { answer, used: [...new Set(used)] };
}
