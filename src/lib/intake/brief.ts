// The brief for the Strategy Session host (plan, "Brief for the session
// host"; Build spec flow 1 step 8 and "AI specifics > Session briefs").
//
// writeBrief(intakeSessionId) writes a NEW version of the lead's brief to
// public.lead_briefs (rows are never edited), with the model and the prompt
// version that wrote it. It holds:
//   recommended   the plan's offers, with a description of each and the reason
//   alternatives  the plan's alternatives, plus the AI's other ideas
//   pain_points   the visitor's problems in their own words
//   tools         the tools they use today
//   questions     questions to ask in the session
//   budget        the budget comfort range (cents)
//   contact       name, email and company
//   ai_read       the AI's short read of the customer
// The facts (plan, budget, contact) come from the database, never from the
// model; the model writes only the words around them.
//
// When the AI is paused (cap, limit, unavailable), or its answer is unusable
// or states a price twice, the brief is filled from a plain template with
// the visitor's own answers instead ("template" as its model). Nobody sees
// an error.
//
// The brief is NEVER shown to the lead: only the team on that lead can read
// lead_briefs (row-level security, tests/db/intake.test.ts).
// After each brief, the host of the confirmed session (else the deal's
// owner) is alerted (src/lib/intake/alerts.ts).
//
// Called after the response (Next.js after()) from: the email confirmation
// that turns a chat into a lead account (src/lib/capture/writes.ts), a new
// Strategy Session booking for an existing lead (Cal.com webhook), and each
// new chat answer from a lead (src/lib/intake/chat.ts).
import "server-only";
import { after } from "next/server";
import { createTranslator } from "next-intl";
import messages from "../../../messages/en.json";
import { checkPrices, findAmounts } from "../ai/price-guard";
import type { RunAiJobInput, RunAiJobResult } from "../ai/run";
import type { AiMessage } from "../ai/providers";
import { catalogText, listedCents, splitAnswer, type OfferInfo, type PlanItem } from "./format";
import type { TranscriptEntry } from "./chat";

const t = createTranslator({ locale: "en", messages, namespace: "intake.briefTemplate" });

export const BRIEF_PROMPT_KEY = "intake_chat.brief";
// The "model" and "prompt version" saved on a template brief.
export const TEMPLATE = "template";

export type BriefSession = {
  id: string;
  org_id: string | null;
  user_id: string | null;
  chat_mode: "ai" | "scripted";
  transcript: TranscriptEntry[];
  answers: Record<string, unknown>;
  budget: { lowCents: number | null; highCents: number | null } | null;
};
export type Contact = { name: string | null; email: string | null; company: string | null };

export type Brief = {
  source: "ai" | "template";
  recommended: { offer: string; name: string; description: string | null; reason: string }[];
  alternatives: { offer: string; name: string; reason: string }[];
  alternative_ideas: string[];
  pain_points: string[];
  tools: string[];
  questions: string[];
  budget: { low_cents: number | null; high_cents: number | null } | null;
  contact: Contact;
  ai_read: string | null;
  chat_mode: "ai" | "scripted";
};

export interface BriefStore {
  loadSession(id: string): Promise<BriefSession | null>;
  loadPlan(sessionId: string): Promise<{ recommendations: PlanItem[]; alternatives: PlanItem[] } | null>;
  loadContact(orgId: string, userId: string | null): Promise<Contact>;
  loadOffers(): Promise<OfferInfo[]>;
  loadPrompt(key: string): Promise<{ version: number; body: string } | null>;
  // Returns the new version number.
  saveBrief(orgId: string, sessionId: string, brief: Brief, model: string, promptVersion: string): Promise<number>;
  audit(action: string, orgId: string | null, targetId: string, summary: string, details: Record<string, unknown>): Promise<void>;
}

export type BriefDeps = {
  store: BriefStore;
  runAi: (input: RunAiJobInput) => Promise<RunAiJobResult>;
  alert: (orgId: string) => void; // "a brief is ready" (to the host, else the deal's owner)
};

// The answer format the brief model must use (kept in code, like the chat's).
export const BRIEF_FORMAT = `ANSWER FORMAT (required)
Answer with exactly one fenced JSON block and nothing else:
\`\`\`json
{"pain_points": ["..."], "tools": ["..."], "questions": ["..."], "alternative_ideas": ["..."], "ai_read": "..."}
\`\`\`
Each list has at most 8 short items. Leave a list empty when the chat does not say.`;

