// The visitor picks a time for a paid Strategy Session in the chat (Rob,
// 2026-12-29: $1,500 remote, $2,500 onsite). The time is held while they pay on
// Stripe's page; the payment confirms it (src/lib/billing/checkout.ts), and
// only then does the invitation go out. The chat never says "booked" here.
//
//   1. The chat must be this visitor's own, with no paid session yet.
//   2. A time they picked before and did not pay for: the same one again gives
//      the same payment page; another one lets the old time go first.
//   3. The new time must be open. It is held for them (the database refuses a
//      time that was just taken) and Stripe's payment page is made.
// The outside world comes in through `deps`: tests/pay-or-book.test.ts.
import "server-only";
import type { SessionRow, TranscriptEntry, TurnChanges } from "./chat";
import { hasTalked } from "./book";
import { KIND, pickTimes, type BookedReview, type Place, type SessionCalendar, type SessionTimes } from "./calendar";
import { timeWords } from "../calendar/words";

export type SessionRequest = {
  intakeSessionId: string;
  start: string; // the ISO time picked
  place: Place;
  address: string | null; // where to come, for an onsite session
  name: string;
  email: string;
  timeZone: string;
};
// The session this chat already has: held (not paid yet) or paid.
export type CurrentSession = { bookingId: string; place: Place; starts: string; email: string; name: string; address: string | null; paid: boolean };

export type SessionDeps = {
  store: {
    loadSession(id: string): Promise<SessionRow | null>;
    saveTurn(sessionId: string, userId: string, changes: TurnChanges): Promise<void>;
    current(sessionId: string): Promise<CurrentSession | null>;
    // Holds the time and returns the booking's id.
    hold(sessionId: string, userId: string, input: SessionRequest, booking: BookedReview): Promise<string>;
  };
  calendar: Pick<SessionCalendar, "sessionTimes" | "book">;
  payUrl: (bookingId: string) => Promise<string>; // Stripe's payment page for a held time
  letGo: (bookingId: string) => Promise<boolean>; // false: it was paid for after all
  scheduleBrief: (sessionId: string) => void;
  now?: () => Date;
};

export type SessionOutcome =
  | { status: "pay"; reply: string; payUrl: string; startsAt: string }
  | { status: "booked"; reply: string; startsAt: string }
  | { status: "taken" | "unsure" | "unavailable"; reply: string; times: SessionTimes };

const NONE: SessionTimes = { remote: [], onsite: [] };
const code = (error: unknown) => (error as { code?: string })?.code ?? "unknown";
const shown = (times: SessionTimes | null): SessionTimes => (times ? { remote: pickTimes(times.remote), onsite: pickTimes(times.onsite) } : NONE);

export async function holdSession(input: SessionRequest & { userId: string }, deps: SessionDeps): Promise<SessionOutcome | { notFound: true }> {
  const { store, calendar } = deps;
  const now = () => (deps.now ?? (() => new Date()))().toISOString();
  const session = await store.loadSession(input.intakeSessionId);
  if (!session || session.user_id !== input.userId) return { notFound: true };
  const words = (start: string) => timeWords(start, input.timeZone);

  // Both lines of the exchange. The answer matters more than the saved line.
  const say = async (text: string) => {
    const entries: TranscriptEntry[] = [
      { role: "user", text: `I'd like ${input.place === "onsite" ? "an onsite" : "a remote"} Strategy Session on ${words(input.start)}.`, at: now() },
      { role: "assistant", text, at: now() },
    ];
    await store.saveTurn(session.id, input.userId, { entries }).catch((e) => console.error("session chat lines failed", code(e)));
  };
  const booked = (start: string): SessionOutcome =>
    ({ status: "booked", startsAt: start, reply: `Your Strategy Session is already paid and booked for ${words(start)}. See you then!` });
  const answer = async (status: "taken" | "unsure" | "unavailable", reply: string, times: SessionTimes | null): Promise<SessionOutcome> => {
    await say(reply);
    return { status, reply, times: shown(times) };
  };
  const NO_PAGE = "I couldn't open the payment page just now, so nothing is booked and nothing was charged. Try again in a minute, or email sales@miodiollc.com and the team will set it up.";

  // 2. What this chat already holds.
  const before = await store.current(session.id);
  if (before?.paid) return booked(before.starts);
  if (before) {
    const same = before.place === input.place && before.starts === input.start && before.email === input.email.toLowerCase()
      && before.name === input.name && before.address === input.address;
    try {
      if (same) return { status: "pay", startsAt: before.starts, payUrl: await deps.payUrl(before.bookingId), reply: holding(words(before.starts), input.email) };
    } catch (error) {
      console.error("session payment page failed", code(error)); // the hold ran out: hold it again below
    }
    try {
      // Paid just now, or by bank and still on its way: the time stays theirs.
      if (!(await deps.letGo(before.bookingId))) {
        return { status: "booked", startsAt: before.starts, reply: `You've already sent your payment for ${words(before.starts)}, and that time is saved for you. The invitation goes to ${before.email} once the payment is confirmed: right away for a card, up to 4 business days for a bank payment.` };
      }
    } catch (error) {
      console.error("letting go of a session failed", code(error));
      return answer("unsure", NO_PAGE, await calendar.sessionTimes());
    }
  }

  // 3. Still open? A time let go a moment ago is not in the list kept for the
  //    chat yet, and the calendar looks again itself, so theirs is allowed.
  const open = await calendar.sessionTimes();
  if (!open) {
    return answer("unavailable", "I can't reach our calendar right now, so nothing is booked and nothing was charged. Try again in a minute, or email sales@miodiollc.com and the team will find you a time.", null);
  }
  const taken = (times: SessionTimes | null) => answer("taken", "That time was just taken, sorry! Nothing is booked and nothing was charged. Pick another one.", times);
  if (!open[input.place].includes(input.start) && before?.starts !== input.start) return taken(open);

  const result = await calendar.book(
    { start: input.start, name: input.name, email: input.email, timeZone: input.timeZone },
    (booking) => store.hold(session.id, input.userId, input, booking),
    KIND[input.place],
  );
  if (!result.ok) {
    const left = await calendar.sessionTimes();
    if (result.reason === "refused" && !left?.[input.place].includes(input.start)) return taken(left);
    return answer("unsure", "I couldn't hold that time, so nothing is booked and nothing was charged. Try again in a minute, or email sales@miodiollc.com and the team will set it up.", left);
  }
  const bookingId = result.saved;
  let url: string;
  try {
    url = await deps.payUrl(bookingId);
  } catch (error) {
    console.error("session payment page failed", code(error));
    await deps.letGo(bookingId).catch((e) => console.error("letting go of a session failed", code(e)));
    return answer("unsure", NO_PAGE, await calendar.sessionTimes());
  }
  const reply = holding(words(result.booking.starts), input.email);
  await say(reply);
  if (hasTalked(session)) deps.scheduleBrief(session.id); // holding a time made the chat a lead (nothing happens if not)
  return { status: "pay", startsAt: result.booking.starts, payUrl: url, reply };
}

const holding = (when: string, email: string) =>
  `I'm holding ${when} for you for the next 30 minutes. Pay on the secure page to lock it in, and the invitation goes to ${email} right after.`;
