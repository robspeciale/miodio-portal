// Server side of the proposal link page (/o/<link code>): what the page
// shows, decided from the link and this browser's session cookie.
//   * "unavailable": unknown link, withdrawn, accepted or past its date;
//   * "code": the link works but this browser has no session yet, so the
//     page asks for the emailed code;
//   * "open": a session is open, so the page shows the proposal.
// All database calls use the server key, through functions that only the
// server may run (migration 20261213131000_proposal_access.sql).
import "server-only";
import { cookies, headers } from "next/headers";
import { createAdminClient } from "@/lib/supabase/admin";
import { clientIpFrom } from "@/lib/supabase/client-ip";
import { hashLinkCode, isLinkCode } from "./proposal-link";
import { SESSION_COOKIE, hashSessionToken, isSessionToken, maskEmail } from "./proposal-access";
import { LINE_COLUMNS, QUOTE_COLUMNS, type Quote } from "./queries";

export type ProposalPage =
  | { state: "unavailable" }
  | { state: "code"; proposalNumber: number; maskedEmail: string }
  | { state: "open"; quote: Quote };

// Who is asking: the visitor's address and browser, kept in the trail.
export async function visitor(): Promise<{ ip: string | null; ua: string }> {
  const h = await headers();
  return { ip: clientIpFrom(h), ua: (h.get("user-agent") ?? "").slice(0, 500) };
}

export async function loadProposalPage(code: string): Promise<ProposalPage> {
  if (!isLinkCode(code)) return { state: "unavailable" };
  const linkHash = hashLinkCode(code);
  const db = createAdminClient();

  // 1. An open session for this link? Then show the proposal.
  const token = (await cookies()).get(SESSION_COOKIE)?.value;
  if (isSessionToken(token)) {
    const { data: quoteId } = await db.rpc("proposal_session_quote", {
      p_link_hash: linkHash, p_token_hash: hashSessionToken(token),
    });
    if (typeof quoteId === "string") {
      const { data } = await db.from("quotes").select(`${QUOTE_COLUMNS}, quote_items(${LINE_COLUMNS})`)
        .eq("id", quoteId).maybeSingle();
      if (data) {
        const quote = data as unknown as Quote;
        quote.quote_items = [...(quote.quote_items ?? [])].sort((a, b) => a.position - b.position);
        return { state: "open", quote };
      }
    }
  }

  // 2. No session: check the link (this records that it was opened).
  const { ip, ua } = await visitor();
  const { data, error } = await db.rpc("proposal_open", { p_link_hash: linkHash, p_ip: ip, p_user_agent: ua });
  const row = (data as { proposal_number: number; signer_email: string }[] | null)?.[0];
  if (error || !row) return { state: "unavailable" };
  return { state: "code", proposalNumber: row.proposal_number, maskedEmail: maskEmail(row.signer_email) };
}
