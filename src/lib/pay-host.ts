// pay.miodiollc.com was the address of the old signing site. Everything now
// lives on the portal (app.miodiollc.com), so whatever is asked for on the old
// address goes to the same page on the portal: links in old emails keep
// working as long as the portal knows their code.
//
// This only answers once pay.miodiollc.com points at the portal's Vercel
// project (docs/review/proposal-sign.md says how).
//
// One small function with no outside calls, so the rule can be tested on its
// own (tests/pay-host.test.ts). src/proxy.ts asks it on every request.

const PAY_HOST = "pay.miodiollc.com";
const DEFAULT_PORTAL_URL = "https://app.miodiollc.com";

// The answer for one request: null = carry on; a full address = redirect there.
//  host      the Host header of the request ("pay.miodiollc.com")
//  path      the path asked for ("/o/abc")
//  search    the query string, "?..." or ""
//  portalUrl the portal's own address (the PORTAL_URL setting)
export function payHostRedirect(host: string, path: string, search: string, portalUrl?: string): string | null {
  if (host.toLowerCase() !== PAY_HOST) return null;
  return `${(portalUrl || DEFAULT_PORTAL_URL).replace(/\/$/, "")}${path}${search}`;
}
