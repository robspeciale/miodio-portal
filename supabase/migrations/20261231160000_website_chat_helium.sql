-- The website chat answers with Gemini Helium (Rob, 2026-12-31).
--
-- In the test of 2026-12-31 (the same made-up sales chat, 15 answers for each
-- model) Helium was the fastest and the cheapest, with a score close to
-- Gemini 4 Neon. The backup stays Claude Opus 5.5. The other jobs keep their
-- models. It can be changed again in Team > AI.

-- 1. Add the model with Google's prices: $1.50 in, $7.50 out and $0.075 for
--    input read from the cache, per million tokens. If someone already added
--    it on the Models page, their row stays as it is.
insert into public.llm_models
  (provider, api_model_id, name, input_micro_usd, output_micro_usd, cached_micro_usd, prices_checked_on)
values ('google', 'gemini-helium', 'Gemini Helium', 1500000, 7500000, 75000, '2026-12-31')
on conflict (provider, api_model_id) do nothing;

-- 2. Let the website chat use it.
update public.llm_assignments
   set model_id = (select id from public.llm_models where provider = 'google' and api_model_id = 'gemini-helium'),
       updated_by = null
 where job = 'intake_chat';
