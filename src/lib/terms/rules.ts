// Who has to accept the Terms of Service, and when. Small and with no outside
// calls, so the rules can be tested alone (tests/terms-rules.test.ts).
//
// The version someone accepted last is in their sign-in token (the "terms"
// part of the portal claim, migration 20270102150000).
import { TERMS_VERSION } from "@/lib/agreements/proposal-docs";

export { TERMS_VERSION };

// The version of the website's Privacy Policy, saved with every tick of the
// Terms box. Change it on the day a new policy is published there
// (miodio-llc, app/privacy/page.tsx).
export const PRIVACY_VERSION = "Last updated January 1, 2027";

// Must this person accept the Terms before going on? Yes when they never
// accepted any, and yes again as soon as new Terms are published: those take
// effect on the day they are published (Rob's answers of January 2, 2027).
// accepted: the version in their sign-in token; anything but a text is "never".
export function termsDue(accepted: unknown): boolean {
  return accepted !== TERMS_VERSION;
}
