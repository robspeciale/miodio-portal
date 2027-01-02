"use server";
// The buttons on the proposal link page (/o/<link code>):
//   * sendProposalCode: emails a fresh 6-digit code to the proposal's signer;
//   * verifyProposalCode: checks a typed code and, when right, opens an
//     8-hour session in this browser (a cookie only the server can read).
// Both are public (the client has no account yet), so both are rate
// limited per visitor on top of the database's own limits.
import { isSignatureStyle } from "@/lib/agreements/signature-styles";
import { after } from "next/server";
import { cookies, headers } from "next/headers";
import { redirect } from "next/navigation";
import { createAdminClient } from "@/lib/supabase/admin";
import { sendEmail } from "@/lib/email/resend";
import { codeEmail } from "./proposal-emails";
import { underLimit } from "@/lib/capture/rate-limit";
import { afterContractSigned, realAfterSignDeps } from "./after-sign";
import { hashLinkCode, isLinkCode } from "./proposal-link";
import {
  SESSION_COOKIE, SESSION_SECONDS, cleanOneTimeCode, hashOneTimeCode, hashSessionToken, makeOneTimeCode, makeSessionToken,
} from "./proposal-access";
import { getLocale } from "next-intl/server";
import { BINDING_NOTE, BUILD_REFUND_SUMMARY, LEGAL_WORDS_VERSION, SIGNING_NOTICE, SPANISH_BOX, SPANISH_NOTICE } from "../legal/words";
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

  // The email: the code, how long it lasts, and what to do if it was not them
  // (branded, src/lib/agreements/proposal-emails.ts).
  const sent = await sendEmail(codeEmail({
    to: row.signer_email, signerName: row.signer_name, proposalNumber: row.proposal_number, code,
  }));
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
  // Keep the way to pay picked in an email (only the two known values).
  const pay = form.get("pay");
  redirect(pay === "ach" || pay === "card" ? `/o/${link}?pay=${pay}` : `/o/${link}`);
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

const isTime = (v: unknown): v is string => typeof v === "string" && /^\d{4}-\d{2}-\d{2}T[\d:.]+Z$/.test(v);

export type SignError = "unavailable" | "needsBoxes" | "needsName" | "needsSignature" | "failed";
export type SignState = { error?: SignError };

// Signs the Proposal, NDA and Terms with one signature. The form sends:
// link, name, method (typed, drawn or uploaded), style (typed), image (a PNG
// data URL), ndaReadAt (when the NDA box reached its end, as an ISO time from
// the browser), "confirmed": one such time for each box, in their order, and
// in the Spanish portal "spanish": when its extra box was ticked.
export async function signProposal(_prev: SignState, form: FormData): Promise<SignState> {
  const link = String(form.get("link") ?? "");
  const keys = await sessionKeys(link);
  if (!keys) return { error: "unavailable" };
  const name = String(form.get("name") ?? "").trim();
  const method = String(form.get("method") ?? "");
  const style = String(form.get("style") ?? "");
  const image = String(form.get("image") ?? "");
  const ndaReadAt = String(form.get("ndaReadAt") ?? "");
  if (!isTime(ndaReadAt)) {
    return { error: "needsBoxes" };
  }
  if (name.length < 2 || name.length > 120) return { error: "needsName" };
  if (!["typed", "drawn", "uploaded"].includes(method)
      || (method === "typed" && !isSignatureStyle(style))
      || (image && (!image.startsWith("data:image/png;base64,") || image.length > 300_000))
      || (method !== "typed" && !image)) {
    return { error: "needsSignature" };
  }

  const session = await sessionState(keys);
  const quote = session && !session.signed ? await readQuote(session.quote_id) : null;
  if (!quote) return { error: "unavailable" };
  // Our own words for each box, with the time it was ticked. One of them
  // agrees to the NDA and the Terms too.
  const facts = factsOf(quote);
  const boxes = facts.confirmations;
  const times = form.getAll("confirmed");
  if (times.length !== boxes.length || !times.every(isTime)) return { error: "needsBoxes" };
  const confirmations = boxes.map((text, i) => ({ text, at: times[i] as string }));
  const language = await getLocale();
  const spanishAt = form.get("spanish");
  if (language === "es" && !isTime(spanishAt)) return { error: "needsBoxes" };
  let bundle: ReturnType<typeof signedBundle>;
  try {
    bundle = signedBundle(facts, todayInNewYork());
  } catch {
    return { error: "failed" }; // an NDA blank is missing (issuing checks this, so it should not happen)
  }

  const { ip, ua } = await visitor();
  const { data: contractId, error } = await createAdminClient().rpc("proposal_sign", {
    p_link_hash: keys.linkHash, p_token_hash: keys.tokenHash,
    p_title: bundle.title, p_body: bundle.body, p_sha256: bundle.sha256,
    p_method: method, p_typed_name: name, p_typed_style: method === "typed" ? style : null, p_image_png: image || null,
    // What was ticked and read, with the versions signed (also in the text).
    p_checks: {
      nda: true, terms: true, ndaReadAt, documents: bundle.versions, confirmations, boxesCoverAll: true, language,
      notices: { version: LEGAL_WORDS_VERSION, shown: [BUILD_REFUND_SUMMARY, SIGNING_NOTICE, BINDING_NOTE, ...(language === "es" ? [SPANISH_NOTICE] : [])] },
      ...(language === "es" ? { spanish: { text: SPANISH_BOX, at: spanishAt } } : {}),
    },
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

export type PayError = "unavailable" | "choose" | "consent" | "notSetUp" | "notOpen" | "tooMany" | "failed";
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
    let bankBox: unknown = null;
    try { bankBox = JSON.parse(String(form.get("bank_box") || "null")); } catch { /* not ticked */ }
    url = await startProposalCheckout(getStripe(), db, {
      bankBox,
      linkHash: keys.linkHash, tokenHash: keys.tokenHash, part: part as PayPart, method: method as PayMethod,
      pageUrl: `${origin}/o/${link}`, origin, ip, userAgent: ua,
    });
  } catch (e) {
    return { error: e instanceof ProposalPayError && e.key !== "stripe" ? e.key : "failed" };
  }
  redirect(url);
}
