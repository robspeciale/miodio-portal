// Unit tests for the AI rules that need no database: the cost maths
// (src/lib/ai/cost.ts), model picking (src/lib/ai/picking.ts) and the
// spending cap (src/lib/ai/cap.ts).
import { describe, expect, it } from "vitest";
import {
  costMicroUsd, formatMicroUsd, formatPricePerMillion, parseDollarsToCents, parsePricePerMillion,
} from "../src/lib/ai/cost";
import { pickModel, type Assignment } from "../src/lib/ai/picking";
import { eventsDue, isPaused, isSaverOn, monthOf, projectMonth, projectedOver, alertsSuperadmins } from "../src/lib/ai/cap";

// Prices in micro-dollars per million tokens (as llm_models stores them).
const OPUS = { input_micro_usd: 4_000_000, output_micro_usd: 20_000_000, cached_micro_usd: 200_000 };
const HYDROGEN = { input_micro_usd: 1_500_000, output_micro_usd: 7_500_000, cached_micro_usd: 75_000 };
const HAIKU = { input_micro_usd: 100_000, output_micro_usd: 500_000, cached_micro_usd: 10_000 };

describe("cost maths", () => {
  it("a million tokens of each kind cost exactly the listed prices", () => {
    expect(costMicroUsd({ inputTokens: 1_000_000, cachedInputTokens: 0, outputTokens: 0 }, OPUS)).toBe(4_000_000);   // $4
    expect(costMicroUsd({ inputTokens: 0, cachedInputTokens: 0, outputTokens: 1_000_000 }, OPUS)).toBe(20_000_000); // $20
    expect(costMicroUsd({ inputTokens: 0, cachedInputTokens: 1_000_000, outputTokens: 0 }, OPUS)).toBe(200_000);    // $0.20
  });

  it("cached tokens cost the cached price, not the input price", () => {
    // 6,000 instructions read from the cache + 2,000 fresh + 800 output on Opus 5.5:
    // 6,000 x $0.20/M = $0.0012; 2,000 x $4/M = $0.008; 800 x $20/M = $0.016.
    const cached = costMicroUsd({ inputTokens: 2_000, cachedInputTokens: 6_000, outputTokens: 800 }, OPUS);
    expect(cached).toBe(1_200 + 8_000 + 16_000);
    const uncached = costMicroUsd({ inputTokens: 8_000, cachedInputTokens: 0, outputTokens: 800 }, OPUS);
    expect(uncached).toBe(32_000 + 16_000);
    expect(cached).toBeLessThan(uncached);
  });

  it("rounds to the nearest micro-dollar, half up, like the database's check", () => {
    // 5 cached tokens on Hydrogen: 5 x 75,000 / 1,000,000 = 0.375 -> 0.
    expect(costMicroUsd({ inputTokens: 0, cachedInputTokens: 5, outputTokens: 0 }, HYDROGEN)).toBe(0);
    // 1 output token on Haiku: 0.5 -> 1 (half up).
    expect(costMicroUsd({ inputTokens: 0, cachedInputTokens: 0, outputTokens: 1 }, HAIKU)).toBe(1);
    // 3 input tokens on Hydrogen: 4.5 -> 5.
    expect(costMicroUsd({ inputTokens: 3, cachedInputTokens: 0, outputTokens: 0 }, HYDROGEN)).toBe(5);
  });

  it("a typical site chat on Opus lands near the research's estimate ($0.42)", () => {
    // About 46,000 fresh input, 12 x 6,000 instruction tokens from the cache, 9,600 output.
    const cost = costMicroUsd({ inputTokens: 46_000, cachedInputTokens: 72_000, outputTokens: 9_600 }, OPUS);
    expect(cost / 1_000_000).toBeCloseTo(0.39, 2);
  });

  it("formats and reads prices and amounts", () => {
    expect(formatMicroUsd(26_400)).toBe("$0.0264");
    expect(formatMicroUsd(1_234_567)).toBe("$1.23");
    expect(formatMicroUsd(0)).toBe("$0.00");
    expect(formatPricePerMillion(75_000)).toBe("$0.075");
    expect(formatPricePerMillion(4_000_000)).toBe("$4.00");
    expect(parsePricePerMillion("0.075")).toBe(75_000);
    expect(parsePricePerMillion("$4")).toBe(4_000_000);
    expect(parsePricePerMillion("-1")).toBeNull();
    expect(parsePricePerMillion("abc")).toBeNull();
    expect(parsePricePerMillion("5000")).toBeNull(); // over $1,000 per million
    expect(parseDollarsToCents("150")).toBe(15_000);
    expect(parseDollarsToCents("$2.50")).toBe(250);
    expect(parseDollarsToCents("1,000")).toBe(100_000);
    expect(parseDollarsToCents("2.505")).toBeNull();
  });
});

