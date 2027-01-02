// What happens to an order after it is signed, on its own page: work started,
// the ready notice with the preview, handed over, or cancelled, and the button
// to cancel it. The legal sentences are in src/lib/legal/words.ts.
import { getTranslations } from "next-intl/server";
import { dayInNewYork, longDate } from "@/lib/agreements/proposal-docs";
import { formatCents } from "@/lib/billing/money";
import { FINISHED_WORK, LEGAL_EMAIL, cancelAfterWork, cancelBeforeWork } from "@/lib/legal/words";
import type { OrderLife } from "@/lib/orders/life";
import { Card } from "@/components/client/parts";
import { CancelOrder } from "./cancel-order";

const day = (iso: string) => longDate(dayInNewYork(iso));

export async function OrderLifeCard({ link, life }: { link: string; life: OrderLife }) {
  const t = await getTranslations("proposal.life");
  const owes = life.remaining > 0;
  const words = life.cancel === "after"
    ? [cancelAfterWork(day(life.startedAt!), owes ? formatCents(life.remaining) : null, longDate(life.dueIfCancelled)), FINISHED_WORK]
    : [life.paid > 0 ? cancelBeforeWork(formatCents(life.fee ?? 0), formatCents(life.refund ?? 0)) : t("cancel.nothingPaid")];

  const lines: string[] = [];
  if (life.cancelledAt) {
    lines.push(t("cancelled", { date: day(life.cancelledAt) }));
    if (!life.startedAt) lines.push(life.paid > 0 || life.refund ? t("refunded", { fee: formatCents(life.fee ?? 0), refund: formatCents(life.refund ?? 0) }) : t("nothingToRefund"));
    else lines.push(...(owes ? [t("dueBy", { amount: formatCents(life.remaining), date: longDate(life.dueOn!) }), FINISHED_WORK] : [t("paidUp")]));
  } else if (life.handedOverAt) lines.push(t("handedOver", { date: day(life.handedOverAt) }));
  else if (life.readyAt) {
    lines.push(t(owes ? "readyOwes" : "ready", { date: day(life.readyAt) }));
    lines.push(t("report", { date: longDate(life.reportBy!), email: LEGAL_EMAIL }));
  } else if (life.startedAt) lines.push(t("started", { date: day(life.startedAt) }));
  if (lines.length === 0 && !life.cancel) return null;

  return (
    <Card title={t("title")}>
      <div className="flex flex-col gap-3" data-testid="order-life">
        {lines.map((l) => <p key={l} className="text-ink-2">{l}</p>)}
        {life.readyAt && !life.cancelledAt && life.previewUrl && (
          <a href={life.previewUrl} target="_blank" rel="noopener noreferrer" className="font-medium text-blue hover:underline">{t("preview")}</a>
        )}
        {life.cancel === "clearing" && <p className="text-sm text-ink-2">{t("cancel.error.clearing")}</p>}
        {(life.cancel === "before" || life.cancel === "after") && <CancelOrder link={link} when={life.cancel} refund={life.refund ?? 0} words={words} />}
      </div>
    </Card>
  );
}
