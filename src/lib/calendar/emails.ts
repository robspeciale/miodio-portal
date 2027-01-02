// The emails the booking calendar sends itself. (The invitation, a new time
// and a cancellation are emailed by Google Calendar.)
import "server-only";
import { brandedEmail } from "../email/templates/brand";
import { portalUrl } from "../email/templates/layout";
import type { Email } from "../email/resend";
import { timeWords } from "./words";
import { isSession, SESSION_MOVE_HOURS } from "./rules";
import type { Call, Connection } from "./store";

// "Your call is coming up": the day before, and again about an hour before.
export function reminderEmail(call: Call, which: "day" | "hour"): Email {
  const when = timeWords(call.starts, call.timeZone);
  const manage = portalUrl(`/book/${call.uid}`);
  const session = isSession(call.kind);
  const what = session ? "Strategy Session" : "Clarity Call";
  const { html, text } = brandedEmail({
    preview: `Your ${what} is ${when}.`,
    eyebrow: session ? "Strategy Session" : "Clarity Call",
    heading: session ? "Your Strategy Session is coming up" : "Your call is coming up",
    greeting: `Hi ${call.name.trim().split(/\s+/)[0]},`,
    paragraphs: [session
      ? "We'll work through your business with you and fine-tune your plan to exactly what you need. If you can, have the people who do the daily work close by."
      : "Someone on our team will go over your plan with you and answer your questions. No prep needed."],
    summary: [{ label: "When", value: when, strong: true }, { label: "Where", value: call.address ?? (call.meetUrl ? "Google Meet" : "See your invitation") }],
    button: call.meetUrl ? { label: "Join the video call", url: call.meetUrl } : { label: session ? "See your session" : "See your call", url: manage },
    notes: [session
      ? `You can move your session once, up to ${SESSION_MOVE_HOURS} hours before it starts: ${manage}. Questions? Write to sales@miodiollc.com.`
      : `Need another time, or can't make it? Change or cancel here: ${manage}`],
  });
  return {
    to: call.email, subject: `Reminder: your MioDio ${session ? what : "call"} is ${when}`, html, text,
    // The time is in the key, so a call that moved gets fresh reminders.
    idempotencyKey: `call-reminder/${call.uid}/${which}/${call.starts}`,
  };
}

// To the team member, once, when Google stops accepting our access. Until
// they connect again, visitors can't book with them.
export function reconnectEmail(host: Connection): Email {
  const { html, text } = brandedEmail({
    preview: "Visitors can't book calls with you until you connect it again.",
    eyebrow: "Booking calendar",
    heading: "Google Calendar was disconnected",
    greeting: `Hi ${host.name.trim().split(/\s+/)[0]},`,
    paragraphs: [`Google stopped accepting the portal's access to ${host.googleEmail}. Visitors can't book calls with you until you connect it again. It takes one minute.`],
    button: { label: "Connect it again", url: portalUrl("/team/calendar") },
  });
  return { to: host.staffEmail, subject: "Connect your Google Calendar again", html, text };
}
