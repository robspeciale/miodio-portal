// The checks every public capture route runs, in one place.
//
// The marketing site (miodiollc.com) calls these routes from the visitor's
// browser. Nobody is signed in, so each request passes these gates in order
// before anything is written:
//   1. Origin:   a browser on another site gets 403 (see cors.ts).
//   2. Format:   JSON only (415), at most maxBytes (413).
//   3. Rate:     too many requests from this IP get 429 (see rate-limit.ts).
//   4. Input:    strict checks (see validate.ts); anything off gets 400.
//   5. Turnstile: Cloudflare must vouch for the visitor (403).
// Then the route's own work runs with the server-only admin client.
//
// Answers are small and generic, so they reveal nothing about our data:
//   200 { "ok": true }
//   4xx/5xx { "ok": false, "error": "<one of the codes below>" }
import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import { createAdminClient } from "@/lib/supabase/admin";
import { clientIpFrom } from "@/lib/supabase/client-ip";
import { checkOrigin, corsHeaders } from "./cors";
import { underLimit, type Bucket } from "./rate-limit";
import { verifyTurnstile } from "./turnstile";
import { visitorFrom } from "../intake/visitor";

export type ErrorCode =
  | "forbidden_origin"
  | "unsupported_media_type"
  | "payload_too_large"
  | "invalid_request"
  | "rate_limited"
  | "verification_failed"
  | "not_found" // /api/capture/plan and /api/intake/chat: no such chat or plan
  | "unauthorized" // only /api/intake/chat: no valid (anonymous) sign-in token
  | "server_error";

export type CaptureContext = {
  db: SupabaseClient; // the admin (secret key) client
  ip: string | null; // the visitor's IP as Vercel saw it
  portalOrigin: string; // this portal's own address, for links in emails
  userId: string | null; // whose sign-in token came along (only looked up with signedIn: true)
};

// A JSON answer with the CORS headers the calling site needs to read it.
export function reply(request: Request, status: number, body: object): Response {
  return Response.json(body, { status, headers: corsHeaders(request.headers.get("origin")) });
}
export const fail = (request: Request, status: number, error: ErrorCode) => reply(request, status, { ok: false, error });

// The browser's "may I?" question before a cross-site POST (CORS preflight).
export function preflight(request: Request): Response {
  const allowed = checkOrigin(request.headers.get("origin")) === "allowed";
  return new Response(null, { status: allowed ? 204 : 403, headers: corsHeaders(request.headers.get("origin")) });
}

// Reads the body as text, stopping as soon as it passes maxBytes (so a huge
// upload cannot fill the server's memory). Null means "too big".
export async function readCapped(request: Request, maxBytes: number): Promise<string | null> {
  const declared = Number(request.headers.get("content-length") ?? "0");
  if (declared > maxBytes) return null;
  if (!request.body) return "";
  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > maxBytes) {
      await reader.cancel();
      return null;
    }
    chunks.push(value);
  }
  return Buffer.concat(chunks).toString("utf8");
}

// Runs the gates above, then the route's own work.
// parse: the route's strict input check (returns null to refuse).
// signedIn: also ask whose sign-in token came along, at the same time as the
//           Turnstile check, so the visitor waits for one answer, not two.
// work: does the writing; returns nothing for a plain { ok: true }, or its own Response.
export async function handlePublicPost<T extends { turnstileToken: string }>(
  request: Request,
  options: { route: string; bucket: Bucket; maxBytes: number; parse: (body: unknown) => T | null; signedIn?: true },
  work: (input: T, ctx: CaptureContext) => Promise<Response | void>,
): Promise<Response> {
  if (checkOrigin(request.headers.get("origin")) === "forbidden") return fail(request, 403, "forbidden_origin");
  const type = request.headers.get("content-type") ?? "";
  if (!/^application\/json\s*(;|$)/i.test(type)) return fail(request, 415, "unsupported_media_type");

  try {
    const raw = await readCapped(request, options.maxBytes);
    if (raw === null) return fail(request, 413, "payload_too_large");

    const db = createAdminClient();
    const ip = clientIpFrom(request.headers);
    if (!(await underLimit(db, options.bucket, ip))) return fail(request, 429, "rate_limited");

    let body: unknown;
    try {
      body = JSON.parse(raw);
    } catch {
      return fail(request, 400, "invalid_request");
    }
    const input = options.parse(body);
    if (!input) return fail(request, 400, "invalid_request");

    const [person, userId] = await Promise.all([
      verifyTurnstile(input.turnstileToken, ip),
      options.signedIn ? visitorFrom(db, request.headers.get("authorization")) : null,
    ]);
    if (!person) return fail(request, 403, "verification_failed");

    const portalOrigin = new URL(request.url).origin;
    return (await work(input, { db, ip, portalOrigin, userId })) ?? reply(request, 200, { ok: true });
  } catch (error) {
    // Log which route failed and the error's code only: never the visitor's
    // data, which a database error message can contain.
    console.error(`capture route ${options.route} failed`, (error as { code?: string })?.code ?? "unknown");
    return fail(request, 500, "server_error");
  }
}
