-- Customers can order everything on the approved price list themselves, on the
-- website and in the portal (Rob approved the plan and every price 2027-01-02).
--   1. the price list becomes catalog offers, each with its written limits;
--   2. the texts and numbers Rob may want to change live in one setting;
--   3. public.orders keeps a record of each order (the boxes the customer
--      ticks are saved with the signature, 20270102115000_order_signing.sql);
--   4. order_place() turns an order of several lines into one proposal, which
--      the buyer signs and pays on the page every proposal already has.
-- Older code keeps working: it does not know the new columns or functions.

-- ---------------------------------------------------------------------
-- 1. The price list
--    order_group  where the item is shown; empty = not part of an order
--                 (a Strategy Session is booked, not ordered).
--    order_max    the most of it in one order.
--    order_spec   exactly what the item is: {items, included, needs}.
--                 items: the separate price of each part inside a package (they
--                 add up to the list price, and keep the same shares of any
--                 other price in force). included: what MioDio provides, one
--                 thing per line. needs: what the customer must give us.
--                 Empty: no fixed description, so the team looks at the order
--                 before anyone can sign or pay (legal answer A12).
--    buy_online stays off on the new ones: that switch is for buying a single
--    service without this function.
-- ---------------------------------------------------------------------
alter table public.offers
  add column order_group text check (order_group in ('command_center', 'ai_fibers', 'custom_software', 'care_plan', 'support')),
  add column order_max integer check (order_max between 1 and 50),
  add column order_spec jsonb check (jsonb_typeof(order_spec -> 'included') = 'array' and jsonb_typeof(order_spec -> 'needs') = 'array'),
  add constraint offers_order_complete check (order_group is null or (order_max is not null and pricing = 'listed'));

update public.offers set order_group = 'command_center', order_max = 1 where key in ('mcc_starter', 'mcc_full');
-- Everything is payable half now and half on delivery, Custom Software too.
update public.offers set deposit_percent = 50 where key = 'custom_software';

insert into public.offers (key, name, description, offer_type, pricing, list_price_cents, deposit_percent, billing_interval,
                           contract_template_key, order_group, order_max, sort_order) values
  ('mcc_upgrade', 'Upgrade from Starter to Full', 'For a Command Center Starter we already built: as many bots as the business needs, within reason (usually up to about 20).',
   'service', 'listed', 250000, 50, null, 'mcc_standard', 'command_center', 1, 110),
  ('fiber_simple', 'AI Fiber, Simple', 'One job done automatically, linking up to 2 apps, with no AI judgment. Examples: website leads go into the CRM; late invoice reminders.',
   'service', 'listed', 100000, 50, null, 'services_general', 'ai_fibers', 10, 120),
  ('fiber_standard', 'AI Fiber, Standard', 'One job, linking up to 3 apps, where AI reads or writes something and a person can approve it. Example: a drafted reply to each website form.',
   'service', 'listed', 200000, 50, null, 'services_general', 'ai_fibers', 10, 130),
  ('fiber_advanced', 'AI Fiber, Advanced', 'One job with several steps or different paths, linking up to 5 apps.',
   'service', 'listed', 450000, 50, null, 'services_general', 'ai_fibers', 10, 140),
  ('fiber_extra_app', 'Extra app on a Fiber', 'Connects one more app to an AI Fiber. One Fiber can have at most 5 apps in total.',
   'service', 'listed', 37500, 50, null, 'services_general', 'ai_fibers', 20, 150),
  ('fiber_web_leads', 'AI Fiber: website leads into your CRM', 'A ready-made Simple Fiber. Each contact form entry becomes a contact in the CRM. Exact limits are in the proposal.',
   'service', 'listed', 100000, 50, null, 'services_general', 'ai_fibers', 1, 121),
  ('fiber_invoice_reminders', 'AI Fiber: late invoice reminders', 'A ready-made Simple Fiber. Overdue QuickBooks Online invoices get polite reminder emails until they are paid.',
   'service', 'listed', 100000, 50, null, 'services_general', 'ai_fibers', 1, 122),
  ('fiber_form_replies', 'AI Fiber: drafted replies to website forms', 'A ready-made Standard Fiber. AI drafts a reply to each contact form entry, and a person sends it.',
   'service', 'listed', 200000, 50, null, 'services_general', 'ai_fibers', 1, 131),
  ('fiber_review_replies', 'AI Fiber: drafted replies to Google reviews', 'A ready-made Standard Fiber. AI drafts a reply to each new Google review, and a person approves it.',
   'service', 'listed', 200000, 50, null, 'services_general', 'ai_fibers', 1, 132),
  ('fiber_lead_follow_up', 'AI Fiber: lead reply and follow-up', 'A ready-made Advanced Fiber. Each website lead is sorted, saved in the CRM, answered with a booking link, and followed up twice.',
   'service', 'listed', 450000, 50, null, 'services_general', 'ai_fibers', 1, 141),
  ('software_job_tracker', 'Job tracker app (the base)', 'A ready-made small app to track customers and jobs: 5 screens, up to 10 logins, and Google Calendar. The ready-made base for Custom Software.',
   'service', 'listed', 1000000, 50, null, 'services_general', 'custom_software', 1, 190),
  ('ai_setup', 'Choose and set up your AI', 'We help choose the right AI and set up the account. One time. The AI company''s own fee is paid to them directly.',
   'service', 'listed', 25000, 50, null, 'services_general', 'ai_fibers', 1, 160),
  ('software_small_app', 'Small app (the base)', 'The start of every Custom Software order: one main process, up to 5 screens, team logins and 1 connected app.',
   'service', 'listed', 1000000, 50, null, 'services_general', 'custom_software', 1, 200),
  ('software_client_portal', 'Client portal', 'Added to the small app: customers log in to see their own information.',
   'service', 'listed', 500000, 50, null, 'services_general', 'custom_software', 1, 210),
  ('software_dashboard', 'Live dashboard', 'Added to the small app: one screen with up to 8 numbers or charts.',
   'service', 'listed', 250000, 50, null, 'services_general', 'custom_software', 1, 220),
  ('software_quotes_invoices', 'Quotes to invoices', 'Added to the small app: make a quote, get it accepted, and turn it into an invoice.',
   'service', 'listed', 350000, 50, null, 'services_general', 'custom_software', 1, 230),
  ('software_booking', 'Online booking', 'Added to the small app: customers book a time online.',
   'service', 'listed', 350000, 50, null, 'services_general', 'custom_software', 1, 240),
  ('software_ai_assistant', 'AI assistant in the app', 'Added to the small app: an AI helper that works with the information in the app.',
   'service', 'listed', 400000, 50, null, 'services_general', 'custom_software', 1, 250),
  ('software_team_roles', 'Team roles', 'Added to the small app: up to 4 roles that decide who sees and does what.',
   'service', 'listed', 250000, 50, null, 'services_general', 'custom_software', 1, 260),
  ('software_extra_app', 'Extra connected app', 'Added to the small app: connects one more app that has an official way to connect.',
   'service', 'listed', 100000, 50, null, 'services_general', 'custom_software', 10, 270),
  ('software_more_screens', '3 more screens', 'Added to the small app: 3 screens more. At most twice.',
   'service', 'listed', 250000, 50, null, 'services_general', 'custom_software', 2, 280),
  ('software_old_data', 'Bring in old data', 'Added to the small app: up to 5,000 rows from one clean spreadsheet.',
   'service', 'listed', 75000, 50, null, 'services_general', 'custom_software', 1, 290),
  ('support_small_change', 'Small change', 'Up to 2 hours of changes to something we built, without a care plan.',
   'service', 'listed', 25000, 50, null, 'services_general', 'support', 1, 300),
  ('care_support', 'Support', 'Up to 2 hours of help a month. Extra hours are $125 each, only with your OK.',
   'care_plan', 'listed', 25000, 100, 'month', null, 'care_plan', 1, 310),
  ('care_checkup', 'Checkup + Playbooks', 'Everything in Support, plus weekly checks and ongoing upgrades. The first month is free with a build.',
   'care_plan', 'listed', 50000, 100, 'month', null, 'care_plan', 1, 320),
  ('care_managed', 'Managed Partner', 'Up to 12 hours of work a month.',
   'care_plan', 'listed', 150000, 100, 'month', null, 'care_plan', 1, 330);

