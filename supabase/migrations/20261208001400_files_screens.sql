-- =====================================================================
-- Files screen (stage 1): upload limits on the bucket, and a recorded
-- download step.
--
-- What this file sets up, in plain words:
--   1. The private "org-files" bucket (migration 20261208000400) gets a size
--      limit of 50 MB per file and a list of allowed file types. Supabase
--      Storage itself then refuses anything bigger or of another type, even
--      if someone skips the portal's own checks. The same list lives in
--      src/lib/files/rules.ts (tests/files-rules.test.ts keeps them equal).
--   2. public.file_download: the portal's server calls it, as the signed-in
--      person, just before it makes a 60-second download link. It answers
--      only for a file the person may read (the same "Org" rule as the files
--      table), and writes an audit entry "files.download", because the plan
--      records every file download.
-- No new table, so no new policies: the files table and the bucket keep
-- the rules of migration 20261208000400.
-- =====================================================================

-- ---------------------------------------------------------------------
-- 1. Upload limits on the bucket
-- ---------------------------------------------------------------------
update storage.buckets
   set file_size_limit = 52428800,   -- 50 MB (50 x 1024 x 1024 bytes)
       allowed_mime_types = array[
         'application/pdf',
         'image/png', 'image/jpeg', 'image/gif', 'image/webp', 'image/heic',
         'text/plain', 'text/csv', 'text/markdown', 'application/json',
         'application/msword',
         'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
         'application/vnd.ms-excel',
         'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
         'application/vnd.ms-powerpoint',
         'application/vnd.openxmlformats-officedocument.presentationml.presentation',
         'application/zip',
         'video/mp4', 'video/quicktime',
         'audio/mpeg', 'audio/mp4', 'audio/wav'
       ]
 where id = 'org-files';

-- ---------------------------------------------------------------------
-- 2. A recorded download
-- ---------------------------------------------------------------------
-- Returns the file's storage path and name, and writes the audit entry.
-- Returns no row when the file does not exist OR the person may not read it
-- (the same answer, so ids cannot be probed). Who may read: the client's own
-- people, the manager assigned to them, admins and superadmins, and staff
-- only after two-factor; a superadmin viewing as a client reads that client.
-- Runs as the owner only so it can write the audit entry; the reading rule
-- is checked here, the same way as the files table's "read" policy.
-- The file's name is not put in the audit details (it can name a person).
create function public.file_download(p_file uuid)
returns table (storage_path text, name text)
language plpgsql security definer set search_path = ''
as $$
declare
  v_file public.files%rowtype;
begin
  select * into v_file from public.files f where f.id = p_file;
  if not found
     or ((select private.is_staff()) and not (select private.is_aal2()))
     or not (v_file.org_id in (select private.my_org_ids()) or (select private.is_admin())) then
    return;
  end if;
  perform private.write_audit('files.download', v_file.org_id, 'files', p_file::text,
    'Downloaded a file', jsonb_build_object('size_bytes', v_file.size_bytes));
  return query select v_file.storage_path, v_file.name;
end;
$$;

-- Signed-in people only (Supabase lets everyone call a new public function
-- unless told not to).
revoke all on function public.file_download(uuid) from public, anon, service_role;
grant execute on function public.file_download(uuid) to authenticated;
