import "server-only";
import { AsyncLocalStorage } from "node:async_hooks";
import { headers } from "next/headers";
import { supabaseAdmin } from "./supabase-server";
import { RESTAURANT_HEADER } from "./tenant-resolve";

let defaultId: { at: number; id: string } | null = null;
const scope = new AsyncLocalStorage<string>();

/** Run code for one restaurant regardless of the request (cron jobs that go through every restaurant). */
export function withRestaurant<T>(rid: string, fn: () => Promise<T>): Promise<T> {
  return scope.run(rid, fn);
}

/** Restaurants that are open for business (not suspended or cancelled). */
export async function liveRestaurants(): Promise<{ id: string; slug: string }[]> {
  const { data } = await supabaseAdmin().from("restaurants").select("id, slug").in("status", ["trial", "active", "overdue"]);
  return data ?? [];
}

/** The default restaurant (the original single-restaurant install). */
export async function defaultRestaurantId(): Promise<string> {
  if (defaultId && Date.now() - defaultId.at < 60_000) return defaultId.id;
  const { data, error } = await supabaseAdmin().from("restaurants").select("id").eq("is_default", true).single();
  if (error || !data) throw new Error("No default restaurant — run migration 020");
  defaultId = { at: Date.now(), id: data.id };
  return data.id;
}

/**
 * The restaurant this request is for: set by middleware from the signed-in staff member (admin pages/APIs)
 * or the web address (customer pages). Inside withRestaurant() it's that restaurant; outside a request, the default one.
 */
export async function restaurantId(): Promise<string> {
  const forced = scope.getStore();
  if (forced) return forced;
  try {
    const h = await headers();
    const v = h.get(RESTAURANT_HEADER);
    if (v && /^[0-9a-f-]{36}$/i.test(v)) return v;
  } catch {
    /* not inside a request */
  }
  return defaultRestaurantId();
}

/** Tables that belong to one restaurant (they have a restaurant_id column). */
const TENANT_TABLES = new Set([
  "settings", "categories", "menu_items", "delivery_zones", "staff", "orders", "promo_codes", "expenses", "reviews",
  "customer_notes", "blocked_phones", "stock_items", "stock_moves", "suppliers", "purchases", "supplier_payments",
  "cash_handovers", "day_closings", "branches", "branch_menu", "stock_levels",
]);

/** Child tables and the parent that says which restaurant a row belongs to. */
export const CHILD_TABLES: Record<string, string> = { order_items: "orders", recipe_lines: "menu_items", purchase_lines: "purchases" };

type Row = Record<string, unknown>;
const withRid = (v: Row | Row[], rid: string) => (Array.isArray(v) ? v.map((r) => ({ ...r, restaurant_id: rid })) : { ...v, restaurant_id: rid });

/**
 * Service-role client limited to one restaurant: every select / update / delete on a restaurant table is filtered
 * by restaurant_id and every insert / upsert is stamped with it. Reads from child tables (order_items, recipe_lines,
 * purchase_lines) are filtered through their parent; writes to them pass through — only write lines of a parent row
 * you already loaded from this client.
 */
export function tenantDb(rid: string) {
  const admin = supabaseAdmin();
  const from = ((table: string) => {
    const qb = admin.from(table);
    const parent = CHILD_TABLES[table];
    if (parent) {
      return new Proxy(qb, {
        get(target, prop, receiver) {
          if (prop !== "select") return Reflect.get(target, prop, receiver);
          return (cols = "*", o?: Parameters<typeof target.select>[1]) => {
            const embed = `${parent}!inner(`;
            const c = cols.includes(embed) ? cols.replace(embed, `${embed}restaurant_id,`) : `${cols}, ${parent}!inner(restaurant_id)`;
            return target.select(c, o).eq(`${parent}.restaurant_id`, rid);
          };
        },
      });
    }
    if (!TENANT_TABLES.has(table)) return qb;
    return new Proxy(qb, {
      get(target, prop, receiver) {
        if (prop === "select") return (...a: Parameters<typeof target.select>) => target.select(...a).eq("restaurant_id", rid);
        if (prop === "update") return (...a: Parameters<typeof target.update>) => target.update(...a).eq("restaurant_id", rid);
        if (prop === "delete") return (...a: Parameters<typeof target.delete>) => target.delete(...a).eq("restaurant_id", rid);
        if (prop === "insert") return (v: Row | Row[], o?: Parameters<typeof target.insert>[1]) => target.insert(withRid(v, rid), o);
        if (prop === "upsert") return (v: Row | Row[], o?: Parameters<typeof target.upsert>[1]) => target.upsert(withRid(v, rid), o);
        return Reflect.get(target, prop, receiver);
      },
    });
  }) as typeof admin.from;
  return { from, auth: admin.auth, storage: admin.storage, rid };
}

/** tenantDb for the current request's restaurant. */
export async function requestDb() {
  return tenantDb(await restaurantId());
}
