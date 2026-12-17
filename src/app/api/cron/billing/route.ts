import { NextResponse } from "next/server";
import { runBilling } from "@/lib/billing";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

/** Daily billing job (vercel.json): issue invoices, mark overdue, pause after the grace days. */
export async function GET(req: Request) {
  const secret = process.env.CRON_SECRET;
  if (!secret || req.headers.get("authorization") !== `Bearer ${secret}`) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  return NextResponse.json(await runBilling());
}
