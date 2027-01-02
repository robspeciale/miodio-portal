// The live "Your plan" card beside the website's chat (src/lib/intake/so-far.ts).
import { describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

import { chatTurn, type SessionRow, type TranscriptEntry, type TurnChanges } from "@/lib/intake/chat";
import { updateSoFar, type SoFar } from "@/lib/intake/so-far";

const CARD: SoFar = { business: "Plumbing company, 6 people", leak: null, fibers: [{ name: "Missed call, friendly text back", why: "You miss calls on a job" }] };

describe("updateSoFar", () => {
  it("adds what is new and keeps the rest", () => {
    expect(updateSoFar(CARD, { leak: " Missed  calls " })).toEqual({ ...CARD, leak: "Missed calls" });
    expect(updateSoFar(null, { business: "Bakery" })).toEqual({ business: "Bakery", leak: null, fibers: [] });
  });

  it("says nothing changed when nothing did", () => {
    for (const v of [undefined, null, "x", [], {}, { business: CARD.business }, { fibers: CARD.fibers }]) {
      expect(updateSoFar(CARD, v)).toBeNull();
    }
  });

  it("drops amounts, long lines, repeats and wrong shapes, and keeps at most 4 fibers", () => {
    expect(updateSoFar(CARD, { business: "x".repeat(91), leak: "Loses $900 a week", fibers: [{ name: "Only $50" }, 7, null] })).toBeNull();
    const names = ["A", "a", "B", "C", "D", "E"].map((name) => ({ name, why: "Saves you $5" }));
    expect(updateSoFar(CARD, { fibers: names })?.fibers).toEqual(["A", "B", "C", "D"].map((name) => ({ name, why: "" })));
  });

  it("an empty list clears the fibers", () => {
    expect(updateSoFar(CARD, { fibers: [] })?.fibers).toEqual([]);
  });
});

describe("a chat turn", () => {
  const run = async (transcript: TranscriptEntry[], data: object) => {
    const saved: TurnChanges[] = [];
    let sent = "";
    const session: SessionRow = { id: "s", user_id: "u", org_id: null, chat_mode: "ai", ai_conversation_id: null, transcript, has_budget: false, review_starts_at: null, contact_left: false };
    const result = await chatTurn({
      intakeSessionId: "s", message: "We miss calls", answers: null, budget: null, recommendations: null, referralCode: null,
      trafficSource: null, turnstileToken: "t", userId: "u",
    }, {
      store: {
        loadSession: async () => session, startSession: async () => "s", saveConsent: async () => {}, saveTurn: async (_s, _u, c) => { saved.push(c); },
        savePlan: async () => "p", planId: async () => null, loadOffers: async () => [],
        loadPrompt: async () => ({ version: 1, body: "RULES" }), audit: async () => {},
      },
      runAi: async (input) => {
        sent = input.messages.map((m) => String(m.content)).join("\n");
        return { text: "Got it.\n```json\n" + JSON.stringify(data) + "\n```" } as never;
      },
      scheduleBrief: vi.fn(), openTimes: async () => ["2027-01-05T15:00:00.000Z"],
    });
    return { result, saved, sent };
  };
  const before: TranscriptEntry[] = [{ role: "user", text: "Plumbing", at: "t" }, { role: "assistant", text: "Nice.", at: "t", soFar: CARD }];

  it("sends and saves the whole card when it changed, and tells the AI what it said before", async () => {
    const { result, saved, sent } = await run(before, { soFar: { leak: "Missed calls" } });
    const card = { ...CARD, leak: "Missed calls" };
    expect(result).toMatchObject({ reply: "Got it.", soFar: card });
    expect(saved[0].entries[1]).toMatchObject({ soFar: card });
    expect(sent).toContain("Plumbing company, 6 people");
  });

  it("leaves it out when nothing changed", async () => {
    const { result, saved } = await run(before, {});
    expect(result).not.toHaveProperty("soFar");
    expect(saved[0].entries[1]).not.toHaveProperty("soFar");
  });
});
