import { NextResponse } from "next/server";
import { currentPlatformAdmin } from "@/lib/platform";

export const dynamic = "force-dynamic";

/** Is the signed-in login a platform user? (Platform login page.) */
export async function GET() {
  const admin = await currentPlatformAdmin();
  return NextResponse.json({ platform: !!admin, email: admin?.email ?? null });
}
