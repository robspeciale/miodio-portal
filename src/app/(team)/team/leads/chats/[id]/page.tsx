// One website chat (/team/leads/chats/<id>): the conversation word for word,
// and how to reach the visitor. The "a visitor wants to hear from you" alert
// opens this page. A chat the person may not see is shown as "not found".
import Link from "next/link";
import { notFound } from "next/navigation";
import { getFormatter, getTranslations } from "next-intl/server";
import { guardPage } from "@/lib/auth/session";
import { getChat } from "@/lib/intake/team-chats";
import { moment, stamp } from "@/lib/team/format";
import { Empty, PageHeader, Panel } from "@/components/team/parts";
import { ChatPill } from "@/components/intake/chat-pill";
import { BackIcon } from "@/components/client/icons";

export default async function ChatPage({ params }: PageProps<"/team/leads/chats/[id]">) {
  const { id } = await params;
  await guardPage(`/team/leads/chats/${id}`);
  const chat = await getChat(id);
  if (!chat) notFound();
  const t = await getTranslations("intake.chats");
  const format = await getFormatter();
  // Each fact with its label; the empty ones are left out.
  const facts: [string, React.ReactNode][] = [
    [t("name"), chat.name],
    [t("email"), chat.email && <a href={`mailto:${chat.email}`} className="text-blue hover:underline">{chat.email}</a>],
    [t("phone"), chat.phone && <a href={`tel:${chat.phone.replace(/[^\d+]/g, "")}`} className="text-blue hover:underline">{chat.phone}</a>],
    [t("asked"), chat.askedAt && stamp(format, chat.askedAt)],
    [t("review"), chat.reviewAt && moment(format, chat.reviewAt)],
    [t("source"), chat.source],
  ];
  return (
    <>
      <Link href="/team/leads/chats" className="inline-flex items-center gap-1.5 text-sm text-ink-2 hover:text-ink"><BackIcon />{t("back")}</Link>
      <div className="mt-4">
        <PageHeader eyebrow={t("title")} title={chat.name ?? chat.email ?? t("anonymous")} right={
          <div className="flex items-center gap-3">
            <ChatPill status={chat.status} />
            {chat.orgId && <Link href={`/team/leads/${chat.orgId}`} className="text-sm font-medium text-blue hover:underline">{t("lead")}</Link>}
          </div>
        } />
      </div>
      <div className="grid grid-cols-1 items-start gap-5 xl:grid-cols-[minmax(0,1fr)_420px]">
        <Panel title={t("chat")}>
          {chat.transcript.length === 0 ? <Empty>{t("empty")}</Empty> : (
            <ol className="flex flex-col gap-3" data-testid="chat-transcript">
              {chat.transcript.map((e, i) => (
                <li key={i} className={`max-w-[85%] whitespace-pre-wrap break-words rounded-lg px-3 py-2 text-sm ${e.role === "user" ? "self-end bg-blue/10" : "self-start bg-ink/5"}`}>
                  <span className="block text-xs text-ink-3">{e.role === "user" ? t("visitor") : t("assistant")}</span>
                  {e.text}
                  {e.plan && (
                    <div className="mt-2 whitespace-normal border-t border-hair pt-2">
                      <p className="font-medium">{t("yourPlan")}</p>
                      {e.plan.items.map((item) => (
                        <div key={item.offer} className="mt-1">
                          <p>{item.name}</p>
                          <ul className="list-disc pl-5 text-ink-2">{item.does.map((line) => <li key={line}>{line}</li>)}</ul>
                        </div>
                      ))}
                    </div>
                  )}
                </li>
              ))}
            </ol>
          )}
        </Panel>
        <Panel title={t("contact")}>
          {!chat.email && !chat.name ? <Empty>{t("noContact")}</Empty> : null}
          <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-2 text-sm">
            {facts.filter(([, value]) => value).map(([label, value]) => (
              <div key={label} className="contents"><dt className="text-ink-3">{label}</dt><dd className="min-w-0 break-words">{value}</dd></div>
            ))}
          </dl>
          {chat.email && !chat.emailConfirmed && <p className="mt-3 text-xs text-ink-3">{t("unconfirmed")}</p>}
        </Panel>
      </div>
    </>
  );
}
