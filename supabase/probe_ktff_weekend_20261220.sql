-- Read-only. Canlı Skor follow push, first real weekend (Sat 19 + Sun 20 Dec 2026, week 15). SELECTs only, one statement.
-- runs: every ktff_follow_runs row from 19 Dec 00:00 Famagusta that did something (not nothing_due): counts, Expo tickets, receipts.
-- matches: every fixture with kick-off on 19-20 Dec: kick-off, score arrival, reminder/result sends (count, first, last),
--   minutes from score to first result, reminders sent at/after kick-off, moved-kick-off re-reminders, no-phone markers.
-- rules: reminders at/after kick-off, sends in 22:30-08:00, runs that pushed in 22:30-08:00.
-- own_account: the sends of the one account in data_jobs_alert_recipients (Berke's everyday account): match, kind, time.
-- NO user id, email, token, ticket id or name. Results are sealed (scripts/readonly-results.mjs; vault only).
WITH w AS (
  SELECT timestamptz '2026-12-19 00:00 Asia/Famagusta' AS from_at, timestamptz '2026-12-21 00:00 Asia/Famagusta' AS to_at
), fx AS (
  SELECT f.* FROM public.ktff_fixtures f, w WHERE f.kickoff_at >= w.from_at AND f.kickoff_at < w.to_at
), s AS (
  SELECT x.* FROM public.ktff_follow_sends x, w WHERE x.sent_at >= w.from_at
)
SELECT json_build_object(
  'now_famagusta', to_char(now() AT TIME ZONE 'Asia/Famagusta', 'Dy DD.MM HH24:MI'),
  'control_role_bypasses_rls', (SELECT rolbypassrls FROM pg_catalog.pg_roles WHERE rolname = current_user),
  'runs', (SELECT coalesce(json_agg(json_build_object(
      'at', to_char(r.started_at AT TIME ZONE 'Asia/Famagusta', 'DD.MM HH24:MI:SS'), 'outcome', r.outcome,
      'reminders', r.reminders, 're_reminders', r.re_reminders, 'results', r.results, 'combined', r.combined_pushes,
      'corrections', r.corrections, 'attempted', r.push_attempted, 'expo_ok', r.push_ok, 'expo_errors', r.push_errors,
      'error_kinds', r.error_kinds,
      'receipts_at', to_char(r.receipts_checked_at AT TIME ZONE 'Asia/Famagusta', 'DD.MM HH24:MI'),
      'receipt_tickets', r.receipt_tickets, 'receipt_ok', r.receipt_ok, 'receipt_errors', r.receipt_errors,
      'receipt_missing', r.receipt_missing, 'receipt_kinds', r.receipt_kinds,
      'ticket_ids_pending', (r.ticket_ids IS NOT NULL)) ORDER BY r.started_at), '[]'::json)
    FROM public.ktff_follow_runs r, w WHERE r.started_at >= w.from_at AND r.outcome <> 'nothing_due'),
  'run_outcomes', (SELECT json_object_agg(o, n) FROM (SELECT r.outcome AS o, count(*) AS n FROM public.ktff_follow_runs r, w
    WHERE r.started_at >= w.from_at GROUP BY 1) q),
  'matches', (SELECT coalesce(json_agg(json_build_object(
      'match', f.match_id, 'league', f.league_id, 'week', f.week,
      'kickoff', to_char(f.kickoff_at AT TIME ZONE 'Asia/Famagusta', 'DD.MM HH24:MI'),
      'scored', (f.home_score IS NOT NULL AND f.away_score IS NOT NULL),
      'scored_at', to_char(f.scored_at AT TIME ZONE 'Asia/Famagusta', 'DD.MM HH24:MI:SS'),
      'reminders', (SELECT count(*) FROM s WHERE s.match_id = f.match_id AND s.kind = 'reminder'),
      'reminder_first', (SELECT to_char(min(s.sent_at) AT TIME ZONE 'Asia/Famagusta', 'HH24:MI:SS') FROM s WHERE s.match_id = f.match_id AND s.kind = 'reminder'),
      'reminder_last', (SELECT to_char(max(s.sent_at) AT TIME ZONE 'Asia/Famagusta', 'HH24:MI:SS') FROM s WHERE s.match_id = f.match_id AND s.kind = 'reminder'),
      'reminders_at_or_after_kickoff', (SELECT count(*) FROM s WHERE s.match_id = f.match_id AND s.kind = 'reminder' AND s.sent_at >= f.kickoff_at),
      're_reminded', (SELECT count(*) FROM s WHERE s.match_id = f.match_id AND s.kind = 'reminder' AND s.re_reminded),
      'results', (SELECT count(*) FROM s WHERE s.match_id = f.match_id AND s.kind = 'result'),
      'result_first', (SELECT to_char(min(s.sent_at) AT TIME ZONE 'Asia/Famagusta', 'HH24:MI:SS') FROM s WHERE s.match_id = f.match_id AND s.kind = 'result'),
      'result_last', (SELECT to_char(max(s.sent_at) AT TIME ZONE 'Asia/Famagusta', 'HH24:MI:SS') FROM s WHERE s.match_id = f.match_id AND s.kind = 'result'),
      'min_score_to_first_result', (SELECT round(extract(epoch FROM min(s.sent_at) - f.scored_at) / 60, 1) FROM s WHERE s.match_id = f.match_id AND s.kind = 'result'),
      'results_score_differs_from_now', (SELECT count(*) FROM s WHERE s.match_id = f.match_id AND s.kind = 'result'
         AND (s.sent_home_score IS DISTINCT FROM f.home_score OR s.sent_away_score IS DISTINCT FROM f.away_score)),
      'no_phone_markers', (SELECT count(*) FROM public.ktff_follow_no_token k, w WHERE k.match_id = f.match_id AND k.noted_at >= w.from_at)
    ) ORDER BY f.kickoff_at, f.league_id, f.match_id), '[]'::json) FROM fx f),
  'rules', json_build_object(
    'reminders_at_or_after_kickoff', (SELECT count(*) FROM s JOIN public.ktff_fixtures f USING (match_id) WHERE s.kind = 'reminder' AND s.sent_at >= f.kickoff_at),
    'sends_in_quiet_hours', (SELECT count(*) FROM s WHERE (s.sent_at AT TIME ZONE 'Asia/Famagusta')::time >= time '22:30'
                                                       OR (s.sent_at AT TIME ZONE 'Asia/Famagusta')::time < time '08:00'),
    'runs_pushing_in_quiet_hours', (SELECT count(*) FROM public.ktff_follow_runs r, w WHERE r.started_at >= w.from_at AND r.push_attempted > 0
       AND ((r.started_at AT TIME ZONE 'Asia/Famagusta')::time >= time '22:30' OR (r.started_at AT TIME ZONE 'Asia/Famagusta')::time < time '08:00')),
    'sends_outside_weekend_fixtures', (SELECT count(*) FROM s WHERE s.match_id NOT IN (SELECT match_id FROM fx)),
    'sends_rows_total', (SELECT count(*) FROM s),
    'attempted_total', (SELECT coalesce(sum(r.push_attempted), 0) FROM public.ktff_follow_runs r, w WHERE r.started_at >= w.from_at)),
  'own_account', json_build_object(
    'recipients_rows', (SELECT count(*) FROM public.data_jobs_alert_recipients),
    'sends', (SELECT coalesce(json_agg(json_build_object('match', s.match_id, 'kind', s.kind,
        'at', to_char(s.sent_at AT TIME ZONE 'Asia/Famagusta', 'DD.MM HH24:MI:SS')) ORDER BY s.sent_at), '[]'::json)
      FROM s WHERE s.user_id = (SELECT user_id FROM public.data_jobs_alert_recipients LIMIT 1)
        AND (SELECT count(*) FROM public.data_jobs_alert_recipients) = 1))
) AS weekend;
