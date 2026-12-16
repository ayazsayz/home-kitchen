import type { Metadata } from "next";
import AdminNav from "@/components/admin/AdminNav";
import OfflineBar from "@/components/admin/OfflineBar";
import RestaurantMark from "@/components/admin/RestaurantMark";
import { features } from "@/lib/mode";
import { currentStaff } from "@/lib/require-staff";
import { staffBranch } from "@/lib/branch";

export const metadata: Metadata = {
  title: "Kitchen",
  manifest: "/kitchen.webmanifest",
  appleWebApp: { capable: true, title: "Kitchen", statusBarStyle: "default" },
};

export const dynamic = "force-dynamic";

export default async function AdminLayout({ children }: { children: React.ReactNode }) {
  const me = await currentStaff();
  const sb = me ? await staffBranch(me) : null;
  return (
    <div className="min-h-dvh">
      <RestaurantMark rid={me?.restaurantId ?? ""} branch={sb?.branch?.id ?? null} />
      <OfflineBar role={me?.role ?? "cook"} local={features().localServer} />
      <AdminNav role={me?.role ?? "cook"} name={me?.name ?? ""}
        branches={(sb?.allowed ?? []).map((b) => ({ id: b.id, name: b.name }))} branch={sb?.branch?.id ?? null} canSeeAll={sb?.canSeeAll ?? false} />
      <div className="mx-auto max-w-6xl px-4 py-6">{children}</div>
    </div>
  );
}
