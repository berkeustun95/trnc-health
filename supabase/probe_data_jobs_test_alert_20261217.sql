-- Read-only. The Data jobs test alert of 2026-12-17 (gisekibris-feed paused, then resumed).
-- One row per Data jobs push requested today from 08:00 Famagusta: when, which kind of account it went to (admin or everyday),
-- whether a push was requested, and Expo's answer (HTTP status and the ticket status: ok / error + reason; never the ticket id).
-- Then the admin inbox texts written today and the job's current switch state. NO user id, email, token or count of people.
SELECT to_char(l.sent_at AT TIME ZONE 'Asia/Famagusta', 'HH24:MI:SS') AS at_famagusta,
       CASE p.role WHEN 'admin' THEN 'admin account' WHEN 'customer' THEN 'everyday account' ELSE 'other' END AS account,
       (l.request_id IS NOT NULL)::text AS push_requested,
       coalesce(r.status_code::text, CASE WHEN l.request_id IS NULL THEN '-' ELSE 'no answer stored' END)
         || coalesce(' · ' || (r.content::jsonb #>> '{data,status}'), '')
         || coalesce(' · ' || (r.content::jsonb #>> '{data,details,error}'), '')
         || coalesce(' · ' || left(r.content::jsonb #>> '{data,message}', 80), '') AS expo_answer
  FROM public.push_log l
  LEFT JOIN public.profiles p ON p.id = l.user_id
  LEFT JOIN net._http_response r ON r.id = l.request_id
 WHERE l.kind = 'data_jobs_alert' AND l.sent_at >= '2026-12-17 06:00+00'
UNION ALL
SELECT DISTINCT to_char(n.created_at AT TIME ZONE 'Asia/Famagusta', 'HH24:MI:SS'), 'admin inbox', '-', left(replace(n.body, E'\n', ' | '), 200)
  FROM public.notifications n
 WHERE n.type = 'admin_alert' AND n.title = 'Data jobs' AND n.created_at >= '2026-12-17 06:00+00'
UNION ALL
SELECT 'now', 'gisekibris-feed switch', CASE WHEN d.paused THEN 'PAUSED' ELSE 'on' END,
       'last run ' || coalesce((SELECT to_char(max(j.started_at) AT TIME ZONE 'Asia/Famagusta', 'DD.MM HH24:MI') || ' ' || (array_agg(j.outcome ORDER BY j.started_at DESC))[1]
                                  FROM public.data_job_runs j WHERE j.job_key = d.key), '-')
  FROM public.data_jobs d WHERE d.key = 'gisekibris-feed'
UNION ALL
SELECT 'control', 'role bypasses RLS (false = empty may mean not allowed)', (SELECT rolbypassrls FROM pg_catalog.pg_roles WHERE rolname = current_user)::text, '-'
 ORDER BY 1;
