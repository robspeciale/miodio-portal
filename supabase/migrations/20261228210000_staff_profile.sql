-- =====================================================================
-- A Profile page for team members (asked for by Rob, 2026-12-28).
--
-- What this file sets up, in plain words:
--
--   1. public.staff_photos        one small picture per team member, used as
--                                 the round picture at the top right of the
--                                 team portal. You can read only your own.
--   2. public.save_my_profile     changes your own name and photo.
--
-- Why a function: until now only superadmins could change a team member's
-- row, because that row also holds the role. This function lets every team
-- member change their own NAME, and nothing else in that row.
-- =====================================================================

-- ---------------------------------------------------------------------
-- 1. The photos
-- ---------------------------------------------------------------------

create table public.staff_photos (
  user_id    uuid primary key references public.staff_members (user_id) on delete cascade,
  -- The picture written out as text ("data:image/jpeg;base64,..."). The
  -- browser makes it 192 by 192 pixels first, about 10 to 20 KB. Only JPEG
  -- is accepted: every JPEG starts with "/9j/" in this form.
  photo      text not null check (length(photo) <= 90000 and photo ~ '^data:image/jpeg;base64,/9j/[A-Za-z0-9+/]+={0,2}$'),
  updated_at timestamptz not null default now()
);

revoke all on public.staff_photos from public, anon, authenticated, service_role;
-- Read only. Writing goes through the function below.
grant select on public.staff_photos to authenticated;

alter table public.staff_photos enable row level security;
create policy "staff_photos: read own" on public.staff_photos for select to authenticated
  using (user_id = (select auth.uid()) and (select private.is_staff()));

-- The same two safety locks as on every other table.
create policy "staff_photos: staff need two-factor" on public.staff_photos as restrictive for all to authenticated
  using (not (select private.is_staff()) or (select private.is_aal2()))
  with check (not (select private.is_staff()) or (select private.is_aal2()));
create policy "staff_photos: read-only while viewing as (insert)" on public.staff_photos as restrictive for insert
  to authenticated with check ((select private.viewing_org()) is null);
create policy "staff_photos: read-only while viewing as (update)" on public.staff_photos as restrictive for update
  to authenticated using ((select private.viewing_org()) is null);
create policy "staff_photos: read-only while viewing as (delete)" on public.staff_photos as restrictive for delete
  to authenticated using ((select private.viewing_org()) is null);

-- A face is personal: if this table is ever audited, the audit log says that
-- the photo changed, never what it looked like.
insert into private.audit_redacted_columns (table_name, column_name) values ('staff_photos', 'photo');

-- ---------------------------------------------------------------------
-- 2. Save your own name and photo
-- ---------------------------------------------------------------------

-- p_name          the new name (1 to 120 letters)
-- p_photo         a new photo, or null to leave the photo alone
-- p_remove_photo  true to take the photo away
-- Only for team members after two-factor, and not while viewing as a client.
-- The name change is written to the audit log by the table's own trigger.
create function public.save_my_profile(p_name text, p_photo text default null, p_remove_photo boolean default false)
returns void
language plpgsql security definer set search_path = ''
as $$
declare
  v_me   uuid := (select auth.uid());
  v_name text := btrim(coalesce(p_name, ''));
begin
  if (select private.viewing_org()) is not null
     or not (select private.is_staff()) or not (select private.is_aal2()) then
    raise exception 'Not allowed to change this profile' using errcode = 'insufficient_privilege';
  end if;
  if length(v_name) not between 1 and 120 then
    raise exception 'The name must be 1 to 120 letters' using errcode = 'check_violation';
  end if;

  update public.staff_members set full_name = v_name where user_id = v_me and full_name <> v_name;
  -- Messages and approvals show the name kept in "profiles", so keep it the same.
  update public.profiles set display_name = v_name, updated_at = now()
   where user_id = v_me and display_name is distinct from v_name;

  if p_remove_photo then
    delete from public.staff_photos where user_id = v_me;
  elsif p_photo is not null then
    insert into public.staff_photos (user_id, photo) values (v_me, p_photo)
    on conflict (user_id) do update set photo = excluded.photo, updated_at = now();
  end if;
end;
$$;

revoke all on function public.save_my_profile(text, text, boolean) from public, anon;
grant execute on function public.save_my_profile(text, text, boolean) to authenticated;
