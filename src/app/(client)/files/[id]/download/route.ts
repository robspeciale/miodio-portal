// Download one file: GET /files/<file id>/download.
//
// Files sit in a private storage bucket, so there is no lasting link to them.
// Here, on our server and as the signed-in person:
//   1. public.file_download checks they may read the file and records the
//      download in the audit log (migration 20261208001400);
//   2. Supabase Storage makes a link that works for 60 seconds (the storage
//      rules check the person again), and the browser is sent to it.
// A file that does not exist and a file the person may not read get the
// same "not found" answer, so ids cannot be probed.
import type { NextRequest } from "next/server";
import { getAuth } from "@/lib/auth/session";
import { isUuid } from "@/lib/approvals/queries";

const LINK_SECONDS = 60;

export async function GET(_request: NextRequest, ctx: RouteContext<"/files/[id]/download">) {
  const { id } = await ctx.params;
  const notFound = () => new Response("Not found", { status: 404, headers: { "cache-control": "no-store" } });
  if (!isUuid(id)) return notFound();

  const { supabase, state } = await getAuth();
  if (!state.signedIn) return notFound();

  const { data, error } = await supabase.rpc("file_download", { p_file: id });
  const file = (data as { storage_path: string; name: string }[] | null)?.[0];
  if (error || !file) return notFound();

  // "download: name" makes the browser save the file under its real name.
  const { data: link, error: linkError } = await supabase.storage
    .from("org-files")
    .createSignedUrl(file.storage_path, LINK_SECONDS, { download: file.name });
  if (linkError || !link?.signedUrl) return notFound();

  return new Response(null, { status: 303, headers: { location: link.signedUrl, "cache-control": "no-store" } });
}
