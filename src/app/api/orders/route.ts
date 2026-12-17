import { hasFeature, planLimitMessage } from "@/lib/plans";
import { planFeatures } from "@/lib/plan-server";
import { isLang } from "@/lib/i18n";
import { clientHash, screenOrder } from "@/lib/safety";
import { currentStaff } from "@/lib/require-staff";
import { NextResponse } from "next/server";
import { features } from "@/lib/mode";
import { requestDb } from "@/lib/tenant";
import { supabaseAdmin } from "@/lib/supabase-server";
import { atBranch, branchOverrides, branches as listBranches, customerBranch, settingsAtBranch, staffBranch } from "@/lib/branch";
import { currencyOf, money, roundMoney } from "@/lib/format";
import { normalisePhone, validPhone } from "@/lib/region";
import { isDeal, resolveOptions, type MenuLite } from "@/lib/options";
import { cardAvailable, startPayment } from "@/lib/payments/service";
import { checkPromo } from "@/lib/promo-server";
import { loyaltyStatus } from "@/lib/loyalty-server";
import { LOYALTY_CODE, rewardDiscount } from "@/lib/loyalty";
import { remainingFor, soldByDay } from "@/lib/stock";
import { bizDate } from "@/lib/tz";
import { getAvailability } from "@/lib/data";
import { withSettingDefaults } from "@/lib/settings";
import { businessDayEnd, slotKey } from "@/lib/schedule";
import type { DealConfig, OptionGroup } from "@/lib/types";

type Body = {
  order_type?: "delivery" | "pickup";
  customer_name?: string;
  customer_phone?: string;
  address?: string;
  zone_id?: string;
  notes?: string;
  payment_method?: "cod" | "card";
  scheduled_for?: string | null;
  promo_code?: string;
  location?: { lat: number; lng: number } | null;
  /** customer's branch (else their branch cookie, else the main branch) */
  branch_id?: string;
  items?: { id: string; qty: number; choiceIds?: string[] }[];
  lang?: string;
  /** set by the staff "New order" screen */
  source?: "web" | "whatsapp" | "phone" | "walkin" | "foodpanda";
  /** foodpanda: the order number on the foodpanda tablet */
  external_ref?: string;
  /** staff screen: id made on the device, so an order sent twice (e.g. after a dropped connection) is saved once */
  client_ref?: string;
  /** staff order taken while offline and uploaded later */
  offline?: boolean;
  /** when an offline order was taken (ISO) */
  placed_at?: string;
  /** offline order was already printed on the device */
  printed?: boolean;
};

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/** Postgres / PostgREST "column does not exist" — migration 016 not run yet. */
const noColumn = (e: { code?: string } | null) => !!e && (e.code === "42703" || e.code === "PGRST204");

const bad = (error: string, status = 400) => NextResponse.json({ error }, { status });

