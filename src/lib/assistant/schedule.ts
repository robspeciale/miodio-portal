// Starting the AI Assistant after a client's message, without making the
// client wait.
//
// The reply box's server action (src/lib/messages/actions.ts) saves the
// message first, then calls assistantAfter(). That hands the work to
// Next.js's after(), which runs it once the response has gone back to the
// browser: the client's message shows at once, and the assistant's reply
// arrives a few seconds later.
//
// Who starts it: anyone on the CLIENT side (an Owner or a Member, or a
// lead) writing in a thread where the assistant is on, who has agreed to the
// AI notice. A message from someone who has not stays with the team. A team member's
// message never does (and a team reply switches the assistant off; see
// migration 20261212104000_ai_assistant.sql).
//
// Note: after() is best effort (if the server stops, the answer is lost and
// the client simply waits for the team). The Build spec's job queue, which
// retries, comes with stage 3's worker.
import "server-only";
import { after } from "next/server";
import { cookies } from "next/headers";
import { can } from "../auth/permissions";
import { createAdminClient } from "../supabase/admin";
import { notify } from "../notifications/notify";
import { runAiJob } from "../ai/run";
import { answerInThread, type Access } from "./answer";
import { supabaseAssistantStore } from "./store";

export type AssistantTrigger = {
  threadId: string;
  messageId: string | null;
  orgId: string;          // the thread's company, read from the database
  fromTeam: boolean;      // the writer is on the MioDio team
  assistantOn: boolean;   // the thread's switch, read with the thread
  agreed: boolean;        // the writer agreed to the AI notice (src/lib/ai-notice)
};

// Should this message get an AI answer? Pure, so the tests can check it.
export const shouldAnswer = (t: Pick<AssistantTrigger, "fromTeam" | "assistantOn" | "agreed">) => !t.fromTeam && t.assistantOn && t.agreed;

// What the writer may see, asked with their own sign-in. A section they may
// not see (say invoices, without billing.view) is never given to the AI,
// because everyone in the thread would then read the answer.
async function accessOf(orgId: string): Promise<Access> {
  const [projects, approvals, invoices] = await Promise.all([
    can("org.view", orgId), can("approvals.view", orgId), can("billing.view", orgId),
  ]);
  return { projects, approvals, invoices };
}

// The writer's portal language (the "locale" cookie, see src/i18n/request.ts),
// used to pick help pages in that language. English when unknown. (Any
// two-letter code is passed on: a language with no help pages simply finds
// none.)
async function languageOf(): Promise<string> {
  try {
    const saved = (await cookies()).get("locale")?.value;
    return saved && /^[a-z]{2}$/.test(saved) ? saved : "en";
  } catch {
    return "en";
  }
}

// Schedules the answer. Returns true when it was scheduled. Never throws
// and never delays the action.
export function assistantAfter(trigger: AssistantTrigger): boolean {
  if (!shouldAnswer(trigger)) return false;
  try {
    after(async () => {
      try {
        // The writer's rights are read here, after the response, with the
        // same sign-in cookies (allowed inside after() in a server action).
        const [access, language] = await Promise.all([accessOf(trigger.orgId), languageOf()]);
        const store = supabaseAssistantStore(createAdminClient());
        await answerInThread(
          { threadId: trigger.threadId, messageId: trigger.messageId, orgId: trigger.orgId, access, language },
          { store, runAiJob: (input) => runAiJob(input), notify },
        );
      } catch {
        // The server key is not set (local work without it), or similar.
        console.error("assistant failed", "start");
      }
    });
    return true;
  } catch {
    // after() works only while answering a request; outside one, skip.
    console.error("assistant failed", "schedule");
    return false;
  }
}
