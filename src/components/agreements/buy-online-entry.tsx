// The small "Buy online" card on the client home (Build spec flow 2 part
// B, step 1: "in the lead account"). Shown only to someone who may buy
// online for this company as its Owner; it links to the offers on the
// quotes and agreements page. Gone where the price list is on sale: there,
// "Order something new" sells it all, with the proposal papers.
import Link from "next/link";
import { getTranslations } from "next-intl/server";
import { getAuth } from "@/lib/auth/session";
import { can } from "@/lib/auth/permissions";
import { loadPriceList } from "@/lib/orders/store";
import { createAdminClient } from "@/lib/supabase/admin";
import { Card } from "@/components/client/parts";

export async function BuyOnlineEntry({ orgId }: { orgId: string }) {
  const { supabase } = await getAuth();
  const [mayBuy, owner] = await Promise.all([
    can("offers.buy", orgId),
    supabase.rpc("can_as_owner", { perm: "contracts.sign", target_org: orgId }).then((r) => r.data === true),
  ]);
  if (!mayBuy || !owner || (await loadPriceList(createAdminClient()))) return null;
  const t = await getTranslations("agreements.client");
  return (
    <Card className="mb-5 lg:mb-6" title={t("buyTitle")}>
      <p className="text-ink-2">{t("buyHomeSummary")}</p>
      <Link href="/agreements#buy" className="mt-3 inline-block font-medium text-blue hover:underline">{t("buySeeOptions")}</Link>
    </Card>
  );
}
