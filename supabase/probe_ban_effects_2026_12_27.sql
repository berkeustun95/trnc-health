-- Ban effects, 2026-12-27. READ-ONLY, one SELECT, sealed. Reads only the system catalogs (no user table, no rows of people):
-- prints function and trigger NAMES (schema facts) and yes/no answers. No ids, no e-mails, no counts of people.
-- Question: does the LIVE database match the repo reading that an admin ban (Admin > Users -> public.admin_set_user_blocked)
-- writes ONLY profiles.ugc_banned_until plus one private.admin_audit row, hides / deletes / sends nothing, and that the
-- duration 'none' writes NULL (lifts it)?
-- Repo reference: 20261270 body of admin_set_user_blocked, md5(prosrc) 2d7755ea6335c2db783a7be590e99406 (1712 chars).
-- Controls: the function exists; profiles has triggers at all; the catalog search finds the known writer (else every answer
-- would read "none" / false for the wrong reason).
WITH f AS (
  SELECT p.oid, p.prosrc FROM pg_proc p WHERE p.oid = to_regprocedure('public.admin_set_user_blocked(uuid,text)')),
trg AS (
  SELECT t.tgname, t.tgtype, p.proname, n.nspname, p.prosrc,
         (t.tgtype & 2) <> 0 AS is_before, (t.tgtype & 64) <> 0 AS is_instead
    FROM pg_trigger t JOIN pg_proc p ON p.oid = t.tgfoid JOIN pg_namespace n ON n.oid = p.pronamespace
   WHERE t.tgrelid = 'public.profiles'::regclass AND NOT t.tgisinternal),
writers AS (
  SELECT n.nspname || '.' || p.proname AS name, p.prosrc
    FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
   WHERE n.nspname NOT IN ('pg_catalog', 'information_schema')
     AND p.prosrc ~* 'update\s+(public\.)?profiles\s+set[^;]*ugc_banned_until')
SELECT json_build_object(
  'fn_exists',                         EXISTS (SELECT 1 FROM f),
  'fn_body_equals_repo_20261270',      (SELECT md5(prosrc) = '2d7755ea6335c2db783a7be590e99406' FROM f),
  'fn_writes_profiles_ban_only',       (SELECT prosrc ~* 'update\s+public\.profiles\s+set\s+ugc_banned_until\s*=\s*v_until\s+where\s+id\s*=\s*p_user_id' FROM f),
  'fn_inserts_admin_audit',            (SELECT prosrc ~* 'insert\s+into\s+private\.admin_audit' FROM f),
  'fn_update_statements',              (SELECT (length(prosrc) - length(regexp_replace(prosrc, '(?i)\mupdate\M', '', 'g'))) / 6 FROM f),
  'fn_insert_statements',              (SELECT (length(prosrc) - length(regexp_replace(prosrc, '(?i)\minsert\M', '', 'g'))) / 6 FROM f),
  'fn_has_delete_or_send',             (SELECT prosrc ~* '\mdelete\M|net\.http|pg_notify|http_post|push' FROM f),
  'fn_none_writes_null',               (SELECT prosrc ~* 'else\s+null' AND prosrc ~* '''none''' FROM f),
  'profiles_triggers',                 (SELECT coalesce(json_agg(tgname || ' ' || CASE WHEN is_instead THEN 'instead' WHEN is_before THEN 'before' ELSE 'after' END || ' -> ' || nspname || '.' || proname ORDER BY tgname), '[]'::json) FROM trg),
  'after_triggers_on_profiles_reading_ban', (SELECT coalesce(json_agg(tgname ORDER BY tgname), '[]'::json) FROM trg WHERE NOT is_before AND prosrc ~* 'ugc_banned_until'),
  'after_triggers_on_profiles',        (SELECT coalesce(json_agg(tgname ORDER BY tgname), '[]'::json) FROM trg WHERE NOT is_before),
  'ban_triggers_that_write_or_send',   (SELECT coalesce(json_agg(tgname ORDER BY tgname), '[]'::json) FROM trg WHERE prosrc ~* 'ugc_banned_until' AND prosrc ~* '\m(insert|delete)\M|update\s+(public\.)?[a-z_]+\s+set|net\.http|pg_notify'),
  'rewrite_rules_on_profiles',         (SELECT coalesce(json_agg(rulename), '[]'::json) FROM pg_rules WHERE schemaname = 'public' AND tablename = 'profiles'),
  'functions_that_write_ban',          (SELECT coalesce(json_agg(name ORDER BY name), '[]'::json) FROM writers),
  'ban_writers_that_send',             (SELECT coalesce(json_agg(name ORDER BY name), '[]'::json) FROM writers WHERE prosrc ~* 'net\.http|pg_notify|http_post'),
  'control_profiles_has_triggers',     EXISTS (SELECT 1 FROM trg),
  'control_known_writer_found',        EXISTS (SELECT 1 FROM writers WHERE name = 'public.admin_set_user_blocked')
) AS result;
