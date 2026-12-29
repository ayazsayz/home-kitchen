"use client";
import { useState } from "react";
import { supabaseBrowser } from "@/lib/supabase";
import type { RestaurantRow } from "@/lib/platform";
import type { Plan } from "@/lib/plans";
import PlansEditor from "./PlansEditor";
import AuditLog from "./AuditLog";
import UsageDashboard from "./UsageDashboard";
import AnnouncementsEditor from "./AnnouncementsEditor";
import BillingTab from "./BillingTab";
import TeamTab from "./TeamTab";
import MfaSetup from "./MfaSetup";
import type { TeamMember } from "@/lib/platform-team";
import { PLATFORM_ROLES, type PlatformPerm, type PlatformRole } from "@/lib/platform-roles";
import type { InvoiceRow } from "@/lib/billing";
import type { PlatformUsage } from "@/lib/platform";
import type { AnnouncementRow } from "@/lib/announcements";
import type { AuditRow } from "@/lib/support";

const STATUSES = ["trial", "active", "overdue", "suspended", "cancelled"] as const;
const TONE: Record<string, string> = {
  trial: "bg-sky-100 text-sky-900", active: "bg-green-100 text-green-900", overdue: "bg-amber-100 text-amber-900",
  suspended: "bg-red-100 text-red-900", cancelled: "bg-gray-200 text-gray-700",
};
const slugify = (n: string) => n.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 40);
const fmt = (n: number) => Math.round(n).toLocaleString("en-US");
const ago = (iso: string | null) => {
  if (!iso) return "—";
  const d = Math.floor((Date.now() - Date.parse(iso)) / 86400000);
  return d <= 0 ? "today" : d === 1 ? "yesterday" : `${d} days ago`;
};
function password() {
  const a = "abcdefghjkmnpqrstuvwxyzABCDEFGHJKMNPQRSTUVWXYZ23456789";
  const b = new Uint8Array(12);
  crypto.getRandomValues(b);
  return [...b].map((x) => a[x % a.length]).join("");
}

type Form = { name: string; slug: string; country: string; status: string; phone: string; address: string; ownerName: string; ownerEmail: string; ownerPassword: string; planId: string; trialDays: string };
const EMPTY: Form = { name: "", slug: "", country: "PK", status: "trial", phone: "", address: "", ownerName: "", ownerEmail: "", ownerPassword: "", planId: "", trialDays: "14" };
const day = (iso: string | null) => (iso ? iso.slice(0, 10) : "");

/** "12 / 20" with a colour once it's near the plan's limit. */
function Use({ used, max }: { used: number; max: number | null }) {
  const pct = max ? used / max : 0;
  return <span className={pct >= 1 ? "font-semibold text-red-700" : pct >= 0.8 ? "text-amber-700" : ""}>{used}{max != null && <span className="text-muted"> / {max}</span>}</span>;
}

