// Database tests for the notice people agree to before our AI answers them
// (migration 20270102100000), and for the corrected sentences in the website
// chat's instructions (20270102101000).
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { ADMIN_URL, U, createHarness, fails, type Query } from "./harness";

const h = createHarness("portal_test_ai_notice");
const as = h.as;
const agree = (q: Query, version = "2027-01-02-en") => q("select public.agree_to_ai_notice($1)", [version]);

describe.skipIf(!ADMIN_URL)("the AI notice", () => {
  beforeAll(() => h.setup());
  afterAll(() => h.teardown());

  it("saves who agreed, to which wording; each person reads only their own", async () => {
    const rows = await as("ownerA", "aal1", async (q) => {
      await agree(q, "2027-01-02-es");
      return q("select user_id::text as u, version from public.ai_notice_agreements");
    }, `insert into public.ai_notice_agreements (user_id, version) values ('${U.ownerB}', '2027-01-02-en');`);
    expect(rows).toEqual([{ u: U.ownerA, version: "2027-01-02-es" }]);
  });

  it("keeps the first time for the same wording, and a new time for a new one", async () => {
    const old = `insert into public.ai_notice_agreements (user_id, version, agreed_at) values ('${U.ownerA}', '2027-01-02-en', '2027-01-02T12:00:00Z');`;
    const isOld = (version: string) => as("ownerA", "aal1", async (q) => {
      await agree(q, version);
      return (await q("select agreed_at = '2027-01-02T12:00:00Z' as same from public.ai_notice_agreements"))[0].same;
    }, old);
    expect(await isOld("2027-01-02-en")).toBe(true);
    expect(await isOld("2027-06-01-en")).toBe(false);
  });

  it("nobody writes the table directly, agrees while signed out, or sends a made-up version", async () => {
    expect(await as("ownerA", "aal1", (q) => fails(q("insert into public.ai_notice_agreements (user_id, version) values ($1, '2027-01-02-en')", [U.ownerA])))).toMatch(/permission denied/);
    expect(await as("anon", "aal1", (q) => fails(agree(q)))).toMatch(/permission denied/);
    expect(await as("ownerA", "aal1", (q) => fails(agree(q, "<b>yes</b>")))).toMatch(/check constraint/);
  });

  it("a chat holds both the version and the time, or neither", async () => {
    const save = (cols: string, values: string) => as("server", "aal1", (q) => fails(q(`insert into public.intake_sessions (${cols}) values (${values})`)));
    expect(await save("ai_notice_version, ai_notice_at", "'2027-01-02-es', now()")).toBe(false);
    expect(await save("ai_notice_version", "'2027-01-02-es'")).toMatch(/check constraint/);
  });

  it("the chat's instructions say what the corrected website says", async () => {
    const body = String(await as("server", "aal1", async (q) =>
      (await q("select body from public.ai_prompts where key = 'intake_chat.fit_rules' order by version desc limit 1"))[0].body));
    for (const now of ["about 10 business days, and Full in about 15 business days", "Once the client has paid in full, they own the custom work",
      "once it is paid in full, the price is fixed", "as many bots as the business needs during setup", "only after the client turns them on"]) expect(body).toContain(now);
    for (const before of ["live in about a week", "owns everything MioDio builds", "they own what is built"]) expect(body).not.toContain(before);
  });
});
