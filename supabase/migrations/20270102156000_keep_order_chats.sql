-- The clean-up of old website chats (20270102102000) leaves a chat alone that
-- an order or a paid Strategy Session came from: the chat is part of the record
-- of that order (the legal answer A12). An unpaid Strategy Session of nobody we
-- know still goes with its chat (20270102140000). Only the last lines are new.
create or replace function private.expired_chats(p_at timestamptz) returns table (id uuid, has_contact boolean)
language sql stable security definer set search_path = ''
as $$
  select s.id, c.has_contact
    from public.intake_sessions s
    cross join lateral (select private.chat_has_contact(s) as has_contact) c
   -- Nothing younger than the shorter period: skips reading most chats.
   where s.last_activity_at < p_at - least(private.retention_period('anonymous_chats'), private.retention_period('contact_chats'))
     and greatest(s.last_activity_at, s.contact_requested_at)
         < p_at - private.retention_period(case when c.has_contact then 'contact_chats' else 'anonymous_chats' end)
     and s.org_id is null
     and not private.is_reachable_user(s.user_id)
     and not exists (select 1 from public.bookings b where b.intake_session_id = s.id)
     and not exists (select 1 from public.deals d where d.intake_session_id = s.id)
     and not exists (select 1 from public.quotes q where q.intake_session_id = s.id)
     and not exists (select 1 from public.orders o where o.intake_session_id = s.id)
     and not exists (select 1 from public.session_orders so where so.intake_session_id = s.id
                        and (so.status <> 'open' or so.org_id is not null))
$$;
