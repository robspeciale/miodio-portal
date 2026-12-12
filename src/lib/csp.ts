// Builds the Content Security Policy: the browser rule that says which
// scripts, styles and connections a page may use. A fresh random "nonce"
// per request lets our own scripts run and blocks anything injected.
export function buildCsp(nonce: string, isDev: boolean, supabaseUrl = ""): string {
  return [
    "default-src 'self'",
    `script-src 'self' 'nonce-${nonce}' 'strict-dynamic'${isDev ? " 'unsafe-eval'" : ""}`,
    `style-src 'self' 'nonce-${nonce}'`,
    "img-src 'self' blob: data:",
    "font-src 'self'",
    // The phone app's background worker (public/sw.js), from our own site only.
    // Needed because 'strict-dynamic' above makes browsers ignore 'self' for
    // scripts, which would otherwise block registering the worker.
    "worker-src 'self'",
    // The browser may talk only to us and to our Supabase project.
    `connect-src 'self'${supabaseUrl ? ` ${supabaseUrl} ${supabaseUrl.replace("https://", "wss://")}` : ""}`,
    // Cloudflare's bot check (Turnstile) on the sign-up form draws inside a
    // frame from challenges.cloudflare.com. No other site may be framed.
    "frame-src https://challenges.cloudflare.com",
    "object-src 'none'",
    "base-uri 'self'",
    "form-action 'self'",
    "frame-ancestors 'none'",
  ].join("; ");
}
