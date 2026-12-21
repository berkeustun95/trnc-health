-- Read-only probe, 20 Dec 2026: before 20261298 is applied, which tables hold rows for the one guest the
-- 2026-12-16 sign-up audit created (window 14:03:15-14:03:35 UTC, the same window 20261298 matches).
-- Same shape as probe_stray_guest_2026_12_18.sql (#825): yes/no answers, column NAMES only, no id, no count.
-- Writes nothing. Anything beyond its profile row and login session = stop, Berke decides.
WITH wide AS (
  SELECT u.id FROM auth.users u
   WHERE u.is_anonymous AND u.deleted_at IS NULL
     AND u.created_at >= '2026-12-16 14:02:00+00' AND u.created_at < '2026-12-16 14:05:00+00'),
c AS (
  SELECT u.id, u.created_at, u.email, u.last_sign_in_at FROM auth.users u
   WHERE u.is_anonymous AND u.deleted_at IS NULL
     AND u.created_at >= '2026-12-16 14:03:15+00' AND u.created_at < '2026-12-16 14:03:35+00'),
refs AS (
  SELECT DISTINCT n.nspname AS s, t.relname AS r, a.attname AS col
    FROM pg_constraint k
    JOIN pg_class t ON t.oid = k.conrelid
    JOIN pg_namespace n ON n.oid = t.relnamespace
    JOIN pg_attribute a ON a.attrelid = k.conrelid AND a.attnum = k.conkey[1]
   WHERE k.contype = 'f' AND array_length(k.conkey, 1) = 1
     AND k.confrelid IN ('auth.users'::regclass, 'public.profiles'::regclass)),
hits AS (
  SELECT r.s || '.' || r.r || '.' || r.col AS name
    FROM refs r
   WHERE (SELECT count(*) FROM c) = 1
     AND (xpath('/row/e/text()', query_to_xml(
           format('SELECT EXISTS (SELECT 1 FROM %I.%I WHERE %I = %L) AS e', r.s, r.r, r.col, (SELECT id FROM c)),
           false, true, '')))[1]::text = 'true')
SELECT json_build_object(
  'candidates',            CASE (SELECT count(*) FROM c) WHEN 0 THEN 'none' WHEN 1 THEN 'exactly one' ELSE 'more than one' END,
  'candidates_wide',       CASE (SELECT count(*) FROM wide) WHEN 0 THEN 'none' WHEN 1 THEN 'exactly one' ELSE 'more than one' END,
  'created_at_utc',        CASE WHEN (SELECT count(*) FROM c) = 1 THEN (SELECT to_char(created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD HH24:MI:SS') FROM c) END,
  'no_email',              (SELECT bool_and(email IS NULL) FROM c),
  'signed_in_again_later', (SELECT bool_or(last_sign_in_at > created_at + interval '1 minute') FROM c),
  'linked_columns',        (SELECT coalesce(json_agg(name ORDER BY name), '[]'::json) FROM hits),
  'control_users_visible', EXISTS (SELECT 1 FROM auth.users),
  'control_fk_list',       CASE WHEN EXISTS (SELECT 1 FROM refs) THEN 'not empty' ELSE 'EMPTY' END
) AS result;
