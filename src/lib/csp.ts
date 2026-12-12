// Builds the Content Security Policy: the browser rule that says which
// scripts, styles and connections a page may use. A fresh random "nonce"
// per request lets our own scripts run and blocks anything injected.
export function buildCsp(nonce: string, isDev: boolean, supabaseUrl = ""): string {
  return [
    "default-src 'self'",
    // js.stripe.com: Stripe's Payment Element on the Billing pages. Modern
    // browsers follow 'strict-dynamic' (our nonce'd code loads Stripe.js);
    // the host is listed for browsers that do not support it.
    `script-src 'self' 'nonce-${nonce}' 'strict-dynamic'${isDev ? " 'unsafe-eval'" : ""} https://js.stripe.com`,
    `style-src 'self' 'nonce-${nonce}'`,
    "img-src 'self' blob: data: https://*.stripe.com",
    "font-src 'self'",
    // The phone app's background worker (public/sw.js), from our own site only.
    // Needed because 'strict-dynamic' above makes browsers ignore 'self' for
    // scripts, which would otherwise block registering the worker.
    "worker-src 'self'",
    // The browser may talk only to us, to our Supabase project, and to
    // Stripe's API (the Payment Element sends card and bank details straight
    // to Stripe; our servers never see them).
    `connect-src 'self'${supabaseUrl ? ` ${supabaseUrl} ${supabaseUrl.replace("https://", "wss://")}` : ""} https://api.stripe.com`,
    // Frames allowed: Stripe's card and bank fields and its 3-D Secure and
    // bank-login windows, and Cloudflare's bot check (Turnstile) on the
    // sign-up form. No other site may be framed.
    "frame-src https://js.stripe.com https://hooks.stripe.com https://challenges.cloudflare.com",
    "object-src 'none'",
    "base-uri 'self'",
    "form-action 'self'",
    "frame-ancestors 'none'",
  ].join("; ");
}
