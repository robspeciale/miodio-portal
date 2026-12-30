// Google Calendar, through its web API directly with fetch (no extra package).
//
// Connecting (OAuth, https://developers.google.com/identity/protocols/oauth2/web-server):
//   1. connectUrl()  sends the team member to Google, where they say yes.
//   2. exchange()    swaps the one-time code Google sends back for a
//                    "refresh token": the long-lived key to their calendar.
//   3. forHost()     uses that key to get short-lived access and to read,
//                    add, move and remove events.
// We ask for one right only, calendar.events.owned: the events on calendars
// the person owns. Only team members are ever asked, never clients.
//
// Events (https://developers.google.com/workspace/calendar/api/v3/reference/events):
//   * we choose the event's id (the booking's uid), so sending the same
//     booking twice can never make two events: the second try answers 409;
//   * conferenceData.createRequest makes the Google Meet link;
//   * sendUpdates=all has Google email the invitation, the new time or the
//     cancellation to the visitor.
//
// Settings: GOOGLE_CALENDAR_CLIENT_ID and GOOGLE_CALENDAR_CLIENT_SECRET.
import "server-only";
import { TEAM_ZONE, momentOf, type Span } from "./rules";

const AUTH_URL = "https://accounts.google.com/o/oauth2/v2/auth";
const TOKEN_URL = "https://oauth2.googleapis.com/token";
const EVENTS_URL = "https://www.googleapis.com/calendar/v3/calendars/primary/events";
export const EVENTS_SCOPE = "https://www.googleapis.com/auth/calendar.events.owned";

// Google said no. "revoked": the key no longer works, connect again.
// status 0: no answer at all.
export class GoogleError extends Error {
  constructor(public readonly status: number, public readonly revoked = false) {
    super(revoked ? "Google access ended" : `Google answered ${status}`);
  }
}

// One event, as the portal needs it.
export type GoogleEvent = {
  id: string;
  title: string;
  span: Span;          // start and end, in milliseconds
  allDay: boolean;
  gone: boolean;       // deleted in Google Calendar
  blocks: boolean;     // "Busy" there, and not declined by the calendar's owner
  declined: boolean;   // the visitor answered "No" to the invitation
  meetUrl: string | null;
};
// What the portal puts on the calendar for a call.
export type CallEvent = { uid: string; title: string; description: string; starts: string; ends: string; email: string; name: string;
  location?: string; // an onsite session: no video link then
};

export type HostCalendar = {
  list(from: number, to: number): Promise<GoogleEvent[]>; // deleted ones too, marked "gone"
  get(id: string): Promise<GoogleEvent | null>;           // null: no such event any more
  put(call: CallEvent): Promise<GoogleEvent>;             // adds it, or moves it when it is already there
  remove(uid: string): Promise<void>;
};
export type Google = {
  connectUrl(input: { redirectUri: string; state: string; challenge: string }): string;
  exchange(input: { code: string; redirectUri: string; verifier: string }): Promise<{ refreshToken: string; email: string }>;
  forHost(refreshToken: string): HostCalendar;
  revoke(refreshToken: string): Promise<void>;
};

type Json = Record<string, unknown>;
const isObject = (v: unknown): v is Json => typeof v === "object" && v !== null && !Array.isArray(v);

// Google's event as ours. Null when it has no usable times (a deleted event
// can come back as an id only: then the caller sees gone with a zero span).
function readEvent(e: unknown): GoogleEvent | null {
  if (!isObject(e) || typeof e.id !== "string") return null;
  const time = (v: unknown) => {
    if (!isObject(v)) return NaN;
    // An all-day event has a date only: midnight to midnight in New York.
    return typeof v.dateTime === "string" ? Date.parse(v.dateTime) : typeof v.date === "string" ? momentOf(v.date, 0) : NaN;
  };
  const gone = e.status === "cancelled";
  const span: Span = [time(e.start), time(e.end)];
  if (span.some(Number.isNaN)) {
    if (!gone) return null;
    span.fill(0);
  }
  const guests = (Array.isArray(e.attendees) ? e.attendees : []).filter(isObject);
  const meet = typeof e.hangoutLink === "string" && e.hangoutLink.startsWith("https://meet.google.com/") ? e.hangoutLink : null;
  return {
    id: e.id, span, gone,
    title: typeof e.summary === "string" ? e.summary : "",
    allDay: isObject(e.start) && typeof e.start.date === "string",
    blocks: !gone && e.transparency !== "transparent" && !guests.some((g) => g.self === true && g.responseStatus === "declined"),
    declined: guests.some((g) => g.self !== true && g.responseStatus === "declined"),
    meetUrl: meet,
  };
}

// The email inside Google's id_token. The token came straight from Google
// over a secure line, so its signature does not have to be checked again.
function emailOf(idToken: unknown): string {
  try {
    const body: unknown = JSON.parse(Buffer.from(String(idToken).split(".")[1], "base64url").toString("utf8"));
    return isObject(body) && typeof body.email === "string" ? body.email : "";
  } catch {
    return "";
  }
}

export function googleSettings(env: Record<string, string | undefined> = process.env) {
  const id = env.GOOGLE_CALENDAR_CLIENT_ID;
  const secret = env.GOOGLE_CALENDAR_CLIENT_SECRET;
  return id && secret ? { id, secret } : null;
}

// Access lasts about an hour. This server copy keeps it that long, so each
// page view does not ask Google for a new one first.
const access = new Map<string, { token: string; until: number }>();

