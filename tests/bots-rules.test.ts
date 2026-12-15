// The MCC bot-count rules the screens use (src/lib/bots/rules.ts).
import { describe, expect, it } from "vitest";
import { botsLeft, mccPlan, overUsual } from "@/lib/bots/rules";

describe("mcc bot rules", () => {
  it("finds the plan from the quote's offers (Starter wins)", () => {
    expect(mccPlan(["mcc_full"])).toBe("full");
    expect(mccPlan(["mcc_full", "mcc_starter"])).toBe("starter");
    expect(mccPlan(["ai_fibers", null])).toBeNull();
  });
  it("Starter stops at 5; Full has no hard cap but warns past 20", () => {
    expect(botsLeft("starter", 3)).toBe(2);
    expect(botsLeft("starter", 7)).toBe(0);
    expect(botsLeft("full", 40)).toBe(Infinity);
    expect(overUsual("full", 20)).toBe(false);
    expect(overUsual("full", 21)).toBe(true);
    expect(overUsual("starter", 21)).toBe(false);
  });
});
