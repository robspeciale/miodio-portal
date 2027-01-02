// The rules of an order (src/lib/orders): adding it up from the price list,
// and sending to the team what nobody should buy without a person looking.
import { describe, expect, it } from "vitest";
import { CHECKS, checkOrder, orderCents, orderTitle, readOrder, type OrderOffer } from "@/lib/orders/order";
import { ORDER_DEFAULTS, readOrderSettings } from "@/lib/orders/settings";
import { deliveryLines, orderWords, REASON_WORDS } from "@/lib/orders/words";

const o = (key: string, group: OrderOffer["group"], dollars: number, max = 1): OrderOffer =>
  ({ key, name: key, description: `About ${key}`, group, max, unitCents: dollars * 100, monthly: group === "care_plan" });
const OFFERS = [
  o("mcc_starter", "command_center", 2500), o("mcc_full", "command_center", 5000), o("mcc_upgrade", "command_center", 2500),
  o("fiber_simple", "ai_fibers", 1000, 10), o("fiber_standard", "ai_fibers", 2000, 10), o("fiber_advanced", "ai_fibers", 4500, 10), o("fiber_extra_app", "ai_fibers", 375, 20),
  o("software_small_app", "custom_software", 10000), o("software_client_portal", "custom_software", 5000), o("software_more_screens", "custom_software", 2500, 2),
  o("support_small_change", "support", 250), o("care_support", "care_plan", 250),
];
const view = (lines: Record<string, number>, { owned = [] as string[], extra = {} } = {}) =>
  checkOrder(readOrder({ lines: Object.entries(lines).map(([offer, quantity]) => ({ offer, quantity })), ...extra }, OFFERS)!, OFFERS, owned, 1_500_000);

describe("adding up an order", () => {
  it("catalog prices times how many, with the half due now", () => {
    const v = view({ fiber_extra_app: 2, fiber_standard: 1 });
    expect(v).toMatchObject({ totalCents: 275000, depositCents: 137500, reasons: [] });
    expect(v.lines.map((l) => [l.offer, l.totalCents])).toEqual([["fiber_standard", 200000], ["fiber_extra_app", 75000]]);
    expect(orderCents(v)).toEqual([200000, 75000, 275000, 137500]);
  });
  it("a price sent along is ignored, and the same item twice is added up", () => {
    const draft = readOrder({ lines: [{ offer: "fiber_simple", price: 1 }, { offer: "fiber_simple", quantity: 2 }] }, OFFERS)!;
    expect(checkOrder(draft, OFFERS, [], 1_500_000).totalCents).toBe(300000);
  });
  it("$15,000 is still fine, a cent more is not", () => {
    expect(view({ software_small_app: 1, software_client_portal: 1 }).reasons).toEqual([]);
    expect(view({ software_small_app: 1, software_client_portal: 1, fiber_simple: 1 }).reasons).toEqual(["over_total"]);
  });
});

describe("what goes to the team first", () => {
  it.each([
    ["both sizes", { mcc_starter: 1, mcc_full: 1 }, "two_sizes"],
    ["an upgrade without a Starter", { mcc_upgrade: 1 }, "needs_starter"],
    ["parts without the app", { software_client_portal: 1 }, "needs_small_app"],
    ["screens three times", { software_small_app: 1, software_more_screens: 3 }, "over_limit"],
    ["an extra app alone", { fiber_extra_app: 1 }, "needs_fiber"],
    ["an extra app on an Advanced", { fiber_advanced: 1, fiber_extra_app: 1 }, "needs_fiber"],
    ["more apps than a Standard can hold", { fiber_standard: 1, fiber_extra_app: 3 }, "over_limit"],
    ["a small change for a newcomer", { support_small_change: 1 }, "needs_earlier_build"],
  ])("%s", (_, lines, reason) => expect(view(lines as Record<string, number>).reasons).toContain(reason));

  it("what they already have counts", () => {
    expect(view({ mcc_upgrade: 1 }, { owned: ["mcc_starter"] }).reasons).toEqual([]);
    expect(view({ software_client_portal: 1 }, { owned: ["software_small_app"] }).reasons).toEqual([]);
    expect(view({ support_small_change: 1 }, { owned: ["fiber_simple"] }).reasons).toEqual([]);
  });
  it("something that is not on the list, a care plan, and what the AI noticed", () => {
    expect(view({ fiber_simple: 1, made_up_thing: 1 })).toMatchObject({ unlisted: ["made up thing"], reasons: ["unlisted"] });
    expect(view({ care_support: 1 }).reasons).toEqual(["unlisted"]);
    expect(view({ fiber_simple: 1 }, { extra: { checks: ["protected_data", "nonsense"] } }).reasons).toEqual(["protected_data"]);
  });
  it("nothing usable is no order", () => {
    for (const bad of [null, {}, { lines: [] }, { lines: [{ offer: "fiber_simple", quantity: -1 }] }, { lines: [{ offer: "fiber_simple", quantity: 1.5 }] }]) {
      expect(readOrder(bad, OFFERS)).toBeNull();
    }
  });
  it("every reason has words for the customer", () => {
    for (const c of CHECKS) expect(REASON_WORDS[c]).toMatch(/team/);
  });
});

describe("the words around an order", () => {
  it("names it briefly", () => {
    expect(orderTitle(view({ fiber_simple: 2 }).lines)).toBe("2 x fiber_simple");
    expect(orderTitle(view({ mcc_starter: 1, fiber_simple: 1, fiber_standard: 1 }).lines)).toBe("mcc_starter and 2 more");
  });
  it("says how long it takes, and Rob's numbers are used", () => {
    const s = readOrderSettings({ starterDays: 12, busyNote: "We are busy in May." });
    expect(deliveryLines(view({ mcc_starter: 1 }).lines, s)).toEqual([expect.stringContaining("within 12 business days"), "We are busy in May."]);
    expect(deliveryLines(view({ fiber_simple: 1 }).lines, ORDER_DEFAULTS)[0]).toMatch(/^Your order: building takes time/);
    expect(orderWords(view({ fiber_simple: 2 }).lines, OFFERS, s).deliverables).toContain("2 x fiber_simple: About fiber_simple");
  });
  it("a broken setting falls back to the approved one", () => {
    expect(readOrderSettings({ confirmations: ["  ", 5], notIncluded: " \n ", signNote: 1, autoSign: "yes", starterDays: 0, limitCents: "a lot" })).toEqual(ORDER_DEFAULTS);
    expect(readOrderSettings(null)).toEqual(ORDER_DEFAULTS);
    expect(ORDER_DEFAULTS.autoSign).toBe(false); // only the team turns it on
    expect(readOrderSettings({ confirmations: [null, "I read it."], notIncluded: " Travel \n\n Fees ", autoSign: true }))
      .toMatchObject({ confirmations: [ORDER_DEFAULTS.confirmations[0], "I read it.", ORDER_DEFAULTS.confirmations[2]], notIncluded: "Travel\nFees", autoSign: true });
  });
});
