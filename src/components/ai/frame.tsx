// The frame of every AI page (/team/ai/...): the title, the tabs, and the
// message after a change. Superadmins (llm.manage) get every tab;
// readers with ops.view get only Spending and Cost log, read-only.
import type { ReactNode } from "react";
import Link from "next/link";
import { getTranslations } from "next-intl/server";
import { PageHeader } from "@/components/team/parts";
import type { AiErrorKey, AiOkKey } from "@/lib/ai/notices";

export type AiTab = "providers" | "models" | "assignments" | "spending" | "costs" | "prompts"
  | "results" | "split-tests" | "practice";
// The stage 3 tabs keep their words in the "aiResults" namespace.
const RESULTS_TABS: readonly AiTab[] = ["results", "split-tests", "practice"];
const TABS: { key: AiTab; manageOnly: boolean }[] = [
  { key: "spending", manageOnly: false },
  { key: "costs", manageOnly: false },
  { key: "providers", manageOnly: true },
  { key: "models", manageOnly: true },
  { key: "assignments", manageOnly: true },
  { key: "prompts", manageOnly: true }, // the Intake Chat's instructions (words in "intake.prompts")
  { key: "results", manageOnly: true },
  { key: "split-tests", manageOnly: true },
  { key: "practice", manageOnly: true },
];

export async function AiFrame({ tab, manage, notices, children }: {
  tab: AiTab;
  manage: boolean;
  notices?: { ok?: AiOkKey; error?: AiErrorKey };
  children: ReactNode;
}) {
  const t = await getTranslations("ai");
  const ti = await getTranslations("intake.prompts");
  const tr = await getTranslations("aiResults");
  // The Instructions tab keeps its words in the intake namespace, the
  // results tabs in aiResults.
  const label = (key: AiTab) =>
    key === "prompts" ? ti("tab") : RESULTS_TABS.includes(key) ? tr(`tabs.${key}`) : t(`tabs.${key as "spending"}`);
  const summary = (key: AiTab) =>
    key === "prompts" ? ti("summary") : RESULTS_TABS.includes(key) ? tr(`summaries.${key}`) : t(`summaries.${key as "spending"}`);
  return (
    <>
      <PageHeader eyebrow={t("eyebrow")} title={label(tab)} summary={summary(tab)} />
      <nav aria-label={t("tabsLabel")} className="mb-5 flex flex-wrap gap-2">
        {TABS.filter((x) => manage || !x.manageOnly).map((x) => (
          <Link key={x.key} href={`/team/ai/${x.key}`} aria-current={x.key === tab ? "page" : undefined}
            className={`rounded-full border px-3 py-1.5 text-sm ${
              x.key === tab ? "border-blue/50 bg-blue/10 text-blue" : "border-hair text-ink-2 hover:text-ink"}`}>
            {label(x.key)}
          </Link>
        ))}
      </nav>
      {notices?.ok && (
        <p role="status" className="mb-5 rounded-xl border border-blue/40 bg-blue/10 px-4 py-2.5 text-sm">
          {t(`notices.ok.${notices.ok}`)}
        </p>
      )}
      {notices?.error && (
        <p role="alert" className="mb-5 rounded-xl border border-red/40 bg-red/10 px-4 py-2.5 text-sm text-red">
          {t(`notices.error.${notices.error}`)}
        </p>
      )}
      {children}
    </>
  );
}

// Shown instead of a page to someone without the right.
export async function AiNotAllowed() {
  const t = await getTranslations("ai");
  return (
    <>
      <PageHeader eyebrow={t("eyebrow")} title={t("title")} />
      <p className="rounded-2xl border border-hair bg-surface p-6 text-ink-2">{t("notAllowed")}</p>
    </>
  );
}
