-- ═══════════════════════════════════════════════════════════════════════════
-- 20261283 — Canlı Skor follow: a follower with no push token is counted and warned about, and stops holding the gate open
-- ═══════════════════════════════════════════════════════════════════════════
--
-- WHY (production, 2026-12-12)
--   ktff-follow-push found a due result for a follower with no profiles.push_token and dropped them silently: nothing was claimed, the
--   run ended 'nothing_due' (Data jobs: ok), and because the result row was never written ktff_follow_due() stayed true, so the cron POSTed
--   every 15 minutes for 24 hours for a result nobody could receive.
--
-- WHAT THIS FILE DOES
--   1. ktff_follow_runs: + no_token integer NOT NULL DEFAULT 0 (people skipped for having no token in that run; a count, no ids);
--      ktff_follow_runs_counts_check gains no_token >= 0; ktff_follow_runs_outcome_check gains 'no_token' (due candidates, none reachable).
--   2. NEW TABLE ktff_follow_no_token (person, match, kind reminder|result, noted_at): the function records one marker per skipped
--      (person, match, kind). PK (person, match, kind); FK to auth.users ON DELETE CASCADE; RLS on, ZERO policies, no grant to anon or
--      authenticated, service_role only (like the ledger). Purged after 30 days by the existing purge-ktff-follows cron (re-created here).
--   3. NEW ktff_follow_skipped_no_token(person, match, kind): true when a marker exists AND the person's profile STILL has no push token.
--      The moment a token appears the marker stops counting (no timestamps to compare: "no token now" is the whole test).
--   4. ktff_follow_due_at(timestamptz): the same body as 20261275 with ONE extra condition per follower in each of its four branches:
--      AND NOT ktff_follow_skipped_no_token(follower, match, kind). Everything else (quiet hours, 15-75 min window, 24 h result freshness,
--      kick-off within 3 days, the push switch, the ledger test) is untouched, so a token that appears while a result is still due makes
--      the gate true again and the next run sends it; with no token the gate stays false and the 15-minute calls stop.
--   The function code (ktff-follow-push) is a separate deploy; deploy it AFTER this file is applied (it writes the new column).
--
-- WHO CAN DO WHAT AFTER THIS FILE
--   ktff_follow_no_token: nobody reads or writes it through the app (anon and authenticated hold no privilege, no policy exists);
--   service_role (the sender) can read, insert, update and delete it. A person's own follow rows and policies are unchanged
--   (own rows only, guests included). The helper and the gate stay owner / service_role only.
--
-- WHAT THE PREFLIGHT REFUSES ON (nothing applied)
--   20261275_ktff_follow.sql not recorded; the new table, column or helper already present; ktff_follow_due_at missing, not SQL / STABLE /
--   INVOKER / owned by postgres / search_path-pinned, its body not equal to the 20261275 body, or EXECUTE held by anon, authenticated or
--   PUBLIC; the two ktff_follow_runs CHECKs missing or already carrying no_token / not carrying the 12 old outcomes; profiles.push_token
--   missing; purge-ktff-follows not exactly one active job with the three 20261275 deletes and no no-token delete yet.
--
-- ASSERTIONS AFTER THE CHANGE (inside the transaction; any failure rolls everything back)
--   The new gate body minus the four reviewed fragments equals the 20261275 body (each fragment exactly once); flags, owner and EXECUTE grants
--   of the gate identical to before; the table's RLS, zero policies, grants (positive control: service_role has them), one cascading FK,
--   PK and CHECK; the column and both CHECKs (12 old outcomes + no_token); the helper's flags and grants; the purge job carries the four
--   deletes. Nothing printed is a user count or id.
--
-- Apply: dry first, then -f apply=true after Berke's go. Rollback: re-create the 20261275 ktff_follow_due_at body (the $old$ text below),
--   then DROP FUNCTION ktff_follow_skipped_no_token, DROP TABLE ktff_follow_no_token, drop the column and re-add the two old CHECKs.
-- ═══════════════════════════════════════════════════════════════════════════

SET ROLE postgres;

BEGIN;

SET LOCAL lock_timeout = '5s';

