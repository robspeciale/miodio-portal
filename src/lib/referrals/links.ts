// The referral links and codes a visitor used, kept in ONE cookie.
//
// Why a list and not just the last code: the program terms say the last
// VALID link wins, and when the newest one is not valid, the newest earlier
// valid one does. So the cookie keeps the last ten, newest first, each with
// the time it was used. The database decides (referral_attribute_new_lead).
//
// The cookie's value:  code.time.kind~code.time.kind
//   time  seconds since 1970, written in base 36
//   kind  "l" for a link, "t" for a code the person typed (typed wins)
//
// The website and the portal share this cookie on .miodiollc.com. The website
// writes it in the browser, so it is not httpOnly. It holds no secret and
// nothing about the visitor, and everything read from it is checked here.
// The website's copy of these rules: miodio-llc lib/referral-cookie.ts.
import { parseCode, REF_COOKIE, REF_COOKIE_DAYS } from "./code";

export const REFS_COOKIE = "miodio_refs";
const MAX_ENTRIES = 10;
const DAY = 86_400;

// at: null for the older cookie (miodio_ref), which did not keep a time.
export type UsedLink = { code: string; at: string | null; typed: boolean };

// Reads the cookie. Anything that does not look right is left out.
export function readLinks(value: string | null | undefined, now = new Date()): UsedLink[] {
  const out: UsedLink[] = [];
  for (const part of (value ?? "").split("~").slice(0, MAX_ENTRIES)) {
    const m = /^([A-Za-z0-9_-]{3,32})\.([0-9a-z]{1,8})\.([lt])$/.exec(part);
    if (!m) continue;
    const ms = parseInt(m[2], 36) * 1000;
    // A time in the future was not written by us.
    if (!(ms > 0) || ms > now.getTime() + 60_000) continue;
    out.push({ code: m[1], at: new Date(ms).toISOString(), typed: m[3] === "t" });
  }
  return out;
}

// The new cookie value after someone used a code: it goes first, and an older
// use of the same code is dropped.
export function addLink(value: string | null | undefined, code: string, typed: boolean, now = new Date()): string {
  // A code they typed earlier stays, also when they now use its link.
  const older = readLinks(value, now).filter((l) => l.code.toLowerCase() !== code.toLowerCase() || (l.typed && !typed));
  const write = (l: UsedLink) =>
    `${l.code}.${Math.floor(Date.parse(l.at ?? "") / 1000).toString(36)}.${l.typed ? "t" : "l"}`;
  return [{ code, at: now.toISOString(), typed }, ...older].slice(0, MAX_ENTRIES).map(write).join("~");
}

// Everything the browser remembers, newest first, the older cookie last.
export function linksFromCookies(get: (name: string) => string | undefined, now = new Date()): UsedLink[] {
  const links = readLinks(get(REFS_COOKIE), now);
  const old = parseCode(get(REF_COOKIE));
  if (old && !links.some((l) => l.code.toLowerCase() === old.toLowerCase())) links.push({ code: old, at: null, typed: false });
  return links;
}

// How the cookie is set. On miodiollc.com and its subdomains it is shared;
// anywhere else (staging, a developer's machine) it stays on that address.
export function linkCookieOptions(url: URL, days = REF_COOKIE_DAYS) {
  const shared = url.hostname === "miodiollc.com" || url.hostname.endsWith(".miodiollc.com");
  return {
    maxAge: days * DAY, sameSite: "lax" as const, path: "/", secure: url.protocol === "https:",
    ...(shared ? { domain: ".miodiollc.com" } : {}),
  };
}
