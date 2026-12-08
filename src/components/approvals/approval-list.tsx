// The approval inbox list: items waiting on the client first, then decided
// ones. Used on /approvals (full width) and beside an open item on desktop.
import Link from "next/link";
import { getFormatter, getTranslations } from "next-intl/server";
import { calendarDay, type ApprovalListItem } from "@/lib/approvals/queries";

export async function ApprovalList({ items, activeId }: { items: ApprovalListItem[]; activeId?: string }) {
  const t = await getTranslations("approvals");
  const format = await getFormatter();
  const waiting = items.filter((i) => i.status === "waiting");
  const decided = items.filter((i) => i.status !== "waiting");
  const day = (d: Date) => format.dateTime(d, { weekday: "short", month: "short", day: "numeric" });

  if (!items.length) {
    return <p className="rounded-2xl border border-hair bg-surface p-6 text-ink-2">{t("empty")}</p>;
  }

  return (
    <nav aria-label={t("eyebrow")} className="overflow-hidden rounded-2xl border border-hair bg-surface">
      <h2 className="flex items-center gap-2 px-5 pt-5 pb-3 text-sm font-medium">
        {t("waitingHeading")}
        <span className="rounded-full bg-surface-2 px-2 font-mono text-xs text-ink-2">{waiting.length}</span>
      </h2>
      {waiting.length === 0 && <p className="px-5 pb-4 text-sm text-ink-3">{t("emptyWaiting")}</p>}
      <ul>
        {waiting.map((item) => {
          const active = item.id === activeId;
          return (
            <li key={item.id}>
              <Link
                href={`/approvals/${item.id}`}
                aria-current={active ? "page" : undefined}
                className={`block border-l-2 px-5 py-4 transition-colors hover:bg-surface-2 ${
                  active ? "border-blue bg-surface-2" : "border-transparent"
                }`}
              >
                <span className="flex items-start justify-between gap-3">
                  <span className="font-medium">{item.title}</span>
                  <span className="shrink-0 rounded-md border border-hair px-1.5 font-mono text-xs text-ice">
                    {t("versionBadge", { n: item.currentVersion })}
                  </span>
                </span>
                <span className="mt-1 block text-sm text-ink-2">{t(`type.${item.type}`)}</span>
                <span className="mt-3 flex flex-wrap gap-2 text-xs">
                  {item.dueDate && (
                    <span className="rounded-full border border-amber/40 px-2.5 py-1 text-amber">
                      {t("due", { date: day(calendarDay(item.dueDate)) })}
                    </span>
                  )}
                  <span className="rounded-full border border-hair px-2.5 py-1 text-ink-2">
                    {t("comments", { count: item.commentCount })}
                  </span>
                </span>
              </Link>
            </li>
          );
        })}
      </ul>

      {decided.length > 0 && (
        <>
          <h2 className="border-t border-hair px-5 pt-5 pb-2 font-mono text-xs uppercase tracking-widest text-ink-3">
            {t("decidedHeading")}
          </h2>
          <ul className="pb-2">
            {decided.map((item) => {
              const approved = item.status === "approved";
              const when = item.lastDecision ? new Date(item.lastDecision.decidedAt) : new Date(item.createdAt);
              return (
                <li key={item.id}>
                  <Link
                    href={`/approvals/${item.id}`}
                    aria-current={item.id === activeId ? "page" : undefined}
                    className={`flex items-start gap-3 px-5 py-3 transition-colors hover:bg-surface-2 ${
                      item.id === activeId ? "bg-surface-2" : ""
                    }`}
                  >
                    {/* A mint tick for approved, an amber dot for "changes requested". */}
                    <span
                      aria-hidden="true"
                      className={`mt-0.5 grid size-5 shrink-0 place-items-center rounded-full border text-xs ${
                        approved ? "border-mint/50 text-mint" : "border-amber/50 text-amber"
                      }`}
                    >
                      {approved ? "✓" : "•"}
                    </span>
                    <span className="min-w-0">
                      <span className="block font-medium">{item.title}</span>
                      <span className="block text-sm text-ink-3">
                        {t(`status.${item.status}`)} ·{" "}
                        {t("decidedLine", { date: format.dateTime(when, { month: "short", day: "numeric" }), n: item.currentVersion })}
                      </span>
                    </span>
                  </Link>
                </li>
              );
            })}
          </ul>
        </>
      )}
    </nav>
  );
}
