"use server";
// Server actions for the Intake Chat's team screens:
//   addBriefNoteAction    a staff note beside a lead's brief
//   savePromptAction      a new version of one of the two instructions
// Both write through the signed-in person's own session, so the database
// checks who may do it (the team on that lead; llm.manage after two-factor)
// and writes THEIR name in the audit log. Then back to the page with a short
// message key (?intake=...), shown from messages/en.json (intake.notices).
import { redirect } from "next/navigation";
import { getAuth } from "@/lib/auth/session";
import { isUuid } from "@/lib/team/queries";
import { PROMPT_KEYS, type PromptKey } from "./queries";

const text = (form: FormData, name: string) => String(form.get(name) ?? "").trim();

// The only messages these actions put in the address.
export type IntakeNotice = "noteAdded" | "promptSaved" | "notAllowed" | "invalid" | "generic";
const go = (path: string, notice: IntakeNotice): never => redirect(`${path}?intake=${notice}`);

function errorFor(error: { code?: string } | null): IntakeNotice {
  if (error?.code === "42501") return "notAllowed";
  if (error?.code === "23514" || error?.code?.startsWith("22")) return "invalid";
  return "generic";
}

// Form: org, brief (the version shown, may be empty), body.
export async function addBriefNoteAction(form: FormData): Promise<void> {
  const orgId = text(form, "org");
  const briefId = text(form, "brief");
  const body = text(form, "body");
  if (!isUuid(orgId)) redirect("/team/leads");
  const path = `/team/leads/${orgId}`;
  if (!body || body.length > 5000 || (briefId && !isUuid(briefId))) go(path, "invalid");
  const { supabase } = await getAuth();
  const { error } = await supabase.from("lead_brief_notes").insert({ org_id: orgId, brief_id: briefId || null, body });
  if (error) go(path, errorFor(error));
  go(path, "noteAdded");
}

// Form: key, body. Each save is a new version (public.intake_prompt_save).
export async function savePromptAction(form: FormData): Promise<void> {
  const key = text(form, "key") as PromptKey;
  const body = text(form, "body");
  const path = "/team/ai/prompts";
  if (!PROMPT_KEYS.includes(key) || !body || body.length > 100_000) go(path, "invalid");
  const { supabase } = await getAuth();
  const { error } = await supabase.rpc("intake_prompt_save", { p_key: key, p_body: body });
  if (error) go(path, errorFor(error));
  go(path, "promptSaved");
}
