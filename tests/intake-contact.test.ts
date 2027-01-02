// Unit tests for the chat when the calendar has no open times, and for the
// "leave your name and email" form that then takes its place, with pretend
// stores and a pretend AI (no network, no database):
//   * the AI is told BEFORE it answers whether there are times to show, so
//     its words and what the page shows can never contradict each other;
//   * once a visitor left their details, they are not asked again;
//   * the details are saved, the team is alerted once, and a failed email
//     never hides the "thank you".
// The database side is in tests/db/intake-contact.test.ts.
import { describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

import type { RunAiJobInput, RunAiJobResult } from "../src/lib/ai/run";
import { chatTurn, type IntakeStore, type SessionRow, type TurnChanges } from "../src/lib/intake/chat";
import { saveContact, type ContactDeps } from "../src/lib/intake/contact";
import { CHAT_CLOSING, CHAT_CLOSING_CONTACT, CHAT_CLOSING_DONE, LAST_AI_MESSAGE } from "../src/lib/intake/pace";
import { parseContact } from "../src/lib/intake/validate";

const SESSION = "40000000-0000-4000-8000-000000000001";
const TIMES = ["2027-01-05T15:00:00.000Z"];
const row = (extra: Partial<SessionRow> = {}): SessionRow => ({
  id: SESSION, user_id: "user-1", org_id: null, chat_mode: "ai", ai_conversation_id: null, transcript: [],
  has_budget: false, review_starts_at: null, contact_left: false, ...extra,
});

function makeStore(session: Partial<SessionRow> = {}) {
  const saved: TurnChanges[] = [];
  const store: IntakeStore = {
    loadSession: async () => row(session), startSession: async () => SESSION, saveConsent: async () => {},
    saveTurn: async (_s, _u, changes) => { saved.push(changes); },
    savePlan: async () => "plan-1", planId: async () => null, loadOffers: async () => [],
    loadPrompt: async () => ({ version: 1, body: "RULES" }), audit: async () => {},
  };
  return { store, saved };
}
const aiSays = (reply: string, data: unknown) => vi.fn(async (...[]: [RunAiJobInput]): Promise<RunAiJobResult> => ({
  ok: true, text: `${reply}\n\`\`\`json\n${JSON.stringify(data)}\n\`\`\``, conversationId: "c", modelId: "m", modelName: "M",
  isBackup: false, isSaver: false, tokens: { inputTokens: 1, cachedInputTokens: 0, outputTokens: 1 }, costMicroUsd: 1, firstReplyMs: 1,
}));
const say = (message: string) => ({
  intakeSessionId: SESSION, message, userId: "user-1", answers: null, budget: null, recommendations: null,
  referralCode: null, trafficSource: null, turnstileToken: "t",
});
const told = (ai: ReturnType<typeof aiSays>) => ai.mock.calls[0][0].messages.map((m) => m.content).join("\n");

describe("the chat knows whether there are open times before it answers", () => {
  it.each([["the calendar can't be reached", null], ["the calendar is full", []]])("%s: the AI is told to point to the form", async (_n, open) => {
    const ai = aiSays("Leave your name and email below.", { offerBooking: true });
    const { store } = makeStore();
    const out = await chatTurn(say("Let's do it"), { store, runAi: ai, scheduleBrief: vi.fn(), openTimes: async () => open });
    expect(told(ai)).toMatch(/no open times to show/i);
    expect(out).toMatchObject({ offerBooking: true, bookingTimes: [] });
  });

  it("with open times the AI hears nothing about a form", async () => {
    const ai = aiSays("Pick a time below.", { offerBooking: true });
    const { store } = makeStore();
    const out = await chatTurn(say("Let's do it"), { store, runAi: ai, scheduleBrief: vi.fn(), openTimes: async () => TIMES });
    expect(told(ai)).not.toMatch(/no open times/i);
    expect(out).toMatchObject({ bookingTimes: TIMES });
  });

  it("a visitor who already left their details is not asked again", async () => {
    const ai = aiSays("Anything else?", { offerBooking: true });
    const { store } = makeStore({ contact_left: true });
    const out = await chatTurn(say("Thanks"), { store, runAi: ai, scheduleBrief: vi.fn(), openTimes: async () => null });
    expect(told(ai)).toMatch(/already left their name and email/i);
    expect(out).not.toHaveProperty("offerBooking");
  });

  it("the closing line of a very long chat matches what is shown", async () => {
    const transcript = Array.from({ length: LAST_AI_MESSAGE }, () => ({ role: "user" as const, text: "hi", at: "" }));
    const run = (session: Partial<SessionRow>, open: string[] | null) =>
      chatTurn(say("more"), { store: makeStore({ transcript, ...session }).store, runAi: aiSays("x", {}), scheduleBrief: vi.fn(), openTimes: async () => open });
    expect(await run({}, TIMES)).toMatchObject({ reply: CHAT_CLOSING, bookingTimes: TIMES });
    expect(await run({}, null)).toMatchObject({ reply: CHAT_CLOSING_CONTACT, bookingTimes: [] });
    const done = await run({ contact_left: true }, null);
    expect(done).toMatchObject({ reply: CHAT_CLOSING_DONE });
    expect(done).not.toHaveProperty("offerBooking");
  });
});

describe("leaving a name and email", () => {
  const input = { intakeSessionId: SESSION, name: "Ana Diaz", email: "ana@example.com", phone: null, userId: "user-1" };
  const make = (session: Partial<SessionRow> | null, extra: Partial<ContactDeps> = {}) => {
    const lines: TurnChanges[] = [];
    const deps: ContactDeps = {
      store: {
        loadSession: async () => (session ? row(session) : null),
        saveTurn: async (_s, _u, c) => { lines.push(c); },
        saveContact: vi.fn(async () => ({ orgId: null, needsAccount: true, first: true })),
      },
      sendAccountLink: vi.fn(async () => "sent"), alertTeam: vi.fn(), scheduleBrief: vi.fn(), ...extra,
    };
    return { deps, lines };
  };

  it("saves it, thanks them by name, alerts the team and sends the account link", async () => {
    const { deps, lines } = make({});
    const out = await saveContact(input, deps);
    expect(out).toMatchObject({ reply: expect.stringMatching(/Ana.*ana@example\.com/) });
    expect(deps.store.saveContact).toHaveBeenCalledWith(SESSION, "user-1", input);
    expect(deps.alertTeam).toHaveBeenCalledWith(SESSION, null);
    expect(deps.sendAccountLink).toHaveBeenCalledWith("ana@example.com");
    expect(lines[0].entries.map((e) => e.role)).toEqual(["user", "assistant"]);
  });

  it("a correction is saved without a second alert; a failed email changes nothing for the visitor", async () => {
    const { deps } = make({ contact_left: true }, { sendAccountLink: vi.fn(async () => { throw new Error("down"); }) });
    deps.store.saveContact = vi.fn(async () => ({ orgId: null, needsAccount: true, first: false }));
    const quiet = vi.spyOn(console, "error").mockImplementation(() => {});
    expect(await saveContact(input, deps)).toHaveProperty("reply");
    expect(deps.alertTeam).not.toHaveBeenCalled();
    quiet.mockRestore();
  });

  it("someone else's chat, or an unknown one, is not found", async () => {
    for (const s of [null, { user_id: "user-2" }]) {
      const { deps } = make(s);
      expect(await saveContact(input, deps)).toEqual({ notFound: true });
      expect(deps.store.saveContact).not.toHaveBeenCalled();
    }
  });

  it("the request check: name and email required, phone optional", () => {
    const good = { intakeSessionId: SESSION, name: " Ana  Diaz ", email: "Ana@Example.com", turnstileToken: "tok" };
    expect(parseContact(good)).toMatchObject({ name: "Ana Diaz", email: "ana@example.com", phone: null });
    expect(parseContact({ ...good, phone: "(555) 010-2030" })).toMatchObject({ phone: "(555) 010-2030" });
    for (const bad of [{ ...good, name: "" }, { ...good, email: "ana" }, { ...good, phone: "call me" }, { ...good, extra: 1 }, { ...good, turnstileToken: "" }]) {
      expect(parseContact(bad)).toBeNull();
    }
  });
});
