// Reads the reward-rates form on the Affiliates screen into the JSON shape
// public.reward_change expects (migration 20261212109000). No database, no
// network: tested alone (tests/referrals-rules.test.ts).
//
// Form fields:
//   duration          first_purchase | months
//   months            whole months (only with "months"), 1-120
//   cap               optional dollar cap per referred client ("1,000")
//   bonus             optional credit bonus in whole percent (1-100)
//   rate_kind_other / rate_value_other     every other purchase (required)
//   rate_kind_<offerId> / rate_value_<offerId>  one offer's own rate; an empty
//                     kind means "use the every-other rate"
// A flat value is dollars ("250"); a percentage is percent ("10" or "12.5").
import { parseDollars } from "@/lib/billing/money";

export type RuleJson = {
  duration: "first_purchase" | "months";
  months?: number;
  cap_cents?: number;
  credit_bonus_percent?: number;
  rates: { offer_id: string | null; kind: "flat" | "percent"; flat_cents?: number; percent_bps?: number }[];
};

// "10" -> 1000 basis points, "12.5" -> 1250. Null for anything else or over 100%.
export function parsePercent(input: unknown): number | null {
  if (typeof input !== "string") return null;
  const clean = input.trim().replace(/%$/, "");
  if (!/^\d{1,3}(\.\d{1,2})?$/.test(clean)) return null;
  const bps = Math.round(Number(clean) * 100);
  return bps <= 10_000 ? bps : null;
}

function rate(kind: unknown, value: unknown, offerId: string | null): RuleJson["rates"][number] | null {
  if (kind === "flat") {
    const cents = parseDollars(value);
    return cents === null || cents > 10_000_000 ? null : { offer_id: offerId, kind: "flat", flat_cents: cents };
  }
  if (kind === "percent") {
    const bps = parsePercent(value);
    return bps === null ? null : { offer_id: offerId, kind: "percent", percent_bps: bps };
  }
  return null;
}

// offerIds: the offers that may have their own rate (never expenses).
// Answers the rule, or null when anything is off (the screen says so).
export function parseRuleForm(get: (name: string) => unknown, offerIds: string[]): RuleJson | null {
  const duration = get("duration");
  if (duration !== "first_purchase" && duration !== "months") return null;
  const rule: RuleJson = { duration, rates: [] };
  if (duration === "months") {
    const months = Number(get("months"));
    if (!Number.isInteger(months) || months < 1 || months > 120) return null;
    rule.months = months;
  }
  const cap = get("cap");
  if (typeof cap === "string" && cap.trim()) {
    const cents = parseDollars(cap);
    if (!cents) return null;
    rule.cap_cents = cents;
  }
  const bonus = get("bonus");
  if (typeof bonus === "string" && bonus.trim()) {
    const n = Number(bonus.trim());
    if (!Number.isInteger(n) || n < 1 || n > 100) return null;
    rule.credit_bonus_percent = n;
  }
  const other = rate(get("rate_kind_other"), get("rate_value_other"), null);
  if (!other) return null;
  rule.rates.push(other);
  for (const id of offerIds) {
    const kind = get(`rate_kind_${id}`);
    if (kind === "" || kind === null || kind === undefined) continue; // uses the every-other rate
    const r = rate(kind, get(`rate_value_${id}`), id);
    if (!r) return null;
    rule.rates.push(r);
  }
  return rule;
}
