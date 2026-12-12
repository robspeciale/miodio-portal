// AI cost maths, in ONE place. Every cost the portal records or shows is
// worked out here (Build spec, "AI specifics": cost is worked out in one
// place from the prices in llm_models).
//
// Units (see the top of migration 20261212102000_ai_foundation.sql):
//   * model prices: micro-dollars (millionths of a dollar) per MILLION tokens,
//     so "$0.075 per million" is 75,000;
//   * a call's cost: whole micro-dollars ($1 = 1,000,000), rounded to the
//     nearest one. The database checks every ai_usage row with the same sum;
//   * the cap and the per-conversation limit: whole cents (1 cent = 10,000
//     micro-dollars).
// No server-only import: the screens use the formatting helpers too.

// A model's three prices, as llm_models stores them.
export type ModelPrices = {
  input_micro_usd: number;   // fresh input, per million tokens
  output_micro_usd: number;  // output (thinking included), per million tokens
  cached_micro_usd: number;  // input read from the provider's cache, per million tokens
};

// The tokens of one call. inputTokens are the ones NOT read from the cache;
// cachedInputTokens are read from the cache and cost the cached price.
export type TokenCounts = { inputTokens: number; cachedInputTokens: number; outputTokens: number };

export const MICRO_PER_DOLLAR = 1_000_000;
export const MICRO_PER_CENT = 10_000;

// The cost of one call in micro-dollars.
// tokens x (micro-dollars per million tokens) / 1,000,000, rounded half up.
// All sums stay whole numbers well under 2^53, so nothing is lost on the way.
export function costMicroUsd(tokens: TokenCounts, prices: ModelPrices): number {
  const sum =
    tokens.inputTokens * prices.input_micro_usd +
    tokens.cachedInputTokens * prices.cached_micro_usd +
    tokens.outputTokens * prices.output_micro_usd;
  return Math.floor((sum + 500_000) / 1_000_000);
}

export const centsToMicro = (cents: number) => cents * MICRO_PER_CENT;

// "$0.0123" style text for a cost. Costs under a dollar keep 4 decimals so a
// single call (usually a fraction of a cent) does not show as "$0.00";
// larger ones show cents.
export function formatMicroUsd(micro: number): string {
  const dollars = micro / MICRO_PER_DOLLAR;
  const digits = Math.abs(dollars) < 1 && dollars !== 0 ? 4 : 2;
  return `$${dollars.toFixed(digits)}`;
}

// "$4.00" style text for a price per million tokens (up to 3 decimals, as
// prices like $0.075 need them).
export function formatPricePerMillion(micro: number): string {
  const dollars = micro / MICRO_PER_DOLLAR;
  const text = dollars.toFixed(3).replace(/0$/, "");
  return `$${text}`;
}

// A price typed on the Models screen ("0.075" or "$4") -> micro-dollars,
// or null when it is not a plain amount from $0 to $1,000.
export function parsePricePerMillion(text: string): number | null {
  const clean = text.trim().replace(/^\$/, "");
  if (!/^\d{1,4}(\.\d{1,6})?$/.test(clean)) return null;
  const micro = Math.round(Number(clean) * MICRO_PER_DOLLAR);
  return micro <= 1000 * MICRO_PER_DOLLAR ? micro : null;
}

// A dollar amount typed on the Spending screen ("150" or "2.50") -> cents,
// or null.
export function parseDollarsToCents(text: string): number | null {
  const clean = text.trim().replace(/^\$/, "").replace(/,/g, "");
  if (!/^\d{1,7}(\.\d{1,2})?$/.test(clean)) return null;
  return Math.round(Number(clean) * 100);
}
