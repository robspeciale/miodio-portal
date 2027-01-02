-- =====================================================================
-- The MioDio Command Center prices rise by themselves at 12:00 AM Eastern
-- on March 31, 2027 (the approved legal answer A11, and the prices Rob
-- approved on 2027-01-02):
--                       until then   from then on
--   Starter             $2,500       $5,000
--   Full                $5,000       $10,000
--   Starter to Full     $2,500       $5,000
-- The founding price ends at that moment for every offer and can't be
-- extended: the moment is fixed here and in src/lib/billing/founding.ts. A
-- later sale is a new promotion of its own.
-- Applied before the code. Until the switch every price stays as it is.
-- =====================================================================
create function public.founding_ends() returns timestamptz
language sql stable set search_path = '' as $$ select timestamptz '2027-03-31 00:00:00 America/New_York' $$;

create or replace function public.offer_current_price_cents(o public.offers) returns integer
language sql stable set search_path = ''
as $$ select case when now() < public.founding_ends() then coalesce(o.founding_price_cents, o.list_price_cents) else o.list_price_cents end $$;

update public.offers o set list_price_cents = v.list, founding_price_cents = v.founding
  from (values ('mcc_starter', 500000, 250000), ('mcc_full', 1000000, 500000), ('mcc_upgrade', 500000, 250000)) v (key, list, founding)
 where o.key = v.key;

-- An order signed before that moment keeps its price. One that is not signed
-- by then has expired, so the founding price is never extended.
create function private.quote_founding_price() returns trigger
language plpgsql security definer set search_path = '' as $$
declare
  v_ends constant timestamptz := public.founding_ends();
begin
  if new.status not in ('approved', 'sent', 'accepted') or new.status = old.status or new.created_at >= v_ends
     or not exists (select 1 from public.quote_items i join public.offers o on o.id = i.offer_id
                     where i.quote_id = new.id and i.unit_price_cents = o.founding_price_cents and o.founding_price_cents < o.list_price_cents) then
    return new;
  end if;
  if new.status = 'accepted' then
    if now() >= v_ends then
      raise exception 'This proposal has expired' using errcode = 'check_violation';
    end if;
  else
    new.valid_until := least(new.valid_until, (v_ends at time zone 'America/New_York')::date);
  end if;
  return new;
end;
$$;
revoke all on function private.quote_founding_price() from public, anon, authenticated, service_role;
-- "zz": after the other triggers, which set the date it is valid until.
create trigger zz_founding_price before update of status on public.quotes for each row execute function private.quote_founding_price();
