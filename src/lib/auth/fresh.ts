// "Was it really you, just now?" Changing how an account is protected (its
// email, its second step, its Google connection) needs proof from the last
// 15 minutes, so someone who finds an unlocked computer cannot take the
// account over. Pure functions with no outside calls, tested in
// tests/fresh.test.ts.
//
// Supabase writes every proof into the sign-in token's "amr" list: which
// method was used, and when (in seconds since 1970).

export const FRESH_SECONDS = 15 * 60;

// How a second step is named in that list.
const SECOND_STEP = ["totp", "mfa/totp", "mfa/webauthn"];

// The parts of the Security page that open behind the check. The address
// carries one of these words (?edit=email), never a free address, so a link
// cannot send anyone somewhere else afterwards.
// "manage" is for changes made right on the page, such as removing a passkey.
export const EDITS = ["email", "password", "google", "passkey", "app", "key", "manage"] as const;
export type Edit = (typeof EDITS)[number];

export function readEdit(value: unknown): Edit | null {
  return EDITS.includes(value as Edit) ? (value as Edit) : null;
}

// Where to go once the person has confirmed it is them. A new password has its
// own page; everything else opens on the Security page.
export function editPath(edit: Edit | null): string {
  if (edit === "password") return "/auth/set-password?from=security";
  return `/account/security?edit=${edit ?? "manage"}`;
}

// People with a second step must have entered it recently; everyone else
// must have signed in recently.
export function isFresh(
  claims: Record<string, unknown> | null | undefined, hasTwoFactor: boolean, nowMs: number,
): boolean {
  const list = Array.isArray(claims?.amr) ? (claims.amr as { method?: unknown; timestamp?: unknown }[]) : [];
  const now = nowMs / 1000;
  return list.some((m) =>
    typeof m?.timestamp === "number" &&
    (!hasTwoFactor || SECOND_STEP.includes(m.method as string)) &&
    // (Up to a minute "in the future" is allowed for clocks that disagree.)
    now - m.timestamp <= FRESH_SECONDS && m.timestamp - now <= 60);
}

// Must this person confirm it is them before a change? Yes when the proof is
// too old, with one exception: a new team member who has not set up two-step
// verification yet. Every other page is closed to them until they do (Rob's
// rule), so the check page could not open, and there is nothing to protect yet.
export function needsConfirm(
  claims: Record<string, unknown> | null | undefined,
  state: { staffRole: unknown; hasTwoFactor: boolean }, nowMs = Date.now(),
): boolean {
  if (state.staffRole && !state.hasTwoFactor) return false;
  return !isFresh(claims, state.hasTwoFactor, nowMs);
}

// The new address of an email change that still waits for its links to be
// clicked (they last an hour), or null.
export function pendingEmailChange(
  user: { new_email?: string; email_change_sent_at?: string } | null | undefined, nowMs = Date.now(),
): string | null {
  if (!user?.new_email || !user.email_change_sent_at) return null;
  return nowMs - Date.parse(user.email_change_sent_at) < 60 * 60_000 ? user.new_email : null;
}
