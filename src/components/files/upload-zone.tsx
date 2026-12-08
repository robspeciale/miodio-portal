"use client";
// The upload box on the Files screen: drop files on it, or browse.
//
// Each file goes in two steps (see src/lib/files/actions.ts):
//   1. straight from this browser to Supabase Storage, with the person's own
//      session; the storage rules and the bucket's 50 MB / file-type limits
//      decide;
//   2. the recordUpload server action checks the stored file and writes its
//      row. If that fails, the server removes the bytes again; if the call
//      itself never reached the server, this box removes them.
// Files are checked here first (size, type), so a person hears "too big"
// before waiting for an upload that would be refused anyway.
import { useId, useState, type DragEvent } from "react";
import { useTranslations } from "next-intl";
import { createClient } from "@/lib/supabase/client";
import { recordUpload, type FileErrorKey } from "@/lib/files/actions";
import { ACCEPT_ATTRIBUTE, mimeFor, storagePathFor, uploadProblem } from "@/lib/files/rules";
import { UploadIcon } from "./icons";

// The file input's id: the "Upload files" button at the top of the page is a
// label for it, so it opens the same file picker.
export const UPLOAD_INPUT_ID = "file-upload";

type Row = { key: string; name: string; status: "uploading" | "done" | "error"; error?: FileErrorKey | "empty" };

// Turns a storage refusal into one of our error words.
function storageError(error: { status?: number; statusCode?: string; code?: string }): FileErrorKey {
  const status = Number(error.status ?? error.statusCode);
  if (status === 413 || error.code === "EntityTooLarge") return "tooBig";
  if (status === 415 || error.code === "InvalidMimeType") return "badType";
  if (status === 401 || status === 403) return "notAllowed";
  return "generic";
}

export function UploadZone({ orgId, projects }: { orgId: string; projects: { id: string; name: string }[] }) {
  const t = useTranslations("files.upload");
  const e = useTranslations("files.errors");
  const selectId = useId();
  const [projectId, setProjectId] = useState("");
  const [rows, setRows] = useState<Row[]>([]);
  const [dragging, setDragging] = useState(false);

  const update = (key: string, change: Partial<Row>) =>
    setRows((list) => list.map((r) => (r.key === key ? { ...r, ...change } : r)));

  async function uploadOne(file: File) {
    const key = crypto.randomUUID();
    setRows((list) => [{ key, name: file.name, status: "uploading" } as Row, ...list].slice(0, 8));

    const problem = uploadProblem(file);
    if (problem) return update(key, { status: "error", error: problem });

    // Step 1: the bytes, straight to storage, under "<org id>/<random id>/<name>".
    const path = storagePathFor(orgId, key, file.name);
    const storage = createClient().storage.from("org-files");
    const { error } = await storage.upload(path, file, { contentType: mimeFor(file.name)!, upsert: false });
    if (error) return update(key, { status: "error", error: storageError(error) });

    // Step 2: the row.
    try {
      const result = await recordUpload({ orgId, projectId: projectId || null, path, name: file.name });
      update(key, result.ok ? { status: "done" } : { status: "error", error: result.error });
    } catch {
      // The server was never reached (network): take the bytes back out.
      await storage.remove([path]);
      update(key, { status: "error", error: "generic" });
    }
  }

  async function uploadAll(files: FileList | null) {
    // One at a time keeps memory low on phones and the list in order.
    for (const file of Array.from(files ?? [])) await uploadOne(file);
  }

  function onDrop(event: DragEvent) {
    event.preventDefault();
    setDragging(false);
    void uploadAll(event.dataTransfer.files);
  }

  return (
    <div className="flex flex-col gap-3">
      <label
        htmlFor={UPLOAD_INPUT_ID}
        onDragOver={(event) => { event.preventDefault(); setDragging(true); }}
        onDragLeave={() => setDragging(false)}
        onDrop={onDrop}
        className={`flex cursor-pointer items-center gap-3 rounded-2xl border border-dashed px-4 py-4 text-sm text-ink-2 transition-colors sm:px-5 ${
          dragging ? "border-blue bg-blue/10" : "border-hair hover:border-ink-3"
        }`}
      >
        <UploadIcon />
        <span>{t("drop")}</span>
      </label>
      <input id={UPLOAD_INPUT_ID} type="file" multiple accept={ACCEPT_ATTRIBUTE} className="sr-only"
        onChange={(event) => { void uploadAll(event.currentTarget.files); event.currentTarget.value = ""; }} />

      {projects.length > 0 && (
        <div className="flex flex-wrap items-center gap-2 text-sm">
          <label htmlFor={selectId} className="text-ink-3">{t("projectLabel")}</label>
          <select id={selectId} value={projectId} onChange={(event) => setProjectId(event.target.value)}
            className="min-h-9 rounded-lg border border-hair bg-surface-2 px-2 text-ink">
            <option value="">{t("noProject")}</option>
            {projects.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
          </select>
        </div>
      )}

      {/* What happened to each file, read out to screen readers as it changes. */}
      <ul aria-live="polite" className="flex flex-col gap-1 text-sm empty:hidden">
        {rows.map((r) => (
          <li key={r.key} data-testid="upload-status"
            className={r.status === "error" ? "text-red" : r.status === "done" ? "text-ink-2" : "text-ink-3"}>
            {r.status === "uploading" && t("uploading", { name: r.name })}
            {r.status === "done" && t("done", { name: r.name })}
            {r.status === "error" && t("failed", { name: r.name, reason: e(r.error ?? "generic") })}
          </li>
        ))}
      </ul>
    </div>
  );
}