-- Exactly what each item is. The sizes without one (Simple, Standard and
-- Advanced Fibers, the small app, extra apps and extra screens) depend on what
-- someone wants built, so the team writes their description first.
update public.offers o set order_spec = s.spec::jsonb from (values
  ('mcc_starter', '{"items": [{"name": "Planning and workspace setup", "cents": 50000}, {"name": "AI agent bots (up to 5)", "cents": 125000}, {"name": "Skills, routines and testing", "cents": 50000}, {"name": "Walkthrough and handoff", "cents": 25000}], "included": ["1 Command Center workspace, set up in your own AI account", "Up to 5 AI agent bots, each listed by name below with the job it does", "For each bot: written instructions, up to 3 skills, and up to 2 routines that run on a schedule", "Connections to apps your AI account already supports, up to 5 apps in total", "A test of each bot with your own examples", "A 60-minute walkthrough by video call for your team, and a written guide"], "needs": ["A kickoff call within 5 business days after your payment clears", "Logins or admin access to the accounts the bots work in, and your own paid AI account", "Answers about how each job is done today, and one person who can approve the work"]}'),
  ('mcc_full', '{"items": [{"name": "Planning and workspace setup", "cents": 150000}, {"name": "AI agent bots", "cents": 550000}, {"name": "Skills, routines and testing", "cents": 200000}, {"name": "Walkthrough and handoff", "cents": 100000}], "included": ["1 Command Center workspace for the whole business, set up in your own AI account", "As many AI agent bots as your business needs during setup, each listed by name with the job it does", "For each bot: written instructions, up to 3 skills, and up to 2 routines that run on a schedule", "Connections to apps your AI account already supports, up to 15 apps in total", "A test of each bot with your own examples", "Two 60-minute walkthroughs by video call for your team, and a written guide"], "needs": ["A kickoff call within 5 business days after your payment clears", "Logins or admin access to the accounts the bots work in, and your own paid AI account", "Answers about how each job is done today, and one person who can approve the work"]}'),
  ('mcc_upgrade', '{"items": [{"name": "Planning and workspace changes", "cents": 25000}, {"name": "More AI agent bots", "cents": 150000}, {"name": "Skills, routines and testing", "cents": 50000}, {"name": "Walkthrough and handoff", "cents": 25000}], "included": ["Your Command Center Starter made into a Full one, in the same AI account. Your current bots stay", "As many more AI agent bots as your business needs during setup, each listed by name with the job it does", "For each new bot: written instructions, up to 3 skills, and up to 2 routines that run on a schedule", "Connections to apps your AI account already supports, up to 15 apps in total with the ones you have", "A test of each new bot with your own examples", "A 60-minute walkthrough by video call for your team, and an updated guide"], "needs": ["A kickoff call within 5 business days after your payment clears", "Logins or admin access to the accounts the bots work in, and your own paid AI account", "Answers about how each job is done today, and one person who can approve the work"]}'),
  ('fiber_web_leads', '{"included": ["1 automation that links 2 apps: 1 contact form on your website and 1 CRM", "For each form entry: a new contact in the CRM, or an update when the email address is already there, plus a note with the full message", "1 notice by email to 1 person when an entry could not be saved", "Limit: up to 500 form entries a month. No AI judgment, and no reply to the lead", "A 30-minute walkthrough by video call, and a one-page guide"], "needs": ["One contact form on your website, made with WordPress (WPForms or Gravity Forms), Squarespace, Wix or Webflow", "An account with HubSpot, Pipedrive or GoHighLevel, with admin access"]}'),
  ('fiber_invoice_reminders', '{"included": ["1 automation that links 2 apps: QuickBooks Online and 1 email account", "A check every business morning for overdue invoices, and up to 3 reminder emails for each one: 3, 10 and 21 days after the due date", "Reminders stop when QuickBooks shows the invoice as paid. You can list customers who never get one", "1 set of 3 email texts, which you approve before it starts", "Limit: up to 200 open invoices at a time. No phone calls, texts or letters", "A 30-minute walkthrough by video call, and a one-page guide"], "needs": ["A QuickBooks Online account, with admin access", "One Gmail or Microsoft 365 mailbox to send from"]}'),
  ('fiber_form_replies', '{"included": ["1 automation that links 3 apps: 1 contact form on your website, 1 AI account and 1 mailbox", "For each form entry: an AI-written reply, saved as a draft in your mailbox. Nothing is sent until a person sends it", "1 set of instructions for the AI: your services, tone, and up to 20 common questions with your answers", "Limit: up to 500 form entries a month, in English", "A 30-minute walkthrough by video call, and a one-page guide"], "needs": ["One contact form on your website, made with WordPress (WPForms or Gravity Forms), Squarespace, Wix or Webflow", "One Gmail or Microsoft 365 mailbox", "Your own paid AI account (Claude, ChatGPT or Gemini)", "Your answers to the common questions"]}'),
  ('fiber_review_replies', '{"included": ["1 automation that links 3 apps: 1 Google Business Profile, 1 AI account and 1 mailbox", "A check for new reviews once a day, and for each one an email to 1 person with the review and an AI-written reply", "The reply is posted on Google only after that person approves it", "1 set of instructions for the AI: your tone, and what it must never say", "Limit: 1 business location, up to 100 reviews a month, in English. Old reviews are not answered", "A 30-minute walkthrough by video call, and a one-page guide"], "needs": ["Owner access to your Google Business Profile, already verified by Google", "One Gmail or Microsoft 365 mailbox", "Your own paid AI account (Claude, ChatGPT or Gemini)"]}'),
  ('fiber_lead_follow_up', '{"included": ["1 automation that links 5 apps: 1 contact form on your website, 1 CRM, 1 AI account, 1 mailbox and 1 Google Calendar", "For each form entry: AI sorts it as ready to buy, needs an answer, or not a fit, and saves it as a contact with that label in the CRM", "Ready to buy and needs an answer: an AI-written first reply with your booking link. You choose if a person approves each reply before it is sent", "Up to 2 follow-up emails, 2 and 5 days later. They stop when the lead answers or a booking is in the calendar", "Not a fit: 1 polite email with a text you approve, and no follow-up", "Limit: up to 500 form entries a month, in English. No phone calls or texts", "A 30-minute walkthrough by video call, and a one-page guide"], "needs": ["One contact form on your website, made with WordPress (WPForms or Gravity Forms), Squarespace, Wix or Webflow", "An account with HubSpot, Pipedrive or GoHighLevel, with admin access", "One Gmail or Microsoft 365 mailbox", "A Google Calendar, and a booking link you already use", "Your own paid AI account (Claude, ChatGPT or Gemini)", "Your rules for who is a good fit"]}'),
  ('ai_setup', '{"included": ["1 video call of up to 45 minutes about what you need AI for, and 1 written recommendation: Claude, ChatGPT or Gemini", "1 account set up in your name, with up to 5 team members invited", "Security settings checked with you: two-step login and how the AI company may use your data", "1 short guide for your team"], "needs": ["A payment card for the AI company''s own fee", "The names and work email addresses of your team members"]}'),
  ('software_job_tracker', '{"included": ["1 web app for computers and phones, for one process: tracking jobs from the first request to done", "5 screens: job list, job page, customer list, week schedule, and team and settings", "Each job has a customer, address, status, date, assigned person, notes, and up to 20 photos or files. Up to 6 statuses, which you name", "Search and filters by status, person and date", "Up to 10 team logins with email and password. Everyone sees and changes the same things", "1 connected app: jobs with a date appear in 1 Google Calendar. Changes made in the calendar do not come back into the app", "Your logo and 1 brand color", "Limit: up to 5,000 jobs and 5,000 customers, in English. Web only, no app store app", "The app in your own hosting account, and its source code", "A 60-minute walkthrough by video call, and a written guide"], "needs": ["Your logo, your job statuses, and the names and email addresses of your team", "A Google Workspace or Gmail account", "A hosting account in your name. We help you open it, and you pay its fees directly"]}'),
  ('software_client_portal', '{"included": ["Your customers log in to the Job tracker app with an emailed link: 2 screens, My jobs and Job details", "They see only their own jobs: status, date, address, and the notes, photos and files you mark as shared", "They can leave a message on a job, and 1 team member gets it by email", "Limit: up to 1,000 customer logins. Customers cannot change a job or pay in the portal"], "needs": ["The email address of each customer who gets a login"]}'),
  ('software_dashboard', '{"included": ["1 screen in the Job tracker app with 8 numbers and charts: open jobs, new jobs this week, jobs done this month, jobs by status, jobs by person, late jobs, average days from request to done, and new customers this month", "The numbers are up to date each time the screen is opened, and can be filtered by date", "Limit: only information already in the app"], "needs": []}'),
  ('software_quotes_invoices', '{"included": ["2 screens in the Job tracker app: quotes and invoices", "Make a quote for a job from a list of up to 200 items with prices, and email it as a link the customer can accept", "Turn an accepted quote into an invoice PDF with 1 click, and mark it as sent or paid by hand", "1 design for quotes and invoices, with your logo and 1 sales tax rate", "Limit: no online payments, and no link to bookkeeping software"], "needs": ["Your item list with prices, your sales tax rate, and your payment terms"]}'),
  ('software_booking', '{"included": ["1 public booking page linked to the Job tracker app, with up to 5 services", "Customers see open times from your working hours and the jobs in the app, and book one. Each booking becomes a new job", "1 confirmation email and 1 reminder email, 24 hours before", "Limit: 1 location and 1 calendar for the whole team. No payments at booking"], "needs": ["Your services with how long each takes, and your working hours"]}'),
  ('software_ai_assistant', '{"included": ["1 chat box in the Job tracker app, for your team only", "It answers questions about the jobs and customers in the app, and drafts an email to a customer. It never sends or changes anything", "Limit: up to 1,000 questions a month, in English. AI can make mistakes, so a person checks its answers"], "needs": ["An AI developer account in your name (Claude, ChatGPT or Gemini). You pay its usage fees directly"]}'),
  ('software_team_roles', '{"included": ["4 roles in the Job tracker app: owner, office, field and view only", "Owner: everything. Office: everything except team and settings. Field: only their own jobs, and they can change status, notes and photos. View only: sees all jobs and changes nothing", "Each team login has 1 role, which an owner can change"], "needs": ["Which person gets which role"]}'),
  ('software_old_data', '{"included": ["1 import of customers and jobs into the Job tracker app from 1 clean spreadsheet, up to 5,000 rows in total", "1 test import that you check first, and then the final one", "Limit: only the fields the app has. Cleaning up the spreadsheet is not included"], "needs": ["1 Excel or CSV file with one row for each customer or job, and a heading for each column"]}'),
  ('support_small_change', '{"included": ["1 change, or several small ones, to something MioDio built for you, up to 2 hours of work in total", "We agree in writing what the change is before we start, and we tell you first if it would take longer than 2 hours"], "needs": ["A written description of the change you want"]}')
) s (key, spec) where o.key = s.key;

