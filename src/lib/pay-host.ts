// pay.miodiollc.com: the address clients use to open, sign and pay a
// proposal. It is the same app as the portal (app.miodiollc.com), added as a
// second address on the same Vercel project, but it serves ONLY the
// proposal and payment pages. Everything else asked for there is sent to the
// portal, so the sign-in screens, team area and API never answer on it.
//
// One small function with no outside calls, so the rules can be tested on
// their own (tests/pay-host.test.ts). src/proxy.ts asks it on every request.

const DEFAULT_PAY_URL = "https://pay.miodiollc.com";
const DEFAULT_PORTAL_URL = "https://app.miodiollc.com";

// The pages the pay address serves:
//  /o/<code>       the proposal link page (and /o/<code>/pdf, the sealed PDF)
//  /verify         check a signed PDF
//  /terms          the Terms of Service the proposal links to
const PAY_PAGES = ["/o", "/verify", "/terms"];

// True when path is `base` itself or a page under it ("/o/x", not "/orders").
const under = (path: string, base: string) => path === base || path.startsWith(`${base}/`);

// Files from the public folder and Next's own files (icons, robots.txt,
// manifest, scripts): a dot in the last part of the path, or /_next/.
const isFile = (path: string) => under(path, "/_next") || /\.[a-z0-9]+$/i.test(path.split("/").pop() ?? "");

// The host part ("pay.miodiollc.com") of an address, or "" if it is not one.
function hostOf(url: string): string {
  try {
    return new URL(url).host.toLowerCase();
  } catch {
    return "";
  }
}

export type PayHostEnv = { PAY_URL?: string; PORTAL_URL?: string };

// The answer for one request: null = carry on; a full address = redirect there.
//  host   the Host header of the request ("pay.miodiollc.com")
//  path   the path asked for ("/o/abc")
//  search the query string, "?..." or ""
export function payHostRedirect(host: string, path: string, search: string, env: PayHostEnv): string | null {
  const payUrl = (env.PAY_URL || DEFAULT_PAY_URL).replace(/\/$/, "");
  const portalUrl = (env.PORTAL_URL || DEFAULT_PORTAL_URL).replace(/\/$/, "");
  const payHost = hostOf(payUrl);
  const portalHost = hostOf(portalUrl);
  const here = host.toLowerCase();

  // One address for everything (the test site sets PAY_URL to its own
  // address): nothing to split.
  if (!payHost || payHost === portalHost) return null;

  // On the pay address: only the proposal and payment pages (and files).
  // Anything else goes to the same page on the portal.
  if (here === payHost) {
    if (isFile(path) || PAY_PAGES.some((base) => under(path, base))) return null;
    return `${portalUrl}${path}${search}`;
  }

  // On the portal's own address, an old or hand-typed proposal link moves to
  // the pay address. Only when PAY_URL is really set, so a copy of the portal
  // without a pay address (a preview) keeps its links working.
  if (env.PAY_URL && here === portalHost && under(path, "/o")) return `${payUrl}${path}${search}`;

  return null;
}
