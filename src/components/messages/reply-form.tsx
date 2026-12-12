"use client";
// The reply box under a thread. Runs the postMessage server action; the page
// then shows again with the new message. The box clears after sending, and
// keeps the text if sending failed.
import { useActionState } from "react";
import { useTranslations } from "next-intl";
import { postMessage, type ReplyState } from "@/lib/messages/actions";
import { ErrorNote } from "@/components/auth/form-bits";

export function ReplyForm({ threadId }: { threadId: string }) {
  const t = useTranslations("messages");
  const v = useTranslations("viewAs"); // "read only while viewing as the client"
  const [state, action, pending] = useActionState<ReplyState, FormData>(postMessage, {});

  return (
    <form action={action} className="flex flex-col gap-3 rounded-2xl border border-hair bg-surface p-4">
      <input type="hidden" name="thread" value={threadId} />
      <label>
        <span className="sr-only">{t("replyLabel")}</span>
        <textarea
          name="body"
          rows={3}
          required
          maxLength={20000}
          defaultValue={state.body}
          placeholder={t("replyPlaceholder")}
          className="w-full resize-y bg-transparent text-ink placeholder:text-ink-3 focus:outline-none"
        />
      </label>
      {state.error && <ErrorNote>{state.error === "readOnly" ? v("readOnly") : t(`errors.${state.error}`)}</ErrorNote>}
      <div className="flex items-center justify-between gap-3">
        <p className="text-xs text-ink-3">{t("replyHint")}</p>
        <button
          type="submit"
          disabled={pending}
          className="min-h-11 shrink-0 rounded-xl bg-blue px-5 font-medium text-white transition-opacity hover:opacity-90 disabled:opacity-60"
        >
          {pending ? t("sending") : t("send")}
        </button>
      </div>
    </form>
  );
}
