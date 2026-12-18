import "server-only";
import { cookies, headers } from "next/headers";
import QRCode from "qrcode";
import { supabaseAdmin } from "./supabase-server";
import { matchStep, newSecret, otpauthUrl, seal, unseal } from "./totp";
import { SESSION_COOKIE, cookieOptions, newSession, readSession, signSession } from "./platform-session";

/** Two-step sign-in for platform users (migration 030). */

export async function mfaEnabled(userId: string) {
  const { data } = await supabaseAdmin().from("platform_mfa").select("enabled_at").eq("user_id", userId).maybeSingle();
  return !!data?.enabled_at;
}

/** Starts setting up an authenticator app: a new secret (kept as "pending" until a code confirms it). */
export async function startEnroll(userId: string, email: string) {
  const secret = newSecret();
  const { error } = await supabaseAdmin().from("platform_mfa").upsert({ user_id: userId, pending: seal(secret) }, { onConflict: "user_id" });
  if (error) throw error;
  const url = otpauthUrl(secret, email, process.env.BILLING_COMPANY || "Restaurant platform");
  return { secret, otpauth: url, qr: await QRCode.toDataURL(url, { margin: 1, width: 220 }) };
}

/** Confirms the app with a code from it; from then on every sign-in needs a code. */
export async function confirmEnroll(userId: string, code: string) {
  const db = supabaseAdmin();
  const { data } = await db.from("platform_mfa").select("pending").eq("user_id", userId).maybeSingle();
  if (!data?.pending) return false;
  const secret = unseal(data.pending);
  const step = matchStep(secret, code);
  if (step === null) return false;
  await db.from("platform_mfa").update({ secret: data.pending, pending: null, enabled_at: new Date().toISOString(), last_step: step }).eq("user_id", userId);
  return true;
}

/** Checks a sign-in code; each code works once. */
export async function checkCode(userId: string, code: string) {
  const db = supabaseAdmin();
  const { data } = await db.from("platform_mfa").select("secret, last_step").eq("user_id", userId).maybeSingle();
  if (!data?.secret) return false;
  const step = matchStep(unseal(data.secret), code);
  if (step === null || step <= Number(data.last_step)) return false;
  const { data: won } = await db.from("platform_mfa").update({ last_step: step }).eq("user_id", userId).lt("last_step", step).select("user_id").maybeSingle();
  return !!won;
}

export async function resetMfa(userId: string) {
  await supabaseAdmin().from("platform_mfa").delete().eq("user_id", userId);
}

const secure = async () => ((await headers()).get("x-forwarded-proto") || "").startsWith("https") || process.env.NODE_ENV === "production" && !!process.env.VERCEL;

/** Gives the browser the portal session cookie. */
export async function issueSession(userId: string, mfa: boolean) {
  const s = newSession(userId, mfa);
  (await cookies()).set(SESSION_COOKIE, await signSession(s), cookieOptions(await secure(), s));
}

export async function endSession() {
  (await cookies()).delete(SESSION_COOKIE);
}

/** The current portal session (for actions that need it, like changing the authenticator app). */
export async function currentSession(userId: string) {
  return readSession((await cookies()).get(SESSION_COOKIE)?.value, userId);
}