type Tab = "restaurants" | "usage" | "billing" | "announcements" | "plans" | "audit" | "team";
const ALL_TABS: [Tab, string][] = [["restaurants", "Restaurants"], ["usage", "Usage"], ["billing", "Billing"], ["announcements", "Announcements"], ["plans", "Plans"], ["audit", "Audit log"]];
type Support = { restaurantId: string; until: string } | null;
export default function PlatformHome({ email, rows: initial, domain, countries, plans: initialPlans, audit, support, expired = false, usage, announcements, invoices, billingCard = false, role, can, team, meId, mfaOn = false, aiReady = false }: {
  email: string; rows: RestaurantRow[]; domain: string; countries: { code: string; label: string }[]; plans: Plan[]; audit: AuditRow[]; support: Support; expired?: boolean; usage: PlatformUsage; announcements: AnnouncementRow[]; invoices: InvoiceRow[]; billingCard?: boolean;
  role: PlatformRole; can: Record<PlatformPerm, boolean>; team: TeamMember[]; meId: string; mfaOn?: boolean; aiReady?: boolean;
}) {
  const [mfaOpen, setMfaOpen] = useState(false);
  const TABS = can.team ? [...ALL_TABS, ["team", "Team"] as [Tab, string]] : ALL_TABS;
  const [rows, setRows] = useState(initial);
  const [plans, setPlans] = useState(initialPlans);
  const [tab, setTab] = useState<Tab>("restaurants");
  const [helpFor, setHelpFor] = useState<RestaurantRow | null>(null);
  const [reason, setReason] = useState("");
  const [helpErr, setHelpErr] = useState("");
  const [active, setActive] = useState<Support>(support);

  async function startSupport(e: React.FormEvent) {
    e.preventDefault();
    if (!helpFor) return;
    setHelpErr("");
    const r = await fetch("/api/platform/support", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ restaurant_id: helpFor.id, reason }) });
    const d = await r.json().catch(() => ({}));
    if (!r.ok) return setHelpErr(d.error || "Could not log in");
    window.location.href = d.url;
  }
  async function endSupport() {
    await fetch("/api/platform/support/end", { method: "POST" });
    setActive(null);
  }
  const offered = plans.filter((p) => p.active);
  const [form, setForm] = useState<Form | null>(null);
  const [slugTouched, setSlugTouched] = useState(false);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const [created, setCreated] = useState<(Form & { url: string }) | null>(null);

  const refresh = async () => {
    const r = await fetch("/api/platform/restaurants").then((x) => x.json()).catch(() => null);
    if (r?.restaurants) setRows(r.restaurants);
  };

  async function create(e: React.FormEvent) {
    e.preventDefault();
    if (!form) return;
    setBusy(true);
    setErr("");
    const r = await fetch("/api/platform/restaurants", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ ...form, planId: form.planId || undefined, trialDays: Number(form.trialDays) || 0 }) });
    const d = await r.json().catch(() => ({}));
    setBusy(false);
    if (!r.ok) return setErr(d.error || "Could not create the restaurant");
    setCreated({ ...form, url: domain ? `https://${form.slug}.${domain}` : "" });
    setForm(null);
    refresh();
  }

  async function patch(id: string, change: Partial<RestaurantRow>) {
    const r = await fetch(`/api/platform/restaurants/${id}`, { method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify(change) });
    if (r.ok) setRows((list) => list.map((x) => (x.id === id ? { ...x, ...change } : x)));
    else alert((await r.json().catch(() => ({}))).error || "Could not save");
  }
  const setStatus = (id: string, status: string) => patch(id, { status: status as RestaurantRow["status"] });

  const live = rows.filter((r) => r.status === "active" || r.status === "trial" || r.status === "overdue");
  const f = form;
  const set = (k: keyof Form, v: string) => f && setForm({ ...f, [k]: v });

  return (
    <div className="mx-auto max-w-6xl space-y-6 px-4 py-6" data-testid="platform">
      <header className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-2xl font-bold">Platform</h1>
          <p className="text-sm text-muted">Every restaurant on the system · signed in as {email} · <span data-testid="my-role">{PLATFORM_ROLES.find((r) => r.role === role)?.label}</span></p>
        </div>
        <div className="flex gap-2">
          {can.restaurants && <button className="btn" onClick={() => { setTab("restaurants"); setForm({ ...EMPTY, ownerPassword: password(), planId: offered[0]?.id ?? "" }); setSlugTouched(false); setCreated(null); setErr(""); }}>+ New restaurant</button>}
          {!mfaOn && <button className="btn-ghost" onClick={() => setMfaOpen(true)} data-testid="mfa-setup-open">🔒 Set up two-step sign-in</button>}
          <button className="btn-ghost" onClick={async () => { await fetch("/api/platform/session", { method: "DELETE" }).catch(() => {}); await supabaseBrowser().auth.signOut(); window.location.href = "/platform/login"; }}>Sign out</button>
        </div>
      </header>

      {!aiReady && <p className="rounded-lg bg-paper px-3 py-2 text-xs text-muted" data-testid="ai-not-ready">AI features are off for every restaurant until <code>ANTHROPIC_API_KEY</code> is set on the server.</p>}
      {mfaOpen && <div className="card max-w-md p-4"><MfaSetup onDone={() => window.location.reload()} onCancel={() => setMfaOpen(false)} /></div>}
      <nav className="flex gap-2" aria-label="Portal sections">
        {TABS.map(([t, label]) => (
          <button key={t} className={`rounded-lg px-3 py-1.5 text-sm font-medium ${tab === t ? "bg-brand/10 text-brand-dark" : "text-muted"}`} onClick={() => setTab(t)} data-testid={`tab-${t}`}>
            {label}
          </button>
        ))}
      </nav>
      {expired && !active && <p className="rounded-xl bg-amber-50 px-4 py-2 text-sm text-amber-900" data-testid="support-expired">Your support login ran out and was ended.</p>}
      {active && (
        <p className="flex flex-wrap items-center gap-3 rounded-xl bg-sky-50 px-4 py-2 text-sm text-sky-900" data-testid="support-active">
          🛟 You&apos;re logged in to {rows.find((r) => r.id === active.restaurantId)?.name ?? "a restaurant"} for support until {new Date(active.until).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}.
          <button className="underline" onClick={async () => {
            const r = await fetch("/api/platform/support/resume", { method: "POST" }).then((x) => x.json()).catch(() => ({}));
            if (r.url) window.location.href = r.url;
          }}>Go back to it</button>
          <button className="underline" onClick={endSupport}>End now</button>
        </p>
      )}
      {helpFor && (
        <form onSubmit={startSupport} className="card space-y-3 p-4" data-testid="support-form">
          <h2 className="font-bold">Log in to {helpFor.name}</h2>
          <p className="text-sm text-muted">You&apos;ll work as the restaurant&apos;s owner for 60 minutes. The visit and the reason go in the audit log, and the owner sees that support is logged in.</p>
          <label className="block"><span className="label">Reason</span>
            <input id="support-reason" className="input" required minLength={3} maxLength={200} placeholder="e.g. Owner asked for help setting up the menu" value={reason} onChange={(e) => setReason(e.target.value)} />
          </label>
          {helpErr && <p className="rounded-lg bg-red-50 px-3 py-2 text-sm text-red-700" role="alert">{helpErr}</p>}
          <div className="flex gap-2">
            <button className="btn">Log in as owner</button>
            <button type="button" className="btn-ghost" onClick={() => setHelpFor(null)}>Cancel</button>
          </div>
        </form>
      )}
      {tab === "team" && can.team ? <TeamTab initial={team} meId={meId} /> : tab === "billing" ? <BillingTab initial={invoices} card={billingCard} canEdit={can.billing} restaurants={rows.map((r) => ({ id: r.id, name: r.name, currency: r.currency }))} /> : tab === "usage" ? <UsageDashboard u={usage} rows={rows} plans={plans} /> : tab === "announcements" ? <AnnouncementsEditor canEdit={can.announcements} initial={announcements} plans={plans} restaurants={rows.map((r) => ({ id: r.id, name: r.name }))} /> : tab === "audit" ? <AuditLog initial={audit} restaurants={rows.map((r) => ({ id: r.id, name: r.name }))} plans={plans} /> : tab === "plans" ? <PlansEditor canEdit={can.plans} plans={plans} onChange={(p) => { setPlans(p); refresh(); }} /> : <>
      <section className="grid grid-cols-2 gap-3 sm:grid-cols-4">
        {[["Restaurants", rows.length], ["Live", live.length], ["On trial", rows.filter((r) => r.status === "trial").length], ["Orders (30 days)", rows.reduce((n, r) => n + r.orders30, 0)]].map(([k, v]) => (
          <div key={k as string} className="card p-4">
            <div className="text-sm text-muted">{k}</div>
            <div className="text-2xl font-bold">{fmt(v as number)}</div>
          </div>
        ))}
      </section>

      {created && (
        <section className="card space-y-2 border-2 border-ok p-4" data-testid="platform-created">
          <h2 className="font-bold">✓ {created.name} is ready</h2>
          <p className="text-sm">Send these to the owner:</p>
          <pre className="whitespace-pre-wrap rounded-lg bg-cream p-3 text-sm">{`Menu for customers: ${created.url || "(add a web address: set PLATFORM_DOMAIN)"}
Staff login: ${created.url ? created.url + "/admin" : "/admin"}
Email: ${created.ownerEmail}
Password: ${created.ownerPassword}`}</pre>
          <p className="text-xs text-muted">They should change the password after signing in (Staff → their name).</p>
        </section>
      )}

      {f && (
        <form onSubmit={create} className="card grid gap-3 p-4 sm:grid-cols-2" data-testid="platform-new">
          <h2 className="font-bold sm:col-span-2">New restaurant</h2>
          <label className="block">
            <span className="label">Restaurant name</span>
            <input id="pf-name" className="input" required value={f.name}
              onChange={(e) => setForm({ ...f, name: e.target.value, slug: slugTouched ? f.slug : slugify(e.target.value) })} />
          </label>
          <label className="block">
            <span className="label">Web address</span>
            <div className="flex items-center gap-1">
              <input id="pf-slug" className="input" required value={f.slug} onChange={(e) => { setSlugTouched(true); set("slug", e.target.value.toLowerCase()); }} />
              <span className="whitespace-nowrap text-sm text-muted">.{domain || "your-domain"}</span>
            </div>
          </label>
          <label className="block">
            <span className="label">Country (currency, phone code, time zone)</span>
            <select id="pf-country" className="input" value={f.country} onChange={(e) => set("country", e.target.value)}>
              {countries.map((c) => <option key={c.code} value={c.code}>{c.label}</option>)}
            </select>
          </label>
          <label className="block">
            <span className="label">Status</span>
            <select id="pf-status" className="input" value={f.status} onChange={(e) => set("status", e.target.value)}>
              {STATUSES.map((s) => <option key={s} value={s}>{s}</option>)}
            </select>
          </label>
          <label className="block">
            <span className="label">Plan</span>
            <select id="pf-plan" className="input" value={f.planId} onChange={(e) => set("planId", e.target.value)}>
              {offered.map((p) => <option key={p.id} value={p.id}>{p.name} — {p.currency} {fmt(p.price_monthly)}/month</option>)}
            </select>
          </label>
          {f.status === "trial" ? (
            <label className="block"><span className="label">Free trial (days)</span><input id="pf-trial" type="number" min={0} max={365} className="input" value={f.trialDays} onChange={(e) => set("trialDays", e.target.value)} /></label>
          ) : <span className="hidden sm:block" />}
          <label className="block"><span className="label">Phone</span><input id="pf-phone" className="input" value={f.phone} onChange={(e) => set("phone", e.target.value)} /></label>
          <label className="block"><span className="label">Address</span><input id="pf-address" className="input" value={f.address} onChange={(e) => set("address", e.target.value)} /></label>
          <h3 className="pt-2 font-semibold sm:col-span-2">Owner login</h3>
          <label className="block"><span className="label">Owner name</span><input id="pf-owner-name" className="input" required value={f.ownerName} onChange={(e) => set("ownerName", e.target.value)} /></label>
          <label className="block"><span className="label">Owner email</span><input id="pf-owner-email" type="email" className="input" required value={f.ownerEmail} onChange={(e) => set("ownerEmail", e.target.value)} /></label>
          <label className="block">
            <span className="label">Password</span>
            <div className="flex gap-2">
              <input id="pf-owner-password" className="input font-mono" required minLength={8} value={f.ownerPassword} onChange={(e) => set("ownerPassword", e.target.value)} />
              <button type="button" className="btn-ghost" onClick={() => set("ownerPassword", password())}>New</button>
            </div>
          </label>
          {err && <p className="rounded-lg bg-red-50 px-3 py-2 text-sm text-red-700 sm:col-span-2" role="alert">{err}</p>}
          <div className="flex gap-2 sm:col-span-2">
            <button className="btn" disabled={busy}>{busy ? "Creating…" : "Create restaurant"}</button>
            <button type="button" className="btn-ghost" onClick={() => setForm(null)}>Cancel</button>
          </div>
          <p className="text-xs text-muted sm:col-span-2">Creates the restaurant with a Main branch, its settings and the owner&apos;s login. The owner then adds the menu, staff and delivery areas.</p>
        </form>
      )}

      <section className="card overflow-x-auto p-0">
        <table className="w-full text-sm" data-testid="platform-list">
          <thead className="text-left text-muted">
            <tr className="border-b border-line">
              <th className="p-3 font-medium">Restaurant</th>
              <th className="p-3 font-medium">Status</th>
              <th className="p-3 font-medium">Plan</th>
              <th className="p-3 font-medium">Owner</th>
              <th className="p-3 text-right font-medium">Staff</th>
              <th className="p-3 text-right font-medium" title="Orders this month / plan limit">This month</th>
              <th className="p-3 text-right font-medium">Orders 30d</th>
              <th className="p-3 text-right font-medium">Sales 30d</th>
              <th className="p-3 font-medium">Last order</th>
              <th className="p-3" />
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => (
              <tr key={r.id} className="border-b border-line last:border-0" data-testid="platform-row">
                <td className="p-3">
                  <div className="font-semibold">{r.name} {r.is_default && <span className="ms-1 rounded bg-cream px-1.5 text-xs text-muted">original</span>}</div>
                  <div className="text-xs text-muted">{r.slug} · {r.url}</div>
                </td>
                <td className="p-3">
                  <select aria-label={`Status of ${r.name}`} disabled={!can.restaurants} className={`rounded-full px-2 py-1 text-xs font-semibold ${TONE[r.status]}`} value={r.status}
                    onChange={(e) => { if (e.target.value !== "suspended" || confirm(`Suspend ${r.name}? Their customers can't order until you set them back to active.`)) setStatus(r.id, e.target.value); }}>
                    {STATUSES.map((s) => <option key={s} value={s}>{s}</option>)}
                  </select>
                </td>
                <td className="p-3">
                  <select aria-label={`Plan of ${r.name}`} disabled={!can.restaurants} className="input !min-h-0 !py-1 text-xs" value={r.plan_id ?? ""}
                    onChange={(e) => patch(r.id, { plan_id: e.target.value })}>
                    {!r.plan_id && <option value="">— (everything)</option>}
                    {plans.map((p) => <option key={p.id} value={p.id}>{p.name}{p.active ? "" : " (old)"}</option>)}
                  </select>
                  <label className="mt-1 flex items-center gap-1 text-xs text-muted" title="Empty = not billed">Paid until
                    <input type="date" aria-label={`Paid until of ${r.name}`} disabled={!can.restaurants} className="rounded border border-line px-1" value={day(r.paid_until)}
                      onChange={(e) => patch(r.id, { paid_until: e.target.value || null })} />
                  </label>
                  <div className="mt-1 flex flex-wrap items-center gap-1 text-xs text-muted" data-testid="ai-cell">
                    <span>AI</span>
                    <select aria-label={`AI for ${r.name}`} disabled={!can.restaurants} className="rounded border border-line px-1" value={r.ai_access}
                      onChange={(e) => patch(r.id, { ai_access: e.target.value as RestaurantRow["ai_access"] })}>
                      <option value="plan">as plan</option><option value="on">on</option><option value="off">off</option>
                    </select>
                    <span title="AI requests this month">{r.ai_month}/{r.ai_limit ?? plans.find((p) => p.id === r.plan_id)?.max_ai_month ?? "∞"}</span>
                    <input type="number" min={0} aria-label={`AI limit for ${r.name}`} disabled={!can.restaurants} placeholder="plan limit" className="w-20 rounded border border-line px-1"
                      defaultValue={r.ai_limit ?? ""} onBlur={(e) => { const v = e.target.value; if (v !== String(r.ai_limit ?? "")) patch(r.id, { ai_limit: v === "" ? null : Number(v) }); }} />
                  </div>
                  {r.status === "trial" && (
                    <label className="mt-1 flex items-center gap-1 text-xs text-muted">Trial ends
                      <input type="date" aria-label={`Trial end of ${r.name}`} disabled={!can.restaurants} className="rounded border border-line px-1" value={day(r.trial_ends_at)}
                        onChange={(e) => patch(r.id, { trial_ends_at: e.target.value || null })} />
                    </label>
                  )}
                </td>
                <td className="p-3">{r.owner || "—"}</td>
                <td className="p-3 text-right"><Use used={r.usage?.staff ?? r.staff} max={plans.find((p) => p.id === r.plan_id)?.max_staff ?? null} /></td>
                <td className="p-3 text-right" data-testid="row-month"><Use used={r.usage?.orders_month ?? 0} max={plans.find((p) => p.id === r.plan_id)?.max_orders_month ?? null} /></td>
                <td className="p-3 text-right">{fmt(r.orders30)}</td>
                <td className="p-3 text-right">{r.currency} {fmt(r.sales30)}</td>
                <td className="p-3">{ago(r.lastOrder)}</td>
                <td className="p-3 text-right">
                  {can.support && <button className="whitespace-nowrap text-brand underline" aria-label={`Log in to ${r.name}`}
                    onClick={() => { setHelpFor(r); setReason(""); setHelpErr(""); window.scrollTo({ top: 0 }); }}>Log in</button>}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </section>
      </>}
      <p className="text-xs text-muted">Status changes reach the restaurant&apos;s web address within a minute. Suspended or cancelled restaurants can&apos;t take customer orders; their data is never deleted.</p>
    </div>
  );
}
