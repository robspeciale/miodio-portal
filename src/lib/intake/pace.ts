// Keeps an Intake Chat short (Rob, 2026-12-21: long enough to reach a proper
// recommendation, never on and on, because every reply costs AI credits).
//
// It also keeps the chat from recommending too soon (Rob, 2026-12-22: get
// the full picture of what the visitor needs first, then recommend).
//
// The instructions already ask the model for both. This file is the safety
// net, counted by how many messages the VISITOR sent:
//   1 to 3      a reminder: keep learning, do not recommend yet (and no more
//               asking for problems once they said that was all of it)
//   4 to 9      nothing extra; most chats finish their recommendation here
//               (one message longer since the chat also asks about tech and
//               AI before it recommends: Rob, 2026-12-31)
//   10 to 15    a short reminder: recommend now if you have not yet
//   16 to 25    a reminder to wrap up
//   26 and on   no AI call at all: the fixed closing line below, which costs
//               nothing. The visitor can still book, and can email the team.
// The reminders go AFTER the transcript, so the instructions and the older
// messages stay the same and providers can keep reusing their saved copy.
// Pure (no database, no network): tests/intake-chat.test.ts.

export const EXPLORE_UNTIL = 3;
export const RECOMMEND_FROM = 10;
export const WRAP_UP_FROM = 16;
export const LAST_AI_MESSAGE = 25;

// What the visitor sees once the chat has used up its AI replies.
export const CHAT_CLOSING =
  "We've covered a lot, and the best next step is a real person. " +
  "Pick a time for a free Clarity Call and your answers go straight to our team, or email sales@miodiollc.com with anything else.";

// The same moment when they can pay online: their two choices are below it.
export const CHAT_CLOSING_PAY =
  "We've covered a lot, and you have everything you need to go ahead. " +
  "Pick how you want to start below, or email sales@miodiollc.com with anything else.";

// The same moment when the calendar has no open times: the page then shows a
// short name and email form instead of times.
export const CHAT_CLOSING_CONTACT =
  "We've covered a lot, and the best next step is a real person. " +
  "Leave your name and email below and someone on our team will get in touch to find a time for your free Clarity Call.";

// And when they already filled in that form.
export const CHAT_CLOSING_DONE =
  "We've covered a lot, and the team has your details, so they'll take it from here. " +
  "Email sales@miodiollc.com if anything comes up before then.";

// The same moment when their Clarity Call is already booked.
export const CHAT_CLOSING_BOOKED =
  "We've covered a lot, and your Clarity Call is booked, so the team will take it from here. " +
  "Email sales@miodiollc.com if anything comes up before then.";

// And when they paid for a Strategy Session.
export const CHAT_CLOSING_SESSION =
  "We've covered a lot, and your Strategy Session is booked, so the team will take it from here. " +
  "Email sales@miodiollc.com if anything comes up before then.";

// Shown instead of an answer that stated a made-up price twice. The visitor
// is still deciding, so it points to the free call, not to the paid session.
export const CHAT_PRICE_FALLBACK =
  "I can't put a number on that one: the price depends on what gets built, and the team fixes it before any work starts. " +
  "The easiest way to find out is the free Clarity Call, a 30-minute call with our team. What else would you like that call to answer?";

const NOTE_START = "(Note from the MioDio portal, not from the visitor: ";

// The questions the chat already asked, so it asks about something new. (On
// little thinking it asked about scheduling and invoices twice: 2026-12-31.)
export function askedNote(replies: string[]): string | null {
  const asked = replies.flatMap((text) => text.match(/[^.!?\n]+\?/g) ?? []).map((q) => `"${q.trim()}"`);
  if (!asked.length) return null;
  return `${NOTE_START}you already asked: ${asked.join(" ")} Do not ask about any of those topics again, not even in new words or after a short answer. Checking whether they like your recommendation is fine.)`;
}

// True when this visitor message is past the last one the AI answers.
export const chatIsOver = (visitorMessages: number): boolean => visitorMessages > LAST_AI_MESSAGE;

// The reminder to add for this visitor message, or null when none is needed.
export function paceNote(visitorMessages: number): string | null {
  if (visitorMessages >= WRAP_UP_FROM) {
    return `${NOTE_START}this chat is long, so bring it to a close. Answer their last message in one or two sentences. If you have settled on a fit, point to the next step. If not, say in one sentence what you understand they want and offer to have the team look at it. Open no new topics. Keep the same answer format.)`;
  }
  if (visitorMessages >= RECOMMEND_FROM) {
    return `${NOTE_START}if you have not recommended anything yet, do it in this reply with what you know, and state any guess you make. If you have, continue from where the chat is. Keep the same answer format.)`;
  }
  if (visitorMessages <= EXPLORE_UNTIL) {
    return `${NOTE_START}it is early, so do not say which service fits yet and leave "recommendations" out. Answer what they asked, then ask the question that teaches you most about what you still need to know. If they already said that was all of it, do not ask for more problems. The only exceptions: they asked you outright for a recommendation, they are in a hurry, they are ready to book or buy, or MioDio plainly does not do what they want. Keep the same answer format.)`;
  }
  return null;
}
