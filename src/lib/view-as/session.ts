// "Am I viewing as a client right now, and which one?", for pages, the
// banner and server actions. Server only.
import "server-only";
import { cache } from "react";
import { cookies } from "next/headers";
import { io } from "next/cache";
import { createClient } from "@/lib/supabase/server";
import { VIEW_AS_COOKIE, parseViewAsCookie } from "./cookie";

export type ViewAs = {
  sessionId: string;
  orgId: string;
  orgName: string;
  superadminName: string;
  reason: string;
  startedAt: string; // ISO time
  expiresAt: string; // ISO time
};

// Quick check without the database: is the view-as cookie set and still
// within its time? Used to turn a refused write into the friendly "read only
// while viewing" message (the database has already refused it).
export async function hasViewAsCookie(): Promise<boolean> {
  const value = (await cookies()).get(VIEW_AS_COOKIE)?.value;
  if (!value) return false;
  // Reading the clock while rendering needs this "request-time work" mark
  // (Cache Components). Only reached while the cookie is set.
  await io();
  return parseViewAsCookie(value, Date.now()) !== null;
}

// The live session, as the database sees it (public.view_as_current,
// migration 20261208001700), or null. Asked at most once per page load
// (React's cache), and only when the cookie is set.
export const getViewAs = cache(async (): Promise<ViewAs | null> => {
  if (!(await hasViewAsCookie())) return null;
  const supabase = await createClient();
  const { data, error } = await supabase.rpc("view_as_current");
  const row = !error && Array.isArray(data) ? data[0] : null;
  if (!row) return null;
  return {
    sessionId: row.session_id,
    orgId: row.org_id,
    orgName: row.org_name ?? "",
    superadminName: row.superadmin_name,
    reason: row.reason,
    startedAt: row.started_at,
    expiresAt: row.expires_at,
  };
});

// Error key for a write the database refused (code 42501): while viewing as
// a client it is the expected "read only" refusal, otherwise "not allowed".
export async function refusalKey(): Promise<"readOnly" | "notAllowed"> {
  return (await hasViewAsCookie()) ? "readOnly" : "notAllowed";
}
