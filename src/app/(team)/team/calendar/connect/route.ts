// GET /team/calendar/connect: sends a team member to Google to connect their
// Google Calendar. Two random values protect the trip, kept in a cookie only
// this browser has for 10 minutes:
//   * state: Google hands it back, so we know the answer belongs to a trip
//     this browser started (nobody can slip in their own calendar);
//   * verifier (PKCE): only we can swap Google's one-time code for the key.
import { createHash, randomBytes } from "node:crypto";
import { NextResponse, type NextRequest } from "next/server";
import { googleCalendar, googleSettings } from "@/lib/calendar/google";
import { teamMember } from "@/lib/calendar/member";
import { CONNECT_COOKIE } from "../cookie";

export async function GET(request: NextRequest) {
  const { origin } = request.nextUrl;
  if (!(await teamMember())) return NextResponse.redirect(new URL("/team", origin));
  if (!googleSettings()) return NextResponse.redirect(new URL("/team/calendar", origin));
  const state = randomBytes(24).toString("base64url");
  const verifier = randomBytes(48).toString("base64url");
  const response = NextResponse.redirect(googleCalendar().connectUrl({
    redirectUri: `${origin}/team/calendar/connected`, state, challenge: createHash("sha256").update(verifier).digest("base64url"),
  }));
  response.cookies.set(CONNECT_COOKIE, `${state}.${verifier}`, {
    httpOnly: true, secure: origin.startsWith("https:"), sameSite: "lax", path: "/team/calendar", maxAge: 600,
  });
  return response;
}
