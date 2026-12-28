import { aiConfigured } from "@/lib/ai";
import AskAi from "@/components/admin/AskAi";

export const dynamic = "force-dynamic";

export default function Page() {
  return <AskAi configured={aiConfigured()} />;
}
