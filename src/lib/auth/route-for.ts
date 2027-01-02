// Who may open which page, decided in one small function with no outside calls,
// so the rules can be tested on their own (tests/route-for.test.ts).
// src/proxy.ts asks it on every page request and follows its answer.
//
// This decides which SCREEN to show. The database's own rules are the real
// guard: it hides every row from team members until they pass two-factor.

export type StaffRole = "superadmin" | "admin" | "manager";

export type AuthState = {
  // Is anyone signed in? (A valid, signed sign-in token was found.)
  signedIn: boolean;
  // The team role from the token's "portal" claim, or null for clients.
  staffRole: StaffRole | null;
  // How strong this sign-in was: "aal2" means a two-factor code was entered.
  aal: "aal1" | "aal2" | null;
  // Does this person have a verified authenticator app? (Also from the token.)
  hasTwoFactor: boolean;
  // A superadmin is viewing the portal as a client right now (the view-as
  // cookie is set and the database confirmed the session, see src/proxy.ts).
  // Optional: absent means "no".
  viewingAs?: boolean;
  // Does this client still have to accept the Terms of Service? (From the
  // token and src/lib/terms/rules.ts.) Optional: absent means "no".
  termsDue?: boolean;
};

export const SIGN_IN = "/sign-in";
// Anyone may create an account here (Google, password or emailed links).
export const SIGN_UP = "/sign-up";
export const CLIENT_HOME = "/home";
export const TEAM_HOME = "/team";
export const SETUP_2FA = "/team/setup-2fa";
export const VERIFY_2FA = "/team/verify-2fa";
export const CLIENT_VERIFY_2FA = "/account/verify-2fa";
// The Terms box, for clients who have not ticked it yet.
export const ACCEPT_TERMS = "/account/accept-terms";
export const SET_PASSWORD = "/auth/set-password";
// Where a superadmin starts and ends "view as client".
export const VIEW_AS_PAGE = "/team/view-as";

// The client portal's own pages (the bottom tabs on a phone, plus the alerts
// page behind the bell). Each one needs a signed-in client; team members are
// sent to their dashboard instead (they have /team/alerts).
// "/help" is the signed-in help center; signed-out visitors (the marketing
// site) read public help pages through GET /api/help instead.
export const CLIENT_AREAS = [CLIENT_HOME, "/projects", "/approvals", "/messages", "/files", "/alerts", "/billing", "/agreements", "/new-work", "/help", "/toolkit", "/refer", "/results", "/partner"] as const;

// True when path is `base` itself or a page under it ("/team" and "/team/x", not "/teams").
const under = (path: string, base: string) => path === base || path.startsWith(`${base}/`);

// True for any page in the client portal's sections.
const inClientArea = (path: string) => CLIENT_AREAS.some((base) => under(path, base));

// Pages that need a signed-in person.
function needsSignIn(path: string) {
  return under(path, "/team") || inClientArea(path) || under(path, "/account") || path === SET_PASSWORD;
}

// The page a signed-in person must be on right now, before anything else.
//  * Team members (Rob's rule, 2026-12-07, superadmins included): no
//    authenticator app yet -> set one up; has one but has not entered the code
//    in this sign-in -> enter it; then the team dashboard.
//  * Clients: two-factor is optional. Once they add an app, every sign-in
//    asks for the code before their home opens.
//  * Clients who have not accepted the Terms yet do that next, before their
//    home opens (launch answers, A3).
//  * A superadmin viewing as a client (after two-factor): the client's home.
export function homeFor(state: AuthState): string {
  if (state.staffRole) {
    if (state.aal === "aal2") return state.viewingAs ? CLIENT_HOME : TEAM_HOME;
    return state.hasTwoFactor ? VERIFY_2FA : SETUP_2FA;
  }
  if (state.hasTwoFactor && state.aal !== "aal2") return CLIENT_VERIFY_2FA;
  return state.termsDue ? ACCEPT_TERMS : CLIENT_HOME;
}

// The answer: null = show the page asked for; a path = send the person there.
export function routeFor(path: string, state: AuthState): string | null {
  // Signed out: only public pages (sign-in, the sign-in link handler, ...).
  if (!state.signedIn) return needsSignIn(path) ? SIGN_IN : null;

  const home = homeFor(state);

  // Signed in and on the sign-in or sign-up page: go to your own start page.
  if (path === SIGN_IN || path === SIGN_UP) return home;

  // Setting a password (invite or reset) is allowed for everyone signed in.
  // The page itself asks people with an app for their code first.
  if (path === SET_PASSWORD) return null;

  // A team member who already passed two-factor may enter a code again:
  // revealing a saved login needs a code from the last 5 minutes, and the
  // reveal button sends them here and back (see safeReturnPath below).
  if (path === VERIFY_2FA && state.staffRole && state.aal === "aal2" && state.hasTwoFactor) return null;

  // The two-factor pages and the Terms page open only while they are the right step.
  if (path === SETUP_2FA || path === VERIFY_2FA || path === CLIENT_VERIFY_2FA || path === ACCEPT_TERMS) {
    return path === home ? null : home;
  }

  // Still owe a two-factor step or the Terms box: every other signed-in page waits for it.
  if (home !== TEAM_HOME && home !== CLIENT_HOME) return needsSignIn(path) ? home : null;

  // Viewing as a client: the client's pages open; team pages wait until the
  // session ends, except the view-as page itself (to end it from there).
  if (state.staffRole && state.viewingAs) {
    return under(path, "/team") && !under(path, VIEW_AS_PAGE) ? CLIENT_HOME : null;
  }

  // Team members have no client portal; clients never see team pages.
  if (state.staffRole && inClientArea(path)) return TEAM_HOME;
  if (!state.staffRole && under(path, "/team")) return CLIENT_HOME;
  return null;
}

// Where the team's code page may send someone back to after a fresh code
// ("?next=" on /team/verify-2fa). Only plain team pages are accepted, so the
// link can never send a person to another website or an odd address.
// Returns the path, or null when it is not acceptable.
export function safeReturnPath(next: unknown): string | null {
  if (typeof next !== "string" || next.length > 300) return null;
  return /^\/team(\/[A-Za-z0-9._~-]+)+$/.test(next) && !next.includes("/..") ? next : null;
}
