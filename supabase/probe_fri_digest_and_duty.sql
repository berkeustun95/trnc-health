-- Read-only. Fri 4 Dec 2026: the first weekend-digest send on groups of 25 (send-weekend-digest v16) and the
-- duty-push runs since 3 Dec with their receipt check. Counts only: ticket_ids as cardinality, never values;
-- no token, user id, e-mail or text.
select json_build_object(
  'now_utc', to_char(now() at time zone 'UTC', 'YYYY-MM-DD HH24:MI:SS'),
  'digest_runs', coalesce((select json_agg(json_build_object(
        'started_utc', to_char(started_at at time zone 'UTC', 'MM-DD HH24:MI:SS'),
        'finished_utc', to_char(finished_at at time zone 'UTC', 'MM-DD HH24:MI:SS'),
        'mode', mode, 'outcome', outcome, 'events', events, 'notified', notified,
        'notif_batches_failed', notif_batches_failed, 'attempted', push_attempted, 'ok', push_ok,
        'errors', push_errors, 'error_kinds', error_kinds) order by started_at desc)
      from public.weekend_digest_runs where started_at >= timestamptz '2026-11-20 00:00+00'), '[]'::json),
  'duty_runs', coalesce((select json_agg(json_build_object(
        'started_utc', to_char(started_at at time zone 'UTC', 'MM-DD HH24:MI:SS'),
        'finished_utc', to_char(finished_at at time zone 'UTC', 'MM-DD HH24:MI:SS'),
        'outcome', outcome, 'pharmacies', pharmacies, 'attempted', push_attempted, 'ok', push_ok,
        'errors', push_errors, 'retries', push_retries, 'error_kinds', error_kinds,
        'tickets_stored', cardinality(ticket_ids),
        'receipts_checked_utc', to_char(receipts_checked_at at time zone 'UTC', 'MM-DD HH24:MI:SS'),
        'receipt_tickets', receipt_tickets, 'receipt_ok', receipt_ok, 'receipt_errors', receipt_errors,
        'receipt_missing', receipt_missing, 'receipt_kinds', receipt_kinds) order by started_at desc)
      from public.duty_push_runs where started_at >= timestamptz '2026-12-03 00:00+00'), '[]'::json)
) as fri_digest_and_duty;
