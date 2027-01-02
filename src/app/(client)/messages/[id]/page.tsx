// One conversation (mockup 05): the messages, oldest first, and a reply
// box. AI Assistant replies carry an "AI" badge and a "What I used" line. Staff-only internal notes are never shown here: the
// database does not send them to clients, and the query asks only for
// messages that are not notes.
//
// Layout: on a phone, the thread fills the screen with a link back to the
// list. On a wide screen the list sits on the left.
import Link from "next/link";
import { getFormatter, getLocale, getTranslations } from "next-intl/server";
import { guardPage } from "@/lib/auth/session";
import { authorLabel } from "@/lib/approvals/queries";
import { getThread, listThreads, type Message } from "@/lib/messages/queries";
import { ThreadList } from "@/components/messages/thread-list";
import { ReplyForm } from "@/components/messages/reply-form";
import { MarkRead } from "@/components/messages/mark-read";
import { AiBadge, AiSources } from "@/components/assistant/ai-message";
import { Avatar, TeamMark } from "@/components/people/avatar";
import { getPhotos } from "@/lib/profile/queries";
import { AssistantThinking } from "@/components/assistant/thinking";
import { AiNotice, AiSavedLabel } from "@/components/assistant/ai-notice";
import { agreedToAiNotice } from "@/lib/ai-notice/agreement";
import type { Locale } from "@/i18n/locales";

export default async function ThreadPage({ params }: PageProps<"/messages/[id]">) {
  const { id } = await params;
  const { claims, email, state } = await guardPage(`/messages/${id}`);
  const me = (claims?.sub as string | undefined) ?? null;
  const t = await getTranslations("messages");
  const format = await getFormatter();
  const tn = await getTranslations("assistant.notice");
  const locale = (await getLocale()) as Locale;
  const [thread, threads, agreed] = await Promise.all([getThread(id), listThreads(), agreedToAiNotice()]);

  const back = (
    <Link href="/messages" className="text-sm text-ice hover:underline lg:hidden">
      <span aria-hidden="true">← </span>{t("backToList")}
    </Link>
  );

  if (!thread) {
    return (
      <main className="mx-auto flex w-full max-w-3xl flex-col gap-4 px-4 py-6 sm:px-6">
        {back}
        <p className="rounded-2xl border border-hair bg-surface p-6 text-ink-2">{t("notFound")}</p>
      </main>
    );
  }

  // "You", a colleague's name, "The team", "Assistant" or "MioDio".
  function who(m: Message) {
    if (m.kind === "assistant" || m.kind === "system") return t(`who.${m.kind}`);
    if (m.kind === "staff") return t("who.team");
    const label = authorLabel(thread!.authors, m.authorId);
    if (label.kind === "member") return label.name ?? t("who.member");
    return t(label.kind === "self" ? "who.self" : "who.member");
  }
  // The round picture beside a message: the person's photo, or their initials.
  // The team shows the MioDio mark when the writer has no photo, because
  // clients see "The team" and never a team member's name. The database only
  // gives a client the photos of their own company and of the team members
  // they deal with.
  const photos = await getPhotos(thread.messages.map((m) => m.authorId));
  function picture(m: Message) {
    const photo = m.authorId && photos[m.authorId];
    if (m.kind === "assistant" || (m.kind === "staff" && !photo)) return <TeamMark />;
    const name = (m.authorId && thread!.authors.members[m.authorId]) || (m.authorId === me ? email.split("@")[0] : who(m));
    return <Avatar name={name} photo={photo} />;
  }
  const when = (iso: string) =>
    format.dateTime(new Date(iso), { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });

  return (
    <main className="mx-auto grid w-full max-w-[1400px] gap-5 px-4 py-6 sm:px-6 lg:grid-cols-[340px_minmax(0,1fr)] lg:py-8">
      <div className="hidden lg:block">
        <ThreadList threads={threads} me={me} activeId={thread.id} />
      </div>

      <section aria-labelledby="thread-heading" className="flex min-w-0 flex-col gap-5">
        {back}
        <header className="flex flex-wrap items-center gap-3 border-b border-hair pb-4">
          <h1 id="thread-heading" className="font-display text-xl font-semibold tracking-tight sm:text-2xl">
            {thread.subject}
          </h1>
          {thread.status === "closed" && (
            <span className="rounded-full border border-hair px-2.5 py-0.5 text-sm text-ink-3">{t("closed")}</span>
          )}
          {thread.assistantOn && <AiSavedLabel locale={locale} />}
        </header>

        {thread.messages.length === 0 && <p className="text-ink-3">{t("noMessages")}</p>}
        <ol className="flex flex-col gap-5">
          {thread.messages.map((m) => {
            // Automatic notices sit in the middle, as a quiet line.
            if (m.kind === "system") {
              return (
                <li key={m.id} data-testid="message" className="self-center rounded-full border border-hair px-4 py-1.5 text-center text-sm text-ink-2">
                  {m.body} · <span className="text-ink-3">{when(m.createdAt)}</span>
                </li>
              );
            }
            // The person's own messages on the right, everyone else's on the left.
            const mine = m.kind === "client" && m.authorId === me;
            return (
              <li key={m.id} data-testid="message" className={`flex max-w-[95%] gap-2.5 sm:max-w-[80%] ${mine ? "flex-row-reverse self-end" : "self-start"}`}>
                {picture(m)}
                <div className={`flex min-w-0 flex-col gap-1 ${mine ? "items-end" : "items-start"}`}>
                  <span className="flex items-center gap-2 text-sm">
                    <span className="font-medium">{who(m)}</span>
                    {m.kind === "assistant" && <AiBadge />}
                    <span className="text-ink-3">{when(m.createdAt)}</span>
                  </span>
                  <p
                    className={`whitespace-pre-wrap break-words rounded-2xl border px-4 py-3 ${
                      mine ? "border-blue/40 bg-blue/15" : "border-hair bg-surface"
                    }`}
                  >
                    {m.body}
                  </p>
                  {m.kind === "assistant" && <AiSources sources={m.sources} />}
                </div>
              </li>
            );
          })}
        </ol>
        {/* This person wrote last, the assistant is on and they agreed to it: its answer is coming. */}
        {thread.assistantOn && agreed && thread.messages.at(-1)?.kind === "client" && thread.messages.at(-1)?.authorId === me && (
          <AssistantThinking since={thread.messages.at(-1)!.createdAt} />
        )}

        {/* With the assistant on, people first agree to the AI notice. After
            "Not now" they write to the team as usual. (A superadmin viewing
            as the client can change nothing, so there is nothing to ask.) */}
        {thread.canPost && thread.assistantOn && !agreed && !state.viewingAs ? (
          <AiNotice locale={locale} declined={tn("declinedMessages")}><ReplyForm threadId={thread.id} /></AiNotice>
        ) : thread.canPost ? (
          <ReplyForm threadId={thread.id} />
        ) : (
          <p className="rounded-2xl border border-hair bg-surface p-4 text-sm text-ink-2">{t("readOnly")}</p>
        )}
        <MarkRead threadId={thread.id} latest={thread.messages.at(-1)?.createdAt ?? null} />
      </section>
    </main>
  );
}
