import { notFound, redirect } from "next/navigation";
import { currentPlatformAdmin } from "@/lib/platform";
import { getInvoice } from "@/lib/billing";
import InvoiceDoc from "@/components/billing/InvoiceDoc";

export const dynamic = "force-dynamic";

export default async function Page({ params }: { params: Promise<{ id: string }> }) {
  if (!(await currentPlatformAdmin())) redirect("/platform");
  const inv = await getInvoice((await params).id);
  if (!inv) notFound();
  return <div className="p-4"><InvoiceDoc inv={inv} back="/platform" /></div>;
}
