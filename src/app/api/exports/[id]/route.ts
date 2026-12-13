// GET /api/exports/<id>: downloads a company export through a 60-second
// link. The database checks data.export for the company (the Owner,
// admins, superadmins), that the export is ready and within its 7 days,
// and writes the audit entry (public.data_export_download). Only then does
// the server, with its secret key, sign a link to the private file.
// Answers: 303 to the signed link | 404 (no such export, or not allowed:
// the same answer, so a guessed id tells nothing) | 503.
import { getAuth } from "@/lib/auth/session";
import { createAdminClient } from "@/lib/supabase/admin";
import { isUuid } from "@/lib/approvals/queries";

const noStore = { "cache-control": "no-store" };

export async function GET(_request: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  if (!isUuid(id)) return new Response("Not found", { status: 404, headers: noStore });
  const { supabase, state } = await getAuth();
  if (!state.signedIn) return new Response("Not found", { status: 404, headers: noStore });
  const { data: path, error } = await supabase.rpc("data_export_download", { p_export: id });
  if (error || typeof path !== "string") return new Response("Not found", { status: 404, headers: noStore });
  let admin;
  try {
    admin = createAdminClient();
  } catch {
    return new Response("Unavailable", { status: 503, headers: noStore });
  }
  const { data } = await admin.storage.from("org-exports").createSignedUrl(path, 60, { download: `miodio-export-${id.slice(0, 8)}.json` });
  if (!data?.signedUrl) return new Response("Unavailable", { status: 503, headers: noStore });
  return Response.redirect(data.signedUrl, 303);
}
