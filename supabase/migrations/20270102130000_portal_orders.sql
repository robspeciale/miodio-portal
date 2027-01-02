-- =====================================================================
-- Ordering from inside the portal (Rob, 2027-01-02: "Every customer's chat
-- stays with them"). Two things the new-work page needs:
--   1. my_chats()    every chat of the signed-in person, also the ones from
--                    before they had a login;
--   2. ask_person()  a message to the team where no AI answers.
-- The orders themselves go through order_place() (20270102120000).
-- =====================================================================

-- 1. A chat is theirs when they had it while signed in, or when it holds
--    their email address and they proved they own that address. Anyone can
--    type someone else's address, so this only ever shows the chat to the
--    owner of the address: it gives the chat no place in their company, and a
--    chat that belongs to another real account is never shown.
create function public.my_chats()
returns table (id uuid, created_at timestamptz, last_activity_at timestamptz, org_id uuid, own boolean, transcript jsonb)
language sql stable security definer set search_path = ''
as $$
  select s.id, s.created_at, s.last_activity_at, s.org_id, s.user_id is not distinct from me.id, s.transcript
    from auth.users me
    join public.intake_sessions s
      on s.user_id = me.id
      or (me.email_confirmed_at is not null
          -- A confirmed address decides; otherwise the one they left last.
          and lower(me.email) = lower(case when s.email_confirmed_at is not null then s.email else coalesce(s.contact_email, s.email) end)
          and not exists (select 1 from auth.users o
                           where o.id = s.user_id and o.id <> me.id and o.email_confirmed_at is not null))
   where me.id = (select auth.uid()) and jsonb_array_length(s.transcript) > 0
   order by s.last_activity_at desc
   limit 50
$$;
revoke all on function public.my_chats() from public, anon, authenticated, service_role;
grant execute on function public.my_chats() to authenticated;

-- 2. They asked for a person, so the AI Assistant stays out of this
--    conversation from the first message on. (A client may not set
--    assistant_on, which is why this is a function.)
create function public.ask_person(p_org uuid, p_subject text, p_body text) returns uuid
language plpgsql security definer set search_path = ''
as $$
declare
  v_thread uuid;
begin
  if (select private.is_staff()) or not private.has_permission('messages.use', p_org) then
    raise exception 'Not allowed to write for this company' using errcode = 'insufficient_privilege';
  end if;
  insert into public.threads (org_id, subject, assistant_on, created_by)
  values (p_org, left(btrim(p_subject), 200), false, (select auth.uid())) returning id into v_thread;
  insert into public.messages (org_id, thread_id, kind, author_id, body)
  values (p_org, v_thread, 'client', (select auth.uid()), p_body);
  return v_thread;
end;
$$;
revoke all on function public.ask_person(uuid, text, text) from public, anon, authenticated, service_role;
grant execute on function public.ask_person(uuid, text, text) to authenticated;
