import { supabaseAdmin } from "@/lib/supabase-server";
import { restaurantPlan } from "@/lib/plan-server";
import { FEATURES, LIMITS, hasFeature, isFeature, type Plan } from "@/lib/plans";

export const dynamic = "force-dynamic";

const money = (n: number, cur: string) => `${cur} ${n.toLocaleString("en-US")}`;
const limitText = (n: number | null) => (n == null ? "Unlimited" : n.toLocaleString("en-US"));

/** The restaurant's plan: what's included, how much is used, other plans and how to upgrade. */
export default async function Page({ searchParams }: { searchParams: Promise<{ need?: string }> }) {
  const { need } = await searchParams;
  const rp = await restaurantPlan();
  const { data: all } = await supabaseAdmin().from("plans").select("*").eq("active", true).order("sort");
  const plans = (all ?? []) as Plan[];
  const contact = process.env.NEXT_PUBLIC_SUPPORT_WHATSAPP || "";
  const needLabel = isFeature(need) ? FEATURES.find((f) => f.key === need)!.label : null;
  const trialDays = rp.trialEndsAt ? Math.ceil((new Date(rp.trialEndsAt).getTime() - Date.now()) / 86400000) : null;

  return (
    <div className="space-y-6" data-testid="plan-page">
      <h1 className="text-2xl font-bold">Your plan</h1>
      {needLabel && (
        <p className="rounded-xl bg-amber-50 px-4 py-3 text-amber-900" data-testid="plan-need">
          🔒 <b>{needLabel}</b> isn&apos;t in your plan. Upgrade to use it.
        </p>
      )}
      {!rp.plan ? (
        <p className="card p-4 text-muted">No plan is set — everything is included.</p>
      ) : (
        <div className="card space-y-4 p-4">
          <div className="flex flex-wrap items-baseline gap-3">
            <span className="text-xl font-bold" data-testid="plan-name">{rp.plan.name}</span>
            <span className="text-muted">
              {rp.billingCycle === "yearly" ? `${money(rp.plan.price_yearly, rp.plan.currency)} / year` : `${money(rp.plan.price_monthly, rp.plan.currency)} / month`}
            </span>
            {rp.status === "trial" && trialDays != null && (
              <span className="rounded-full bg-brand/10 px-2 py-0.5 text-sm text-brand-dark">
                {trialDays > 0 ? `Free trial: ${trialDays} day${trialDays === 1 ? "" : "s"} left` : "Free trial ended"}
              </span>
            )}
          </div>
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
            {LIMITS.map((l) => {
              const max = rp.plan![l.plan] as number | null;
              const used = rp.usage[l.key] ?? 0;
              const pct = max ? Math.min(100, Math.round((used / max) * 100)) : 0;
              return (
                <div key={l.key} className="rounded-xl border border-line p-3" data-testid={`usage-${l.key}`}>
                  <div className="text-sm text-muted">{l.label}</div>
                  <div className="text-lg font-semibold">{used.toLocaleString("en-US")} <span className="text-sm font-normal text-muted">of {limitText(max)}</span></div>
                  {max != null && (
                    <div className="mt-2 h-2 rounded-full bg-line">
                      <div className={`h-2 rounded-full ${pct >= 100 ? "bg-red-600" : pct >= 80 ? "bg-amber-500" : "bg-ok"}`} style={{ width: `${pct}%` }} />
                    </div>
                  )}
                  {max != null && pct >= 80 && <div className={`mt-1 text-xs ${pct >= 100 ? "text-red-700" : "text-amber-700"}`}>{pct >= 100 ? "Limit reached" : "Almost at the limit"}</div>}
                </div>
              );
            })}
          </div>
        </div>
      )}

      <h2 className="text-lg font-bold">Plans</h2>
      <div className="grid gap-4 md:grid-cols-3">
        {plans.map((p) => (
          <div key={p.id} className={`card space-y-2 p-4 ${rp.plan?.id === p.id ? "ring-2 ring-brand" : ""}`} data-testid={`plan-card-${p.code}`}>
            <div className="flex items-baseline justify-between">
              <span className="text-lg font-bold">{p.name}</span>
              {rp.plan?.id === p.id && <span className="text-xs font-semibold text-brand-dark">Current</span>}
            </div>
            <div>{money(Number(p.price_monthly), p.currency)} / month <span className="text-sm text-muted">or {money(Number(p.price_yearly), p.currency)} / year</span></div>
            <ul className="space-y-0.5 text-sm">
              {LIMITS.map((l) => <li key={l.key}>{l.label.replace(" this month", " / month")}: <b>{limitText(p[l.plan] as number | null)}</b></li>)}
            </ul>
            <ul className="space-y-0.5 text-sm">
              {FEATURES.map((f) => (
                <li key={f.key} className={hasFeature(p.features, f.key) ? "" : "text-muted line-through"}>{hasFeature(p.features, f.key) ? "✓" : "✗"} {f.label}</li>
              ))}
              <li className={p.max_branches == null || p.max_branches > 1 ? "" : "text-muted line-through"}>{p.max_branches == null || p.max_branches > 1 ? "✓" : "✗"} More than one branch</li>
            </ul>
          </div>
        ))}
      </div>
      <p className="text-sm text-muted">
        To change your plan{contact ? (
          <> message us on <a className="text-brand underline" href={`https://wa.me/${contact.replace(/\D/g, "")}?text=${encodeURIComponent(`Hi, I'd like to change the plan for ${rp.name}`)}`} target="_blank" rel="noreferrer">WhatsApp</a>.</>
        ) : " contact your provider."}
      </p>
    </div>
  );
}
