// May people add a security key as their second step?
// Off unless SECURITY_KEYS=on. Hosted Supabase answers "Enabling of MFA with
// WebAuthn not currently supported" (seen December 2026), so the option stays
// hidden on the test site and the live site. Supabase on your own computer does
// support it, and the browser tests turn it on. Once hosted Supabase allows it:
// turn on mfa_web_authn_enroll_enabled and mfa_web_authn_verify_enabled in
// scripts/setup-staging.ts and set SECURITY_KEYS=on in Vercel.
// (Passkeys, a way to sign in, are something else and work everywhere.)
// Server only: the browser never sees this setting.
import "server-only";

export const securityKeysOn = () => process.env.SECURITY_KEYS === "on";
