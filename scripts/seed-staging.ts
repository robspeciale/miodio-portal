// Sample accounts and sample work for the hosted test copy (staging) ONLY.
// Called by scripts/setup-staging.ts when supabase/staging-setup.json has
// "seed_email". Never run this against the real portal.
//
// It makes one account per role, all with "+name" forms of one Gmail address,
// so every sign-in email lands in the same inbox:
//   Alex Morgan   superadmin  (team)     ...+alex@gmail.com
//   Maya Chen     manager     (team)     ...+maya@gmail.com
//   Dana Brooks   Owner of Brightside Cleaning Co. (client)   ...+dana@gmail.com
//   Jordan Lee    Member of Brightside Cleaning Co. (client)  ...+jordan@gmail.com
//   Sam Torres    lead, Summit Property Care                  ...+sam@gmail.com
// Nobody gets a password: they sign in with "Email me a sign-in link", and the
// two team accounts are then made to set up an authenticator app.
//
// Running it twice is safe: it stops if Brightside Cleaning Co. already exists.
import { createClient } from "@supabase/supabase-js";

type Options = {
  supabaseUrl: string;
  secretKey: string; // server key; skips row-level security
  sql: (query: string) => Promise<unknown>; // runs SQL as the database owner
  seedEmail: string;
};

// The people, in the order above.
const PEOPLE = [
  { tag: "alex", name: "Alex Morgan" },
  { tag: "maya", name: "Maya Chen" },
  { tag: "dana", name: "Dana Brooks" },
  { tag: "jordan", name: "Jordan Lee" },
  { tag: "sam", name: "Sam Torres" },
] as const;

// "someone@gmail.com" + "alex" -> "someone+alex@gmail.com"
const plus = (email: string, tag: string) => email.replace("@", `+${tag}@`);
// Text inside single quotes in SQL: double any quote.
const q = (s: string) => `'${s.replace(/'/g, "''")}'`;

export async function seedStaging({ supabaseUrl, secretKey, sql, seedEmail }: Options) {
  // Already seeded? Then leave everything as it is.
  const found = (await sql(
    "select count(*)::int as n from public.organizations where name = 'Brightside Cleaning Co.'",
  )) as { n: number }[];
  if (found[0]?.n > 0) {
    console.log("6. Sample accounts already there; kept.");
    return;
  }

  // 1) The five accounts (email already confirmed, no password).
  const admin = createClient(supabaseUrl, secretKey, { auth: { persistSession: false } });
  const id: Record<string, string> = {};
  for (const p of PEOPLE) {
    const email = plus(seedEmail, p.tag);
    const { data, error } = await admin.auth.admin.createUser({ email, email_confirm: true });
    if (error) throw new Error(`Could not create ${p.name}: ${error.message}`);
    id[p.tag] = data.user.id;
  }
  await sql(seedSql(id, seedEmail));

  console.log("6. Made 5 sample accounts and the sample work (Brightside Cleaning Co., Summit Property Care).");
}

// The SQL that gives the five accounts their roles and adds the sample work.
// Kept separate so tests/db/seed-staging.test.ts can run it on a test database.
// Account ids are generated UUIDs, so they are safe to place in the SQL text.
export function seedSql(id: Record<string, string>, seedEmail: string): string {
  const email = (tag: string) => q(plus(seedEmail, tag));
  return `
    do $seed$
    declare
      bright uuid; summit uuid; proj uuid; item uuid; thr uuid; deal uuid;
    begin
      -- Display names for everyone.
      insert into public.profiles (user_id, display_name) values
        ('${id.alex}', 'Alex Morgan'), ('${id.maya}', 'Maya Chen'),
        ('${id.dana}', 'Dana Brooks'), ('${id.jordan}', 'Jordan Lee'), ('${id.sam}', 'Sam Torres');

      -- The team: one superadmin and one manager.
      insert into public.staff_members (user_id, role, email, full_name) values
        ('${id.alex}', 'superadmin', ${email("alex")}, 'Alex Morgan'),
        ('${id.maya}', 'manager',    ${email("maya")}, 'Maya Chen');

      -- A client company with an Owner and a Member, and a lead company.
      insert into public.organizations (name, status) values ('Brightside Cleaning Co.', 'client') returning id into bright;
      insert into public.organizations (name, status) values ('Summit Property Care', 'lead') returning id into summit;
      insert into public.org_members (org_id, user_id, role) values
        (bright, '${id.dana}', 'owner'), (bright, '${id.jordan}', 'member'), (summit, '${id.sam}', 'owner');
      insert into public.org_assignments (org_id, staff_user_id) values (bright, '${id.maya}'), (summit, '${id.maya}');

      -- Brightside's project: milestones and updates from the team.
      insert into public.projects (org_id, name, status, manager_id, start_date, due_date, summary)
      values (bright, 'AI Fibers: lead replies and reminders', 'in_progress', '${id.maya}',
              current_date - 14, current_date + 10,
              'Bots that answer new leads in minutes and send appointment reminders.')
      returning id into proj;
      insert into public.project_milestones (org_id, project_id, position, title, status, due_date, completed_at) values
        (bright, proj, 1, 'Kickoff',            'done',        current_date - 14, now() - interval '13 days'),
        (bright, proj, 2, 'Connect inbox and calendar', 'done', current_date - 7, now() - interval '6 days'),
        (bright, proj, 3, 'Build the bots',     'in_progress', current_date + 3,  null),
        (bright, proj, 4, 'All bots live',      'upcoming',    current_date + 10, null);
      insert into public.project_updates (org_id, project_id, body, created_at) values
        (bright, proj, 'Kickoff done. We have everything we need to start.', now() - interval '13 days'),
        (bright, proj, 'Inbox and calendar are connected. The lead reply bot is in testing.', now() - interval '1 day');

      -- One approval waiting on the client.
      insert into public.approval_items (org_id, project_id, title, status, current_version)
      values (bright, proj, 'Lead reply email', 'waiting', 1) returning id into item;
      insert into public.approval_versions (org_id, item_id, version, content) values
        (bright, item, 1, 'Hi {first name}, thanks for reaching out to Brightside! We can usually come out within 48 hours. What day works best for you?');

      -- A conversation where the team wrote last.
      insert into public.threads (org_id, project_id, subject, created_by)
      values (bright, proj, 'Go-live date', '${id.dana}') returning id into thr;
      insert into public.messages (org_id, thread_id, author_id, kind, body, created_at) values
        (bright, thr, '${id.dana}', 'client', 'Can the reminders start before the holidays?', now() - interval '5 hours'),
        (bright, thr, '${id.maya}', 'staff',  'Yes. Once you approve the lead reply email, we can switch reminders on this week.', now() - interval '2 hours');

      -- The lead: a deal with a Strategy Session booked.
      insert into public.deals (org_id, stage_id, title, source)
      select summit, id, 'Summit Property Care', 'site_chat' from public.pipeline_stages where key = 'session_booked'
      returning id into deal;
      insert into public.crm_activities (deal_id, org_id, kind, body)
      values (deal, summit, 'note', 'Asked about after-hours call answering for tenants.');
    end
    $seed$;
`;
}
