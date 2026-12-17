/**
 * The platform portal's own web address (PLATFORM_HOST, e.g. admin.itechouse.com). Edge-safe (used by middleware).
 * When set, the portal and its login only open there, and restaurant addresses never show it — so a platform
 * session (its cookie belongs to that address) and restaurant sessions are always separate.
 * When empty (one-address installs, development), the portal opens at /platform on any address, as before.
 */
/**
 * What this deployment serves (APP_ROLE): "all" (default — restaurants and the portal), "platform" (only the portal,
 * on any of its addresses — its own Vercel project) or "restaurants" (never the portal).
 * One code base, deployed twice with different APP_ROLE: two apps whose sessions, domains and settings never mix.
 */
export type AppRole = "all" | "platform" | "restaurants";
export function appRole(): AppRole {
  const r = (process.env.APP_ROLE || "").toLowerCase();
  return r === "platform" || r === "restaurants" ? r : "all";
}

export const platformHost = () => (process.env.PLATFORM_HOST || "").toLowerCase().split(":")[0].trim();

export const hostOf = (h: string | null | undefined) => (h || "").toLowerCase().split(":")[0];

export const isPlatformHost = (host: string | null | undefined) =>
  appRole() === "platform" || (appRole() === "all" && !!platformHost() && hostOf(host) === platformHost());

/** The portal has an address of its own (a platform-only app, or PLATFORM_HOST): support logins hand off by link. */
export const separatePortal = () => appRole() !== "all" || !!platformHost();

/** Request's protocol and port, e.g. { proto: "https", port: "" } (behind proxies too). */
export function requestBase(headers: Headers, url: string) {
  const host = headers.get("x-forwarded-host") || headers.get("host") || new URL(url).host;
  const proto = headers.get("x-forwarded-proto")?.split(",")[0] || new URL(url).protocol.replace(":", "");
  const port = host.includes(":") ? host.split(":")[1] : "";
  return { host, proto, port };
}

/** Full address of a path on the platform portal (same protocol and port as this request). */
export function platformUrl(headers: Headers, url: string, path: string) {
  const b = requestBase(headers, url);
  const host = appRole() !== "platform" && platformHost() ? `${platformHost()}${b.port ? `:${b.port}` : ""}` : b.host;
  return `${b.proto}://${host}${path}`;
}
