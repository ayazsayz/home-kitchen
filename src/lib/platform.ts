import "server-only";
import { supabaseAdmin, supabaseServer } from "./supabase-server";
import { isFeature, type AiAccess, type Plan, type Usage } from "./plans";
import { isPlatformRole, roleCan, type PlatformPerm, type PlatformRole } from "./platform-roles";

/** Platform portal (you, running the whole system) — not tied to any one restaurant. */

export type PlatformAdmin = { userId: string; email: string; name: string; role: PlatformRole };

/** First super admins without SQL: PLATFORM_SUPER_ADMINS=you@example.com,partner@example.com (must not be restaurant staff). */
async function bootstrap(userId: string, email: string) {
  const list = (process.env.PLATFORM_SUPER_ADMINS || "").split(",").map((x) => x.trim().toLowerCase()).filter(Boolean);
  if (!email || !list.includes(email.toLowerCase())) return null;
  const { data, error } = await supabaseAdmin().from("platform_admins").insert({ user_id: userId, email, role: "super_admin", invited_by: "PLATFORM_SUPER_ADMINS" }).select("role, name, active, last_seen_at").single();
  return error ? null : data; // refused when this login is a restaurant's staff member (migration 028)
}

/** The signed-in user if they're an active member of the platform team, else null. */
export async function currentPlatformAdmin(): Promise<PlatformAdmin | null> {
  const { data } = await (await supabaseServer()).auth.getUser();
  if (!data.user) return null;
  const db = supabaseAdmin();
  let { data: row } = await db.from("platform_admins").select("role, name, active, last_seen_at").eq("user_id", data.user.id).maybeSingle();
  if (!row) row = await bootstrap(data.user.id, data.user.email ?? "");
  if (!row || !row.active || !isPlatformRole(row.role)) return null;
  // last seen, at most every 5 minutes
  if (!row.last_seen_at || Date.now() - Date.parse(row.last_seen_at) > 300000) {
    await db.from("platform_admins").update({ last_seen_at: new Date().toISOString() }).eq("user_id", data.user.id);
  }
  return { userId: data.user.id, email: data.user.email ?? "", name: row.name || "", role: row.role };
}

/** The signed-in team member if their role may do this, else null (APIs answer 403). */
export async function platformCan(perm: PlatformPerm): Promise<PlatformAdmin | null> {
  const a = await currentPlatformAdmin();
  return a && roleCan(a.role, perm) ? a : null;
}

export const STATUSES = ["trial", "active", "overdue", "suspended", "cancelled"] as const;
export type Status = (typeof STATUSES)[number];

/** Country presets for a new restaurant (they can change everything later in Settings). */
export const COUNTRIES: Record<string, { label: string; currency: string; decimals: number; phone: string; tz: string }> = {
  PK: { label: "Pakistan", currency: "PKR", decimals: 0, phone: "92", tz: "Asia/Karachi" },
  AE: { label: "United Arab Emirates", currency: "AED", decimals: 2, phone: "971", tz: "Asia/Dubai" },
  SA: { label: "Saudi Arabia", currency: "SAR", decimals: 2, phone: "966", tz: "Asia/Riyadh" },
  GB: { label: "United Kingdom", currency: "GBP", decimals: 2, phone: "44", tz: "Europe/London" },
};

export const SLUG_RE = /^[a-z0-9][a-z0-9-]{1,40}$/;
/** Addresses that can't be a restaurant's sub-domain. */
const RESERVED = new Set(["www", "admin", "platform", "api", "app", "mail", "demo", "test", "uat", "help", "support"]);

export function slugify(name: string) {
  return name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 40);
}

export type NewRestaurant = {
  name: string;
  slug: string;
  country: string;
  status: Status;
  phone?: string;
  address?: string;
  ownerName: string;
  ownerEmail: string;
  ownerPassword: string;
  planId?: string;
  trialDays?: number;
};

