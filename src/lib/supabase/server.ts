// Supabase client for server code (pages, server actions, route handlers).
// It uses the publishable key, so the database's row-level security still applies.
import "server-only";
import { createServerClient } from "@supabase/ssr";
import { cookies } from "next/headers";
import { io } from "next/cache";
import { authCookieOptions } from "./cookie-options";
import { VIEW_AS_COOKIE, viewAsHeaders } from "../view-as/cookie";

// viewAs (default true): while a superadmin is viewing the portal as a
// client (the view-as cookie is set and its 30 minutes have not run out),
// every database call carries the "x-view-as" header, so the database shows
// that client's view and refuses every change (src/lib/view-as/cookie.ts).
// Pass { viewAs: false } only where the superadmin must act as themselves,
// such as starting or ending a view-as session.
export async function createClient({ viewAs = true }: { viewAs?: boolean } = {}) {
  const cookieStore = await cookies();
  const viewAsValue = viewAs ? cookieStore.get(VIEW_AS_COOKIE)?.value : undefined;
  // Reading the clock while rendering needs this "request-time work" mark
  // (Cache Components). Only reached while the cookie is set.
  if (viewAsValue) await io();
  const extraHeaders = viewAsValue ? viewAsHeaders(viewAsValue, Date.now()) : {};
  return createServerClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL!,
    process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY!,
    {
      cookieOptions: authCookieOptions,
      global: { headers: extraHeaders },
      cookies: {
        getAll: () => cookieStore.getAll(),
        setAll(list) {
          try {
            list.forEach(({ name, value, options }) => cookieStore.set(name, value, options));
          } catch {
            // Pages cannot write cookies. That is fine: src/proxy.ts refreshes the session.
          }
        },
      },
    },
  );
}
