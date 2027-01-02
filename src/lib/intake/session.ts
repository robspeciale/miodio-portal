// The visitor wants a paid Strategy Session: a purchase is started for their
// chat, and they go on to its own page on the portal (/strategy-session/<code>,
// src/lib/session-orders). There they pick how to pay, prepare, and pick a
// time. Nothing is held and nothing is charged here.
// The outside world comes in through `deps`: tests/pay-or-book.test.ts.
import "server-only";
import type { OrderStart } from "../session-orders/store";
import type { SessionRow, TranscriptEntry, TurnChanges } from "./chat";
import type { SessionBody } from "./validate";

export type SessionDeps = {
  loadSession(id: string): Promise<SessionRow | null>;
  saveTurn(sessionId: string, userId: string, changes: TurnChanges): Promise<void>;
  start(sessionId: string, userId: string, details: OrderStart): Promise<string>; // the page's address
  forSale(): Promise<boolean>;
  now?: () => Date;
};
export type SessionOutcome = { status: "pay" | "unavailable"; reply: string; payUrl?: string; startsAt?: string; times?: { remote: []; onsite: [] } };

export async function startSession(input: Omit<SessionBody, "turnstileToken"> & { intakeSessionId: string; userId: string }, deps: SessionDeps): Promise<SessionOutcome | { notFound: true }> {
  const session = await deps.loadSession(input.intakeSessionId);
  if (!session || session.user_id !== input.userId) return { notFound: true };
  if (!(await deps.forSale())) {
    return { status: "unavailable", times: { remote: [], onsite: [] }, reply: "Strategy Sessions can't be bought online right now, and nothing was charged. Email sales@miodiollc.com and the team will set it up." };
  }
  const { place, address, name, email, timeZone, start } = input;
  const details: OrderStart = {
    ...(place && { place, address }), ...(name && { name }), ...(email && { email: email.toLowerCase() }),
    ...(timeZone && { time_zone: timeZone }), ...(start && { wanted_start: start }),
  };
  const payUrl = await deps.start(session.id, input.userId, details);
  const reply = "Here's the page for your Strategy Session. You pick how to pay there, and your time.";
  const at = (deps.now ?? (() => new Date()))().toISOString();
  const entries: TranscriptEntry[] = [{ role: "user", text: "I'd like a Strategy Session.", at }, { role: "assistant", text: reply, at }];
  // The answer matters more than the saved lines.
  await deps.saveTurn(session.id, input.userId, { entries }).catch((e) => console.error("session chat lines failed", (e as { code?: string })?.code ?? "unknown"));
  return { status: "pay", payUrl, reply, ...(start && { startsAt: start }) };
}
