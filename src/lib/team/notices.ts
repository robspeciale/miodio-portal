// The short messages the team screens show after a change ("Booking
// confirmed.", "You can't do that."). Actions put one of these keys in the
// page address (?ok=... or ?error=...); pages show the matching words from
// messages/en.json (team.notices). Only keys on these lists are ever shown,
// so a hand-typed address cannot make a page display anything else.
export const OK_KEYS = [
  "bookingConfirmed", "bookingDeclined", "noteAdded", "clientCreated", "renamed", "managerAssigned",
  "managerRemoved", "archived", "inviteSent", "inviteSavedNoEmail", "inviteRevoked", "projectCreated",
  "projectSaved", "milestoneAdded", "milestoneSaved", "updatePosted", "approvalCreated", "versionPosted",
] as const;
export const ERROR_KEYS = [
  "notAllowed", "invalid", "invalidEmail", "alreadyIn", "notHeld", "inviteEmailFailed", "generic",
] as const;

export type OkKey = (typeof OK_KEYS)[number];
export type ErrorKey = (typeof ERROR_KEYS)[number];

// Reads ?ok= and ?error= from a page's search params, keeping only known keys.
export function readNotices(params: Record<string, string | string[] | undefined>) {
  const one = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v);
  const ok = one(params.ok);
  const error = one(params.error);
  return {
    ok: OK_KEYS.find((k) => k === ok),
    error: ERROR_KEYS.find((k) => k === error),
  };
}
