// The price guard: no AI answer may state a price the team has not set.
//
// Build spec, "AI specifics > No AI price for quoted offers": before an AI
// answer is shown or a draft is saved, the server checks every dollar amount
// in it. An amount passes only if it is
//   * a listed price from the offer catalog (public.offers, pricing "listed"),
//     or
//   * a figure the person typed themselves (they said "my budget is $5,000",
//     so the AI may repeat $5,000). People often leave the dollar sign out
//     ("around 4000", "800 a job"), so their plain numbers count too.
// The Intake Chat may also add up what a problem costs the person ("up to
// $4,500 a week"), from two numbers they gave: see ownMath below.
// Anything else fails. The caller then asks the model once more, and if that
// also fails, shows a fixed line saying the team quotes it, and writes an
// audit entry. AI Fibers and custom software are "quoted": they have no price
// in the catalog, so any amount the AI invents for them fails here.
//
// This file only FINDS amounts and decides pass/fail. It is pure (no
// database, no network) so it is easy to test.

// One dollar amount found in a piece of text.
export type FoundAmount = {
  text: string;   // exactly as written, e.g. "$1,500" or "2.5k dollars"
  cents: number;  // the value in whole cents, e.g. 150000
};

// Matches the ways people and models write US dollar amounts:
//   $1,500   $1500.00   $ 1,500   $2.5k   $3K   $1.2m
//   1,500 dollars   1500 USD   USD 1,500   2k dollars   3 grand
// The number part allows thousands commas and up to two decimals, and an
// optional k (thousand) or m (million) right after it.
const NUM = String.raw`(\d{1,3}(?:,\d{3})+|\d+)(?:\.(\d{1,2}))?\s?([kKmM])?\b`;
const PATTERNS = [
  new RegExp(String.raw`\$\s?` + NUM, "g"),                                     // $1,500
  new RegExp(String.raw`\bUSD\s?` + NUM, "g"),                                  // USD 1,500
  new RegExp(NUM + String.raw`\s?(?:dollars?|bucks|USD)\b`, "gi"),              // 1,500 dollars
  new RegExp(NUM + String.raw`\s?(grand|thousand\s(?:dollars?|bucks|USD))\b`, "gi"),  // 3 grand, 3 thousand dollars
];

// Turns the matched pieces into cents. Returns null for nonsense.
function toCents(whole: string, decimals: string | undefined, suffix: string | undefined): number | null {
  const base = Number(whole.replace(/,/g, "")) + (decimals ? Number(`0.${decimals}`) : 0);
  if (!Number.isFinite(base)) return null;
  const times = suffix ? (suffix.toLowerCase() === "k" ? 1_000 : 1_000_000) : 1;
  // Math.round: 2.5k = 2500.00 exactly, never 2499.9999.
  return Math.round(base * times * 100);
}

// Every dollar amount in the text, in the order they appear. The same spot
// matched by two patterns ("$1,500 USD") is counted once.
export const findAmounts = (text: string): FoundAmount[] => locateAmounts(text).map((f) => f.amount);

// The same, with where each amount starts in the text.
function locateAmounts(text: string): { at: number; amount: FoundAmount }[] {
  const found: { at: number; amount: FoundAmount }[] = [];
  const taken = new Set<number>();
  for (const re of PATTERNS) {
    re.lastIndex = 0;
    for (const m of text.matchAll(re)) {
      const at = m.index ?? 0;
      // Skip a number another pattern already caught (it starts inside it).
      if ([...taken].some((t) => Math.abs(t - at) <= 4)) continue;
      // m[4] is only there for "grand" and "thousand dollars": both mean k.
      const cents = toCents(m[1], m[2], m[4] ? "k" : m[3]);
      if (cents === null) continue;
      taken.add(at);
      found.push({ at, amount: { text: m[0].trim(), cents } });
    }
  }
  return found.sort((a, b) => a.at - b.at);
}

// Every figure a PERSON typed, as cents: amounts written as money, plus plain
// numbers of three digits or more ("4000", "4,000", "4k"). Only for the
// person's own words: in an AI answer, a plain number is not a price.
const PLAIN = new RegExp(String.raw`(?<![\d.,$])` + NUM, "g");
// People also say "8 grand" or "8 thousand", and give a range one unit for
// both ends: "8 to 10 grand", "5-7k", "between 8 and 10 thousand".
const DIGITS = String.raw`(\d{1,3}(?:,\d{3})+|\d+)(?:\.(\d{1,2}))?`;
const THOUSANDS = new RegExp(
  String.raw`(?:${DIGITS}\s*(?:-|–|to|or|and)\s*\$?\s?)?` + // the lower end, when it is a range
  String.raw`${DIGITS}\s?(?:k|grand|thousand)\b`, "gi");
