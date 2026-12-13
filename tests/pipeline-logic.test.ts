// Unit tests for the pipeline board's rules (src/lib/pipeline/logic.ts) and
// its server actions (src/lib/pipeline/actions.ts) with the database mocked.
// No network and no database here; the database's own rules are tested in
// tests/db/pipeline.test.ts.
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  boardPath, buildColumns, checkMove, daysInStage, nextSession, parseFilters, stageKeyFrom,
  type BoardStage,
} from "@/lib/pipeline/logic";

const id = (n: number) => `50000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const STAGES: BoardStage[] = [
  { id: id(3), key: "quote_sent", name: "Quote sent", outcome: "open", position: 3 },
  { id: id(1), key: "new_lead", name: "New lead", outcome: "open", position: 1 },
  { id: id(5), key: "won", name: "Won", outcome: "won", position: 5 },
  { id: id(6), key: "lost", name: "Lost", outcome: "lost", position: 6 },
];

describe("filters", () => {
  const from = (q: Record<string, string>) => parseFilters((n) => q[n]);

  it("keeps a team member id, 'none' and a known source", () => {
    expect(from({ owner: id(9), source: "referral" })).toEqual({ owner: id(9), source: "referral" });
    expect(from({ owner: "none" })).toEqual({ owner: "none", source: null });
  });

  it("drops anything else", () => {
    expect(from({ owner: "'; drop table deals", source: "billboard" })).toEqual({ owner: null, source: null });
    expect(parseFilters(() => ["signup", "referral"]).source).toBe("signup");
  });

  it("writes the board's address back with the filters and a message", () => {
    expect(boardPath({ owner: null, source: null })).toBe("/team/pipeline");
    expect(boardPath({ owner: "none", source: "signup" }, { ok: "moved" })).toBe("/team/pipeline?owner=none&source=signup&ok=moved");
  });
});

describe("cards", () => {
  const now = new Date("2026-12-13T12:00:00Z");

  it("counts whole days in the column", () => {
    expect(daysInStage("2026-12-13T08:00:00Z", now)).toBe(0);
    expect(daysInStage("2026-12-09T11:00:00Z", now)).toBe(4);
    expect(daysInStage("2026-12-20T00:00:00Z", now)).toBe(0); // never negative
  });

  it("the next session is the soonest held or confirmed one still ahead", () => {
    const b = (n: number, status: "held" | "confirmed" | "released" | "cancelled", startsAt: string) =>
      ({ id: id(n), orgId: id(99), status, startsAt });
    const list = [
      b(1, "confirmed", "2026-12-20T10:00:00Z"),
      b(2, "held", "2026-12-15T10:00:00Z"),
      b(3, "released", "2026-12-14T10:00:00Z"),   // not live
      b(4, "confirmed", "2026-12-12T10:00:00Z"),  // already past
    ];
    expect(nextSession(list, now)?.id).toBe(id(2));
    expect(nextSession([list[2], list[3]], now)).toBeNull();
  });

  it("sorts cards into columns in order, longest-waiting first, with the known value", () => {
    const card = (n: number, stageId: string, at: string, valueCents: number | null) =>
      ({ id: id(n), stageId, stageEnteredAt: at, valueCents });
    const columns = buildColumns(STAGES, [
      card(10, id(1), "2026-12-10T00:00:00Z", null),
      card(11, id(1), "2026-12-01T00:00:00Z", 49900),
      card(12, id(5), "2026-12-05T00:00:00Z", 100000),
      card(13, id(42), "2026-12-05T00:00:00Z", 5),  // unknown column: left out
    ]);
    expect(columns.map((c) => c.stage.key)).toEqual(["new_lead", "quote_sent", "won", "lost"]);
    expect(columns[0].cards.map((c) => c.id)).toEqual([id(11), id(10)]);
    expect(columns[0].valueCents).toBe(49900);
    expect(columns[1].cards).toEqual([]);
    expect(columns[2].valueCents).toBe(100000);
  });
});

describe("moves", () => {
  it("an open column needs no reason, and drops any reason given", () => {
    expect(checkMove(STAGES[0], id(1), "whatever")).toEqual({ ok: true, reason: null });
  });

  it("won and lost need a reason", () => {
    expect(checkMove(STAGES[2], id(1), "   ")).toEqual({ ok: false, error: "reasonNeeded" });
    expect(checkMove(STAGES[3], id(1), "  Chose another vendor ")).toEqual({ ok: true, reason: "Chose another vendor" });
    expect(checkMove(STAGES[3], id(1), "x".repeat(501))).toEqual({ ok: false, error: "invalid" });
  });

  it("a missing column or the same column is not a move", () => {
    expect(checkMove(undefined, id(1), "")).toEqual({ ok: false, error: "invalid" });
    expect(checkMove(STAGES[1], id(1), "")).toEqual({ ok: false, error: "sameStage" });
  });
});

describe("column keys", () => {
  it("makes a key the database accepts (a to z and _ only)", () => {
    expect(stageKeyFrom("Demo given!", [])).toBe("demo_given");
    expect(stageKeyFrom("Café 2.0 follow-up", [])).toBe("cafe_follow_up");
    expect(stageKeyFrom("123", [])).toBe("column");
    expect(stageKeyFrom("x".repeat(80), [])).toMatch(/^[a-z_]{1,40}$/);
  });

  it("adds a letter when the key is taken", () => {
    expect(stageKeyFrom("Won", ["won"])).toBe("won_b");
    expect(stageKeyFrom("Won", ["won", "won_b"])).toBe("won_c");
  });
});

// ---------------------------------------------------------------------------
// Server actions, with the database and Next.js mocked
// ---------------------------------------------------------------------------

// redirect() normally ends the request; here it throws so the test can read where it went.
class Redirect extends Error {}
vi.mock("server-only", () => ({}));
vi.mock("next/navigation", () => ({ redirect: (to: string) => { throw new Redirect(to); } }));
const can = vi.fn();
vi.mock("@/lib/auth/permissions", () => ({ can: (...a: unknown[]) => can(...a) }));
vi.mock("@/lib/team/queries", () => ({ getStages: async () => STAGES }));

// A tiny stand-in for the Supabase client: records the update it was asked for.
const db = {
  current: null as { stage_id: string } | null,
  updated: [] as { id: string }[] | null,
  updateError: null as { code: string } | null,
  calls: [] as unknown[],
};
vi.mock("@/lib/auth/session", () => ({
  getAuth: async () => ({
    supabase: {
      from: () => ({
        select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: db.current, error: null }) }) }),
        update: (values: unknown) => {
          db.calls.push(values);
          return { eq: () => ({ select: async () => ({ data: db.updated, error: db.updateError }) }) };
        },
      }),
    },
  }),
}));

const { moveDeal, assignDealOwner } = await import("@/lib/pipeline/actions");

// Runs an action and returns the address it sent the browser to.
async function whereTo(action: (f: FormData) => Promise<unknown>, fields: Record<string, string>) {
  const form = new FormData();
  for (const [k, v] of Object.entries(fields)) form.set(k, v);
  try {
    await action(form);
  } catch (e) {
    if (e instanceof Redirect) return e.message;
    throw e;
  }
  return "no redirect";
}

describe("moveDeal", () => {
  beforeEach(() => {
    can.mockResolvedValue(true);
    db.current = { stage_id: id(1) };
    db.updated = [{ id: id(7) }];
    db.updateError = null;
    db.calls = [];
  });

  it("moves to an open column and keeps the filters", async () => {
    expect(await whereTo(moveDeal, { deal: id(7), stage: id(3), owner: "none", source: "signup" }))
      .toBe("/team/pipeline?owner=none&source=signup&ok=moved");
    expect(db.calls).toEqual([{ stage_id: id(3), close_reason: null }]);
  });

  it("asks for a reason before won or lost, and sends it", async () => {
    expect(await whereTo(moveDeal, { deal: id(7), stage: id(5) })).toBe("/team/pipeline?error=reasonNeeded");
    expect(db.calls).toEqual([]);
    expect(await whereTo(moveDeal, { deal: id(7), stage: id(6), reason: "Too early for them" })).toBe("/team/pipeline?ok=lost");
    expect(db.calls).toEqual([{ stage_id: id(6), close_reason: "Too early for them" }]);
  });

  it("refuses without crm.manage, and when the deal is not visible", async () => {
    can.mockResolvedValue(false);
    expect(await whereTo(moveDeal, { deal: id(7), stage: id(3) })).toBe("/team/pipeline?error=notAllowed");
    can.mockResolvedValue(true);
    db.current = null;
    expect(await whereTo(moveDeal, { deal: id(7), stage: id(3) })).toBe("/team/pipeline?error=notAllowed");
    expect(db.calls).toEqual([]);
  });

  it("turns a database rule into a message", async () => {
    db.updateError = { code: "23514" };
    expect(await whereTo(moveDeal, { deal: id(7), stage: id(3) })).toBe("/team/pipeline?error=rule");
  });

  it("refuses ids that are not ids", async () => {
    expect(await whereTo(moveDeal, { deal: "1 or 1=1", stage: id(3) })).toBe("/team/pipeline?error=invalid");
  });
});

describe("assignDealOwner", () => {
  beforeEach(() => {
    can.mockResolvedValue(true);
    db.updated = [{ id: id(7) }];
    db.updateError = null;
    db.calls = [];
  });

  it("sets an owner or clears it, keeping the board's owner filter apart", async () => {
    expect(await whereTo(assignDealOwner, { deal: id(7), new_owner: id(8), owner: "none" }))
      .toBe("/team/pipeline?owner=none&ok=ownerSet");
    db.calls = [];
    expect(await whereTo(assignDealOwner, { deal: id(7), new_owner: id(8) })).toBe("/team/pipeline?ok=ownerSet");
    expect(await whereTo(assignDealOwner, { deal: id(7), new_owner: "none" })).toBe("/team/pipeline?ok=ownerSet");
    expect(db.calls).toEqual([{ owner_id: id(8) }, { owner_id: null }]);
  });

  it("a manager giving a deal away is refused by the database", async () => {
    db.updateError = { code: "42501" };
    expect(await whereTo(assignDealOwner, { deal: id(7), new_owner: id(8) })).toBe("/team/pipeline?error=notAllowed");
  });
});
