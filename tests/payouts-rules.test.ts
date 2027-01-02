// Unit tests for the cash payout rules (src/lib/payouts/rules.ts) and the
// partner / W-9 form checks (src/lib/payouts/validate.ts). Pure functions:
// no database, no Stripe. The database checks the same payout rules again
// (tests/db/partners.test.ts).
import { describe, expect, it } from "vitest";
import {
  DEFAULT_PAYOUT_SETTINGS, creditWithBonus, decidePayout, payoutSettingsFrom, runMonth, statementPeriod, threshold1099Cents,
  type Candidate,
} from "../src/lib/payouts/rules";
import { PARTNER_TERMS_VERSION, parseApplicationFields, parsePublicApplication, parseTin, parseW9 } from "../src/lib/payouts/validate";

const S = DEFAULT_PAYOUT_SETTINGS; // $50 minimum, approval above $500, $2.50 instant fee

// A referrer ready to be paid: active, W-9, bank account, paid before.
const candidate = (over: Partial<Candidate> = {}): Candidate => ({
  referrerId: "r1", status: "active", method: "standard", recipientReady: true, hasW9: true, hasPriorPayout: true,
  earnings: [{ id: "e1", amountCents: 6000, flagged: false }], clawbacks: [], ...over,
});

describe("decidePayout", () => {
  it("pays a ready referrer at or above the minimum, on its own (no approval)", () => {
    expect(decidePayout(candidate(), S)).toEqual({
      action: "pay", amountCents: 6000, feeCents: 0, netCents: 6000, method: "standard", reasons: [],
      earningIds: ["e1"], clawbackIds: [],
    });
    expect(decidePayout(candidate({ earnings: [{ id: "e1", amountCents: 5000, flagged: false }] }), S).action).toBe("pay");
  });

  it("under the minimum ($50) the cash rolls over", () => {
    expect(decidePayout(candidate({ earnings: [{ id: "e1", amountCents: 4999, flagged: false }] }), S))
      .toEqual({ action: "skip", reason: "under_minimum", balanceCents: 4999 });
    expect(decidePayout(candidate({ earnings: [] }), S)).toMatchObject({ action: "skip", reason: "under_minimum" });
  });

  it("clawbacks come off the balance, which must still reach the minimum", () => {
    const c = candidate({
      earnings: [{ id: "e1", amountCents: 9000, flagged: false }], clawbacks: [{ id: "c1", amountCents: 3000 }],
    });
    expect(decidePayout(c, S)).toMatchObject({ action: "pay", amountCents: 6000, clawbackIds: ["c1"] });
    expect(decidePayout({ ...c, clawbacks: [{ id: "c1", amountCents: 5000 }] }, S)).toMatchObject({ action: "skip", reason: "under_minimum", balanceCents: 4000 });
  });

  it("no W-9, no cash: the W-9 gate comes before the bank account", () => {
    expect(decidePayout(candidate({ hasW9: false, recipientReady: false }), S)).toMatchObject({ action: "skip", reason: "no_w9" });
    expect(decidePayout(candidate({ recipientReady: false }), S)).toMatchObject({ action: "skip", reason: "no_bank" });
  });

  it("a paused referrer waits; one who left is still paid what they earned", () => {
    expect(decidePayout(candidate({ status: "paused" }), S)).toMatchObject({ action: "skip", reason: "not_active" });
    expect(decidePayout(candidate({ status: "removed" }), S)).toMatchObject({ action: "pay" });
  });

  it("instant transfer: the $2.50 fee is paid by the referrer (taken off the payout)", () => {
    expect(decidePayout(candidate({ method: "instant" }), S)).toMatchObject({
      action: "pay", amountCents: 6000, feeCents: 250, netCents: 5750, method: "instant",
    });
    // Standard bank transfers are free.
    expect(decidePayout(candidate(), S)).toMatchObject({ feeCents: 0, netCents: 6000 });
    // A fee that would eat the whole payout: nothing to send.
    expect(decidePayout(candidate({ method: "instant" }), { ...S, minPayoutCents: 100, instantFeeCents: 6000 }))
      .toMatchObject({ action: "skip", reason: "under_minimum" });
  });

  it("waits for approval above $500 (not at exactly $500)", () => {
    expect(decidePayout(candidate({ earnings: [{ id: "e1", amountCents: 50001, flagged: false }] }), S)).toMatchObject({ reasons: ["over_limit"] });
    expect(decidePayout(candidate({ earnings: [{ id: "e1", amountCents: 50000, flagged: false }] }), S)).toMatchObject({ reasons: [] });
  });

  it("waits for approval on the referrer's first payout", () => {
    expect(decidePayout(candidate({ hasPriorPayout: false }), S)).toMatchObject({ action: "pay", reasons: ["first_payout"] });
  });

  it("waits for approval when a referral behind it was flagged by the fraud checks", () => {
    const c = candidate({ earnings: [{ id: "e1", amountCents: 3000, flagged: false }, { id: "e2", amountCents: 3000, flagged: true }] });
    expect(decidePayout(c, S)).toMatchObject({ reasons: ["fraud_flag"], earningIds: ["e1", "e2"] });
  });

  it("lists every reason that applies", () => {
    const c = candidate({ hasPriorPayout: false, earnings: [{ id: "e1", amountCents: 90000, flagged: true }] });
    expect(decidePayout(c, S)).toMatchObject({ reasons: ["over_limit", "first_payout", "fraud_flag"] });
  });
});

