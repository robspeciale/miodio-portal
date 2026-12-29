// Everything Team > Calendar shows for one week.
import "server-only";
import { getAuth } from "../auth/session";
import { can } from "../auth/permissions";
import type { Brief } from "../intake/brief";
import { portalAccess, type PortalAccess } from "../invitations/access";
import { googleSettings } from "./google";
import { realCalendar } from "./real";
import { addDays, inTeamZone, momentOf, mondayOf, type Busy, type CalendarRules, type Span } from "./rules";
import { busyOf } from "./service";

export type WeekCall = {
  id: string; starts: string; ends: string; name: string; email: string;
  company: string | null; leadId: string | null; hostName: string | null; meetUrl: string | null;
  kind: string;        // plan_review, clarity_remote, ...
  movable: boolean;    // booked on our own calendar, so it can be moved and cancelled here
  declined: boolean;   // the visitor said "No" to the invitation
  waiting: boolean;    // Google Calendar has not heard about the last change yet
  pains: string[]; offers: string[];
  portal: PortalAccess | null; // can they sign in? null: not this person's to see
};
export type WeekEvent = { id: string; title: string | null; host: string; span: Span; allDay: boolean };
export type Person = { id: string; name: string; googleEmail: string; takesCalls: boolean; working: boolean };
export type Week = {
  monday: string; today: string; now: number;
  calls: WeekCall[];
  events: WeekEvent[];  // what else is in the connected Google Calendars
  hosts: Busy[];        // for "times visitors can book this week"
  people: Person[];
  rules: CalendarRules;
  me: string; canManage: boolean; setUp: boolean;
};

type Row = {
  id: string; cal_booking_uid: string; cal_event_type_id: string; org_id: string | null; host_name: string | null; booking_type: string;
  starts_at: string; ends_at: string; attendee_name: string | null; attendee_email: string | null; meet_url: string | null; google_synced_at: string | null;
};

export async function loadWeek(wanted: unknown): Promise<Week> {
  const { supabase, claims } = await getAuth();
  const me = claims!.sub as string;
  const now = Date.now();
  const today = inTeamZone(now).day;
  const day = typeof wanted === "string" && /^20\d\d-\d\d-\d\d$/.test(wanted) && !Number.isNaN(Date.parse(wanted)) ? wanted : today;
  const monday = mondayOf(day);
  const from = momentOf(monday, 0);
  const to = momentOf(addDays(monday, 7), 0);

  // Google first: changes made there are saved here before we read our calls.
  const [seen, canManage] = await Promise.all([realCalendar().look(from, to), can("settings.manage")]);

  // The calls this person may see (the database decides), from every source.
  const { data, error } = await supabase.from("bookings")
    .select("id, cal_booking_uid, cal_event_type_id, org_id, host_name, booking_type, starts_at, ends_at, attendee_name, attendee_email, meet_url, google_synced_at")
    .in("status", ["held", "confirmed"]).gte("starts_at", new Date(from).toISOString()).lt("starts_at", new Date(to).toISOString()).order("starts_at");
  if (error) throw new Error(`calendar week: ${error.code}`);
  const rows = data as Row[];
  const orgs = [...new Set(rows.flatMap((r) => r.org_id ?? []))];
  const [names, briefs] = orgs.length ? await Promise.all([
    supabase.from("organizations").select("id, name").in("id", orgs),
    supabase.from("lead_briefs").select("org_id, brief").in("org_id", orgs).order("version", { ascending: false }),
  ]) : [{ data: [] }, { data: [] }];
  const nameOf = new Map(((names.data ?? []) as { id: string; name: string }[]).map((o) => [o.id, o.name]));
  // Only for companies this person may open: they are the ones who may invite.
  const access = await portalAccess([...nameOf.keys()]);
  const briefOf = (org: string | null) => ((briefs.data ?? []) as { org_id: string; brief: Brief }[]).find((b) => b.org_id === org)?.brief;

  const visible = new Set(rows.map((r) => r.cal_booking_uid));
  const inGoogle = new Map(seen.hosts.flatMap((h) => h.events.map((e) => [e.id, e] as const)));
  return {
    monday, today, now,
    calls: rows.map((r) => {
      const brief = briefOf(r.org_id);
      return {
        id: r.id, starts: new Date(r.starts_at).toISOString(), ends: new Date(r.ends_at).toISOString(),
        name: r.attendee_name ?? r.attendee_email ?? "", email: r.attendee_email ?? "",
        company: (r.org_id && nameOf.get(r.org_id)) || null, leadId: r.org_id, hostName: r.host_name, meetUrl: r.meet_url,
        kind: r.booking_type, movable: r.cal_event_type_id === "portal" && Date.parse(r.starts_at) > now,
        declined: inGoogle.get(r.cal_booking_uid)?.declined ?? false,
        waiting: r.cal_event_type_id === "portal" && !r.google_synced_at,
        pains: (brief?.pain_points ?? []).slice(0, 4), offers: (brief?.recommended ?? []).map((o) => o.name).slice(0, 5),
        portal: (r.org_id && access.get(r.org_id)) || null,
      };
    }),
    // Titles only for the calendar's owner: for everyone else it says "Busy".
    events: seen.hosts.flatMap((h) => h.events.filter((e) => e.blocks && !visible.has(e.id)).map((e) => ({
      id: `${h.person.userId}/${e.id}`, title: h.person.userId === me ? e.title : null, host: h.person.name, span: e.span, allDay: e.allDay,
    }))),
    hosts: seen.hosts.filter((h) => h.person.takesCalls).map((h) => busyOf(h, seen.calls)),
    people: seen.people.map((p) => ({
      id: p.userId, name: p.name, googleEmail: p.userId === me ? p.googleEmail : "", takesCalls: p.takesCalls,
      working: seen.hosts.some((h) => h.person.userId === p.userId),
    })),
    rules: seen.rules, me, canManage, setUp: googleSettings() !== null,
  };
}
