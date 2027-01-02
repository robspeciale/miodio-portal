"use server";
// Server actions for the team's quote builder and contract templates.
//
// How every action works (the same pattern as src/lib/team/actions.ts):
//   1. Read and check the form (ids must be ids, amounts must be amounts).
//   2. Write through the person's own session, so the database's rules
//      decide: quotes.draft edits drafts, quotes.approve_send approves and
//      sends, content.manage edits templates. The database also refuses an
//      approval while a quoted line has no price, and any change to a
//      locked quote or a template version in use.
//   3. Go back to the page with a short message key (?ok=... / ?error=...),
//      words in messages/en.json under agreements.notices. The page to go
//      back to is always built here from ids, never taken from the form.
import { redirect } from "next/navigation";
import { getAuth } from "@/lib/auth/session";
import { can } from "@/lib/auth/permissions";
import { createAdminClient } from "@/lib/supabase/admin";
import { buildContractForQuote } from "./build";
import { adminLinkReader, issueProposal, openProposalLink } from "./proposal-issue";
import { paymentRequestEmail, proposalEmail } from "./proposal-emails";
import { sendEmail } from "@/lib/email/resend";
import { afterContractSigned, realAfterSignDeps } from "./after-sign";
import { parseDollars, unknownFields } from "./merge";
import { ERROR_KEYS, OK_KEYS, errorFor, type ErrorKey, type OkKey } from "./notices";
import { isUuid } from "./queries";
import { AUTHORIZATION, AUTHORIZATION_VERSION } from "@/lib/legal/words";

const text = (form: FormData, name: string) => String(form.get(name) ?? "").trim();
const quotePath = (id: string) => `/team/quotes/${id}`;
const templatePath = (id: string) => `/team/templates/${id}`;
const KEY = /^[a-z][a-z0-9_]{1,59}$/;

// Goes back to a page with a message. redirect() ends the action here.
function back(path: string, notice: { ok?: OkKey; error?: ErrorKey } = {}): never {
  const query = new URLSearchParams();
  if (notice.ok && OK_KEYS.includes(notice.ok)) query.set("ok", notice.ok);
  if (notice.error && ERROR_KEYS.includes(notice.error)) query.set("error", notice.error);
  redirect(query.size ? `${path}?${query}` : path);
}

// ---------------------------------------------------------------------------
// Quotes
// ---------------------------------------------------------------------------

// New quote for a company: starts as a draft with no lines.
export async function createQuote(form: FormData) {
  const orgId = text(form, "org");
  const title = text(form, "title");
  if (!isUuid(orgId) || !title || title.length > 200) back("/team/quotes", { error: "invalid" });
  const { supabase } = await getAuth();
  const { data, error } = await supabase.from("quotes").insert({ org_id: orgId, title }).select("id").single();
  if (error || !data) back("/team/quotes", { error: errorFor(error) });
  back(quotePath(data.id as string), { ok: "quoteCreated" });
}

