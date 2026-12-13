// Small pieces shared by the AI Results, Split tests and Practice screens:
// a plain CSS bar for a rate, and the message after a change.
import { getTranslations } from "next-intl/server";
import type { ResultsErrorKey, ResultsOkKey } from "@/lib/ai/results-notices";
import { CssSize } from "@/components/charts/css-size";

// A rate (0 to 1) as a percent with a thin bar under it. null = nothing to
// count yet ("–").
export function RateBar({ value, label, tone = "blue" }: { value: number | null; label: string; tone?: "blue" | "amber" }) {
  if (value === null) return <span className="text-ink-3">–</span>;
  const percent = Math.round(value * 1000) / 10;
  const color = tone === "amber" ? "bg-amber" : "bg-blue";
  return (
    <span className="block min-w-20">
      <span className="font-mono">{percent}%</span>
      <span className="mt-1 block h-1.5 rounded-full bg-surface-2" role="meter" aria-valuemin={0} aria-valuemax={100}
        aria-valuenow={percent} aria-label={label}>
        <CssSize percent={percent} className={`block h-1.5 rounded-full ${color}`} />
      </span>
    </span>
  );
}

// The message after a change (words in aiResults.notices).
export async function ResultsNotices({ ok, error }: { ok?: ResultsOkKey; error?: ResultsErrorKey }) {
  const t = await getTranslations("aiResults.notices");
  return (
    <>
      {ok && (
        <p role="status" className="mb-5 rounded-xl border border-blue/40 bg-blue/10 px-4 py-2.5 text-sm">{t(`ok.${ok}`)}</p>
      )}
      {error && (
        <p role="alert" className="mb-5 rounded-xl border border-red/40 bg-red/10 px-4 py-2.5 text-sm text-red">
          {t(`error.${error}`)}
        </p>
      )}
    </>
  );
}
