// The ordering texts and numbers Rob can change himself on Team > Settings >
// Orders (public.settings, key "orders"). A missing or broken value falls back
// to the approved one, so ordering never stops over a typo.
// Pure: tests/orders.test.ts.
export type OrderSettings = {
  // Next to the three boxes they tick before signing: skipping the free call,
  // having read the proposal, and that nothing else is included.
  confirmations: string[];
  notIncluded: string; // the "Not included" list, one per line
  signNote: string; // when MioDio signs, and that it may cancel and refund in full
  // MioDio's signature is added by itself when the payment clears. Off: a
  // person presses "Sign for MioDio".
  autoSign: boolean;
  bankNote: string; // next to "pay by bank"
  starterDays: number; fullDays: number; // business days to build a Command Center
  busyNote: string; // an extra line for busy periods; empty: none
  limitCents: number; // a bigger order goes to the team first
};

export const ORDER_DEFAULTS: OrderSettings = {
  confirmations: [
    "I'm choosing to skip the free Clarity Call. I can still book one later.",
    "I've read my proposal, and it lists everything I'm buying.",
    "Anything not listed is not included and would be a new order with its own price.",
  ],
  notIncluded: [
    "Anything not listed under Included. It would be a new order with its own price.",
    "Fees from other companies, such as AI, apps, hosting and phone services. You pay those directly to them.",
    "Ongoing care after any free first month, unless you order a care plan.",
  ].join("\n"),
  signNote: "MioDio signs this agreement once your first payment clears, and then emails you the signed copy. If MioDio can't deliver this order as written, MioDio can cancel it and refund everything you paid.",
  // Stays off until the legal expert has approved the wording and the automatic signature.
  autoSign: false,
  bankNote: "Lowest price. Bank payments take up to 4 business days to clear. We'll email you a link to book, and start any work you've ordered, once yours clears. Want to book your call or have us start work today? Pay by card.",
  starterDays: 10, fullDays: 15, busyNote: "", limitCents: 1_500_000,
};

const line = (v: unknown, max: number): string | null => {
  const s = typeof v === "string" ? v.replace(/\s+/g, " ").trim() : null;
  return s !== null && s.length <= max ? s : null;
};
// Several lines: empty ones are left out.
const lines = (v: unknown, max: number): string | null => {
  const s = typeof v === "string" ? v.split("\n").map((l) => l.replace(/\s+/g, " ").trim()).filter(Boolean).join("\n") : null;
  return s !== null && s.length <= max ? s : null;
};
const whole = (v: unknown, min: number, max: number): number | null =>
  typeof v === "number" && Number.isInteger(v) && v >= min && v <= max ? v : null;

export function readOrderSettings(value: unknown): OrderSettings {
  const v = (typeof value === "object" && value !== null ? value : {}) as Record<string, unknown>;
  const d = ORDER_DEFAULTS;
  return {
    confirmations: d.confirmations.map((standard, i) => line(Array.isArray(v.confirmations) ? v.confirmations[i] : null, 500) || standard),
    notIncluded: lines(v.notIncluded, 4000) || d.notIncluded,
    signNote: line(v.signNote, 1000) || d.signNote,
    autoSign: v.autoSign === true,
    bankNote: line(v.bankNote, 600) || d.bankNote,
    starterDays: whole(v.starterDays, 1, 120) ?? d.starterDays,
    fullDays: whole(v.fullDays, 1, 120) ?? d.fullDays,
    busyNote: line(v.busyNote, 400) ?? d.busyNote,
    limitCents: whole(v.limitCents, 0, 100_000_000) ?? d.limitCents,
  };
}
