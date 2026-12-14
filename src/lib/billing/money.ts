// Small money rules with no database and no Stripe, so they can be tested
// alone (tests/billing-money.test.ts). Money is always whole cents (USD).

// Formats cents as "$1,500.00" for the screens and emails.
export function formatCents(cents: number, locale = "en-US"): string {
  return new Intl.NumberFormat(locale, { style: "currency", currency: "USD" }).format(cents / 100);
}

// Invoices of this amount or more show bank transfer (ACH) first, because
// its fee is capped at $5 (setting billing.bank_transfer_first_from_cents,
// $1,000 at launch).
export function bankTransferFirst(amountCents: number, thresholdCents: number): boolean {
  return amountCents >= thresholdCents;
}

// The order the Payment Element lists the two ways to pay.
export function paymentMethodOrder(amountCents: number, thresholdCents: number): ("card" | "us_bank_account")[] {
  return bankTransferFirst(amountCents, thresholdCents) ? ["us_bank_account", "card"] : ["card", "us_bank_account"];
}

// One line of an invoice before it goes to Stripe.
export type DraftLine = {
  offerId: string | null;
  description: string;
  amountCents: number; // the line's total (quantity x unit price)
  quantity: number;
  isExpense: boolean; // on-site travel and other expenses
};

// Spreads a credit over an invoice's lines, first line first, skipping
// expense lines (a Strategy Session credit or a referral reward never pays
// for travel). Returns the credit put on each line (same order) and the
// total used, which is never more than the credit or the eligible amount.
export function allocateCredit(lines: Pick<DraftLine, "amountCents" | "isExpense">[], creditCents: number) {
  let left = Math.max(0, Math.floor(creditCents));
  const perLine = lines.map((line) => {
    if (line.isExpense || left === 0) return 0;
    const used = Math.min(left, Math.max(0, line.amountCents));
    left -= used;
    return used;
  });
  return { perLine, total: perLine.reduce((a, b) => a + b, 0) };
}

// Deposit lines: each line of the quote at depositPercent (whole percent,
// 1..100), rounded to the nearest cent. 50% for packages and AI Fibers,
// 40% for custom software (flow 5, step 8).
export function depositAmount(amountCents: number, depositPercent: number): number {
  if (!Number.isInteger(depositPercent) || depositPercent < 1 || depositPercent > 100) {
    throw new RangeError("depositPercent must be a whole number from 1 to 100");
  }
  return Math.round((amountCents * depositPercent) / 100);
}

// A credit's money left: its amount minus what non-void invoices used.
// Ended (past ends_at) or void credits have nothing left to give.
export function creditRemaining(
  credit: { amount_cents: number; status: string; ends_at: string | null },
  usedCents: number,
  now: Date = new Date(),
): number {
  if (credit.status !== "open") return 0;
  if (credit.ends_at && new Date(credit.ends_at).getTime() <= now.getTime()) return 0;
  return Math.max(0, credit.amount_cents - usedCents);
}

// Reads an amount typed in dollars ("1500", "1,500.50", "$99") into whole
// cents. Null for anything else (negative, more than two decimals, text).
export function parseDollars(input: unknown): number | null {
  if (typeof input !== "string") return null;
  const clean = input.trim().replace(/^\$/, "").replace(/,/g, "");
  if (!/^\d{1,7}(\.\d{1,2})?$/.test(clean)) return null;
  const [whole, frac = ""] = clean.split(".");
  return Number(whole) * 100 + Number(frac.padEnd(2, "0"));
}
