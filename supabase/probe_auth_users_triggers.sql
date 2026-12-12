-- Read-only probe for 20261280's self-test, 2026-12-12. ONE SELECT, no writes, no user rows, no counts of users.
-- Question: when the self-test inserts 7 made-up auth.users rows (@example.invalid), creates/updates their profiles,
-- demotes an admin through admin_set_user_role and deletes rows (all rolled back), can any trigger that fires reach
-- OUTSIDE the database (pg_net / http / edge functions / webhooks / e-mail / push)? And do the auth.users columns the
-- self-test leaves out all have defaults or allow NULL?
-- "reaches_out" = the trigger function's own source, or the source of any function it names (one level), mentions
-- net.http / http_post / http_get / pg_net / supabase_functions / extensions.http / pg_notify. A yes is a stop sign.
-- Covers every trigger on auth.users and public.profiles, plus every trigger anywhere whose function reaches out
-- (so cascade/audit/notification side paths are visible too). Names of objects only; no data rows are read.
WITH
outbound_fn AS (
  SELECT p.oid, n.nspname || '.' || p.proname AS fname
    FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
   WHERE n.nspname NOT IN ('pg_catalog', 'information_schema', 'net', 'extensions', 'supabase_functions')
     AND p.prokind = 'f'
     AND p.prosrc ~* '(net\.http|http_post|http_get|http_request|pg_net|supabase_functions\.|extensions\.http|pg_notify)'),
trg AS (
  SELECT tn.nspname || '.' || c.relname AS on_table,
         t.tgname AS trigger_name,
         CASE WHEN t.tgtype & 2 = 2 THEN 'BEFORE' WHEN t.tgtype & 64 = 64 THEN 'INSTEAD OF' ELSE 'AFTER' END AS timing,
         concat_ws('/', CASE WHEN t.tgtype & 4 = 4 THEN 'INSERT' END, CASE WHEN t.tgtype & 8 = 8 THEN 'DELETE' END,
                        CASE WHEN t.tgtype & 16 = 16 THEN 'UPDATE' END, CASE WHEN t.tgtype & 32 = 32 THEN 'TRUNCATE' END) AS events,
         t.tgenabled AS enabled,
         fn.nspname || '.' || f.proname AS trigger_function,
         f.prosrc AS src,
         f.oid AS foid
    FROM pg_trigger t
    JOIN pg_class c ON c.oid = t.tgrelid
    JOIN pg_namespace tn ON tn.oid = c.relnamespace
    JOIN pg_proc f ON f.oid = t.tgfoid
    JOIN pg_namespace fn ON fn.oid = f.pronamespace
   WHERE NOT t.tgisinternal),
judged AS (
  SELECT tr.on_table, tr.trigger_name, tr.timing, tr.events, tr.enabled, tr.trigger_function,
         (tr.foid IN (SELECT oid FROM outbound_fn)
          OR tr.trigger_function IN ('supabase_functions.http_request')
          OR EXISTS (SELECT 1 FROM outbound_fn o
                      WHERE o.oid <> tr.foid
                        AND tr.src ~* ('\m' || split_part(o.fname, '.', 2) || '\M'))) AS reaches_out,
         (SELECT string_agg(DISTINCT o.fname, ', ') FROM outbound_fn o
           WHERE o.oid = tr.foid OR tr.src ~* ('\m' || split_part(o.fname, '.', 2) || '\M')) AS via
    FROM trg tr),
cols AS (
  SELECT a.attname AS col, format_type(a.atttypid, a.atttypmod) AS type,
         a.attnotnull AS not_null, (d.adbin IS NOT NULL) AS has_default, a.attidentity <> '' AS identity,
         a.attgenerated <> '' AS generated
    FROM pg_attribute a
    LEFT JOIN pg_attrdef d ON d.adrelid = a.attrelid AND d.adnum = a.attnum
   WHERE a.attrelid = 'auth.users'::regclass AND a.attnum > 0 AND NOT a.attisdropped)
SELECT json_build_object(
  'control_can_read_catalog', (SELECT count(*) > 0 FROM pg_trigger),
  'control_outbound_functions_exist', (SELECT count(*) > 0 FROM outbound_fn),
  'triggers_on_auth_users', (SELECT coalesce(json_agg(json_build_object('trigger', trigger_name, 'timing', timing, 'events', events,
        'enabled', enabled, 'function', trigger_function, 'reaches_out', reaches_out, 'via', via) ORDER BY trigger_name), '[]')
        FROM judged WHERE on_table = 'auth.users'),
  'triggers_on_profiles', (SELECT coalesce(json_agg(json_build_object('trigger', trigger_name, 'timing', timing, 'events', events,
        'enabled', enabled, 'function', trigger_function, 'reaches_out', reaches_out, 'via', via) ORDER BY trigger_name), '[]')
        FROM judged WHERE on_table = 'public.profiles'),
  'any_trigger_on_auth_users_or_profiles_reaches_out', (SELECT coalesce(bool_or(reaches_out), false) FROM judged
        WHERE on_table IN ('auth.users', 'public.profiles')),
  'all_outbound_triggers_anywhere', (SELECT coalesce(json_agg(json_build_object('table', on_table, 'trigger', trigger_name,
        'events', events, 'enabled', enabled, 'function', trigger_function, 'via', via) ORDER BY on_table, trigger_name), '[]')
        FROM judged WHERE reaches_out),
  'admin_set_user_role_reaches_out', (SELECT coalesce(bool_or(p.prosrc ~* '(net\.http|http_post|pg_net|supabase_functions\.|pg_notify)'
        OR EXISTS (SELECT 1 FROM outbound_fn o WHERE p.prosrc ~* ('\m' || split_part(o.fname, '.', 2) || '\M'))), false)
        FROM pg_proc p WHERE p.proname = 'admin_set_user_role'),
  'auth_users_columns_needing_a_value', (SELECT coalesce(json_agg(col ORDER BY col), '[]') FROM cols
        WHERE not_null AND NOT has_default AND NOT identity AND NOT generated AND col NOT IN ('id', 'email', 'is_anonymous')),
  'auth_users_has_id_email_is_anonymous', (SELECT count(*) = 3 FROM cols WHERE col IN ('id', 'email', 'is_anonymous'))
) AS probe;