// Title, scope, deposit share, agreement and valid-until date, plus the
// proposal details the client reads on the one-link page (purpose,
// what is and isn't included, timeline, who signs, the company's legal name and address,
// pay in full, test). Saving an AI draft also takes it over as the team's draft.
export async function saveQuote(form: FormData) {
  const id = text(form, "quote");
  if (!isUuid(id)) back("/team/quotes", { error: "invalid" });
  const title = text(form, "title");
  const scope = text(form, "scope");
  const deposit = Number(text(form, "deposit"));
  const templateKey = text(form, "template");
  const validUntil = text(form, "valid_until");
  const proposal = {
    purpose: text(form, "purpose"),
    deliverables: text(form, "deliverables"),
    not_included: text(form, "not_included"),
    timeline: text(form, "timeline"),
    signer_name: text(form, "signer_name"),
    signer_email: text(form, "signer_email").toLowerCase(),
    signer_title: text(form, "signer_title"),
    client_legal_name: text(form, "client_legal_name"),
    client_address: text(form, "client_address"),
    client_entity: text(form, "client_entity"),
  };
  if (!title || title.length > 200 || scope.length > 20000 || !Number.isInteger(deposit) || deposit < 1 || deposit > 100
      || !KEY.test(templateKey) || (validUntil && !/^\d{4}-\d{2}-\d{2}$/.test(validUntil))
      || proposal.purpose.length > 2000 || proposal.deliverables.length > 20000 || proposal.not_included.length > 20000 || proposal.timeline.length > 20000
      || proposal.signer_name.length > 200 || proposal.signer_title.length > 200 || proposal.client_legal_name.length > 300
      || proposal.client_address.length > 1000 || proposal.client_entity.length > 200
      || (proposal.signer_email && (proposal.signer_email.length > 320 || !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(proposal.signer_email)))) {
    back(quotePath(id), { error: "invalid" });
  }
  const { supabase } = await getAuth();
  const { data: current } = await supabase.from("quotes").select("status").eq("id", id).maybeSingle();
  // An MCC quote with bots: its Deliverables are written from the bots by the
  // database (migration 20261215150000_mcc_bots.sql), so the form's copy is skipped.
  const { count: bots } = await supabase.from("quote_bots").select("id", { count: "exact", head: true }).eq("quote_id", id);
  const details: Partial<typeof proposal> = { ...proposal };
  if (bots) delete details.deliverables;
  const { error } = await supabase.from("quotes").update({
    title, scope: scope || null, deposit_percent: deposit, contract_template_key: templateKey, valid_until: validUntil || null,
    // Empty boxes are saved as "not given".
    ...Object.fromEntries(Object.entries(details).map(([k, v]) => [k, v || null])),
    allow_pay_in_full: form.get("allow_pay_in_full") === "on",
    is_test: form.get("is_test") === "on",
    ...(current?.status === "ai_draft" ? { status: "draft" } : {}),
  }).eq("id", id);
  back(quotePath(id), error ? { error: errorFor(error) } : { ok: "quoteSaved" });
}

// Issue an approved quote as a proposal: it is sent, and gets its one link
// (src/lib/agreements/proposal-issue.ts). Admins and superadmins only; the
// database checks again, and refuses until the signer is named.
export async function issueQuote(form: FormData) {
  const quoteId = text(form, "quote");
  if (!isUuid(quoteId)) back("/team/quotes", { error: "invalid" });
  const { supabase } = await getAuth();
  const result = await issueProposal(supabase, createAdminClient(), quoteId);
  if (!result.ok) back(quotePath(quoteId), { error: result.reason === "not_configured" ? "notConfigured" : errorFor(result.error ?? null) });
  back(quotePath(quoteId), { ok: "issued" });
}

// "Email the proposal": sends the signer the branded email with the
// proposal link (src/lib/agreements/proposal-emails.ts). The database checks
// this person may send it and that it is issued and not yet signed, and
// notes the step on the proposal's trail.
export async function emailProposal(form: FormData) {
  const quoteId = text(form, "quote");
  if (!isUuid(quoteId)) back("/team/quotes", { error: "invalid" });
  const { supabase } = await getAuth();
  const { data, error } = await supabase.rpc("proposal_email_check", { p_quote: quoteId });
  const row = (data as { signer_email: string; signer_name: string | null; proposal_number: number; title: string;
    client_name: string | null; valid_until: string | null; total_cents: number }[] | null)?.[0];
  if (error || !row) back(quotePath(quoteId), { error: errorFor(error) });
  const url = await openProposalLink(adminLinkReader(createAdminClient()), quoteId);
  if (!url) back(quotePath(quoteId), { error: "notConfigured" });
  const sent = await sendEmail(proposalEmail({
    to: row.signer_email, signerName: row.signer_name, proposalNumber: Number(row.proposal_number), title: row.title,
    clientName: row.client_name, totalCents: Number(row.total_cents), validUntil: row.valid_until, url, quoteId,
  }));
  back(quotePath(quoteId), sent.status === "sent" ? { ok: "proposalEmailed" } : { error: "emailFailed" });
}

