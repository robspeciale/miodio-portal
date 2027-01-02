// Small display pieces shared by the client and team agreement screens:
// the status pill, the quote's lines table and the signing trail. They only
// draw what they are given; the pages fetch the data.
import { getFormatter, getTranslations } from "next-intl/server";
import { formatCents } from "@/lib/agreements/merge";
import type { ContractStatus, QuoteLine, QuoteStatus, SignatureEvent } from "@/lib/agreements/queries";

const TONE: Record<string, string> = {
  accepted: "border-mint/40 text-mint", signed: "border-mint/40 text-mint",
  sent: "border-amber/40 text-amber", awaiting_signature: "border-amber/40 text-amber", approved: "border-blue/40 text-blue",
  declined: "border-red/40 text-red", void: "border-hair text-ink-3", expired: "border-hair text-ink-3",
};

export async function StatusPill({ status }: { status: QuoteStatus | ContractStatus }) {
  const t = await getTranslations("agreements.status");
  return (
    <span className={`inline-flex shrink-0 items-center rounded-full border px-2.5 py-0.5 text-xs font-medium ${TONE[status] ?? "border-hair text-ink-2"}`}>
      {t(status)}
    </span>
  );
}

// The lines with quantity, unit price and amount, and the total and
// deposit under them. A line with no price yet shows "To be priced".
export async function LinesTable({ lines, totalCents, depositPercent }: { lines: QuoteLine[]; totalCents: number; depositPercent: number }) {
  const t = await getTranslations("agreements.lines");
  const deposit = Math.round((totalCents * depositPercent) / 100);
  return (
    <div className="overflow-x-auto">
      <table className="w-full text-left text-sm">
        <thead className="text-xs text-ink-3">
          <tr><th className="py-2 pr-3 font-normal">{t("item")}</th><th className="hidden py-2 pr-3 font-normal sm:table-cell">{t("quantity")}</th>
            <th className="hidden py-2 pr-3 text-right font-normal sm:table-cell">{t("unit")}</th><th className="py-2 text-right font-normal">{t("amount")}</th></tr>
        </thead>
        <tbody>
          {lines.map((l) => (
            <tr key={l.id} className="border-t border-hair align-top">
              <td className="py-2 pr-3">
                <span className="font-medium">{l.offers?.name}</span>
                {l.description && l.description !== l.offers?.name && <span className="block text-ink-2">{l.description}</span>}
                {/* A package: the price of each part. */}
                {l.price_items && l.price_items.length > 0 && (
                  <span className="mt-1 flex flex-col text-ink-2">
                    {l.price_items.map((i) => <span key={i.name} className="flex justify-between gap-3"><span>{i.name}</span><span className="font-mono">{formatCents(i.cents)}</span></span>)}
                  </span>
                )}
              </td>
              {/* Quantity and unit price are left out on phones, so the table fits. */}
              <td className="hidden py-2 pr-3 font-mono sm:table-cell">{l.quantity}</td>
              <td className="hidden py-2 pr-3 text-right font-mono sm:table-cell">{l.unit_price_cents === null ? t("toBePriced") : formatCents(l.unit_price_cents)}</td>
              <td className="py-2 text-right font-mono whitespace-nowrap">{l.unit_price_cents === null ? "–" : formatCents(l.unit_price_cents * l.quantity)}</td>
            </tr>
          ))}
        </tbody>
        <tfoot>
          <tr className="border-t border-hair"><td colSpan={3} className="py-2 pr-3 text-right">{t("total")}</td>
            <td className="py-2 text-right font-mono font-semibold">{formatCents(totalCents)}</td></tr>
          <tr><td colSpan={3} className="py-1 pr-3 text-right text-ink-2">{t("deposit", { percent: depositPercent })}</td>
            <td className="py-1 text-right font-mono text-ink-2">{formatCents(deposit)}</td></tr>
        </tfoot>
      </table>
    </div>
  );
}

// The signing record: each event with its time, person and IP address.
export async function EventTrail({ events }: { events: SignatureEvent[] }) {
  const t = await getTranslations("agreements.trail");
  const format = await getFormatter();
  if (events.length === 0) return <p className="text-sm text-ink-3">{t("empty")}</p>;
  return (
    <ol className="flex flex-col gap-2 text-sm">
      {events.map((e) => (
        <li key={e.id} className="flex flex-wrap gap-x-3 border-l-2 border-hair pl-3">
          <span className="font-medium">{t(`event.${e.event}`)}</span>
          <span className="text-ink-2">{format.dateTime(new Date(e.at), { dateStyle: "medium", timeStyle: "short" })}</span>
          <span className="text-ink-3">{e.actor_email ?? t("server")}</span>
          {e.ip && <span className="font-mono text-xs text-ink-3">{e.ip}</span>}
        </li>
      ))}
    </ol>
  );
}
