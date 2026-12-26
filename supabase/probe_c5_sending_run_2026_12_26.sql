-- C5 sending run, 2026-12-26. READ-ONLY, one SELECT, sealed. Prints NO ids and NO counts of people: yes/no answers,
-- 'none' / 'some' labels, reminder kinds, and each run's start time (UTC, to the minute) with its outcome.
-- Question: after the QA test account (the only account on event_testers) planned one real event on purpose, did the
-- reminder run send that push, to the tester account only, with nobody else getting anything new? And is the 20261312
-- C5 gate (a) now met (a run since the #842 deploy, 2026-12-20 19:07 UTC, with outcome sent/partial and push_ok > 0)?
-- Window: from 2026-12-26 06:05 UTC (the last check, run 51906846242, saw no sends since the deploy).
-- Controls: the ledgers hold rows from before the deploy, events is readable, and the tester list is not empty (without
-- them every answer would read "none" / false).
WITH since AS (SELECT timestamptz '2026-12-26 06:05:00+00' AS t),
s AS (
  SELECT r.kind, EXISTS (SELECT 1 FROM public.event_testers x WHERE x.user_id = r.user_id) AS to_tester
    FROM public.event_reminder_sends r
   WHERE r.sent_at >= (SELECT t FROM since)),
runs AS (
  SELECT started_at, outcome, push_ok FROM public.event_reminder_runs WHERE started_at >= (SELECT t FROM since))
SELECT json_build_object(
  'sends_since',                  CASE WHEN EXISTS (SELECT 1 FROM s) THEN 'some' ELSE 'none' END,
  'sends_to_tester',              CASE WHEN EXISTS (SELECT 1 FROM s WHERE to_tester) THEN 'some' ELSE 'none' END,
  'tester_kinds',                 (SELECT coalesce(json_agg(DISTINCT kind), '[]'::json) FROM s WHERE to_tester),
  'sends_to_anyone_else',         CASE WHEN EXISTS (SELECT 1 FROM s WHERE NOT to_tester) THEN 'some' ELSE 'none' END,
  'anyone_else_kinds',            (SELECT coalesce(json_agg(DISTINCT kind), '[]'::json) FROM s WHERE NOT to_tester),
  'cancel_notices_sent',          CASE WHEN EXISTS (SELECT 1 FROM public.event_cancel_notices WHERE sent_at >= (SELECT t FROM since)) THEN 'some' ELSE 'none' END,
  'runs_that_sent_utc',           (SELECT coalesce(json_agg(to_char(started_at AT TIME ZONE 'UTC', 'DD HH24:MI') || ' ' || outcome || CASE WHEN push_ok > 0 THEN ' push_ok' ELSE ' no_push_ok' END ORDER BY started_at), '[]'::json)
                                     FROM runs WHERE outcome NOT IN ('nothing_due')),
  'runs_all_ok',                  (SELECT coalesce(bool_and(outcome IN ('sent', 'nothing_due')), false) FROM runs),
  'gate_a_met',                   EXISTS (SELECT 1 FROM public.event_reminder_runs q WHERE q.started_at >= timestamptz '2026-12-20 19:07:00+00' AND q.outcome IN ('sent', 'partial') AND q.push_ok > 0),
  'tester_list_is_one_account',   (SELECT count(*) = 1 FROM public.event_testers),
  'control_ledger_before',        EXISTS (SELECT 1 FROM public.event_reminder_sends WHERE sent_at < (SELECT t FROM since)),
  'control_runs_before',          EXISTS (SELECT 1 FROM public.event_reminder_runs WHERE started_at < (SELECT t FROM since)),
  'control_events_visible',       EXISTS (SELECT 1 FROM public.events)
) AS result;
