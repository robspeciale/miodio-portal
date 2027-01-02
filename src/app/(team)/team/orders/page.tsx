// Orders (/team/orders): everything customers ordered without a call, on the
// website or in the portal, newest first. Someone checks each one before
// anything is built; an order that needs a price from the team says why.
import Link from "next/link";
import { getFormatter, getTranslations } from "next-intl/server";
import { guardPage } from "@/lib/auth/session";
import { formatCents } from "@/lib/billing/money";
import { markOrderChecked } from "@/lib/orders/actions";
import { listOrders } from "@/lib/orders/team";
import { Empty, PageHeader, Panel, Pill, buttonSecondary } from "@/components/team/parts";

export default async function TeamOrdersPage() {
  await guardPage("/team/orders");
  const t = await getTranslations("orders.team");
  const format = await getFormatter();
  const orders = await listOrders();

  return (
    <>
      <PageHeader eyebrow={t("eyebrow")} title={t("title")} summary={t("summary", { count: orders.filter((o) => !o.reviewed_at).length })} />
      {orders.length === 0 ? <Panel><Empty>{t("none")}</Empty></Panel> : (
        <ul className="flex flex-col gap-4" data-testid="orders">
          {orders.map((o) => (
            <li key={o.id}>
              <Panel id={o.id} title={o.organizations?.name ?? o.buyer_name}
                pill={<Pill tone={o.reviewed_at ? "mint" : o.kind === "needs_price" ? "amber" : "blue"}>
                  {t(o.reviewed_at ? "checked" : o.kind === "needs_price" ? "needsPrice" : "toCheck")}
                </Pill>}>
                <p className="text-sm text-ink-2 [overflow-wrap:anywhere]">
                  {t(`from.${o.channel}`, { name: o.buyer_name, email: o.buyer_email, date: format.dateTime(new Date(o.created_at), { dateStyle: "medium", timeStyle: "short" }) })}
                </p>
                <ul className="mt-3 flex flex-col divide-y divide-hair text-sm">
                  {o.lines.map((l) => (
                    <li key={l.offer} className="flex justify-between gap-4 py-2">
                      <span>{l.quantity > 1 ? `${l.quantity} x ` : ""}{l.name}</span>
                      <span className="tabular-nums">{formatCents(l.quantity * l.unit_cents)}</span>
                    </li>
                  ))}
                  {/* The customer's own words, shown as plain text. */}
                  {o.unlisted.map((u) => (
                    <li key={u} className="flex justify-between gap-4 py-2 [overflow-wrap:anywhere]"><span>{u}</span><span className="text-amber">{t("noPrice")}</span></li>
                  ))}
                  <li className="flex justify-between gap-4 py-2 font-medium"><span>{t("total")}</span><span className="tabular-nums">{formatCents(Number(o.total_cents))}</span></li>
                </ul>
                {o.reasons.length > 0 && (
                  <ul className="mt-2 list-disc pl-5 text-sm text-ink-2">{o.reasons.map((r) => <li key={r}>{t(`reasons.${r}`)}</li>)}</ul>
                )}
                {o.waiver_text && o.agreed_at && (
                  <details className="mt-3 text-sm text-ink-2">
                    <summary className="cursor-pointer">{t("agreed", { date: format.dateTime(new Date(o.agreed_at), { dateStyle: "medium", timeStyle: "medium" }) })}</summary>
                    <p className="mt-2 rounded-xl border border-line p-3">{o.waiver_text}</p>
                  </details>
                )}
                <div className="mt-4 flex flex-wrap items-center gap-4 text-sm">
                  {!o.reviewed_at && (
                    <form action={markOrderChecked}>
                      <input type="hidden" name="order" value={o.id} />
                      <button type="submit" className={buttonSecondary}>{t("markChecked")}</button>
                    </form>
                  )}
                  {o.quote_id && o.quotes && (
                    <Link href={`/team/quotes/${o.quote_id}`} className="text-blue hover:underline">
                      {t("agreement", { label: `MD-${o.quotes.proposal_number}`, status: t(o.quotes.status === "accepted" ? "signed" : "notSigned") })}
                    </Link>
                  )}
                  {o.org_id && <Link href={`/team/clients/${o.org_id}`} className="text-blue hover:underline">{t("company")}</Link>}
                </div>
              </Panel>
            </li>
          ))}
        </ul>
      )}
    </>
  );
}
