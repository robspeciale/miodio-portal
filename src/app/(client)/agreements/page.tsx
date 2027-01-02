// Quotes and agreements (/agreements): the company's quotes once the team
// has sent them, the agreements to sign or already signed, and, for the
// Owner, the offers that can be started online without a call
// (MioDio Command Center Starter and Full).
//
// The database decides what comes back (only sent quotes reach a client);
// the page only hides buttons a person cannot use.
import Link from "next/link";
import { getFormatter, getTranslations } from "next-intl/server";
import { getAuth, guardPage } from "@/lib/auth/session";
import { can } from "@/lib/auth/permissions";
import { getCurrentOrg } from "@/lib/client/queries";
import { loadPriceList } from "@/lib/orders/store";
import { createAdminClient } from "@/lib/supabase/admin";
import { listBuyOnlineOffers, listClientAgreements } from "@/lib/agreements/queries";
import { formatCents } from "@/lib/agreements/merge";
import { Card } from "@/components/client/parts";
import { StatusPill } from "@/components/agreements/parts";
import { BuyOnlineButton } from "@/components/agreements/buy-online";

export default async function AgreementsPage() {
  await guardPage("/agreements");
  const t = await getTranslations("agreements.client");
  const format = await getFormatter();
  const org = await getCurrentOrg();
  if (!org) {
    return <Card><p className="text-ink-2">{t("noOrg")}</p></Card>;
  }

  const { supabase } = await getAuth();
  const [{ quotes, contracts }, mayBuy, isOwner] = await Promise.all([
    listClientAgreements(org.id),
    can("offers.buy", org.id),
    supabase.rpc("can_as_owner", { perm: "contracts.sign", target_org: org.id }).then((r) => r.data === true),
  ]);
  // Not where the price list is on sale: "Order something new" sells it all there.
  const offers = mayBuy && isOwner && !(await loadPriceList(createAdminClient())) ? await listBuyOnlineOffers() : [];
  const day = (iso: string) => format.dateTime(new Date(iso), { dateStyle: "medium" });

  return (
    <>
      <header className="mb-6 lg:mb-8">
        <h1 className="font-display text-3xl font-semibold tracking-tight sm:text-4xl">{t("title")}</h1>
        <p className="mt-2 text-ink-2">{t("summary")}</p>
      </header>

      <div className="flex flex-col gap-5 lg:gap-6">
        <Card title={t("agreements")}>
          {contracts.length === 0 ? <p className="text-ink-2">{t("noAgreements")}</p> : (
            <ul className="flex flex-col divide-y divide-hair">
              {contracts.map((c) => (
                <li key={c.id} className="flex flex-wrap items-center gap-3 py-3">
                  <Link href={`/agreements/contract/${c.id}`} className="font-medium text-blue hover:underline">{c.title}</Link>
                  <StatusPill status={c.status} />
                  <span className="ml-auto text-sm text-ink-3">{day(c.signed_at ?? c.created_at)}</span>
                </li>
              ))}
            </ul>
          )}
        </Card>

        <Card title={t("quotes")}>
          {quotes.length === 0 ? <p className="text-ink-2">{t("noQuotes")}</p> : (
            <ul className="flex flex-col divide-y divide-hair">
              {quotes.map((q) => (
                <li key={q.id} className="flex flex-wrap items-center gap-3 py-3">
                  <Link href={`/agreements/quote/${q.id}`} className="font-medium text-blue hover:underline">{q.title}</Link>
                  <StatusPill status={q.status} />
                  <span className="ml-auto font-mono text-sm">{formatCents(Number(q.total_cents))}</span>
                </li>
              ))}
            </ul>
          )}
        </Card>

        {offers.length > 0 && (
          <section id="buy">
            <Card title={t("buyTitle")}>
              <p className="mb-4 text-ink-2">{t("buySummary")}</p>
              <div className="grid gap-4 sm:grid-cols-2">
                {offers.map((o) => (
                  <div key={o.key} className="flex flex-col gap-3 rounded-2xl border border-hair p-4">
                    <h3 className="font-display text-lg font-semibold">{o.name}</h3>
                    {o.description && <p className="text-sm text-ink-2">{o.description}</p>}
                    <p className="text-sm">
                      {t("buyPrice", {
                        price: formatCents(o.price_cents),
                        deposit: formatCents(Math.round((o.price_cents * o.deposit_percent) / 100)),
                      })}
                    </p>
                    <BuyOnlineButton offerKey={o.key} label={t("buyButton")} />
                  </div>
                ))}
              </div>
            </Card>
          </section>
        )}
      </div>
    </>
  );
}
