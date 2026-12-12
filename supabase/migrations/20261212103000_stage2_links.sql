-- =====================================================================
-- Stage 2 links between parts that were built side by side.
--
-- The billing tables (20261212100100) were written before the quotes table
-- (20261212101000) existed, so invoices.quote_id could not point at it yet.
-- Now both exist, so the database makes sure a deposit invoice always
-- belongs to a real quote. If a quote is ever removed, its invoices keep
-- their money records and simply lose the link.
-- =====================================================================
alter table public.invoices
  add constraint invoices_quote_fk foreign key (quote_id)
  references public.quotes (id) on delete set null;
