"use server";
// Server actions for new work.
//
// Client side (/new-work), each needs newwork.request for the person's own
// company (Owners and Members of a client):
//   startNewWorkAction   describe the need; starts a request and the first
//                        AI interview turn
//   replyNewWorkAction   one answer in the interview
//                        (both: without the person's agreement to the AI
//                        notice, nothing goes to the AI; they get the form)
//   submitNewWorkAction  send the request (and, on the form, its answers)
//                        to the team, who are alerted
// Team side (/team/new-work), each needs quotes.draft for the company:
//   createQuoteDraftAction  the AI drafts quote lines (no prices) and a
//                           draft quote is made in /team/quotes
//   createQuoteByHandAction the AI is paused: start the quote by hand
//
// How every action works:
//   1. Read and check the form (ids must be ids, text within limits).
//   2. Check the person with their OWN sign-in: who they are, their
//      permission for that company (and for the team, that they can read
//      the request at all, which needs two-factor). Never while a
//      superadmin is viewing as a client.
//   3. Do the work with the server's key through the narrow database
//      functions, which check the same rights again.
//   4. Go back to the page with a short message key (?notice=...), words in
//      messages/en.json (newWork.notices). Nobody ever sees an AI error: a
//      paused AI shows the form (client) or "AI is paused" (team).
import { redirect } from "next/navigation";
import { getAuth } from "@/lib/auth/session";
import { can } from "@/lib/auth/permissions";
import { getCurrentOrg } from "@/lib/client/queries";
import { isUuid } from "@/lib/team/queries";
import { alertAfter } from "@/lib/alerts/dispatch";
import { agreedToAiNotice } from "@/lib/ai-notice/agreement";
import { interviewTurn } from "./interview";
import { draftQuote, draftQuoteByHand } from "./quote-draft";
import { realInterviewDeps, realQuoteDraftDeps, scopeOf, startRequest, submitRequest } from "./store";
import type { Scope } from "./format";
import { NOTICES, type Notice } from "./notices";

const text = (form: FormData, name: string) => String(form.get(name) ?? "").trim();
const MAX_MESSAGE = 2000;

// Back to a page with a message. redirect() ends the action here.
function go(path: string, notice?: Notice): never {
  redirect(notice && NOTICES.includes(notice) ? `${path}?notice=${notice}` : path);
}

// The signed-in client who may request new work for their company, or null.
async function requester(): Promise<{ userId: string; orgId: string } | null> {
  const { claims, state } = await getAuth();
  const userId = typeof claims?.sub === "string" ? claims.sub : null;
  if (!userId || state.staffRole || state.viewingAs) return null;
  const org = await getCurrentOrg();
  if (!org || !(await can("newwork.request", org.id))) return null;
  return { userId, orgId: org.id };
}

// Form: message (the client's description of the need).
export async function startNewWorkAction(form: FormData): Promise<void> {
  const message = text(form, "message");
  if (!message || message.length > MAX_MESSAGE) go("/new-work", "invalid");
  const who = await requester();
  if (!who) go("/new-work", "notAllowed");
  let id: string;
  try {
    id = await startRequest(who.orgId, who.userId);
  } catch {
    go("/new-work", "generic");
  }
  try {
    // The first turn: the AI's first question, or the form if it is paused.
    await interviewTurn({ requestId: id, userId: who.userId, message, withoutAi: !(await agreedToAiNotice()) }, realInterviewDeps());
  } catch {
    // The request exists; the page shows it and the client can answer again.
    console.error("new work failed", "first turn");
  }
  go(`/new-work/${id}`);
}

