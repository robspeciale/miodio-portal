-- =====================================================================
-- Sign-in token claims: who is on the team
--
-- Supabase Auth calls this function (a "Custom Access Token hook") every
-- time it hands out a sign-in token. It adds one small claim:
--
--   "portal": {
--     "staff_role": "superadmin" | "admin" | "manager" | null,
--     "has_2fa": true | false
--   }
--
-- staff_role comes from public.staff_members (active team members only).
-- has_2fa says whether the person has a verified authenticator app (TOTP),
-- from Supabase Auth's own auth.mfa_factors table. The token is signed by
-- Supabase, so the portal's proxy (src/proxy.ts) can tell team members from
-- clients, and who still has to set up or enter a code, without asking the
-- database or Supabase Auth on every page.
--
-- This claim only decides which screens to SHOW. The real guard stays in
-- the database: its row-level security reads staff_members itself and hides
-- every row from staff until they pass two-factor.
--
-- Rules from Supabase's "Custom Access Token Hook" guide, followed here:
--   * the function takes the event (jsonb) and returns it, changing only
--     event.claims, and never removes a required claim;
--   * Supabase Auth runs it as the role supabase_auth_admin, so that role,
--     and only that role, may call it;
--   * supabase_auth_admin needs to read the table, through its own policy.
--     (It already owns auth.mfa_factors, so that table needs no grant.)
--
-- Switched on in supabase/config.jsonc (auth.hook.custom_access_token) for
-- local work, and in the dashboard (Authentication > Hooks) on the real project.
-- =====================================================================

create function public.custom_access_token_hook(event jsonb) returns jsonb
language plpgsql stable set search_path = ''
as $$
declare
  v_user uuid := (event ->> 'user_id')::uuid;
  v_role public.staff_role;
  v_has_2fa boolean;
begin
  -- The person the token is for. Inactive team members count as non-staff.
  select s.role into v_role
    from public.staff_members s
   where s.user_id = v_user
     and s.active;

  -- A verified authenticator app? (Unfinished setups do not count.)
  select exists (
    select 1 from auth.mfa_factors f
     where f.user_id = v_user
       and f.factor_type = 'totp'
       and f.status = 'verified'
  ) into v_has_2fa;

  -- Add (or replace) only our own claim; every other claim stays as it was.
  return jsonb_set(
    event,
    '{claims,portal}',
    jsonb_build_object(
      'staff_role', v_role,   -- null when not on the team
      'has_2fa', v_has_2fa
    )
  );
end;
$$;

-- Only Supabase Auth may run it. Supabase gives new functions in public to
-- the API roles by default, so take that away explicitly.
grant usage on schema public to supabase_auth_admin;
grant execute on function public.custom_access_token_hook(jsonb) to supabase_auth_admin;
revoke execute on function public.custom_access_token_hook(jsonb)
  from public, anon, authenticated, service_role;

-- Supabase Auth may read just the three columns the hook needs, nothing else,
-- and may never change the table.
grant select (user_id, role, active) on public.staff_members to supabase_auth_admin;
create policy "staff: sign-in tokens read roles" on public.staff_members
  as permissive for select to supabase_auth_admin
  using (true);
