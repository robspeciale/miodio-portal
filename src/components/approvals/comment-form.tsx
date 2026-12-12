"use client";
// A small form that posts a comment on an approval version: a general
// comment, a reply (parentId), or a comment pinned to selected words
// (start/end). It runs the addComment server action.
import { useActionState } from "react";
import { useTranslations } from "next-intl";
import { addComment, type ActionState } from "@/lib/approvals/actions";
import { ErrorNote, inputClass } from "@/components/auth/form-bits";

type Props = {
  versionId: string;
  parentId?: string;
  anchor?: { start: number; end: number };
  label: string;
  placeholder: string;
  // Called after the comment was saved (for example to close the form).
  onDone?: () => void;
  onCancel?: () => void;
  autoFocus?: boolean;
};

export function CommentForm({ versionId, parentId, anchor, label, placeholder, onDone, onCancel, autoFocus }: Props) {
  const t = useTranslations("approvals");
  const v = useTranslations("viewAs"); // "read only while viewing as the client"
  const c = useTranslations("auth.common");
  const [state, action, pending] = useActionState(async (prev: ActionState, form: FormData) => {
    const result = await addComment(prev, form);
    if (result.done) onDone?.();
    return result;
  }, {});

  return (
    <form action={action} className="flex flex-col gap-2">
      <input type="hidden" name="version" value={versionId} />
      {parentId && <input type="hidden" name="parent" value={parentId} />}
      {anchor && (
        <>
          <input type="hidden" name="start" value={anchor.start} />
          <input type="hidden" name="end" value={anchor.end} />
        </>
      )}
      <label className="text-sm text-ink-2">
        <span className={parentId ? "sr-only" : "mb-1 block"}>{label}</span>
        <textarea
          name="body"
          rows={2}
          required
          maxLength={4000}
          autoFocus={autoFocus}
          defaultValue={state.body}
          placeholder={placeholder}
          className={`${inputClass} resize-y text-sm text-ink`}
        />
      </label>
      {state.error && <ErrorNote>{state.error === "readOnly" ? v("readOnly") : t(`errors.${state.error}`)}</ErrorNote>}
      <div className="flex gap-2">
        <button
          type="submit"
          disabled={pending}
          className="min-h-11 rounded-xl bg-blue px-4 text-sm font-medium text-white hover:opacity-90 disabled:opacity-60"
        >
          {pending ? c("working") : parentId ? t("comment.reply") : t("comment.post")}
        </button>
        {onCancel && (
          <button type="button" onClick={onCancel} className="min-h-11 rounded-xl px-4 text-sm text-ink-3 hover:text-ink">
            {t("comment.cancel")}
          </button>
        )}
      </div>
    </form>
  );
}
