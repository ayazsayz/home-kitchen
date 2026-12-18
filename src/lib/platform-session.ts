/**
 * The platform portal's own session (edge-safe: used by middleware). Signing in with a password is not enough:
 * the portal also needs the "hk_platform" cookie, signed by the server, issued after the password (and the
 * authenticator code, when two-step sign-in is on). It ends after PLATFORM_SESSION_HOURS (default 12) or
 * PLATFORM_IDLE_MINUTES (default 60) without activity — then the password (and code) are asked again.
 * PLATFORM_ALLOWED_IPS (optional) limits the portal to listed addresses (exact IPs or IPv4 ranges like 10.0.0.0/8).
 */
export const SESSION_COOKIE = "hk_platform";
export const sessionHours = () => Number(process.env.PLATFORM_SESSION_HOURS || 12);
export const idleMinutes = () => Number(process.env.PLATFORM_IDLE_MINUTES || 60);
export const mfaRequired = () => process.env.PLATFORM_REQUIRE_MFA !== "false";

export type PlatformSession = { u: string; iat: number; exp: number; seen: number; mfa: boolean };

const enc = new TextEncoder();
const b64url = (b: ArrayBuffer | Uint8Array) => btoa(String.fromCharCode(...new Uint8Array(b))).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
const fromB64url = (s: string) => Uint8Array.from(atob(s.replace(/-/g, "+").replace(/_/g, "/")), (c) => c.charCodeAt(0));

async function key() {
  const secret = process.env.PLATFORM_SECRET || process.env.SUPABASE_SERVICE_ROLE_KEY || "";
  if (!secret) throw new Error("PLATFORM_SECRET is not set");
  return crypto.subtle.importKey("raw", enc.encode(`platform-session:${secret}`), { name: "HMAC", hash: "SHA-256" }, false, ["sign", "verify"]);
}

export async function signSession(s: PlatformSession) {
  const body = b64url(enc.encode(JSON.stringify(s)));
  const sig = await crypto.subtle.sign("HMAC", await key(), enc.encode(body));
  return `${body}.${b64url(sig)}`;
}

/** The session in the cookie if it's genuine, for this user, and not over its time; else null. */
export async function readSession(value: string | undefined, userId: string, now = Date.now()): Promise<PlatformSession | null> {
  if (!value || !value.includes(".")) return null;
  const [body, sig] = value.split(".");
  try {
    const ok = await crypto.subtle.verify("HMAC", await key(), fromB64url(sig), enc.encode(body));
    if (!ok) return null;
    const s = JSON.parse(new TextDecoder().decode(fromB64url(body))) as PlatformSession;
    if (s.u !== userId || now >= s.exp || now - s.seen > idleMinutes() * 60000) return null;
    return s;
  } catch {
    return null;
  }
}

export const newSession = (userId: string, mfa: boolean, now = Date.now()): PlatformSession => ({ u: userId, iat: now, exp: now + sessionHours() * 3600000, seen: now, mfa });

export const cookieOptions = (secure: boolean, s: PlatformSession) => ({
  httpOnly: true, sameSite: "lax" as const, secure, path: "/", expires: new Date(s.exp),
});

/** The visitor's address, as the hosting (Vercel) reports it. */
export function clientIp(h: Headers): string {
  return (h.get("x-real-ip") || h.get("x-forwarded-for")?.split(",")[0] || "").trim();
}

function inRange(ip: string, rule: string) {
  if (!rule.includes("/")) return ip === rule;
  const [base, bitsS] = rule.split("/");
  const bits = Number(bitsS);
  const n = (x: string) => x.split(".").reduce((a, p) => (a << 8) + (Number(p) & 255), 0) >>> 0;
  if (!/^\d+\.\d+\.\d+\.\d+$/.test(ip) || !/^\d+\.\d+\.\d+\.\d+$/.test(base) || !(bits >= 0 && bits <= 32)) return false;
  const mask = bits === 0 ? 0 : (~0 << (32 - bits)) >>> 0;
  return (n(ip) & mask) === (n(base) & mask);
}

/** True when PLATFORM_ALLOWED_IPS is empty or the address is on it. */
export function ipAllowed(ip: string) {
  const rules = (process.env.PLATFORM_ALLOWED_IPS || "").split(",").map((x) => x.trim()).filter(Boolean);
  return !rules.length || rules.some((r) => inRange(ip, r));
}

/** Platform paths that work before the portal session exists (signing in and setting up the code). */
export const OPEN_PLATFORM_PATHS = ["/platform/login", "/api/platform/me", "/api/platform/session", "/api/platform/mfa/enroll", "/api/platform/mfa/confirm"];
