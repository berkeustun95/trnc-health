-- Reminders after #842, 2026-12-20. READ-ONLY, one SELECT, sealed. Prints NO ids and NO counts of people: yes/no answers,
-- 'none' / 'some' labels and each run's start time (UTC, to the minute) with its outcome.
-- Question: since send-event-reminders v2 went live (2026-12-20 19:07 UTC), did any reminder go out that the organiser
-- rules forbid? (a) a push for a TEST event to someone not on the tester list; (b) a push for a HIDDEN event other than
-- an organiser event's cancel news (off_sale on a cancelled organizer event); (c) any run ending in an error outcome.
-- Controls: the send ledger and the runs table are readable and hold rows from before the deploy, and the events table
-- is readable (without them every answer would read "none").
WITH since AS (SELECT timestamptz '2026-12-20 19:07:00+00' AS t),
s AS (
  SELECT r.user_id, r.kind, e.source, e.status, e.is_test, e.hidden_at
    FROM public.event_reminder_sends r JOIN public.events e ON e.id = r.event_id
   WHERE r.sent_at >= (SELECT t FROM since)),
bad_test AS (
  SELECT 1 FROM s WHERE s.is_test IS TRUE AND NOT EXISTS (SELECT 1 FROM public.event_testers x WHERE x.user_id = s.user_id)),
bad_hidden AS (
  SELECT 1 FROM s WHERE s.hidden_at IS NOT NULL
     AND NOT (s.kind = 'off_sale' AND s.source = 'organizer' AND s.status = 'cancelled')),
runs AS (
  SELECT started_at, outcome FROM public.event_reminder_runs WHERE started_at >= (SELECT t FROM since))
SELECT json_build_object(
  'sends_since_deploy',            CASE WHEN EXISTS (SELECT 1 FROM s) THEN 'some' ELSE 'none' END,
  'sends_by_kind',                 (SELECT coalesce(json_agg(DISTINCT kind), '[]'::json) FROM s),
  'test_event_push_to_non_tester', EXISTS (SELECT 1 FROM bad_test),
  'hidden_event_push_not_allowed', EXISTS (SELECT 1 FROM bad_hidden),
  'organiser_event_pushes',        CASE WHEN EXISTS (SELECT 1 FROM s WHERE source = 'organizer') THEN 'some' ELSE 'none' END,
  'cancel_notices_sent',           CASE WHEN EXISTS (SELECT 1 FROM public.event_cancel_notices WHERE sent_at >= (SELECT t FROM since)) THEN 'some' ELSE 'none' END,
  'runs_utc',                      (SELECT coalesce(json_agg(to_char(started_at AT TIME ZONE 'UTC', 'HH24:MI') || ' ' || outcome ORDER BY started_at), '[]'::json) FROM runs),
  'runs_all_ok',                   (SELECT coalesce(bool_and(outcome IN ('sent', 'nothing_due')), false) FROM runs),
  'control_ledger_before_deploy',  EXISTS (SELECT 1 FROM public.event_reminder_sends WHERE sent_at < (SELECT t FROM since)),
  'control_runs_before_deploy',    EXISTS (SELECT 1 FROM public.event_reminder_runs WHERE started_at < (SELECT t FROM since)),
  'control_events_visible',        EXISTS (SELECT 1 FROM public.events)
) AS result;
