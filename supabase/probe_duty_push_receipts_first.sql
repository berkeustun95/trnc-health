-- Read-only. First duty push with receipts (2 Dec 2026, send-duty-notification v33 + duty-push-receipts v1):
-- per run since 1 Dec, the ticket counts and the 17:13 receipt check's counts and error kinds. Counts only:
-- ticket_ids is read as its cardinality, never its values; no token, user id, e-mail or text.
-- Plus the duty-push-receipts cron job and its last runs (status only), and its data_jobs row.
select json_build_object(
  'now_utc', to_char(now() at time zone 'UTC', 'YYYY-MM-DD HH24:MI:SS'),
  'duty_runs', coalesce((select json_agg(json_build_object(
        'started_utc', to_char(started_at at time zone 'UTC', 'MM-DD HH24:MI:SS'),
        'finished_utc', to_char(finished_at at time zone 'UTC', 'MM-DD HH24:MI:SS'),
        'outcome', outcome, 'pharmacies', pharmacies, 'attempted', push_attempted, 'ok', push_ok,
        'errors', push_errors, 'retries', push_retries, 'error_kinds', error_kinds,
        'tickets_stored', cardinality(ticket_ids), 'ticket_ids_null', ticket_ids is null,
        'receipts_checked_utc', to_char(receipts_checked_at at time zone 'UTC', 'MM-DD HH24:MI:SS'),
        'receipt_tickets', receipt_tickets, 'receipt_ok', receipt_ok, 'receipt_errors', receipt_errors,
        'receipt_missing', receipt_missing, 'receipt_kinds', receipt_kinds) order by started_at desc)
      from public.duty_push_runs where started_at >= timestamptz '2026-12-01 00:00+00'), '[]'::json),
  'receipt_cron', coalesce((select json_agg(json_build_object('job', jobname, 'schedule', schedule, 'active', active)
      order by jobname) from cron.job where jobname = 'duty-push-receipts'), '[]'::json),
  'receipt_cron_runs', coalesce((select json_agg(json_build_object(
        'start_utc', to_char(d.start_time at time zone 'UTC', 'MM-DD HH24:MI:SS'), 'status', d.status) order by d.start_time desc)
      from (select r.start_time, r.status from cron.job_run_details r join cron.job j on j.jobid = r.jobid
             where j.jobname = 'duty-push-receipts' order by r.start_time desc limit 6) d), '[]'::json),
  'data_jobs_row', (select json_build_object('key', key, 'kind', kind, 'sort', sort, 'switchable', switchable)
      from public.data_jobs where key = 'duty-push-receipts')
) as duty_push_receipts_first;
