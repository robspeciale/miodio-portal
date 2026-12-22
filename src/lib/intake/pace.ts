// Keeps an Intake Chat short (Rob, 2026-12-21: long enough to reach a proper
// recommendation, never on and on, because every reply costs AI credits).
//
// The instructions already ask the model to recommend within a few messages.
// This file is the safety net, counted by how many messages the VISITOR sent:
//   up to 6     nothing extra; most chats finish their recommendation here
//   7 to 13     a short reminder: recommend now if you have not yet
//   14 to 25    a reminder to wrap up
//   26 and on   no AI call at all: the fixed closing line below, which costs
//               nothing. The visitor can still book, and can email the team.
// The reminders go AFTER the transcript, so the instructions and the older
// messages stay the same and providers can keep reusing their saved copy.
// Pure (no database, no network): tests/intake-chat.test.ts.

export const RECOMMEND_FROM = 7;
export const WRAP_UP_FROM = 14;
export const LAST_AI_MESSAGE = 25;

// What the visitor sees once the chat has used up its AI replies.
export const CHAT_CLOSING =
  "We've covered a lot, and the best next step is a real person. " +
  "Pick a Strategy Session time and your answers go straight to your host, or email sales@miodiollc.com with anything else.";

const NOTE_START = "(Note from the MioDio portal, not from the visitor: ";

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
  return null;
}
