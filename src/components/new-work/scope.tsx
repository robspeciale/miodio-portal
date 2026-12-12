// The draft scope of a new-work request, as a short list of labelled parts
// (title, summary, task, tools, volume, deadline, the proposed offer and
// why). Used beside the client's interview and on the team's request page.
// It never shows a price: the scope holds none, and the offer is shown by
// name only.
import { getTranslations } from "next-intl/server";
import type { Scope } from "@/lib/new-work/format";

const PARTS = ["summary", "task", "tools", "volume", "deadline"] as const;

export async function ScopeList({ scope, offerNames }: { scope: Scope; offerNames: Record<string, string> }) {
  const t = await getTranslations("newWork.scope");
  const shown = PARTS.filter((k) => scope[k]);
  if (!scope.title && shown.length === 0 && !scope.offer) return <p className="text-sm text-ink-3">{t("empty")}</p>;
  return (
    <dl className="flex flex-col gap-3 text-sm">
      {scope.title && <dd className="font-display text-base font-semibold">{scope.title}</dd>}
      {shown.map((k) => (
        <div key={k}>
          <dt className="font-mono text-[11px] uppercase tracking-[0.15em] text-ink-3">{t(k)}</dt>
          <dd className="mt-0.5 whitespace-pre-wrap text-ink-2">{scope[k]}</dd>
        </div>
      ))}
      {scope.offer && (
        <div>
          <dt className="font-mono text-[11px] uppercase tracking-[0.15em] text-ink-3">{t("offer")}</dt>
          <dd className="mt-0.5 text-ink">{offerNames[scope.offer] ?? scope.offer}</dd>
          {scope.offer_reason && <dd className="mt-0.5 text-ink-2">{scope.offer_reason}</dd>}
          <dd className="mt-1 text-xs text-ink-3">{t("quotedByTeam")}</dd>
        </div>
      )}
    </dl>
  );
}
