-- =====================================================================
-- Does the signed-in person have a password?
--
-- People can sign in three ways: email and password, an emailed link, or
-- Google. Someone who only ever used a link (for example a lead who came
-- from the site chat) has no password yet. Right after such a sign-in the
-- portal offers, once, to add one (src/app/auth/callback/route.ts); the
-- person may say "Not now".
--
-- Supabase keeps the password (as a one-way scrambled value) in
-- auth.users.encrypted_password, which the API cannot read. This function
-- answers only yes or no, and only about the person asking: never the
-- stored value, never anyone else.
-- The test is tests/db/password-status.test.ts.
-- =====================================================================
create function public.my_password_status()
returns boolean
language sql stable security definer set search_path = ''
as $$
  -- true: a password is set. false: none, or nobody is signed in.
  select coalesce(
    (select coalesce(u.encrypted_password, '') <> ''
       from auth.users u
      where u.id = (select auth.uid())),
    false)
$$;

-- Only signed-in people may ask (Supabase lets everyone call a new public
-- function unless told not to).
revoke all on function public.my_password_status() from public, anon, service_role;
grant execute on function public.my_password_status() to authenticated;
