// The price of an offer today. Founding prices end for every offer at 12:00 AM
// Eastern on March 31, 2027 and are never extended (the legal answer A11). The
// database says the same: offer_current_price_cents(), 20270102155000.
// Pure: tests/founding.test.ts.
import { foundingWords } from "../legal/words";

export const FOUNDING_ENDS = new Date("2027-03-31T04:00:00Z"); // midnight in New York
type Prices = { list_price_cents: number | null; founding_price_cents: number | null };

export const currentPriceCents = (o: Prices, now = new Date()): number | null =>
  (now < FOUNDING_ENDS ? o.founding_price_cents : null) ?? o.list_price_cents;

// Every price that may be said today: after the switch the old one is gone.
export const sayableCents = (o: Prices, now = new Date()): number[] =>
  [o.list_price_cents, now < FOUNDING_ENDS ? o.founding_price_cents : null].filter((c): c is number => c !== null);

// "Founding price: $5,000. Regular price $10,000 starts March 31, 2027." Null: no founding price now.
const whole = (cents: number) => new Intl.NumberFormat("en-US", { style: "currency", currency: "USD", minimumFractionDigits: cents % 100 ? 2 : 0 }).format(cents / 100);
export const foundingNote = (o: Prices, now = new Date()): string | null =>
  now < FOUNDING_ENDS && o.founding_price_cents !== null && o.list_price_cents !== null && o.founding_price_cents < o.list_price_cents
    ? foundingWords(whole(o.founding_price_cents), whole(o.list_price_cents)) : null;
