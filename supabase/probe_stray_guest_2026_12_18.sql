-- Stray guest, 2026-12-18. READ-ONLY, one SELECT, sealed. Prints NO ids, NO hashes and NO counts of people: a three-way
-- label ('none' / 'exactly one' / 'more than one'), the sign-up time to the second, and the NAMES of the columns that point
-- at the guest (every single-column foreign key to auth.users or public.profiles, in any schema).
-- Question: is there exactly one guest created in the second a Mac check script called sign-up by mistake (18 Dec
-- 07:09:24 UTC, auth log), and what is linked to it, so Berke can decide whether to delete it? The narrow window is
-- 07:09:20–07:09:30 UTC; the wide window only shows whether a neighbouring guest could be confused with it.
-- Controls: auth.users is visible, and the foreign-key list is not empty (without them every answer would read "none").
WITH wide AS (
  SELECT u.id FROM auth.users u
   WHERE u.is_anonymous AND u.deleted_at IS NULL
     AND u.created_at >= '2026-12-18 07:05:00+00' AND u.created_at < '2026-12-18 07:15:00+00'),
c AS (
  SELECT u.id, u.created_at, u.email, u.last_sign_in_at FROM auth.users u
   WHERE u.is_anonymous AND u.deleted_at IS NULL
     AND u.created_at >= '2026-12-18 07:09:20+00' AND u.created_at < '2026-12-18 07:09:30+00'),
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
