-- Read-only probe (Berke, 2026-12-14): today's admin_push_sends rows after the duty_swap stopgap (#789, admin-push v11)
-- and the live correction broadcast. Booleans only: no recipient counts, no admin id.
-- Expected: the two live duty_swap rows from 10:06/10:08, NO duty_swap row after the v11 deploy (10:48; a refusal writes
-- none), one test broadcast ~11:00, and one live broadcast (outcome sent; partial = some group failed, never resent).
-- Positive control: the 10:06/10:08 rows must appear, or this role cannot see the ledger.
SELECT to_char(s.created_at AT TIME ZONE 'Asia/Famagusta', 'HH24:MI:SS') AS at_famagusta,
       s.kind, s.test, s.outcome,
       to_char(s.finished_at AT TIME ZONE 'Asia/Famagusta', 'HH24:MI:SS') AS finished,
       (coalesce(s.notified, 0) > 0) AS wrote_in_app,
       (coalesce(s.push_ok, 0) > 0) AS any_push_ok,
       (coalesce(s.push_errors, 0) > 0) AS any_push_error,
       (SELECT string_agg(k, ',' ORDER BY k) FROM jsonb_object_keys(coalesce(s.error_kinds, '{}'::jsonb)) k) AS error_kinds
  FROM public.admin_push_sends s
 WHERE s.created_at >= '2026-12-14 06:00+00'
 ORDER BY s.created_at;
