// One conversation, as the team sees it (/team/messages/<thread id>):
// every message, oldest first, INCLUDING the team's internal notes, which
// are drawn in amber with a "Team only" tag. The database never gives those
// notes to a client (policy "messages: read", migration ..._0400), and the
// client's own page asks only for messages that are not notes.
//
// Below the messages: the writing box (reply to the client, or an internal
// note for people allowed to write notes). Opening the page marks the
// conversation read for this team member.
import Link from "next/link";
import { getFormatter, getTranslations } from "next-intl/server";
import { guardPage } from "@/lib/auth/session";
import { getTeamThread, type TeamMessage, type TeamThread } from "@/lib/team-inbox/queries";
import { stamp } from "@/lib/team/format";
import { Pill } from "@/components/team/parts";
import { TeamComposer } from "@/components/team-inbox/composer";
import { TeamMarkRead } from "@/components/team-inbox/mark-read";
import { BackIcon } from "@/components/client/icons";
import { getAssistantPanel } from "@/lib/assistant/queries";
import { TeamAssistantPanel } from "@/components/assistant/team-panel";
import { Avatar, TeamMark } from "@/components/people/avatar";
import { getPhotos } from "@/lib/profile/queries";
import { AiBadge } from "@/components/assistant/ai-message";

export default async function TeamThreadPage({ params }: PageProps<"/team/messages/[id]">) {
  const { id } = await params;
  const { claims, email } = await guardPage(`/team/messages/${id}`);
  const me = (claims?.sub as string | undefined) ?? null;
  const t = await getTranslations("teamInbox.thread");
  const c = await getTranslations("teamInbox.composer");
  const format = await getFormatter();
  const [thread, panel] = await Promise.all([getTeamThread(id), getAssistantPanel(id)]);

  const back = (
    <Link href="/team/messages" className="inline-flex items-center gap-1.5 text-sm text-ink-2 hover:text-ink">
      <BackIcon />
      {t("back")}
    </Link>
  );

  if (!thread) {
    return (
      <>
        {back}
        <p className="mt-4 rounded-2xl border border-hair bg-surface p-6 text-ink-2">{t("notFound")}</p>
      </>
    );
  }

  // The name over each message. The team sees real names; the client's
  // screen shows every team message as "The team" instead.
  function who(m: TeamMessage, th: TeamThread) {
    if (m.kind === "assistant" || m.kind === "system") return t(m.kind);
    if (m.authorId && m.authorId === me) return t("you");
    if (m.kind === "staff") return (m.authorId && th.staffNames[m.authorId]) || t("someoneOnTeam");
    return (m.authorId && th.clientNames[m.authorId]) || t("client");
  }

  // The round picture beside a message: the writer's photo, or their initials.
  const photos = await getPhotos(thread.messages.map((m) => m.authorId));
  function picture(m: TeamMessage, th: TeamThread, size?: string) {
    if (m.kind === "assistant") return <TeamMark />;
    // Their real name, so your own initials are yours and not "Y" for "You".
    const known = m.authorId && (th.staffNames[m.authorId] || th.clientNames[m.authorId]);
    const name = known || (m.authorId === me ? email.split("@")[0] : who(m, th));
    return <Avatar name={name} photo={m.authorId && photos[m.authorId]} className={size} />;
  }

  return (
    <div className="mx-auto flex w-full max-w-4xl flex-col gap-5">
      {back}
      <header className="flex flex-wrap items-center gap-3 border-b border-hair pb-4">
        <div className="min-w-0 flex-1">
          <h1 className="truncate font-display text-2xl font-semibold tracking-tight">{thread.subject}</h1>
          <p className="mt-1 text-sm text-ink-2">
            <Link href={`/team/clients/${thread.orgId}`} className="hover:text-blue">{thread.orgName ?? t("workspace")}</Link>
          </p>
        </div>
        {thread.status === "closed" && <Pill>{t("closed")}</Pill>}
      </header>

      {/* The AI Assistant: on/off switch and handoffs waiting for a person. */}
      {panel && <TeamAssistantPanel threadId={thread.id} panel={panel} />}

      {thread.messages.length === 0 && <p className="text-ink-3">{t("noMessages")}</p>}
      <ol className="flex flex-col gap-5">
        {thread.messages.map((m) => {
          // Automatic notices: a quiet line in the middle.
          if (m.kind === "system") {
            return (
              <li key={m.id} data-testid="team-message" className="self-center rounded-full border border-hair px-4 py-1.5 text-center text-sm text-ink-2">
                {m.body} · <span className="text-ink-3">{stamp(format, m.createdAt)}</span>
              </li>
            );
          }
          // Internal notes: full width, amber and dashed, with the "Team only" tag.
          if (m.internal) {
            return (
              <li key={m.id} data-testid="internal-note" className="rounded-2xl border border-dashed border-amber/50 bg-amber/10 px-4 py-3">
                <p className="mb-1.5 flex flex-wrap items-center gap-2 text-sm">
                  <span className="rounded-md border border-amber/40 px-1.5 py-0.5 font-mono text-[10px] uppercase tracking-[0.15em] text-amber">
                    {t("internalTag")}
                  </span>
                  {picture(m, thread, "size-6 text-[10px]")}
                  <span className="font-medium">{who(m, thread)}</span>
                  <span className="text-ink-3">{stamp(format, m.createdAt)}</span>
                </p>
                <p className="whitespace-pre-wrap break-words">{m.body}</p>
              </li>
            );
          }
          // The team's replies on the right, the client's messages on the left.
          const team = m.kind === "staff";
          return (
            <li key={m.id} data-testid="team-message"
              className={`flex max-w-[95%] gap-2.5 sm:max-w-[80%] ${team ? "flex-row-reverse self-end" : "self-start"}`}>
              {picture(m, thread)}
              <div className={`flex min-w-0 flex-col gap-1 ${team ? "items-end" : "items-start"}`}>
                <span className="flex items-center gap-2 text-sm">
                  <span className="font-medium">{who(m, thread)}</span>
                  {m.kind === "assistant" && <AiBadge />}
                  <span className="text-ink-3">{stamp(format, m.createdAt)}</span>
                </span>
                <p className={`whitespace-pre-wrap break-words rounded-2xl border px-4 py-3 ${
                  team ? "border-blue/40 bg-blue/15" : "border-hair bg-surface"}`}>
                  {m.body}
                </p>
                {team && <span className="text-xs text-ink-3">{t(m.authorId && photos[m.authorId] ? "shownAsPhoto" : "shownAs")}</span>}
              </div>
            </li>
          );
        })}
      </ol>

      {thread.may.reply ? (
        <TeamComposer threadId={thread.id} canNote={thread.may.note} />
      ) : (
        <p className="rounded-2xl border border-hair bg-surface p-4 text-sm text-ink-2">{c("readOnly")}</p>
      )}
      <TeamMarkRead threadId={thread.id} latest={thread.messages.at(-1)?.createdAt ?? null} />
    </div>
  );
}