export function googleCalendar(fetchFn: typeof fetch = fetch, settings = googleSettings()): Google {
  async function token(form: Record<string, string>): Promise<Json> {
    if (!settings) throw new GoogleError(0);
    let res: Response;
    try {
      res = await fetchFn(TOKEN_URL, {
        method: "POST", signal: AbortSignal.timeout(6000), cache: "no-store",
        body: new URLSearchParams({ client_id: settings.id, client_secret: settings.secret, ...form }),
      });
    } catch {
      throw new GoogleError(0);
    }
    const body: unknown = await res.json().catch(() => null);
    if (!res.ok || !isObject(body)) throw new GoogleError(res.status, isObject(body) && body.error === "invalid_grant");
    return body;
  }

  return {
    connectUrl({ redirectUri, state, challenge }) {
      return `${AUTH_URL}?${new URLSearchParams({
        client_id: settings?.id ?? "", redirect_uri: redirectUri, response_type: "code",
        scope: `openid email ${EVENTS_SCOPE}`,
        access_type: "offline", prompt: "consent", // both are needed to always get a refresh token
        state, code_challenge: challenge, code_challenge_method: "S256",
      })}`;
    },

    async exchange({ code, redirectUri, verifier }) {
      const body = await token({ grant_type: "authorization_code", code, redirect_uri: redirectUri, code_verifier: verifier });
      const email = emailOf(body.id_token);
      // The person can untick the calendar box on Google's screen: then this is no use.
      const granted = typeof body.scope === "string" && body.scope.split(" ").includes(EVENTS_SCOPE);
      if (typeof body.refresh_token !== "string" || !email || !granted) throw new GoogleError(403);
      return { refreshToken: body.refresh_token, email };
    },

    async revoke(refreshToken) {
      access.delete(refreshToken);
      await fetchFn("https://oauth2.googleapis.com/revoke", {
        method: "POST", body: new URLSearchParams({ token: refreshToken }), signal: AbortSignal.timeout(6000),
      });
    },

    forHost(refreshToken) {
      // One call to the events API. Answers the JSON, or throws GoogleError.
      async function call(method: string, path: string, query: Record<string, string>, body?: object): Promise<Json> {
        let mine = access.get(refreshToken);
        if (!mine || mine.until < Date.now()) {
          const t = await token({ grant_type: "refresh_token", refresh_token: refreshToken });
          mine = { token: String(t.access_token), until: Date.now() + (Number(t.expires_in) || 3600) * 1000 - 300_000 };
          access.set(refreshToken, mine);
        }
        let res: Response;
        try {
          res = await fetchFn(`${EVENTS_URL}${path}?${new URLSearchParams(query)}`, {
            method, cache: "no-store", signal: AbortSignal.timeout(8000),
            headers: { Authorization: `Bearer ${mine.token}`, ...(body ? { "Content-Type": "application/json" } : {}) },
            ...(body ? { body: JSON.stringify(body) } : {}),
          });
        } catch {
          throw new GoogleError(0);
        }
        if (res.status === 401) access.delete(refreshToken); // the next try asks for fresh access
        if (!res.ok) throw new GoogleError(res.status);
        const answer: unknown = res.status === 204 ? {} : await res.json().catch(() => ({}));
        return isObject(answer) ? answer : {};
      }
      const one = (answer: Json): GoogleEvent => {
        const event = readEvent(answer);
        if (!event) throw new GoogleError(502);
        return event;
      };

      return {
        async list(from, to) {
          const events: GoogleEvent[] = [];
          let pageToken = "";
          // singleEvents: a repeating event comes back as each of its days.
          for (let page = 0; page < 10; page++) {
            const answer = await call("GET", "", {
              timeMin: new Date(from).toISOString(), timeMax: new Date(to).toISOString(), timeZone: TEAM_ZONE,
              singleEvents: "true", showDeleted: "true", maxResults: "2500", ...(pageToken ? { pageToken } : {}),
            });
            for (const item of Array.isArray(answer.items) ? answer.items : []) {
              const event = readEvent(item);
              if (event) events.push(event);
            }
            if (typeof answer.nextPageToken !== "string") return events;
            pageToken = answer.nextPageToken;
          }
          // Never guess "free" from half a list.
          throw new GoogleError(502);
        },

        async get(id) {
          try {
            return one(await call("GET", `/${id}`, {}));
          } catch (error) {
            if (error instanceof GoogleError && (error.status === 404 || error.status === 410)) return null;
            throw error;
          }
        },

        async put(c) {
          const when = { start: { dateTime: c.starts, timeZone: TEAM_ZONE }, end: { dateTime: c.ends, timeZone: TEAM_ZONE } };
          const query = { sendUpdates: "all", conferenceDataVersion: "1" };
          const event = {
            id: c.uid, summary: c.title, description: c.description, ...when,
            attendees: [{ email: c.email, displayName: c.name }],
            ...(c.location ? { location: c.location } : {}),
          };
          const meet = c.location ? {} : { conferenceData: { createRequest: { requestId: c.uid, conferenceSolutionKey: { type: "hangoutsMeet" } } } };
          try {
            return one(await call("POST", "", query, { ...event, ...meet }).catch((error) => {
              // Refused (400): once more without the video link, so a calendar
              // that can't make one still gets the call.
              if (error instanceof GoogleError && error.status === 400) return call("POST", "", query, event);
              throw error;
            }));
          } catch (error) {
            // Already there: this is a move. "confirmed" also brings back a deleted one.
            if (error instanceof GoogleError && error.status === 409) return one(await call("PATCH", `/${c.uid}`, query, { ...when, status: "confirmed" }));
            throw error;
          }
        },

        async remove(uid) {
          try {
            await call("DELETE", `/${uid}`, { sendUpdates: "all" });
          } catch (error) {
            // Never added, or already deleted: that is what we wanted.
            if (!(error instanceof GoogleError && (error.status === 404 || error.status === 410))) throw error;
          }
        },
      };
    },
  };
}