-- ─── Preflight: print the live state, refuse on any surprise ────────────────
DO $$
DECLARE
  v_oid   oid := to_regprocedure('public.ktff_follow_due_at(timestamptz)');
  v_acl   text;
  v_old   constant text := $old$
  SELECT coalesce(
    (p_now AT TIME ZONE 'Asia/Famagusta')::time >= time '08:00'
    AND (p_now AT TIME ZONE 'Asia/Famagusta')::time < time '22:30'
    AND (
      EXISTS (
        SELECT 1 FROM public.ktff_fixtures f
         WHERE f.kickoff_at >= p_now + interval '15 minutes' AND f.kickoff_at <= p_now + interval '75 minutes'
           AND coalesce(f.match_local, '') !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2} 00:00'
           AND (EXISTS (SELECT 1 FROM public.ktff_match_follows m WHERE m.match_id = f.match_id
                          AND NOT EXISTS (SELECT 1 FROM public.ktff_follow_settings z WHERE z.user_id = m.user_id AND NOT z.push_on))
                OR EXISTS (SELECT 1 FROM public.ktff_team_follows t WHERE t.team_id IN (f.home_team_id, f.away_team_id)
                          AND public.ktff_team_follow_matches(t.team_id, t.league_id, f.league_id)
                          AND NOT EXISTS (SELECT 1 FROM public.ktff_follow_settings z WHERE z.user_id = t.user_id AND NOT z.push_on))))
      OR EXISTS (
        SELECT 1 FROM public.ktff_fixtures f
         WHERE f.scored_at >= p_now - interval '24 hours' AND f.kickoff_at >= p_now - interval '3 days'
           AND (EXISTS (SELECT 1 FROM public.ktff_match_follows m WHERE m.match_id = f.match_id AND m.created_at < f.scored_at
                          AND NOT EXISTS (SELECT 1 FROM public.ktff_follow_settings z WHERE z.user_id = m.user_id AND NOT z.push_on)
                          AND NOT EXISTS (SELECT 1 FROM public.ktff_follow_sends s WHERE s.user_id = m.user_id AND s.match_id = f.match_id AND s.kind = 'result'))
                OR EXISTS (SELECT 1 FROM public.ktff_team_follows t WHERE t.team_id IN (f.home_team_id, f.away_team_id) AND t.created_at < f.scored_at
                          AND public.ktff_team_follow_matches(t.team_id, t.league_id, f.league_id)
                          AND NOT EXISTS (SELECT 1 FROM public.ktff_follow_settings z WHERE z.user_id = t.user_id AND NOT z.push_on)
                          AND NOT EXISTS (SELECT 1 FROM public.ktff_follow_sends s WHERE s.user_id = t.user_id AND s.match_id = f.match_id AND s.kind = 'result')))
      )
    ), false);
$old$;
  v_outs  text[] := ARRAY['running', 'sent', 'partial', 'push_failed', 'nothing_due', 'quiet_hours', 'paused', 'testers_sent',
                          'fixtures_query_failed', 'follows_query_failed', 'profiles_query_failed', 'claim_failed'];
  v_o     text;
  v_def   text;
  v_n     int;
