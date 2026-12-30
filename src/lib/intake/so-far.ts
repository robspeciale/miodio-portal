// "Your plan · live": the card beside the website's chat that fills in while
// the visitor talks (Rob, 2026-12-30): their business, their biggest leak,
// and the AI Fibers that fit so far. It is notes, not a recommendation; the
// chat's own cards take over once it recommends.
//
// The AI sends only what changed. The portal checks it, adds it to what the
// card already says, and sends the page the whole card.
// Pure (no database, no network): tests/so-far.test.ts.
import { findAmounts } from "../ai/price-guard";

export type SoFar = {
  business: string | null;
  leak: string | null;
  fibers: { name: string; why: string }[];
};

const MAX_FIBERS = 4;
const MAX_LINE = 90;

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

// One short, clean line; null when it is missing, too long, or names an
// amount of money (this card never shows one).
function readLine(v: unknown): string | null {
  if (typeof v !== "string") return null;
  const line = v.replace(/\s+/g, " ").trim();
  return line && line.length <= MAX_LINE && findAmounts(line).length === 0 ? line : null;
}

// The "soFar" part of the AI's data block on top of the card so far. A part
// left out, or one that can't be used, stays as it was. An empty "fibers"
// list clears them. Null when nothing changed.
export function updateSoFar(before: SoFar | null, value: unknown): SoFar | null {
  if (!isObject(value)) return null;
  const was = before ?? { business: null, leak: null, fibers: [] };
  let fibers = was.fibers;
  if (Array.isArray(value.fibers)) {
    const read: SoFar["fibers"] = [];
    for (const f of value.fibers) {
      const name = isObject(f) ? readLine(f.name) : null;
      if (!name || read.some((r) => r.name.toLowerCase() === name.toLowerCase())) continue;
      read.push({ name, why: (isObject(f) && readLine(f.why)) || "" });
      if (read.length === MAX_FIBERS) break;
    }
    if (read.length || !value.fibers.length) fibers = read;
  }
  const next = { business: readLine(value.business) ?? was.business, leak: readLine(value.leak) ?? was.leak, fibers };
  return JSON.stringify(next) === JSON.stringify(was) ? null : next;
}

// The card, for the AI's own memory of what the visitor sees.
export const soFarNote = (card: SoFar): string =>
  `(Note from the MioDio portal, not from the visitor: the "Your plan" card beside the chat now says ${JSON.stringify(card)}. Send "soFar" only with the parts that should change.)`;