// "Send payment request": emails the signer a request for part or all of
// the balance. The amount is typed in dollars; the database refuses $0
// and anything MORE than the balance (more money means a new or changed
// proposal), then records the request so the link page asks for exactly
// that amount.
export async function requestPayment(form: FormData) {
  const quoteId = text(form, "quote");
  if (!isUuid(quoteId)) back("/team/quotes", { error: "invalid" });
  const amount = parseDollars(text(form, "amount"));
  const note = text(form, "note");
  // The payment's name, such as "Second installment" (shown in the email).
  const name = text(form, "label");
  if (amount === null || amount <= 0) back(quotePath(quoteId), { error: "amountTooHigh" });
  if (note.length > 500 || !name || name.length > 80) back(quotePath(quoteId), { error: "invalid" });
  const { supabase } = await getAuth();
  const { data, error } = await supabase.rpc("proposal_request_payment", {
    p_quote: quoteId, p_amount: amount, p_note: note || null, p_label: name,
  });
  const row = (data as { request_id: string; amount_cents: number; card_cents: number; remaining_cents: number;
    signer_email: string; signer_name: string | null; proposal_number: number; title: string }[] | null)?.[0];
  if (error || !row) back(quotePath(quoteId), { error: errorFor(error) });
  const url = await openProposalLink(adminLinkReader(createAdminClient()), quoteId);
  if (!url) back(quotePath(quoteId), { error: "notConfigured" });
  const sent = await sendEmail(paymentRequestEmail({
    to: row.signer_email, signerName: row.signer_name, proposalNumber: Number(row.proposal_number), title: row.title,
    amountCents: Number(row.amount_cents), cardCents: Number(row.card_cents), remainingCents: Number(row.remaining_cents),
    note: note || null, url, requestId: row.request_id, paymentName: name,
  }));
  back(quotePath(quoteId), sent.status === "sent" ? { ok: "paymentRequested" } : { error: "emailFailed" });
}

// A line from the catalog. The price box may stay empty: a listed offer
// then takes the catalog price in force; a quoted one waits for a price.
export async function addLine(form: FormData) {
  const quoteId = text(form, "quote");
  const offerId = text(form, "offer");
  const quantity = Number(text(form, "quantity") || "1");
  const priceText = text(form, "price");
  const price = priceText ? parseDollars(priceText) : null;
  const description = text(form, "description");
  if (!isUuid(quoteId) || !isUuid(offerId) || !Number.isInteger(quantity) || quantity < 1 || quantity > 1000
      || (priceText && price === null) || description.length > 2000) {
    back(isUuid(quoteId) ? quotePath(quoteId) : "/team/quotes", { error: "invalid" });
  }
  const { supabase } = await getAuth();
  const { data: quote } = await supabase.from("quotes").select("org_id").eq("id", quoteId).maybeSingle();
  if (!quote) back("/team/quotes", { error: "notAllowed" });
  const { count } = await supabase.from("quote_items").select("id", { count: "exact", head: true }).eq("quote_id", quoteId);
  const { error } = await supabase.from("quote_items").insert({
    org_id: quote.org_id, quote_id: quoteId, offer_id: offerId, quantity,
    unit_price_cents: price, description: description || null, position: count ?? 0,
  });
  back(quotePath(quoteId), error ? { error: errorFor(error) } : { ok: "lineAdded" });
}

