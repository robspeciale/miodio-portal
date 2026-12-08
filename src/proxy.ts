// Runs before every page request.
// 1) Adds the Content Security Policy with a fresh nonce.
// 2) Keeps the Supabase sign-in session fresh (when Supabase is configured).
// 3) Sends people to the right page: signed-out visitors to sign-in, clients
//    away from team pages, and team members through two-factor first.
//    The rules live in src/lib/auth/route-for.ts.
import { NextResponse, type NextRequest } from "next/server";
import { createServerClient } from "@supabase/ssr";
import { buildCsp } from "@/lib/csp";
import { authCookieOptions } from "@/lib/supabase/cookie-options";
import { routeFor, type AuthState } from "@/lib/auth/route-for";
import { readPortalClaims } from "@/lib/auth/claims";

export async function proxy(request: NextRequest) {
  const nonce = Buffer.from(crypto.randomUUID()).toString("base64");
  const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL ?? "";
  const csp = buildCsp(nonce, process.env.NODE_ENV === "development", supabaseUrl);

  // Next.js reads the nonce from these request headers and stamps it on its own scripts.
  const requestHeaders = new Headers(request.headers);
  requestHeaders.set("x-nonce", nonce);
  requestHeaders.set("Content-Security-Policy", csp);

  let response = NextResponse.next({ request: { headers: requestHeaders } });

  const key = process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY;
  if (supabaseUrl && key) {
    const supabase = createServerClient(supabaseUrl, key, {
      cookieOptions: authCookieOptions,
      cookies: {
        getAll: () => request.cookies.getAll(),
        setAll(list, headers) {
          // Pass refreshed cookies both to the page and back to the browser.
          list.forEach(({ name, value }) => request.cookies.set(name, value));
          response = NextResponse.next({ request: { headers: requestHeaders } });
          list.forEach(({ name, value, options }) => response.cookies.set(name, value, options));
          Object.entries(headers).forEach(([k, v]) => response.headers.set(k, v));
        },
      },
    });
    // Checks the session token and refreshes it if it is about to expire.
    const { data } = await supabase.auth.getClaims();
    // Who this is (team role, two-factor) comes from the signed token itself,
    // so no database call is needed here.
    const state: AuthState = { signedIn: !!data?.claims, ...readPortalClaims(data?.claims) };

    const target = routeFor(request.nextUrl.pathname, state);
    if (target) {
      const redirect = NextResponse.redirect(new URL(target, request.url));
      // Keep any refreshed sign-in cookies on the redirect too.
      response.cookies.getAll().forEach((c) => redirect.cookies.set(c));
      // ...and the "do not cache" headers Supabase asks for when cookies change.
      for (const h of ["cache-control", "expires", "pragma"]) {
        const v = response.headers.get(h);
        if (v) redirect.headers.set(h, v);
      }
      redirect.headers.set("Content-Security-Policy", csp);
      return redirect;
    }
  }

  response.headers.set("Content-Security-Policy", csp);
  return response;
}

export const config = {
  matcher: [
    {
      // Every page except static files and images.
      source: "/((?!api|_next/static|_next/image|favicon.ico|.*\\.(?:svg|png|jpg|jpeg|webp|woff2)$).*)",
      missing: [
        { type: "header", key: "next-router-prefetch" },
        { type: "header", key: "purpose", value: "prefetch" },
      ],
    },
  ],
};
