// Stage 0 proof 4: do Supabase passkeys work well enough to ship switched on?
//
// A real Chromium browser with a built-in "virtual" security key (the same
// thing a phone's Face ID or a laptop's fingerprint reader provides):
//   1. signs in with a password, 2. registers a passkey,
//   3. signs out, 4. signs back in with ONLY the passkey,
// then reports what the sign-in token says about how strong the sign-in was.
//
// Needs the local Supabase stack with passkeys on (supabase/config.jsonc).
// Run: node proofs/passkeys.mjs
import http from "node:http";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { createClient } from "@supabase/supabase-js";

const require = createRequire(import.meta.url);
const { chromium } = require("playwright");
const URL_ = process.env.SUPABASE_URL ?? "http://127.0.0.1:54321";
const PUBLISHABLE = process.env.SUPABASE_PUBLISHABLE_KEY;
const SECRET = process.env.SUPABASE_SECRET_KEY;
const EMAIL = "passkey-proof@example.test";
const PASSWORD = "Proof-password-123";

// A one-page site on http://localhost:3000 (the passkey "origin" in config).
const umd = readFileSync(require.resolve("@supabase/supabase-js/dist/umd/supabase.js"));
const server = http.createServer((req, res) => {
  if (req.url === "/supabase.js") return res.end(umd);
  res.setHeader("content-type", "text/html");
  res.end(`<!doctype html><script src="/supabase.js"></script><script>
    window.sb = supabase.createClient(${JSON.stringify(URL_)}, ${JSON.stringify(PUBLISHABLE)});
  </script>`);
});
await new Promise((r) => server.listen(3000, r));

const admin = createClient(URL_, SECRET, { auth: { persistSession: false } });
await admin.auth.admin.createUser({ email: EMAIL, password: PASSWORD, email_confirm: true }).catch(() => {});

const browser = await chromium.launch();
const page = await browser.newPage();
// Attach a virtual authenticator that "touches" automatically.
const cdp = await page.context().newCDPSession(page);
await cdp.send("WebAuthn.enable");
await cdp.send("WebAuthn.addVirtualAuthenticator", {
  options: { protocol: "ctap2", transport: "internal", hasResidentKey: true, hasUserVerification: true, isUserVerified: true },
});
await page.goto("http://localhost:3000/");

const decode = (jwt) => JSON.parse(Buffer.from(jwt.split(".")[1], "base64url").toString());
const result = await page.evaluate(async ({ EMAIL, PASSWORD }) => {
  const out = {};
  const pw = await sb.auth.signInWithPassword({ email: EMAIL, password: PASSWORD });
  out.passwordSignIn = pw.error?.message ?? "ok";
  const reg = await sb.auth.registerPasskey();
  out.register = reg.error?.message ?? "ok";
  await sb.auth.signOut();
  const pk = await sb.auth.signInWithPasskey();
  out.passkeySignIn = pk.error?.message ?? "ok";
  out.token = pk.data?.session?.access_token ?? null;
  return out;
}, { EMAIL, PASSWORD });

const claims = result.token ? decode(result.token) : {};
console.log({
  passwordSignIn: result.passwordSignIn,
  registerPasskey: result.register,
  passkeySignIn: result.passkeySignIn,
  signedInAs: claims.email,
  aal: claims.aal,
  amr: claims.amr,
});
await browser.close();
server.close();
process.exit(result.passkeySignIn === "ok" && claims.email === EMAIL ? 0 : 1);
