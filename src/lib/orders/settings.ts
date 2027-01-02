// The ordering numbers Rob can change himself on Team > Settings > Orders
// (public.settings, key "orders"). A missing or broken value falls back to the
// approved one, so ordering never stops over a typo. The legal texts are not
// here: they are fixed in src/lib/legal/words.ts.
// Pure: tests/orders.test.ts.
export type OrderSettings = {
  // MioDio's signature is added by itself when the payment clears. Off: a
  // person presses "Sign for MioDio".
  autoSign: boolean;
  starterDays: number; fullDays: number; // business days to build a Command Center (an estimate)
  busyNote: string; // an extra line for busy periods; empty: none
  limitCents: number; // a bigger order goes to the team first
};

// The most the portal may ever sign by itself (Rob's authorization): $15,000.
export const MAX_ORDER_CENTS = 1_500_000;
export const ORDER_DEFAULTS: OrderSettings = { autoSign: false, starterDays: 10, fullDays: 15, busyNote: "", limitCents: MAX_ORDER_CENTS };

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
    autoSign: v.autoSign === true,
    starterDays: whole(v.starterDays, 1, 120) ?? d.starterDays,
    fullDays: whole(v.fullDays, 1, 120) ?? d.fullDays,
    busyNote: line(v.busyNote, 400) ?? d.busyNote,
    limitCents: whole(v.limitCents, 0, MAX_ORDER_CENTS) ?? d.limitCents,
  };
}
