-- Read-only. State around 20261297 (Data jobs alert delivery); works before AND after the apply, so two runs can be compared.
-- 1 one row per job: the watchdog's last known state (failing, paused, when last alerted / reminded, a hash of the reasons, undelivered)
--   and a hash of its data_jobs row. 2 the newest run of every job that is failing. 3 the new receiver table as yes/no answers.
-- 4 the marked account as yes/no answers: is it a customer, is a phone address saved. 5 hashes of the three alert functions that must not move.
-- NO user id, email, token, name or count of people. Results are sealed (scripts/readonly-results.mjs; vault only).
SELECT '1 job ' || d.key AS item,
       coalesce((to_jsonb(s) - 'last_checks' - 'job_key')::text, '(never seen)') AS value,
       'reasons ' || coalesce(left(md5(s.last_checks), 8), '-') || ' · row ' || left(md5(to_jsonb(d)::text), 8) AS detail
  FROM public.data_jobs d LEFT JOIN public.data_jobs_alert_state s ON s.job_key = d.key
UNION ALL
SELECT '2 failing ' || s.job_key, coalesce(r.outcome, '(no run)'), coalesce(to_char(r.started_at AT TIME ZONE 'Asia/Famagusta', 'DD.MM HH24:MI'), '-')
  FROM public.data_jobs_alert_state s
  LEFT JOIN LATERAL (SELECT j.outcome, j.started_at FROM public.data_job_runs j WHERE j.job_key = s.job_key ORDER BY j.started_at DESC LIMIT 1) r ON true
 WHERE s.last_attention
UNION ALL
SELECT '3 receivers: exactly one, the marked account, a customer',
       CASE WHEN to_regclass('public.data_jobs_alert_recipients') IS NULL THEN 'table not there yet'
            ELSE (xpath('//ok/text()', query_to_xml('SELECT (count(*) = 1 AND bool_and(p.role = ''customer'' AND e.user_id IS NOT NULL))::text AS ok
                    FROM public.data_jobs_alert_recipients x LEFT JOIN public.profiles p ON p.id = x.user_id
                    LEFT JOIN public.live_score_editors e ON e.user_id = x.user_id', true, false, '')))[1]::text END, '-'
UNION ALL
SELECT '4 marked account: exactly one and a customer', (count(*) = 1 AND bool_and(p.role = 'customer'))::text, '-'
  FROM public.live_score_editors e LEFT JOIN public.profiles p ON p.id = e.user_id
UNION ALL
SELECT '4 marked account: phone address saved', coalesce(bool_and(nullif(btrim(p.push_token), '') IS NOT NULL), false)::text, '-'
  FROM public.live_score_editors e LEFT JOIN public.profiles p ON p.id = e.user_id
UNION ALL
SELECT '4 some admin has a phone address saved', EXISTS (SELECT 1 FROM public.profiles WHERE role = 'admin' AND nullif(btrim(push_token), '') IS NOT NULL)::text, '-'
UNION ALL
SELECT '5 function ' || p.proname, left(md5(p.prosrc), 12), '-'
  FROM pg_catalog.pg_proc p WHERE p.pronamespace = 'public'::regnamespace
   AND p.proname IN ('data_jobs_watchdog', 'dovec_health_watchdog', 'marketplace_photo_review_reminder', 'notify_admins')
UNION ALL
SELECT 'control: role bypasses RLS (false = empty may mean not allowed)',
       (SELECT rolbypassrls FROM pg_catalog.pg_roles WHERE rolname = current_user)::text, '-'
 ORDER BY 1;
