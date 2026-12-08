// The list on the alerts pages (/alerts for clients, /team/alerts for the
// team): newest first, unread ones marked "New", each with "Open" (marks it
// read and goes to its page) and "Mark as read". Plain forms posting to
// server actions (src/lib/alerts/actions.ts), so it works without JavaScript.
import Link from "next/link";
import { getFormatter, getTranslations } from "next-intl/server";
import { ALERTS_SHOWN, type AlertRow } from "@/lib/alerts/queries";
import { markAlertRead, markAllAlertsRead, openAlert } from "@/lib/alerts/actions";

type Props = {
  area: "client" | "team";
  alerts: AlertRow[] | null;   // null: could not be loaded
  failed: boolean;             // marking read just failed
};

export async function AlertList({ area, alerts, failed }: Props) {
  const t = await getTranslations("alerts.page");
  const kinds = await getTranslations("notifications.kinds");
  const format = await getFormatter();
  const unread = (alerts ?? []).filter((a) => !a.readAt).length;

  return (
    <section className="flex flex-col gap-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <Link href="/account/notifications" className="text-sm text-ice hover:underline">{t("settings")}</Link>
        {unread > 0 && (
          <form action={markAllAlertsRead}>
            <input type="hidden" name="area" value={area} />
            <button type="submit"
              className="rounded-xl border border-hair px-3 py-1.5 text-sm text-ink-2 hover:bg-surface hover:text-ink">
              {t("markAllRead")}
            </button>
          </form>
        )}
      </div>

      {failed && <p role="alert" className="rounded-xl border border-red/40 px-4 py-3 text-sm text-red">{t("markFailed")}</p>}
      {alerts === null && <p role="alert" className="rounded-2xl border border-hair bg-surface p-6 text-ink-2">{t("loadFailed")}</p>}
      {alerts?.length === 0 && <p className="rounded-2xl border border-hair bg-surface p-6 text-ink-2">{t("empty")}</p>}

      {alerts && alerts.length > 0 && (
        <ul className="overflow-hidden rounded-2xl border border-hair bg-surface" data-testid="alert-list">
          {alerts.map((a) => (
            <li key={a.id} data-testid="alert-item"
              className={`flex flex-col gap-3 border-b border-hair px-5 py-4 last:border-b-0 sm:flex-row sm:items-start ${
                a.readAt ? "" : "bg-surface-2"}`}>
              <div className="min-w-0 flex-1">
                <p className="flex flex-wrap items-center gap-2 text-xs text-ink-3">
                  {!a.readAt && <span className="rounded-full bg-blue px-2 py-0.5 font-medium text-white">{t("new")}</span>}
                  <span className="font-mono uppercase tracking-widest">{kinds(a.kind)}</span>
                  <span>{format.dateTime(new Date(a.createdAt), { dateStyle: "medium", timeStyle: "short" })}</span>
                </p>
                <p className={`mt-1.5 ${a.readAt ? "text-ink-2" : "font-medium text-ink"}`}>{a.title}</p>
                {a.body && <p className="mt-1 text-sm text-ink-2">{a.body}</p>}
              </div>
              <div className="flex shrink-0 gap-2">
                {a.link && (
                  <form action={openAlert}>
                    <input type="hidden" name="area" value={area} />
                    <input type="hidden" name="id" value={a.id} />
                    <button type="submit" className="rounded-xl bg-blue px-3 py-1.5 text-sm font-medium text-white hover:opacity-90">
                      {t("open")}
                    </button>
                  </form>
                )}
                {!a.readAt && (
                  <form action={markAlertRead}>
                    <input type="hidden" name="area" value={area} />
                    <input type="hidden" name="id" value={a.id} />
                    <button type="submit"
                      className="rounded-xl border border-hair px-3 py-1.5 text-sm text-ink-2 hover:bg-surface hover:text-ink">
                      {t("markRead")}
                    </button>
                  </form>
                )}
              </div>
            </li>
          ))}
        </ul>
      )}
      {alerts && alerts.length >= ALERTS_SHOWN && <p className="text-xs text-ink-3">{t("showing", { count: alerts.length })}</p>}
    </section>
  );
}
