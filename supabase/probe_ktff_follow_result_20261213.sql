-- Read-only. Canlı Skor follow push, 2026-12-13: why the Cihangir GSK – Mağusa Türk Gücü result (match 24313, scored
-- 2026-12-12 14:07 UTC) never went out, and when the Yenicami AK – Küçük Kaymaklı TSK reminder (match 24308) did.
-- One row per follower row of those two matches (team follows of either side in that league + match follows).
-- NO user id, email, token or name: only kind, booleans and timestamps. Results are sealed (open with
-- scripts/readonly-results.mjs; vault only). Berke's go for user rows: 2026-12-13.
WITH m AS (
  SELECT match_id, league_id, home_team_id, away_team_id, scored_at, kickoff_at FROM public.ktff_fixtures WHERE match_id IN (24313, 24308)
), rows AS (
  SELECT m.match_id, 'team'::text AS follow_kind, t.user_id, t.created_at FROM m
    JOIN public.ktff_team_follows t ON t.team_id IN (m.home_team_id, m.away_team_id) AND t.league_id = m.league_id
  UNION ALL
  SELECT m.match_id, 'match', f.user_id, f.created_at FROM m JOIN public.ktff_match_follows f ON f.match_id = m.match_id
)
SELECT r.match_id,
       r.follow_kind,
       dense_rank() OVER (ORDER BY r.user_id) AS person_no,          -- same number = same person, not an id
       (SELECT u.is_anonymous FROM auth.users u WHERE u.id = r.user_id) AS guest,
       to_char(r.created_at AT TIME ZONE 'UTC', 'MM-DD HH24:MI:SS') AS followed_utc,
       to_char(m.scored_at AT TIME ZONE 'UTC', 'MM-DD HH24:MI:SS') AS scored_utc,
       (r.created_at < m.scored_at) AS followed_before_score,
       EXISTS (SELECT 1 FROM public.profiles p WHERE p.id = r.user_id AND coalesce(p.push_token, '') <> '') AS has_profile_token,
       EXISTS (SELECT 1 FROM public.ktff_follow_settings z WHERE z.user_id = r.user_id AND coalesce(z.push_token, '') <> '') AS has_follow_token,
       (SELECT to_char(z.updated_at AT TIME ZONE 'UTC', 'MM-DD HH24:MI:SS') FROM public.ktff_follow_settings z WHERE z.user_id = r.user_id) AS settings_updated_utc,
       (SELECT z.push_on FROM public.ktff_follow_settings z WHERE z.user_id = r.user_id) AS push_on,
       (SELECT string_agg(k.kind || '@' || to_char(k.noted_at AT TIME ZONE 'UTC', 'MM-DD HH24:MI'), ', ') FROM public.ktff_follow_no_token k
         WHERE k.user_id = r.user_id AND k.match_id = r.match_id) AS no_token_markers_utc,
       (SELECT string_agg(s.kind || '@' || to_char(s.sent_at AT TIME ZONE 'UTC', 'MM-DD HH24:MI:SS'), ', ') FROM public.ktff_follow_sends s
         WHERE s.user_id = r.user_id AND s.match_id = r.match_id) AS sends_utc
  FROM rows r JOIN m USING (match_id)
 ORDER BY r.match_id, person_no, r.follow_kind;
