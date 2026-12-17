"use client";
import { supabaseBrowser } from "@/lib/supabase";

export default function SignOutButton({ to }: { to: string }) {
  return <button className="btn-ghost" onClick={async () => { await supabaseBrowser().auth.signOut(); window.location.href = to; }}>Sign out</button>;
}
