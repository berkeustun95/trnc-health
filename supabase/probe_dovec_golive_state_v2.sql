-- Read-only probe v2 (2026-12-23): Döveç state before go-live. ONE select, booleans only: no counts, no ids, no names,
-- no personal data. Supersedes probe_dovec_golive_state.sql: its 14 columns come first, unchanged, then the new ones.
--
-- Read this note: if the probe role (supabase_read_only_user) cannot read private.partner_off, the whole run errors
-- (permission denied) and returns nothing. Fallback: read the same fact from the anon partner_switches() function
-- (the "dovec" key; true = shown). That function is deliberately not called here: its EXECUTE is revoked from PUBLIC
-- and the probe role has no right to run it (20261271).
--
-- control_role_bypasses_rls: true means this role skips row-level security, so an empty-looking table read is a real
-- empty table. false means a row-level-security blind spot is possible: do not trust any "no rows" column then.
SELECT
  -- the 14 columns of probe_dovec_golive_state.sql, same names, same expressions
  (SELECT published FROM public.dovec_settings WHERE id = 1)                                        AS published,
  (SELECT suspended FROM public.dovec_settings WHERE id = 1)                                        AS suspended,
  EXISTS (SELECT 1 FROM public.dovec_leads WHERE NOT is_test)                                       AS any_user_lead_rows,
  EXISTS (SELECT 1 FROM public.dovec_leads WHERE NOT is_test AND status = 'mock')                   AS any_mock_rows,
  EXISTS (SELECT 1 FROM public.dovec_leads WHERE NOT is_test AND status <> 'mock')                  AS any_non_mock_user_rows,
  EXISTS (SELECT 1 FROM public.dovec_leads WHERE NOT is_test AND sent_at IS NOT NULL)               AS any_user_lead_sent,
  EXISTS (SELECT 1 FROM public.dovec_leads WHERE is_test)                                           AS test_row_exists,
  EXISTS (SELECT 1 FROM public.dovec_leads WHERE is_test AND status = 'sent')                       AS test_row_sent,
  EXISTS (SELECT 1 FROM public.dovec_leads WHERE is_test AND pii_wiped_at IS NULL)                  AS test_row_still_has_contact,
  EXISTS (SELECT 1 FROM cron.job WHERE jobname = 'dovec-leads-wipe' AND active
            AND command LIKE '%public.dovec_leads_wipe_pii()%')                                    AS wipe_job_active,
  EXISTS (SELECT 1 FROM cron.job j JOIN cron.job_run_details d ON d.jobid = j.jobid
           WHERE j.jobname = 'dovec-leads-wipe' AND d.status = 'succeeded'
             AND d.start_time > now() - interval '36 hours')                                       AS wipe_ran_ok_last_36h,
  EXISTS (SELECT 1 FROM cron.job WHERE jobname = 'dovec-sync' AND active)                           AS sync_job_active,
  EXISTS (SELECT 1 FROM cron.job WHERE jobname = 'dovec-lead-retry' AND active)                     AS retry_job_active,
  (SELECT last_good_sync_at > now() - interval '30 minutes' FROM public.dovec_settings WHERE id = 1) AS sync_fresh_30m,
  -- watchdog and notice jobs (20261241, 20261242)
  EXISTS (SELECT 1 FROM cron.job WHERE jobname = 'dovec-health-check' AND active)                   AS health_check_job_active,
  EXISTS (SELECT 1 FROM cron.job WHERE jobname = 'dovec-health-check'
            AND schedule IS NOT DISTINCT FROM '9,24,39,54 * * * *')                                 AS health_check_job_schedule_ok,
  EXISTS (SELECT 1 FROM cron.job WHERE jobname = 'dovec-notify-undelivered' AND active)             AS notify_undelivered_job_active,
  EXISTS (SELECT 1 FROM cron.job WHERE jobname = 'dovec-notify-undelivered'
            AND schedule IS NOT DISTINCT FROM '7,17,27,37,47,57 * * * *')                           AS notify_undelivered_job_schedule_ok,
  -- sync pause and restart (20261245, 20261246)
  NOT EXISTS (SELECT 1 FROM cron.job WHERE jobname = 'dovec-sync-resume')                           AS no_sync_resume_job,
  NOT EXISTS (SELECT 1 FROM public.data_jobs WHERE key = 'dovec-sync-resume')                       AS no_sync_resume_registry_row,
  EXISTS (SELECT 1 FROM cron.job WHERE jobname = 'dovec-sync' AND active
            AND schedule IS NOT DISTINCT FROM '*/10 * * * *')                                       AS sync_job_active_every_10m,
  EXISTS (SELECT 1 FROM public.schema_migrations_applied
           WHERE filename = '20261246_dovec_sync_restart.sql')                                      AS ledger_20261246_applied,
  -- the partner kill switch, as private.partner_off_refs('dovec') reads it (20261271): on = no row says off
  NOT EXISTS (SELECT 1 FROM private.partner_off WHERE kind = 'dovec' AND ref = 'dovec' AND off)     AS dovec_switch_on,
  EXISTS (SELECT 1 FROM public.dovec_health_alert_state WHERE last_red)                             AS health_alert_any_red,
  -- inputs to the mock-enquiry cleanup (PR for 20261323)
  EXISTS (SELECT 1 FROM public.dovec_leads WHERE is_test AND status IS DISTINCT FROM 'sent')        AS any_test_row_not_sent_test_one,
  EXISTS (SELECT 1 FROM public.dovec_leads
           WHERE status = 'mock'
             AND NOT (sent_at IS NULL AND attempts = 0 AND last_http_status IS NULL AND next_attempt_at IS NULL)
         )                                                                                          AS any_mock_row_with_send_evidence,
  EXISTS (SELECT 1 FROM public.dovec_leads l
           WHERE NOT l.is_test AND l.status = 'mock'
             AND NOT EXISTS (SELECT 1 FROM public.profiles p WHERE p.id = l.user_id AND p.role = 'admin')
         )                                                                                          AS any_mock_row_not_admin_owned,
  NOT EXISTS (
    SELECT 1 FROM public.dovec_leads l
     WHERE NOT (
           (l.is_test AND l.status = 'sent')
        OR (NOT l.is_test AND l.status = 'mock'
            AND l.sent_at IS NULL AND l.attempts = 0 AND l.last_http_status IS NULL AND l.next_attempt_at IS NULL
            AND EXISTS (SELECT 1 FROM public.profiles p WHERE p.id = l.user_id AND p.role = 'admin'))
     )
  )                                                                                                 AS cleanup3_guard_passes,
  (SELECT rolbypassrls FROM pg_roles WHERE rolname = current_user)                                  AS control_role_bypasses_rls;