-- The standard bots a customer picks from, by name (Rob approved them
-- 2027-01-02). Only when the team has no list of its own yet; it is changed in
-- Team > Settings > Standard bots.
insert into public.standard_bots (name, description, position)
select v.name, v.description, v.position from (values
  ('Lead Responder', 'Drafts a first reply to each new lead and saves the details', 1),
  ('Inbox Sorter', 'Sorts new email by topic and marks what needs an answer today', 2),
  ('Follow-up Writer', 'Drafts follow-up messages to leads and customers who went quiet', 3),
  ('Appointment Assistant', 'Drafts replies about appointment times, using the calendar', 4),
  ('Quote Drafter', 'Drafts quotes from a price list and the customer''s request', 5),
  ('Invoice Reminder', 'Lists late invoices and drafts a polite reminder for each', 6),
  ('Review Replier', 'Drafts replies to online reviews', 7),
  ('Social Post Writer', 'Drafts social media posts in the business''s own voice', 8),
  ('Meeting Note Taker', 'Turns meeting notes or a transcript into a summary and a task list', 9),
  ('Report Builder', 'Puts together a weekly report from the numbers it is given', 10),
  ('Question Answerer', 'Answers the team''s questions from the company''s own documents', 11),
  ('Task Tracker', 'Keeps a list of open tasks and sends a daily reminder of what is due', 12)
) v (name, description, position) where not exists (select 1 from public.standard_bots);

