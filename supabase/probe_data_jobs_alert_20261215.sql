-- Read-only. Did the Data jobs warning go out after KTFF's feed stopped (first failed sync 2026-12-15 13:07 UTC)?
-- One row per warning written since 2026-12-15 00:00 UTC: when, its text (job names and states), and whether a push was
-- requested for it. push_requested = false: the admin account had no push address, so only an in-app row was written.
-- push_requested = true does NOT prove delivery. Last row = control: can this role read the tables at all.
-- NO user id, email, token, name or count. Results are sealed (scripts/readonly-results.mjs; vault only).
SELECT DISTINCT to_char(l.sent_at AT TIME ZONE 'UTC', 'MM-DD HH24:MI') AS at_utc,
       (SELECT string_agg(DISTINCT n.body, ' || ') FROM public.notifications n
         WHERE n.user_id = l.user_id AND n.type = 'admin_alert' AND n.title = 'Data jobs' AND n.created_at = l.sent_at) AS warning_text,
       (l.request_id IS NOT NULL)::text AS push_requested
  FROM public.push_log l
 WHERE l.kind = 'data_jobs_alert' AND l.sent_at >= '2026-12-15 00:00+00'
UNION ALL
SELECT 'control', 'this role bypasses RLS (false = an empty list may mean "not allowed to read")',
       (SELECT rolbypassrls FROM pg_catalog.pg_roles WHERE rolname = current_user)::text
 ORDER BY 1;