// Form: request, message.
export async function replyNewWorkAction(form: FormData): Promise<void> {
  const id = text(form, "request");
  const message = text(form, "message");
  if (!isUuid(id)) go("/new-work", "invalid");
  const path = `/new-work/${id}`;
  if (!message || message.length > MAX_MESSAGE) go(path, "invalid");
  const who = await requester();
  if (!who) go(path, "notAllowed");
  let found = true;
  try {
    found = !("notFound" in (await interviewTurn({ requestId: id, userId: who.userId, message, withoutAi: !(await agreedToAiNotice()) }, realInterviewDeps())));
  } catch {
    console.error("new work failed", "turn");
    go(path, "generic");
  }
  go(path, found ? undefined : "notAllowed");
}

// Form: request, and on the form also title, task, tools, volume, deadline.
export async function submitNewWorkAction(form: FormData): Promise<void> {
  const id = text(form, "request");
  if (!isUuid(id)) go("/new-work", "invalid");
  const path = `/new-work/${id}`;
  const who = await requester();
  if (!who) go(path, "notAllowed");

  // On the form, the answers become the scope (over what the interview had).
  let scope: Scope | null = null;
  if (form.get("form") === "1") {
    const { supabase } = await getAuth();
    const { data } = await supabase.from("new_work_requests").select("scope").eq("id", id).maybeSingle();
    scope = { ...scopeOf(data?.scope) };
    for (const key of ["title", "task", "tools", "volume", "deadline"] as const) {
      const value = text(form, key);
      if (value.length > (key === "title" ? 120 : MAX_MESSAGE)) go(path, "invalid");
      if (value) scope[key] = value; else delete scope[key];
    }
    if (!scope.task) go(path, "needsTask");
  }

  try {
    const orgId = await submitRequest(id, who.userId, scope);
    alertAfter({ type: "newWorkSubmitted", orgId, requestId: id, actorId: who.userId });
  } catch (error) {
    const message = (error as { code?: string }).code;
    go(path, message === "23514" ? "needsTask" : message === "42501" ? "notAllowed" : "generic");
  }
  go(path, "submitted");
}

// The team member who may draft a quote for this request, or null. The
// request is read with their own sign-in: no two-factor, no row.
async function drafter(id: string): Promise<{ staffId: string } | null> {
  const { supabase, claims, state } = await getAuth();
  const staffId = typeof claims?.sub === "string" ? claims.sub : null;
  if (!staffId || !state.staffRole || state.viewingAs) return null;
  const { data } = await supabase.from("new_work_requests").select("org_id").eq("id", id).maybeSingle();
  if (!data || !(await can("quotes.draft", data.org_id as string))) return null;
  return { staffId };
}

// Form: request. The AI drafts the quote; paused -> "AI is paused".
export async function createQuoteDraftAction(form: FormData): Promise<void> {
  const id = text(form, "request");
  if (!isUuid(id)) go("/team/new-work", "invalid");
  const path = `/team/new-work/${id}`;
  const who = await drafter(id);
  if (!who) go(path, "notAllowed");
  let result: Awaited<ReturnType<typeof draftQuote>>;
  try {
    result = await draftQuote({ requestId: id, staffId: who.staffId }, realQuoteDraftDeps());
  } catch {
    console.error("new work failed", "quote draft");
    go(path, "generic");
  }
  if ("quoteId" in result) redirect(`/team/quotes/${result.quoteId}?ok=quoteCreated`);
  go(path, "paused" in result ? "aiPaused" : "notReady");
}

// Form: request. Starts the quote by hand (no AI).
export async function createQuoteByHandAction(form: FormData): Promise<void> {
  const id = text(form, "request");
  if (!isUuid(id)) go("/team/new-work", "invalid");
  const path = `/team/new-work/${id}`;
  const who = await drafter(id);
  if (!who) go(path, "notAllowed");
  let result: Awaited<ReturnType<typeof draftQuoteByHand>>;
  try {
    result = await draftQuoteByHand({ requestId: id, staffId: who.staffId }, realQuoteDraftDeps());
  } catch {
    console.error("new work failed", "quote by hand");
    go(path, "generic");
  }
  if ("quoteId" in result) redirect(`/team/quotes/${result.quoteId}?ok=quoteCreated`);
  go(path, "notReady");
}
