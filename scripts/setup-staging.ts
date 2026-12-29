// Sets up the hosted test copy (staging). Run ONLY by the "Set up staging"
// GitHub workflow, which holds the two tokens it needs:
//   SUPABASE_ACCESS_TOKEN  reaches the staging Supabase project
//   VERCEL_TOKEN           reaches the Vercel team
//
//   node --experimental-strip-types scripts/setup-staging.ts supabase/staging-setup.json
//
// What it does, in order:
//   1. Reads the staging project's two API keys from Supabase.
//   2. Makes the keys the portal needs (vault pair, push pair, IP-signing key,
//      cron and Cal.com secrets), but only the ones Vercel does not have yet.
//   3. Saves the IP-signing key in Supabase Vault, where the database reads it.
//   4. Saves every setting in Vercel (secrets marked "sensitive").
//   5. Turns on the sign-in settings in Supabase (site address, allowed
//      return addresses, the access-token hook, authenticator codes,
//      passkeys, connecting Google, the emails).
// It prints names and statuses only, never a key's value.
//
// THE LIVE PORTAL uses the same script, started by the "Set up the live
// portal" workflow with supabase/live-setup.json. A "live" block in that file
// switches on the differences: the real Cloudflare bot check, nameless
// sign-ins for the website's AI chat, no sample accounts, and keys saved only
// for the live address (never for preview copies of a branch).
import { readFileSync } from "node:fs";
import { randomBytes } from "node:crypto";
import { ml_kem768_x25519 as kem } from "@noble/post-quantum/hybrid.js";
import { generateVAPIDKeys } from "web-push";

// ---- settings from the reviewed request file ------------------------------
type Request = {
  supabase_ref: string; // staging Supabase project, e.g. "jrtpgwpvfmsaehbvrnjm"
  vercel_project: string; // Vercel project name or id
  vercel_team: string; // Vercel team id (team_...)
  portal_url: string; // the address the test copy is served at
  pay_url?: string; // the proposal and payment pages' address (default: portal_url, one address)
  revision?: number; // raise it to run the setup again when only this script changed
  seed_email?: string; // a Gmail address; sample accounts use its "+name" forms
  live?: { turnstile_site_key: string }; // only for the live portal; the site key is public
};
const req: Request = JSON.parse(readFileSync(process.argv[2], "utf8"));
const { SUPABASE_ACCESS_TOKEN, VERCEL_TOKEN, RESEND_API_KEY } = process.env;
if (!SUPABASE_ACCESS_TOKEN || !VERCEL_TOKEN) throw new Error("Missing a token.");

// ---- stop before anything is changed if the request looks wrong ------------
// This Supabase project holds another app's data. Never point the portal at it.
if (req.supabase_ref === "hljsbtmuskjqzkaapgpp") throw new Error("That Supabase project belongs to another app.");
const turnstileSecret = process.env.LIVE_TURNSTILE_SECRET_KEY ?? "";
// Cloudflare's published test keys start with 1x, 2x or 3x; real ones with 0x.
const realTurnstileKey = (key: string) => key.startsWith("0x");
if (req.live) {
  const staging: Request = JSON.parse(readFileSync("supabase/staging-setup.json", "utf8"));
  if (req.supabase_ref === staging.supabase_ref || req.vercel_project === staging.vercel_project)
    throw new Error("The live portal needs its own Supabase and Vercel projects, not the test copy's.");
  if (req.seed_email) throw new Error("Sample accounts are never added to the live portal.");
  if (!realTurnstileKey(req.live.turnstile_site_key) || !realTurnstileKey(turnstileSecret))
    throw new Error("The live portal needs a real Cloudflare Turnstile site key and secret key.");
}

// Tell GitHub to hide a value if it ever shows up in the log.
const mask = (v: string) => console.log(`::add-mask::${v}`);

// ---- tiny helpers for the two services' web APIs ---------------------------
async function call(url: string, token: string, init: RequestInit = {}) {
  const res = await fetch(url, {
    ...init,
    headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json", ...init.headers },
  });
  const text = await res.text();
  // Errors print the status and the service's message (never a request body).
  if (!res.ok) throw new Error(`${init.method ?? "GET"} ${url.split("?")[0]} -> ${res.status}: ${text.slice(0, 300)}`);
  return text ? JSON.parse(text) : null;
}
const supa = (path: string, init?: RequestInit) =>
  call(`https://api.supabase.com/v1/projects/${req.supabase_ref}${path}`, SUPABASE_ACCESS_TOKEN, init);