BEGIN
  IF to_regclass('public.ktff_follow_runs') IS NULL OR to_regclass('public.ktff_follow_sends') IS NULL OR to_regclass('public.profiles') IS NULL
     OR to_regclass('public.schema_migrations_applied') IS NULL THEN
    RAISE EXCEPTION 'REFUSING: ktff_follow_runs, ktff_follow_sends, profiles or schema_migrations_applied is missing. Nothing applied.';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.schema_migrations_applied WHERE filename = '20261275_ktff_follow.sql') THEN
    RAISE EXCEPTION 'REFUSING: 20261275_ktff_follow.sql is not recorded as applied. Nothing applied.';
  END IF;
  IF to_regclass('public.ktff_follow_no_token') IS NOT NULL OR to_regprocedure('public.ktff_follow_skipped_no_token(uuid,integer,text)') IS NOT NULL
     OR EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'ktff_follow_runs' AND column_name = 'no_token') THEN
    RAISE EXCEPTION 'REFUSING: the no-token table, helper or column already exists (applied before, or drifted). Nothing applied.';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'profiles' AND column_name = 'push_token' AND data_type = 'text') THEN
    RAISE EXCEPTION 'REFUSING: profiles.push_token (text) is missing. Nothing applied.';
  END IF;
  IF v_oid IS NULL THEN
    RAISE EXCEPTION 'REFUSING: public.ktff_follow_due_at(timestamptz) is missing. Nothing applied.';
  END IF;
  IF (SELECT p.prosrc FROM pg_proc p WHERE p.oid = v_oid) IS DISTINCT FROM v_old THEN
    RAISE EXCEPTION 'REFUSING: the live ktff_follow_due_at() body is not the 20261275 body (already changed, or drifted). Nothing applied.';
  END IF;
  IF NOT COALESCE((SELECT NOT p.prosecdef AND p.provolatile = 's' AND pg_get_userbyid(p.proowner) = 'postgres' AND p.proconfig = ARRAY['search_path=public, pg_temp']
                          AND p.prorettype = 'boolean'::regtype AND p.prolang = (SELECT l.oid FROM pg_language l WHERE l.lanname = 'sql')
                     FROM pg_proc p WHERE p.oid = v_oid), false) THEN
    RAISE EXCEPTION 'REFUSING: ktff_follow_due_at() is not a postgres-owned STABLE SQL SECURITY INVOKER function with search_path public, pg_temp. Nothing applied.';
  END IF;
  IF has_function_privilege('anon', v_oid, 'EXECUTE') OR has_function_privilege('authenticated', v_oid, 'EXECUTE')
     OR EXISTS (SELECT 1 FROM pg_proc p, aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) a WHERE p.oid = v_oid AND a.grantee = 0) THEN
    RAISE EXCEPTION 'REFUSING: anon, authenticated or PUBLIC can EXECUTE ktff_follow_due_at(). Nothing applied.';
  END IF;
  SELECT COALESCE(string_agg(CASE WHEN a.grantee = 0 THEN 'PUBLIC' ELSE pg_get_userbyid(a.grantee) END || ':' || a.privilege_type || CASE WHEN a.is_grantable THEN '+grant' ELSE '' END,
                             ', ' ORDER BY CASE WHEN a.grantee = 0 THEN 'PUBLIC' ELSE pg_get_userbyid(a.grantee) END, a.privilege_type), 'none')
    INTO v_acl FROM pg_proc p, aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) a WHERE p.oid = v_oid;
  RAISE NOTICE 'ktff_follow_due_at() EXECUTE / ACL snapshot before: %', v_acl;
  PERFORM set_config('knt.acl', v_acl, true);

  SELECT pg_get_constraintdef(c.oid) INTO v_def FROM pg_constraint c WHERE c.conrelid = to_regclass('public.ktff_follow_runs') AND c.conname = 'ktff_follow_runs_outcome_check';
  IF v_def IS NULL OR v_def LIKE '%no_token%' THEN
    RAISE EXCEPTION 'REFUSING: ktff_follow_runs_outcome_check is missing or already carries no_token. Nothing applied.';
  END IF;
  FOREACH v_o IN ARRAY v_outs LOOP
    IF strpos(v_def, '''' || v_o || '''') = 0 THEN RAISE EXCEPTION 'REFUSING: ktff_follow_runs_outcome_check does not carry the outcome %. Nothing applied.', v_o; END IF;
  END LOOP;
  SELECT pg_get_constraintdef(c.oid) INTO v_def FROM pg_constraint c WHERE c.conrelid = to_regclass('public.ktff_follow_runs') AND c.conname = 'ktff_follow_runs_counts_check';
  IF v_def IS NULL OR v_def LIKE '%no_token%' OR strpos(v_def, 'push_ok + push_errors') = 0 THEN
    RAISE EXCEPTION 'REFUSING: ktff_follow_runs_counts_check is missing, already carries no_token, or is not the 20261275 check. Nothing applied.';
  END IF;

  SELECT count(*) INTO v_n FROM cron.job WHERE jobname = 'purge-ktff-follows';
  IF v_n IS DISTINCT FROM 1 THEN RAISE EXCEPTION 'REFUSING: purge-ktff-follows is not exactly one cron job. Nothing applied.'; END IF;
  IF NOT EXISTS (SELECT 1 FROM cron.job WHERE jobname = 'purge-ktff-follows' AND active AND schedule = '19 3 * * *'
                    AND command LIKE '%DELETE FROM public.ktff_match_follows m%'
                    AND command LIKE '%DELETE FROM public.ktff_follow_sends WHERE sent_at < now() - interval ''30 days''%'
                    AND command LIKE '%DELETE FROM public.ktff_follow_runs WHERE started_at < now() - interval ''90 days''%'
                    AND command NOT LIKE '%ktff_follow_no_token%') THEN
    RAISE EXCEPTION 'REFUSING: purge-ktff-follows is not the active 19 3 * * * job with the three 20261275 deletes and no no-token delete. Nothing applied.';
  END IF;
  RAISE NOTICE 'preflight clean';
END $$;

-- ─── 1. The marker table ────────────────────────────────────────────────────
CREATE TABLE public.ktff_follow_no_token (
  user_id  uuid        NOT NULL,
  match_id int         NOT NULL,
  kind     text        NOT NULL,
  noted_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT ktff_follow_no_token_pkey PRIMARY KEY (user_id, match_id, kind),
  CONSTRAINT ktff_follow_no_token_user_id_fkey FOREIGN KEY (user_id) REFERENCES auth.users (id) ON DELETE CASCADE,
  CONSTRAINT ktff_follow_no_token_kind_check CHECK (kind IN ('reminder', 'result'))
);
CREATE INDEX ktff_follow_no_token_noted_idx ON public.ktff_follow_no_token (noted_at);
COMMENT ON TABLE public.ktff_follow_no_token IS
  'Canlı Skor: one marker per (person, match, kind) the sender skipped because the person had no push token. The gate ignores a marked follower while the profile still has no token. RLS on, no policy, no app grant; service_role only; 30-day purge. See 20261283_ktff_follow_no_token.sql.';
ALTER TABLE public.ktff_follow_no_token ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.ktff_follow_no_token FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.ktff_follow_no_token TO service_role;

-- ─── 2. The run log: a count and a new outcome ──────────────────────────────
ALTER TABLE public.ktff_follow_runs ADD COLUMN no_token int NOT NULL DEFAULT 0;
COMMENT ON COLUMN public.ktff_follow_runs.no_token IS 'People skipped in this run because their profile had no push token (a count, never ids). 20261283.';
ALTER TABLE public.ktff_follow_runs DROP CONSTRAINT ktff_follow_runs_outcome_check;
ALTER TABLE public.ktff_follow_runs ADD CONSTRAINT ktff_follow_runs_outcome_check CHECK (outcome IN
  ('running', 'sent', 'partial', 'push_failed', 'nothing_due', 'quiet_hours', 'paused', 'testers_sent',
   'fixtures_query_failed', 'follows_query_failed', 'profiles_query_failed', 'claim_failed', 'no_token'));
ALTER TABLE public.ktff_follow_runs DROP CONSTRAINT ktff_follow_runs_counts_check;
ALTER TABLE public.ktff_follow_runs ADD CONSTRAINT ktff_follow_runs_counts_check CHECK (
  reminders >= 0 AND re_reminders >= 0 AND results >= 0 AND combined_pushes >= 0 AND corrections >= 0
  AND push_attempted >= 0 AND push_ok >= 0 AND push_errors >= 0 AND no_token >= 0 AND push_ok + push_errors <= push_attempted);

-- ─── 3. The helper ──────────────────────────────────────────────────────────
CREATE FUNCTION public.ktff_follow_skipped_no_token(p_user uuid, p_match integer, p_kind text)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY INVOKER
SET search_path = public, pg_temp
AS $$
  SELECT EXISTS (SELECT 1 FROM public.ktff_follow_no_token k WHERE k.user_id = p_user AND k.match_id = p_match AND k.kind = p_kind)
     AND NOT EXISTS (SELECT 1 FROM public.profiles p WHERE p.id = p_user AND p.push_token IS NOT NULL AND p.push_token <> '');
$$;
COMMENT ON FUNCTION public.ktff_follow_skipped_no_token(uuid, integer, text) IS
  'True when the sender recorded a no-token skip for (person, match, kind) AND the person''s profile still has no push token; a token that appears makes it false again. Owner / service_role only. 20261283.';
REVOKE ALL ON FUNCTION public.ktff_follow_skipped_no_token(uuid, integer, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.ktff_follow_skipped_no_token(uuid, integer, text) TO service_role;

-- ─── 4. The gate: the 20261275 body plus four reviewed fragments ────────────
CREATE OR REPLACE FUNCTION public.ktff_follow_due_at(p_now timestamptz)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY INVOKER
SET search_path = public, pg_temp
AS $fn$
  SELECT coalesce(
    (p_now AT TIME ZONE 'Asia/Famagusta')::time >= time '08:00'
    AND (p_now AT TIME ZONE 'Asia/Famagusta')::time < time '22:30'
    AND (
      EXISTS (
        SELECT 1 FROM public.ktff_fixtures f
         WHERE f.kickoff_at >= p_now + interval '15 minutes' AND f.kickoff_at <= p_now + interval '75 minutes'
           AND coalesce(f.match_local, '') !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2} 00:00'
           AND (EXISTS (SELECT 1 FROM public.ktff_match_follows m WHERE m.match_id = f.match_id
                          AND NOT EXISTS (SELECT 1 FROM public.ktff_follow_settings z WHERE z.user_id = m.user_id AND NOT z.push_on)
                          AND NOT public.ktff_follow_skipped_no_token(m.user_id, f.match_id, 'reminder'))
                OR EXISTS (SELECT 1 FROM public.ktff_team_follows t WHERE t.team_id IN (f.home_team_id, f.away_team_id)
                          AND public.ktff_team_follow_matches(t.team_id, t.league_id, f.league_id)
                          AND NOT EXISTS (SELECT 1 FROM public.ktff_follow_settings z WHERE z.user_id = t.user_id AND NOT z.push_on)
                          AND NOT public.ktff_follow_skipped_no_token(t.user_id, f.match_id, 'reminder'))))
      OR EXISTS (
        SELECT 1 FROM public.ktff_fixtures f
         WHERE f.scored_at >= p_now - interval '24 hours' AND f.kickoff_at >= p_now - interval '3 days'
           AND (EXISTS (SELECT 1 FROM public.ktff_match_follows m WHERE m.match_id = f.match_id AND m.created_at < f.scored_at
                          AND NOT EXISTS (SELECT 1 FROM public.ktff_follow_settings z WHERE z.user_id = m.user_id AND NOT z.push_on)
                          AND NOT public.ktff_follow_skipped_no_token(m.user_id, f.match_id, 'result')
                          AND NOT EXISTS (SELECT 1 FROM public.ktff_follow_sends s WHERE s.user_id = m.user_id AND s.match_id = f.match_id AND s.kind = 'result'))
                OR EXISTS (SELECT 1 FROM public.ktff_team_follows t WHERE t.team_id IN (f.home_team_id, f.away_team_id) AND t.created_at < f.scored_at
                          AND public.ktff_team_follow_matches(t.team_id, t.league_id, f.league_id)
                          AND NOT EXISTS (SELECT 1 FROM public.ktff_follow_settings z WHERE z.user_id = t.user_id AND NOT z.push_on)
                          AND NOT public.ktff_follow_skipped_no_token(t.user_id, f.match_id, 'result')
                          AND NOT EXISTS (SELECT 1 FROM public.ktff_follow_sends s WHERE s.user_id = t.user_id AND s.match_id = f.match_id AND s.kind = 'result')))
      )
    ), false);
$fn$;
COMMENT ON FUNCTION public.ktff_follow_due_at(timestamptz) IS
  'The gate at a given instant (so it can be tested): false in quiet hours (22:30-08:00 Famagusta) or with nothing to send; true when a followed match is 15-75 min away (real time) or a followed score arrived in the last 24 h and has no result row; a follower the sender skipped for having no push token (ktff_follow_no_token) does not count while the profile still has none. Owner / service_role only. 20261275, 20261283.';

-- ─── 5. The purge job also clears the markers (30 days, like the ledger) ────
SELECT cron.unschedule('purge-ktff-follows') WHERE EXISTS (SELECT 1 FROM cron.job WHERE jobname = 'purge-ktff-follows');
SELECT cron.schedule('purge-ktff-follows', '19 3 * * *', $job$
  DELETE FROM public.ktff_match_follows m
   WHERE EXISTS (SELECT 1 FROM public.ktff_fixtures f WHERE f.match_id = m.match_id AND f.kickoff_at < now() - interval '30 days')
      OR (NOT EXISTS (SELECT 1 FROM public.ktff_fixtures f WHERE f.match_id = m.match_id) AND m.created_at < now() - interval '30 days');
  DELETE FROM public.ktff_follow_sends WHERE sent_at < now() - interval '30 days';
  DELETE FROM public.ktff_follow_runs WHERE started_at < now() - interval '90 days';
  DELETE FROM public.ktff_follow_no_token WHERE noted_at < now() - interval '30 days';
$job$);

-- ─── Assertions: the new state, derived from what is live ───────────────────
DO $$
DECLARE
  v_oid   oid := to_regprocedure('public.ktff_follow_due_at(timestamptz)');
  v_hoid  oid := to_regprocedure('public.ktff_follow_skipped_no_token(uuid,integer,text)');
  v_tbl   oid := to_regclass('public.ktff_follow_no_token');
  v_old   constant text := $old$
  SELECT coalesce(
    (p_now AT TIME ZONE 'Asia/Famagusta')::time >= time '08:00'
    AND (p_now AT TIME ZONE 'Asia/Famagusta')::time < time '22:30'
    AND (
      EXISTS (
        SELECT 1 FROM public.ktff_fixtures f
         WHERE f.kickoff_at >= p_now + interval '15 minutes' AND f.kickoff_at <= p_now + interval '75 minutes'
           AND coalesce(f.match_local, '') !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2} 00:00'
           AND (EXISTS (SELECT 1 FROM public.ktff_match_follows m WHERE m.match_id = f.match_id
                          AND NOT EXISTS (SELECT 1 FROM public.ktff_follow_settings z WHERE z.user_id = m.user_id AND NOT z.push_on))
                OR EXISTS (SELECT 1 FROM public.ktff_team_follows t WHERE t.team_id IN (f.home_team_id, f.away_team_id)
                          AND public.ktff_team_follow_matches(t.team_id, t.league_id, f.league_id)
                          AND NOT EXISTS (SELECT 1 FROM public.ktff_follow_settings z WHERE z.user_id = t.user_id AND NOT z.push_on))))
      OR EXISTS (
        SELECT 1 FROM public.ktff_fixtures f
         WHERE f.scored_at >= p_now - interval '24 hours' AND f.kickoff_at >= p_now - interval '3 days'
           AND (EXISTS (SELECT 1 FROM public.ktff_match_follows m WHERE m.match_id = f.match_id AND m.created_at < f.scored_at
                          AND NOT EXISTS (SELECT 1 FROM public.ktff_follow_settings z WHERE z.user_id = m.user_id AND NOT z.push_on)
                          AND NOT EXISTS (SELECT 1 FROM public.ktff_follow_sends s WHERE s.user_id = m.user_id AND s.match_id = f.match_id AND s.kind = 'result'))
                OR EXISTS (SELECT 1 FROM public.ktff_team_follows t WHERE t.team_id IN (f.home_team_id, f.away_team_id) AND t.created_at < f.scored_at
                          AND public.ktff_team_follow_matches(t.team_id, t.league_id, f.league_id)
                          AND NOT EXISTS (SELECT 1 FROM public.ktff_follow_settings z WHERE z.user_id = t.user_id AND NOT z.push_on)
                          AND NOT EXISTS (SELECT 1 FROM public.ktff_follow_sends s WHERE s.user_id = t.user_id AND s.match_id = f.match_id AND s.kind = 'result')))
      )
    ), false);
