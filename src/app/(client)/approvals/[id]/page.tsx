// One approval item (mockup 04-approvals): the version's content with comments
// pinned to words, the version history (?v=1 shows version 1), the comments
// panel and "Your decision".
//
// Layout: on a phone everything stacks (content, decision, comments). On a
// wide screen the inbox list sits on the left, the content in the middle, and
// comments and the decision on the right.
//
// People without approvals.decide see the item read-only: the decide panel
// says so. The database refuses their decision anyway.
import Link from "next/link";
import { getFormatter, getTranslations } from "next-intl/server";
import { guardPage } from "@/lib/auth/session";
import { getApproval, listApprovals, calendarDay } from "@/lib/approvals/queries";
import { ApprovalList } from "@/components/approvals/approval-list";
import { CommentsPanel } from "@/components/approvals/comments-panel";
import { DecidePanel } from "@/components/approvals/decide-panel";
import { VersionContent, type Pin } from "@/components/approvals/version-content";

export default async function ApprovalItemPage({ params, searchParams }: PageProps<"/approvals/[id]">) {
  const { id } = await params;
  await guardPage(`/approvals/${id}`);
  const t = await getTranslations("approvals");
  const format = await getFormatter();
  const [item, list] = await Promise.all([getApproval(id), listApprovals()]);

  const back = (
    <Link href="/approvals" className="text-sm text-ice hover:underline lg:hidden">
      <span aria-hidden="true">← </span>{t("backToList")}
    </Link>
  );

  if (!item) {
    return (
      <main className="mx-auto flex w-full max-w-3xl flex-col gap-4 px-4 py-6 sm:px-6">
        {back}
        <p className="rounded-2xl border border-hair bg-surface p-6 text-ink-2">{t("notFound")}</p>
      </main>
    );
  }

  // Which version to show: ?v=N if it exists, else the current one (or the newest).
  const wanted = Number((await searchParams).v);
  const shown =
    item.versions.find((v) => v.version === wanted) ??
    item.versions.find((v) => v.version === item.currentVersion) ??
    item.versions.at(-1);

  // Numbers for comments pinned to words in the version on screen, in the
  // order they were written. The same numbers appear in the comments panel.
  const pinned = shown ? item.comments.filter((c) => !c.parentId && c.anchor && c.versionId === shown.id) : [];
  const pinNumbers = new Map(pinned.map((c, i) => [c.id, i + 1]));
  const pins: Pin[] = pinned.map((c) => ({ number: pinNumbers.get(c.id)!, start: c.anchor!.start, end: c.anchor!.end, resolved: c.resolved }));

  const day = (iso: string) => format.dateTime(new Date(iso), { month: "short", day: "numeric" });

  // What the decide panel shows once the item is decided.
  const latest = item.decisions[0];
  const latestVersion = latest ? item.versions.find((v) => v.id === latest.versionId)?.version ?? item.currentVersion : 0;
  const summary =
    item.status === "withdrawn"
      ? t("decide.withdrawn")
      : latest
        ? t(latest.decision === "approved" ? "decide.approvedBy" : "decide.changesBy", {
            who: latest.email ?? t("decide.someone"),
            date: day(latest.decidedAt),
            n: latestVersion,
          })
        : undefined;
  const waiting = item.status === "waiting" && item.currentVersion >= 1;
  // Decisions not already shown in the panel (for example "changes requested"
  // on version 1 while version 2 waits).
  const earlier = waiting || item.status === "withdrawn" ? item.decisions : item.decisions.slice(1);

  const statusTone =
    item.status === "approved" ? "border-mint/40 text-mint" : item.status === "waiting" ? "border-amber/40 text-amber" : "border-hair text-ink-2";

  return (
    <main className="mx-auto grid w-full max-w-[1500px] gap-5 px-4 py-6 sm:px-6 lg:grid-cols-[300px_minmax(0,1fr)_340px] lg:py-8">
      {/* The inbox list, beside the item on wide screens only. */}
      <div className="hidden lg:block">
        <ApprovalList items={list} activeId={item.id} />
      </div>

      <article className="flex min-w-0 flex-col gap-4">
        {back}
        <header className="flex flex-col gap-3 rounded-2xl border border-hair bg-surface p-5">
          <div className="flex flex-wrap items-center gap-3">
            <h1 className="font-display text-xl font-semibold tracking-tight sm:text-2xl">{item.title}</h1>
            <span data-testid="item-status" className={`rounded-full border px-2.5 py-0.5 text-sm ${statusTone}`}>
              {t(`status.${item.status}`)}
            </span>
          </div>
          <p className="text-sm text-ink-2">
            {t(`type.${item.type}`)}
            {item.dueDate && <> · {t("due", { date: format.dateTime(calendarDay(item.dueDate), { weekday: "short", month: "short", day: "numeric" }) })}</>}
          </p>

          {/* Version history: one link per version. */}
          {item.versions.length > 0 && (
            <nav aria-label={t("versionsLabel")} className="flex flex-wrap gap-2">
              {item.versions.map((v) => {
                const active = v.id === shown?.id;
                return (
                  <Link
                    key={v.id}
                    href={`/approvals/${item.id}?v=${v.version}`}
                    aria-current={active ? "page" : undefined}
                    className={`inline-flex min-h-9 items-center rounded-lg border px-3 font-mono text-xs ${
                      active ? "border-blue bg-blue/10 text-ink" : "border-hair text-ink-2 hover:border-ink-3"
                    }`}
                  >
                    {t("versionTab", { n: v.version, date: day(v.createdAt) })}
                    {v.version === item.currentVersion && <> · {t("current")}</>}
                  </Link>
                );
              })}
            </nav>
          )}
        </header>

        {shown && (
          <section className="flex flex-col gap-4 rounded-2xl border border-hair bg-surface p-5 sm:p-8">
            <p className="text-sm text-ink-3">{t("posted", { n: shown.version, date: day(shown.createdAt) })}</p>
            {shown.changeNote && <p className="text-sm text-ink-2">{t("changeNote", { note: shown.changeNote })}</p>}
            {shown.version !== item.currentVersion && (
              <p role="note" className="rounded-lg border border-amber/40 px-3 py-2 text-sm text-amber">
                {t("olderVersion", { n: shown.version, current: item.currentVersion })}
              </p>
            )}
            <div className="border-t border-hair pt-5">
              {shown.content ? (
                <VersionContent versionId={shown.id} content={shown.content} pins={pins} canComment={item.canComment} />
              ) : (
                <p className="text-ink-2">{t("fileVersion", { name: shown.fileName ?? "" })}</p>
              )}
            </div>
          </section>
        )}
      </article>

      <aside className="flex min-w-0 flex-col gap-5">
        <DecidePanel
          itemId={item.id}
          version={item.currentVersion}
          waiting={waiting}
          canDecide={item.canDecide}
          canComment={item.canComment}
          summary={summary}
          summaryTone={item.status === "approved" ? "mint" : item.status === "changes_requested" ? "amber" : "quiet"}
          summaryNote={!waiting && latest ? latest.note ?? undefined : undefined}
        />
        {earlier.length > 0 && (
          <section aria-labelledby="history-heading" className="rounded-2xl border border-hair bg-surface p-5">
            <h2 id="history-heading" className="font-mono text-xs uppercase tracking-widest text-ink-3">
              {t("decide.historyHeading")}
            </h2>
            <ul className="mt-3 flex flex-col gap-3 text-sm text-ink-2">
              {earlier.map((d) => (
                <li key={d.id}>
                  {t(d.decision === "approved" ? "decide.approvedBy" : "decide.changesBy", {
                    who: d.email ?? t("decide.someone"),
                    date: day(d.decidedAt),
                    n: item.versions.find((v) => v.id === d.versionId)?.version ?? 0,
                  })}
                  {d.note && <span className="mt-1 block whitespace-pre-wrap text-ink-3">{d.note}</span>}
                </li>
              ))}
            </ul>
          </section>
        )}
        {shown && <CommentsPanel item={item} shown={shown} pinNumbers={pinNumbers} />}
      </aside>
    </main>
  );
}