/** Creates an order. Prices, options and fees always come from the database, never from the browser. */
export async function POST(req: Request) {
  let body: Body;
  try {
    body = await req.json();
  } catch {
    return bad("Invalid request");
  }

  // foodpanda orders are typed in by staff from the foodpanda tablet: foodpanda has the customer's
  // number and payment, so the phone is optional, there's no delivery fee, promo or loyalty, and it's already paid.
  const fp = body.source === "foodpanda";
  const fpRef = fp ? String(body.external_ref ?? "").trim().replace(/^#/, "").slice(0, 40) : "";
  const name = ((body.customer_name ?? "").trim() || (fp ? "foodpanda customer" : "")).slice(0, 80);
  const rawPhone = (body.customer_phone ?? "").trim().slice(0, 40);
  const type = body.order_type === "pickup" ? "pickup" : "delivery";
  const address = (body.address ?? "").trim().slice(0, 300);
  const notes = (body.notes ?? "").trim().slice(0, 300);
  const lines = (body.items ?? []).filter((l) => l && typeof l.id === "string" && Number.isInteger(l.qty));

  if (!name) return bad("Please enter your name");
  if (fp && !fpRef) return bad("Enter the foodpanda order number");
  if (!(fp && !rawPhone) && !/\d{6,}/.test(rawPhone.replace(/\D/g, ""))) return bad("Please enter a valid mobile number");
  if (type === "delivery" && !address) return bad("Please enter a delivery address");
  if (!lines.length) return bad("Your cart is empty");
  if (lines.length > 50 || lines.some((l) => l.qty < 1 || l.qty > 50)) return bad("Invalid quantity");

  // Orders entered by staff (WhatsApp / phone / walk-in) skip the customer-only checks:
  // opening hours, order limits, blocked numbers, map pin and minimum order.
  const source = body.source && ["whatsapp", "phone", "walkin", "foodpanda"].includes(body.source) ? body.source : "web";
  const staff = source === "web" ? null : await currentStaff();
  if (source !== "web" && (!staff || !["owner", "manager", "cook"].includes(staff.role))) return bad("Please sign in as staff", 401);
  if (fp && !hasFeature(await planFeatures(), "foodpanda")) return bad("foodpanda orders aren't in this restaurant's plan", 403);
  if (source === "web") {
    // paused (unpaid invoice) or closed restaurants take no online orders
    const { data: rs } = await supabaseAdmin().from("restaurants").select("status").eq("id", (await requestDb()).rid).maybeSingle();
    if (rs && (rs.status === "suspended" || rs.status === "cancelled")) return bad("This restaurant isn't taking orders online right now.", 403);
  }
  if (source === "web" && !features().customerSite) return bad("Online ordering is switched off in this install", 403);

  const db = await requestDb();
  if (staff && staff.restaurantId !== db.rid) return bad("This login belongs to another restaurant", 403);

  // ----- offline orders & double-send guard (staff only) -----
  const ref = staff && typeof body.client_ref === "string" && UUID.test(body.client_ref) ? body.client_ref.toLowerCase() : null;
  const offline = !!staff && body.offline === true;
  if (ref) {
    const { data: dup, error: dErr } = await db.from("orders").select("id, order_no").eq("client_ref", ref).maybeSingle();
    if (dup) return NextResponse.json({ id: dup.id, order_no: dup.order_no, duplicate: true });
    if (dErr && !noColumn(dErr)) console.error(dErr);
  }
  // An offline order keeps the time it was taken (within the last 3 days).
  const placedMs = offline && body.placed_at ? Date.parse(body.placed_at) : NaN;
  const placedAt = Number.isFinite(placedMs) && placedMs <= Date.now() + 5 * 60000 && placedMs >= Date.now() - 3 * 86400000 ? new Date(Math.min(placedMs, Date.now())).toISOString() : null;
  if (fp) {
    // typed in twice by mistake?
    const { data: dup } = await db.from("orders").select("order_no").eq("source", "foodpanda").eq("external_ref", fpRef)
      .gte("created_at", new Date(Date.now() - 3 * 86400000).toISOString()).neq("status", "rejected").limit(1).maybeSingle();
    if (dup) return bad(`foodpanda order ${fpRef} is already in (our order #${dup.order_no}).`, 409);
  }

  // which branch: staff → the branch chosen in their menu bar; customers → the one they picked (or main)
  const allBranches = await listBranches();
  const branch = staff
    ? (await staffBranch(staff)).branch ?? allBranches.find((b) => b.is_main) ?? allBranches[0]
    : allBranches.find((b) => b.id === body.branch_id) ?? (await customerBranch());
  if (!branch) return bad("Restaurant not configured", 500);

  const { data: settingsRow, error: sErr } = await db.from("settings").select("*").single();
  if (sErr || !settingsRow) return bad("Restaurant not configured", 500);
  const settings = settingsAtBranch(withSettingDefaults(settingsRow), branch);
  const cur = currencyOf(settings);
  const phone = fp && !rawPhone ? "" : normalisePhone(rawPhone, settings.phone_country_code).slice(0, 20);
  if (phone && !validPhone(phone)) return bad("Please enter a valid mobile number");
  if (!phone && !fp) return bad("Please enter a valid mobile number");
  const hash = staff ? "" : clientHash(req);
  const screen = await screenOrder(db, phone, hash, staff ? { phone: 0, device: 0, ignoreBlock: true } : { phone: settings.max_orders_phone, device: settings.max_orders_device });
  if (screen.error) return bad(screen.error, screen.status);
  const round = (n: number) => roundMoney(n, cur.decimals);

  // ----- when: ASAP or a scheduled slot -----
  const avail = await getAvailability(settings, branch.id);
  let scheduledFor: string | null = null;
  if (body.scheduled_for) {
    const key = (() => {
      try {
        return slotKey(body.scheduled_for);
      } catch {
        return "";
      }
    })();
    const slot = avail.slots.find((x) => x.start === key);
    if (!slot) return bad("That time is no longer available. Please pick another time.", 409);
    if (slot.full) return bad("That time just filled up. Please pick another time.", 409);
    scheduledFor = slot.start;
  } else if (!avail.asap && !staff) {
    if (avail.slots.some((x) => !x.full)) return bad("We're not taking orders for right now. Please choose a time.", 409);
    if (avail.closure) return bad(`We're closed${avail.closure.note ? ` for ${avail.closure.note}` : ""} right now. Please order again when we're back.`);
    return bad(settings.closed_message || "We are closed right now");
  }

  // ----- map pin -----
  const loc = body.location;
  const hasPin =
    type === "delivery" &&
    loc != null &&
    Number.isFinite(loc.lat) &&
    Number.isFinite(loc.lng) &&
    Math.abs(loc.lat) <= 90 &&
    Math.abs(loc.lng) <= 180;
  if (type === "delivery" && settings.require_pin && !hasPin && !staff) return bad("Please pin your location on the map");

  // ----- delivery zone -----
  let fee = 0;
  let zoneName = "";
  let minOrder = Number(settings.min_order) || 0;
  if (type === "delivery" && !fp) {
    const { data: zoneRows } = await db.from("delivery_zones").select("*").eq("active", true);
    const zones = (zoneRows ?? []).filter((z) => !z.branch_id || z.branch_id === branch.id);
    if (zones && zones.length) {
      const zone = zones.find((z) => z.id === body.zone_id);
      if (!zone) return NextResponse.json({ error: "Please choose your delivery area", code: "zone_required" }, { status: 400 });
      fee = Number(zone.fee);
      zoneName = zone.name;
      if (zone.min_order != null) minOrder = Number(zone.min_order);
    } else {
      fee = Number(settings.delivery_fee) || 0;
    }
  }

  // ----- items + options -----
  const ids = [...new Set(lines.map((l) => l.id))];
  const { data: menuRows, error: mErr } = await db
    .from("menu_items")
    .select("id, name, price, available, option_groups, daily_limit, cost, deal, price_foodpanda")
    .in("id", ids);
  if (mErr) return bad("Could not load menu", 500);
  const ov = await branchOverrides(branch.id); // this branch's prices and sold-out marks
  const menu = atBranch(menuRows ?? [], ov);
  // Deals: look up the dishes inside them
  let whole: Map<string, MenuLite> | undefined;
  if ((menu ?? []).some((m) => isDeal(m as { deal?: DealConfig | null }))) {
    const { data: all } = await db.from("menu_items").select("id, name, price, available, cost");
    whole = new Map(atBranch(all ?? [], ov).map((x) => [x.id, { id: x.id, name: x.name, price: Number(x.price), available: x.available, cost: x.cost == null ? null : Number(x.cost) }]));
  }

  const byId = new Map(menu!.map((m) => [m.id, m]));
  // foodpanda prices (only when set on the dish)
  const fpPrice = new Map<string, number>();
  if (fp) {
    for (const x of menu) if (x.price_foodpanda != null) fpPrice.set(x.id, Number(x.price_foodpanda));
  }
  const orderItems = [];
  for (const l of lines) {
    const m = byId.get(l.id);
    if (!m) return bad("An item in your cart no longer exists. Please refresh the menu.");
    if (!m.available && !offline && !fp) return bad(`${m.name} is sold out. Please remove it from your cart.`);
    const opts = resolveOptions(
      { name: m.name, option_groups: (m.option_groups ?? []) as OptionGroup[], deal: m.deal as DealConfig | null },
      Array.isArray(l.choiceIds) ? l.choiceIds.filter((x) => typeof x === "string") : [],
      whole,
    );
    if (!opts.ok) return bad(opts.error);
    const base = fpPrice.get(m.id) ?? Number(m.price);
    const unit = round(base + opts.extra);
    orderItems.push({
      menu_item_id: m.id,
      name: m.name,
      unit_price: unit,
      qty: l.qty,
      line_total: round(unit * l.qty),
      options: opts.picked,
      // for the dish profit report (a deal without its own cost: the cost of what's inside)
      unit_cost: m.cost != null ? Number(m.cost) : opts.partsCost ?? null,
      deal_items: opts.parts ?? [],
    });
  }

  // ----- daily stock limits (for the day the order will be cooked) -----
  const limited = (menu ?? []).filter((m) => m.daily_limit != null);
  if (limited.length && !offline && !fp) {
    const h = businessDayEnd(settings);
    const day = bizDate(scheduledFor ?? new Date(), settings.timezone, h);
    const left = remainingFor(limited, await soldByDay(settings.timezone, settings.days_ahead + 1, h), day);
    const wanted: Record<string, number> = {};
    for (const l of lines) wanted[l.id] = (wanted[l.id] ?? 0) + l.qty;
    for (const m of limited) {
      const want = wanted[m.id] ?? 0;
      if (want > left[m.id]) {
        const when = scheduledFor ? "for that day" : "today";
        return NextResponse.json(
          { error: left[m.id] === 0 ? `${m.name} is sold out ${when}.` : `Only ${left[m.id]} × ${m.name} left ${when}. Please reduce the quantity.`, code: "stock" },
          { status: 409 },
        );
      }
    }
  }

  const subtotal = round(orderItems.reduce((s, i) => s + i.line_total, 0));
  if (minOrder > 0 && subtotal < minOrder && !staff) {
    return bad(`Minimum order${zoneName ? ` for ${zoneName}` : ""} is ${money(minOrder, cur)}`);
  }

  // ----- loyalty reward (automatic) or promo code — not both -----
  let discount = 0;
  let promoCode: string | null = null;
  const loyalty = offline || fp || !phone ? { due: false, label: "" } : await loyaltyStatus(phone, settings, cur);
  const reward = loyalty.due ? rewardDiscount(settings, subtotal, cur) : 0;
  if (reward > 0) {
    if (body.promo_code && String(body.promo_code).trim()) {
      return NextResponse.json(
        { error: `Your loyalty reward (${loyalty!.label}) is applied to this order, so a promo code can't be added.`, code: "promo_invalid" },
        { status: 400 },
      );
    }
    discount = Math.min(reward, round(subtotal + fee));
    promoCode = LOYALTY_CODE;
  } else if (!offline && !fp && body.promo_code && String(body.promo_code).trim()) {
    const promo = await checkPromo(String(body.promo_code), { subtotal, deliveryFee: fee, isDelivery: type === "delivery", phone }, cur);
    if (!promo.ok) return NextResponse.json({ error: promo.error, code: "promo_invalid" }, { status: 400 });
    discount = Math.min(promo.discount, round(subtotal + fee));
    promoCode = promo.code ?? null;
  }
  const total = round(subtotal + fee - discount);

  // ----- payment method -----
  const card = body.payment_method === "card";
  if (card && !cardAvailable(settings)) return bad("Card payment is not available right now. Please choose cash.");
  if (card && total <= 0) return bad("Nothing to pay by card. Please choose cash.");

  const row = {
      order_type: type,
      branch_id: branch.id,
      customer_name: name,
      customer_phone: phone,
      address: type === "delivery" ? address : "",
      zone_name: zoneName,
      notes,
      subtotal,
      delivery_fee: fee,
      total,
      discount,
      promo_code: promoCode,
      scheduled_for: scheduledFor,
      location_lat: hasPin ? loc!.lat : null,
      location_lng: hasPin ? loc!.lng : null,
      vat_percent: Number(settings.vat_percent),
      payment_method: fp ? "foodpanda" : card ? "card" : "cod",
      payment_status: fp ? "paid" : card ? "pending" : "unpaid",
      status: card ? "pending_payment" : "new",
      lang: isLang(body.lang) ? body.lang : "en",
      first_order: fp ? false : screen.firstOrder,
      ...(fp ? { external_ref: fpRef } : {}),
      client_hash: hash,
      source,
      created_by_name: staff?.name ?? "",
      ...(placedAt ? { created_at: placedAt } : {}),
      ...(offline && body.printed ? { printed_at: placedAt ?? new Date().toISOString() } : {}),
  };
  const insert = (r: Record<string, unknown>) => db.from("orders").insert(r).select("id, order_no").single();
  let { data: order, error: oErr } = await insert(ref ? { ...row, client_ref: ref } : row);
  if (oErr && ref && noColumn(oErr)) ({ data: order, error: oErr } = await insert(row)); // before migration 016
  if (oErr?.code === "23505" && ref) {
    // the same order arrived twice at the same moment — return the one that was saved
    const { data: dup } = await db.from("orders").select("id, order_no").eq("client_ref", ref).maybeSingle();
    if (dup) return NextResponse.json({ id: dup.id, order_no: dup.order_no, duplicate: true });
  }
  if (oErr || !order) {
    const limit = planLimitMessage(oErr?.message);
    if (limit) return NextResponse.json({ error: staff ? limit : "Sorry, we can't take online orders right now. Please call us.", code: "plan_limit" }, { status: 403 });
    console.error(oErr);
    return bad("Could not place order", 500);
  }

  const { error: iErr } = await db
    .from("order_items")
    .insert(orderItems.map((i) => ({ ...i, order_id: order.id })));
  if (iErr) {
    console.error(iErr);
    await db.from("orders").delete().eq("id", order.id);
    return bad("Could not place order", 500);
  }

  if (card) {
    try {
      const redirectUrl = await startPayment(order.id, new URL(req.url).origin);
      return NextResponse.json({ id: order.id, order_no: order.order_no, redirectUrl });
    } catch (e) {
      console.error(e);
      // Keep the order; the customer can retry or switch to cash from the order page.
      return NextResponse.json({ id: order.id, order_no: order.order_no, paymentError: true });
    }
  }

  return NextResponse.json({ id: order.id, order_no: order.order_no });
}
