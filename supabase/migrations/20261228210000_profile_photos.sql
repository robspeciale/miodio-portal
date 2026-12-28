-- =====================================================================
-- Profile pages and photos for everyone: the team and clients
-- (asked for by Rob, 2026-12-28).
--
-- What this file sets up, in plain words:
--
--   1. public.profile_photos      one small picture per person, shown next
--                                 to their messages and in lists of people.
--   2. public.save_my_profile     changes your own name and photo.
--
-- Who can see whose photo:
--   * everyone sees their own;
--   * the team sees everyone's (it can already read everyone's name);
--   * a client sees the people of their own company, and the team members
--     who look after that company or have written to it. Never the people of
--     another client.
--
-- Why a function for saving: a team member's row also holds their role, so
-- only superadmins may change it. This function lets every team member
-- change their own NAME, and nothing else in that row.
-- =====================================================================

-- ---------------------------------------------------------------------
-- 1. The photos
-- ---------------------------------------------------------------------

create table public.profile_photos (
  user_id    uuid primary key references auth.users (id) on delete cascade,
  -- The picture written out as text ("data:image/jpeg;base64,..."). The
  -- browser makes it 192 by 192 pixels first, about 10 to 20 KB. Only JPEG
  -- is accepted: every JPEG starts with "/9j/" in this form.
  photo      text not null check (length(photo) <= 90000 and photo ~ '^data:image/jpeg;base64,/9j/[A-Za-z0-9+/]+={0,2}$'),
  updated_at timestamptz not null default now()
);

-- Is this person a team member the signed-in client deals with? That means
-- an active team member who is assigned to the client's company, or who wrote
-- a message or an approval comment the client can read. A team-only note does
-- not count, so a photo never hints that such a note exists.
create function private.is_my_team_contact(p_user uuid) returns boolean
language sql stable security definer set search_path = ''
as $$
  select exists (select 1 from public.staff_members s where s.user_id = p_user and s.active)
     and (
       exists (select 1 from public.org_assignments a
                where a.staff_user_id = p_user and a.org_id in (select private.my_org_ids()))
       or exists (select 1 from public.messages m
                   where m.author_id = p_user and m.kind = 'staff' and not m.is_internal_note
                     and m.org_id in (select private.my_org_ids()))
       or exists (select 1 from public.approval_comments c
                   where c.author_id = p_user and c.org_id in (select private.my_org_ids()))
     )
$$;
revoke all on function private.is_my_team_contact(uuid) from public, anon, service_role;
grant execute on function private.is_my_team_contact(uuid) to authenticated;

revoke all on public.profile_photos from public, anon, authenticated, service_role;
-- Read only. Writing goes through the function below.
grant select on public.profile_photos to authenticated;

alter table public.profile_photos enable row level security;
create policy "profile_photos: read" on public.profile_photos for select to authenticated
  using (
    user_id = (select auth.uid())
    or (select private.is_staff())
    -- Someone at your own company.
    or exists (select 1 from public.org_members m
                where m.user_id = profile_photos.user_id and m.status = 'active'
                  and m.org_id in (select private.my_org_ids()))
    or private.is_my_team_contact(user_id)
  );

-- The same two safety locks as on every other table.
create policy "profile_photos: staff need two-factor" on public.profile_photos as restrictive for all to authenticated
  using (not (select private.is_staff()) or (select private.is_aal2()))
  with check (not (select private.is_staff()) or (select private.is_aal2()));
create policy "profile_photos: read-only while viewing as (insert)" on public.profile_photos as restrictive for insert
  to authenticated with check ((select private.viewing_org()) is null);
create policy "profile_photos: read-only while viewing as (update)" on public.profile_photos as restrictive for update
  to authenticated using ((select private.viewing_org()) is null);
create policy "profile_photos: read-only while viewing as (delete)" on public.profile_photos as restrictive for delete
  to authenticated using ((select private.viewing_org()) is null);

-- A face is personal: if this table is ever audited, the audit log says that
-- the photo changed, never what it looked like.
insert into private.audit_redacted_columns (table_name, column_name) values ('profile_photos', 'photo');

-- ---------------------------------------------------------------------
-- 2. Save your own name and photo
-- ---------------------------------------------------------------------

-- p_name          the new name (1 to 120 letters)
-- p_photo         a new photo, or null to leave the photo alone
-- p_remove_photo  true to take the photo away
-- For everyone with an account. Refused for a team member before two-factor,
-- while viewing as a client, and for website visitors who only have a
-- temporary account from the chat. It only ever changes your own rows.
create function public.save_my_profile(p_name text, p_photo text default null, p_remove_photo boolean default false)
returns void
language plpgsql security definer set search_path = ''
as $$
declare
  v_me   uuid := (select auth.uid());
  v_name text := btrim(coalesce(p_name, ''));
begin
  if v_me is null
     or (select private.viewing_org()) is not null
     or ((select private.is_staff()) and not (select private.is_aal2()))
     or coalesce(((select auth.jwt()) ->> 'is_anonymous')::boolean, false) then
    raise exception 'Not allowed to change this profile' using errcode = 'insufficient_privilege';
  end if;
  if length(v_name) not between 1 and 120 then
    raise exception 'The name must be 1 to 120 letters' using errcode = 'check_violation';
  end if;

  -- Team members only: clients have no row here, so nothing happens for them.
  -- The change is written to the audit log by the table's own trigger.
  update public.staff_members set full_name = v_name where user_id = v_me and full_name <> v_name;
  -- The name shown next to messages and approvals.
  insert into public.profiles (user_id, display_name) values (v_me, v_name)
  on conflict (user_id) do update set display_name = excluded.display_name, updated_at = now()
    where profiles.display_name is distinct from excluded.display_name;

  if p_remove_photo then
    delete from public.profile_photos where user_id = v_me;
  elsif p_photo is not null then
    insert into public.profile_photos (user_id, photo) values (v_me, p_photo)
    on conflict (user_id) do update set photo = excluded.photo, updated_at = now();
  end if;
end;
$$;

revoke all on function public.save_my_profile(text, text, boolean) from public, anon;
grant execute on function public.save_my_profile(text, text, boolean) to authenticated;
