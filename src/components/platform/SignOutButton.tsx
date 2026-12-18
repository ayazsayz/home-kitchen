"use client";
import { supabaseBrowser } from "@/lib/supabase";

export default function SignOutButton({ to }: { to: string }) {
  return <button className="btn-ghost" onClick={async () => { await fetch("/api/platform/session", { method: "DELETE" }).catch(() => {}); await supabaseBrowser().auth.signOut(); window.location.href = to; }}>Sign out</button>;
}
