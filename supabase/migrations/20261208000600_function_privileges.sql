-- =====================================================================
-- Tighten who may run the private helper functions.
--
-- Postgres lets everyone run a new function unless told otherwise. The
-- private schema is never exposed through the API, so browsers cannot reach
-- these anyway; this removes the default as a second line of defence.
--   * Signed-out visitors (anon): no private helper at all.
--   * Signed-in users: only the helpers that row-level security policies
--     call while checking their own queries.
--   * Writing audit entries: only the database's own functions and triggers
--     (they run as the owner), never a user directly.
-- Trigger functions need no execute right to fire.
-- =====================================================================
revoke execute on all functions in schema private from public, anon;
grant execute on all functions in schema private to authenticated, service_role;
revoke execute on function private.write_audit(text, uuid, text, text, text, jsonb)
  from authenticated, service_role;
revoke execute on function private.audit_row_change() from authenticated, service_role;

-- Future private functions start locked as well.
alter default privileges in schema private revoke execute on functions from public;
