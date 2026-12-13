// Issuing a proposal and showing its link again (server only).
//
// issueProposal(): makes a new link code, seals it with the vault's public
// key, and asks the database to issue the quote (public.issue_proposal,
// which checks the person may approve and send, that the quote is approved
// and that it names who signs). The plain code is never stored or logged.
//
// openProposalLink(): the team's copy of the link, opened with the vault's
// secret key. Null when there is no link or this server cannot open it.
import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import { open, seal, type SealedSecret } from "@/lib/crypto/seal";
import { readVaultKeyPair, readVaultPublicKey } from "@/lib/vault/keys";
import { ensureKeyRegistered, type RpcClient } from "@/lib/vault/service";
import { hashLinkCode, linkContext, makeLinkCode, proposalUrl } from "./proposal-link";

export type IssueResult =
  | { ok: true; proposalNumber: number }
  | { ok: false; reason: "not_configured" | "refused"; error?: { code?: string; message?: string } };

// db: the signed-in person's client (the database checks their rights).
// admin: the server's secret-key client, only to register the vault key once.
export async function issueProposal(db: RpcClient, admin: RpcClient, quoteId: string): Promise<IssueResult> {
  let keys;
  try {
    keys = readVaultPublicKey();
  } catch {
    return { ok: false, reason: "not_configured" };
  }
  if (!(await ensureKeyRegistered(admin, keys.publicKey, keys.fingerprint))) return { ok: false, reason: "not_configured" };

  const code = makeLinkCode();
  const { data, error } = await db.rpc("issue_proposal", {
    p_quote: quoteId,
    p_code_hash: hashLinkCode(code),
    p_code_sealed: seal(code, keys.publicKey, linkContext(quoteId)),
    p_vault_key: keys.fingerprint,
  });
  if (error) return { ok: false, reason: "refused", error };
  return { ok: true, proposalNumber: Number(data) };
}

// Reads one link row. The real one uses the server's secret-key client
// (browsers cannot read links); tests pass a pretend one.
export type LinkReader = (quoteId: string) => Promise<{ code_sealed?: SealedSecret; vault_key?: string } | null>;

export const adminLinkReader = (admin: SupabaseClient): LinkReader => async (quoteId) => {
  const { data } = await admin.from("proposal_links").select("code_sealed, vault_key").eq("quote_id", quoteId).maybeSingle();
  return data as { code_sealed?: SealedSecret; vault_key?: string } | null;
};

export async function openProposalLink(read: LinkReader, quoteId: string): Promise<string | null> {
  let pair;
  try {
    pair = readVaultKeyPair();
  } catch {
    return null;
  }
  const row = await read(quoteId);
  if (!row?.code_sealed || row.vault_key !== pair.fingerprint) return null;
  try {
    return proposalUrl(open(row.code_sealed, pair.secretKey, linkContext(quoteId)));
  } catch {
    return null;
  }
}
