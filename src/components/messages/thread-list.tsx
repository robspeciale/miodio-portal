// The list of conversations: subject, the last message as a preview, its
// time, and a blue dot when something new arrived since the person last
// opened the thread. Used on /messages and beside an open thread on desktop.
import Link from "next/link";
import { getFormatter, getTranslations } from "next-intl/server";
import type { ThreadListItem } from "@/lib/messages/queries";

export async function ThreadList({ threads, me, activeId }: { threads: ThreadListItem[]; me: string | null; activeId?: string }) {
  const t = await getTranslations("messages");
  const format = await getFormatter();

  if (!threads.length) {
    return <p className="rounded-2xl border border-hair bg-surface p-6 text-ink-2">{t("empty")}</p>;
  }

  // Today: the time. Earlier: the date.
  const when = (iso: string) => {
    const d = new Date(iso);
    const sameDay = d.toDateString() === new Date().toDateString();
    return format.dateTime(d, sameDay ? { hour: "numeric", minute: "2-digit" } : { month: "short", day: "numeric" });
  };
  const who = (last: NonNullable<ThreadListItem["last"]>) =>
    last.authorId === me && last.kind === "client"
      ? t("who.self")
      : t(`who.${last.kind === "client" ? "member" : last.kind === "staff" ? "team" : last.kind}`);

  return (
    <nav aria-label={t("listHeading")} className="rounded-2xl border border-hair bg-surface p-2">
      <ul className="flex flex-col gap-1">
        {threads.map((thread) => {
          const active = thread.id === activeId;
          // The open thread is being read right now, so it never shows as unread.
          const unread = thread.unread && !active;
          return (
            <li key={thread.id}>
              <Link
                href={`/messages/${thread.id}`}
                aria-current={active ? "page" : undefined}
                data-testid="thread-row"
                data-unread={unread ? "true" : "false"}
                className={`block rounded-xl border px-4 py-3 transition-colors hover:bg-surface-2 ${
                  active ? "border-hair bg-surface-2" : "border-transparent"
                }`}
              >
                <span className="flex items-baseline justify-between gap-3">
                  <span className={`flex min-w-0 items-center gap-2 ${unread ? "font-semibold" : "font-medium"}`}>
                    {unread && (
                      <span className="size-2 shrink-0 rounded-full bg-blue">
                        <span className="sr-only">{t("unread")}</span>
                      </span>
                    )}
                    <span className="truncate">{thread.subject}</span>
                  </span>
                  <span className="shrink-0 font-mono text-xs text-ink-3">{when(thread.lastActivity)}</span>
                </span>
                <span className="mt-1 flex items-center gap-2 text-sm text-ink-2">
                  {thread.status === "closed" && (
                    <span className="shrink-0 rounded-full border border-hair px-2 text-xs text-ink-3">{t("closed")}</span>
                  )}
                  <span className="truncate">
                    {thread.last ? t("preview", { who: who(thread.last), body: thread.last.body }) : t("noMessages")}
                  </span>
                </span>
              </Link>
            </li>
          );
        })}
      </ul>
    </nav>
  );
}
