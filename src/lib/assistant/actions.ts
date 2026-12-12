"use server";
// Server actions for the team's assistant panel on a conversation page:
//   * switch the AI Assistant on or off in one thread;
//   * claim a handoff ("I'll take this one").
// They run with the team member's own sign-in cookies, so the database's
// rules apply: only team members who reach the company (after two-factor,
// never while viewing as a client) may change the switch
// (policy "threads: staff manage") or claim a handoff, and only for
// themselves (policy "ai_handoffs: staff claim"). Both changes write an
// audit entry through the tables' audit triggers.
import { refresh } from "next/cache";
import { getAuth } from "@/lib/auth/session";
import { isUuid } from "@/lib/team/queries";

export type PanelState = { error?: "notAllowed" | "generic"; done?: number };

// Postgres code 42501 = refused by a rule. "PGRST116"/no row = not allowed
// either (the rules hid the row).
const errorFor = (code: string | undefined): PanelState["error"] => (code === "42501" ? "notAllowed" : "generic");

// The form sends: thread, and on ("true" or "false").
export async function setAssistant(_prev: PanelState, form: FormData): Promise<PanelState> {
  const threadId = String(form.get("thread") ?? "");
  const on = form.get("on") === "true";
  if (!isUuid(threadId)) return { error: "generic" };
  const { supabase, state } = await getAuth();
  if (state.staffRole === null) return { error: "notAllowed" };
  const { data, error } = await supabase.from("threads").update({ assistant_on: on }).eq("id", threadId).select("id");
  if (error) return { error: errorFor(error.code) };
  if (!data?.length) return { error: "notAllowed" };
  refresh();
  return { done: Date.now() };
}

// The form sends: handoff (its id). The database fills in the time and
// refuses a handoff someone already claimed.
export async function claimHandoff(_prev: PanelState, form: FormData): Promise<PanelState> {
  const handoffId = String(form.get("handoff") ?? "");
  if (!isUuid(handoffId)) return { error: "generic" };
  const { supabase, claims } = await getAuth();
  const me = claims?.sub as string | undefined;
  if (!me) return { error: "notAllowed" };
  const { data, error } = await supabase.from("ai_handoffs").update({ claimed_by: me })
    .eq("id", handoffId).is("claimed_by", null).select("id");
  if (error) return { error: errorFor(error.code) };
  if (!data?.length) return { error: "notAllowed" };
  refresh();
  return { done: Date.now() };
}
