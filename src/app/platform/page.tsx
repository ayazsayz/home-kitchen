import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";
import PlatformHome from "@/components/platform/PlatformHome";
import { COUNTRIES, currentPlatformAdmin, listPlans, listRestaurants, platformUsage } from "@/lib/platform";
import { listAnnouncements } from "@/lib/announcements";
import { billingCardAvailable, listInvoices } from "@/lib/billing";
import { supabaseAdmin, supabaseServer } from "@/lib/supabase-server";
import { endIfExpired, listAudit } from "@/lib/support";
import { separatePortal } from "@/lib/platform-host";
import { permsOf } from "@/lib/platform-roles";
import { listTeam } from "@/lib/platform-team";
import { mfaEnabled } from "@/lib/platform-mfa";
import { aiConfigured } from "@/lib/ai";
import SignOutButton from "@/components/platform/SignOutButton";

export const metadata: Metadata = { title: "Platform" };
export const dynamic = "force-dynamic";

export default async function PlatformPage({ searchParams }: { searchParams: Promise<{ support?: string }> }) {
  const admin = await currentPlatformAdmin();
  if (!admin) {
    const { data } = await (await supabaseServer()).auth.getUser();
    if (!data.user) redirect("/platform/login");
    return (
      <div className="mx-auto mt-24 max-w-md space-y-3 px-4 text-center" data-testid="platform-no-access">
        <h1 className="text-2xl font-bold">No access</h1>
        <p className="text-muted">This page is for the people who run the platform. You&apos;re signed in as {data.user.email}.</p>
        <SignOutButton to="/platform/login" />
        {!separatePortal() && <Link href="/admin" className="btn-ghost ms-2 inline-block">Go to your restaurant</Link>}
      </div>
    );
  }
  const ended = await endIfExpired(admin);
  const expired = ended || (await searchParams).support === "expired";
  const { data: row } = ended ? { data: null } : await supabaseAdmin().from("staff").select("restaurant_id, support_until").eq("user_id", admin.userId).not("support_until", "is", null).maybeSingle();
  const sup = row && Date.parse(row.support_until) > Date.now() ? row : null;
  const domain = (process.env.PLATFORM_DOMAIN || "").split(",")[0]?.trim() || "";
  const [rows, plans, audit, announcements, invoices] = await Promise.all([listRestaurants(), listPlans(), listAudit(), listAnnouncements(), listInvoices()]);
  const usage = await platformUsage(rows, plans);
  return <PlatformHome email={admin.email} rows={rows} plans={plans} usage={usage} announcements={announcements} invoices={invoices} billingCard={billingCardAvailable()} role={admin.role} can={permsOf(admin.role)} team={permsOf(admin.role).team ? await listTeam() : []} meId={admin.userId} mfaOn={await mfaEnabled(admin.userId)} aiReady={aiConfigured()} domain={domain} audit={audit} support={sup ? { restaurantId: sup.restaurant_id, until: sup.support_until } : null} expired={expired} countries={Object.entries(COUNTRIES).map(([code, c]) => ({ code, label: c.label }))} />;
}
