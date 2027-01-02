// Orders (/team/orders): everything customers ordered without a call, on the
// website or in the portal, newest first. Someone checks each one before
// anything is built; an order that needs a price from the team says why. A
// paid order gets MioDio's signature here, and one MioDio can't deliver as
// written is cancelled and refunded in full.
import Link from "next/link";
import { getFormatter, getTranslations } from "next-intl/server";
import { AgreementNotices } from "@/components/agreements/notices";
import { readNotices } from "@/lib/agreements/notices";
import { can } from "@/lib/auth/permissions";
import { guardPage } from "@/lib/auth/session";
import { formatCents } from "@/lib/billing/money";
import { cancelOrder, markOrderChecked, signOrder, signSessionOrder } from "@/lib/orders/actions";
import { listOrders, orderStep, sessionsToSign, ticked } from "@/lib/orders/team";
import { Empty, PageHeader, Panel, Pill, buttonDanger, buttonPrimary, buttonSecondary } from "@/components/team/parts";

export default async function TeamOrdersPage({ searchParams }: PageProps<"/team/orders">) {
  await guardPage("/team/orders");
  const notices = readNotices(await searchParams);
  const t = await getTranslations("orders.team");
  const format = await getFormatter();
  const [orders, sessions] = await Promise.all([listOrders(), sessionsToSign()]);
  const orgs = [...new Set(orders.flatMap((o) => o.org_id ?? []))];
  // Who may sign for MioDio and who may refund, per company.
  const allowed = new Map(await Promise.all(orgs.map(async (id) =>
    [id, { sign: await can("quotes.approve_send", id), refund: await can("refunds.issue", id) }] as const)));
  const time = (iso: string) => format.dateTime(new Date(iso), { dateStyle: "medium", timeStyle: "medium" });

  return (
    <>
      <PageHeader eyebrow={t("eyebrow")} title={t("title")} summary={t("summary", { count: orders.filter((o) => !o.reviewed_at).length })} />
      <AgreementNotices {...notices} />
      {sessions.length > 0 && (
        <div className="mb-4">
          <Panel title={t("sessions.title")}>
            <ul className="flex flex-col divide-y divide-hair" data-testid="sessions-to-sign">
              {sessions.map((s) => (
                <li key={s.id} className="flex flex-wrap items-center justify-between gap-3 py-3 text-sm [overflow-wrap:anywhere]">
                  <span>{t(`sessions.${s.place}`, { company: s.company, name: s.name, email: s.email, date: format.dateTime(new Date(s.paid_at), { dateStyle: "medium", timeStyle: "short" }) })}</span>
                  <form action={signSessionOrder}>
                    <input type="hidden" name="order" value={s.id} />
                    <button type="submit" className={buttonPrimary}>{t("sign")}</button>
                  </form>
                </li>
              ))}
            </ul>
          </Panel>
        </div>
      )}
      {orders.length === 0 ? <Panel><Empty>{t("none")}</Empty></Panel> : (
        <ul className="flex flex-col gap-4" data-testid="orders">
          {orders.map((o) => {
            const step = orderStep(o);
            const boxes = ticked(o);
            const may = o.org_id ? allowed.get(o.org_id) : undefined;
            return (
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
                {step && <p className="mt-3 text-sm font-medium" data-testid="order-step">{t(`step.${step}`)}</p>}
                {boxes.length > 0 && (
                  <details className="mt-3 text-sm text-ink-2">
                    <summary className="cursor-pointer">{t("agreed", { count: boxes.length })}</summary>
                    <ul className="mt-2 flex flex-col gap-2 rounded-xl border border-hair p-3">
                      {boxes.map((b) => <li key={b.text}>{b.text} <span className="text-ink-3">{time(b.at)}</span></li>)}
                    </ul>
                  </details>
                )}
                <div className="mt-4 flex flex-wrap items-center gap-4 text-sm">
                  {step === "signForMioDio" && may?.sign && (
                    <form action={signOrder}>
                      <input type="hidden" name="quote" value={o.quote_id ?? ""} />
                      <button type="submit" className={buttonPrimary}>{t("sign")}</button>
                    </form>
                  )}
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
                {(step === "toPay" || step === "signForMioDio" || step === "signed" || step === "working" || step === "ready" || step === "cancelled") && may?.refund && (
                  <details className="mt-4 text-sm text-ink-2">
                    <summary className="cursor-pointer">{t(step === "cancelled" ? "cancel.again" : "cancel.title")}</summary>
                    <form action={cancelOrder} className="mt-2 flex flex-col items-start gap-3 rounded-xl border border-hair p-3">
                      <input type="hidden" name="quote" value={o.quote_id ?? ""} />
                      <p>{t("cancel.intro")}</p>
                      <label className="flex gap-2"><input type="checkbox" name="sure" value="yes" required />{t("cancel.sure")}</label>
                      <button type="submit" className={buttonDanger}>{t("cancel.button")}</button>
                    </form>
                  </details>
                )}
              </Panel>
            </li>
            );
          })}
        </ul>
      )}
    </>
  );
}
