import { NextResponse, type NextRequest } from "next/server";
import { createServerClient } from "@supabase/ssr";
import { canOpen, homeFor, isRole } from "@/lib/roles";
import { AREA_HEADER, RESTAURANT_HEADER, resolveHost } from "@/lib/tenant-resolve";
import { effectiveFeatures, featureForPath, hasFeature } from "@/lib/plans";
import { appRole, isPlatformHost, platformHost, platformUrl } from "@/lib/platform-host";
import { OPEN_PLATFORM_PATHS, SESSION_COOKIE, clientIp, cookieOptions, ipAllowed, readSession, signSession } from "@/lib/platform-session";

/**
 * Every request: works out which restaurant it is for and passes it on in a header the server trusts.
 *  - /admin and /api/admin: the signed-in staff member's restaurant (also: session refresh, login and role checks)
 *  - /platform and /api/platform: no restaurant (the platform portal); session refresh only
 *  - everything else: the restaurant of the web address (sub-domain, custom domain, or the default restaurant)
 * With PLATFORM_HOST set, the portal only opens on that address and that address shows nothing else.
 */
export async function middleware(req: NextRequest) {
  const path = req.nextUrl.pathname;
  const platformArea = path.startsWith("/platform") || path.startsWith("/api/platform");
  const staffArea = platformArea || path.startsWith("/admin") || path.startsWith("/api/admin");
  const host = req.headers.get("x-forwarded-host") || req.headers.get("host") || "";
  const notFound = () => new NextResponse("Not found.", { status: 404, headers: { "content-type": "text/plain; charset=utf-8" } });
  const app = appRole();
  if (platformHost() || app !== "all") {
    const onPlatform = isPlatformHost(host);
    // the platform: only the portal, its payment webhooks and its billing job
    const platformExtras = path.startsWith("/api/billing/") || path === "/api/cron/billing";
    const allowedExtra = platformExtras || (app === "all" && path.startsWith("/api/cron/"));
    if (onPlatform && !platformArea && !allowedExtra) {
      if (path.startsWith("/api/")) return notFound();
      return NextResponse.redirect(platformUrl(req.headers, req.url, "/platform"));
    }
    if (onPlatform && allowedExtra) {
      // webhooks and jobs aren't for one restaurant: pass through without looking one up for this address
      const h = new Headers(req.headers);
      h.delete(RESTAURANT_HEADER);
      h.delete(AREA_HEADER);
      return NextResponse.next({ request: { headers: h } });
    }
    if (!onPlatform) {
      // restaurant addresses never show the portal (pages go to the portal's own address when there is one)
      if (platformArea) {
        if (!path.startsWith("/api/") && platformHost() && app === "restaurants") return NextResponse.redirect(platformUrl(req.headers, req.url, path + req.nextUrl.search));
        return notFound();
      }
      // a restaurants-only app leaves billing to the platform app
      if (app === "restaurants" && (path === "/api/cron/billing" || path.startsWith("/api/billing/"))) return notFound();
    }
  }
  const pending: { name: string; value: string; options?: Parameters<NextResponse["cookies"]["set"]>[2] }[] = [];

  const respond = (rid: string | null, res?: NextResponse) => {
    if (!res) {
      const h = new Headers(req.headers);
      h.delete(RESTAURANT_HEADER); // never trust these from the browser
      h.delete(AREA_HEADER);
      if (rid) h.set(RESTAURANT_HEADER, rid);
      if (staffArea && !platformArea) h.set(AREA_HEADER, "staff");
      res = NextResponse.next({ request: { headers: h } });
    }
    pending.forEach(({ name, value, options }) => res!.cookies.set(name, value, options));
    return res;
  };

  if (!staffArea) {
    let r;
    try {
      r = await resolveHost(host);
    } catch {
      return new NextResponse("Service temporarily unavailable — please try again in a moment.", { status: 503 });
    }
    if (!r) return new NextResponse("Restaurant not found.", { status: 404, headers: { "content-type": "text/plain; charset=utf-8" } });
    if ((r.status === "suspended" || r.status === "cancelled") && !path.startsWith("/api/")) {
      return new NextResponse("This restaurant isn't taking orders online right now.", { status: 503, headers: { "content-type": "text/plain; charset=utf-8" } });
    }
    return respond(r.id);
  }

  const supabase = createServerClient(
    process.env.SUPABASE_INTERNAL_URL || process.env.NEXT_PUBLIC_SUPABASE_URL!,
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!,
    {
      ...(process.env.NEXT_PUBLIC_AUTH_COOKIE ? { cookieOptions: { name: process.env.NEXT_PUBLIC_AUTH_COOKIE } } : {}),
      cookies: {
        getAll: () => req.cookies.getAll(),
        setAll: (list) => {
          list.forEach(({ name, value, options }) => {
            req.cookies.set(name, value);
            pending.push({ name, value, options });
          });
        },
      },
    },
  );

  const {
    data: { user },
  } = await supabase.auth.getUser();

  // Platform portal: not tied to a restaurant; pages and APIs check platform_admins themselves. On top of the
  // password it needs its own session cookie (two-step code, time limits) and, optionally, an allowed address.
  if (platformArea) {
    if (!ipAllowed(clientIp(req.headers))) return new NextResponse("The platform portal isn't available from this address.", { status: 403, headers: { "content-type": "text/plain; charset=utf-8" } });
    if (OPEN_PLATFORM_PATHS.includes(path)) return respond(null);
    const raw = req.cookies.get(SESSION_COOKIE)?.value;
    const session = user ? await readSession(raw, user.id) : null;
    if (!session) {
      if (path.startsWith("/api/")) return respond(null, NextResponse.json({ error: "Your platform session has ended — sign in again" }, { status: 401 }));
      const url = req.nextUrl.clone();
      url.pathname = "/platform/login";
      url.search = raw ? "?expired=1" : "";
      const res = NextResponse.redirect(url);
      if (raw) res.cookies.delete(SESSION_COOKIE);
      return respond(null, res);
    }
    const res = respond(null);
    // still active: move the idle clock on (at most once a minute)
    if (Date.now() - session.seen > 60000) {
      const next = { ...session, seen: Date.now() };
      res.cookies.set(SESSION_COOKIE, await signSession(next), cookieOptions(req.nextUrl.protocol === "https:" || (req.headers.get("x-forwarded-proto") || "").startsWith("https"), next));
    }
    return res;
  }

  // Signed in: the staff row says which restaurant they work for (own row is readable under RLS).
  const { data: staff } = user
    ? await supabase.from("staff").select("role, active, restaurant_id, support_until, restaurants(status, ai_access, plans(features))").eq("user_id", user.id).maybeSingle()
    : { data: null };
  const expired = !!staff?.support_until && Date.parse(staff.support_until as string) <= Date.now(); // support login ran out
  const role = staff?.active && !expired && isRole(staff.role) ? staff.role : null;
  const rid = role ? (staff!.restaurant_id as string) : null;

  // APIs check permissions themselves; they just need to know the restaurant.
  if (path.startsWith("/api/")) return respond(rid);

  const go = (to: string) => {
    const url = req.nextUrl.clone();
    url.pathname = to;
    url.search = "";
    return respond(null, NextResponse.redirect(url));
  };
  if (expired && !path.startsWith("/api/")) return respond(null, NextResponse.redirect(platformUrl(req.headers, req.url, "/platform?support=expired")));
  const isLogin = path === "/admin/login";
  if (!user) return isLogin ? respond(null) : go("/admin/login");
  if (!role) {
    // platform admins (no support login, or it ran out) belong in the portal
    const { data: isAdmin } = await supabase.rpc("is_platform_admin");
    if (isAdmin) return respond(null, NextResponse.redirect(platformUrl(req.headers, req.url, "/platform")));
    return path === "/admin/no-access" ? respond(null) : go("/admin/no-access");
  }
  if (isLogin || path === "/admin/no-access") return go(homeFor(role));
  if (!canOpen(role, path)) return go(homeFor(role));
  // paused for an unpaid invoice: staff screens are closed except the Plan page (support logins can still help)
  const rStatus = (staff as unknown as { restaurants?: { status?: string } | null }).restaurants?.status;
  if ((rStatus === "suspended" || rStatus === "cancelled") && !staff!.support_until && !path.startsWith("/admin/plan")) {
    if (role !== "owner" && role !== "manager") return path === "/admin/no-access" ? respond(rid) : go("/admin/no-access");
    const url = req.nextUrl.clone();
    url.pathname = "/admin/plan";
    url.search = "?paused=1";
    return respond(rid, NextResponse.redirect(url));
  }
  // pages the restaurant's plan doesn't include → the Plan page
  const rest = (staff as unknown as { restaurants?: { ai_access?: string; plans?: { features?: string[] } | null } | null }).restaurants;
  const feats = effectiveFeatures(rest?.plans?.features ?? null, rest?.ai_access);
  const need = featureForPath(path);
  if (need && feats && !hasFeature(feats, need)) {
    const url = req.nextUrl.clone();
    url.pathname = "/admin/plan";
    url.search = `?need=${need}`;
    return respond(null, NextResponse.redirect(url));
  }
  return respond(rid);
}

export const config = {
  // everything except Next's own files and static assets
  matcher: ["/((?!_next/static|_next/image|favicon.ico|.*\\.(?:png|jpg|jpeg|gif|svg|webp|ico|css|js|txt|xml)$).*)"],
};