/** Checks the form; returns an error message or null. */
export function checkNewRestaurant(r: Partial<NewRestaurant>): string | null {
  if (!r.name?.trim()) return "Enter the restaurant name";
  if (!r.slug || !SLUG_RE.test(r.slug)) return "Web address: 2–41 lowercase letters, numbers or dashes";
  if (RESERVED.has(r.slug)) return `"${r.slug}" is reserved — choose another web address`;
  if (!r.country || !COUNTRIES[r.country]) return "Choose the country";
  if (!r.status || !STATUSES.includes(r.status)) return "Choose a status";
  if (!r.ownerName?.trim()) return "Enter the owner's name";
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(r.ownerEmail ?? "")) return "Enter the owner's email (it's their login)";
  if ((r.ownerPassword ?? "").length < 8) return "Owner password must be at least 8 characters";
  return null;
}

/**
 * Creates a restaurant ready to use: the restaurant, its main branch, its settings and an owner login.
 * If any part fails, everything already created is removed again.
 */
export async function createRestaurant(r: NewRestaurant): Promise<{ id: string } | { error: string }> {
  const db = supabaseAdmin();
  const c = COUNTRIES[r.country];
  const email = r.ownerEmail.trim().toLowerCase();

  const { data: taken } = await db.from("restaurants").select("id").eq("slug", r.slug).maybeSingle();
  if (taken) return { error: `The web address "${r.slug}" is already used` };

  const plan = r.planId
    ? (await db.from("plans").select("id").eq("id", r.planId).maybeSingle()).data
    : (await db.from("plans").select("id").eq("active", true).order("sort").limit(1).maybeSingle()).data;
  if (r.planId && !plan) return { error: "Unknown plan" };
  const trialDays = r.status === "trial" ? Math.max(0, Math.min(365, Math.round(r.trialDays ?? 14))) : 0;
  const { data: rest, error: rErr } = await db.from("restaurants").insert({
    slug: r.slug, name: r.name.trim(), status: r.status, plan_id: plan?.id ?? null,
    trial_ends_at: trialDays ? new Date(Date.now() + trialDays * 86400000).toISOString() : null,
    // billing starts when the trial ends (or straight away)
    paid_until: new Date(Date.now() + trialDays * 86400000).toISOString(),
  }).select("id").single();
  if (rErr || !rest) return { error: rErr?.message || "Could not create the restaurant" };
  const rid = rest.id as string;
  let userId: string | null = null;
  const undo = async (msg: string) => {
    await db.from("restaurants").delete().eq("id", rid); // branches, settings, staff go with it
    if (userId) await db.auth.admin.deleteUser(userId).catch(() => {});
    return { error: msg };
  };

  const b = await db.from("branches").insert({ restaurant_id: rid, name: "Main", slug: "main", is_main: true, address: r.address?.trim() ?? "", phone: r.phone?.trim() ?? "" });
  if (b.error) return undo("Could not create the branch");

  const s = await db.from("settings").insert({
    restaurant_id: rid, name: r.name.trim(), phone: r.phone?.trim() ?? "", address: r.address?.trim() ?? "",
    currency: c.currency, currency_symbol: c.currency === "PKR" ? "Rs" : c.currency, currency_decimals: c.decimals,
    country: r.country, phone_country_code: c.phone, timezone: c.tz, is_open: true, auto_hours: false,
  });
  if (s.error) return undo("Could not create the settings");

  const { data: u, error: uErr } = await db.auth.admin.createUser({ email, password: r.ownerPassword, email_confirm: true, user_metadata: { name: r.ownerName.trim() } });
  if (uErr || !u.user) return undo(/already|exists|registered/i.test(uErr?.message ?? "") ? "That email already has a login" : uErr?.message || "Could not create the owner login");
  userId = u.user.id;

  const st = await db.from("staff").insert({ user_id: userId, name: r.ownerName.trim(), email, role: "owner", active: true, restaurant_id: rid });
  if (st.error) return undo("Could not save the owner");
  return { id: rid };
}

