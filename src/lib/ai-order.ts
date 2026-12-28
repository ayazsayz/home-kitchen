import "server-only";
import { AiError, MODEL_FAST, claude, logAi, toolInput } from "./ai";
import { isChoiceSlot, isDeal, menuLite, resolveOptions } from "./options";
import type { MenuItem, PickedOption } from "./types";

/** Paste-to-order: a customer's message (WhatsApp, SMS, notes) → POS order lines and customer details. */

export type ParsedLine = {
  item_id: string; name: string; qty: number; choice_ids: string[]; options: PickedOption[]; extra: number;
  /** options still to choose (the POS opens the picker) */
  needs_choice?: string;
  note?: string;
};
export type ParsedOrder = {
  lines: ParsedLine[];
  customer: { name: string; phone: string; address: string; order_type: "delivery" | "pickup" | "" };
  notes: string;
  unmatched: string[];
};

type RawLine = { item_id: string; qty?: number; choice_ids?: string[]; deal_picks?: { slot_id: string; item_ids: string[] }[]; note?: string };
type Raw = { lines?: RawLine[]; customer?: { name?: string; phone?: string; address?: string; order_type?: string }; notes?: string; unmatched?: string[] };

const TOOL = {
  name: "fill_order",
  description: "Fill in the POS order from the customer's message.",
  input_schema: {
    type: "object",
    properties: {
      lines: {
        type: "array",
        description: "One entry per dish ordered. Only dishes from the menu, by their id.",
        items: {
          type: "object",
          properties: {
            item_id: { type: "string", description: "Menu id of the dish" },
            qty: { type: "integer", minimum: 1 },
            choice_ids: { type: "array", items: { type: "string" }, description: "Option choice ids the customer asked for (sizes, extras, flavours)" },
            deal_picks: {
              type: "array",
              description: "For deals: the dishes chosen in each choice slot (one item id per piece, in order)",
              items: { type: "object", properties: { slot_id: { type: "string" }, item_ids: { type: "array", items: { type: "string" } } }, required: ["slot_id", "item_ids"] },
            },
            note: { type: "string", description: "Requests about this dish that aren't menu options, e.g. 'no mayo', 'extra spicy'" },
          },
          required: ["item_id", "qty"],
        },
      },
      customer: {
        type: "object",
        properties: {
          name: { type: "string" },
          phone: { type: "string", description: "As written in the message" },
          address: { type: "string", description: "Delivery address as written" },
          order_type: { type: "string", enum: ["delivery", "pickup", ""] },
        },
      },
      notes: { type: "string", description: "Anything else for the kitchen or rider (timing, payment, directions)" },
      unmatched: { type: "array", items: { type: "string" }, description: "Parts of the message that ask for food you couldn't match to the menu" },
    },
    required: ["lines"],
  },
};

/** What the model sees of the menu: available dishes, their options and deal slots (ids, names, prices). */
function menuForPrompt(items: MenuItem[], all: MenuItem[]) {
  const name = (id: string) => all.find((m) => m.id === id)?.name ?? id;
  return items.map((m) => ({
    id: m.id, name: m.name, price: Number(m.price),
    ...(m.option_groups?.length && !isDeal(m) ? {
      options: m.option_groups.map((g) => ({ group: g.name, required: g.required, max: g.max, choices: g.choices.filter((c) => c.available !== false).map((c) => ({ id: c.id, name: c.name, price: Number(c.price) || 0 })) })),
    } : {}),
    ...(isDeal(m) ? {
      deal: m.deal!.slots.map((s) => isChoiceSlot(s)
        ? { slot_id: s.id, label: s.label, pieces: s.qty, choose_from: s.choices!.map((c) => ({ item_id: c.item_id, name: name(c.item_id), extra: Number(c.extra) || 0 })) }
        : { fixed: `${s.qty}× ${name(s.item_id!)}` }),
    } : {}),
  }));
}

const SYSTEM = (menu: unknown, currency: string) => `You help a restaurant's counter staff enter orders. Staff paste a customer's message (WhatsApp, SMS or notes) — it may be English, Urdu, Roman Urdu or a mix, with typos and nicknames ("zingr", "2 burgr", "coke 1.5"). Fill in the order with the fill_order tool.

Rules:
- Use ONLY dishes from the menu below, by their id. Match nicknames and spelling mistakes sensibly; if two dishes could match and you can't tell, pick none and add the text to "unmatched".
- Quantities: "2 zinger" = qty 2. Default 1.
- Options (size, flavour, extras): add choice ids only when the customer clearly asked for them. Leave required options out if not mentioned — staff will ask.
- Deals: for each choice slot, list the chosen dishes (one item id per piece) if the customer said them.
- Requests that aren't menu options ("no mayo", "well done") go in the dish's note.
- Customer name, phone, address and delivery/pickup only if the message says them. Never invent anything.
- Prices are in ${currency}; don't calculate totals.

<menu>
${JSON.stringify(menu)}
</menu>`;

export async function parseOrderText(text: string, items: MenuItem[], all: MenuItem[], ctx: { rid: string; userId: string; currency: string }): Promise<ParsedOrder> {
  const reply = await claude({
    model: MODEL_FAST(), max_tokens: 1500,
    system: SYSTEM(menuForPrompt(items, all), ctx.currency),
    messages: [{ role: "user", content: `Customer's message:\n"""\n${text}\n"""` }],
    tools: [TOOL], tool_choice: { type: "tool", name: "fill_order" },
  }).catch(async (e) => {
    await logAi(ctx.rid, ctx.userId, "parse_order", null, false);
    throw e;
  });
  await logAi(ctx.rid, ctx.userId, "parse_order", reply);
  const raw = toolInput<Raw>(reply, "fill_order");
  if (!raw) throw new AiError("The AI didn't return an order — try again");

  // never trust the model: every dish, option and deal pick is checked against the real menu
  const lite = menuLite(all);
  const lines: ParsedLine[] = [];
  const unmatched = [...(raw.unmatched ?? [])].map(String).slice(0, 20);
  for (const l of (raw.lines ?? []).slice(0, 50)) {
    const m = items.find((x) => x.id === l.item_id);
    if (!m) continue; // not on today's menu
    const qty = Math.min(50, Math.max(1, Math.round(Number(l.qty) || 1)));
    let choiceIds: string[] = [];
    if (isDeal(m)) {
      for (const p of l.deal_picks ?? []) {
        (p.item_ids ?? []).forEach((itemId, n) => choiceIds.push(`${p.slot_id}.${n}:${itemId}`));
      }
    } else {
      choiceIds = (l.choice_ids ?? []).map(String);
    }
    const r = resolveOptions(m, choiceIds, lite);
    const note = l.note ? String(l.note).slice(0, 200) : undefined;
    if (r.ok) lines.push({ item_id: m.id, name: m.name, qty, choice_ids: r.choiceIds, options: r.picked, extra: r.extra, note });
    else lines.push({ item_id: m.id, name: m.name, qty, choice_ids: [], options: [], extra: 0, needs_choice: r.error, note });
  }
  const c = raw.customer ?? {};
  const type = c.order_type === "delivery" || c.order_type === "pickup" ? c.order_type : "";
  return {
    lines,
    customer: { name: String(c.name ?? "").slice(0, 80), phone: String(c.phone ?? "").slice(0, 30), address: String(c.address ?? "").slice(0, 300), order_type: type },
    notes: String(raw.notes ?? "").slice(0, 500),
    unmatched,
  };
}