export function typedCents(text: string): number[] {
  const cents = findAmounts(text).map((a) => a.cents);
  for (const m of text.matchAll(PLAIN)) {
    const c = toCents(m[1], m[2], m[3]);
    if (c !== null && c >= 100_00) cents.push(c);
  }
  for (const m of text.matchAll(THOUSANDS)) {
    // The lower end counts twice: as thousands, and as written, because an
    // answer that repeats "$5-7k" holds a bare "$5".
    // In "$500 to $1k" the lower end is already whole dollars (500 thousand
    // would be above the upper end), so there it only counts as written.
    const high = toCents(m[3], m[4], "k") ?? 0;
    cents.push(high);
    if (m[1]) {
      cents.push(toCents(m[1], m[2], undefined) ?? 0);
      const low = toCents(m[1], m[2], "k") ?? 0;
      if (low <= high) cents.push(low);
    }
  }
  return cents;
}

// How many of something the person said ("ten calls", "8 to 10 jobs"): plain
// whole numbers from 2 to 999 that are not money, and the common number words.
const COUNT = /(?<![\d.,$])\b(\d{1,3})\b(?![.,]\d|\s?(?:k|%|grand|thousand|dollars?|bucks|usd)\b)/gi;
const UNITS: Record<string, number> = { one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9 };
const TENS: Record<string, number> = { twenty: 20, thirty: 30, forty: 40, fifty: 50, sixty: 60, seventy: 70, eighty: 80, ninety: 90 };
const OTHERS: Record<string, number> = {
  ten: 10, eleven: 11, twelve: 12, dozen: 12, thirteen: 13, fourteen: 14, fifteen: 15, sixteen: 16, seventeen: 17, eighteen: 18, nineteen: 19,
};
const oneOf = (words: Record<string, number>) => `(${Object.keys(words).join("|")})`;
// "two hundred", "twenty-five" and "ten" are each one number.
const WORD_COUNT = new RegExp(
  String.raw`\b(?:(?:${oneOf(UNITS)}\s+)?(hundred)|${oneOf(TENS)}(?:[\s-]${oneOf(UNITS)})?|${oneOf({ ...OTHERS, ...UNITS })})\b`, "gi");
type Count = { at: number; n: number };
function typedCounts(text: string): Count[] {
  const digits = [...text.matchAll(COUNT)].map((m) => ({ at: m.index, n: Number(m[1]) }));
  const words = [...text.toLowerCase().matchAll(WORD_COUNT)].map((m) => ({
    at: m.index,
    n: m[2] ? 100 * (UNITS[m[1]] ?? 1) : m[3] ? TENS[m[3]] + (UNITS[m[4]] ?? 0) : { ...OTHERS, ...UNITS }[m[5]],
  }));
  return [...digits, ...words].filter((c) => c.n >= 2);
}

// "Up to $4,500" is honest adding up when the person said both numbers: ten
// missed calls, $450 a job. The words "up to" must stand right before the
// amount, because not every missed call was a job (and a price never reads so).
const UP_TO = /\bup to\s+(?:about\s+|around\s+|roughly\s+)?$/i;
function ownTotals(personText: string): Set<number> {
  const totals = new Set<number>();
  const counts = typedCounts(personText);
  const money = locateAmounts(personText);
  for (const cents of typedCents(personText)) {
    for (const { at, n } of counts) {
      // One number cannot be the count and the amount at once ("a job is
      // 450"). Said twice, it can: "40 jobs a week, $40 a job".
      const saidApart = money.some((m) => m.amount.cents === cents && (at < m.at || at >= m.at + m.amount.text.length));
      if (n * 100 !== cents || saidApart) totals.add(n * cents);
    }
  }
  return totals;
}

// The verdict on one AI answer.
export type PriceCheck = { ok: true } | { ok: false; offending: FoundAmount[] };

// allowedCents: every listed catalog price in force (list and founding).
// personText:  everything the person typed in this conversation; any amount
//              they wrote themselves may be repeated back to them.
// ownMath:     also allow "up to" the person's own count times their own
//              amount (the Intake Chat adds up what a problem costs them).
export function checkPrices(answer: string, allowedCents: Iterable<number>, personText: string, options: { ownMath?: boolean } = {}): PriceCheck {
  const allowed = new Set<number>(allowedCents);
  for (const cents of typedCents(personText)) allowed.add(cents);
  const totals = options.ownMath ? ownTotals(personText) : new Set<number>();
  const offending = locateAmounts(answer)
    .filter(({ at, amount }) => !allowed.has(amount.cents) && !(totals.has(amount.cents) && UP_TO.test(answer.slice(0, at))))
    .map((f) => f.amount);
  return offending.length === 0 ? { ok: true } : { ok: false, offending };
}

// The fixed line shown instead of an answer that failed twice.
export const QUOTED_PRICE_FALLBACK =
  "Our team prices this for your business after a short conversation, so I can't give a number here. " +
  "A Strategy Session is the best next step, and I'm happy to help you book one.";
