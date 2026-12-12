// One quote (/agreements/quote/<id>): its scope, lines, total and deposit,
// and for the Owner "Accept quote" / "Decline" while it is open. Accepting
// builds the agreement and opens it for signing.
import Link from "next/link";
import { getFormatter, getTranslations } from "next-intl/server";
import { getAuth, guardPage } from "@/lib/auth/session";
import { getQuote } from "@/lib/agreements/queries";
import { Card } from "@/components/client/parts";
import { LinesTable, StatusPill } from "@/components/agreements/parts";
import { QuoteAnswer } from "@/components/agreements/quote-answer";

export default async function QuotePage({ params }: PageProps<"/agreements/quote/[id]">) {
  const { id } = await params;
  await guardPage(`/agreements/quote/${id}`);
  const t = await getTranslations("agreements.client");
  const format = await getFormatter();
  const found = await getQuote(id);
  const back = <Link href="/agreements" className="text-sm text-ice hover:underline"><span aria-hidden="true">← </span>{t("back")}</Link>;
  if (!found) return <div className="flex flex-col gap-4">{back}<Card><p className="text-ink-2">{t("notFound")}</p></Card></div>;

  const { quote, contracts } = found;
  const live = contracts.find((c) => c.status !== "void");
  const { supabase } = await getAuth();
  const isOwner = (await supabase.rpc("can_as_owner", { perm: "quotes.accept", target_org: quote.org_id })).data === true;
  const open = quote.status === "sent" && (!quote.valid_until || quote.valid_until >= new Date().toISOString().slice(0, 10));

  return (
    <div className="flex flex-col gap-5">
      {back}
      <header className="flex flex-wrap items-center gap-3">
        <h1 className="font-display text-2xl font-semibold tracking-tight sm:text-3xl">{quote.title}</h1>
        <StatusPill status={quote.status} />
      </header>
      {quote.valid_until && (
        <p className="text-sm text-ink-2">
          {t("validUntil", { date: format.dateTime(new Date(`${quote.valid_until}T00:00:00Z`), { dateStyle: "medium", timeZone: "UTC" }) })}
        </p>
      )}
      {quote.scope && <Card title={t("scope")}><p className="whitespace-pre-wrap text-ink-2">{quote.scope}</p></Card>}
      <Card title={t("price")}>
        <LinesTable lines={quote.quote_items ?? []} totalCents={Number(quote.total_cents)} depositPercent={quote.deposit_percent} />
      </Card>
      {open && (isOwner ? <Card><QuoteAnswer quoteId={quote.id} /></Card> : <Card><p className="text-ink-2">{t("ownerOnly")}</p></Card>)}
      {live && (
        <Card>
          <Link href={`/agreements/contract/${live.id}`} className="font-medium text-blue hover:underline">{t("openAgreement")}</Link>
        </Card>
      )}
    </div>
  );
}
