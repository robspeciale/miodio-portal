-- MioDio's own booking calendar (Rob, 2026-12-23: no Cal.com, no outside
-- subscription, in step with Google Calendar).
--
-- What this file sets up:
--   1. bookings            new columns for calls booked in the portal itself,
--                          and a lock so one person can never have two calls
--                          at the same time
--   2. calendar_connections which team members connected their Google
--                          Calendar (the key to it is sealed like a saved login)
--   3. settings            the "booking_calendar" row: open hours, call
--                          length, break, shortest notice
--   4. calendar_change_booking   moves or cancels a call
--
-- A call booked in the portal has cal_event_type_id = 'portal'. Its
-- cal_booking_uid is 32 random hex letters and digits: also the event's id
-- in Google Calendar, and the secret part of the visitor's own
-- "change or cancel" link (/book/<uid>).
-- Tests: tests/db/booking-calendar.test.ts.

-- ---------------------------------------------------------------------
-- 1. Bookings
-- ---------------------------------------------------------------------
create extension if not exists btree_gist with schema extensions;

alter table public.bookings
  add column attendee_time_zone text check (length(attendee_time_zone) <= 64),
  add column meet_url           text check (meet_url ~ '^https://meet\.google\.com/[a-z0-9/?=&_-]{1,200}$'),
  -- When Google Calendar was last told about this call. Empty: it still has
  -- to be told (new, moved or cancelled), and the calendar job tries again.
  add column google_synced_at   timestamptz,
  add column reminded_day_at    timestamptz,  -- the "tomorrow" email went out
  add column reminded_hour_at   timestamptz;  -- the "soon" email went out

-- Two visitors can press "Book" in the same instant. The database itself
-- refuses the second one: no two live calls of one host may overlap.
alter table public.bookings add constraint bookings_no_double_booking
  exclude using gist (host_id with =, tstzrange(starts_at, ends_at) with &&)
  where (cal_event_type_id = 'portal' and status in ('held', 'confirmed'));

create index bookings_calendar_idx on public.bookings (starts_at) where cal_event_type_id = 'portal';

-- ---------------------------------------------------------------------
-- 2. Connected Google Calendars. Only the server (secret key) reads or
--    writes this table; the browser never gets near it.
-- ---------------------------------------------------------------------
create table public.calendar_connections (
  user_id      uuid primary key references public.staff_members (user_id) on delete cascade,
  google_email text not null check (length(google_email) <= 320),
  sealed       jsonb not null,            -- Google's refresh token, sealed (src/lib/crypto/seal.ts)
  sealed_key   text not null check (length(sealed_key) = 64), -- fingerprint of the vault key that sealed it
  takes_calls  boolean not null default true,  -- visitors can be booked with this person
  broken_at    timestamptz,               -- Google stopped accepting the key: connect again
  connected_at timestamptz not null default now()
);
alter table public.calendar_connections enable row level security;
revoke all on public.calendar_connections from public, anon, authenticated, service_role;
grant select, insert, update, delete on public.calendar_connections to service_role;

-- Only our server reads this table (no policy lets anyone else in), but every
-- table carries the same two safety locks: staff need two-factor, and nothing
-- changes while viewing as a client.
create policy "calendar_connections: staff need two-factor" on public.calendar_connections as restrictive for all
  to authenticated
  using (not (select private.is_staff()) or (select private.is_aal2()))
  with check (not (select private.is_staff()) or (select private.is_aal2()));
create policy "calendar_connections: read-only while viewing as (insert)" on public.calendar_connections
  as restrictive for insert to authenticated with check ((select private.viewing_org()) is null);
create policy "calendar_connections: read-only while viewing as (update)" on public.calendar_connections
  as restrictive for update to authenticated using ((select private.viewing_org()) is null);
create policy "calendar_connections: read-only while viewing as (delete)" on public.calendar_connections
  as restrictive for delete to authenticated using ((select private.viewing_org()) is null);

-- The audit log records that these changed, never what they hold. The uid
-- too: for our own bookings it is the visitor's secret link.
insert into private.audit_redacted_columns (table_name, column_name) values
  ('bookings', 'attendee_time_zone'), ('bookings', 'meet_url'), ('bookings', 'cal_booking_uid'),
  ('calendar_connections', 'sealed'), ('calendar_connections', 'sealed_key');

-- ---------------------------------------------------------------------
-- 3. Open hours and rules. No hours yet, so nothing can be booked until the
--    team paints them on Team > Calendar > Open hours.
--    hours: weekday (1 = Monday) to a list of [from, to] in minutes after
--    midnight, New York time, for example {"1": [[600, 750]]} = Mon 10-12:30.
-- ---------------------------------------------------------------------
insert into public.settings (key, value, description) values
  ('booking_calendar',
   '{"hours": {}, "minutes": 20, "gap": 10, "noticeHours": 24, "daysAhead": 21}',
   'Booking calendar: open hours (New York time), call length, break between calls, shortest notice, how far ahead');

-- ---------------------------------------------------------------------
-- 4. Moving or cancelling a call
--    p_from    the start time the caller saw. When the call has moved since,
--              nothing changes and the answer is false.
--    p_starts  the new start (with p_ends); empty = cancel the call.
--    p_by      who did it, for the note on the deal ("the visitor", ...).
--    p_author  the team member, when one did it.
--    p_in_google  true when the change came FROM Google Calendar, so
--              Google does not have to be told.
-- ---------------------------------------------------------------------
create function public.calendar_change_booking(
  p_booking uuid, p_from timestamptz, p_starts timestamptz, p_ends timestamptz,
  p_by text, p_author uuid default null, p_in_google boolean default false
) returns boolean
language plpgsql security definer set search_path = ''
as $$
declare
  v_booking public.bookings;
  v_deal    uuid;
  v_words   constant text := 'YYYY-MM-DD HH12:MI AM';
begin
  select * into v_booking from public.bookings
   where id = p_booking and cal_event_type_id = 'portal' for update;
  if not found or v_booking.status not in ('held', 'confirmed') or v_booking.starts_at <> p_from then
    return false;
  end if;

  if p_starts is null then
    update public.bookings
       set status = case status when 'held' then 'released' else 'cancelled' end,
           google_synced_at = case when p_in_google then now() end
     where id = p_booking;
    -- The chat it came from may book another time straight away.
    update public.intake_sessions set review_claimed_at = null where id = v_booking.intake_session_id;
  else
    update public.bookings
       set starts_at = p_starts, ends_at = p_ends,
           google_synced_at = case when p_in_google then now() end,
           reminded_day_at = null, reminded_hour_at = null
     where id = p_booking;
  end if;

  v_deal := private.capture_deal_for(v_booking.org_id);
  if v_deal is not null then
    insert into public.crm_activities (deal_id, org_id, kind, body, author_id)
    values (v_deal, v_booking.org_id, 'note',
            'Call on ' || to_char(v_booking.starts_at at time zone 'America/New_York', v_words)
            || case when p_starts is null then ' cancelled'
                    else ' moved to ' || to_char(p_starts at time zone 'America/New_York', v_words) end
            || ' (Eastern Time) by ' || left(p_by, 100) || '.',
            p_author);
  end if;
  return true;
end;
$$;
revoke all on function public.calendar_change_booking(uuid, timestamptz, timestamptz, timestamptz, text, uuid, boolean)
  from public, anon, authenticated, service_role;
grant execute on function public.calendar_change_booking(uuid, timestamptz, timestamptz, timestamptz, text, uuid, boolean)
  to service_role;