const vercel = (path: string, init?: RequestInit) => {
  const sep = path.includes("?") ? "&" : "?";
  return call(`https://api.vercel.com${path}${sep}teamId=${req.vercel_team}`, VERCEL_TOKEN, init);
};

// ---- 1. the project's API keys --------------------------------------------
type ApiKey = { type: string; api_key: string; name: string };
const keys: ApiKey[] = await supa("/api-keys?reveal=true");
const publishable = keys.find((k) => k.type === "publishable")?.api_key;
const secretKey = keys.find((k) => k.type === "secret")?.api_key;
if (!publishable || !secretKey) throw new Error("The project has no publishable or secret API key yet.");
mask(secretKey);
console.log("1. Read the project's API keys.");

// ---- 2. which settings Vercel already has ----------------------------------
const existing: { envs: { key: string }[] } = await vercel(`/v10/projects/${req.vercel_project}/env`);
const has = new Set(existing.envs.map((e) => e.key));

// Each entry: name, value, and whether it is secret ("sensitive" in Vercel).
const envs: { key: string; value: string; secret: boolean }[] = [];
const set = (key: string, value: string, secret: boolean) => {
  if (secret) mask(value);
  envs.push({ key, value, secret });
};

// Always (re)written: plain addresses and the Supabase keys.
set("NEXT_PUBLIC_SUPABASE_URL", `https://${req.supabase_ref}.supabase.co`, false);
set("NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY", publishable, false);
set("SUPABASE_SECRET_KEY", secretKey, true);
set("PORTAL_URL", req.portal_url, false);
// Proposal links: on the test copy they open on its own address unless a
// separate pay address is given (see src/lib/pay-host.ts).
set("PAY_URL", req.pay_url ?? req.portal_url, false);
if (req.live) {
  // The real bot check: the site key is public, the secret key is not.
  set("NEXT_PUBLIC_TURNSTILE_SITE_KEY", req.live.turnstile_site_key, false);
  set("TURNSTILE_SECRET_KEY", turnstileSecret, true);
} else {
  // Cloudflare's published TEST secret: the bot check always passes on staging.
  set("TURNSTILE_SECRET_KEY", "1x0000000000000000000000000000000AA", false);
}

// Made once, then kept (rotating the vault pair would lock saved logins).
if (!has.has("VAULT_SECRET_KEY")) {
  const pair = kem.keygen();
  set("VAULT_PUBLIC_KEY", Buffer.from(pair.publicKey).toString("base64"), false);
  set("VAULT_SECRET_KEY", Buffer.from(pair.secretKey).toString("base64"), true);
}
if (!has.has("VAPID_PRIVATE_KEY")) {
  const push = generateVAPIDKeys();
  set("VAPID_PUBLIC_KEY", push.publicKey, false);
  set("NEXT_PUBLIC_VAPID_PUBLIC_KEY", push.publicKey, false);
  set("VAPID_PRIVATE_KEY", push.privateKey, true);
  set("VAPID_SUBJECT", "mailto:sales@miodiollc.com", false);
}
// Optional: the email service key. With it, invites and sign-in links go out.
if (RESEND_API_KEY) set("RESEND_API_KEY", RESEND_API_KEY, true);
if (!has.has("CRON_SECRET")) set("CRON_SECRET", randomBytes(32).toString("hex"), true);
if (!has.has("CALCOM_WEBHOOK_SECRET")) set("CALCOM_WEBHOOK_SECRET", randomBytes(32).toString("hex"), true);

// ---- 3. the IP-signing key lives in BOTH Vercel and Supabase Vault ---------
if (!has.has("PORTAL_CLIENT_IP_KEY")) {
  const ipKey = randomBytes(32).toString("hex"); // only 0-9a-f, safe inside SQL quotes
  set("PORTAL_CLIENT_IP_KEY", ipKey, true);
  // Replace any old copy so the two always match.
  await supa("/database/query", {
    method: "POST",
    body: JSON.stringify({
      query: `delete from vault.secrets where name = 'portal_client_ip_key';
              select vault.create_secret('${ipKey}', 'portal_client_ip_key');`,
    }),
  });
  console.log("3. Saved the IP-signing key in Supabase Vault.");
} else {
  console.log("3. IP-signing key already set; kept.");
}

// ---- 4. save to Vercel -----------------------------------------------------
// The test copy's settings also serve preview copies of a branch. The live
// ones never do, so unfinished code can't reach real customers' data.
const target = req.live ? ["production"] : ["production", "preview"];
await vercel(`/v10/projects/${req.vercel_project}/env?upsert=true`, {
  method: "POST",
  body: JSON.stringify(
    envs.map((e) => ({
      key: e.key,
      value: e.value,
      type: e.secret ? "sensitive" : "plain",
      target,
    })),
  ),
});
console.log(`4. Saved ${envs.length} settings in Vercel: ${envs.map((e) => e.key).join(", ")}`);