-- The separate price of each part inside a package, saved with every line of a
-- quote, also on proposals the team makes. Worked out from the line's own
-- price, so the parts always add up to it. (The name makes this run after
-- quote_item_guard, which fills in the catalog price.)
alter table public.quote_items add column price_items jsonb check (jsonb_typeof(price_items) = 'array');
create function private.item_prices(p_offer uuid, p_cents bigint) returns jsonb
language sql stable set search_path = '' as $$
  with parts as (
    select x.n, x.part ->> 'name' as name, (x.part ->> 'cents')::bigint as cents, sum((x.part ->> 'cents')::bigint) over () as whole,
           count(*) over () as parts
      from public.offers o, jsonb_array_elements(o.order_spec -> 'items') with ordinality x (part, n)
     where o.id = p_offer
  ), shares as (select n, name, parts, round(cents * p_cents / whole)::bigint as cents from parts)
  -- The last part takes what rounding leaves.
  select jsonb_agg(jsonb_build_object('name', name, 'cents',
           case when n = parts then p_cents - (select coalesce(sum(s.cents), 0) from shares s where s.n < s.parts) else cents end) order by n)
    from shares
$$;
revoke all on function private.item_prices(uuid, bigint) from public, anon, authenticated, service_role;
create function private.quote_item_prices() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  new.price_items := private.item_prices(new.offer_id, new.unit_price_cents);
  return new;