// Change a line's quantity, price or note.
export async function saveLine(form: FormData) {
  const quoteId = text(form, "quote");
  const lineId = text(form, "line");
  const quantity = Number(text(form, "quantity") || "1");
  const priceText = text(form, "price");
  const price = priceText ? parseDollars(priceText) : null;
  const description = text(form, "description");
  if (!isUuid(quoteId) || !isUuid(lineId)) back("/team/quotes", { error: "invalid" });
  if (!Number.isInteger(quantity) || quantity < 1 || quantity > 1000 || (priceText && price === null) || description.length > 2000) {
    back(quotePath(quoteId), { error: "invalid" });
  }
  const { supabase } = await getAuth();
  const { error } = await supabase.from("quote_items")
    .update({ quantity, unit_price_cents: price, description: description || null })
    .eq("id", lineId).eq("quote_id", quoteId);
  back(quotePath(quoteId), error ? { error: errorFor(error) } : { ok: "lineSaved" });
}

export async function removeLine(form: FormData) {
  const quoteId = text(form, "quote");
  const lineId = text(form, "line");
  if (!isUuid(quoteId) || !isUuid(lineId)) back("/team/quotes", { error: "invalid" });
  const { supabase } = await getAuth();
  const { error } = await supabase.from("quote_items").delete().eq("id", lineId).eq("quote_id", quoteId);
  back(quotePath(quoteId), error ? { error: errorFor(error) } : { ok: "lineRemoved" });
}

// Status steps: approve, reopen (back to draft) or withdraw (void).
// The database decides who may (approve and send: admins and superadmins).
// Sending is done only by issueQuote(), so every sent quote has its link.
const MOVES = { approve: ["approved", "approved"], reopen: ["draft", "reopened"], void: ["void", "voided"] } as const;
export async function moveQuote(form: FormData) {
  const quoteId = text(form, "quote");
  const move = text(form, "move") as keyof typeof MOVES;
  if (!isUuid(quoteId) || !(move in MOVES)) back("/team/quotes", { error: "invalid" });
  const [status, ok] = MOVES[move];
  const { supabase } = await getAuth();
  const { data, error } = await supabase.from("quotes").update({ status }).eq("id", quoteId).select("id");
  if (error) back(quotePath(quoteId), { error: errorFor(error) });
  if (!data?.length) back(quotePath(quoteId), { error: "notAllowed" });
  back(quotePath(quoteId), { ok });
}

// Make a new agreement for an accepted quote that is not signed yet (for
// example after a new template version). The unsigned one becomes void.
export async function rebuildContract(form: FormData) {
  const quoteId = text(form, "quote");
  if (!isUuid(quoteId)) back("/team/quotes", { error: "invalid" });
  const { supabase } = await getAuth();
  const { data: quote } = await supabase.from("quotes").select("org_id, status").eq("id", quoteId).maybeSingle();
  if (!quote || !(await can("quotes.approve_send", quote.org_id as string))) back(quotePath(quoteId), { error: "notAllowed" });
  try {
    await buildContractForQuote(createAdminClient(), quoteId);
  } catch {
    back(quotePath(quoteId), { error: "generic" });
  }
  back(quotePath(quoteId), { ok: "contractRebuilt" });
}

// Run the steps after signing again (PDF, emails, deposit invoice), for
// when they did not finish the first time.
export async function finishSigning(form: FormData) {
  const quoteId = text(form, "quote");
  const contractId = text(form, "contract");
  if (!isUuid(quoteId) || !isUuid(contractId)) back("/team/quotes", { error: "invalid" });
  const { supabase } = await getAuth();
  // Read as this person: the contract must belong to a company they reach.
  const { data: contract } = await supabase.from("contracts").select("org_id, status").eq("id", contractId).eq("quote_id", quoteId).maybeSingle();
  if (!contract || contract.status !== "signed" || !(await can("quotes.approve_send", contract.org_id as string))) {
    back(quotePath(quoteId), { error: "notAllowed" });
  }
  const result = await afterContractSigned(contractId, realAfterSignDeps());
  back(quotePath(quoteId), result ? { ok: "finished" } : { error: "generic" });
}

// ---------------------------------------------------------------------------
// Contract templates (content.manage)
// ---------------------------------------------------------------------------

