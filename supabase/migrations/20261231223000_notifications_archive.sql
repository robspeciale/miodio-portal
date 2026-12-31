-- Notifications: archiving, marking unread again, and a fast "unread first"
-- order, for the bell's dropdown and the full Notifications page.
--
-- Nothing is ever deleted here: "archive" only moves a notification out of
-- the main list, so a security notice can always be found again.
-- Only adds things, so the portal version before this one keeps working.

-- When the person moved it out of their list. Empty: still in the list.
alter table public.notifications add column archived_at timestamptz;

-- True until it is read. The database keeps it in step with read_at by
-- itself; it exists so the list can be sorted with unread ones first.
alter table public.notifications
  add column unread boolean not null generated always as (read_at is null) stored;

-- The two orders the screens use: newest first (id breaks a tie), and
-- unread first, then newest.
create index notifications_newest_idx on public.notifications (user_id, created_at desc, id desc)
  where in_app;
create index notifications_unread_first_idx on public.notifications (user_id, unread desc, created_at desc, id desc)
  where in_app and archived_at is null;

-- The first index above replaces nothing for rows with in_app = false, so
-- the older notifications_user_idx stays.

-- A person may change exactly two things about their own notifications: when
-- it was read (allowed since 20261208000900) and when it was archived. The
-- existing row rule still limits this to their own rows.
grant update (archived_at) on public.notifications to authenticated;