end;
$$;
revoke all on function private.quote_item_prices() from public, anon, authenticated, service_role;
create trigger quote_item_prices before insert or update on public.quote_items for each row execute function private.quote_item_prices();
-- Proposals nobody signed yet get them too. Signed ones stay as they were.
alter table public.quote_items disable trigger user;
update public.quote_items i set price_items = private.item_prices(i.offer_id, i.unit_price_cents)
  from public.quotes q where q.id = i.quote_id and q.status in ('ai_draft', 'draft', 'approved', 'sent');
alter table public.quote_items enable trigger user;

-- ---------------------------------------------------------------------
-- 2. What Rob can change without a programmer (Team > Settings > Orders).
--    The legal texts are not here: they are fixed in src/lib/legal/words.ts.
-- ---------------------------------------------------------------------
insert into public.settings (key, value, description) values
  ('orders',
   jsonb_build_object(
     -- Off until the legal expert has approved the wording and the automatic signature.
     'autoSign', false,
     'starterDays', 10, 'fullDays', 15, 'busyNote', '', 'limitCents', 1500000),
   'Ordering: if MioDio signs by itself, build times and the order size that goes to the team first');

-- ---------------------------------------------------------------------
-- 3. The record of each order
-- ---------------------------------------------------------------------
create table public.orders (
  id                uuid primary key default gen_random_uuid(),
  -- Data retention: the order goes with its agreement, and with its company.
  org_id            uuid references public.organizations (id) on delete cascade,
  quote_id          uuid references public.quotes (id) on delete cascade,
  intake_session_id uuid references public.intake_sessions (id) on delete set null,
  user_id           uuid references auth.users (id) on delete set null,
  channel     text not null check (channel in ('website', 'portal')),
  -- placed: they can sign and pay. needs_price: the team prices it first.
  kind        text not null check (kind in ('placed', 'needs_price')),
  -- [{offer, name, quantity, unit_cents}], with the prices of that moment.
  lines       jsonb not null check (jsonb_typeof(lines) = 'array' and length(lines::text) <= 20000),
  -- What they asked for that is not on the list, and why the team must look.
  unlisted    jsonb not null default '[]' check (jsonb_typeof(unlisted) = 'array' and length(unlisted::text) <= 5000),
  reasons     jsonb not null default '[]' check (jsonb_typeof(reasons) = 'array' and length(reasons::text) <= 2000),
  total_cents bigint not null check (total_cents >= 0),
  -- The bots of a Command Center they chose: [{name, description}].
  bots        jsonb not null default '[]' check (jsonb_typeof(bots) = 'array' and length(bots::text) <= 20000),
  -- Which price list this was: the same list always gives the same version.
  price_list_version text check (length(price_list_version) <= 64),
  -- The chat as it was when they ordered (legal answer A12).
  transcript  jsonb check (jsonb_typeof(transcript) = 'array'),
  buyer_name  text not null check (length(btrim(buyer_name)) between 1 and 100),
  buyer_email text not null check (length(buyer_email) <= 320),
  ip          text check (length(ip) <= 100),
  user_agent  text check (length(user_agent) <= 500),
  reviewed_at timestamptz, -- a team member checked it
  reviewed_by uuid references auth.users (id) on delete set null,
  created_at  timestamptz not null default now()
);
create index orders_org_idx on public.orders (org_id, created_at desc);
create index orders_quote_idx on public.orders (quote_id);
create index orders_session_idx on public.orders (intake_session_id);
create index orders_user_idx on public.orders (user_id);
create index orders_reviewed_by_idx on public.orders (reviewed_by);
create index orders_open_idx on public.orders (created_at desc) where reviewed_at is null;

-- It is a record, so what was ordered never changes. Links may be
-- emptied when the thing they point to is deleted, and the team marks it as
-- checked.
create function private.orders_guard() returns trigger
language plpgsql set search_path = '' as $$
begin
  if (to_jsonb(new) - array['org_id', 'quote_id', 'intake_session_id', 'user_id', 'reviewed_at', 'reviewed_by'])
     is distinct from
     (to_jsonb(old) - array['org_id', 'quote_id', 'intake_session_id', 'user_id', 'reviewed_at', 'reviewed_by'])
     or (new.org_id is distinct from old.org_id and old.org_id is not null and new.org_id is not null)
     or (new.quote_id is distinct from old.quote_id and new.quote_id is not null)
     or (new.intake_session_id is distinct from old.intake_session_id and new.intake_session_id is not null)
     or (new.user_id is distinct from old.user_id and new.user_id is not null) then
    raise exception 'An order is a record and never changes' using errcode = 'check_violation';
  end if;
  return new;
end;
$$;
revoke all on function private.orders_guard() from public, anon, authenticated, service_role;
create trigger orders_guard before update on public.orders for each row execute function private.orders_guard();
-- An order of a visitor we never learned more about goes with their chat.
create function private.orders_with_chat() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  delete from public.orders where intake_session_id = old.id and org_id is null and quote_id is null;
  return old;
end;
$$;
revoke all on function private.orders_with_chat() from public, anon, authenticated, service_role;
create trigger orders_with_chat before delete on public.intake_sessions for each row execute function private.orders_with_chat();
create trigger audit after insert or update or delete on public.orders for each row execute function private.audit_row_change();
insert into private.audit_redacted_columns (table_name, column_name) values
  ('orders', 'buyer_name'), ('orders', 'buyer_email'), ('orders', 'ip'), ('orders', 'user_agent'), ('orders', 'unlisted'), ('orders', 'transcript');

