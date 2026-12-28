// Building blocks shared by the team pages: panels, pills, number tiles,
// the "saved" / "not allowed" message bar and the small form styles.
// They only draw what they are given; the pages fetch the data.
import type { ReactNode } from "react";
import Link from "next/link";
import { getTranslations } from "next-intl/server";
import type { ErrorKey, OkKey } from "@/lib/team/notices";
import { ArrowIcon } from "@/components/client/icons";
import { Toast } from "@/components/ui/toast";

// Compact form styles (team screens are dense, unlike the client's).
export const input =
  "w-full rounded-lg border border-hair bg-surface-2 px-3 py-2 text-sm placeholder:text-ink-3 focus:border-blue focus:outline-none";
export const buttonPrimary =
  "inline-flex items-center justify-center gap-1.5 whitespace-nowrap rounded-lg bg-blue px-3.5 py-2 text-sm font-medium text-white hover:opacity-90";
export const buttonSecondary =
  "inline-flex items-center justify-center gap-1.5 whitespace-nowrap rounded-lg border border-hair bg-surface-2 px-3 py-1.5 text-sm hover:border-ink-3";
export const buttonDanger =
  "inline-flex items-center justify-center gap-1.5 whitespace-nowrap rounded-lg border border-red/40 px-3 py-1.5 text-sm text-red hover:bg-red/10";
// The clickable line that opens a folded form (<details>), no JavaScript needed.
export const summaryLink =
  "inline-flex cursor-pointer list-none items-center gap-1.5 text-sm font-medium text-blue hover:underline [&::-webkit-details-marker]:hidden";

// A label above a form field.
export function Field({ label, children, className = "" }: { label: string; children: ReactNode; className?: string }) {
  return (
    <label className={`flex flex-col gap-1 ${className}`}>
      <span className="text-xs text-ink-3">{label}</span>
      {children}
    </label>
  );
}

// A rounded panel with a title row (title, optional pill, optional link on the right).
export function Panel({ title, pill, action, children, className = "", id }: {
  title?: ReactNode;
  pill?: ReactNode;
  action?: { href: string; label: string };
  children: ReactNode;
  className?: string;
  id?: string;
}) {
  return (
    <section id={id} className={`rounded-2xl border border-hair bg-surface p-5 ${className}`}>
      {(title || action) && (
        <div className="mb-4 flex items-center gap-3">
          {title && <h2 className="font-display text-base font-semibold tracking-tight">{title}</h2>}
          {pill}
          {action && (
            <Link href={action.href} className="ml-auto inline-flex items-center gap-1.5 text-sm font-medium text-blue hover:underline">
              {action.label}
              <ArrowIcon />
            </Link>
          )}
        </div>
      )}
      {children}
    </section>
  );
}

export type Tone = "neutral" | "blue" | "amber" | "red" | "mint" | "ice";
const TONES: Record<Tone, string> = {
  neutral: "border-hair text-ink-2",
  blue: "border-blue/30 bg-blue/10 text-blue",
  amber: "border-amber/30 bg-amber/10 text-amber",
  red: "border-red/30 bg-red/10 text-red",
  mint: "border-mint/30 bg-mint/10 text-mint", // approvals only
  ice: "border-ice/30 bg-ice/10 text-ice",
};

// Just the text color of each tone, for big numbers.
const TEXT: Record<Tone, string> = {
  neutral: "text-ink", blue: "text-blue", amber: "text-amber", red: "text-red", mint: "text-mint", ice: "text-ice",
};

// A small pill with a dot: "Held", "Waiting 4 days", "Owner"...
export function Pill({ tone = "neutral", children }: { tone?: Tone; children: ReactNode }) {
  return (
    <span className={`inline-flex shrink-0 items-center gap-1.5 rounded-full border px-2.5 py-0.5 text-xs font-medium ${TONES[tone]}`}>
      <span aria-hidden="true" className="size-1.5 rounded-full bg-current" />
      {children}
    </span>
  );
}

// A number tile on the dashboard: a small label, a big number and a hint.
export function StatTile({ label, value, hint, tone, href, testId }: {
  label: string; value: number; hint: string; tone?: Tone; href?: string; testId: string;
}) {
  const body = (
    <>
      <p className="font-mono text-[11px] uppercase tracking-[0.2em] text-ink-3">{label}</p>
      <p data-testid={testId} className={`mt-2 font-display text-3xl font-semibold ${tone && value > 0 ? TEXT[tone] : ""}`}>
        {value}
      </p>
      <p className="mt-1 text-sm text-ink-2">{hint}</p>
    </>
  );
  const look = "block rounded-2xl border border-hair bg-surface p-5";
  return href ? <Link href={href} className={`${look} hover:border-ink-3`}>{body}</Link> : <div className={look}>{body}</div>;
}

// Plain grey text for an empty list.
export function Empty({ children }: { children: ReactNode }) {
  return <p className="text-sm text-ink-3">{children}</p>;
}

// The message after a change: green-blue for done, red for a problem.
// The keys come from the page address (see src/lib/team/notices.ts).
export async function Notices({ ok, error }: { ok?: OkKey; error?: ErrorKey }) {
  if (!ok && !error) return null;
  const t = await getTranslations("team.notices");
  // The ok message floats as a pop-up, so only an error needs room here.
  return (
    <div className={error ? "mb-5 flex flex-col gap-2" : undefined}>
      {ok && (
        <Toast>{t(`ok.${ok}`)}</Toast>
      )}
      {error && (
        <p role="alert" className="rounded-xl border border-red/40 bg-red/10 px-4 py-2.5 text-sm text-red">{t(`error.${error}`)}</p>
      )}
    </div>
  );
}

// The top of a team page: a small mono eyebrow, the title and a summary line.
// "section": this heading sits under a bigger one (a tab of the Settings
// page), so it is one step smaller and an <h2>.
export function PageHeader({ eyebrow, title, summary, right, section = false }: {
  eyebrow?: string; title: string; summary?: ReactNode; right?: ReactNode; section?: boolean;
}) {
  const Heading = section ? "h2" : "h1";
  return (
    // The title block never narrows below 20rem (or the full width on a
    // phone): anything on the right moves underneath instead of squeezing it.
    <header className="mb-6 flex flex-wrap items-end gap-4">
      <div className="min-w-[min(100%,20rem)] flex-1">
        {eyebrow && <p className="mb-2 font-mono text-xs uppercase tracking-[0.2em] text-ice">{eyebrow}</p>}
        <Heading className={`font-display font-semibold tracking-tight ${section ? "text-xl" : "text-2xl sm:text-3xl"}`}>{title}</Heading>
        {summary && <p className="mt-1.5 text-ink-2">{summary}</p>}
      </div>
      {right}
    </header>
  );
}
