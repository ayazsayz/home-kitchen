import "server-only";
import { cache } from "react";
import { requestDb } from "./tenant";
import { supabaseAdmin } from "./supabase-server";
import { effectiveFeatures, type Plan, type Usage } from "./plans";

export type RestaurantPlan = { plan: Plan | null; usage: Usage; status: string; trialEndsAt: string | null; billingCycle: string; name: string; aiAccess: string };

/** The request's restaurant: its plan, what it uses, status and trial. Once per request. */
export const restaurantPlan = cache(async (): Promise<RestaurantPlan> => {
  const db = await requestDb();
  const { data: r } = await supabaseAdmin().from("restaurants").select("name, status, trial_ends_at, billing_cycle, ai_access, plans(*)").eq("id", db.rid).single();
  const { data: usage } = await supabaseAdmin().rpc("plan_usage", { rid: db.rid });
  const plan = (r?.plans ?? null) as unknown as Plan | null;
  return {
    plan: plan ? { ...plan, price_monthly: Number(plan.price_monthly), price_yearly: Number(plan.price_yearly) } : null,
    usage: (usage ?? { branches: 0, staff: 0, menu_items: 0, orders_month: 0 }) as Usage,
    status: r?.status ?? "active",
    trialEndsAt: r?.trial_ends_at ?? null,
    billingCycle: r?.billing_cycle ?? "monthly",
    name: r?.name ?? "",
    aiAccess: r?.ai_access ?? "plan",
  };
});

/** Feature list of the request's restaurant (null = no plan: everything). */
export async function planFeatures(): Promise<string[] | null> {
  const rp = await restaurantPlan();
  return effectiveFeatures(rp.plan?.features ?? null, rp.aiAccess);
}
