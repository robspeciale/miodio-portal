"use client";
// The writing box under a conversation, for the team. Two modes:
//   * "Reply to client": the client sees it, from "The team";
//   * "Internal note": only the team sees it (amber, like the notes above).
// The note mode only shows for people allowed to write notes
// (messages.internal_notes); the database refuses a note from anyone else.
//
// The form is sent by hand (not with <form action>), so after an error the
// chosen mode and the typed text stay as they were.
import { useActionState, useEffect, useRef, useState, startTransition, type FormEvent } from "react";
import { useTranslations } from "next-intl";
import { sendTeamMessage, type TeamReplyState } from "@/lib/team-inbox/actions";
import { ErrorNote } from "@/components/auth/form-bits";

export function TeamComposer({ threadId, canNote }: { threadId: string; canNote: boolean }) {
  const t = useTranslations("teamInbox.composer");
  const e = useTranslations("teamInbox.errors");
  const [state, action, pending] = useActionState<TeamReplyState, FormData>(sendTeamMessage, {});
  const [note, setNote] = useState(false);
  const box = useRef<HTMLTextAreaElement>(null);

  // Clear the box after each successful send.
  useEffect(() => {
    if (state.sent && box.current) box.current.value = "";
  }, [state.sent]);

  function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    startTransition(() => action(data));
  }

  const mode = (on: boolean) =>
    `rounded-lg px-3 py-1.5 text-sm font-medium transition-colors ${
      note === on ? (on ? "bg-amber/15 text-amber" : "bg-surface-2 text-ink") : "text-ink-3 hover:text-ink"
    }`;

  return (
    <form onSubmit={onSubmit}
      className={`flex flex-col gap-3 rounded-2xl border p-4 ${note ? "border-dashed border-amber/50 bg-amber/5" : "border-hair bg-surface"}`}>
      <input type="hidden" name="thread" value={threadId} />
      {note && <input type="hidden" name="note" value="on" />}

      {canNote && (
        <div role="group" aria-label={t("modeLabel")} className="flex gap-1 self-start rounded-xl border border-hair p-1">
          <button type="button" aria-pressed={!note} onClick={() => setNote(false)} className={mode(false)}>{t("reply")}</button>
          <button type="button" aria-pressed={note} onClick={() => setNote(true)} className={mode(true)}>{t("note")}</button>
        </div>
      )}

      <label>
        <span className="sr-only">{note ? t("noteLabel") : t("replyLabel")}</span>
        <textarea ref={box} name="body" rows={3} required maxLength={20000} defaultValue={state.body}
          placeholder={note ? t("notePlaceholder") : t("replyPlaceholder")}
          className="w-full resize-y bg-transparent text-sm text-ink placeholder:text-ink-3 focus:outline-none" />
      </label>
      {state.error && <ErrorNote>{e(state.error)}</ErrorNote>}

      <div className="flex items-center justify-between gap-3">
        <p className={`text-xs ${note ? "text-amber" : "text-ink-3"}`}>{note ? t("noteHint") : t("replyHint")}</p>
        <button type="submit" disabled={pending}
          className={`min-h-10 shrink-0 rounded-xl px-5 text-sm font-medium transition-opacity hover:opacity-90 disabled:opacity-60 ${
            note ? "border border-amber/50 bg-amber/15 text-amber" : "bg-blue text-white"}`}>
          {pending ? t("sending") : note ? t("addNote") : t("send")}
        </button>
      </div>
    </form>
  );
}
