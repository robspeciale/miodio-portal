// Remembers whether a team member keeps the side menu open ("pinned") or
// folded away to a narrow strip of icons ("rail").
//
// The choice lives in a small cookie, not in the browser's local storage,
// because the server can read a cookie. So the page arrives with the menu
// already the right width, and never jumps while it loads.
// (The theme picker remembers its choice the same way, see src/lib/theme.ts.)
export const MENU_COOKIE = "team_menu";

// Turns the cookie's value into yes or no. Someone who never chose (or has a
// strange value) gets the open menu.
export function parsePinned(value: string | undefined): boolean {
  return value !== "rail";
}

// Finds our cookie in the browser's cookie text, which looks like
// "theme=dark; team_menu=rail".
export function pinnedFromCookies(cookies: string): boolean {
  return parsePinned(cookies.match(/(?:^|; )team_menu=([^;]*)/)?.[1]);
}

// Everything on the page that wants to know when the choice changes.
const listeners = new Set<() => void>();

// Lets a component listen for changes. Returns a function that stops it.
export function onPinnedChange(listener: () => void): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

// Saves the choice for a year and tells the page about it.
export function savePinned(pinned: boolean) {
  document.cookie = `${MENU_COOKIE}=${pinned ? "pinned" : "rail"}; path=/; max-age=31536000; samesite=lax; secure`;
  listeners.forEach((listener) => listener());
}
