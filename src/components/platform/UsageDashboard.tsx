"use client";
import type { PlatformUsage, RestaurantRow } from "@/lib/platform";
import { LIMITS, type Plan } from "@/lib/plans";

const fmt = (n: number) => Math.round(n).toLocaleString("en-US");
const money = (m: Record<string, number>) => Object.entries(m).map(([c, v]) => `${c} ${fmt(v)}`).join(" · ") || "—";
const change = (now: number, before: number) => (before ? Math.round(((now - before) / before) * 100) : now ? 100 : 0);
const daysTo = (iso: string | null) => (iso ? Math.ceil((Date.parse(iso) - Date.now()) / 86400000) : null);

/** Portal → Usage: how the platform is doing, and which restaurants need a look. */
export default function UsageDashboard({ u, rows, plans }: { u: PlatformUsage; rows: RestaurantRow[]; plans: Plan[] }) {
  const max = Math.max(1, ...u.days.map((d) => d.orders));
  const growth = change(u.orders30, u.ordersPrev30);

  const attention: { id: string; name: string; why: string; tone: "red" | "amber" }[] = [];
  for (const r of rows) {
    if (r.status === "cancelled") continue;
    if (r.status === "overdue") attention.push({ id: r.id, name: r.name, why: "Payment overdue", tone: "red" });
    if (r.status === "trial") {
      const d = daysTo(r.trial_ends_at);
      if (d != null && d <= 7) attention.push({ id: r.id, name: r.name, why: d <= 0 ? "Trial ended" : `Trial ends in ${d} day${d === 1 ? "" : "s"}`, tone: d <= 0 ? "red" : "amber" });
    }
    const plan = plans.find((p) => p.id === r.plan_id);
    if (plan && r.usage) {
      for (const l of LIMITS) {
        const m = plan[l.plan] as number | null;
        const used = r.usage[l.key] ?? 0;
        if (m && used >= m * 0.8) attention.push({ id: r.id, name: r.name, why: `${l.label}: ${fmt(used)} of ${fmt(m)}${used >= m ? " — limit reached" : ""}`, tone: used >= m ? "red" : "amber" });
      }
    }
    if ((r.status === "active" || r.status === "trial") && !(u.perRestaurant[r.id]?.orders7)) attention.push({ id: r.id, name: r.name, why: "No orders in the last 7 days", tone: "amber" });
  }

  const ranked = [...rows].filter((r) => r.status !== "cancelled").sort((a, b) => (u.perRestaurant[b.id]?.orders30 ?? 0) - (u.perRestaurant[a.id]?.orders30 ?? 0));

  return (
    <section className="space-y-5" data-testid="usage-dashboard">
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-5">
        {[
          ["Ordering this week", `${u.activeWeek} of ${rows.filter((r) => r.status !== "cancelled").length}`, "restaurants with an order in 7 days"],
          ["Orders today", fmt(u.ordersToday), ""],
          ["Orders, 30 days", fmt(u.orders30), `${growth >= 0 ? "▲" : "▼"} ${Math.abs(growth)}% vs the 30 before`],
          ["Sales, 30 days", money(u.sales30), "through all restaurants"],
          ["Monthly plan income", money(u.mrr), "active and overdue restaurants"],
        ].map(([k, v, note]) => (
          <div key={k} className="card p-4" data-testid={`kpi-${k}`}>
            <div className="text-sm text-muted">{k}</div>
            <div className="text-xl font-bold">{v}</div>
            {note && <div className="text-xs text-muted">{note}</div>}
          </div>
        ))}
      </div>

      <div className="card p-4">
        <h2 className="mb-3 font-bold">Orders per day — last 30 days</h2>
        <div className="flex h-40 items-end gap-1" role="img" aria-label="Orders per day for the last 30 days">
          {u.days.map((d) => (
            <div key={d.day} className="group relative flex h-full flex-1 items-end">
              <div className="w-full rounded-t bg-brand/70 group-hover:bg-brand" style={{ height: `${(d.orders / max) * 100}%`, minHeight: d.orders ? 2 : 0 }} />
              <span className="pointer-events-none absolute -top-6 left-1/2 hidden -translate-x-1/2 whitespace-nowrap rounded bg-ink px-1.5 py-0.5 text-xs text-white group-hover:block">
                {d.day.slice(5)}: {d.orders}
              </span>
            </div>
          ))}
        </div>
        <div className="mt-1 flex justify-between text-xs text-muted"><span>{u.days[0]?.day.slice(5)}</span><span>today</span></div>
      </div>

      <div className="grid gap-4 lg:grid-cols-2">
        <div className="card p-4">
          <h2 className="mb-2 font-bold">Needs a look</h2>
          {attention.length ? (
            <ul className="space-y-1 text-sm" data-testid="attention">
              {attention.map((a, i) => (
                <li key={i} className="flex justify-between gap-3">
                  <span className="font-medium">{a.name}</span>
                  <span className={a.tone === "red" ? "text-red-700" : "text-amber-700"}>{a.why}</span>
                </li>
              ))}
            </ul>
          ) : <p className="text-sm text-muted">All good.</p>}
        </div>
        <div className="card overflow-x-auto p-0">
          <table className="w-full text-sm" data-testid="usage-table">
            <thead className="text-left text-muted">
              <tr className="border-b border-line">
                <th className="p-3 font-medium">Restaurant</th>
                <th className="p-3 text-right font-medium">7 days</th>
                <th className="p-3 text-right font-medium">30 days</th>
                <th className="p-3 text-right font-medium">vs before</th>
              </tr>
            </thead>
            <tbody>
              {ranked.map((r) => {
                const p = u.perRestaurant[r.id] ?? { orders7: 0, orders30: 0, ordersPrev30: 0 };
                const c = change(p.orders30, p.ordersPrev30);
                return (
                  <tr key={r.id} className="border-b border-line last:border-0">
                    <td className="p-3">{r.name}</td>
                    <td className="p-3 text-right">{fmt(p.orders7)}</td>
                    <td className="p-3 text-right">{fmt(p.orders30)}</td>
                    <td className={`p-3 text-right ${c > 0 ? "text-ok" : c < 0 ? "text-red-700" : "text-muted"}`}>{c > 0 ? "▲" : c < 0 ? "▼" : ""} {Math.abs(c)}%</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </div>
    </section>
  );
}