// Reads and checks a template form: title and body, with known fields only.
function templateFields(form: FormData, path: string) {
  const title = text(form, "title");
  const body = String(form.get("body") ?? "").replace(/\r\n/g, "\n").trim();
  if (!title || title.length > 200 || !body || body.length > 100000) back(path, { error: "invalid" });
  if (unknownFields(body).length) back(path, { error: "unknownFields" });
  return { title, body };
}

// A new version (of an existing key, or a new key): starts as a draft.
export async function createTemplateVersion(form: FormData) {
  const key = text(form, "key");
  if (!KEY.test(key)) back("/team/templates", { error: "invalid" });
  const { title, body } = templateFields(form, "/team/templates");
  const { supabase } = await getAuth();
  const { data, error } = await supabase.from("contract_templates").insert({ key, title, body }).select("id").single();
  if (error || !data) back("/team/templates", { error: errorFor(error) });
  back(templatePath(data.id as string), { ok: "templateCreated" });
}

export async function saveTemplateDraft(form: FormData) {
  const id = text(form, "template");
  if (!isUuid(id)) back("/team/templates", { error: "invalid" });
  const { title, body } = templateFields(form, templatePath(id));
  const { supabase } = await getAuth();
  const { data, error } = await supabase.from("contract_templates").update({ title, body }).eq("id", id).select("id");
  if (error) back(templatePath(id), { error: errorFor(error) });
  back(templatePath(id), data?.length ? { ok: "templateSaved" } : { error: "notAllowed" });
}

// Put a draft version in use. The one it replaces retires (database trigger).
export async function activateTemplate(form: FormData) {
  const id = text(form, "template");
  if (!isUuid(id)) back("/team/templates", { error: "invalid" });
  const { supabase } = await getAuth();
  const { data, error } = await supabase.from("contract_templates").update({ status: "active" }).eq("id", id).select("id");
  if (error) back(templatePath(id), { error: errorFor(error) });
  back(templatePath(id), data?.length ? { ok: "templateActivated" } : { error: "notAllowed" });
}

export async function deleteTemplateDraft(form: FormData) {
  const id = text(form, "template");
  if (!isUuid(id)) back("/team/templates", { error: "invalid" });
  const { supabase } = await getAuth();
  const { data, error } = await supabase.from("contract_templates").delete().eq("id", id).select("id");
  if (error) back(templatePath(id), { error: errorFor(error) });
  back("/team/templates", data?.length ? { ok: "templateDeleted" } : { error: "notAllowed" });
}

// A superadmin adopts MioDio's countersignature (a drawn or uploaded
// picture) after accepting the written authorization (the legal expert's
// answer A7). The text and its version are ours, never the form's, and are
// kept with the time. The database checks the role and two-factor again.
export type AdoptState = { error?: "needsStatement" | "needsPicture" | "notAllowed" | "generic" };
export async function adoptCountersignature(_prev: AdoptState, form: FormData): Promise<AdoptState> {
  const image = text(form, "image");
  // They must have read this version, not an older page.
  if (form.get("agree") !== AUTHORIZATION_VERSION) return { error: "needsStatement" };
  if (!image.startsWith("data:image/png;base64,") || image.length > 600_000) return { error: "needsPicture" };
  const { supabase } = await getAuth();
  const { error } = await supabase.rpc("adopt_countersignature", { p_image_png: image, p_adoption_text: AUTHORIZATION, p_authorization_version: AUTHORIZATION_VERSION });
  if (error) return { error: error.code === "42501" ? "notAllowed" : "generic" };
  back("/team/quotes/countersignature", { ok: "countersignAdopted" });
}

// Taking it back: nothing new is signed with it, by a person or by the portal.
// Agreements already signed stay signed.
export async function revokeCountersignature() {
  const { supabase } = await getAuth();
  const { error } = await supabase.rpc("revoke_countersignature");
  back("/team/quotes/countersignature", error ? { error: errorFor(error) } : { ok: "countersignRevoked" });
}