$old$;
  v_frags text[] := ARRAY[$fa1$
                          AND NOT public.ktff_follow_skipped_no_token(m.user_id, f.match_id, 'reminder')$fa1$, $fa2$
                          AND NOT public.ktff_follow_skipped_no_token(t.user_id, f.match_id, 'reminder')$fa2$, $fb1$
                          AND NOT public.ktff_follow_skipped_no_token(m.user_id, f.match_id, 'result')$fb1$, $fb2$
                          AND NOT public.ktff_follow_skipped_no_token(t.user_id, f.match_id, 'result')$fb2$];
  v_src   text;
  v_back  text;
  v_f     text;
  v_acl   text;
  v_def   text;
  v_o     text;
  v_n     int;
  v_names text;
BEGIN
  SELECT p.prosrc INTO v_src FROM pg_proc p WHERE p.oid = v_oid;
  v_back := v_src;
  FOREACH v_f IN ARRAY v_frags LOOP
    IF (length(v_src) - length(replace(v_src, v_f, ''))) / length(v_f) IS DISTINCT FROM 1 THEN
      RAISE EXCEPTION 'ktff_follow_due_at(): a reviewed fragment does not occur exactly once';
    END IF;
    v_back := replace(v_back, v_f, '');
  END LOOP;
  RAISE NOTICE 'live gate body minus the four reviewed fragments equals the 20261275 body: %', v_back = v_old;
  IF v_back IS DISTINCT FROM v_old OR v_src = v_old THEN
    RAISE EXCEPTION 'ktff_follow_due_at(): the live body is not the 20261275 body with exactly the four fragments added';
  END IF;
  IF NOT COALESCE((SELECT NOT p.prosecdef AND p.provolatile = 's' AND pg_get_userbyid(p.proowner) = 'postgres' AND p.proconfig = ARRAY['search_path=public, pg_temp']
                          AND p.prorettype = 'boolean'::regtype AND p.prolang = (SELECT l.oid FROM pg_language l WHERE l.lanname = 'sql')
                     FROM pg_proc p WHERE p.oid = v_oid), false) THEN
    RAISE EXCEPTION 'ktff_follow_due_at(): flags, owner, language or search_path changed';
  END IF;
  SELECT COALESCE(string_agg(CASE WHEN a.grantee = 0 THEN 'PUBLIC' ELSE pg_get_userbyid(a.grantee) END || ':' || a.privilege_type || CASE WHEN a.is_grantable THEN '+grant' ELSE '' END,
                             ', ' ORDER BY CASE WHEN a.grantee = 0 THEN 'PUBLIC' ELSE pg_get_userbyid(a.grantee) END, a.privilege_type), 'none')
    INTO v_acl FROM pg_proc p, aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) a WHERE p.oid = v_oid;
  IF v_acl IS DISTINCT FROM current_setting('knt.acl', true) THEN RAISE EXCEPTION 'the EXECUTE grants of ktff_follow_due_at() changed'; END IF;
  IF NOT has_function_privilege('service_role', v_oid, 'EXECUTE') OR has_function_privilege('anon', v_oid, 'EXECUTE') OR has_function_privilege('authenticated', v_oid, 'EXECUTE') THEN
    RAISE EXCEPTION 'ktff_follow_due_at() grants are wrong';
  END IF;
  IF strpos(obj_description(v_oid, 'pg_proc'), '20261283') = 0 THEN RAISE EXCEPTION 'the gate comment was not updated'; END IF;

  -- the helper: one overload, INVOKER, STABLE, pinned search_path, owner / service_role only (positive control: service_role has it)
  IF v_hoid IS NULL OR (SELECT count(*) FROM pg_proc p WHERE p.pronamespace = 'public'::regnamespace AND p.proname = 'ktff_follow_skipped_no_token') IS DISTINCT FROM 1 THEN
    RAISE EXCEPTION 'ktff_follow_skipped_no_token(): missing or more than one overload';
  END IF;
  IF NOT COALESCE((SELECT NOT p.prosecdef AND p.provolatile = 's' AND p.proconfig = ARRAY['search_path=public, pg_temp'] AND pg_get_userbyid(p.proowner) = 'postgres'
                          AND p.prorettype = 'boolean'::regtype AND p.prolang = (SELECT l.oid FROM pg_language l WHERE l.lanname = 'sql')
                     FROM pg_proc p WHERE p.oid = v_hoid), false) THEN
    RAISE EXCEPTION 'ktff_follow_skipped_no_token(): flags, owner, language or search_path are wrong';
  END IF;
  IF NOT has_function_privilege('service_role', v_hoid, 'EXECUTE') OR has_function_privilege('anon', v_hoid, 'EXECUTE') OR has_function_privilege('authenticated', v_hoid, 'EXECUTE')
     OR EXISTS (SELECT 1 FROM pg_proc p, aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) a WHERE p.oid = v_hoid AND a.grantee = 0) THEN
    RAISE EXCEPTION 'ktff_follow_skipped_no_token(): grants are wrong';
  END IF;

  -- the table: RLS on, no policy, nothing for anon / authenticated / PUBLIC (table or column), service_role has its four (positive control)
  IF NOT COALESCE((SELECT c.relrowsecurity FROM pg_class c WHERE c.oid = v_tbl), false) THEN RAISE EXCEPTION 'ktff_follow_no_token: RLS is off'; END IF;
  SELECT count(*), COALESCE(string_agg(policyname, ', '), 'none') INTO v_n, v_names FROM pg_policies WHERE schemaname = 'public' AND tablename = 'ktff_follow_no_token';
  RAISE NOTICE 'ktff_follow_no_token policies: % (%)', v_n, v_names;
  IF v_n IS DISTINCT FROM 0 THEN RAISE EXCEPTION 'ktff_follow_no_token must have no policy'; END IF;
  IF has_table_privilege('anon', v_tbl, 'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER') OR has_table_privilege('authenticated', v_tbl, 'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER')
     OR has_any_column_privilege('anon', v_tbl, 'SELECT,INSERT,UPDATE,REFERENCES') OR has_any_column_privilege('authenticated', v_tbl, 'SELECT,INSERT,UPDATE,REFERENCES')
     OR EXISTS (SELECT 1 FROM pg_class c, aclexplode(coalesce(c.relacl, acldefault('r', c.relowner))) a WHERE c.oid = v_tbl AND a.grantee = 0) THEN
    RAISE EXCEPTION 'ktff_follow_no_token: anon, authenticated or PUBLIC holds a privilege';
  END IF;
  IF NOT (has_table_privilege('service_role', v_tbl, 'SELECT') AND has_table_privilege('service_role', v_tbl, 'INSERT')
          AND has_table_privilege('service_role', v_tbl, 'UPDATE') AND has_table_privilege('service_role', v_tbl, 'DELETE')) THEN
    RAISE EXCEPTION 'ktff_follow_no_token: service_role lost its privileges';
  END IF;
  IF (SELECT count(*) FROM pg_constraint c WHERE c.conrelid = v_tbl AND c.contype = 'f') IS DISTINCT FROM 1
     OR NOT EXISTS (SELECT 1 FROM pg_constraint c WHERE c.conrelid = v_tbl AND c.contype = 'f' AND c.confrelid = 'auth.users'::regclass AND c.confdeltype = 'c' AND c.conname = 'ktff_follow_no_token_user_id_fkey')
     OR NOT EXISTS (SELECT 1 FROM pg_constraint c WHERE c.conrelid = v_tbl AND c.contype = 'p' AND c.conname = 'ktff_follow_no_token_pkey')
     OR NOT EXISTS (SELECT 1 FROM pg_constraint c WHERE c.conrelid = v_tbl AND c.contype = 'c' AND c.conname = 'ktff_follow_no_token_kind_check' AND pg_get_constraintdef(c.oid) LIKE '%reminder%' AND pg_get_constraintdef(c.oid) LIKE '%result%') THEN
    RAISE EXCEPTION 'ktff_follow_no_token: key, cascading foreign key or kind CHECK is wrong';
  END IF;

  -- the run log: the column and both CHECKs (12 old outcomes + no_token)
  IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'ktff_follow_runs' AND column_name = 'no_token'
                    AND data_type = 'integer' AND is_nullable = 'NO' AND column_default = '0') THEN
    RAISE EXCEPTION 'ktff_follow_runs.no_token is not integer NOT NULL DEFAULT 0';
  END IF;
  SELECT pg_get_constraintdef(c.oid) INTO v_def FROM pg_constraint c WHERE c.conrelid = to_regclass('public.ktff_follow_runs') AND c.conname = 'ktff_follow_runs_outcome_check';
  FOREACH v_o IN ARRAY ARRAY['running', 'sent', 'partial', 'push_failed', 'nothing_due', 'quiet_hours', 'paused', 'testers_sent',
                             'fixtures_query_failed', 'follows_query_failed', 'profiles_query_failed', 'claim_failed', 'no_token'] LOOP
    IF v_def IS NULL OR strpos(v_def, '''' || v_o || '''') = 0 THEN RAISE EXCEPTION 'ktff_follow_runs_outcome_check does not carry %', v_o; END IF;
  END LOOP;
  SELECT pg_get_constraintdef(c.oid) INTO v_def FROM pg_constraint c WHERE c.conrelid = to_regclass('public.ktff_follow_runs') AND c.conname = 'ktff_follow_runs_counts_check';
  IF v_def IS NULL OR strpos(v_def, 'no_token >= 0') = 0 OR strpos(v_def, 'push_ok + push_errors') = 0 OR strpos(v_def, 'corrections >= 0') = 0 THEN
    RAISE EXCEPTION 'ktff_follow_runs_counts_check is not the 20261275 check plus no_token >= 0';
  END IF;

  -- the purge job: still the one active 19 3 * * * job, now with four deletes
  IF NOT EXISTS (SELECT 1 FROM cron.job WHERE jobname = 'purge-ktff-follows' AND active AND schedule = '19 3 * * *'
                    AND command LIKE '%DELETE FROM public.ktff_match_follows m%'
                    AND command LIKE '%DELETE FROM public.ktff_follow_sends WHERE sent_at < now() - interval ''30 days''%'
                    AND command LIKE '%DELETE FROM public.ktff_follow_runs WHERE started_at < now() - interval ''90 days''%'
                    AND command LIKE '%DELETE FROM public.ktff_follow_no_token WHERE noted_at < now() - interval ''30 days''%')
     OR (SELECT count(*) FROM cron.job WHERE jobname = 'purge-ktff-follows') IS DISTINCT FROM 1 THEN
    RAISE EXCEPTION 'purge-ktff-follows is not the one active job with the four deletes';
  END IF;
  RAISE NOTICE 'assertions true: gate = 20261275 body + four reviewed fragments, helper, marker table (RLS on, 0 policies, service_role only), column + CHECKs, purge';
END $$;

-- ─── ledger:stamp:begin ──────────────────────────────────────────────
-- Machine-generated by scripts/migration-ledger.mjs --stamp. Do not hand-edit.
-- The checksum is of THIS FILE WITH THIS BLOCK STRIPPED, which is what lets the file
-- carry its own stamp. Everything between the markers is excluded from the checksum
-- but still runs — so it may contain NOTHING but this INSERT. See the note in the
-- generator: anything else here would execute on paste while leaving no trace in the
-- hash, and the ledger would be attesting a file it never actually verified.
--
-- This is also the LAST statement inside BEGIN/COMMIT: if a paste is truncated before
-- it, COMMIT is never reached and nothing applies.
INSERT INTO public.schema_migrations_applied (filename, checksum)
VALUES ('20261283_ktff_follow_no_token.sql', '67115e00b261aa983456522071248c00cfe418128e061a3ecea081ef5b61d037')
ON CONFLICT (filename) DO UPDATE
  SET checksum = excluded.checksum, applied_at = now(), applied_by = current_user;
-- ─── ledger:stamp:end ────────────────────────────────────────────────
COMMIT;

RESET ROLE;
NOTIFY pgrst, 'reload schema';

-- ─── Verification after applying (read-only, run alone) ─────────────────────
--   verify_schema QUERY 1: the 20261283_ktff_follow_no_token rows read OK.
--
-- ─── Rollback ───────────────────────────────────────────────────────────────
--   See the header. Not wanted: it brings back the 15-minute calls for a result nobody can receive.
