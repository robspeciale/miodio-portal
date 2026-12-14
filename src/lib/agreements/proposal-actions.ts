"use server";
// The buttons on the proposal link page (/o/<link code>):
//   * sendProposalCode: emails a fresh 6-digit code to the proposal's signer;
//   * verifyProposalCode: checks a typed code and, when right, opens an
//     8-hour session in this browser (a cookie only the server can read).
// Both are public (the client has no account yet), so both are rate
// limited per visitor on top of the database's own limits.
import { after } from "next/server";
import { cookies, headers } from "next/headers";
import { redirect } from "next/navigation";
import { createAdminClient } from "@/lib/supabase/admin";
import { sendEmail } from "@/lib/email/resend";
import { underLimit } from "@/lib/capture/rate-limit";
import { afterContractSigned, realAfterSignDeps } from "./after-sign";
import { hashLinkCode, isLinkCode, proposalLabel } from "./proposal-link";
import {
  SESSION_COOKIE, SESSION_SECONDS, cleanOneTimeCode, hashOneTimeCode, hashSessionToken, makeOneTimeCode, makeSessionToken,
} from "./proposal-access";
import { factsOf, readQuote, sessionKeys, sessionState, visitor } from "./proposal-server";
import { DISCLOSURE_VERSION, signedBundle, todayInNewYork } from "./proposal-docs";
import { ProposalPayError, startProposalCheckout, type PayMethod, type PayPart } from "./proposal-pay";
import { getStripe, isBillingConfigured } from "@/lib/billing/config";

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

// ---------------------------------------------------------------------------
// Step 3: "Before you sign", page events, and signing
// ---------------------------------------------------------------------------

// The signer agreed to use electronic records ("Before you sign").
export async function consentProposal(link: string): Promise<{ ok: boolean }> {
  const keys = await sessionKeys(link);
  if (!keys) return { ok: false };
  const { ip, ua } = await visitor();
  const { data, error } = await createAdminClient().rpc("proposal_consent", {
    p_link_hash: keys.linkHash, p_token_hash: keys.tokenHash, p_version: DISCLOSURE_VERSION, p_ip: ip, p_user_agent: ua,
  });
  return { ok: !error && data === true };
}

// Small events for the trail: the NDA was read to its end, the Terms opened.
export async function noteProposal(link: string, event: "nda_read" | "terms_opened"): Promise<void> {
  const keys = await sessionKeys(link);
  if (!keys || (event !== "nda_read" && event !== "terms_opened")) return;
  const { ip, ua } = await visitor();
  await createAdminClient().rpc("proposal_note", {
    p_link_hash: keys.linkHash, p_token_hash: keys.tokenHash, p_event: event, p_ip: ip, p_user_agent: ua,
  });
}

export type SignError = "unavailable" | "needsBoxes" | "needsName" | "needsSignature" | "failed";
export type SignState = { error?: SignError };

// Signs the Proposal, NDA and Terms with one signature. The form sends:
// link, name, method (typed, drawn or uploaded), style (typed), image (a PNG
// data URL), nda and terms ("yes" when ticked) and ndaReadAt (when the NDA
// box reached its end, as an ISO time from the browser).
export async function signProposal(_prev: SignState, form: FormData): Promise<SignState> {
  const link = String(form.get("link") ?? "");
  const keys = await sessionKeys(link);
  if (!keys) return { error: "unavailable" };
  const name = String(form.get("name") ?? "").trim();
  const method = String(form.get("method") ?? "");
  const style = String(form.get("style") ?? "");
  const image = String(form.get("image") ?? "");
  const ndaReadAt = String(form.get("ndaReadAt") ?? "");
  if (form.get("nda") !== "yes" || form.get("terms") !== "yes" || !/^\d{4}-\d{2}-\d{2}T[\d:.]+Z$/.test(ndaReadAt)) {
    return { error: "needsBoxes" };
  }
  if (name.length < 2 || name.length > 120) return { error: "needsName" };
  if (!["typed", "drawn", "uploaded"].includes(method)
      || (method === "typed" && !["classic", "flowing", "brush", "light"].includes(style))
      || (image && (!image.startsWith("data:image/png;base64,") || image.length > 300_000))
      || (method !== "typed" && !image)) {
    return { error: "needsSignature" };
  }

  const session = await sessionState(keys);
  const quote = session && !session.signed ? await readQuote(session.quote_id) : null;
  if (!quote) return { error: "unavailable" };
  let bundle: ReturnType<typeof signedBundle>;
  try {
    bundle = signedBundle(factsOf(quote), todayInNewYork());
  } catch {
    return { error: "failed" }; // an NDA blank is missing (issuing checks this, so it should not happen)
  }

  const { ip, ua } = await visitor();
  const { data: contractId, error } = await createAdminClient().rpc("proposal_sign", {
    p_link_hash: keys.linkHash, p_token_hash: keys.tokenHash,
    p_title: bundle.title, p_body: bundle.body, p_sha256: bundle.sha256,
    p_method: method, p_typed_name: name, p_typed_style: method === "typed" ? style : null, p_image_png: image || null,
    // What was ticked and read, with the versions signed (also in the text).
    p_checks: { nda: true, terms: true, ndaReadAt, documents: bundle.versions },
    p_ip: ip, p_user_agent: ua,
  });
  if (error) return { error: /not available|not open/.test(error.message) ? "unavailable" : "failed" };

  // The sealed PDF and its emails, after the answer has gone back. (If this
  // is lost, the team's "Finish signing steps" button runs it again.)
  after(async () => {
    try {
      await afterContractSigned(contractId as string, realAfterSignDeps());
    } catch (e) {
      console.error("after-sign failed", e instanceof Error ? e.name : "error");
    }
  });
  redirect(`/o/${link}`);
}

// ---------------------------------------------------------------------------
// Step 5: paying
// ---------------------------------------------------------------------------

export type PayError = "unavailable" | "choose" | "notSetUp" | "notOpen" | "tooMany" | "failed";
export type PayState = { error?: PayError };

// "Pay now": the form sends link and choice ("deposit:ach", "full:card",
// "balance:ach" ...). The price is worked out by the database; this only
// passes on what was picked, then sends the browser to Stripe's page.
export async function payProposal(_prev: PayState, form: FormData): Promise<PayState> {
  const link = String(form.get("link") ?? "");
  const keys = await sessionKeys(link);
  if (!keys) return { error: "unavailable" };
  const [part, method] = String(form.get("choice") ?? "").split(":");
  if (!["full", "deposit", "balance"].includes(part) || !["ach", "card"].includes(method)) return { error: "choose" };
  if (!isBillingConfigured()) return { error: "notSetUp" };

  const db = createAdminClient();
  const { ip, ua } = await visitor();
  try {
    if (!(await underLimit(db, "proposal_pay", ip))) return { error: "tooMany" };
  } catch {
    return { error: "failed" };
  }
  // This page's own address (the link page), for Stripe's return trip.
  const h = await headers();
  const origin = h.get("origin") ?? `${h.get("x-forwarded-proto") ?? "https"}://${h.get("host")}`;
  let url: string;
  try {
    url = await startProposalCheckout(getStripe(), db, {
      linkHash: keys.linkHash, tokenHash: keys.tokenHash, part: part as PayPart, method: method as PayMethod,
      pageUrl: `${origin}/o/${link}`, origin, ip, userAgent: ua,
    });
  } catch (e) {
    return { error: e instanceof ProposalPayError && e.key === "notOpen" ? "notOpen" : "failed" };
  }
  redirect(url);
}
