-- Read-only. Canlı Skor follow push, 2026-12-14: the 14:56 UTC reminder for match 24309 (Dumlupınar TSK – Değirmenlik SK).
-- Part 1: every ktff_follow_runs row started 14:50–15:00 UTC (counts and Expo ticket error kinds; the table holds no ids).
-- Part 2: one row per follower row of 24309, as booleans only: which token the push used (profile first, else the
-- match-only one), whether the profile token equals the match-only token (same install), and whether another account
-- holds the same token. NO user id, email, token or name. Results are sealed (scripts/readonly-results.mjs; vault only).
SELECT 'run' AS part, to_char(r.started_at AT TIME ZONE 'UTC', 'MM-DD HH24:MI:SS') AS at_utc, r.outcome,
       r.reminders, r.results, r.push_attempted, r.push_ok, r.push_errors, r.error_kinds::text AS error_kinds,
       NULL::bigint AS person_no, NULL::text AS follow_kind, NULL::boolean AS guest, NULL::boolean AS has_profile_token,
       NULL::boolean AS has_follow_token, NULL::boolean AS profile_eq_follow_token, NULL::boolean AS token_shared_with_other_account,
       NULL::text AS sends_utc
  FROM public.ktff_follow_runs r
 WHERE r.started_at >= '2026-12-14 14:50+00' AND r.started_at < '2026-12-14 15:00+00'
UNION ALL
SELECT 'follower', to_char(x.created_at AT TIME ZONE 'UTC', 'MM-DD HH24:MI:SS'), NULL, NULL, NULL, NULL, NULL, NULL, NULL,
       dense_rank() OVER (ORDER BY x.user_id), x.follow_kind,
       (SELECT u.is_anonymous FROM auth.users u WHERE u.id = x.user_id),
       coalesce(p.push_token, '') <> '',
       coalesce(z.push_token, '') <> '',
       CASE WHEN coalesce(p.push_token, '') <> '' AND coalesce(z.push_token, '') <> '' THEN p.push_token = z.push_token END,
       EXISTS (SELECT 1 FROM public.profiles o WHERE o.id <> x.user_id AND coalesce(p.push_token, '') <> '' AND o.push_token = p.push_token),
       (SELECT string_agg(s.kind || '@' || to_char(s.sent_at AT TIME ZONE 'UTC', 'MM-DD HH24:MI:SS'), ', ') FROM public.ktff_follow_sends s
         WHERE s.user_id = x.user_id AND s.match_id = 24309)
  FROM (
    SELECT 'match'::text AS follow_kind, f.user_id, f.created_at FROM public.ktff_match_follows f WHERE f.match_id = 24309
    UNION ALL
    SELECT 'team', t.user_id, t.created_at FROM public.ktff_fixtures m
      JOIN public.ktff_team_follows t ON t.team_id IN (m.home_team_id, m.away_team_id) AND t.league_id = m.league_id
     WHERE m.match_id = 24309
  ) x
  LEFT JOIN public.profiles p ON p.id = x.user_id
  LEFT JOIN public.ktff_follow_settings z ON z.user_id = x.user_id
 ORDER BY 1 DESC, 2;
