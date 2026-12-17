import "server-only";
import { cache } from "react";
import { requestDb } from "./tenant";
import { supabaseAdmin } from "./supabase-server";
import type { Plan, Usage } from "./plans";

export type RestaurantPlan = { plan: Plan | null; usage: Usage; status: string; trialEndsAt: string | null; billingCycle: string; name: string };

/** The request's restaurant: its plan, what it uses, status and trial. Once per request. */
export const restaurantPlan = cache(async (): Promise<RestaurantPlan> => {
  const db = await requestDb();
  const { data: r } = await supabaseAdmin().from("restaurants").select("name, status, trial_ends_at, billing_cycle, plans(*)").eq("id", db.rid).single();
  const { data: usage } = await supabaseAdmin().rpc("plan_usage", { rid: db.rid });
  const plan = (r?.plans ?? null) as unknown as Plan | null;
  return {
    plan: plan ? { ...plan, price_monthly: Number(plan.price_monthly), price_yearly: Number(plan.price_yearly) } : null,
    usage: (usage ?? { branches: 0, staff: 0, menu_items: 0, orders_month: 0 }) as Usage,
    status: r?.status ?? "active",
    trialEndsAt: r?.trial_ends_at ?? null,
    billingCycle: r?.billing_cycle ?? "monthly",
    name: r?.name ?? "",
  };
});

/** Feature list of the request's restaurant (null = no plan: everything). */
export async function planFeatures(): Promise<string[] | null> {
  return (await restaurantPlan()).plan?.features ?? null;
}
