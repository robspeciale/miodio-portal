// The signed, sealed PDF for the person who signed it on the link page.
//
// Works only with the open session cookie for this link (the one set when
// the emailed code was entered; it is scoped to /o/<code>, so it reaches
// this address too). Storage then makes a link good for 60 seconds and the
// browser is sent to it. Not ready yet, not signed, or no session all get
// the same "not found", so nothing can be probed.
import { createAdminClient } from "@/lib/supabase/admin";
import { sessionKeys, sessionState } from "@/lib/agreements/proposal-server";

const LINK_SECONDS = 60;

export async function GET(_request: Request, { params }: { params: Promise<{ code: string }> }) {
  const notFound = () => new Response("Not found", { status: 404, headers: { "cache-control": "no-store" } });
  const { code } = await params;

  // 1. This browser's session on this link, and a signed proposal.
  const keys = await sessionKeys(code);
  const state = keys ? await sessionState(keys) : null;
  if (!state?.signed) return notFound();

  // 2. The signed agreement's PDF (made a few seconds after signing).
  const admin = createAdminClient();
  const { data: contract } = await admin.from("contracts")
    .select("signed_pdf_file_id, files:signed_pdf_file_id(storage_path, name)")
    .eq("quote_id", state.quote_id).eq("status", "signed").not("signed_pdf_file_id", "is", null)
    .order("signed_at", { ascending: false }).limit(1).maybeSingle();
  const file = contract?.files as unknown as { storage_path: string; name: string } | null;
  if (!file) return notFound();

  // 3. A short-lived link. Without the "download" option the browser opens
  // the PDF in a tab (its own Download button keeps the file).
  const { data: link } = await admin.storage.from("org-files")
    .createSignedUrl(file.storage_path, LINK_SECONDS);
  if (!link?.signedUrl) return notFound();
  return new Response(null, { status: 303, headers: { location: link.signedUrl, "cache-control": "no-store" } });
}
