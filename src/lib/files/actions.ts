"use server";
// Server actions for the Files screen: recording an upload, and deleting a
// file. They run on our server with the person's own sign-in cookies, so the
// database and the storage rules apply that person's own rights.
//
// How an upload works, in two steps:
//   1. The browser sends the bytes straight to Supabase Storage, with the
//      person's own session (src/components/files/upload-zone.tsx). The
//      storage rules decide: files.use for the organization whose id is the
//      first folder of the path, never while viewing as a client, and the
//      bucket's own 50 MB and file-type limits.
//   2. recordUpload (below) checks the stored file and writes its row in the
//      files table.
// If step 2 fails, it removes the stored bytes again, so no file is left
// without a row. A row is only ever written for bytes that are really
// stored, so there is never a row without a file. (Known gap: if the browser
// closes between the two steps, the bytes stay with no row. Only the
// uploader's own company can reach them, and the stage 3 clean-up job is the
// place to sweep such leftovers.)
//
// Each action returns a small state with an error KEY (words live in
// messages/en.json under files.errors), never raw text.
import { createHash } from "node:crypto";
import { refresh } from "next/cache";
import { getAuth } from "@/lib/auth/session";
import { isUuid } from "@/lib/approvals/queries";
import { MAX_FILE_BYTES, isStoragePathFor, mimeFor } from "./rules";
import { alertAfter } from "@/lib/alerts/dispatch";

const BUCKET = "org-files";

export type FileErrorKey = "notAllowed" | "tooBig" | "badType" | "notFound" | "inUse" | "generic";
export type FileActionResult = { ok: true } | { ok: false; error: FileErrorKey };

// Step 2 of an upload. The browser sends what it stored: the organization,
// the optional project, the storage path and the file's real name.
export async function recordUpload(input: {
  orgId: string;
  projectId: string | null;
  path: string;
  name: string;
}): Promise<FileActionResult> {
  const name = typeof input.name === "string" ? input.name.trim() : "";
  if (!isUuid(input.orgId) || (input.projectId !== null && !isUuid(input.projectId))) return { ok: false, error: "generic" };
  if (typeof input.path !== "string" || !isStoragePathFor(input.orgId, input.path)) return { ok: false, error: "generic" };
  if (!name || name.length > 255) return { ok: false, error: "generic" };
  const mime = mimeFor(name);

  const { supabase, claims, state } = await getAuth();
  const storage = supabase.storage.from(BUCKET);
  // A path that already has its row (the same upload sent twice): change
  // nothing, so the bytes of a recorded file are never removed below.
  const { data: existing, error: lookupError } = await supabase.from("files").select("id").eq("storage_path", input.path).maybeSingle();
  if (lookupError || existing) return { ok: false, error: "generic" };
  // Removes the stored bytes when this step cannot finish.
  const undo = async (error: FileErrorKey): Promise<FileActionResult> => {
    await storage.remove([input.path]);
    return { ok: false, error };
  };
  if (!mime) return undo("badType");

  // Read the stored file back, as this person (the storage rules apply), to
  // learn its real size and type and to take its fingerprint (SHA-256).
  // Nothing the browser says about the file is trusted.
  const { data: blob, error: readError } = await storage.download(input.path);
  if (readError || !blob) return { ok: false, error: "notFound" };
  if (blob.size > MAX_FILE_BYTES) return undo("tooBig");
  if (blob.type.split(";")[0].trim().toLowerCase() !== mime) return undo("badType");
  const bytes = Buffer.from(await blob.arrayBuffer());
  const sha256 = createHash("sha256").update(bytes).digest("hex");

  // The row. The database checks files.use and writes the audit entry; the
  // uploader is always the signed-in person (the column's default).
  const { error } = await supabase.from("files").insert({
    org_id: input.orgId,
    project_id: input.projectId,
    name,
    size_bytes: bytes.length,
    mime_type: mime,
    sha256,
    storage_path: input.path,
  });
  if (error) {
    // 23505: a row for this path appeared in the meantime (the same upload
    // recorded twice at once). Keep the bytes: they belong to that row.
    if (error.code === "23505") return { ok: false, error: "generic" };
    return undo(error.code === "42501" ? "notAllowed" : "generic");
  }
  // A file from the team: tell the company's people, after the answer.
  alertAfter({
    type: "teamFile", orgId: input.orgId, actorIsStaff: state.staffRole !== null,
    actorId: (claims?.sub as string | undefined) ?? null,
  });
  refresh();
  return { ok: true };
}

// Deletes a file: first its row, then its bytes. The database decides who
// may (your own file with files.use, or any file with files.delete; never
// while viewing as a client). In that order a failure never leaves a row
// pointing at missing bytes. (Known gap: if removing the bytes fails after
// the row is gone, the bytes stay in the bucket with no row.)
export async function deleteFile(_prev: FileActionResult | null, form: FormData): Promise<FileActionResult> {
  const fileId = String(form.get("file") ?? "");
  if (!isUuid(fileId)) return { ok: false, error: "generic" };

  const { supabase } = await getAuth();
  const { data: deleted, error } = await supabase.from("files").delete().eq("id", fileId).select("storage_path");
  if (error) {
    // 23503: an approval version still uses this file.
    if (error.code === "23503") return { ok: false, error: "inUse" };
    return { ok: false, error: error.code === "42501" ? "notAllowed" : "generic" };
  }
  // Row-level security hides rows a person may not delete: nothing deleted.
  const row = (deleted as { storage_path: string }[] | null)?.[0];
  if (!row) return { ok: false, error: "notAllowed" };

  await supabase.storage.from(BUCKET).remove([row.storage_path]);
  refresh();
  return { ok: true };
}
