// Messages (mockup 05, without the AI assistant, which comes in stage 2):
// the list of conversations with the team, newest activity first, with a
// dot on the ones that have something new.
import { getTranslations } from "next-intl/server";
import { guardPage } from "@/lib/auth/session";
import { listThreads } from "@/lib/messages/queries";
import { ThreadList } from "@/components/messages/thread-list";

export default async function MessagesPage() {
  const { claims } = await guardPage("/messages");
  const t = await getTranslations("messages");
  const threads = await listThreads();

  return (
    <main className="mx-auto flex w-full max-w-3xl flex-col gap-6 px-4 py-6 sm:px-6 sm:py-8">
      <header>
        <p className="font-mono text-xs uppercase tracking-widest text-ice">{t("eyebrow")}</p>
        <h1 className="mt-2 font-display text-2xl font-semibold tracking-tight sm:text-3xl">{t("title")}</h1>
      </header>
      <ThreadList threads={threads} me={(claims?.sub as string | undefined) ?? null} />
    </main>
  );
}