export type RestaurantRow = {
  id: string; slug: string; name: string; status: Status; is_default: boolean; created_at: string;
  owner: string; staff: number; orders30: number; sales30: number; lastOrder: string | null; currency: string; url: string;
  plan_id: string | null; trial_ends_at: string | null; billing_cycle: string; paid_until: string | null; usage: Usage | null;
  ai_access: AiAccess; ai_limit: number | null; ai_month: number;
};

/** All restaurants with a few numbers for the portal list. */
export async function listRestaurants(): Promise<RestaurantRow[]> {
  const db = supabaseAdmin();
  const since = new Date(Date.now() - 30 * 86400000).toISOString();
  const [{ data: rs }, { data: staff }, { data: orders }, { data: settings }] = await Promise.all([
    db.from("restaurants").select("id, slug, name, status, is_default, created_at, plan_id, trial_ends_at, billing_cycle, paid_until, ai_access, ai_limit").order("created_at"),
    db.from("staff").select("restaurant_id, role, email, active").is("support_until", null),
    db.from("orders").select("restaurant_id, total, created_at, status").gte("created_at", since).neq("status", "rejected").limit(100000),
    db.from("settings").select("restaurant_id, currency"),
  ]);
  const usage = await Promise.all((rs ?? []).map((r) => db.rpc("plan_usage", { rid: r.id }).then((x) => (x.data ?? null) as Usage | null)));
  const monthStart = new Date();
  monthStart.setUTCDate(1);
  monthStart.setUTCHours(0, 0, 0, 0);
  const aiMonth = await Promise.all((rs ?? []).map((r) => db.from("ai_usage").select("id", { count: "exact", head: true }).eq("restaurant_id", r.id).gte("created_at", monthStart.toISOString()).then((x) => x.count ?? 0)));
  return (rs ?? []).map((r, i) => {
    const mine = (orders ?? []).filter((o) => o.restaurant_id === r.id);
    const team = (staff ?? []).filter((s) => s.restaurant_id === r.id && s.active);
    return {
      ...r,
      owner: team.find((s) => s.role === "owner")?.email ?? "",
      staff: team.length,
      orders30: mine.length,
      sales30: mine.reduce((n, o) => n + Number(o.total || 0), 0),
      lastOrder: mine.reduce<string | null>((m, o) => (!m || o.created_at > m ? o.created_at : m), null),
      currency: (settings ?? []).find((x) => x.restaurant_id === r.id)?.currency ?? "",
      url: restaurantUrl(r.slug, r.is_default),
      usage: usage[i],
      ai_month: aiMonth[i],
    } as RestaurantRow;
  });
}

/** Where a restaurant's customers order (needs PLATFORM_DOMAIN for sub-domains). */
export function restaurantUrl(slug: string, isDefault: boolean) {
  const d = (process.env.PLATFORM_DOMAIN || "").split(",")[0]?.trim();
  if (d) return `https://${slug}.${d}`;
  return isDefault ? "(today's address)" : "set PLATFORM_DOMAIN to give it a web address";
}

export async function listPlans(): Promise<Plan[]> {
  const { data } = await supabaseAdmin().from("plans").select("*").order("sort");
  return ((data ?? []) as Plan[]).map((p) => ({ ...p, price_monthly: Number(p.price_monthly), price_yearly: Number(p.price_yearly) }));
}

const limit = (v: unknown) => (v === null || v === "" || v === undefined ? null : Math.max(0, Math.round(Number(v))));

