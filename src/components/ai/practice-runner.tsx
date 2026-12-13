"use client";
// The practice run panel on /team/ai/practice (superadmins only).
//
// Pick a job and a model, then either replay a saved set of pretend-visitor
// messages, or type one message as the pretend visitor. The replies show
// here with what each cost; a reply naming a price that is not listed is
// flagged. After a typed message, the next one continues the same practice
// conversation (same model), until "Start over". Nothing here is saved:
// the action answers with the transcript (src/lib/ai/results-actions.ts).
import { useActionState, useState } from "react";
import { useTranslations } from "next-intl";
import type { PracticeState } from "@/lib/ai/results-actions";
import { formatMicroUsd as money } from "@/lib/ai/cost";

type Props = {
  action: (prev: PracticeState | null, form: FormData) => Promise<PracticeState>;
  jobs: string[];
  models: { id: string; name: string }[];
  sets: { id: string; name: string; job: string }[];
  defaultModels: Record<string, string>;   // each job's current model
};

// The team screens' form styles (src/components/team/parts.tsx, which is
// server-only, so they are repeated here).
const input = "w-full rounded-lg border border-hair bg-surface-2 px-3 py-2 text-sm placeholder:text-ink-3 focus:border-blue focus:outline-none";
const button = "inline-flex items-center justify-center rounded-lg bg-blue px-3.5 py-2 text-sm font-medium text-white hover:opacity-90 disabled:opacity-50";
const secondary = "inline-flex items-center justify-center rounded-lg border border-hair bg-surface-2 px-3 py-1.5 text-sm hover:border-ink-3";

export function PracticeRunner({ action, jobs, models, sets, defaultModels }: Props) {
  const t = useTranslations("aiResults.practice");
  const [state, run, pending] = useActionState(action, null);
  const [job, setJob] = useState(jobs[0] ?? "");
  const [model, setModel] = useState(defaultModels[jobs[0] ?? ""] ?? models[0]?.id ?? "");
  // "Start over" forgets the conversation shown below.
  const [fresh, setFresh] = useState(false);
  const shown = fresh || !state ? null : state;
  // Only a typed (not replayed) run on the same job and model is continued.
  const canContinue = !!shown && !shown.error && shown.job === job && shown.modelId === model && !shown.paused;
  const total = shown?.transcript?.reduce((s, e) => s + (e.role === "model" ? e.costMicro : 0), 0) ?? 0;

  return (
    <div className="flex flex-col gap-4">
      <form action={(form) => { setFresh(false); run(form); }} className="grid gap-3 md:grid-cols-2">
        <label className="flex flex-col gap-1">
          <span className="text-xs text-ink-3">{t("job")}</span>
          <select name="job" value={job} className={input}
            onChange={(e) => { setJob(e.target.value); setModel(defaultModels[e.target.value] ?? model); setFresh(true); }}>
            {jobs.map((j) => <option key={j} value={j}>{t(`jobs.${j}`)}</option>)}
          </select>
        </label>
        <label className="flex flex-col gap-1">
          <span className="text-xs text-ink-3">{t("model")}</span>
          <select name="model" value={model} className={input} onChange={(e) => { setModel(e.target.value); setFresh(true); }}>
            {models.map((m) => <option key={m.id} value={m.id}>{m.name}</option>)}
          </select>
        </label>
        <label className="flex flex-col gap-1">
          <span className="text-xs text-ink-3">{t("set")}</span>
          <select name="set" defaultValue="" className={input}>
            <option value="">{t("noSet")}</option>
            {sets.filter((s) => s.job === job).map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
          </select>
        </label>
        <label className="flex flex-col gap-1">
          <span className="text-xs text-ink-3">{t("message")}</span>
          <input name="message" maxLength={2000} className={input} placeholder={t("messageHint")} />
        </label>
        {/* Continuing a typed conversation: its id and the words so far. */}
        {canContinue && shown && !shown.error && (
          <>
            <input type="hidden" name="conversation" value={shown.conversationId ?? ""} />
            <input type="hidden" name="history" value={JSON.stringify(shown.transcript)} />
          </>
        )}
        <div className="flex flex-wrap items-center gap-3 md:col-span-2">
          <button type="submit" className={button} disabled={pending}>{pending ? t("running") : canContinue ? t("send") : t("run")}</button>
          {shown && <button type="button" className={secondary} onClick={() => setFresh(true)}>{t("startOver")}</button>}
          <span className="text-xs text-ink-3">{t("runNote")}</span>
        </div>
      </form>

      {shown?.error && <p role="alert" className="rounded-xl border border-red/40 bg-red/10 px-4 py-2.5 text-sm text-red">{t(`errors.${shown.error}`)}</p>}
      {shown && !shown.error && (
        <section aria-label={t("transcript")} className="rounded-2xl border border-hair bg-bg p-4">
          <ol className="flex flex-col gap-3 text-sm">
            {shown.transcript.map((e, i) => (
              <li key={i} className={e.role === "visitor" ? "self-end max-w-[80%] rounded-xl bg-blue/10 px-3 py-2" : "max-w-[80%] rounded-xl bg-surface-2 px-3 py-2"}>
                <p className="whitespace-pre-wrap">{e.text}</p>
                {e.role === "model" && (
                  <p className="mt-1 font-mono text-[11px] text-ink-3">
                    {e.modelName} · {money(e.costMicro)}{e.firstReplyMs !== null ? ` · ${e.firstReplyMs} ms` : ""}
                    {e.isBackup ? ` · ${t("backup")}` : ""}
                    {e.priceFlag && <span className="ml-1 text-red">· {t("priceFlag")}</span>}
                  </p>
                )}
              </li>
            ))}
          </ol>
          {shown.paused && <p role="status" className="mt-3 text-sm text-amber">{t(`paused.${shown.paused}`)}</p>}
          <p className="mt-3 font-mono text-xs text-ink-3">{t("total", { cost: money(total) })}</p>
        </section>
      )}
    </div>
  );
}
