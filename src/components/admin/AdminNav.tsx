"use client";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { supabaseBrowser } from "@/lib/supabase";
import { NAV, ROLES, type Role } from "@/lib/roles";
import { featureForPath, hasFeature } from "@/lib/plans";

type BranchOpt = { id: string; name: string };

/** Pick the branch to work in (only shown when the restaurant has more than one branch). */
function BranchSwitcher({ branches, branch, canSeeAll }: { branches: BranchOpt[]; branch: string | null; canSeeAll: boolean }) {
  if (branches.length < 2) return null;
  return (
    <select aria-label="Branch" className="mr-2 shrink-0 rounded-lg border border-line bg-paper px-2 py-1 text-sm font-semibold" value={branch ?? "all"}
      onChange={(e) => {
        document.cookie = `hk_staff_branch=${e.target.value}; path=/; max-age=31536000; samesite=lax`;
        window.location.reload();
      }}>
      {canSeeAll && <option value="all">All branches</option>}
      {branches.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}
    </select>
  );
}

export default function AdminNav({ role, name, branches = [], branch = null, canSeeAll = false, features = null, ai = true }: { role: Role; name: string; branches?: BranchOpt[]; branch?: string | null; canSeeAll?: boolean; features?: string[] | null; ai?: boolean }) {
  const links = NAV.filter((n) => n.roles.includes(role) && (ai || n.href !== "/admin/ask")); // Ask AI only once the platform has AI set up
  const path = usePathname();
  async function logout() {
    await supabaseBrowser().auth.signOut();
    // Forget staff screens kept for offline use (orders waiting to upload stay, so nothing is lost).
    try {
      localStorage.removeItem("hk_board_v1");
      await caches.delete("hk-admin-pages-v1");
    } catch {}
    window.location.href = "/admin/login";
  }
  return (
    <nav className="no-print sticky top-0 z-20 border-b border-line bg-paper">
      <div className="mx-auto flex max-w-6xl items-center gap-1 overflow-x-auto px-4 py-2">
        <span className="mr-3 shrink-0 font-bold text-brand">Kitchen</span>
        <BranchSwitcher branches={branches} branch={branch} canSeeAll={canSeeAll} />
        {links.map((l) => {
          const need = featureForPath(l.href);
          const locked = !!need && !hasFeature(features, need); // not in the plan: opens the Plan page
          return (
            <Link
              key={l.href}
              href={locked ? `/admin/plan?need=${need}` : l.href}
              title={locked ? "Not in your plan" : undefined}
              className={`shrink-0 whitespace-nowrap rounded-lg px-2.5 py-1.5 text-sm font-medium ${
                path === l.href ? "bg-brand/10 text-brand-dark" : locked ? "text-muted/60" : "text-muted hover:text-ink"
              }`}
            >
              {l.label}{locked && " 🔒"}
            </Link>
          );
        })}
        <span className="flex-1" />
        <span className="hidden whitespace-nowrap px-2 text-xs text-muted 2xl:inline" title="Signed in as">
          {name} · {ROLES.find((r) => r.role === role)?.label}
        </span>
        <Link href="/" target="_blank" className="shrink-0 whitespace-nowrap px-2.5 py-1.5 text-sm text-muted">Shop ↗</Link>
        <button onClick={logout} className="shrink-0 whitespace-nowrap px-2.5 py-1.5 text-sm text-muted" title={`Signed in as ${name}`}>Log out</button>
      </div>
    </nav>
  );
}
