"use client";
// "Your decision": Approve or Request changes, with an optional note.
// Runs the decideApproval server action, which calls the database function
// public.decide_approval (it stores the person, time, IP address, device and
// version, and can never be edited).
//
// When the item is no longer waiting, the panel shows the decision instead
// (summary, written on the server). Right after approving, the summary
// plays a short mint pulse (skipped for people who turn motion off).
import { useActionState } from "react";
import { useTranslations } from "next-intl";
import { decideApproval, type ActionState } from "@/lib/approvals/actions";
import { ErrorNote, inputClass } from "@/components/auth/form-bits";

type Props = {
  itemId: string;
  version: number;
  waiting: boolean;
  canDecide: boolean;
  canComment: boolean;
  // Shown when the item is not waiting: "Approved by ... on ...".
  summary?: string;
  summaryTone?: "mint" | "amber" | "quiet";
  summaryNote?: string; // the note that came with the decision
};

export function DecidePanel({ itemId, version, waiting, canDecide, canComment, summary, summaryTone, summaryNote }: Props) {
  const t = useTranslations("approvals.decide");
  const e = useTranslations("approvals.errors");
  const v = useTranslations("viewAs"); // "read only while viewing as the client"
  const c = useTranslations("auth.common");
  const [state, action, pending] = useActionState<ActionState, FormData>(decideApproval, {});

  const frame = "rounded-2xl border p-5";

  if (!waiting) {
    const tone =
      summaryTone === "mint" ? "border-mint/40 text-mint" : summaryTone === "amber" ? "border-amber/40 text-amber" : "border-hair text-ink-2";
    return (
      <section aria-labelledby="decision-heading" className={`${frame} bg-surface ${tone} ${
        state.done === "approved" ? "motion-safe:animate-[pulse_0.9s_ease-out_2]" : ""
      }`}>
        <h2 id="decision-heading" className="font-display text-lg font-semibold text-ink">{t("heading")}</h2>
        {state.done && (
          <p role="status" className="mt-2 text-sm">
            {state.done === "approved" ? t("doneApproved") : t("doneChanges")}
          </p>
        )}
        {summary && <p data-testid="decision-summary" className="mt-2 text-sm">{summary}</p>}
        {summaryNote && <p className="mt-2 whitespace-pre-wrap text-sm text-ink-2">{summaryNote}</p>}
      </section>
    );
  }

  if (!canDecide) {
    return (
      <section aria-labelledby="decision-heading" className={`${frame} border-hair bg-surface`}>
        <h2 id="decision-heading" className="font-display text-lg font-semibold">{t("heading")}</h2>
        <p data-testid="decide-read-only" className="mt-2 text-sm text-ink-2">
          {canComment ? t("readOnly") : t("readOnlyNoComment")}
        </p>
      </section>
    );
  }

  return (
    <section aria-labelledby="decision-heading" className={`${frame} border-mint/30 bg-surface`}>
      <h2 id="decision-heading" className="font-display text-lg font-semibold">{t("heading")}</h2>
      <form action={action} className="mt-4 flex flex-col gap-3">
        <input type="hidden" name="item" value={itemId} />
        <label className="text-sm text-ink-2">
          <span className="mb-1 block">{t("noteLabel")}</span>
          <textarea
            name="note"
            rows={2}
            maxLength={4000}
            defaultValue={state.body}
            placeholder={t("notePlaceholder")}
            className={`${inputClass} resize-y text-sm text-ink`}
          />
        </label>
        {state.error && <ErrorNote>{state.error === "readOnly" ? v("readOnly") : e(state.error)}</ErrorNote>}
        {/* Two buttons on one form: the one pressed sends its "decision" value. */}
        <button
          type="submit"
          name="decision"
          value="approved"
          disabled={pending}
          className="inline-flex min-h-12 items-center justify-center gap-2 rounded-xl bg-mint px-4 font-semibold text-bg transition-opacity hover:opacity-90 disabled:opacity-60"
        >
          {pending ? c("working") : t("approve", { n: version })}
        </button>
        <button
          type="submit"
          name="decision"
          value="changes_requested"
          disabled={pending}
          className="inline-flex min-h-12 items-center justify-center gap-2 rounded-xl border border-hair bg-surface-2 px-4 font-medium transition-colors hover:border-ink-3 disabled:opacity-60"
        >
          {t("requestChanges")}
        </button>
        <p className="text-xs text-ink-3">{t("evidence")}</p>
      </form>
    </section>
  );
}
