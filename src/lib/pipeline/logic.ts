// The plain rules behind the pipeline board (/team/pipeline), kept apart from
// the database code so they can be unit tested (tests/pipeline-logic.test.ts):
//   * reading the board's filters from the page address, and writing them back;
//   * which booking is a card's "next session";
//   * how many days a card has sat in its column;
//   * sorting the cards into their columns;
//   * checking a move (won and lost need a reason);
//   * making a stable key for a new column from its name.
// Nothing here talks to the database or the network.

// Where a deal came from. Same list as the check on public.deals.source.
export const DEAL_SOURCES = [
  "site_chat", "calculator", "toolkit", "newsletter", "exit_offer", "referral", "new_work_request", "manual", "signup",
] as const;
export type DealSource = (typeof DEAL_SOURCES)[number];

export type StageOutcome = "open" | "won" | "lost";
export type BoardStage = { id: string; key: string; name: string; outcome: StageOutcome; position: number };

// Closed (won or lost) cards stay on the board this many days after closing,
// so the last columns do not grow forever. Older ones stay on the lead page.
export const CLOSED_SHOWN_DAYS = 90;

// The longest reason a person may give for won or lost (the database allows 500).
export const REASON_MAX = 500;

// ---------------------------------------------------------------------------
// Filters
// ---------------------------------------------------------------------------

// owner: a team member's id, "none" for cards without an owner, or null for everyone.
// source: one of DEAL_SOURCES, or null for every source.
export type BoardFilters = { owner: string | null; source: DealSource | null };

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const isUuid = (value: unknown): value is string => typeof value === "string" && UUID.test(value);

// Reads ?owner= and ?source= from the page address (or a form). Anything
// unknown is ignored, so a hand-typed address can only show the whole board.
export function parseFilters(get: (name: string) => string | string[] | null | undefined): BoardFilters {
  const one = (v: string | string[] | null | undefined) => (Array.isArray(v) ? v[0] : v) ?? "";
  const owner = one(get("owner"));
  const source = one(get("source"));
  return {
    owner: owner === "none" || isUuid(owner) ? owner : null,
    source: (DEAL_SOURCES as readonly string[]).includes(source) ? (source as DealSource) : null,
  };
}

// The board's address with these filters and an optional message key,
// e.g. "/team/pipeline?owner=none&ok=moved".
export function boardPath(filters: BoardFilters, notice: Record<string, string> = {}): string {
  const query = new URLSearchParams();
  if (filters.owner) query.set("owner", filters.owner);
  if (filters.source) query.set("source", filters.source);
  for (const [key, value] of Object.entries(notice)) query.set(key, value);
  return query.size ? `/team/pipeline?${query}` : "/team/pipeline";
}

// ---------------------------------------------------------------------------
// Cards
// ---------------------------------------------------------------------------

const DAY = 24 * 60 * 60 * 1000;

// Whole days since a moment (0 for today, never below 0).
export function daysInStage(enteredAt: string, now: Date): number {
  return Math.max(0, Math.floor((now.getTime() - Date.parse(enteredAt)) / DAY));
}

export type SessionStatus = "held" | "confirmed" | "released" | "cancelled";
export type SessionLike = { id: string; orgId: string | null; status: SessionStatus; startsAt: string };

// A card's next session: the soonest held or confirmed booking that has not
// started yet. A held one counts, because the team still has to decide it.
export function nextSession<T extends SessionLike>(bookings: T[], now: Date): T | null {
  return bookings
    .filter((b) => (b.status === "held" || b.status === "confirmed") && Date.parse(b.startsAt) >= now.getTime())
    .sort((a, b) => a.startsAt.localeCompare(b.startsAt))[0] ?? null;
}

// The least a card needs for sorting into columns.
export type CardLike = { id: string; stageId: string; stageEnteredAt: string; valueCents: number | null };

export type Column<T extends CardLike> = { stage: BoardStage; cards: T[]; valueCents: number };

// Sorts cards into the columns, in column order. Inside a column the card
// that has waited longest comes first (it most needs a look). Each column
// also sums the values that are known. A card whose column is missing (it
// cannot happen with the database's rules, but just in case) is left out.
export function buildColumns<T extends CardLike>(stages: BoardStage[], cards: T[]): Column<T>[] {
  return [...stages]
    .sort((a, b) => a.position - b.position)
    .map((stage) => {
      const mine = cards
        .filter((c) => c.stageId === stage.id)
        .sort((a, b) => a.stageEnteredAt.localeCompare(b.stageEnteredAt));
      return { stage, cards: mine, valueCents: mine.reduce((sum, c) => sum + (c.valueCents ?? 0), 0) };
    });
}

// ---------------------------------------------------------------------------
// Moves
// ---------------------------------------------------------------------------

export type MoveCheck = { ok: true; reason: string | null } | { ok: false; error: "invalid" | "reasonNeeded" | "sameStage" };

// Checks a move before it is sent to the database (which checks again).
// Into a won or lost column a reason is needed; into an open column any
// reason given is dropped (the deal is open again).
export function checkMove(target: BoardStage | undefined, currentStageId: string | null, reasonText: string): MoveCheck {
  if (!target) return { ok: false, error: "invalid" };
  if (target.id === currentStageId) return { ok: false, error: "sameStage" };
  const reason = reasonText.trim();
  if (target.outcome === "open") return { ok: true, reason: null };
  if (!reason) return { ok: false, error: "reasonNeeded" };
  if (reason.length > REASON_MAX) return { ok: false, error: "invalid" };
  return { ok: true, reason };
}

// ---------------------------------------------------------------------------
// Columns (settings)
// ---------------------------------------------------------------------------

// A stable key for a new column, from its name: "Demo given!" -> "demo_given".
// Only a to z and "_" (the database's rule: no digits), at most 40
// characters, and a letter on the end when the key is taken ("demo_given_b").
export function stageKeyFrom(name: string, taken: string[]): string {
  const base = name
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[^a-z]+/g, "_")
    .replace(/^_+|_+$/g, "")
    .slice(0, 34) || "column";
  if (!taken.includes(base)) return base;
  // Numbers are not allowed in keys, so the suffix is spelled with letters: _b, _c...
  for (let i = 1; i < 26 * 26; i++) {
    const suffix = i < 26 ? String.fromCharCode(97 + i) : String.fromCharCode(96 + Math.floor(i / 26)) + String.fromCharCode(97 + (i % 26));
    const key = `${base}_${suffix}`;
    if (!taken.includes(key)) return key;
  }
  return `${base}_${Date.now().toString(36).replace(/[^a-z]/g, "")}`.slice(0, 40);
}
