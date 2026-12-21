"use server";
// The Verify page's check (/verify): is this file exactly a signed, sealed
// agreement MioDio made? The browser hashes the file itself and sends only
// the SHA-256; the file never leaves the visitor's computer. Only someone
// holding the exact file can know its SHA-256, so a match may describe the
// agreement (nothing the holder cannot already read in the file).
import { headers } from "next/headers";
import { createAdminClient } from "@/lib/supabase/admin";
import { underLimit } from "@/lib/capture/rate-limit";
import { clientIpFrom } from "@/lib/supabase/client-ip";

export type VerifyResult =
  | { status: "match"; title: string; clientCompany: string; signerName: string | null; signedAt: string;
      sealedAt: string | null; timestampAt: string | null; timestampAuthority: string | null; certSha256: string | null }
  | { status: "noMatch" }
  | { status: "tooMany" }
  | { status: "failed" };

export async function verifyDocument(sha256: string): Promise<VerifyResult> {
  const hash = String(sha256).trim().toLowerCase();
  if (!/^[0-9a-f]{64}$/.test(hash)) return { status: "noMatch" };
  try {
    const db = createAdminClient();
    // 30 checks per 10 minutes per visitor, so the page can't be used to guess.
    if (!(await underLimit(db, "document_verify", clientIpFrom(await headers())))) return { status: "tooMany" };
    const { data, error } = await db.rpc("verify_document", { p_sha256: hash });
    if (error) return { status: "failed" };
    const row = (data as Record<string, string | null>[] | null)?.[0];
    if (!row) return { status: "noMatch" };
    return {
      status: "match", title: row.title ?? "", clientCompany: row.client_company ?? "", signerName: row.signer_name,
      signedAt: row.signed_at ?? "", sealedAt: row.sealed_at, timestampAt: row.timestamp_at,
      timestampAuthority: row.timestamp_authority, certSha256: row.cert_sha256,
    };
  } catch {
    return { status: "failed" };
  }
}
