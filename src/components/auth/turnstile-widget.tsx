"use client";
// Cloudflare Turnstile: the quick "are you a person?" check on the sign-up form.
//
// How it works, in short:
//   1. We load Cloudflare's script (api.js) once, in "explicit" mode, so the
//      widget only appears where this component asks for it.
//   2. turnstile.render() draws the check inside our <div>. Most people never
//      click anything: Cloudflare decides in the background and hands the
//      browser a one-time token.
//   3. Turnstile puts that token in a hidden form field named
//      "cf-turnstile-response", so it is sent with the form automatically.
//   4. Our server action asks Cloudflare whether the token is genuine
//      (verifyTurnstile in src/lib/capture/turnstile.ts).
//
// Docs: https://developers.cloudflare.com/turnstile/get-started/client-side-rendering/
//
// The site key is public (it is meant to be in the page). Without
// NEXT_PUBLIC_TURNSTILE_SITE_KEY we use Cloudflare's "always passes" test key.
// That only works with the matching test secret, so a real secret key on the
// server can never be fooled by it.
//
// Security policy: our CSP uses 'strict-dynamic', which lets a script that
// our own (trusted) code adds to the page run. frame-src in src/lib/csp.ts
// allows Cloudflare's frame.
import { useEffect, useRef } from "react";

// Cloudflare's published test site key: always passes, shows a visible widget.
// https://developers.cloudflare.com/turnstile/troubleshooting/testing/
const TEST_SITE_KEY = "1x00000000000000000000AA";
const SITE_KEY = process.env.NEXT_PUBLIC_TURNSTILE_SITE_KEY || TEST_SITE_KEY;
const SCRIPT_URL = "https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit";

// The small part of Cloudflare's browser API that we use.
type TurnstileApi = {
  render: (el: HTMLElement, options: Record<string, unknown>) => string;
  reset: (widgetId: string) => void;
  remove: (widgetId: string) => void;
};
declare global {
  interface Window {
    turnstile?: TurnstileApi;
  }
}

// Load Cloudflare's script once per page, however many times we ask.
let loading: Promise<TurnstileApi> | null = null;
function loadTurnstile(): Promise<TurnstileApi> {
  if (window.turnstile) return Promise.resolve(window.turnstile);
  if (!loading) {
    loading = new Promise((resolve, reject) => {
      const script = document.createElement("script");
      script.src = SCRIPT_URL;
      script.async = true;
      script.onload = () => (window.turnstile ? resolve(window.turnstile) : reject(new Error("no turnstile")));
      script.onerror = () => {
        loading = null; // let a later visit try again
        reject(new Error("turnstile script failed"));
      };
      document.head.appendChild(script);
    });
  }
  return loading;
}

type Props = {
  // Called with true once a token is ready, false when it expires or fails.
  // Pass a state setter (it never changes, so the widget is drawn once).
  onReady: (ready: boolean) => void;
  // Called with true when the check cannot load at all (blocked script, no
  // network). Also a state setter.
  onFailed: (failed: boolean) => void;
  // The form's last result. Each time it changes the token has been used, so
  // the widget fetches a fresh one (tokens work only once).
  resetOn: unknown;
};

export function TurnstileWidget({ onReady, onFailed, resetOn }: Props) {
  const box = useRef<HTMLDivElement>(null); // where Cloudflare draws the check
  const widgetId = useRef<string | null>(null);
  const firstResult = useRef(resetOn); // the form's starting state: no reset yet

  // Draw the widget once, and remove it when the form goes away.
  useEffect(() => {
    let cancelled = false;
    loadTurnstile()
      .then((api) => {
        if (cancelled || !box.current) return;
        // Match the portal's light or dark look.
        const theme = document.documentElement.dataset.theme === "light" ? "light" : "dark";
        widgetId.current = api.render(box.current, {
          sitekey: SITE_KEY,
          theme,
          size: "flexible", // fills the form's width
          action: "signup", // shows up in Cloudflare's analytics
          callback: () => onReady(true),
          "expired-callback": () => onReady(false),
          "error-callback": () => {
            onReady(false);
            onFailed(true);
          },
        });
      })
      .catch(() => {
        if (!cancelled) onFailed(true);
      });
    return () => {
      cancelled = true;
      if (widgetId.current && window.turnstile) window.turnstile.remove(widgetId.current);
      widgetId.current = null;
    };
  }, [onReady, onFailed]);

  // A new form result means the last token was used: ask Cloudflare for another.
  useEffect(() => {
    if (resetOn === firstResult.current || !widgetId.current || !window.turnstile) return;
    onReady(false);
    window.turnstile.reset(widgetId.current);
  }, [resetOn, onReady]);

  // min-h keeps the form from jumping while the widget loads (it is 65px tall).
  return <div ref={box} className="min-h-[65px]" />;
}