/** Checks and tidies a plan from the portal form; returns the row or an error message. */
export function cleanPlan(b: Record<string, unknown>): Omit<Plan, "id"> | string {
  const code = String(b.code ?? "").trim().toLowerCase();
  if (!/^[a-z0-9-]{2,30}$/.test(code)) return "Code: 2–30 lowercase letters, numbers or dashes";
  const name = String(b.name ?? "").trim().slice(0, 40);
  if (!name) return "Enter the plan name";
  const nums = [b.price_monthly, b.price_yearly, b.max_branches, b.max_staff, b.max_orders_month, b.max_menu_items, b.max_ai_month];
  if (nums.some((v) => v !== null && v !== "" && v !== undefined && !(Number(v) >= 0))) return "Prices and limits must be 0 or more (empty = unlimited)";
  return {
    code, name,
    price_monthly: Number(b.price_monthly ?? 0) || 0,
    price_yearly: Number(b.price_yearly ?? 0) || 0,
    currency: String(b.currency ?? "PKR").trim().toUpperCase().slice(0, 3) || "PKR",
    max_branches: limit(b.max_branches), max_staff: limit(b.max_staff),
    max_orders_month: limit(b.max_orders_month), max_menu_items: limit(b.max_menu_items), max_ai_month: limit(b.max_ai_month),
    features: Array.isArray(b.features) ? [...new Set(b.features.filter(isFeature))] : [],
    sort: Math.round(Number(b.sort ?? 0)) || 0,
    active: b.active !== false,
  };
}

export type UsageDay = { day: string; orders: number };
export type PlatformUsage = {
  days: UsageDay[];
  ordersToday: number;
  orders30: number;
  ordersPrev30: number;
  sales30: Record<string, number>;
  mrr: Record<string, number>;
  activeWeek: number;
  perRestaurant: Record<string, { orders30: number; ordersPrev30: number; orders7: number }>;
};

/** Numbers for the portal's Usage tab (last 30 days vs the 30 before). */
export async function platformUsage(rows: RestaurantRow[], plans: Plan[]): Promise<PlatformUsage> {
  const { data } = await supabaseAdmin().rpc("platform_daily", { days: 61 });
  const list = (data ?? []) as { day: string; restaurant_id: string; orders: number; sales: number }[];
  const iso = (d: Date) => d.toISOString().slice(0, 10);
  const today = iso(new Date());
  const ago = (n: number) => iso(new Date(Date.now() - n * 86400000));
  const from30 = ago(29), from60 = ago(59), from7 = ago(6);
  const days: UsageDay[] = Array.from({ length: 30 }, (_, i) => ({ day: ago(29 - i), orders: 0 }));
  const per: PlatformUsage["perRestaurant"] = {};
  const sales30: Record<string, number> = {};
  let orders30 = 0, ordersPrev30 = 0, ordersToday = 0;
  for (const x of list) {
    const n = Number(x.orders), d = String(x.day).slice(0, 10);
    const p = (per[x.restaurant_id] ??= { orders30: 0, ordersPrev30: 0, orders7: 0 });
    if (d >= from30) {
      orders30 += n; p.orders30 += n;
      const day = days.find((y) => y.day === d);
      if (day) day.orders += n;
      const cur = rows.find((r) => r.id === x.restaurant_id)?.currency || "PKR";
      sales30[cur] = (sales30[cur] ?? 0) + Number(x.sales);
      if (d >= from7) p.orders7 += n;
      if (d === today) ordersToday += n;
    } else if (d >= from60) {
      ordersPrev30 += n; p.ordersPrev30 += n;
    }
  }
  // monthly recurring revenue: paying restaurants' plan prices (yearly ÷ 12)
  const mrr: Record<string, number> = {};
  for (const r of rows) {
    if (r.status !== "active" && r.status !== "overdue") continue;
    const plan = plans.find((p) => p.id === r.plan_id);
    if (!plan) continue;
    const m = r.billing_cycle === "yearly" ? plan.price_yearly / 12 : plan.price_monthly;
    mrr[plan.currency] = Math.round((mrr[plan.currency] ?? 0) + m);
  }
  return {
    days, ordersToday, orders30, ordersPrev30, sales30, mrr,
    activeWeek: Object.values(per).filter((p) => p.orders7 > 0).length,
    perRestaurant: per,
  };
}
