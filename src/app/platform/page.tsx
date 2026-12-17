import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";
import PlatformHome from "@/components/platform/PlatformHome";
import { COUNTRIES, currentPlatformAdmin, listPlans, listRestaurants } from "@/lib/platform";
import { supabaseServer } from "@/lib/supabase-server";

export const metadata: Metadata = { title: "Platform" };
export const dynamic = "force-dynamic";

export default async function PlatformPage() {
  const admin = await currentPlatformAdmin();
  if (!admin) {
    const { data } = await (await supabaseServer()).auth.getUser();
    if (!data.user) redirect("/admin/login?next=/platform");
    return (
      <div className="mx-auto mt-24 max-w-md space-y-3 px-4 text-center" data-testid="platform-no-access">
        <h1 className="text-2xl font-bold">No access</h1>
        <p className="text-muted">This page is for the people who run the platform. You&apos;re signed in as {data.user.email}.</p>
        <Link href="/admin" className="btn-ghost inline-block">Go to your restaurant</Link>
      </div>
    );
  }
  const domain = (process.env.PLATFORM_DOMAIN || "").split(",")[0]?.trim() || "";
  return <PlatformHome email={admin.email} rows={await listRestaurants()} plans={await listPlans()} domain={domain} countries={Object.entries(COUNTRIES).map(([code, c]) => ({ code, label: c.label }))} />;
}
