// One AI Assistant reply in a client thread: an "AI" badge next to the
// name, the reply itself, and under it "What I used", the parts of the
// client's own data the assistant was given (from messages.ai_sources).
// Used by the client's thread page and the team's conversation page.
import { useTranslations } from "next-intl";
import type { AiSource } from "@/lib/assistant/context";

export function AiBadge() {
  const t = useTranslations("assistant.message");
  return (
    <span
      title={t("badgeTitle")}
      className="rounded-md border border-blue/40 px-1.5 py-0.5 font-mono text-[10px] uppercase tracking-[0.15em] text-blue"
    >
      {t("badge")}
    </span>
  );
}

// The "What I used" line. Nothing is shown for an empty list (for example
// the fixed line shown instead of an answer with a price).
export function AiSources({ sources }: { sources: AiSource[] | null }) {
  const t = useTranslations("assistant.message");
  // Help center pages keep their words in the "help" namespace.
  const th = useTranslations("help");
  if (!sources?.length) return null;
  return (
    <p className="text-xs text-ink-3">
      {t("used")}{" "}
      {sources.map((s) => (s.kind === "help" ? th("source", { count: s.count }) : t(`source.${s.kind}`, { count: s.count }))).join(" · ")}
    </p>
  );
}
