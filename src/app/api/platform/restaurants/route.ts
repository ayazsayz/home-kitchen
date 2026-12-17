import { audit } from "@/lib/support";
import { NextResponse } from "next/server";
import { checkNewRestaurant, createRestaurant, currentPlatformAdmin, platformCan, listRestaurants, type NewRestaurant } from "@/lib/platform";

export const dynamic = "force-dynamic";
const bad = (error: string, status = 400) => NextResponse.json({ error }, { status });

export async function GET() {
  if (!(await currentPlatformAdmin())) return bad("Platform admins only", 403);
  return NextResponse.json({ restaurants: await listRestaurants() });
}

/** New restaurant with its main branch, settings and owner login. */
export async function POST(req: Request) {
  const admin = await platformCan("restaurants");
  if (!admin) return bad("Your platform role can't do this", 403);
  const b = (await req.json().catch(() => ({}))) as Partial<NewRestaurant>;
  const input: Partial<NewRestaurant> = {
    name: String(b.name ?? "").slice(0, 80),
    slug: String(b.slug ?? "").trim().toLowerCase(),
    country: String(b.country ?? ""),
    status: b.status,
    phone: String(b.phone ?? "").slice(0, 40),
    address: String(b.address ?? "").slice(0, 200),
    ownerName: String(b.ownerName ?? "").slice(0, 60),
    ownerEmail: String(b.ownerEmail ?? "").trim().toLowerCase(),
    ownerPassword: String(b.ownerPassword ?? ""),
    planId: b.planId ? String(b.planId) : undefined,
    trialDays: b.trialDays === undefined ? 14 : Number(b.trialDays),
  };
  const problem = checkNewRestaurant(input);
  if (problem) return bad(problem);
  const r = await createRestaurant(input as NewRestaurant);
  if ("error" in r) return bad(r.error, 409);
  await audit(admin, "restaurant_create", r.id, { name: input.name, slug: input.slug, status: input.status, plan_id: input.planId ?? null, owner: input.ownerEmail });
  return NextResponse.json({ ok: true, id: r.id });
}