const strings = (v: unknown, max = 8, len = 300): string[] =>
  Array.isArray(v)
    ? v.filter((s): s is string => typeof s === "string" && s.trim() !== "").map((s) => s.trim().slice(0, len)).slice(0, max)
    : [];

// The model's part of the brief, or null when the answer is unusable.
export function readBriefAnswer(text: string): Pick<Brief, "pain_points" | "tools" | "questions" | "alternative_ideas" | "ai_read"> | null {
  let json = splitAnswer(text).json;
  if (json === null) {
    try {
      json = JSON.parse(text);
    } catch {
      return null;
    }
  }
  if (typeof json !== "object" || json === null || Array.isArray(json)) return null;
  const v = json as Record<string, unknown>;
  const aiRead = typeof v.ai_read === "string" && v.ai_read.trim() ? v.ai_read.trim().slice(0, 1500) : null;
  const out = {
    pain_points: strings(v.pain_points), tools: strings(v.tools, 12, 80), questions: strings(v.questions),
    alternative_ideas: strings(v.alternative_ideas), ai_read: aiRead,
  };
  return out.pain_points.length || out.questions.length || out.ai_read ? out : null;
}

// The visitor's own lines (their words), oldest first.
const visitorLines = (s: BriefSession) => s.transcript.filter((e) => e.role === "user").map((e) => e.text);

// The parts of every brief that come from the database.
function facts(session: BriefSession, plan: Awaited<ReturnType<BriefStore["loadPlan"]>>, offers: OfferInfo[], contact: Contact) {
  const byKey = new Map(offers.map((o) => [o.key, o]));
  const name = (key: string) => byKey.get(key)?.name ?? key;
  return {
    recommended: (plan?.recommendations ?? []).map((r) => ({
      offer: r.offer, name: name(r.offer), description: byKey.get(r.offer)?.description ?? null, reason: r.reason,
    })),
    alternatives: (plan?.alternatives ?? []).map((r) => ({ offer: r.offer, name: name(r.offer), reason: r.reason })),
    budget: session.budget ? { low_cents: session.budget.lowCents, high_cents: session.budget.highCents } : null,
    contact,
    chat_mode: session.chat_mode,
  };
}

// The plain template, used whenever the AI cannot write the brief.
export function templateBrief(session: BriefSession, base: ReturnType<typeof facts>): Brief {
  const tools = typeof session.answers.tools === "string" ? [session.answers.tools.slice(0, 300)] : [];
  return {
    source: "template",
    ...base,
    alternative_ideas: [],
    pain_points: visitorLines(session).slice(0, 8).map((s) => s.slice(0, 300)),
    tools,
    questions: [t("questions.goal"), t("questions.tools"), t("questions.time"), t("questions.decide")],
    ai_read: null,
  };
}

