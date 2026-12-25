// Website chats (/team/leads/chats): every conversation from the chat on
// miodiollc.com, also the ones where the visitor never left an email. Who
// sees which chat is decided by the database (src/lib/intake/team-chats.ts).
import Link from "next/link";
import { getFormatter, getTranslations } from "next-intl/server";
import { guardPage } from "@/lib/auth/session";
import { listChats } from "@/lib/intake/team-chats";
import { stamp } from "@/lib/team/format";
import { DataTable } from "@/components/team/data-table";
import { Empty, PageHeader, Panel } from "@/components/team/parts";
import { ChatPill } from "@/components/intake/chat-pill";
import { BackIcon } from "@/components/client/icons";

export default async function ChatsPage() {
  await guardPage("/team/leads/chats");
  const t = await getTranslations("intake.chats");
  const back = await getTranslations("team.lead");
  const format = await getFormatter();
  const chats = await listChats();
  return (
    <>
      <Link href="/team/leads" className="inline-flex items-center gap-1.5 text-sm text-ink-2 hover:text-ink"><BackIcon />{back("back")}</Link>
      <div className="mt-4"><PageHeader eyebrow={t("eyebrow")} title={t("title")} summary={t("summary")} /></div>
      <Panel>
        {chats.length === 0 ? <Empty>{t("none")}</Empty> : (
          <DataTable caption={t("title")} testId="chats-table"
            columns={[
              { label: t("columns.visitor") }, { label: t("columns.first"), cellClass: "py-3 text-ink-2" },
              { label: t("columns.status") },
              { label: t("columns.last"), align: "right", cellClass: "py-3 font-mono text-xs text-ink-3" },
            ]}
            rows={chats.map((c) => ({
              key: c.id, className: "align-middle",
              sort: [c.name ?? c.email, c.first, t(`status.${c.status}`), c.lastActivity],
              text: [c.name, c.email, c.first, t(`status.${c.status}`)].filter(Boolean).join(" "),
              cells: [
                <Link key="v" href={`/team/leads/chats/${c.id}`} className="font-medium hover:text-blue">{c.name ?? c.email ?? t("anonymous")}</Link>,
                <span key="f" className="line-clamp-2 max-w-md break-words">{c.first}</span>,
                <ChatPill key="s" status={c.status} />,
                stamp(format, c.lastActivity),
              ],
            }))}
          />
        )}
      </Panel>
    </>
  );
}
