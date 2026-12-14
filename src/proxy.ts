// Runs before every page request.
// 1) Adds the Content Security Policy with a fresh nonce.
// 2) Keeps the Supabase sign-in session fresh (when Supabase is configured).
// 3) Sends people to the right page: signed-out visitors to sign-in, clients
//    away from team pages, and team members through two-factor first.
//    The rules live in src/lib/auth/route-for.ts.
// 4) "View as client": while a superadmin's view-as cookie is set, asks the
//    database whether that session is still live. If it is, the superadmin
//    is shown the client's pages; if not (ended, expired, someone else's),
//    the cookie is removed so nothing keeps sending a dead session id.
// 5) Language: on a device with no "locale" cookie yet, a signed-in person's
//    saved language (user_settings.language, chosen at /account/language)
//    is copied into the cookie, once. src/i18n/request.ts reads the cookie.
// 0) Before all of that: pay.miodiollc.com serves only the proposal and
//    payment pages; anything else asked for there goes to the portal, and a
//    proposal link opened on the portal moves to pay.miodiollc.com.
//    The rules live in src/lib/pay-host.ts.
import { NextResponse, type NextRequest } from "next/server";
import { createServerClient } from "@supabase/ssr";
import { buildCsp } from "@/lib/csp";
import { authCookieOptions } from "@/lib/supabase/cookie-options";
import { routeFor, type AuthState } from "@/lib/auth/route-for";
import { readPortalClaims } from "@/lib/auth/claims";
import { VIEW_AS_COOKIE, viewAsHeaders } from "@/lib/view-as/cookie";
import { isLocale, LOCALE_COOKIE } from "@/i18n/locales";
import { payHostRedirect } from "@/lib/pay-host";

export async function proxy(request: NextRequest) {
  // 0) Which address is this, and does the page belong on it? (No sign-in
  // check is needed for this, so it runs first.)
  const elsewhere = payHostRedirect(
    request.headers.get("host") ?? "", request.nextUrl.pathname, request.nextUrl.search,
    { PAY_URL: process.env.PAY_URL, PORTAL_URL: process.env.PORTAL_URL },
  );
  // 308 keeps the method, so a form posted to the wrong address still arrives.
  if (elsewhere) return NextResponse.redirect(elsewhere, 308);
  // The API only runs this file on pay.miodiollc.com (see config below),
  // and every API call there was redirected above, so this is just a guard.
  if (request.nextUrl.pathname.startsWith("/api/")) return NextResponse.next();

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
    // The view-as session id, when the cookie is set and not past its time.
    const viewAsCookie = request.cookies.get(VIEW_AS_COOKIE)?.value;
    const viewAs = viewAsHeaders(viewAsCookie, Date.now());
    const supabase = createServerClient(supabaseUrl, key, {
      cookieOptions: authCookieOptions,
      global: { headers: viewAs },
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

    // View as client: only a superadmin after two-factor, and only while the
    // database still accepts the session (one small query, made only while
    // the cookie is there).
    if (viewAsCookie) {
      let live = false;
      if (Object.keys(viewAs).length && state.staffRole === "superadmin" && state.aal === "aal2") {
        const { data: rows, error } = await supabase.rpc("view_as_current");
        live = !error && Array.isArray(rows) && rows.length === 1;
      }
      state.viewingAs = live;
      if (!live) {
        // Remove the dead cookie from this request (so the page does not send
        // it on) and from the browser.
        request.cookies.delete(VIEW_AS_COOKIE);
        requestHeaders.set("cookie", request.cookies.toString());
        const next = NextResponse.next({ request: { headers: requestHeaders } });
        response.cookies.getAll().forEach((c) => next.cookies.set(c));
        response.headers.forEach((v, k) => {
          if (["cache-control", "expires", "pragma"].includes(k)) next.headers.set(k, v);
        });
        next.cookies.delete(VIEW_AS_COOKIE);
        response = next;
      }
    }

    // Language: only when this device has no cookie yet, so it costs one
    // small query per device. Team members before two-factor cannot read
    // their settings yet (the database's rule), so they are asked again
    // after it. No saved row: English, remembered so we do not ask again.
    if (state.signedIn && !request.cookies.get(LOCALE_COOKIE)
        && (!state.staffRole || state.aal === "aal2") && typeof data?.claims?.sub === "string") {
      const { data: row, error } = await supabase.from("user_settings")
        .select("language").eq("user_id", data.claims.sub).maybeSingle();
      if (!error) {
        const saved = isLocale(row?.language) ? row.language : "en";
        // Into this request (so this very page is in the right language)...
        request.cookies.set(LOCALE_COOKIE, saved);
        requestHeaders.set("cookie", request.cookies.toString());
        const next = NextResponse.next({ request: { headers: requestHeaders } });
        response.cookies.getAll().forEach((c) => next.cookies.set(c));
        response.headers.forEach((v, k) => {
          if (["cache-control", "expires", "pragma"].includes(k)) next.headers.set(k, v);
        });
        // ...and into the browser for a year.
        next.cookies.set(LOCALE_COOKIE, saved, { path: "/", maxAge: 31_536_000, sameSite: "lax", secure: true });
        response = next;
      }
    }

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
    {
      // The API, only when asked for on pay.miodiollc.com, so it can be sent
      // to the portal (the API does not answer on the pay address). On the
      // portal's own address the API never runs this file, as before.
      source: "/api/:path*",
      has: [{ type: "host", value: "pay\\.miodiollc\\.com" }],
    },
  ],
};
