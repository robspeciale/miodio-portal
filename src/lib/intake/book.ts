// The visitor picks a time for the free plan review (Rob, 2026-12-23). The
// AI has no part in this: the portal checks the time is still open, books it
// in Cal.com, and only then says "You're all set". So the chat can never
// promise a time that is not on the calendar.
//
//   1. The chat must be this visitor's own, and have no review booked yet.
//   2. The time must be one Cal.com lists as open right now.
//   3. Cal.com books it (and emails the invitation).
//   4. The booking is saved on the lead, and both lines go in the chat.
// Every outcome is a line in the chat, so the visitor always gets an answer.
// The outside world comes in through `deps`: tests/plan-review.test.ts.
import "server-only";
import type { SessionRow, TranscriptEntry, TurnChanges } from "./chat";
import { pickTimes, type BookedReview, type ReviewCalendar } from "./calendar";

export type BookRequest = {
  intakeSessionId: string;
  start: string; // the ISO time picked
  name: string;
  email: string;
  timeZone: string; // the visitor's, for the wording and the invitation
};

export type BookStore = {
  loadSession(id: string): Promise<SessionRow | null>;
  saveTurn(sessionId: string, userId: string, changes: TurnChanges): Promise<void>;
  // True for one booking attempt per chat at a time; false when another is under way.
  claimReview(sessionId: string, userId: string): Promise<boolean>;
  releaseReview(sessionId: string, userId: string): Promise<void>; // nothing was booked: another try is fine
  saveReview(sessionId: string, userId: string, input: BookRequest, booking: BookedReview): Promise<{ needsAccount: boolean }>;
};

export type BookDeps = {
  store: BookStore;
  calendar: ReviewCalendar;
  sendAccountLink: (email: string) => Promise<unknown>; // a visitor with no account gets one
  scheduleBrief: (sessionId: string) => void;
  now?: () => Date;
};

export type BookOutcome =
  | { status: "booked"; reply: string; startsAt: string }
  | { status: "taken" | "unsure" | "unavailable"; reply: string; bookingTimes: string[] };

// "Tuesday, January 5 at 10:00 AM EST", in the visitor's own time zone.
export function timeWords(start: string, timeZone: string): string {
  const d = new Date(start);
  const day = d.toLocaleDateString("en-US", { timeZone, weekday: "long", month: "long", day: "numeric" });
  const time = d.toLocaleTimeString("en-US", { timeZone, hour: "numeric", minute: "2-digit", timeZoneName: "short" });
  return `${day} at ${time}`;
}

const alreadyBooked = (start: string, timeZone: string) => `You're already booked for ${timeWords(start, timeZone)}. See you then!`;

export async function bookPlanReview(input: BookRequest & { userId: string }, deps: BookDeps): Promise<BookOutcome | { notFound: true }> {
  const { store, calendar } = deps;
  const now = () => (deps.now ?? (() => new Date()))().toISOString();

  // 1. Their own chat. One review per chat: a second tap repeats the answer.
  const session = await store.loadSession(input.intakeSessionId);
  if (!session || session.user_id !== input.userId) return { notFound: true };
  if (session.review_starts_at) {
    return { status: "booked", startsAt: session.review_starts_at, reply: alreadyBooked(session.review_starts_at, input.timeZone) };
  }

  // Both lines of the exchange, saved like any other turn.
  const say = async (text: string) => {
    const entries: TranscriptEntry[] = [
      { role: "user", text: `${timeWords(input.start, input.timeZone)} works for me.`, at: now() },
      { role: "assistant", text, at: now() },
    ];
    await store.saveTurn(session.id, input.userId, { entries });
  };

  // 2. Still open?
  const open = await calendar.openTimes();
  if (!open) {
    const reply = "I can't reach our calendar right now, so nothing is booked yet. Try again in a minute, or email sales@miodiollc.com and the team will find you a time.";
    await say(reply);
    return { status: "unavailable", reply, bookingTimes: [] };
  }
  const taken = async (times: string[]): Promise<BookOutcome> => {
    const reply = times.length
      ? "That time was just taken, sorry! Nothing is booked yet. Pick another one below."
      : "That time was just taken, and it was our last open one. Email sales@miodiollc.com and the team will find you a time.";
    await say(reply);
    return { status: "taken", reply, bookingTimes: pickTimes(times) };
  };
  if (!open.includes(input.start)) return taken(open);

  // 3. Book it for real, one attempt per chat at a time: two tabs must not
  //    make two appointments.
  if (!(await store.claimReview(session.id, input.userId))) {
    const other = (await store.loadSession(session.id))?.review_starts_at;
    if (other) return { status: "booked", startsAt: other, reply: alreadyBooked(other, input.timeZone) };
    return { status: "unsure", bookingTimes: [], reply: "A booking from this chat is already going through. Check your email for the invitation, or email sales@miodiollc.com if none arrives in a few minutes." };
  }
  const result = await calendar.book({ start: input.start, name: input.name, email: input.email, timeZone: input.timeZone, sessionId: session.id });
  if (!result.ok) {
    // A clear no: they may try again at once. After no clear answer the claim
    // stays for a few minutes, because it may be booked after all.
    if (result.reason === "refused") await store.releaseReview(session.id, input.userId);
    const left = (await calendar.openTimes()) ?? [];
    if (result.reason === "refused" && !left.includes(input.start)) return taken(left);
    const reply = result.reason === "refused"
      ? "Our calendar didn't accept that booking, so nothing is booked yet. Check your email address and try again, or email sales@miodiollc.com and the team will set it up."
      : `I couldn't confirm that booking. If an invitation reaches ${input.email} in the next few minutes, you're set. If not, email sales@miodiollc.com and the team will sort it out.`;
    await say(reply);
    return { status: "unsure", reply, bookingTimes: pickTimes(left) };
  }

  // 4. It is on the calendar. From here on the answer is "booked", even if
  //    saving our own copy fails: Cal.com's webhook then brings it in and
  //    ties it to this chat (the booking carries the chat's id).
  let needsAccount = false;
  const reply = `You're all set, ${input.name.split(/\s+/)[0]}! Your free plan review is booked for ${timeWords(result.booking.starts, input.timeZone)}. ` +
    `The invitation is on its way to ${input.email}. Someone on our team will go over your plan with you and verify everything before anything gets set up.`;
  try {
    ({ needsAccount } = await store.saveReview(session.id, input.userId, input, result.booking));
  } catch (error) {
    console.error("plan review save failed", (error as { code?: string })?.code ?? "unknown");
  }
  try {
    await say(reply);
  } catch (error) {
    console.error("plan review chat lines failed", (error as { code?: string })?.code ?? "unknown");
  }
  if (session.org_id) deps.scheduleBrief(session.id);
  if (needsAccount) {
    await deps.sendAccountLink(input.email).catch((error) =>
      console.error("plan review account email failed", (error as { code?: string })?.code ?? "unknown"));
  }
  return { status: "booked", startsAt: result.booking.starts, reply };
}
