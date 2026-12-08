// Server-side helpers for "who is signed in", used by pages and server actions.
import "server-only";
import { redirect } from "next/navigation";
import { io } from "next/cache";
import { createClient } from "@/lib/supabase/server";
import { readPortalClaims } from "./claims";
import { routeFor, type AuthState } from "./route-for";

// Reads and checks the sign-in token (Supabase verifies its signature).
export async function getAuth() {
  // Supabase checks token times against the clock. With Cache Components on,
  // reading the clock while rendering needs this "real request work follows" mark.
  await io();
  const supabase = await createClient();
  const { data } = await supabase.auth.getClaims();
  const claims = data?.claims ?? null;
  const state: AuthState = { signedIn: !!claims, ...readPortalClaims(claims) };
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