describe("model picking", () => {
  const settings = { default_model_id: "opus", backup_model_id: "sonnet", saver_model_id: "sonnet" };
  const own: Assignment = { model_id: "neon", backup_model_id: "opus", keep_own_on_saver: false };

  it("uses the job's model and backup", () => {
    expect(pickModel({ assignment: own, settings, saverOn: false })).toEqual({ modelId: "neon", backupModelId: "opus", saver: false, experimentId: null, arm: null });
  });

  it("uses the settings' fallback when the job has no model (or no row)", () => {
    const empty: Assignment = { model_id: null, backup_model_id: null, keep_own_on_saver: false };
    expect(pickModel({ assignment: empty, settings, saverOn: false })).toEqual({ modelId: "opus", backupModelId: "sonnet", saver: false, experimentId: null, arm: null });
    expect(pickModel({ assignment: null, settings, saverOn: false })).toEqual({ modelId: "opus", backupModelId: "sonnet", saver: false, experimentId: null, arm: null });
  });

  it("from the saver point a NEW conversation gets the saver model", () => {
    expect(pickModel({ assignment: own, settings, saverOn: true })).toEqual({ modelId: "sonnet", backupModelId: "opus", saver: true, experimentId: null, arm: null });
  });

  it("a job flagged to keep its own model keeps it when the saver is on", () => {
    expect(pickModel({ assignment: { ...own, keep_own_on_saver: true }, settings, saverOn: true }))
      .toEqual({ modelId: "neon", backupModelId: "opus", saver: false, experimentId: null, arm: null });
  });

  it("a conversation keeps the model saved on it, saver or not", () => {
    expect(pickModel({ assignment: own, settings, saverOn: true, saved: { model_id: "neon", saver: false } }))
      .toEqual({ modelId: "neon", backupModelId: "opus", saver: false, experimentId: null, arm: null });
    expect(pickModel({ assignment: own, settings, saverOn: false, saved: { model_id: "sonnet", saver: true } }))
      .toEqual({ modelId: "sonnet", backupModelId: "opus", saver: true, experimentId: null, arm: null });
  });

  it("a backup equal to the model is no backup", () => {
    const sameBackup: Assignment = { model_id: "sonnet", backup_model_id: null, keep_own_on_saver: false };
    expect(pickModel({ assignment: sameBackup, settings, saverOn: false }).backupModelId).toBeNull();
  });
});

describe("the spending cap", () => {
  const s = { monthly_cap_cents: 15_000, alert_percents: [50, 80], saver_percent: 80 };   // $150
  const usd = (d: number) => Math.round(d * 1_000_000);

  it("months are calendar months in UTC", () => {
    expect(monthOf(new Date("2026-12-31T23:59:59Z"))).toBe("2026-12-01");
    expect(monthOf(new Date("2027-01-01T00:00:00Z"))).toBe("2027-01-01");
    // 7pm on Dec 31 in New York is already January in UTC.
    expect(monthOf(new Date("2026-12-31T19:00:00-05:00"))).toBe("2027-01-01");
  });

  it("saver from 80%, paused from 100%", () => {
    expect(isSaverOn(usd(119.99), s)).toBe(false);
    expect(isSaverOn(usd(120), s)).toBe(true);
    expect(isPaused(usd(149.99), s)).toBe(false);
    expect(isPaused(usd(150), s)).toBe(true);
  });

  it("names each event reached that has not fired yet this month", () => {
    expect(eventsDue(usd(74), s, [])).toEqual([]);
    expect(eventsDue(usd(75), s, [])).toEqual(["alert_50"]);
    expect(eventsDue(usd(75), s, ["alert_50"])).toEqual([]);                    // once a month
    expect(eventsDue(usd(121), s, ["alert_50"])).toEqual(["alert_80", "saver_on"]);
    expect(eventsDue(usd(151), s, [])).toEqual(["alert_50", "alert_80", "saver_on", "paused"]);
    expect(eventsDue(usd(151), s, ["alert_50", "alert_80", "saver_on", "paused"])).toEqual([]);
  });

  it("alerts the superadmins for alert points, a pause and the projection; not for the saver itself", () => {
    expect(["alert_50", "alert_80", "paused", "projected_over"].every(alertsSuperadmins)).toBe(true);
    expect(alertsSuperadmins("saver_on")).toBe(false);
    expect(alertsSuperadmins("resumed")).toBe(false);
  });

  it("projects the month from the pace so far", () => {
    // $50 by the end of Dec 10 (10 of 31 days) -> $155 for December.
    const now = new Date("2026-12-11T00:00:00Z");
    expect(projectMonth(usd(50), now)).toBe(usd(155));
    expect(projectedOver(usd(50), s, now)).toBe(true);
    expect(projectedOver(usd(40), s, now)).toBe(false);
    // The first day counts as a whole day: $5 an hour after midnight projects $155, not $3,720.
    expect(projectMonth(usd(5), new Date("2026-12-01T01:00:00Z"))).toBe(usd(155));
  });
});
