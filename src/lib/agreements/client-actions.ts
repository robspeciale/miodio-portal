"use server";
// Server actions for the client's quote and agreement screens: accept or
// decline a quote, buy a GrokBot Command Center plan online, record that the
// agreement was opened, and sign it.
//
// They run on our server with the person's own sign-in cookies, so the
// database functions (migration 20261212101000) check THIS person: only the
// company's Owner accepts, buys and signs, never while a superadmin views as
// the client. The steps that record evidence (accepting, viewing, signing)
// pass on the person's real IP address, signed so the database can trust it
// (src/lib/supabase/client-ip.ts), and their browser's description.
//
// After an accept or a purchase, the agreement is built with the server's
// secret key (src/lib/agreements/build.ts): the person's own step has just
// passed the Owner check, and the database refuses to build from anything
// but an accepted quote.
import { after } from "next/server";
import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { refresh } from "next/cache";
import { getAuth } from "@/lib/auth/session";
import { CLIENT_IP_HEADER, clientIpFrom, signClientIp } from "@/lib/supabase/client-ip";
import { createAdminClient } from "@/lib/supabase/admin";
import { refusalKey } from "@/lib/view-as/session";
import { getCurrentOrg } from "@/lib/client/queries";
import { buildContractForQuote } from "./build";
import { afterContractSigned, realAfterSignDeps } from "./after-sign";
import { CONSENT_VERSION } from "./consent";
import { isUuid } from "./queries";

// Error KEYS only; the words live in messages/en.json under agreements.errors.
export type ClientErrorKey = "notAllowed" | "readOnly" | "notOpen" | "needsConsent" | "needsName" | "needsDrawing" | "generic";
export type ClientActionState = { error?: ClientErrorKey; done?: boolean };

const text = (form: FormData, name: string) => String(form.get(name) ?? "").trim();

// Adds the evidence headers (signed IP, browser) to a database call.
type WithHeaders<T> = { setHeader: (name: string, value: string) => T };
async function withEvidence<T extends WithHeaders<T>>(call: T, userId: string): Promise<T> {
  const requestHeaders = await headers();
  const ip = clientIpFrom(requestHeaders);
  const key = process.env.PORTAL_CLIENT_IP_KEY;
  if (ip && key) call = call.setHeader(CLIENT_IP_HEADER, signClientIp(ip, userId, key));
  const userAgent = requestHeaders.get("user-agent");
  if (userAgent) call = call.setHeader("user-agent", userAgent.slice(0, 400));
  return call;
}

// The live (not void) agreement of a quote, made now if there is none yet.
async function contractFor(quoteId: string): Promise<string> {
  const admin = createAdminClient();
  const { data } = await admin.from("contracts").select("id").eq("quote_id", quoteId).neq("status", "void").maybeSingle();
  return (data?.id as string | undefined) ?? (await buildContractForQuote(admin, quoteId));
}

// Turns a database refusal into a message key.
async function refusal(error: { code?: string }): Promise<ClientErrorKey> {
  if (error.code === "42501") return refusalKey();
  if (error.code === "23514") return "notOpen";
  return "generic";
}

// ---------------------------------------------------------------------------
// Accept or decline a quote
// ---------------------------------------------------------------------------
export async function answerQuote(_prev: ClientActionState, form: FormData): Promise<ClientActionState> {
  const quoteId = text(form, "quote");
  const answer = text(form, "answer");
  if (!isUuid(quoteId) || (answer !== "accept" && answer !== "decline")) return { error: "generic" };
  const { supabase, claims } = await getAuth();
  const userId = claims?.sub as string | undefined;
  if (!userId) return { error: "notAllowed" };

  const call = await withEvidence(
    supabase.rpc(answer === "accept" ? "accept_quote" : "decline_quote", { p_quote: quoteId }), userId);
  const { error } = await call;
  if (error) return { error: await refusal(error) };
  if (answer === "decline") {
    refresh();
    return { done: true };
  }
  // Accepted: build the agreement and go straight to signing.
  const contractId = await contractFor(quoteId);
  redirect(`/agreements/contract/${contractId}`);
}

// ---------------------------------------------------------------------------
// Buy online (GrokBot Command Center Starter or Full)
// ---------------------------------------------------------------------------
export async function buyOnline(_prev: ClientActionState, form: FormData): Promise<ClientActionState> {
  const offerKey = text(form, "offer");
  if (!/^[a-z][a-z0-9_]{1,59}$/.test(offerKey)) return { error: "generic" };
  const org = await getCurrentOrg();
  const { supabase, claims } = await getAuth();
  const userId = claims?.sub as string | undefined;
  if (!org || !userId) return { error: "notAllowed" };

  const call = await withEvidence(supabase.rpc("start_online_purchase", { p_org: org.id, p_offer_key: offerKey }), userId);
  const { data: quoteId, error } = await call;
  if (error || typeof quoteId !== "string") return { error: error ? await refusal(error) : "generic" };
  const contractId = await contractFor(quoteId);
  redirect(`/agreements/contract/${contractId}`);
}

// ---------------------------------------------------------------------------
// "Viewed": called by the agreement page once it is on screen
// ---------------------------------------------------------------------------
export async function markViewed(contractId: string): Promise<void> {
  if (!isUuid(contractId)) return;
  const { supabase, claims } = await getAuth();
  const userId = claims?.sub as string | undefined;
  if (!userId) return;
  // The database records it once per person, and only for the client's own
  // people (never the team, never while viewing as).
  await (await withEvidence(supabase.rpc("record_contract_view", { p_contract: contractId }), userId));
}

// ---------------------------------------------------------------------------
// Sign
// ---------------------------------------------------------------------------

// The form sends: contract, consent ("yes" when ticked), name (typed full
// name), method ("typed" or "drawn") and drawing (a PNG data URL, when drawn).
export async function signAgreement(_prev: ClientActionState, form: FormData): Promise<ClientActionState> {
  const contractId = text(form, "contract");
  const method = text(form, "method") === "drawn" ? "drawn" : "typed";
  const name = text(form, "name");
  const drawing = text(form, "drawing");
  if (!isUuid(contractId)) return { error: "generic" };
  if (form.get("consent") !== "yes") return { error: "needsConsent" };
  if (name.length < 2 || name.length > 120) return { error: "needsName" };
  if (method === "drawn" && (!drawing.startsWith("data:image/png;base64,") || drawing.length > 300_000)) {
    return { error: "needsDrawing" };
  }
  const { supabase, claims } = await getAuth();
  const userId = claims?.sub as string | undefined;
  if (!userId) return { error: "notAllowed" };

  const call = await withEvidence(supabase.rpc("sign_contract", {
    p_contract: contractId,
    p_consent_version: CONSENT_VERSION,
    p_method: method,
    p_typed_name: name,
    p_drawn_png: method === "drawn" ? drawing : null,
  }), userId);
  const { error } = await call;
  if (error) return { error: await refusal(error) };

  // PDF, emails and the deposit invoice, after the answer has gone back.
  // (If this is lost, the team's "Finish signing steps" button runs it again.)
  after(async () => {
    try {
      await afterContractSigned(contractId, realAfterSignDeps());
    } catch (e) {
      console.error("after-sign failed", e instanceof Error ? e.name : "error");
    }
  });
  refresh();
  return { done: true };
}
