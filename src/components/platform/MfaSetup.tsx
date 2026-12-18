"use client";
import { useEffect, useState } from "react";

/** Set up an authenticator app (Google Authenticator, Microsoft Authenticator, 1Password…): scan, then type a code. */
export default function MfaSetup({ onDone, onCancel }: { onDone: () => void; onCancel?: () => void }) {
  const [qr, setQr] = useState<{ qr: string; secret: string } | null>(null);
  const [code, setCode] = useState("");
  const [err, setErr] = useState("");
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    fetch("/api/platform/mfa/enroll", { method: "POST" }).then(async (r) => {
      const x = await r.json().catch(() => ({}));
      if (r.ok) setQr(x);
      else setErr(x.error || "Could not start");
    });
  }, []);

  async function confirm(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setErr("");
    const r = await fetch("/api/platform/mfa/confirm", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ code }) });
    const x = await r.json().catch(() => ({}));
    setBusy(false);
    if (!r.ok) return setErr(x.error || "That code isn't right");
    onDone();
  }

  return (
    <form onSubmit={confirm} className="space-y-3" data-testid="mfa-setup">
      <h2 className="text-lg font-bold">Set up two-step sign-in</h2>
      <ol className="list-decimal space-y-1 ps-5 text-sm text-muted">
        <li>Open an authenticator app on your phone (Google Authenticator, Microsoft Authenticator, 1Password…).</li>
        <li>Scan this code, or type the key by hand.</li>
        <li>Type the 6-digit code the app shows.</li>
      </ol>
      {qr ? (
        <div className="flex flex-col items-center gap-2">
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img src={qr.qr} alt="QR code for your authenticator app" width={220} height={220} />
          <code className="select-all break-all rounded bg-paper px-2 py-1 text-sm" data-testid="mfa-secret" data-secret={qr.secret}>{qr.secret.replace(/(.{4})/g, "$1 ").trim()}</code>
        </div>
      ) : !err && <p className="text-sm text-muted">Getting your code…</p>}
      <input className="input text-center font-mono text-lg tracking-widest" inputMode="numeric" autoComplete="one-time-code" maxLength={7} placeholder="123 456" required aria-label="Code from the app" value={code} onChange={(e) => setCode(e.target.value)} />
      {err && <p className="text-sm text-red-700" role="alert">{err}</p>}
      <div className="flex gap-2">
        <button className="btn flex-1" disabled={busy || !qr}>{busy ? "Checking…" : "Turn on"}</button>
        {onCancel && <button type="button" className="btn-ghost" onClick={onCancel}>Cancel</button>}
      </div>
    </form>
  );
}
