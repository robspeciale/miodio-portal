// Turns a client's website chat into "notes" for the bot proposer
// (MCC bots, part 3; Rob 2026-12-21).
//
// The website chat (the AI Intake Chat, src/lib/intake/chat.ts) saves every
// line in intake_sessions.transcript. When the team drafts bots for that
// client's MCC proposal, the lines become plain text like:
//
//   Client: We spend hours on invoices every week
//   Chat: How many invoices go out a month?
//
// plus the answers the visitor picked with buttons (for example the tools
// they use). Pure code (no database), so the tests can call it directly.
import { cleanNotes, type NotesResult } from "./notes-file";

export type ChatLine = { role: "user" | "assistant"; text: string };

// The newest lines win when a chat is very long: keep the last 200 lines,
// and at most the last 60,000 characters (the proposer's notes limit).
const MAX_LINES = 200;
const MAX_CHARS = 60000;

export function chatNotes(transcript: unknown, answers: unknown): NotesResult {
  // Keep only well-formed lines (the column is free-form JSON).
  const lines = (Array.isArray(transcript) ? transcript : [])
    .filter((e): e is ChatLine =>
      !!e && typeof e === "object" && (e.role === "user" || e.role === "assistant") && typeof e.text === "string")
    .slice(-MAX_LINES);
  // A chat where the client never typed anything has nothing to go on.
  if (!lines.some((l) => l.role === "user" && l.text.trim())) return { ok: false, reason: "empty" };

  const parts = lines.map((l) => `${l.role === "user" ? "Client" : "Chat"}: ${l.text.trim()}`);

  // Button answers (flat text, number or yes/no values only).
  if (answers && typeof answers === "object" && !Array.isArray(answers)) {
    const picked = Object.entries(answers as Record<string, unknown>)
      .filter(([, v]) => typeof v === "string" || typeof v === "number" || typeof v === "boolean")
      .map(([k, v]) => `- ${k}: ${String(v)}`);
    if (picked.length) parts.push("", "Answers the client picked:", ...picked);
  }
  const joined = parts.join("\n");
  return cleanNotes(joined.length > MAX_CHARS ? joined.slice(-MAX_CHARS) : joined);
}
