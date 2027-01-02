// The order as the page shows it: the lines and total, when it will be ready,
// and the texts around paying. Pure: tests/orders.test.ts.
import type { OrderView } from "./order";
import type { OrderSettings } from "./settings";
import { deliveryLines, REASON_WORDS, STEPS } from "./words";

export type OrderCard = Omit<OrderView, "reasons"> & {
  // Empty: they can sign and pay now. Otherwise why the team gives a price first.
  needsPrice: string[];
  delivery: string[]; // when it will be ready
  steps: readonly string[];
  waiver: string; // the words next to the box they tick
  bankNote: string; // the words next to "pay by bank"
};

export function orderCard({ reasons, ...view }: OrderView, s: OrderSettings): OrderCard {
  return {
    ...view,
    needsPrice: reasons.map((r) => REASON_WORDS[r]),
    delivery: view.lines.length ? deliveryLines(view.lines, s) : [],
    steps: STEPS, waiver: s.waiver, bankNote: s.bankNote,
  };
}
