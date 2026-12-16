import "server-only";
import { requestDb } from "./tenant";
import { atBranch, branchOverrides, requestBranch, settingsAtBranch } from "./branch";
import { normalise, normaliseOrder } from "./format";
import { withSettingDefaults } from "./settings";
import { buildSlots, currentClosure, isOpenNow, nextOpening, slotKey, type Slot } from "./schedule";
import type { Category, Closure, DeliveryZone, MenuItem, Order, Settings } from "./types";

export async function getSettings(): Promise<Settings> {
  const [{ data, error }, branch] = await Promise.all([(await requestDb()).from("settings").select("*").single(), requestBranch()]);
  if (error) throw error;
  return settingsAtBranch(withSettingDefaults(normalise(data)), branch);
}

export async function getMenu(): Promise<{ categories: Category[]; items: MenuItem[] }> {
  const db = await requestDb();
  const [c, i, branch] = await Promise.all([
    db.from("categories").select("*").order("sort"),
    db.from("menu_items").select("*").order("sort"),
    requestBranch(),
  ]);
  if (c.error) throw c.error;
  if (i.error) throw i.error;
  return {
    categories: c.data,
    // this branch's own prices and sold-out marks
    items: atBranch(i.data, await branchOverrides(branch?.id)).map((x) => ({ ...normalise(x), option_groups: x.option_groups ?? [], tags: x.tags ?? [] })) as MenuItem[],
  };
}

export async function getZones(): Promise<DeliveryZone[]> {
  const [{ data, error }, branch] = await Promise.all([(await requestDb()).from("delivery_zones").select("*").eq("active", true).order("sort"), requestBranch()]);
  if (error) throw error;
  // areas for every branch, plus this branch's own
  return data.filter((z) => !z.branch_id || z.branch_id === branch?.id).map((z) => normalise(z) as DeliveryZone);
}

export async function getOrder(id: string): Promise<Order | null> {
  if (!/^[0-9a-f-]{36}$/i.test(id)) return null;
  const { data } = await (await requestDb())
    .from("orders")
    .select("*, order_items(*)")
    .eq("id", id)
    .maybeSingle();
  return data ? (normaliseOrder(data) as Order) : null;
}

/** Orders already booked per slot (rejected and unpaid card orders don't hold a slot). */
export async function getSlotCounts(days: number, branchId?: string): Promise<Record<string, number>> {
  const from = new Date(Date.now() - 3600 * 1000).toISOString();
  const to = new Date(Date.now() + (days + 2) * 86400 * 1000).toISOString();
  const { data } = await (await requestDb())
    .from("orders")
    .select("scheduled_for")
    .gte("scheduled_for", from)
    .lte("scheduled_for", to)
    .not("status", "in", "(rejected,pending_payment)")
    .eq("branch_id", branchId ?? (await requestBranch())?.id ?? "00000000-0000-0000-0000-000000000000");
  const counts: Record<string, number> = {};
  for (const r of data ?? []) {
    const k = slotKey(r.scheduled_for);
    counts[k] = (counts[k] ?? 0) + 1;
  }
  return counts;
}

export type Availability = {
  asap: boolean; // can order for "as soon as possible" right now
  slots: Slot[]; // scheduled slots (may be empty)
  canOrder: boolean;
  nextOpen: string | null; // ISO, when closed
  closure: Closure | null; // holiday in force right now
};

export async function getAvailability(s: Settings, branchId?: string): Promise<Availability> {
  const now = new Date();
  const slots = s.allow_scheduled ? buildSlots(s, await getSlotCounts(s.days_ahead, branchId), now) : [];
  const asap = s.allow_asap && isOpenNow(s, now);
  const next = !isOpenNow(s, now) && s.is_open ? nextOpening(s, now) : null;
  const closure = s.is_open ? currentClosure(s, now) ?? null : null;
  return { asap, slots, canOrder: asap || slots.some((x) => !x.full), nextOpen: next?.toISOString() ?? null, closure };
}
