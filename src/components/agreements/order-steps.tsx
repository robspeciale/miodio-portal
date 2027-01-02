// The team's buttons for a running order, on its proposal page: start work,
// send the ready notice, hand over, and record a cancellation that came by
// email or letter. Each step is saved once, with its time and who pressed it,
// and can't be changed after.
import { getFormatter, getTranslations } from "next-intl/server";
import { cancelInWriting, handOver, sendReady, startWork } from "@/lib/orders/life-actions";
import type { OrderLife } from "@/lib/orders/life";
import { formatCents } from "@/lib/billing/money";
import { cancelAfterWork, cancelBeforeWork } from "@/lib/legal/words";
import { dayInNewYork, longDate } from "@/lib/agreements/proposal-docs";
import { Field, Panel, buttonDanger, buttonPrimary, input } from "@/components/team/parts";

export async function OrderSteps({ quoteId, life, bothSigned, mayRefund }: {
  quoteId: string; life: OrderLife;
  // MioDio signed too, which happens after the first payment clears.
  bothSigned: boolean; mayRefund: boolean;
}) {
  const t = await getTranslations("orders.life");
  const format = await getFormatter();
  const time = (iso: string) => format.dateTime(new Date(iso), { dateStyle: "medium", timeStyle: "short" });
  const quote = <input type="hidden" name="quote" value={quoteId} />;
  const owes = life.remaining > 0;
  const running = !life.cancelledAt && !life.handedOverAt;
  const done = [
    life.startedAt && t("started", { date: time(life.startedAt) }),
    life.readyAt && t("ready", { date: time(life.readyAt) }),
    life.handedOverAt && t("handedOver", { date: time(life.handedOverAt) }),
    life.cancelledAt && t("cancelled", { date: time(life.cancelledAt) }),
    life.cancelledAt && !life.startedAt && t("kept", { fee: formatCents(life.fee ?? 0), refund: formatCents(life.refund ?? 0) }),
    life.dueOn && owes && t("due", { amount: formatCents(life.remaining), date: longDate(life.dueOn) }),
  ].filter((l): l is string => !!l);

  return (
    <Panel id="work" title={t("title")}>
      <div className="flex flex-col items-start gap-4 text-sm" data-testid="order-steps">
        {done.length > 0 && <ul className="flex flex-col gap-1 text-ink-2">{done.map((l) => <li key={l}>{l}</li>)}</ul>}
        {running && !life.startedAt && (bothSigned && life.paid > 0 ? (
          <form action={startWork} className="flex flex-col items-start gap-3">
            {quote}<p className="text-ink-2">{t("startIntro")}</p>
            <button type="submit" className={buttonPrimary}>{t("start")}</button>
          </form>
        ) : <p className="text-ink-2">{t("startLater")}</p>)}
        {running && life.startedAt && !life.readyAt && (
          <form action={sendReady} className="flex w-full flex-col items-start gap-3">
            {quote}<p className="text-ink-2">{t(owes ? "readyIntroOwes" : "readyIntro")}</p>
            <Field label={t("preview")} className="w-full"><input name="preview" type="url" maxLength={2000} required={owes} placeholder="https://" className={input} /></Field>
            <button type="submit" className={buttonPrimary}>{t("sendReady")}</button>
          </form>
        )}
        {running && life.readyAt && (owes ? <p className="text-ink-2">{t("handOverLater")}</p> : (
          <form action={handOver}>{quote}<button type="submit" className={buttonPrimary}>{t("handOver")}</button></form>
        ))}
        {life.cancel === "clearing" && <p className="text-ink-2">{t("clearing")}</p>}
        {(life.cancel === "before" || life.cancel === "after") && mayRefund && (
          <details>
            <summary className="cursor-pointer text-ink-2">{t("inWriting")}</summary>
            <form action={cancelInWriting} className="mt-2 flex flex-col items-start gap-3 rounded-xl border border-hair p-3 text-ink-2">
              {quote}
              <input type="hidden" name="seen" value={life.cancel} />
              <input type="hidden" name="refund" value={life.refund ?? 0} />
              <p>{t("inWritingIntro")}</p>
              <p>{life.cancel === "after" ? cancelAfterWork(longDate(dayInNewYork(life.startedAt!)), owes ? formatCents(life.remaining) : null, longDate(life.dueIfCancelled)) : cancelBeforeWork(formatCents(life.fee ?? 0), formatCents(life.refund ?? 0))}</p>
              <label className="flex gap-2"><input type="checkbox" name="sure" value="yes" required />{t("sure")}</label>
              <button type="submit" className={buttonDanger}>{t("record")}</button>
            </form>
          </details>
        )}
      </div>
    </Panel>
  );
}
