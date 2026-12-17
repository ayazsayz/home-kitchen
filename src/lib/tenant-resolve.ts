/**
 * Which restaurant a web address belongs to. Used by middleware (edge-safe: plain fetch, no server-only imports).
 *  - <slug>.<PLATFORM_DOMAIN>  e.g. burgerrack.itechouse.com  (PLATFORM_DOMAIN can list several, comma-separated)
 *  - a custom domain saved in restaurant_domains            e.g. order.burgerrack.pk
 *  - anything else (today's address, localhost)            → the default restaurant
 */
export type Resolved = { id: string; slug: string; status: string } | null;

/** How long an address → restaurant answer is remembered (TENANT_CACHE_SECONDS, default 60). */
const TTL = Number(process.env.TENANT_CACHE_SECONDS ?? 60) * 1000;
const cache = new Map<string, { at: number; value: Resolved }>();
const url = () => process.env.SUPABASE_INTERNAL_URL || process.env.NEXT_PUBLIC_SUPABASE_URL!;

async function rest<T>(path: string): Promise<T[]> {
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY!;
  const r = await fetch(`${url()}/rest/v1/${path}`, { headers: { apikey: key, authorization: `Bearer ${key}` }, cache: "no-store" });
  if (!r.ok) throw new Error(`restaurant lookup failed (${r.status})`);
  return r.json();
}

/** "pizza" from "pizza.itechouse.com"; null when the host isn't a platform sub-domain. */
export function slugFromHost(host: string, platformDomains = process.env.PLATFORM_DOMAIN || ""): string | null {
  const h = host.toLowerCase().split(":")[0];
  for (const d of platformDomains.split(",").map((x) => x.trim().toLowerCase()).filter(Boolean)) {
    if (h.endsWith("." + d)) {
      const sub = h.slice(0, -d.length - 1);
      if (sub && !sub.includes(".") && sub !== "www") return sub;
    }
  }
  return null;
}

const COLS = "select=id,slug,status";

/** The restaurant for this host (null = no such restaurant). Cached for a minute. */
export async function resolveHost(host: string): Promise<Resolved> {
  const h = host.toLowerCase().split(":")[0];
  const hit = cache.get(h);
  if (hit && Date.now() - hit.at < TTL) return hit.value;
  let value: Resolved;
  const slug = slugFromHost(h);
  if (slug) {
    value = (await rest<NonNullable<Resolved>>(`restaurants?${COLS}&slug=ilike.${encodeURIComponent(slug)}`))[0] ?? null;
  } else {
    const dom = await rest<{ restaurant_id: string }>(`restaurant_domains?select=restaurant_id&domain=eq.${encodeURIComponent(h)}`);
    value = dom[0]
      ? (await rest<NonNullable<Resolved>>(`restaurants?${COLS}&id=eq.${dom[0].restaurant_id}`))[0] ?? null
      : (await rest<NonNullable<Resolved>>(`restaurants?${COLS}&is_default=is.true`))[0] ?? null;
  }
  cache.set(h, { at: Date.now(), value });
  return value;
}

/** Request header the middleware sets (and strips from incoming requests, so it can't be faked). */
export const RESTAURANT_HEADER = "x-restaurant-id";

/** Request header the middleware sets to "staff" on staff pages and APIs (also stripped from incoming requests). */
export const AREA_HEADER = "x-hk-area";
