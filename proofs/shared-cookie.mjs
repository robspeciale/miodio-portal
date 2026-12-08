// Stage 0 proof 1: one sign-in cookie serves both the site and the portal.
//
// Two tiny servers stand in for the marketing site (www.miodio.test) and the
// portal (app.miodio.test). A real browser signs in on the portal, then visits
// the site, which asks Supabase who the visitor is. With the cookie set on the
// parent domain (.miodio.test) the site recognizes the visitor; without it, not.
//
// Needs the local Supabase stack (npx supabase start) and Playwright.
// Run: node proofs/shared-cookie.mjs
import http from "node:http";
import { createRequire } from "node:module";
import { createServerClient, parseCookieHeader, serializeCookieHeader } from "@supabase/ssr";
import { createClient } from "@supabase/supabase-js";

const require = createRequire(import.meta.url);
const { chromium } = require("playwright");

const URL_ = process.env.SUPABASE_URL ?? "http://127.0.0.1:54321";
const PUBLISHABLE = process.env.SUPABASE_PUBLISHABLE_KEY;
const SECRET = process.env.SUPABASE_SECRET_KEY;
const EMAIL = "proof@example.test";
const PASSWORD = "Proof-password-123";

// A Supabase client bound to one request: reads its cookies, writes Set-Cookie.
function supabaseFor(req, res, cookieDomain) {
  return createServerClient(URL_, PUBLISHABLE, {
    cookieOptions: cookieDomain ? { domain: cookieDomain } : {},
    cookies: {
      getAll: () => parseCookieHeader(req.headers.cookie ?? ""),
      setAll: (list) =>
        res.setHeader("Set-Cookie", list.map(({ name, value, options }) => serializeCookieHeader(name, value, options))),
    },
  });
}

// Portal: /login signs in. Site: /me answers with who the visitor is.
function startServer(port, cookieDomain) {
  const server = http.createServer(async (req, res) => {
    const supabase = supabaseFor(req, res, cookieDomain);
    if (req.url === "/login") {
      const { error } = await supabase.auth.signInWithPassword({ email: EMAIL, password: PASSWORD });
      res.end(error ? `error: ${error.message}` : "signed in");
    } else {
      const { data } = await supabase.auth.getUser();
      res.end(data.user?.email ?? "nobody");
    }
  });
  return new Promise((r) => server.listen(port, () => r(server)));
}

async function run(cookieDomain) {
  const portal = await startServer(3010, cookieDomain);
  const site = await startServer(3011, cookieDomain);
  const browser = await chromium.launch({ args: ["--host-resolver-rules=MAP *.miodio.test 127.0.0.1"] });
  const page = await browser.newPage();
  await page.goto("http://app.miodio.test:3010/login");
  const login = await page.textContent("body");
  await page.goto("http://www.miodio.test:3011/me");
  const seenBySite = await page.textContent("body");
  await browser.close();
  portal.close();
  site.close();
  return { login, seenBySite };
}

// Make sure the test user exists (secret key, local stack only).
const admin = createClient(URL_, SECRET, { auth: { persistSession: false } });
await admin.auth.admin.createUser({ email: EMAIL, password: PASSWORD, email_confirm: true }).catch(() => {});

const shared = await run(".miodio.test");
const separate = await run(undefined);
console.log("Cookie on .miodio.test:", shared);
console.log("Cookie on the portal host only:", separate);
const pass = shared.seenBySite === EMAIL && separate.seenBySite === "nobody";
console.log(pass ? "PROOF PASSED: one sign-in serves both sites." : "PROOF FAILED");
process.exit(pass ? 0 : 1);
