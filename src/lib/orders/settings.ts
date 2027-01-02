// The ordering texts and numbers Rob can change himself on Team > Settings >
// Orders (public.settings, key "orders"). A missing or broken value falls back
// to the approved one, so ordering never stops over a typo.
// Pure: tests/orders.test.ts.
export type OrderSettings = {
  waiver: string; // next to the box they tick before paying
  bankNote: string; // next to "pay by bank"
  starterDays: number; fullDays: number; // business days to build a Command Center
  busyNote: string; // an extra line for busy periods; empty: none
  limitCents: number; // a bigger order goes to the team first
};

export const ORDER_DEFAULTS: OrderSettings = {
  waiver: "MioDio offered me a free Clarity Call and I'm choosing to skip it for now. I can still book one later. I've reviewed the order above, and it's what I want to buy.",
  bankNote: "Lowest price. Bank payments take up to 4 business days to clear. We'll email you a link to book, and start any work you've ordered, once yours clears. Want to book your call or have us start work today? Pay by card.",
  starterDays: 10, fullDays: 15, busyNote: "", limitCents: 1_500_000,
};

const line = (v: unknown, max: number): string | null => {
  const s = typeof v === "string" ? v.replace(/\s+/g, " ").trim() : null;
  return s !== null && s.length <= max ? s : null;
};
const whole = (v: unknown, min: number, max: number): number | null =>
  typeof v === "number" && Number.isInteger(v) && v >= min && v <= max ? v : null;

export function readOrderSettings(value: unknown): OrderSettings {
  const v = (typeof value === "object" && value !== null ? value : {}) as Record<string, unknown>;
  const d = ORDER_DEFAULTS;
  return {
    waiver: line(v.waiver, 2000) || d.waiver,
    bankNote: line(v.bankNote, 600) || d.bankNote,
    starterDays: whole(v.starterDays, 1, 120) ?? d.starterDays,
    fullDays: whole(v.fullDays, 1, 120) ?? d.fullDays,
    busyNote: line(v.busyNote, 400) ?? d.busyNote,
    limitCents: whole(v.limitCents, 0, 100_000_000) ?? d.limitCents,
  };
}
