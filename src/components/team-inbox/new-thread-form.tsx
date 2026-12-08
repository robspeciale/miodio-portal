"use client";
// The "new conversation" form: which client, a subject and the first
// message. On success the server action opens the new conversation; on an
// error the form stays as it was, with the message above the button.
// It is sent by hand (not with <form action>), so the chosen client in the
// list does not jump back to "Choose a client" after an error.
import { useActionState, startTransition, type FormEvent } from "react";
import Link from "next/link";
import { useTranslations } from "next-intl";
import { startTeamThread, type StartThreadState } from "@/lib/team-inbox/actions";
import { ErrorNote } from "@/components/auth/form-bits";
import { Field, buttonPrimary, input } from "@/components/team/parts";

type Org = { id: string; name: string };

export function NewThreadForm({ orgs, initialOrg }: { orgs: Org[]; initialOrg?: string }) {
  const t = useTranslations("teamInbox.new");
  const e = useTranslations("teamInbox.errors");
  const [state, action, pending] = useActionState<StartThreadState, FormData>(startTeamThread, {});

  function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    startTransition(() => action(data));
  }

  return (
    <form onSubmit={onSubmit} className="flex flex-col gap-4 rounded-2xl border border-hair bg-surface p-5">
      <Field label={t("client")}>
        <select name="org" required defaultValue={state.org ?? initialOrg ?? ""} className={input}>
          <option value="" disabled>{t("chooseClient")}</option>
          {orgs.map((o) => <option key={o.id} value={o.id}>{o.name}</option>)}
        </select>
      </Field>
      <Field label={t("subject")}>
        <input name="subject" required maxLength={200} defaultValue={state.subject} placeholder={t("subjectPlaceholder")} className={input} />
      </Field>
      <Field label={t("body")}>
        <textarea name="body" required rows={5} maxLength={20000} defaultValue={state.body}
          placeholder={t("bodyPlaceholder")} className={`${input} resize-y`} />
      </Field>
      {state.error && <ErrorNote>{e(state.error)}</ErrorNote>}
      <div className="flex items-center gap-3">
        <button type="submit" disabled={pending} className={`${buttonPrimary} disabled:opacity-60`}>
          {pending ? t("sending") : t("submit")}
        </button>
        <Link href="/team/messages" className="text-sm text-ink-3 hover:text-ink">{t("cancel")}</Link>
      </div>
    </form>
  );
}
