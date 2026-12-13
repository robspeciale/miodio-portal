// Unit tests for the AI results math (src/lib/ai/results.ts): folding the
// database's groups into one line per job and model, practice runs left
// out of every result, outcome rates and cost per outcome, the two sides of
// a split test, and the "chance B beats A" verdict.
import { describe, expect, it } from "vitest";
import {
  compareArms, costPer, foldArms, foldResults, goalCount, isGoalFor, rate, toResultRows, type ResultRow,
} from "../src/lib/ai/results";

const row = (r: Partial<ResultRow>): ResultRow => ({
  job: "intake_chat", model_id: "neon", is_practice: false, experiment_id: null, arm: null, outcome: null,
  conversations: 1, cost_micro_usd: 0, timed: 0, first_reply_ms: null, ...r,
});

describe("foldResults", () => {
  const rows = [
    row({ outcome: null, conversations: 50, cost_micro_usd: 5_000_000, timed: 50, first_reply_ms: 400 }),
    row({ outcome: "session_booked", conversations: 6, cost_micro_usd: 900_000, timed: 6, first_reply_ms: 600 }),
    row({ outcome: "session_paid", conversations: 4, cost_micro_usd: 700_000, timed: 4, first_reply_ms: 500 }),
    row({ model_id: "opus", outcome: "session_booked", conversations: 10, cost_micro_usd: 3_000_000 }),
    row({ job: "assistant", model_id: "sol", outcome: "answered", conversations: 8, cost_micro_usd: 800_000 }),
    // Practice: never in any result, whatever its outcome.
    row({ is_practice: true, outcome: "session_paid", conversations: 3, cost_micro_usd: 2_500_000 }),
    row({ is_practice: true, model_id: "haiku", conversations: 2, cost_micro_usd: 100 }),
  ];

  it("gives one line per job and model, busiest first, with practice apart", () => {
    const { models, practice } = foldResults(rows);
    expect(models.map((m) => `${m.job}/${m.modelId}`)).toEqual(["assistant/sol", "intake_chat/neon", "intake_chat/opus"]);
    expect(practice).toEqual({ conversations: 5, costMicro: 2_500_100 });
    const neon = models.find((m) => m.modelId === "neon")!;
    expect(neon).toMatchObject({ conversations: 60, costMicro: 6_600_000, outcomes: { session_booked: 6, session_paid: 4 } });
    // The first-reply average is weighted: (50 x 400 + 6 x 600 + 4 x 500) / 60.
    expect(neon.firstReplyMs).toBe(427);
    expect(models.find((m) => m.modelId === "opus")!.firstReplyMs).toBeNull();
    // Haiku only ever ran practice: it has no result line at all.
    expect(models.some((m) => m.modelId === "haiku")).toBe(false);
  });

  it("counts a paid session as booked, and works out rates and cost per outcome", () => {
    const neon = foldResults(rows).models.find((m) => m.modelId === "neon")!;
    expect(goalCount(neon, "session_booked")).toBe(10);
    expect(goalCount(neon, "session_paid")).toBe(4);
    expect(rate(goalCount(neon, "session_booked"), neon.conversations)).toBeCloseTo(10 / 60);
    // $6.60 over 10 booked sessions = $0.66 each.
    expect(costPer(neon.costMicro, goalCount(neon, "session_booked"))).toBe(660_000);
  });

  it("has nothing to divide by: null, not zero or infinity", () => {
    expect(rate(0, 0)).toBeNull();
    expect(costPer(1_000, 0)).toBeNull();
  });
});

describe("split test sides", () => {
  it("folds only this test's conversations, by side, and never practice", () => {
    const sides = foldArms([
      row({ experiment_id: "e1", arm: "a", conversations: 20, outcome: "session_booked", cost_micro_usd: 100 }),
      row({ experiment_id: "e1", arm: "a", conversations: 80, cost_micro_usd: 400 }),
      row({ experiment_id: "e1", arm: "b", model_id: "opus", conversations: 30, outcome: "session_paid", cost_micro_usd: 900 }),
      row({ experiment_id: "e2", arm: "b", conversations: 99 }),
      row({ experiment_id: "e1", arm: "b", is_practice: true, conversations: 7 }),
    ], "e1");
    expect(sides.a).toMatchObject({ conversations: 100, costMicro: 500 });
    expect(sides.b).toMatchObject({ conversations: 30, costMicro: 900 });
    expect(goalCount(sides.b, "session_booked")).toBe(30);
  });

  it("checks the outcome fits the job", () => {
    expect(isGoalFor("intake_chat", "session_paid")).toBe(true);
    expect(isGoalFor("assistant", "session_paid")).toBe(false);
    expect(isGoalFor("background", "sent")).toBe(false);
  });
});

describe("compareArms", () => {
  it("is too early to call with no data or close results", () => {
    const none = compareArms({ successes: 0, total: 0 }, { successes: 0, total: 0 });
    expect(none.leader).toBeNull();
    expect(none.probBBeatsA).toBeGreaterThan(0.45);
    expect(none.probBBeatsA).toBeLessThan(0.55);
    expect(compareArms({ successes: 10, total: 100 }, { successes: 12, total: 100 }).leader).toBeNull();
  });

  it("names B at 95% or more and A at 5% or less", () => {
    const b = compareArms({ successes: 10, total: 200 }, { successes: 40, total: 200 });
    expect(b.probBBeatsA).toBeGreaterThan(0.99);
    expect(b.leader).toBe("b");
    expect(compareArms({ successes: 40, total: 200 }, { successes: 10, total: 200 }).leader).toBe("a");
  });

  it("gives the same answer every time (seeded)", () => {
    const x = compareArms({ successes: 15, total: 120 }, { successes: 22, total: 118 });
    expect(compareArms({ successes: 15, total: 120 }, { successes: 22, total: 118 })).toEqual(x);
  });

  it("agrees with the known answer for a simple case", () => {
    // With Beta(1,1) priors, 1 success in 1 for B and 0 in 1 for A gives
    // P(B > A) = P(Beta(2,1) > Beta(1,2)) = 5/6.
    expect(compareArms({ successes: 0, total: 1 }, { successes: 1, total: 1 }).probBBeatsA).toBeCloseTo(5 / 6, 1);
  });
});

describe("toResultRows", () => {
  it("turns the database's text numbers into numbers", () => {
    expect(toResultRows([{ job: "assistant", model_id: "m", is_practice: false, experiment_id: null, arm: null, outcome: "answered",
      conversations: "3", cost_micro_usd: "12345", timed: "2", first_reply_ms: 410 }])).toEqual([
      row({ job: "assistant", model_id: "m", outcome: "answered", conversations: 3, cost_micro_usd: 12345, timed: 2, first_reply_ms: 410 }),
    ]);
  });
});
