// Which web pages may call the public capture routes from a browser (CORS).
//
// Browsers send an "Origin" header (the site the page came from) with every
// cross-site request. We answer only the marketing site; anything else gets
// no CORS permission and a 403. Requests with no Origin at all (a server or
// a command-line tool) are not browsers: CORS does not apply to them, and
// Turnstile plus the rate limit still protect the route.
import { testToolsOn } from "../bots/test-tools";

const PRODUCTION_ORIGINS = ["https://miodiollc.com", "https://www.miodiollc.com"];
// Extra origins for local development and preview builds only.
const DEVELOPMENT_ORIGINS = ["http://localhost:3000", "http://localhost:3001"];

// The test site only (PORTAL_TEST_TOOLS=1): preview copies of the website that
// may use its chat, as exact addresses split by commas. The live portal never
// has PORTAL_TEST_TOOLS, so TEST_SITE_ORIGINS does nothing there.
const testSiteOrigins = () =>
  testToolsOn() ? (process.env.TEST_SITE_ORIGINS ?? "").split(",").map((o) => o.trim()).filter((o) => o.startsWith("https://")) : [];

export function allowedOrigins(nodeEnv = process.env.NODE_ENV): string[] {
  const always = [...PRODUCTION_ORIGINS, ...testSiteOrigins()];
  return nodeEnv === "production" ? always : [...always, ...DEVELOPMENT_ORIGINS];
}

// "allowed": a listed site (answer with CORS headers);
// "none": no Origin header (not a browser);
// "forbidden": a browser on some other site.
export function checkOrigin(origin: string | null, nodeEnv = process.env.NODE_ENV): "allowed" | "none" | "forbidden" {
  if (origin === null) return "none";
  return allowedOrigins(nodeEnv).includes(origin) ? "allowed" : "forbidden";
}

// The headers that tell the browser the marketing site may read our answer.
// No cookies are involved (no Allow-Credentials): the Intake Chat's sign-in
// token travels in the Authorization header, never in a cookie.
// "Vary: Origin" keeps caches from mixing answers between sites.
export function corsHeaders(origin: string | null, nodeEnv = process.env.NODE_ENV): Record<string, string> {
  const headers: Record<string, string> = { Vary: "Origin" };
  if (origin && checkOrigin(origin, nodeEnv) === "allowed") {
    headers["Access-Control-Allow-Origin"] = origin;
    headers["Access-Control-Allow-Methods"] = "POST, OPTIONS";
    // Authorization: the Intake Chat sends the visitor's anonymous sign-in token.
    headers["Access-Control-Allow-Headers"] = "Content-Type, Authorization";
    headers["Access-Control-Max-Age"] = "600";
  }
  return headers;
}
