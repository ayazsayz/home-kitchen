import { notFound } from "next/navigation";
import { currentStaff } from "@/lib/require-staff";
import { getInvoice } from "@/lib/billing";
import InvoiceDoc from "@/components/billing/InvoiceDoc";

export const dynamic = "force-dynamic";

export default async function Page({ params }: { params: Promise<{ id: string }> }) {
  const me = await currentStaff();
  const inv = me ? await getInvoice((await params).id, me.restaurantId) : null;
  if (!inv) notFound();
  return <InvoiceDoc inv={inv} back="/admin/plan" />;
}
