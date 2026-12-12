// Building an agreement's text: a contract template with the quote merged in.
//
// A template is plain text with merge fields written as {{field_name}}.
// mergeTemplate() swaps every field for its value. It refuses a template that
// names a field we do not know (a typo would otherwise reach a client as
// "{{clinet_company}}"), so the template editor checks the same list before
// saving (unknownFields).
//
// The merged text is then frozen in the database with its SHA-256
// fingerprint (sha256Hex). The database recomputes the fingerprint when the
// contract is stored, so a text and fingerprint that disagree are refused.
//
// No "server-only" here: these are pure functions, also used by the tests.
import { createHash } from "node:crypto";

// Every merge field a template may use, with what it holds.
export const MERGE_FIELDS = {
  provider_name: "MioDio's legal name",
  client_company: "The client's company name",
  effective_date: "The day the agreement was built, e.g. December 12, 2026",
  quote_reference: "A short reference for the quote, e.g. Q-1A2B3C4D",
  quote_title: "The quote's title",
  scope: "The quote's scope text",
  line_items: "One line per quote line: name, quantity and amount",
  total: "The quote total, e.g. $5,000.00",
  deposit_percent: "The deposit share, e.g. 50",
  deposit_amount: "The deposit in dollars",
  balance_amount: "The rest after the deposit, in dollars",
} as const;

export type MergeField = keyof typeof MERGE_FIELDS;
export type MergeValues = Record<MergeField, string>;

// MioDio's legal name as it appears in agreements (docs/review/agreements.md).
export const PROVIDER_NAME = "MioDio LLC, a Florida limited liability company";

// {{ name }} with optional spaces inside the braces.
const FIELD = /\{\{\s*([a-zA-Z0-9_]+)\s*\}\}/g;

// The fields a template names that are not on the list (empty = fine).
export function unknownFields(body: string): string[] {
  const unknown = new Set<string>();
  for (const match of body.matchAll(FIELD)) {
    if (!(match[1] in MERGE_FIELDS)) unknown.add(match[1]);
  }
  return [...unknown];
}

// Swaps every {{field}} for its value. Throws on an unknown field.
export function mergeTemplate(body: string, values: MergeValues): string {
  const unknown = unknownFields(body);
  if (unknown.length) throw new Error(`Unknown merge fields: ${unknown.join(", ")}`);
  return body.replace(FIELD, (_all, name: MergeField) => values[name]);
}

// SHA-256 of the text (UTF-8), as 64 hex characters: the same value the
// database computes with encode(sha256(convert_to(body, 'UTF8')), 'hex').
export function sha256Hex(text: string | Uint8Array): string {
  return createHash("sha256").update(text).digest("hex");
}

// Whole cents to "$1,234.56". Money is always whole cents in the database.
export function formatCents(cents: number): string {
  const sign = cents < 0 ? "-" : "";
  const abs = Math.abs(Math.round(cents));
  const dollars = Math.floor(abs / 100).toLocaleString("en-US");
  return `${sign}$${dollars}.${String(abs % 100).padStart(2, "0")}`;
}

// What the team types in a price box ("1,250.50", "$900", "75") to whole
// cents. Null for anything that is not a plain amount (at most 2 decimals,
// at most $10,000,000), so a typo never becomes a price.
export function parseDollars(input: string): number | null {
  const clean = input.trim().replace(/^\$/, "").replace(/,/g, "");
  if (!/^\d{1,8}(\.\d{1,2})?$/.test(clean)) return null;
  const [whole, part = ""] = clean.split(".");
  const cents = Number(whole) * 100 + Number(part.padEnd(2, "0"));
  return cents <= 1_000_000_000 ? cents : null;
}

// The deposit for a total and a share, rounded to whole cents (half a cent
// rounds up). The balance is the rest, so deposit + balance = total exactly.
export function splitDeposit(totalCents: number, depositPercent: number) {
  const deposit = Math.round((totalCents * depositPercent) / 100);
  return { deposit, balance: totalCents - deposit };
}

// A short, readable reference for a quote: "Q-" and the first 8 characters
// of its id, in capitals.
export const quoteReference = (quoteId: string) => `Q-${quoteId.replace(/-/g, "").slice(0, 8).toUpperCase()}`;

// What buildMergeValues needs from the quote.
export type QuoteForMerge = {
  id: string;
  title: string;
  scope: string | null;
  depositPercent: number;
  lines: { name: string; description: string | null; quantity: number; unitPriceCents: number }[];
};

// The values for every merge field, from the quote and the company name.
// `today` is passed in so the result is the same every time in tests.
export function buildMergeValues(quote: QuoteForMerge, clientCompany: string, today: Date): MergeValues {
  const total = quote.lines.reduce((sum, l) => sum + l.quantity * l.unitPriceCents, 0);
  const { deposit, balance } = splitDeposit(total, quote.depositPercent);
  const lineItems = quote.lines
    .map((l) => {
      // "- GrokBot Command Center Full: 1 x $5,000.00 = $5,000.00 (note)"
      const extra = l.description && l.description !== l.name ? ` (${l.description})` : "";
      return `- ${l.name}${extra}: ${l.quantity} x ${formatCents(l.unitPriceCents)} = ${formatCents(l.quantity * l.unitPriceCents)}`;
    })
    .join("\n");
  return {
    provider_name: PROVIDER_NAME,
    client_company: clientCompany,
    // Written out in words, in UTC, so it reads the same for everyone.
    effective_date: today.toLocaleDateString("en-US", { year: "numeric", month: "long", day: "numeric", timeZone: "UTC" }),
    quote_reference: quoteReference(quote.id),
    quote_title: quote.title,
    scope: quote.scope?.trim() || "As described in the price lines below.",
    line_items: lineItems,
    total: formatCents(total),
    deposit_percent: String(quote.depositPercent),
    deposit_amount: formatCents(deposit),
    balance_amount: formatCents(balance),
  };
}
