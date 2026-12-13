"use server";
// The two buttons on the proposal link page (/o/<link code>):
//   * sendProposalCode: emails a fresh 6-digit code to the proposal's signer;
//   * verifyProposalCode: checks a typed code and, when right, opens an
//     8-hour session in this browser (a cookie only the server can read).
// Both are public (the client has no account yet), so both are rate
// limited per visitor on top of the database's own limits.
import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { createAdminClient } from "@/lib/supabase/admin";
import { sendEmail } from "@/lib/email/resend";
import { underLimit } from "@/lib/capture/rate-limit";
import { hashLinkCode, isLinkCode, proposalLabel } from "./proposal-link";
import {
  SESSION_COOKIE, SESSION_SECONDS, cleanOneTimeCode, hashOneTimeCode, hashSessionToken, makeOneTimeCode, makeSessionToken,
} from "./proposal-access";
import { visitor } from "./proposal-server";

export type ProposalCodeError = "unavailable" | "tooMany" | "emailFailed" | "badCode" | "wrong" | "expired" | "failed";
export type ProposalCodeState = { sent?: boolean; error?: ProposalCodeError };

// Sends a new code. Any earlier code stops working.
export async function sendProposalCode(_prev: ProposalCodeState, form: FormData): Promise<ProposalCodeState> {
  const link = form.get("link");
  if (!isLinkCode(link)) return { error: "unavailable" };
  const db = createAdminClient();
  const { ip, ua } = await visitor();
  try {
    if (!(await underLimit(db, "proposal_code", ip))) return { error: "tooMany" };
  } catch {
    return { error: "failed" };
  }

  const code = makeOneTimeCode();
  const linkHash = hashLinkCode(link);
  const { data, error } = await db.rpc("proposal_code_new", {
    p_link_hash: linkHash, p_code_hash: hashOneTimeCode(linkHash, code), p_ip: ip, p_user_agent: ua,
  });
  if (error) return { error: /Too many/.test(error.message) ? "tooMany" : "unavailable" };
  const row = (data as { proposal_number: number; signer_email: string; signer_name: string | null }[] | null)?.[0];
  if (!row) return { error: "unavailable" };

  // The email: the code, how long it lasts, and what to do if it was not them.
  const label = proposalLabel(row.proposal_number);
  const hello = row.signer_name ? `Hi ${row.signer_name},` : "Hi,";
  const text = `${hello}\n\nYour code to open MioDio proposal ${label} is ${code}.\nIt works for 10 minutes.\n\n` +
    "If you did not ask for this code, you can ignore this email.";
  const html = `<p>${escapeHtml(hello)}</p><p>Your code to open MioDio proposal ${label} is</p>` +
    `<p style="font-size:28px;font-weight:700;letter-spacing:6px">${code}</p>` +
    "<p>It works for 10 minutes.</p><p>If you did not ask for this code, you can ignore this email.</p>";
  const sent = await sendEmail({ to: row.signer_email, subject: `Your MioDio code: ${code}`, html, text });
  return sent.status === "sent" ? { sent: true } : { error: "emailFailed" };
}

// Checks the typed code. Right: sets the session cookie and reloads the
// page, which now shows the proposal.
export async function verifyProposalCode(_prev: ProposalCodeState, form: FormData): Promise<ProposalCodeState> {
  const link = form.get("link");
  if (!isLinkCode(link)) return { error: "unavailable" };
  const code = cleanOneTimeCode(form.get("code"));
  if (!code) return { sent: true, error: "badCode" };
  const db = createAdminClient();
  const { ip, ua } = await visitor();
  try {
    if (!(await underLimit(db, "proposal_verify", ip))) return { sent: true, error: "tooMany" };
  } catch {
    return { sent: true, error: "failed" };
  }

  const linkHash = hashLinkCode(link);
  const token = makeSessionToken();
  const { data, error } = await db.rpc("proposal_code_check", {
    p_link_hash: linkHash, p_code_hash: hashOneTimeCode(linkHash, code), p_token_hash: hashSessionToken(token),
    p_ip: ip, p_user_agent: ua,
  });
  if (error) return { sent: true, error: "failed" };
  if (data === "wrong") return { sent: true, error: "wrong" };
  if (data === "expired") return { error: "expired" }; // back to "Send me a code"
  if (data !== "ok") return { error: "unavailable" };

  // The cookie: only this link's pages get it, scripts cannot read it, and
  // it ends with the database session (8 hours).
  (await cookies()).set(SESSION_COOKIE, token, {
    path: `/o/${link}`, httpOnly: true, secure: true, sameSite: "lax", maxAge: SESSION_SECONDS,
  });
  redirect(`/o/${link}`);
}

// Names in the email are typed by our team, but escape them anyway.
function escapeHtml(s: string): string {
  return s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);
}
