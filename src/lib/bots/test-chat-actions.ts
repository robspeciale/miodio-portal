"use server";
// The test site's "Website chat test" (/team/settings/test-chat). Until the
// website's chat is connected to the portal, an admin can play the client:
// each message goes through the REAL AI Intake Chat (chatTurn, the same code
// the website will call), in a chat that belongs to the test lead company
// they picked. Like a real lead's chat, every saved message then rewrites
// the session brief and, when the chat recommends MioDio Command Center,
// makes the automatic draft quote with suggested bots (chat-quote.ts).
//
// Only when PORTAL_TEST_TOOLS is "1" (the test site) and only for admins
// (settings.manage). The chat is marked as a test in its traffic source.
import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { getAuth } from "@/lib/auth/session";
import { can } from "@/lib/auth/permissions";
import { isUuid } from "@/lib/agreements/queries";
import { createAdminClient } from "@/lib/supabase/admin";
import { chatTurn } from "@/lib/intake/chat";
import { bookPlanReview } from "@/lib/intake/book";
import { saveContact } from "@/lib/intake/contact";
import { realBookDeps, realChatDeps, realContactDeps } from "@/lib/intake/store";
import { parseBook, parseContact } from "@/lib/intake/validate";
import { testToolsOn } from "./test-tools";

const PAGE = "/team/settings/test-chat";

// Back to the page with the chat open (and an error key when something failed).
function back(org: string, session: string | null, error?: string): never {
  const q = new URLSearchParams({ org });
  if (session) q.set("session", session);
  if (error) q.set("error", error);
  redirect(`${PAGE}?${q}`);
}

export async function testChatSend(form: FormData) {
  if (!testToolsOn()) redirect("/team/settings");
  const org = String(form.get("org") ?? "");
  const sent = String(form.get("session") ?? "");
  const message = String(form.get("message") ?? "").trim().slice(0, 2000);
  if (!isUuid(org)) redirect(PAGE);
  if (!(await can("settings.manage"))) back(org, null, "notAllowed");
  if (!message) back(org, isUuid(sent) ? sent : null, "empty");

  const { claims } = await getAuth();
  const userId = typeof claims?.sub === "string" ? claims.sub : null;
  if (!userId) redirect("/sign-in");
  const admin = createAdminClient();
  // The company must be a lead (the website chat only ever makes leads).
  const { data: company } = await admin.from("organizations").select("status").eq("id", org).maybeSingle();
  if (company?.status !== "lead") back(org, null, "notLead");

  // A new chat: started for this admin (playing the visitor) and given to the
  // lead company straight away, as if the visitor had confirmed their email.
  const deps = realChatDeps(admin);
  let session = isUuid(sent) ? sent : null;
  if (!session) {
    session = await deps.store.startSession(userId, null, { source: "portal_test_chat" });
    const { error } = await admin.from("intake_sessions").update({ org_id: org }).eq("id", session);
    if (error) back(org, null, "failed");
  }
  const result = await chatTurn({
    intakeSessionId: session, message, userId, answers: null, budget: null,
    recommendations: null, referralCode: null, trafficSource: null, turnstileToken: "test-page",
  }, deps);
  if ("notFound" in result) back(org, null, "failed");
  back(org, session, result.mode === "scripted" ? "aiPaused" : undefined);
}

// The visitor tapped a time for the free plan review. The same code as the
// website's POST /api/intake/book: it books the REAL calendar and Cal.com
// sends the invitation. The answer is saved in the chat, so the page only
// has to open again.
export async function testChatBook(start: string, form: FormData) {
  if (!testToolsOn()) redirect("/team/settings");
  const org = String(form.get("org") ?? "");
  const session = String(form.get("session") ?? "");
  if (!isUuid(org) || !isUuid(session)) redirect(PAGE);
  if (!(await can("settings.manage"))) back(org, null, "notAllowed");
  const input = parseBook({
    intakeSessionId: session, start, name: form.get("name"), email: form.get("email"),
    timeZone: form.get("timeZone"), turnstileToken: "test-page",
  });
  if (!input) back(org, session, "nameEmail");

  const { claims } = await getAuth();
  const userId = typeof claims?.sub === "string" ? claims.sub : null;
  if (!userId) redirect("/sign-in");
  const origin = `https://${(await headers()).get("host")}`; // this site, for links in emails
  const result = await bookPlanReview({ ...input, userId }, realBookDeps(origin, createAdminClient()));
  back(org, session, "notFound" in result ? "failed" : undefined);
}

// The visitor left their name and email because there are no open times. The
// same code as the website's POST /api/intake/contact.
export async function testChatContact(form: FormData) {
  if (!testToolsOn()) redirect("/team/settings");
  const org = String(form.get("org") ?? "");
  const session = String(form.get("session") ?? "");
  if (!isUuid(org) || !isUuid(session)) redirect(PAGE);
  if (!(await can("settings.manage"))) back(org, null, "notAllowed");
  const phone = String(form.get("phone") ?? "").trim();
  const input = parseContact({
    intakeSessionId: session, name: form.get("name"), email: form.get("email"),
    ...(phone ? { phone } : {}), turnstileToken: "test-page",
  });
  if (!input) back(org, session, "nameEmail");

  const { claims } = await getAuth();
  const userId = typeof claims?.sub === "string" ? claims.sub : null;
  if (!userId) redirect("/sign-in");
  const origin = `https://${(await headers()).get("host")}`; // this site, for links in emails
  const result = await saveContact({ ...input, userId }, realContactDeps(origin, createAdminClient()));
  back(org, session, "notFound" in result ? "failed" : undefined);
}

// The test site has no lead companies of its own: this makes a pretend one
// (status "lead", named by the admin) to chat for. Test site and admins only.
export async function testLeadCreate(form: FormData) {
  if (!testToolsOn()) redirect("/team/settings");
  if (!(await can("settings.manage"))) redirect(`${PAGE}?error=notAllowed`);
  const name = String(form.get("name") ?? "").trim().slice(0, 120) || "Test lead company";
  const { data, error } = await createAdminClient().from("organizations")
    .insert({ name, status: "lead" }).select("id").single();
  if (error || !data) redirect(`${PAGE}?error=failed`);
  redirect(`${PAGE}?org=${data.id}`);
}
