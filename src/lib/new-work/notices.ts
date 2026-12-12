// The short messages the new-work screens show after an action. Actions put
// one of these keys in the page address (?notice=...); pages show the words
// from messages/en.json (newWork.notices). Only keys on this list are ever
// shown, so a hand-typed address cannot make a page display anything else.
export const NOTICES = ["submitted", "needsTask", "aiPaused", "notReady", "notAllowed", "invalid", "generic"] as const;
export type Notice = (typeof NOTICES)[number];

// Reads ?notice= from a page's search params, keeping only known keys.
export function readNotice(params: Record<string, string | string[] | undefined>): Notice | undefined {
  const raw = Array.isArray(params.notice) ? params.notice[0] : params.notice;
  return NOTICES.find((n) => n === raw);
}

// Problems are shown in red; the rest as a plain status line.
export const isProblem = (n: Notice) => n === "needsTask" || n === "notAllowed" || n === "invalid" || n === "generic" || n === "notReady";
