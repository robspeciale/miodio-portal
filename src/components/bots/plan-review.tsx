"use client";
// The end of the chat on the "Website chat test" page: the visitor types
// their name and email and taps one of the team's real open times for the
// free Clarity Call. It sits inside the chat's own <form>, so each time is a
// submit button with its own action (testChatBook) instead of "send message".
import { useState, useSyncExternalStore, type KeyboardEvent } from "react";
import { useFormStatus } from "react-dom";
import { testChatBook } from "@/lib/bots/test-chat-actions";

const TEAM_ZONE = "America/New_York"; // used until the browser tells us the visitor's own
const FIRST_SHOWN = 6;
const never = () => () => {}; // the time zone does not change while the page is open

type Labels = { title: string; intro: string; name: string; email: string; pick: string; zone: string; more: string; none: string };

export function PlanReviewTimes({ times, labels, inputClass, buttonClass }: {
  times: string[]; // ISO times, soonest first; empty when the calendar can't be reached or is full
  labels: Labels;
  inputClass: string;
  buttonClass: string;
}) {
  const { pending } = useFormStatus();
  // Kept here so a taken time does not make the visitor type them again.
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [all, setAll] = useState(false);
  // The server does not know the visitor's time zone, so it draws the team's
  // first and the browser then switches to the visitor's.
  const timeZone = useSyncExternalStore(never, () => Intl.DateTimeFormat().resolvedOptions().timeZone, () => TEAM_ZONE);

  if (pending) return null; // the typing bubble is showing
  if (!times.length) return <p className="rounded-lg border border-hair p-3 text-sm">{labels.none}</p>;

  const words = (t: string) => new Date(t).toLocaleString("en-US", { timeZone, weekday: "short", month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
  const ready = name.trim() !== "" && email.trim() !== "";
  // Enter in these two boxes would press the form's first button, which is
  // the first time in the list. Booking must always be a deliberate tap.
  const noEnter = (e: KeyboardEvent<HTMLInputElement>) => { if (e.key === "Enter") e.preventDefault(); };

  return (
    <fieldset className="rounded-lg border border-hair bg-surface p-3 text-sm">
      <legend className="px-1 font-medium">{labels.title}</legend>
      <p className="text-ink-3">{labels.intro}</p>
      <div className="mt-3 grid gap-3 sm:grid-cols-2">
        <label className="block">
          <span className="mb-1 block text-xs">{labels.name}</span>
          <input name="name" value={name} onChange={(e) => setName(e.target.value)} onKeyDown={noEnter} maxLength={100} autoComplete="name" className={inputClass} />
        </label>
        <label className="block">
          <span className="mb-1 block text-xs">{labels.email}</span>
          {/* Plain text on purpose: a half-typed address in an "email" box would block sending chat messages. The server checks it. */}
          <input name="email" value={email} onChange={(e) => setEmail(e.target.value)} onKeyDown={noEnter} maxLength={254} inputMode="email" autoComplete="email" className={inputClass} />
        </label>
      </div>
      <input type="hidden" name="timeZone" value={timeZone} />
      <p className="mt-3 text-xs">{ready ? labels.zone.replace("ZONE", timeZone.replace(/_/g, " ")) : labels.pick}</p>
      <div className="mt-2 flex flex-wrap gap-2">
        {(all ? times : times.slice(0, FIRST_SHOWN)).map((t) => (
          // formNoValidate: the empty message box must not stop a booking.
          <button key={t} type="submit" formAction={testChatBook.bind(null, t)} formNoValidate disabled={!ready} className={`${buttonClass} disabled:opacity-60`}>
            {words(t)}
          </button>
        ))}
        {!all && times.length > FIRST_SHOWN && (
          <button type="button" onClick={() => setAll(true)} className="px-2 text-blue hover:underline">{labels.more}</button>
        )}
      </div>
    </fieldset>
  );
}
