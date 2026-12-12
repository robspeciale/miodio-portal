"use client";
// The "start viewing as a client" form: pick a company, type a reason
// (10 to 500 characters), start. Runs the startViewAs server action, which
// opens the client's home on success.
import { startTransition, useActionState } from "react";
import { useTranslations } from "next-intl";
import { startViewAs, type StartState } from "@/lib/view-as/actions";
import { ErrorNote, inputClass } from "@/components/auth/form-bits";

type Company = { id: string; name: string; status: string };

export function StartForm({ companies }: { companies: Company[] }) {
  const t = useTranslations("viewAs.page");
  const [state, action, pending] = useActionState<StartState, FormData>(startViewAs, {});

  return (
    // Submitted by hand instead of <form action>: React clears a form after an
    // action runs, which would drop the chosen company when the server sends
    // back an error (for example a reason that is too short).
    <form
      onSubmit={(e) => {
        e.preventDefault();
        const data = new FormData(e.currentTarget);
        startTransition(() => action(data));
      }}
      className="flex flex-col gap-5 rounded-2xl border border-hair bg-surface p-6">
      <h2 className="font-display text-lg font-semibold">{t("startTitle")}</h2>
      <label className="flex flex-col gap-2">
        <span className="text-sm font-medium">{t("companyLabel")}</span>
        <select name="org" required defaultValue={state.org ?? ""} className={inputClass}>
          <option value="" disabled>{t("companyPlaceholder")}</option>
          {companies.map((c) => (
            <option key={c.id} value={c.id}>{t("companyOption", { name: c.name, status: c.status })}</option>
          ))}
        </select>
      </label>
      <label className="flex flex-col gap-2">
        <span className="text-sm font-medium">{t("reasonLabel")}</span>
        <textarea name="reason" required minLength={10} maxLength={500} rows={3}
          defaultValue={state.reason} placeholder={t("reasonPlaceholder")} className={inputClass} />
        <span className="text-xs text-ink-3">{t("reasonHint")}</span>
      </label>
      {state.error && <ErrorNote>{t(`errors.${state.error}`)}</ErrorNote>}
      <ul className="list-disc space-y-1 pl-5 text-sm text-ink-2">
        <li>{t("rule1")}</li>
        <li>{t("rule2")}</li>
        <li>{t("rule3")}</li>
      </ul>
      <div>
        <button type="submit" disabled={pending}
          className="rounded-xl bg-blue px-5 py-3 font-medium text-white transition-opacity hover:opacity-90 disabled:opacity-60">
          {pending ? t("starting") : t("start")}
        </button>
      </div>
    </form>
  );
}
