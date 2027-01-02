-- =====================================================================
-- The proposal agreement's new name (launch answers, A3)
--
-- The agreement between MioDio and a client is now called the "Nondisclosure
-- Agreement", not the "Mutual NDA". This row only NAMES the agreement record
-- that proposals use; the words people sign are in the code.
--
-- A template in use can never be reworded (private.contract_template_guard),
-- so this saves the new name as the next version and switches to it. The old
-- version retires by itself, and agreements signed before keep pointing at it.
-- =====================================================================
insert into public.contract_templates (key, title, body, status) values
('miodio_proposal', 'MioDio Proposal, Nondisclosure Agreement and Terms of Service',
 'Built for each proposal on its link page: the Proposal, the MioDio Nondisclosure Agreement and the MioDio Terms of Service, signed together with one electronic signature (src/lib/agreements/proposal-docs.ts).',
 'draft');

update public.contract_templates set status = 'active'
 where key = 'miodio_proposal' and status = 'draft'
   and title = 'MioDio Proposal, Nondisclosure Agreement and Terms of Service';
