/** Plans: what each restaurant's subscription includes. Limits are enforced in the database (migration 023). */

/** Extra features a plan can include. Orders, POS, deliveries, menu, staff and settings are always included. */
export const FEATURES = [
  { key: "customers", label: "Customers & WhatsApp broadcast", page: "/admin/customers" },
  { key: "reviews", label: "Reviews", page: "/admin/reviews" },
  { key: "promos", label: "Promo codes & loyalty", page: "/admin/promos" },
  { key: "sales", label: "Sales 360 & day closing", page: "/admin/sales" },
  { key: "expenses", label: "Expenses & profit", page: "/admin/expenses" },
  { key: "stock", label: "Stock, recipes & suppliers", page: "/admin/stock" },
  { key: "foodpanda", label: "foodpanda orders", page: null },
  { key: "excel", label: "Excel export", page: null },
  { key: "offline", label: "Offline orders (no internet)", page: null },
  { key: "ai", label: "AI assistant (paste-to-order, ask your business)", page: "/admin/ask" },
] as const;
export type Feature = (typeof FEATURES)[number]["key"];
export const isFeature = (k: unknown): k is Feature => FEATURES.some((f) => f.key === k);

export type Plan = {
  id: string; code: string; name: string; price_monthly: number; price_yearly: number; currency: string;
  max_branches: number | null; max_staff: number | null; max_orders_month: number | null; max_menu_items: number | null;
  max_ai_month?: number | null;
  features: string[]; sort: number; active: boolean;
};
export type Usage = { branches: number; staff: number; menu_items: number; orders_month: number };

export const LIMITS: { key: keyof Usage; plan: keyof Plan; label: string }[] = [
  { key: "branches", plan: "max_branches", label: "Branches" },
  { key: "staff", plan: "max_staff", label: "Staff logins" },
  { key: "orders_month", plan: "max_orders_month", label: "Orders this month" },
  { key: "menu_items", plan: "max_menu_items", label: "Menu items" },
];

/** The feature a staff page needs (null = always included). */
export function featureForPath(path: string): Feature | null {
  const p = path.replace(/\/+$/, "");
  const f = FEATURES.find((x) => x.page && (p === x.page || p.startsWith(x.page + "/")));
  return f ? f.key : null;
}

/** Without a plan (older installs) everything is included. */
export const hasFeature = (features: string[] | null | undefined, f: Feature) => !features || features.includes(f);

const LIMIT_TEXT: Record<string, (n: string) => string> = {
  branches: (n) => `Your plan allows ${n} branch${n === "1" ? "" : "es"}. Upgrade your plan (Plan page) to add more.`,
  staff: (n) => `Your plan allows ${n} active staff login${n === "1" ? "" : "s"}. Upgrade your plan (Plan page) or turn someone off first.`,
  menu_items: (n) => `Your plan allows ${n} menu item${n === "1" ? "" : "s"}. Upgrade your plan (Plan page) or remove a dish first.`,
  orders_month: (n) => `This month's order limit for your plan (${n}) has been reached. Upgrade your plan (Plan page) to keep taking orders.`,
};

/** "PLAN_LIMIT:branches:1" (from the database) → a sentence for staff; null if it isn't a plan limit. */
export function planLimitMessage(err: string | null | undefined): string | null {
  const m = /PLAN_LIMIT:([a-z_]+):(\d+)/.exec(err ?? "");
  return m ? (LIMIT_TEXT[m[1]]?.(m[2]) ?? "Your plan's limit has been reached.") : null;
}

export type AiAccess = "plan" | "on" | "off";
export const isAiAccess = (v: unknown): v is AiAccess => v === "plan" || v === "on" || v === "off";

/** The restaurant's features after the platform's AI setting (restaurants.ai_access): "on" adds AI, "off" removes it. */
export function effectiveFeatures(features: string[] | null | undefined, aiAccess?: string | null): string[] | null {
  const f = features ?? null;
  if (aiAccess === "on") return f && !f.includes("ai") ? [...f, "ai"] : f;
  if (aiAccess === "off") return (f ?? FEATURES.map((x) => x.key as string)).filter((k) => k !== "ai");
  return f;
}
