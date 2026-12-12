"use client";
// The assistant panel on the team's conversation page:
//   * the "Assistant on / off" switch for this thread (a team reply turns it
//     off by itself; this is how the team turns it back on);
//   * a banner for each handoff nobody has claimed yet: why the assistant
//     handed over, its short summary, and a "Claim" button.
// Internal notes are not touched here: they keep their own place in the
// conversation and never reach the assistant.
import { useActionState } from "react";
import { useFormatter, useTranslations } from "next-intl";
import { claimHandoff, setAssistant, type PanelState } from "@/lib/assistant/actions";
import type { AssistantPanel } from "@/lib/assistant/queries";

function Switch({ threadId, on }: { threadId: string; on: boolean }) {
  const t = useTranslations("assistant.team");
  const [state, action, pending] = useActionState<PanelState, FormData>(setAssistant, {});
  return (
    <form action={action} className="flex items-center gap-3">
      <input type="hidden" name="thread" value={threadId} />
      <input type="hidden" name="on" value={on ? "false" : "true"} />
      <button
        type="submit" role="switch" aria-checked={on} disabled={pending}
        className={`relative h-6 w-11 shrink-0 rounded-full border transition-colors disabled:opacity-60 ${
          on ? "border-blue bg-blue" : "border-hair bg-surface-2"}`}
      >
        <span className="sr-only">{t("switchLabel")}</span>
        <span aria-hidden="true"
          className={`absolute top-0.5 h-4.5 w-4.5 rounded-full bg-white transition-all ${on ? "left-5.5" : "left-0.5"}`} />
      </button>
      {state.error && <span role="alert" className="text-sm text-red">{t(`errors.${state.error}`)}</span>}
    </form>
  );
}

function ClaimButton({ handoffId }: { handoffId: string }) {
  const t = useTranslations("assistant.team");
  const [state, action, pending] = useActionState<PanelState, FormData>(claimHandoff, {});
  return (
    <form action={action} className="flex items-center gap-3">
      <input type="hidden" name="handoff" value={handoffId} />
      <button type="submit" disabled={pending}
        className="min-h-9 rounded-xl bg-blue px-4 text-sm font-medium text-white hover:opacity-90 disabled:opacity-60">
        {t("claim")}
      </button>
      {state.error && <span role="alert" className="text-sm text-red">{t(`errors.${state.error}`)}</span>}
    </form>
  );
}

export function TeamAssistantPanel({ threadId, panel }: { threadId: string; panel: AssistantPanel }) {
  const t = useTranslations("assistant.team");
  const format = useFormatter();
  const when = (iso: string) => format.dateTime(new Date(iso), { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
  return (
    <section aria-label={t("heading")} className="flex flex-col gap-3">
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-hair bg-surface px-4 py-3">
        <div className="min-w-0">
          <p className="text-sm font-medium">{panel.on ? t("on") : t("off")}</p>
          <p className="text-xs text-ink-3">
            {panel.on ? t("onHint") : panel.pausedAt ? t("offSince", { when: when(panel.pausedAt) }) : t("offHint")}
          </p>
        </div>
        <Switch threadId={threadId} on={panel.on} />
      </div>

      {panel.handoffs.map((h) => (
        <div key={h.id} data-testid="handoff" role="status"
          className="flex flex-wrap items-start justify-between gap-3 rounded-2xl border border-amber/50 bg-amber/10 px-4 py-3">
          <div className="min-w-0 flex-1">
            <p className="text-sm font-medium text-amber">
              {t("handoffTitle", { reason: t(`reason.${h.reason}`) })}{" "}
              <span className="font-normal text-ink-3">{when(h.createdAt)}</span>
            </p>
            <p className="mt-1 whitespace-pre-wrap break-words text-sm">{h.summary}</p>
          </div>
          <ClaimButton handoffId={h.id} />
        </div>
      ))}
    </section>
  );
}