alter table public.orders enable row level security;
revoke all on public.orders from public, anon, authenticated, service_role;
grant select on public.orders to service_role;
-- The address and browser are for a dispute, not for a page.
grant select (id, org_id, quote_id, intake_session_id, channel, kind, lines, unlisted, reasons, total_cents, bots, price_list_version, buyer_name,
              buyer_email, reviewed_at, reviewed_by, created_at) on public.orders to authenticated;
create policy "orders: read" on public.orders for select to authenticated
  using (
    private.works_on_lead(org_id)
    or (org_id is null and (select private.has_permission('settings.manage', null)))
    or exists (select 1 from public.org_members m
                where m.org_id = orders.org_id and m.user_id = (select auth.uid()) and m.status = 'active')
  );
create policy "orders: staff need two-factor" on public.orders as restrictive for all to authenticated
  using (not (select private.is_staff()) or (select private.is_aal2()))
  with check (not (select private.is_staff()) or (select private.is_aal2()));
create policy "orders: read-only while viewing as (insert)" on public.orders as restrictive for insert
  to authenticated with check ((select private.viewing_org()) is null);
create policy "orders: read-only while viewing as (update)" on public.orders as restrictive for update
  to authenticated using ((select private.viewing_org()) is null);
create policy "orders: read-only while viewing as (delete)" on public.orders as restrictive for delete
  to authenticated using ((select private.viewing_org()) is null);

-- "I checked this order": anyone on the team who works with that customer.
create function public.order_reviewed(p_order uuid) returns boolean
language plpgsql security definer set search_path = '' as $$
declare v_org uuid;
begin
  select org_id into v_org from public.orders where id = p_order;
  if not found or (select private.viewing_org()) is not null
     or not (select private.is_staff()) or not (select private.is_aal2())
     or not (private.works_on_lead(v_org) or (v_org is null and private.has_permission('settings.manage', null))) then
    raise exception 'Not allowed' using errcode = 'insufficient_privilege';
  end if;
  update public.orders set reviewed_at = now(), reviewed_by = (select auth.uid()) where id = p_order and reviewed_at is null;
  return found;
end;
$$;
revoke all on function public.order_reviewed(uuid) from public, anon, service_role;
grant execute on function public.order_reviewed(uuid) to authenticated;

