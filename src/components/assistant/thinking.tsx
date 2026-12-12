"use client";
// A quiet "The assistant is thinking" line under a client's newest message,
// while the AI Assistant prepares its answer (it runs after the message is
// saved, so the answer arrives a few seconds later). It asks the server for
// the page again every few seconds until the answer shows, then the page
// no longer renders this line. It gives up after about a minute: a handoff
// or a team reply may come much later.
import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";

const EVERY_MS = 4000;
const GIVE_UP_MS = 60_000;

// since: when the client's message was saved (ISO time).
export function AssistantThinking({ since }: { since: string }) {
  const t = useTranslations("assistant.message");
  const router = useRouter();
  // Decided once, after the first paint: an old message waits for nobody.
  const [waiting, setWaiting] = useState(false);

  useEffect(() => {
    const left = GIVE_UP_MS - (Date.now() - new Date(since).getTime());
    if (left <= 0) return;
    const show = setTimeout(() => setWaiting(true), 0);
    const tick = setInterval(() => router.refresh(), EVERY_MS);
    const stop = setTimeout(() => {
      clearInterval(tick);
      setWaiting(false);
    }, left);
    return () => {
      clearTimeout(show);
      clearInterval(tick);
      clearTimeout(stop);
    };
  }, [since, router]);

  if (!waiting) return null;
  return (
    <p role="status" className="self-start text-sm text-ink-3">
      {t("thinking")}
    </p>
  );
}
