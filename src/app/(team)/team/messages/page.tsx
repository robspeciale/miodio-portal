// The team inbox (/team/messages): every conversation with the clients this
// person works on (the database decides which: a manager gets their assigned
// clients, admins get everyone), unread ones first, then newest activity.
//
// Filters are a plain form that reloads the page with ?org=<company id> and
// ?needs=1 in the address, so they work without JavaScript and a filtered
// view can be bookmarked or linked to (the client workspace links here with ?org=).
import Link from "next/link";
import { getFormatter, getTranslations } from "next-intl/server";
import { guardPage } from "@/lib/auth/session";
import { listInbox, listInboxOrgs, type InboxThread } from "@/lib/team-inbox/queries";
import { isUuid } from "@/lib/team/queries";
import { stamp } from "@/lib/team/format";
import { Empty, Field, PageHeader, Pill, buttonPrimary, buttonSecondary, input } from "@/components/team/parts";
import { PlusIcon } from "@/components/team/icons";

// One value of the page address (?org=... may appear twice; take the first).
const one = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v);

export default async function TeamInboxPage({ searchParams }: PageProps<"/team/messages">) {
  await guardPage("/team/messages");
  const params = await searchParams;
  const org = one(params.org);
  const orgId = org && isUuid(org) ? org : undefined;
  const needsReply = one(params.needs) === "1";

  const t = await getTranslations("teamInbox");
  const format = await getFormatter();
  const [threads, orgs] = await Promise.all([listInbox({ orgId, needsReply }), listInboxOrgs()]);
  const unread = threads.filter((th) => th.unread).length;
  const filtered = !!orgId || needsReply;

  return (
    <>
      <PageHeader eyebrow={t("eyebrow")} title={t("title")} summary={t("summary", { count: unread })}
        right={
          <Link href={orgId ? `/team/messages/new?org=${orgId}` : "/team/messages/new"} className={buttonPrimary}>
            <PlusIcon />
            {t("newThread")}
          </Link>
        } />

      {/* Filters: a normal form that reloads this page with the choices in the address. */}
      <form method="get" action="/team/messages" aria-label={t("filters.label")}
        className="mb-5 flex flex-wrap items-end gap-3 rounded-2xl border border-hair bg-surface p-4">
        <Field label={t("filters.client")} className="w-72">
          <select name="org" defaultValue={orgId ?? ""} className={input}>
            <option value="">{t("filters.allClients")}</option>
            {orgs.map((o) => <option key={o.id} value={o.id}>{o.name}</option>)}
          </select>
        </Field>
        <label className="flex items-center gap-2 py-2 text-sm">
          <input type="checkbox" name="needs" value="1" defaultChecked={needsReply} className="size-4 accent-blue" />
          {t("filters.needsReply")}
        </label>
        <button type="submit" className={buttonSecondary}>{t("filters.apply")}</button>
        {filtered && <Link href="/team/messages" className="py-2 text-sm text-ink-3 hover:text-ink">{t("filters.clear")}</Link>}
      </form>

      <section aria-label={t("list.label")} className="rounded-2xl border border-hair bg-surface p-2">
        {threads.length === 0 ? (
          <div className="p-4"><Empty>{filtered ? t("emptyFiltered") : t("empty")}</Empty></div>
        ) : (
          <ul className="flex flex-col">
            {threads.map((thread) => <InboxRow key={thread.id} thread={thread} when={stamp(format, thread.lastActivity)} />)}
          </ul>
        )}
      </section>
    </>
  );
}

// One conversation: unread dot, subject, company, the last thing the client
// can see (who wrote it and the start of it), "Needs reply" and the time.
async function InboxRow({ thread, when }: { thread: InboxThread; when: string }) {
  const t = await getTranslations("teamInbox");
  return (
    <li>
      <Link href={`/team/messages/${thread.id}`} data-testid="inbox-row" data-unread={thread.unread ? "true" : "false"}
        className="flex items-center gap-4 rounded-xl px-4 py-3 transition-colors hover:bg-surface-2">
        {/* The blue dot marks something new for this person. */}
        <span className="grid w-2 shrink-0 place-items-center">
          {thread.unread && (
            <span className="size-2 rounded-full bg-blue"><span className="sr-only">{t("list.unread")}</span></span>
          )}
        </span>
        <span className="min-w-0 flex-1">
          <span className="flex items-baseline gap-2">
            <span className={`truncate ${thread.unread ? "font-semibold" : "font-medium"}`}>{thread.subject}</span>
            <span className="shrink-0 truncate text-sm text-ink-3">· {thread.orgName ?? t("list.noClient")}</span>
          </span>
          <span className="mt-0.5 block truncate text-sm text-ink-2">
            {thread.last
              ? t("list.preview", { who: t(`who.${thread.last.kind}`), body: thread.last.body })
              : t("list.noMessages")}
          </span>
        </span>
        {thread.needsReply && <Pill tone="amber">{t("list.needsReply")}</Pill>}
        {thread.status === "closed" && <Pill>{t("list.closed")}</Pill>}
        <span className="w-28 shrink-0 text-right font-mono text-xs text-ink-3">{when}</span>
      </Link>
    </li>
  );
}
