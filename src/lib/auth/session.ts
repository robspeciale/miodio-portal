// Server-side helpers for "who is signed in", used by pages and server actions.
import "server-only";
import { redirect } from "next/navigation";
import { io } from "next/cache";
import { cookies } from "next/headers";
import { createClient } from "@/lib/supabase/server";
import { readPortalClaims } from "./claims";
import { routeFor, type AuthState } from "./route-for";
import { VIEW_AS_COOKIE, parseViewAsCookie } from "@/lib/view-as/cookie";

// Reads and checks the sign-in token (Supabase verifies its signature).
export async function getAuth() {
  // Supabase checks token times against the clock. With Cache Components on,
  // reading the clock while rendering needs this "real request work follows" mark.
  await io();
  const supabase = await createClient();
  const { data } = await supabase.auth.getClaims();
  const claims = data?.claims ?? null;
  const state: AuthState = { signedIn: !!claims, ...readPortalClaims(claims) };
  // Viewing as a client: a superadmin, after two-factor, with a view-as
  // cookie whose time has not run out. src/proxy.ts has already asked the
  // database whether the session is live and removed the cookie if not; the
  // database checks the session again on every query in any case.
  state.viewingAs =
    state.staffRole === "superadmin" && state.aal === "aal2" &&
    parseViewAsCookie((await cookies()).get(VIEW_AS_COOKIE)?.value, Date.now()) !== null;
  return { supabase, claims, state, email: (claims?.email as string | undefined) ?? "" };
}

// Every protected page calls this first. It applies the same rules as
// src/proxy.ts, so a page is safe even if the proxy was skipped (for example
// on a prefetch request, which the proxy does not see).
export async function guardPage(path: string) {
  const auth = await getAuth();
  const target = routeFor(path, auth.state);
  if (target) redirect(target);
  return auth;
}