// Writes the next brief version for this chat's lead. Returns the version
// and where it came from, or null when the chat has no lead account yet
// (a brief always belongs to a company). Never throws for an AI problem.
export async function writeBrief(
  intakeSessionId: string,
  deps: BriefDeps,
): Promise<{ version: number; source: "ai" | "template" } | null> {
  const { store } = deps;
  const session = await store.loadSession(intakeSessionId);
  if (!session?.org_id) return null;
  const orgId = session.org_id;
  const [plan, offers, contact, prompt] = await Promise.all([
    store.loadPlan(session.id), store.loadOffers(), store.loadContact(orgId, session.user_id), store.loadPrompt(BRIEF_PROMPT_KEY),
  ]);
  const base = facts(session, plan, offers, contact);
  const typed = visitorLines(session).join("\n");

  const save = async (brief: Brief, model: string, promptVersion: string) => {
    const version = await store.saveBrief(orgId, session.id, brief, model, promptVersion);
    deps.alert(orgId);
    return { version, source: brief.source };
  };
  const template = () => save(templateBrief(session, base), TEMPLATE, TEMPLATE);
  if (!prompt) return template();

  // The model gets the fixed instructions first (cache-friendly), then one
  // message with this visitor's chat, answers and plan as JSON.
  const request: RunAiJobInput = {
    job: "session_brief",
    orgId,
    intakeSessionId: session.id,
    instructions: `${prompt.body.trim()}\n\n${catalogText(offers)}\n\n${BRIEF_FORMAT}`,
    messages: [{
      role: "user",
      content: JSON.stringify({
        chat: session.transcript.slice(-80).map((e) => ({ from: e.role === "user" ? "visitor" : "chat", text: e.text })),
        answers: session.answers, plan: { recommended: base.recommended, alternatives: base.alternatives },
        budget: base.budget,
      }),
    }],
    // Thinking counts toward this limit. At 1,200 tokens and full thinking the
    // model used it all up, so the answer came back cut off, was asked for a
    // second time, and the plain template was saved in the end.
    maxOutputTokens: 4000,
    thinkLittle: true,
  };
  // Every text the AI wrote, for the price guard.
  const aiText = (p: NonNullable<ReturnType<typeof readBriefAnswer>>) =>
    [...p.pain_points, ...p.tools, ...p.questions, ...p.alternative_ideas, p.ai_read ?? ""].join("\n");

  let extra: AiMessage[] = [];
  let conversationId: string | undefined;
  for (let attempt = 1; attempt <= 2; attempt++) {
    const r = await deps.runAi({ ...request, conversationId, messages: [...request.messages, ...extra] });
    if ("paused" in r) return template();
    conversationId = r.conversationId;
    const part = readBriefAnswer(r.text);
    const check = part ? checkPrices(aiText(part), listedCents(offers), typed) : null;
    if (part && check?.ok) {
      return save({ source: "ai", ...base, ...part }, r.modelName, `${BRIEF_PROMPT_KEY} v${prompt.version}`);
    }
    if (attempt === 2) {
      // A price twice over is audited (how many amounts only); then the template.
      if (check && !check.ok) {
        await store.audit("ai.price_fallback", orgId, session.id,
          "The session brief stated a price that is not listed twice; the template brief was used instead",
          { job: "session_brief", amounts: findAmounts(aiText(part!)).length });
      }
      return template();
    }
    extra = [
      { role: "assistant", content: r.text || "(empty)" },
      { role: "user", content: check && !check.ok
        ? "(Note from the MioDio portal: your answer stated a dollar amount that is not a listed price or a figure the visitor typed. Answer again without it, in the same format.)"
        : "(Note from the MioDio portal: your answer was not in the required format. Answer again with only the JSON block.)" },
    ];
  }
  return template();
}

// MCC bots part 3: after the brief, the automatic MCC draft quote with
// suggested bots, when the chat recommends MioDio Command Center (once per
// chat; src/lib/bots/chat-quote.ts). Never throws.
async function draftQuoteAfter(intakeSessionId: string): Promise<void> {
  const { runChatQuote } = await import("../bots/chat-quote-store");
  await runChatQuote(intakeSessionId);
}

// For route handlers and server actions: write the brief after the response
// (Next.js after()), so the visitor or the person signing in never waits.
// Never throws. The real outside world is loaded lazily, so this file stays
// light to import.
export function scheduleBrief(intakeSessionId: string): void {
  try {
    after(async () => {
      try {
        const { realBriefDeps } = await import("./store");
        await writeBrief(intakeSessionId, realBriefDeps());
        await draftQuoteAfter(intakeSessionId);
      } catch (error) {
        console.error("brief failed", (error as { code?: string })?.code ?? "error");
      }
    });
  } catch {
    console.error("brief failed", "outside a request");
  }
}

// The same, for a lead company: the brief of its newest chat. Used where the
// code knows the company but not the chat (a new account, a new booking).
export function scheduleBriefForOrg(orgId: string): void {
  try {
    after(async () => {
      try {
        const { realBriefDeps, newestSessionOf } = await import("./store");
        const sessionId = await newestSessionOf(orgId);
        if (sessionId) {
          await writeBrief(sessionId, realBriefDeps());
          await draftQuoteAfter(sessionId);
        }
      } catch (error) {
        console.error("brief failed", (error as { code?: string })?.code ?? "error");
      }
    });
  } catch {
    console.error("brief failed", "outside a request");
  }
}
