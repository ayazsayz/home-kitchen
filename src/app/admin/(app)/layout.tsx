import type { Metadata } from "next";
import AdminNav from "@/components/admin/AdminNav";
import OfflineBar from "@/components/admin/OfflineBar";
import RestaurantMark from "@/components/admin/RestaurantMark";
import { features } from "@/lib/mode";
import { currentStaff } from "@/lib/require-staff";
import { staffBranch } from "@/lib/branch";
import { planFeatures, restaurantPlan } from "@/lib/plan-server";
import { LIMITS } from "@/lib/plans";
import Link from "next/link";
import SupportBar from "@/components/admin/SupportBar";
import AnnouncementBar from "@/components/admin/AnnouncementBar";
import { announcementsFor } from "@/lib/announcements";
import { overdueFor } from "@/lib/billing";
import { aiConfigured } from "@/lib/ai";

export const metadata: Metadata = {
  title: "Kitchen",
  manifest: "/kitchen.webmanifest",
  appleWebApp: { capable: true, title: "Kitchen", statusBarStyle: "default" },
};

export const dynamic = "force-dynamic";

export default async function AdminLayout({ children }: { children: React.ReactNode }) {
  const me = await currentStaff();
  const sb = me ? await staffBranch(me) : null;
  const planFeats = me ? await planFeatures() : null;
  // owners and managers see a note when the plan's limits are close (80%) or reached
  const overdue = me && (me.role === "owner" || me.role === "manager") && !me.support ? await overdueFor(me.restaurantId) : null;
  let near: { label: string; full: boolean }[] = [];
  if (me && (me.role === "owner" || me.role === "manager")) {
    const rp = await restaurantPlan();
    if (rp.plan) near = LIMITS.flatMap((l) => {
      const max = rp.plan![l.plan] as number | null;
      const used = rp.usage[l.key] ?? 0;
      return max && used >= max * 0.8 ? [{ label: l.label.toLowerCase(), full: used >= max }] : [];
    });
  }
  return (
    <div className="min-h-dvh">
      <RestaurantMark rid={me?.restaurantId ?? ""} branch={sb?.branch?.id ?? null} features={planFeats} />
      <OfflineBar role={me?.role ?? "cook"} local={features().localServer} />
      <AdminNav role={me?.role ?? "cook"} name={me?.name ?? ""}
        branches={(sb?.allowed ?? []).map((b) => ({ id: b.id, name: b.name }))} branch={sb?.branch?.id ?? null} canSeeAll={sb?.canSeeAll ?? false} features={planFeats} ai={aiConfigured()} />
      {me?.support && <SupportBar until={me.support.until} />}
      {overdue && (
        <div className="no-print bg-red-600 px-4 py-2 text-center text-sm text-white" data-testid="overdue-bar">
          Payment overdue: invoice {overdue.number} was due {new Date(overdue.due_at).toLocaleDateString("en-GB", { day: "numeric", month: "short" })}. Online ordering will be paused on{" "}
          {new Date(overdue.pauseAt).toLocaleDateString("en-GB", { day: "numeric", month: "short" })}. <Link href="/admin/plan" className="font-semibold underline">Pay now</Link>
        </div>
      )}
      {near.length > 0 && (
        <div className={`no-print px-4 py-2 text-center text-sm ${near.some((n) => n.full) ? "bg-red-50 text-red-800" : "bg-amber-50 text-amber-900"}`} data-testid="plan-warning">
          {near.some((n) => n.full) ? "Plan limit reached" : "Close to your plan's limit"}: {near.map((n) => n.label).join(", ")}.{" "}
          <Link href="/admin/plan" className="underline">See your plan</Link>
        </div>
      )}
      {me && <AnnouncementBar items={await announcementsFor(me).catch((e) => { console.error("announcements", e); return []; })} />}
      <div className="mx-auto max-w-6xl px-4 py-6">{children}</div>
    </div>
  );
}
