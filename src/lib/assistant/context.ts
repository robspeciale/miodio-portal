// The AI Assistant's context: what it is allowed to read about ONE client
// company, turned into plain text for the model, plus the short "What I
// used" list shown under its reply.
//
// This file is pure (no database, no network) so it is easy to test. The
// rows come from src/lib/assistant/store.ts, which reads them for the
// thread's own company only (the company id comes from the thread row in
// the database, never from anything the client typed).
//
// Money is in whole cents everywhere in the portal; here it is written out
// as "$1,500.00" for the model.
//
// Besides the company's own data, the context holds a few help center pages
// (the ones that best match the client's latest message, read by the store
// with full-text search). They are general "how the portal works" pages,
// the same for every client, and only a trimmed part of each is given.
import { plainText } from "../help/markdown";

export type ContextProject = {
  id: string;
  name: string;
  status: string;
  due_date: string | null;
};
export type ContextMilestone = {
  project_id: string;
  title: string;
  status: string;
  due_date: string | null;
  position: number;
};
export type ContextApproval = { title: string; due_date: string | null };
export type ContextInvoice = {
  number: string | null;
  description: string | null;
  status: string;
  total_cents: number;
  amount_due_cents: number;
  due_date: string | null;
};

// One help center page, as the store found it (its text is Markdown).
export type ContextHelp = { title: string; body: string };

// Everything the store read for one company. A section the client may not
// see (for example invoices, without billing.view) is left as null.
export type AssistantContext = {
  orgName: string | null;
  projects: ContextProject[] | null;
  milestones: ContextMilestone[] | null;
  approvals: ContextApproval[] | null;
  invoices: ContextInvoice[] | null;
  // Help pages matching the client's latest message (none found: empty or
  // left out). Added by answerInThread, not by loadContext.
  help?: ContextHelp[] | null;
};

// One line of "What I used", stored on the reply (messages.ai_sources).
// Only a fixed kind and a count: no titles or amounts, so nothing private
// is copied a second time.
export type SourceKind = "projects" | "milestones" | "approvals" | "invoices" | "help";
export type AiSource = { kind: SourceKind; count: number };

// "$1,500.00"
export const dollars = (cents: number) =>
  `$${(cents / 100).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

// How much of each help page the model gets: its words without Markdown
// marks, cut at a word to keep the context (and its cost) small.
export const HELP_CHARS = 700;
export function helpSnippet(body: string, max = HELP_CHARS): string {
  const flat = plainText(body).replace(/\s+/g, " ").trim();
  if (flat.length <= max) return flat;
  const cut = flat.slice(0, max);
  return `${cut.slice(0, Math.max(cut.lastIndexOf(" "), max / 2)).trimEnd()} ...`;
}

// "in_progress" -> "in progress"
const words = (s: string) => s.replace(/_/g, " ");
const due = (d: string | null) => (d ? `, due ${d}` : "");

// The context as text. It goes after the fixed instructions, so the
// instructions stay the same from reply to reply and providers can cache them.
export function contextText(ctx: AssistantContext): string {
  const lines: string[] = ["----", `CONTEXT for ${ctx.orgName ?? "this client"} (read only):`];

  if (ctx.projects) {
    lines.push("", "Projects:");
    if (!ctx.projects.length) lines.push("- none");
    for (const p of ctx.projects) {
      lines.push(`- ${p.name} (status: ${words(p.status)}${due(p.due_date)})`);
      // The project's milestones, in their display order.
      const steps = (ctx.milestones ?? [])
        .filter((m) => m.project_id === p.id)
        .sort((a, b) => a.position - b.position);
      for (const m of steps) lines.push(`  - Milestone: ${m.title} (${words(m.status)}${due(m.due_date)})`);
    }
  }

  if (ctx.approvals) {
    lines.push("", "Approvals waiting on the client:");
    if (!ctx.approvals.length) lines.push("- none");
    for (const a of ctx.approvals) lines.push(`- ${a.title}${due(a.due_date)}`);
  }

  if (ctx.invoices) {
    lines.push("", "Invoices:");
    if (!ctx.invoices.length) lines.push("- none");
    for (const i of ctx.invoices) {
      const name = i.number ?? i.description ?? "Invoice";
      lines.push(
        `- ${name}: total ${dollars(i.total_cents)}, still due ${dollars(i.amount_due_cents)}, ` +
          `status ${words(i.status)}${due(i.due_date)}`,
      );
    }
  }

  // Help center pages: general pages about how the portal works (not about
  // this client), found by full-text search on the client's latest message.
  // (When AI embeddings come, a similarity search would pick these instead;
  // see migration 20261212108000_help_center.sql.)
  if (ctx.help?.length) {
    lines.push("", "Help center pages (general, the same for every client):");
    for (const h of ctx.help) lines.push(`- ${h.title}: ${helpSnippet(h.body)}`);
  }

  return lines.join("\n");
}

// "What I used": each section the assistant was given, with how many rows.
// Empty sections and sections the client may not see are left out.
export function sourcesOf(ctx: AssistantContext): AiSource[] {
  const out: AiSource[] = [];
  const add = (kind: SourceKind, rows: unknown[] | null) => {
    if (rows && rows.length) out.push({ kind, count: rows.length });
  };
  add("projects", ctx.projects);
  add("milestones", ctx.milestones);
  add("approvals", ctx.approvals);
  add("invoices", ctx.invoices);
  add("help", ctx.help ?? null);
  return out;
}

// Amounts the assistant may repeat besides listed prices: the totals and
// amounts due on the client's own invoices, which it was given above.
export function invoiceCents(ctx: AssistantContext): number[] {
  return (ctx.invoices ?? []).flatMap((i) => [i.total_cents, i.amount_due_cents]);
}