// ---- 5. Supabase sign-in settings -----------------------------------------
const invite = readFileSync("supabase/templates/invite.html", "utf8");
const confirm = readFileSync("supabase/templates/confirm.html", "utf8");
const emailChange = readFileSync("supabase/templates/email-change.html", "utf8");
// Passkeys and security keys belong to one web address (the "relying party").
// Changing it later would make every key people already added stop working, so
// an address that is already set is kept.
const current: { webauthn_rp_id?: string | null; webauthn_rp_origins?: string | null } = await supa("/config/auth");
const portal = new URL(req.portal_url);
await supa("/config/auth", {
  method: "PATCH",
  body: JSON.stringify({
    site_url: req.portal_url,
    // Where sign-in links may send people back to.
    uri_allow_list: `${req.portal_url}/**`,
    // Adds the portal's role and permission claims to every sign-in.
    hook_custom_access_token_enabled: true,
    hook_custom_access_token_uri: "pg-functions://postgres/public/custom_access_token_hook",
    // Authenticator-app codes (required for every team member).
    mfa_totp_enroll_enabled: true,
    mfa_totp_verify_enabled: true,
    // Passkeys for signing in. (Security keys as a SECOND step are not here:
    // hosted Supabase refuses them, and then refuses this whole request. See
    // src/lib/auth/security-keys.ts.)
    passkey_enabled: true,
    webauthn_rp_display_name: "MioDio",
    webauthn_rp_id: current.webauthn_rp_id || portal.hostname,
    webauthn_rp_origins: current.webauthn_rp_origins || portal.origin,
    // Account > Security: connecting Google to an account that has another
    // way in, and changing the email (both addresses must confirm).
    security_manual_linking_enabled: true,
    mailer_secure_email_change_enabled: true,
    mailer_subjects_email_change: "Confirm your MioDio email change",
    mailer_templates_email_change_content: emailChange,
    // Anyone may create an account (/sign-up), but only after clicking the
    // link in the confirmation email (proves the address is theirs).
    disable_signup: false,
    // The website's AI chat gives each visitor a private, nameless sign-in,
    // so nobody else can read their chat. Only the live portal needs it.
    ...(req.live ? { external_anonymous_users_enabled: true } : {}),
    mailer_autoconfirm: false,
    mailer_subjects_invite: "You're invited to the MioDio portal",
    mailer_templates_invite_content: invite,
    // The branded "confirm your sign-up" email for /sign-up.
    mailer_subjects_confirmation: "Confirm your MioDio account",
    mailer_templates_confirmation_content: confirm,
    // Sign-in and invite emails go out through Resend, from the portal's
    // verified sending domain (Supabase's built-in mail is for testing only).
    ...(RESEND_API_KEY
      ? {
          smtp_host: "smtp.resend.com",
          smtp_port: "465",
          smtp_user: "resend",
          smtp_pass: RESEND_API_KEY,
          smtp_admin_email: "portal@e.miodiollc.com",
          smtp_sender_name: "MioDio",
        }
      : {}),
  }),
});
// Supabase keeps its built-in limit (2 emails an hour for the whole project)
// until it is raised, and only accepts the change once custom email is saved,
// so it goes in its own request after the one above.
if (RESEND_API_KEY) {
  await supa("/config/auth", { method: "PATCH", body: JSON.stringify({ rate_limit_email_sent: 100 }) });
}
// Print the limits that are now in force (numbers only, no secrets).
const auth = (await supa("/config/auth")) as Record<string, unknown>;
console.log("   Limits:", Object.fromEntries(Object.entries(auth).filter(([k]) => k.startsWith("rate_limit_"))));
console.log(`5. Turned on the Supabase sign-in settings${RESEND_API_KEY ? " (emails through Resend)" : ""}.`);

// ---- 6. sample accounts and sample work (only once) ------------------------
if (req.seed_email) {
  // Loaded by file address: Node needs the ".ts" ending, the type checker refuses it.
  const { seedStaging } = (await import(new URL("./seed-staging.ts", import.meta.url).href)) as typeof import("./seed-staging");
  await seedStaging({
    supabaseUrl: `https://${req.supabase_ref}.supabase.co`,
    secretKey,
    sql: (query: string) => supa("/database/query", { method: "POST", body: JSON.stringify({ query }) }),
    seedEmail: req.seed_email,
  });
}
console.log("Done. Redeploy the Vercel project so it picks up the settings.");
