"use client";
// The small "delete" button on a file row. A first click asks "Delete?",
// a second one deletes (runs the deleteFile server action). The database
// decides whether the person may; the page only shows the button to people
// who probably can.
import { useActionState, useState } from "react";
import { useTranslations } from "next-intl";
import { deleteFile, type FileActionResult } from "@/lib/files/actions";
import { TrashIcon } from "./icons";

export function DeleteFileButton({ fileId, name }: { fileId: string; name: string }) {
  const t = useTranslations("files");
  const [asking, setAsking] = useState(false);
  const [state, action, pending] = useActionState<FileActionResult | null, FormData>(deleteFile, null);

  if (!asking) {
    return (
      <span className="inline-flex items-center gap-2">
        <button type="button" onClick={() => setAsking(true)} aria-label={t("delete.label", { name })}
          className="grid size-9 place-items-center rounded-lg text-ink-3 hover:bg-surface-2 hover:text-red">
          <TrashIcon />
        </button>
      </span>
    );
  }
  return (
    <form action={action} className="inline-flex items-center gap-1 text-sm">
      <input type="hidden" name="file" value={fileId} />
      {state && !state.ok && <span role="alert" className="text-xs text-red">{t(`errors.${state.error}`)}</span>}
      <button type="submit" disabled={pending} className="min-h-9 rounded-lg px-2 font-medium text-red hover:bg-red/10 disabled:opacity-60">
        {t("delete.confirm")}
      </button>
      <button type="button" onClick={() => setAsking(false)} className="min-h-9 rounded-lg px-2 text-ink-3 hover:text-ink">
        {t("delete.cancel")}
      </button>
    </form>
  );
}
