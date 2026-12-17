"use client";
import { useState } from "react";
import { supabaseBrowser } from "@/lib/supabase";

/** The platform portal's own sign-in. Restaurant staff can't sign in here. */
export default function PlatformLogin() {
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  async function submit(e: React.FormEvent) {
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
    window.location.href = "/platform";
  }

  return (
    <form onSubmit={submit} className="mx-auto mt-24 max-w-sm space-y-4 px-4" data-testid="platform-login">
      <h1 className="text-2xl font-bold">Platform sign-in</h1>
      <p className="text-sm text-muted">For the team that runs the platform.</p>
      <input className="input" type="email" placeholder="Email" required value={email} onChange={(e) => setEmail(e.target.value)} />
      <input className="input" type="password" placeholder="Password" required value={password} onChange={(e) => setPassword(e.target.value)} />
      {error && <p className="text-sm text-red-700" role="alert">{error}</p>}
      <button className="btn w-full" disabled={busy}>{busy ? "Signing in…" : "Sign in"}</button>
    </form>
  );
}
