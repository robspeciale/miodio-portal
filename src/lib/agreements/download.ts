// The shared download step for a signed agreement PDF, used by the client
// address (/agreements/contract/<id>/pdf) and the team address
// (/team/contracts/<id>/pdf). Two addresses because client and team pages
// live in separate areas of the portal (src/lib/auth/route-for.ts).
//
// As the signed-in person:
//   1. public.contract_pdf_download checks they may read the agreement
//      (the company's people, its manager, admins; staff after two-factor)
//      and records "downloaded" in the signing record and the audit log;
//   2. Supabase Storage makes a link that works for 60 seconds, and the
//      browser is sent to it.
// Not found and not allowed get the same answer, so ids cannot be probed.
import "server-only";
import { getAuth } from "@/lib/auth/session";
import { isUuid } from "./queries";

const LINK_SECONDS = 60;

export async function downloadSignedPdf(id: string): Promise<Response> {
  const notFound = () => new Response("Not found", { status: 404, headers: { "cache-control": "no-store" } });
  if (!isUuid(id)) return notFound();

  const { supabase, state } = await getAuth();
  if (!state.signedIn) return notFound();

  const { data, error } = await supabase.rpc("contract_pdf_download", { p_contract: id });
  const file = (data as { storage_path: string; name: string }[] | null)?.[0];
  if (error || !file) return notFound();

  // "download: name" makes the browser save the file under its name.
  const { data: link, error: linkError } = await supabase.storage
    .from("org-files")
    .createSignedUrl(file.storage_path, LINK_SECONDS, { download: file.name });
  if (linkError || !link?.signedUrl) return notFound();

  return new Response(null, { status: 303, headers: { location: link.signedUrl, "cache-control": "no-store" } });
}
