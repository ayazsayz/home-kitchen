"use client";
import { useEffect, useState } from "react";
import { supabaseBrowser } from "@/lib/supabase";
import MfaSetup from "@/components/platform/MfaSetup";

type Step = "password" | "code" | "enroll";

/** The platform portal's own sign-in: password, then (when on) the authenticator code. Restaurant staff can't sign in here. */
export default function PlatformLogin() {
  const [step, setStep] = useState<Step>("password");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [code, setCode] = useState("");
  const [error, setError] = useState("");
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (new URLSearchParams(window.location.search).get("expired")) setNote("Your platform session ended. Please sign in again.");
  }, []);

  const enter = () => (window.location.href = "/platform");

  async function openSession(withCode?: string) {
    const r = await fetch("/api/platform/session", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ code: withCode }) });
    const x = await r.json().catch(() => ({}));
    if (r.ok) return enter();
    if (x.mfa === "enroll") return setStep("enroll");
    setError(x.error || "Could not sign in");
  }

  async function submitPassword(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError("");
    const sb = supabaseBrowser();
    const { error } = await sb.auth.signInWithPassword({ email, password });
    if (error) {
      setBusy(false);
      return setError(error.message);
    }
    const me = await fetch("/api/platform/me").then((r) => r.json()).catch(() => ({}));
    if (!me.platform) {
      await sb.auth.signOut();
      setBusy(false);
      return setError("This login isn't a platform user. Restaurant staff sign in at their restaurant's address.");
    }
    setBusy(false);
    if (me.mfa === "verify") return setStep("code");
    if (me.mfa === "enroll") return setStep("enroll");
    await openSession();
  }

  async function submitCode(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError("");
    await openSession(code.replace(/\s/g, ""));
    setBusy(false);
  }

  return (
    <div className="mx-auto mt-24 max-w-sm space-y-4 px-4" data-testid="platform-login" data-step={step}>
      <h1 className="text-2xl font-bold">Platform sign-in</h1>
      {note && <p className="rounded-lg bg-amber-50 px-3 py-2 text-sm text-amber-900" data-testid="expired-note">{note}</p>}
      {step === "password" && (
        <form onSubmit={submitPassword} className="space-y-4">
          <p className="text-sm text-muted">For the team that runs the platform.</p>
          <input className="input" type="email" placeholder="Email" required value={email} onChange={(e) => setEmail(e.target.value)} />
          <input className="input" type="password" placeholder="Password" required value={password} onChange={(e) => setPassword(e.target.value)} />
          {error && <p className="text-sm text-red-700" role="alert">{error}</p>}
          <button className="btn w-full" disabled={busy}>{busy ? "Signing in…" : "Sign in"}</button>
        </form>
      )}
      {step === "code" && (
        <form onSubmit={submitCode} className="space-y-4">
          <p className="text-sm text-muted">Type the 6-digit code from your authenticator app.</p>
          <input className="input text-center font-mono text-lg tracking-widest" inputMode="numeric" autoComplete="one-time-code" maxLength={7} required autoFocus aria-label="Code from the app" placeholder="123 456" value={code} onChange={(e) => setCode(e.target.value)} />
          {error && <p className="text-sm text-red-700" role="alert">{error}</p>}
          <button className="btn w-full" disabled={busy}>{busy ? "Checking…" : "Continue"}</button>
          <p className="text-xs text-muted">Lost your phone? Ask a super admin to reset your two-step sign-in.</p>
        </form>
      )}
      {step === "enroll" && (
        <>
          <p className="rounded-lg bg-sky-50 px-3 py-2 text-sm text-sky-900">The platform needs two-step sign-in. Set it up once — it takes a minute.</p>
          <MfaSetup onDone={enter} />
        </>
      )}
    </div>
  );
}