-- ---------------------------------------------------------------------
-- 4. Placing an order
--    p_order: {channel, kind, session?, org?, user, lines: [{offer, quantity}],
--              unlisted, reasons, total_cents, title, bots, ip?, user_agent?}
--      session: the chat it came from (must be this user's own).
--      org:     set in the portal: the signed-in customer's own company.
--      total_cents: what they saw. Another total today = refused ("changed").
--    p_buyer: {name, title, email, company, entity, address}; only name and
--      email for an order the team prices first.
--    p_words: {purpose, deliverables, timeline, notIncluded, confirmations,
--              signNote}, from our own files and this price list.
--    p_link:  {hash, sealed, vault_key} of the sign-and-pay link.
--    The rules about what goes together are in src/lib/orders/order.ts. This
--    function makes sure of the money: catalog prices, only what may be
--    ordered, never more than the most allowed or than the order limit.
-- ---------------------------------------------------------------------
create function public.order_place(p_order jsonb, p_buyer jsonb, p_words jsonb, p_quote uuid, p_link jsonb)
returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_kind    text := p_order ->> 'kind';
  v_user    uuid := (p_order ->> 'user')::uuid;
  v_org     uuid := (p_order ->> 'org')::uuid;
  v_email   text := lower(btrim(p_buyer ->> 'email'));
  v_session public.intake_sessions;
  v_lines   jsonb;
  v_bots    jsonb;
  v_found   integer;
  v_bad     boolean;
  v_total   bigint;
  v_limit   bigint;
  v_new     boolean := false;
  v_fresh   boolean := true;
  v_quote   public.quotes%rowtype;
  v_old     public.quotes%rowtype;
  v_deal    uuid;
  v_order   uuid;
begin
  if v_user is null or v_kind is null or v_kind not in ('placed', 'needs_price') or not private.capture_email_ok(v_email)
     or length(btrim(coalesce(p_buyer ->> 'name', ''))) = 0 or jsonb_typeof(p_order -> 'lines') is distinct from 'array' then
    raise exception 'Bad order' using errcode = 'invalid_parameter_value';
  end if;
  perform private.lead_email_lock(v_email);

  -- Whose order it is.
  if p_order ->> 'session' is not null then
    select * into v_session from public.intake_sessions where id = (p_order ->> 'session')::uuid for update;
    if not found or v_session.user_id is distinct from v_user then
      raise exception 'Not this visitor''s chat' using errcode = 'insufficient_privilege';
    end if;
  end if;
  if v_org is not null and not private.user_has_permission(v_user, 'newwork.request', v_org) then
    raise exception 'Not allowed to order for this company' using errcode = 'insufficient_privilege';
  end if;
  if v_org is null and v_session.id is null then
    raise exception 'An order belongs to a chat or a company' using errcode = 'invalid_parameter_value';
  end if;

  -- The lines, at today's catalog prices, in catalog order.
  select jsonb_agg(jsonb_build_object('offer', o.key, 'name', o.name, 'quantity', l.quantity,
                                      'unit_cents', public.offer_current_price_cents(o)) order by o.sort_order),
         count(*), coalesce(bool_or(l.quantity not between 1 and o.order_max or o.offer_type <> 'service' or o.order_spec is null), false),
         coalesce(sum(l.quantity::bigint * public.offer_current_price_cents(o)), 0)
    into v_lines, v_found, v_bad, v_total
    from jsonb_to_recordset(p_order -> 'lines') as l (offer text, quantity integer)
    join public.offers o on o.key = l.offer and o.active and o.order_group is not null;
  if v_found <> jsonb_array_length(p_order -> 'lines')
     or v_found <> (select count(distinct x ->> 'offer') from jsonb_array_elements(p_order -> 'lines') x)
     or (v_kind = 'placed' and (v_bad or v_found = 0)) then
    raise exception 'This cannot be ordered online' using errcode = 'check_violation';
  end if;
  -- A Command Center lists its bots by name: 1 to 5 in Starter, at least 1 in Full.
  v_bots := coalesce(p_order -> 'bots', '[]');
  if v_kind = 'placed' and exists (select 1 from jsonb_array_elements(v_lines) x where x ->> 'offer' like 'mcc\_%')
     and jsonb_array_length(v_bots) not between 1 and (case when v_lines @> '[{"offer": "mcc_starter"}]' then 5 else 100 end) then
    raise exception 'A Command Center needs its bots by name' using errcode = 'check_violation';
  end if;
  if v_total is distinct from (p_order ->> 'total_cents')::bigint then
    return jsonb_build_object('status', 'changed');
  end if;

  if v_kind = 'placed' then
    select coalesce((value ->> 'limitCents')::bigint, 1500000) into v_limit from public.settings where key = 'orders';
    -- $15,000 is the most the portal may sign by itself (legal answer A7), so the setting can only lower it.
    if v_total > least(coalesce(v_limit, 1500000), 1500000) then
      raise exception 'An order of this size goes to the team first' using errcode = 'check_violation';
    end if;
    if exists (select 1 from unnest(array['title', 'company', 'entity', 'address']) k where coalesce(btrim(p_buyer ->> k), '') = '')
       or exists (select 1 from unnest(array['purpose', 'notIncluded', 'signNote']) k where coalesce(btrim(p_words ->> k), '') = '')
       or jsonb_typeof(p_words -> 'confirmations') is distinct from 'array' then
      raise exception 'The agreement needs the buyer''s details' using errcode = 'check_violation';
    end if;
    -- MioDio signs after the payment; no signature to sign with means no sale.
    if public.countersignature_in_use() is null then
      raise exception 'Adopt MioDio''s countersignature before selling online' using errcode = 'check_violation';
    end if;
  end if;

  -- The company: the customer's own, this chat's, their account's, the lead
  -- that waits for them, or (only for a purchase) a new lead.
  v_org := coalesce(v_org, v_session.org_id);
  if v_org is null and v_kind = 'placed' then
    select m.org_id into v_org
      from auth.users u
      join public.org_members m on m.user_id = u.id and m.status = 'active'
      join public.organizations o on o.id = m.org_id
     where lower(u.email) = v_email
     order by o.last_activity_at desc limit 1;
    v_org := coalesce(v_org, private.waiting_lead(v_email));
    if v_org is null then
      insert into public.organizations (name, status) values (left(btrim(p_buyer ->> 'company'), 200), 'lead') returning id into v_org;
      v_new := true;
      perform private.write_audit('chat.purchase_lead', v_org, 'organizations', v_org::text,
        'A lead was created from an order on the website', '{}'::jsonb);
    end if;
  end if;
  if v_org is not null then
    update public.organizations set last_activity_at = now() where id = v_org;
  end if;

  if v_kind = 'placed' then
    perform set_config('app.agreements_server', 'on', true);
    -- The same order, still waiting for a signature: use that one. On the
    -- website a different one replaces it; a customer may have several.
    for v_old in
      select q.* from public.quotes q
       where q.org_id = v_org and q.source = 'buy_online' and q.signer_email = v_email and q.status = 'sent'
       order by q.created_at desc for update
    loop
      if v_quote.id is null and v_old.valid_until >= current_date
         and (v_old.signer_name, v_old.signer_title, v_old.client_legal_name, v_old.client_entity, v_old.client_address)
             is not distinct from
             (p_buyer ->> 'name', p_buyer ->> 'title', p_buyer ->> 'company', p_buyer ->> 'entity', p_buyer ->> 'address')
         and (v_old.purpose, v_old.deliverables, v_old.timeline, v_old.not_included, v_old.sign_note, v_old.confirmations)
             is not distinct from
             (p_words ->> 'purpose', p_words ->> 'deliverables', p_words ->> 'timeline', p_words ->> 'notIncluded', p_words ->> 'signNote',
              p_words -> 'confirmations')
         and (select jsonb_agg(jsonb_build_object('offer', o.key, 'name', o.name, 'quantity', i.quantity, 'unit_cents', i.unit_price_cents)
                               order by o.sort_order)
                from public.quote_items i join public.offers o on o.id = i.offer_id where i.quote_id = v_old.id) = v_lines then
        v_quote := v_old;
        v_fresh := false;
      elsif p_order ->> 'org' is null then
        update public.quotes set status = 'void' where id = v_old.id;
      end if;
    end loop;

    if v_fresh then
      -- They sign the proposal papers (Proposal, NDA and Terms) on the one-link
      -- page, so no contract template is chosen here.
      insert into public.quotes (id, org_id, status, source, title, deposit_percent, valid_until,
                                 purpose, deliverables, timeline, signer_name, signer_email, signer_title,
                                 client_legal_name, client_entity, client_address, not_included, confirmations, sign_note)
      values (p_quote, v_org, 'draft', 'buy_online', left(p_order ->> 'title', 200), 50,
              current_date + 30, p_words ->> 'purpose', p_words ->> 'deliverables', p_words ->> 'timeline',
              p_buyer ->> 'name', v_email, p_buyer ->> 'title', p_buyer ->> 'company', p_buyer ->> 'entity', p_buyer ->> 'address',
              p_words ->> 'notIncluded', p_words -> 'confirmations', p_words ->> 'signNote');
      -- Empty price: the line trigger fills in the catalog price in force.
      insert into public.quote_items (org_id, quote_id, offer_id, description, quantity, position)
      select v_org, p_quote, o.id, o.name, (x.line ->> 'quantity')::integer, x.n - 1
        from jsonb_array_elements(v_lines) with ordinality x (line, n)
        join public.offers o on o.key = x.line ->> 'offer';
      update public.quotes set status = 'sent' where id = p_quote returning * into v_quote;
    end if;
    perform set_config('app.agreements_server', 'off', true);

    if v_fresh then
      if v_quote.total_cents is distinct from v_total then
        raise exception 'The order does not add up' using errcode = 'check_violation';
      end if;
      insert into public.proposal_links (quote_id, org_id, code_hash, code_sealed, vault_key, issued_by)
      values (p_quote, v_org, p_link ->> 'hash', p_link -> 'sealed', p_link ->> 'vault_key', null);
    end if;
  end if;

  -- The record. Ordering again is a new one, also for the same order.
  insert into public.orders (org_id, quote_id, intake_session_id, user_id, channel, kind, lines, unlisted, reasons, total_cents,
                             bots, price_list_version, transcript, buyer_name, buyer_email, ip, user_agent)
  values (v_org, v_quote.id, v_session.id, v_user, p_order ->> 'channel', v_kind, coalesce(v_lines, '[]'),
          coalesce(p_order -> 'unlisted', '[]'), coalesce(p_order -> 'reasons', '[]'), v_total,
          v_bots,
          (select encode(sha256(convert_to(jsonb_agg(jsonb_build_array(o.key, o.name, public.offer_current_price_cents(o), o.order_max, o.order_spec)
                                                     order by o.sort_order, o.key)::text, 'UTF8')), 'hex')
             from public.offers o where o.active and o.order_group is not null),
          v_session.transcript,
          btrim(p_buyer ->> 'name'), v_email, left(p_order ->> 'ip', 100), left(p_order ->> 'user_agent', 500))
  returning id into v_order;

  -- The deal, with a note for the team.
  if v_org is not null and v_fresh then
    v_deal := private.capture_deal_for(v_org);
    if v_deal is null or not exists (select 1 from public.deals d join public.pipeline_stages s
                                      on s.id = d.stage_id where d.id = v_deal and s.outcome = 'open') then
      insert into public.deals (org_id, stage_id, kind, title, source)
      select v_org, s.id, case when o.status = 'lead' then 'lead' else 'upsell' end, left(o.name, 200),
             case when p_order ->> 'channel' = 'website' then 'site_chat' else 'new_work_request' end
        from public.organizations o
        cross join lateral (select ps.id from public.pipeline_stages ps where ps.outcome = 'open'
                             order by (ps.key = 'quote_sent') desc, ps.position limit 1) s
       where o.id = v_org
      returning id into v_deal;
    end if;
    insert into public.crm_activities (deal_id, org_id, kind, body)
    values (v_deal, v_org, 'note', case v_kind
      when 'placed' then format('Ordered without a call: %s. They have the link to sign and pay proposal MD-%s.', v_quote.title, v_quote.proposal_number)
      else 'Put together an order that needs a price from the team first.' end);
  end if;

  -- The chat joins the lead under the same rule as a booking: only when this order made it.
  if v_session.id is not null and v_session.org_id is null then
    update public.intake_sessions
       set email = v_email, last_activity_at = now(),
           contact_name = coalesce(contact_name, btrim(p_buyer ->> 'name')), contact_email = coalesce(contact_email, v_email),
           contact_requested_at = case when v_kind = 'needs_price' then coalesce(contact_requested_at, now()) else contact_requested_at end,
           status = case when status = 'in_progress' then 'finished' else status end
     where id = v_session.id;
    if v_new then
      perform private.chat_to_lead(v_session.id, v_org);
    end if;
  end if;

  return jsonb_build_object('status', v_kind, 'order_id', v_order, 'org_id', v_org, 'quote_id', v_quote.id,
    'proposal_number', v_quote.proposal_number, 'title', v_quote.title, 'total_cents', v_total,
    'valid_until', v_quote.valid_until, 'fresh', v_fresh);
end;
$$;
revoke all on function public.order_place(jsonb, jsonb, jsonb, uuid, jsonb) from public, anon, authenticated;
grant execute on function public.order_place(jsonb, jsonb, jsonb, uuid, jsonb) to service_role;

-- What a company already has from us, for the rules that need it ("upgrade"
-- needs a Starter). Signed orders and paid invoices both count.
create function public.order_owned(p_org uuid) returns text[]
language sql stable security definer set search_path = '' as $$
  select coalesce(array_agg(distinct o.key), '{}')
    from public.offers o
   where o.id in (select i.offer_id from public.quote_items i join public.quotes q on q.id = i.quote_id
                   where q.org_id = p_org and q.status = 'accepted' and not coalesce(q.is_test, false)
                  union
                  select x.offer_id from public.invoice_items x join public.invoices v on v.id = x.invoice_id
                   where v.org_id = p_org and v.status = 'paid')
$$;
revoke all on function public.order_owned(uuid) from public, anon, authenticated;
grant execute on function public.order_owned(uuid) to service_role;