describe("credit vs cash", () => {
  it("credit carries the rule's bonus; cash never does", () => {
    expect(creditWithBonus(6000, 10)).toBe(6600);
    expect(creditWithBonus(6000, null)).toBe(6000);
    expect(creditWithBonus(6000, undefined)).toBe(6000);
    expect(creditWithBonus(1005, 10)).toBe(1106); // 100.5 rounds up, like the database
  });
});

describe("settings, months and the 1099 threshold", () => {
  it("reads the settings row, falling back to the owner's starting values", () => {
    expect(payoutSettingsFrom(null)).toEqual({ minPayoutCents: 5000, approvalCents: 50000, instantFeeCents: 250 });
    expect(payoutSettingsFrom({ min_payout_cents: 2500, approval_cents: "x", instant_fee_cents: 0 }))
      .toEqual({ minPayoutCents: 2500, approvalCents: 50000, instantFeeCents: 0 });
  });

  it("a run belongs to its month (UTC), and its statement covers the month before", () => {
    expect(runMonth(new Date("2027-01-01T09:30:00Z"))).toBe("2027-01-01");
    expect(runMonth(new Date("2026-12-31T23:59:00Z"))).toBe("2026-12-01");
    expect(statementPeriod("2027-01-01")).toEqual({ from: new Date("2026-12-01T00:00:00Z"), to: new Date("2027-01-01T00:00:00Z") });
  });

  it("the 1099-NEC threshold is $2,000 for 2026 payments ($600 before)", () => {
    expect(threshold1099Cents(2026)).toBe(200_000);
    expect(threshold1099Cents(2025)).toBe(60_000);
  });
});

describe("partner application checks", () => {
  const form = (o: Record<string, unknown>) => (k: string) => o[k];

  it("needs a name; a website must be http(s)", () => {
    expect(parseApplicationFields(form({ name: " Alex ", brand: "", website: "", promotion: "" })))
      .toEqual({ name: "Alex", brand: null, website: null, promotion: null });
    expect(parseApplicationFields(form({ name: "" }))).toBeNull();
    expect(parseApplicationFields(form({ name: "Alex", website: "javascript:alert(1)" }))).toBeNull();
    expect(parseApplicationFields(form({ name: "Alex", website: "https://alex.test" }))?.website).toBe("https://alex.test");
  });

  it("the website's form: only known fields, an email, the current terms and a captcha token", () => {
    const good = { email: "alex@alex.test", name: "Alex", termsVersion: PARTNER_TERMS_VERSION, turnstileToken: "tok" };
    expect(parsePublicApplication(good)).toMatchObject({ email: "alex@alex.test", name: "Alex" });
    expect(parsePublicApplication({ ...good, termsVersion: "old" })).toBeNull();
    expect(parsePublicApplication({ ...good, extra: 1 })).toBeNull();
    expect(parsePublicApplication({ ...good, email: "nope" })).toBeNull();
  });
});

describe("W-9 checks", () => {
  const w9 = {
    legal_name: "Pat Example", business_name: "", tax_classification: "individual", classification_other: "",
    address_line1: "1 Main St", address_line2: "", city: "Austin", state: "tx", postal_code: "78701",
    tin_type: "ssn", tin: "123-45-6789", signed_name: "Pat Example", certify: "on",
  };
  const get = (o: Record<string, unknown>) => (k: string) => o[k];

  it("accepts a complete, certified form; the tax ID is kept as 9 digits", () => {
    expect(parseW9(get(w9))).toMatchObject({ tin: "123456789", state: "TX", business_name: null, form_version: "W-9 (Rev. March 2024)" });
  });

  it("refuses a form without the certification, with a bad state, ZIP or tax ID", () => {
    expect(parseW9(get({ ...w9, certify: undefined }))).toBeNull();
    expect(parseW9(get({ ...w9, state: "Texas" }))).toBeNull();
    expect(parseW9(get({ ...w9, postal_code: "787" }))).toBeNull();
    expect(parseW9(get({ ...w9, tin: "12345" }))).toBeNull();
    expect(parseW9(get({ ...w9, tax_classification: "other" }))).toBeNull(); // "other" needs a description
    expect(parseW9(get({ ...w9, tax_classification: "other", classification_other: "Co-op" }))?.classification_other).toBe("Co-op");
  });

  it("checks SSNs and EINs against common typos", () => {
    expect(parseTin("000-12-3456", "ssn")).toBeNull();
    expect(parseTin("666123456", "ssn")).toBeNull();
    expect(parseTin("912345678", "ssn")).toBeNull();
    expect(parseTin("123-00-4567", "ssn")).toBeNull();
    expect(parseTin("12-3456789", "ein")).toBe("123456789");
    expect(parseTin("00-3456789", "ein")).toBeNull();
  });
});
