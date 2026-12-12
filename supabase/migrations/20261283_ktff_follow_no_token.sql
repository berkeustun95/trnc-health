-- ═══════════════════════════════════════════════════════════════════════════
-- 20261283 — Canlı Skor follow: a follower with no push token is counted and warned about (Data jobs: amber, no admin push), a match-only
--            push token, and the gate stops waiting on someone nobody can reach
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
--   3. NEW ktff_follow_skipped_no_token(person, match, kind): true when a marker exists AND the person has NO push token now: neither
--      profiles.push_token nor ktff_follow_settings.push_token. The moment either appears the marker stops counting (no timestamps to
--      compare: "no token now" is the whole test).
--   4. ktff_follow_due_at(timestamptz): the same body as 20261275 with ONE extra condition per follower in each of its four branches:
--      AND NOT ktff_follow_skipped_no_token(follower, match, kind). Everything else (quiet hours, 15-75 min window, 24 h result freshness,
--      kick-off within 3 days, the push switch, the ledger test) is untouched, so a token that appears while a result is still due makes
--      the gate true again and the next run sends it; with no token the gate stays false and the 15-minute calls stop.
--   5. (Berke, 2026-12-12, C) ktff_follow_settings: + push_token text and push_lang text, both nullable. push_token carries the SAME format
--      CHECK as set_guest_push (20261201: ExponentPushToken[..] / ExpoPushToken[..], 10-64 chars of A-Za-z0-9_-); push_lang is one of the nine
--      full English language names (never 'tr' / 'en'). This is a MATCH-ONLY token: a person who said "Şimdi değil" to notifications still has
--      one row of their own here so the Canlı Skor pushes they asked for can reach them. Nothing else reads it: duty, Friday digest, event
--      reminders and admin push keep reading profiles.push_token only. The existing own-row policies and table grants cover it; the FK to
--      auth.users already cascades, so the token goes with the account (guest or signed-in).
--   6. (Berke, 2026-12-12, B) Data jobs gets a third grade between ok and failed: a run recorded with outcome 'warning' reads state
--      'warning' (amber) and is NOT in the attention set, so the 30-minute watchdog neither announces it nor nags about it. Real failures stay
--      red. Pieces: data_job_runs_outcome_check + 'warning'; data_job_runs_detail_check + the key no_token (a count); record_data_job_run
--      accepts 'warning'; data_jobs_overview maps a 'warning' run to state 'warning' (after failed AND after both stale rules, so an overdue job reads stale and a stale job can never hide behind a warning) and returns that run's
--      detail on last_run (warning runs only). The watchdog function is NOT redefined: it reads only the overview's `attention`, which
--      is unchanged (failed, stale, inactive-with-an-expectation).
--   The function code (ktff-follow-push) is a separate deploy; deploy it AFTER this file is applied (it writes the new column, the new
--   outcome and reads the new settings columns).
--
-- WHO CAN DO WHAT AFTER THIS FILE
--   ktff_follow_no_token: nobody reads or writes it through the app (anon and authenticated hold no privilege, no policy exists);
--   service_role (the sender) can read, insert, update and delete it. A person's own follow rows and policies are unchanged
--   (own rows only, guests included). The helper and the gate stay owner / service_role only.
--   ktff_follow_settings.push_token / push_lang: the person can read, insert and update THEIR OWN row only (the three existing
--   own-row policies, TO authenticated, guests included; no delete; anon nothing); no one can read or write another person's token. The
--   sender (service_role) reads them. The account's deletion removes the row (FK ON DELETE CASCADE). A person could write another phone's
--   token into their own row (format-checked only), exactly as they already can into profiles.push_token; the effect is a Canlı Skor push
--   on that phone, bounded by the send-once ledger.
--   Data jobs: nothing new for any client. data_job_runs stays RLS-on, zero policies, service_role only; the overview and the record
--   function keep their owner / service_role-only EXECUTE; admin_data_jobs() (admin check inside) is the only door and only its payload
--   gains a state value ('warning') and, on a warning run, last_run.detail (a count).
--
-- WHAT THE PREFLIGHT REFUSES ON (nothing applied)
--   20261275_ktff_follow.sql or 20261276_event_jobs_data_jobs.sql not recorded; the new table, columns or helper already present; ktff_follow_due_at missing, not SQL / STABLE /
--   INVOKER / owned by postgres / search_path-pinned, its body not equal to the 20261275 body, or EXECUTE held by anon, authenticated or
--   PUBLIC; the two ktff_follow_runs CHECKs missing or already carrying no_token / not carrying the 12 old outcomes; profiles.push_token
--   missing; purge-ktff-follows not exactly one active job with the three 20261275 deletes and no no-token delete yet; ktff_follow_settings
--   already carrying push_token / push_lang (or their CHECKs); data_job_runs_outcome_check or _detail_check missing or already changed;
--   data_jobs_overview(timestamptz) or record_data_job_run(7 arguments) not exactly the live 20261276 / 20261250 body (md5 of the source
--   text, printed) or not a single overload.
--
-- ASSERTIONS AFTER THE CHANGE (inside the transaction; any failure rolls everything back)
--   The new gate body minus the four reviewed fragments equals the 20261275 body (each fragment exactly once); flags, owner and EXECUTE grants
--   of the gate identical to before; the table's RLS, zero policies, grants (positive control: service_role has them), one cascading FK,
--   PK and CHECK; the column and both CHECKs (12 old outcomes + no_token); the helper's flags and grants; the purge job carries the four
--   deletes; the settings columns, their two CHECKs and the unchanged three own-row policies; the new overview and record function are the
--   old text plus exactly the reviewed fragments (removing them gives the old md5 back), flags / owner / EXECUTE unchanged, the two data_job_runs
--   CHECKs know 'warning' and no_token. Nothing printed is a user count or id.
--
-- Apply: dry first, then -f apply=true after Berke's go. Rollback: re-create the 20261275 ktff_follow_due_at body (the $old$ text below),
--   then DROP FUNCTION ktff_follow_skipped_no_token, DROP TABLE ktff_follow_no_token, drop the columns and re-add the two old CHECKs, drop
--   the two new ktff_follow_settings columns, restore the 20261276 overview, the 20261250 record function and the two data_job_runs CHECKs.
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
  -- md5 of the SOURCE TEXT (pg_proc.prosrc) of the two Data jobs functions this file redefines: the 20261276 overview and the 20261250
  -- seven-argument record function, each computed from its migration file. The assertions at the end recompute them from the new text
  -- with the reviewed fragments taken out again.
  v_ov_md5  constant text := '0c5335f12f8987e8e7452586e8ebb576';
  v_rec_md5 constant text := 'd4707408a7b146df8f1c10c08f6bed7c';
  v_ovoid   oid := to_regprocedure('public.data_jobs_overview(timestamptz)');
  v_recoid  oid := to_regprocedure('public.record_data_job_run(text,text,text,text,text,timestamptz,jsonb)');
  v_ovmd5   text;
  v_recmd5  text;
BEGIN
  IF to_regclass('public.ktff_follow_runs') IS NULL OR to_regclass('public.ktff_follow_sends') IS NULL OR to_regclass('public.profiles') IS NULL
     OR to_regclass('public.schema_migrations_applied') IS NULL THEN
    RAISE EXCEPTION 'REFUSING: ktff_follow_runs, ktff_follow_sends, profiles or schema_migrations_applied is missing. Nothing applied.';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.schema_migrations_applied WHERE filename = '20261275_ktff_follow.sql') THEN
    RAISE EXCEPTION 'REFUSING: 20261275_ktff_follow.sql is not recorded as applied. Nothing applied.';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.schema_migrations_applied WHERE filename = '20261276_event_jobs_data_jobs.sql') THEN
    RAISE EXCEPTION 'REFUSING: 20261276_event_jobs_data_jobs.sql is not recorded as applied (the overview body below is its body). Nothing applied.';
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

  -- the match-only token columns must not exist yet
  IF EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'ktff_follow_settings' AND column_name IN ('push_token', 'push_lang'))
     OR EXISTS (SELECT 1 FROM pg_constraint c WHERE c.conrelid = to_regclass('public.ktff_follow_settings') AND c.conname IN ('ktff_follow_settings_push_token_check', 'ktff_follow_settings_push_lang_check')) THEN
    RAISE EXCEPTION 'REFUSING: ktff_follow_settings already carries push_token / push_lang (applied before, or drifted). Nothing applied.';
  END IF;

  -- Data jobs: the two CHECKs are the ones this file extends, and the two functions are EXACTLY the text this file was written against
  SELECT pg_get_constraintdef(c.oid) INTO v_def FROM pg_constraint c WHERE c.conrelid = to_regclass('public.data_job_runs') AND c.conname = 'data_job_runs_outcome_check';
  IF v_def IS NULL OR v_def LIKE '%warning%' OR strpos(v_def, '''running''') = 0 OR strpos(v_def, '''ok''') = 0 OR strpos(v_def, '''failed''') = 0 OR strpos(v_def, '''skipped_paused''') = 0 THEN
    RAISE EXCEPTION 'REFUSING: data_job_runs_outcome_check is missing, already carries warning, or is not the 20261205 check. Nothing applied.';
  END IF;
  SELECT pg_get_constraintdef(c.oid) INTO v_def FROM pg_constraint c WHERE c.conrelid = to_regclass('public.data_job_runs') AND c.conname = 'data_job_runs_detail_check';
  IF v_def IS NULL OR v_def LIKE '%no_token%' OR strpos(v_def, 'unresolved_sides') = 0 THEN
    RAISE EXCEPTION 'REFUSING: data_job_runs_detail_check is missing, already carries no_token, or is not the 20261275 check. Nothing applied.';
  END IF;
  IF v_ovoid IS NULL OR (SELECT count(*) FROM pg_proc p WHERE p.pronamespace = 'public'::regnamespace AND p.proname = 'data_jobs_overview') IS DISTINCT FROM 1
     OR v_recoid IS NULL OR (SELECT count(*) FROM pg_proc p WHERE p.pronamespace = 'public'::regnamespace AND p.proname = 'record_data_job_run') IS DISTINCT FROM 1 THEN
    RAISE EXCEPTION 'REFUSING: data_jobs_overview / record_data_job_run is missing or has another overload. Nothing applied.';
  END IF;
  SELECT md5(p.prosrc) INTO v_ovmd5 FROM pg_proc p WHERE p.oid = v_ovoid;
  SELECT md5(p.prosrc) INTO v_recmd5 FROM pg_proc p WHERE p.oid = v_recoid;
  RAISE NOTICE 'data_jobs_overview source md5 live: % (expected %); record_data_job_run: % (expected %)', v_ovmd5, v_ov_md5, v_recmd5, v_rec_md5;
  IF v_ovmd5 IS DISTINCT FROM v_ov_md5 THEN
    RAISE EXCEPTION 'REFUSING: the live data_jobs_overview() is not the 20261276 body (already changed, or drifted). Nothing applied.';
  END IF;
  IF v_recmd5 IS DISTINCT FROM v_rec_md5 THEN
    RAISE EXCEPTION 'REFUSING: the live record_data_job_run() is not the 20261250 body (already changed, or drifted). Nothing applied.';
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

-- ─── 2b. The match-only token (C): two nullable columns on the person's own settings row ────
-- push_token has the same format test as set_guest_push (20261201). push_lang is one of the nine full English names of constants/i18n.js
-- LANGUAGES, never an ISO code. The existing grants (SELECT, INSERT, UPDATE to authenticated; SELECT to service_role) are table-level, so
-- they cover the new columns; the three own-row policies are unchanged.
ALTER TABLE public.ktff_follow_settings ADD COLUMN push_token text;
ALTER TABLE public.ktff_follow_settings ADD COLUMN push_lang  text;
ALTER TABLE public.ktff_follow_settings ADD CONSTRAINT ktff_follow_settings_push_token_check
  CHECK (push_token IS NULL OR push_token ~ '^Expo(nent)?PushToken\[[A-Za-z0-9_-]{10,64}\]$');
ALTER TABLE public.ktff_follow_settings ADD CONSTRAINT ktff_follow_settings_push_lang_check
  CHECK (push_lang IS NULL OR push_lang IN ('English', 'Turkish', 'Arabic', 'Russian', 'Greek', 'French', 'Spanish', 'German', 'Persian'));
COMMENT ON COLUMN public.ktff_follow_settings.push_token IS
  'Match-only Expo push token (same format CHECK as set_guest_push). Written by the person for their own row; read only by ktff-follow-push, which prefers profiles.push_token when both exist. Duty, Friday, event reminders and admin push never read it. 20261283.';
COMMENT ON COLUMN public.ktff_follow_settings.push_lang IS
  'App language of the match-only token, a full English name (never tr / en); used only when profiles.preferred_language is empty. 20261283.';

-- ─── 3. The helper ──────────────────────────────────────────────────────────
CREATE FUNCTION public.ktff_follow_skipped_no_token(p_user uuid, p_match integer, p_kind text)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY INVOKER
SET search_path = public, pg_temp
AS $$
  SELECT EXISTS (SELECT 1 FROM public.ktff_follow_no_token k WHERE k.user_id = p_user AND k.match_id = p_match AND k.kind = p_kind)
     AND NOT EXISTS (SELECT 1 FROM public.profiles p WHERE p.id = p_user AND p.push_token IS NOT NULL AND p.push_token <> '')
     AND NOT EXISTS (SELECT 1 FROM public.ktff_follow_settings z WHERE z.user_id = p_user AND z.push_token IS NOT NULL AND z.push_token <> '');
$$;
COMMENT ON FUNCTION public.ktff_follow_skipped_no_token(uuid, integer, text) IS
  'True when the sender recorded a no-token skip for (person, match, kind) AND the person still has no push token anywhere the follow sender reads: neither profiles.push_token nor ktff_follow_settings.push_token; a token that appears in either makes it false again. Owner / service_role only. 20261283.';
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

-- ─── 4b. Data jobs: a warning grade (B) ─────────────────────────────────────
-- A run recorded 'warning' is a run that did its job and found something worth a look (here: someone due had no push token). It is shown
-- amber, with its count, and is never in the attention set, so the watchdog stays silent. Failures are untouched.
ALTER TABLE public.data_job_runs DROP CONSTRAINT data_job_runs_outcome_check;
ALTER TABLE public.data_job_runs ADD CONSTRAINT data_job_runs_outcome_check CHECK (outcome IN ('running', 'ok', 'failed', 'skipped_paused', 'warning'));
ALTER TABLE public.data_job_runs DROP CONSTRAINT data_job_runs_detail_check;
ALTER TABLE public.data_job_runs ADD CONSTRAINT data_job_runs_detail_check CHECK (
  detail IS NULL OR (
    CASE WHEN jsonb_typeof(detail) = 'object'
         THEN detail - ARRAY['unresolved_sides', 'no_token'] = '{}'::jsonb
              AND (detail -> 'unresolved_sides' IS NULL
                   OR (jsonb_typeof(detail -> 'unresolved_sides') = 'number' AND (detail ->> 'unresolved_sides') ~ '^[0-9]{1,9}$'))
              AND (detail -> 'no_token' IS NULL
                   OR (jsonb_typeof(detail -> 'no_token') = 'number' AND (detail ->> 'no_token') ~ '^[0-9]{1,9}$'))
         ELSE false END));
COMMENT ON COLUMN public.data_job_runs.detail IS
  'Counts about a run, any outcome: NULL or an object whose only allowed keys are unresolved_sides (fixture sides the KTFF sync could not tie to a team) and no_token (followers a push run could not reach), each a non-negative integer. Never names or ids. Set once by data_job_run_set_detail. 20261275, 20261283.';

CREATE OR REPLACE FUNCTION public.record_data_job_run(
  p_job         text,
  p_outcome     text,
  p_error_class text        DEFAULT NULL,
  p_run_ref     text        DEFAULT NULL,
  p_source      text        DEFAULT 'github',
  p_started_at  timestamptz DEFAULT NULL,
  p_checks      jsonb       DEFAULT NULL)
 RETURNS bigint
 LANGUAGE plpgsql
 SET search_path TO 'public'
AS $function$
DECLARE
  v_id     bigint;
  v_checks jsonb := NULL;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.data_jobs WHERE key = p_job) THEN
    RAISE EXCEPTION 'UNKNOWN_JOB';
  END IF;
  IF p_outcome IS NULL OR p_outcome NOT IN ('ok', 'failed', 'skipped_paused', 'warning') THEN
    RAISE EXCEPTION 'BAD_OUTCOME';
  END IF;
  -- The code list only ever describes a failed run. A bad list must never lose the heartbeat row (red / green comes from
  -- that row), so it is replaced by the marker instead of refusing the insert.
  IF p_outcome = 'failed' AND p_checks IS NOT NULL AND jsonb_typeof(p_checks) IS DISTINCT FROM 'null'
     AND p_checks IS DISTINCT FROM '[]'::jsonb THEN
    IF public.data_job_checks_valid(p_checks) THEN
      v_checks := p_checks;
    ELSE
      v_checks := '[{"check":"setup","code":"unlisted_check","kind":"ada"}]'::jsonb;
    END IF;
  END IF;
  -- Clamp: a runner clock ahead of the database must not trip finished_at >= started_at.
  INSERT INTO public.data_job_runs (job_key, started_at, finished_at, outcome, error_class, source, run_ref, checks)
  VALUES (p_job, least(coalesce(p_started_at, now()), now()), now(), p_outcome, p_error_class, p_source, p_run_ref, v_checks)
  RETURNING id INTO v_id;
  RETURN v_id;
END;
$function$;

CREATE OR REPLACE FUNCTION public.data_jobs_overview(p_now timestamptz DEFAULT now())
 RETURNS jsonb
 LANGUAGE sql
 STABLE
 SET search_path TO 'public'
AS $function$
  WITH runs AS (
    -- own records: data_job_runs (github + cron_http jobs only)
    SELECT r.job_key, r.started_at, r.finished_at,
           CASE r.outcome WHEN 'ok' THEN 'ok' WHEN 'running' THEN 'running'
                          WHEN 'skipped_paused' THEN 'skipped_paused' WHEN 'warning' THEN 'warning' ELSE 'failed' END AS outcome,
           r.error_class, r.source, 'own'::text AS rec
      FROM public.data_job_runs r
      JOIN public.data_jobs dj ON dj.key = r.job_key AND dj.runner IN ('github', 'cron_http')
    UNION ALL
    -- own records: the existing duty-push log
    SELECT 'duty-push', p.started_at, p.finished_at,
           CASE p.outcome WHEN 'sent' THEN 'ok' WHEN 'no_duties' THEN 'ok' WHEN 'no_profiles' THEN 'ok'
                          WHEN 'running' THEN 'running' ELSE 'failed' END,
           CASE WHEN p.outcome IN ('sent', 'no_duties', 'no_profiles', 'running') THEN NULL
                WHEN p.outcome IN ('partial', 'push_failed', 'duty_query_failed', 'profiles_query_failed') THEN p.outcome
                ELSE 'unknown_outcome' END,
           'edge', 'own'
      FROM public.duty_push_runs p
    UNION ALL
    -- own records: the existing weekend-digest log; testers sends are not the weekly job
    SELECT 'weekend-digest', w.started_at, w.finished_at,
           CASE w.outcome WHEN 'sent' THEN 'ok' WHEN 'no_events' THEN 'ok' WHEN 'no_profiles' THEN 'ok'
                          WHEN 'running' THEN 'running' ELSE 'failed' END,
           CASE WHEN w.outcome IN ('sent', 'no_events', 'no_profiles', 'running') THEN NULL
                WHEN w.outcome IN ('partial', 'push_failed', 'events_query_failed', 'profiles_query_failed') THEN w.outcome
                ELSE 'unknown_outcome' END,
           'edge', 'own'
      FROM public.weekend_digest_runs w
     WHERE w.mode = 'all'
    UNION ALL
    -- own records: the event-reminders log (20261276). Counts only; off_sale_capped is the function's designed brake (HTTP 200), so it is ok.
    SELECT 'event-reminders', er.started_at, er.finished_at,
           CASE er.outcome WHEN 'sent' THEN 'ok' WHEN 'nothing_due' THEN 'ok' WHEN 'off_sale_capped' THEN 'ok'
                           WHEN 'running' THEN 'running' ELSE 'failed' END,
           CASE WHEN er.outcome IN ('sent', 'nothing_due', 'off_sale_capped', 'running') THEN NULL
                WHEN er.outcome IN ('partial', 'push_failed', 'events_query_failed', 'going_query_failed', 'profiles_query_failed', 'claim_failed') THEN er.outcome
                ELSE 'unknown_outcome' END,
           'edge', 'own'
      FROM public.event_reminder_runs er
    UNION ALL
    -- cron_sql jobs ONLY: the statement runs inside the database, so cron's status is the result.
    -- Reads status + start/end times, nothing else (never return_message, never the command).
    -- Last 30 days only (the 5-minute job's history is large); older = no run row (reads stale when
    -- the job has expected_every). The row's time is coalesce(start_time, end_time): a pre-start
    -- failure has no start_time; a row with neither time is left out.
    SELECT dj.key, coalesce(d.start_time, d.end_time), d.end_time,
           CASE d.status WHEN 'succeeded' THEN 'ok'
                         WHEN 'starting' THEN 'running' WHEN 'connecting' THEN 'running'
                         WHEN 'sending' THEN 'running' WHEN 'running' THEN 'running' ELSE 'failed' END,
           CASE WHEN d.status IN ('succeeded', 'starting', 'connecting', 'sending', 'running') THEN NULL ELSE 'sql_failed' END,
           'cron_sql', 'cron_sql'
      FROM public.data_jobs dj
      JOIN cron.job j ON j.jobname = ANY (dj.cron_jobnames)
      JOIN cron.job_run_details d ON d.jobid = j.jobid
     WHERE dj.runner = 'cron_sql' AND coalesce(d.start_time, d.end_time) > p_now - interval '30 days'
  ), last_run AS (
    SELECT DISTINCT ON (job_key) job_key, started_at, finished_at, outcome, error_class, source, rec,
           (outcome = 'running' AND started_at < p_now - interval '15 minutes') AS cut_off
      FROM runs ORDER BY job_key, started_at DESC
  ), last_ok AS (
    SELECT job_key, max(coalesce(finished_at, started_at)) AS last_ok_at
      FROM runs WHERE outcome = 'ok' GROUP BY job_key
  ), job AS (
    SELECT d.*,
           (p_now > d.records_expected_from + d.expected_every) AS grace_over,
           CASE WHEN d.runner = 'github' THEN NULL
                ELSE (SELECT count(*) FROM cron.job j WHERE j.jobname = ANY (d.cron_jobnames) AND j.active) = cardinality(d.cron_jobnames)
           END AS cron_active,
           CASE WHEN d.runner = 'github' THEN d.schedule_note
                ELSE (SELECT string_agg(j.schedule, ' | ' ORDER BY j.jobname) FROM cron.job j WHERE j.jobname = ANY (d.cron_jobnames))
           END AS schedule,
           l.job_key AS l_key, l.started_at AS l_started, l.finished_at AS l_finished, l.outcome AS l_outcome,
           l.error_class AS l_class, l.source AS l_source, l.rec AS l_rec, l.cut_off AS l_cut,
           o.last_ok_at
      FROM public.data_jobs d
      LEFT JOIN last_run l ON l.job_key = d.key
      LEFT JOIN last_ok o ON o.job_key = d.key
  ), judged AS (
    SELECT j.*,
           CASE
             WHEN j.cron_active IS NOT DISTINCT FROM false THEN 'inactive'
             WHEN j.paused THEN 'paused'
             WHEN j.expected_every IS NOT NULL AND j.l_key IS NULL AND j.grace_over THEN 'stale'
             WHEN j.l_key IS NULL THEN 'no_record'
             WHEN j.l_outcome = 'failed' OR j.l_cut THEN 'failed'
             WHEN j.expected_every IS NOT NULL AND j.grace_over AND (j.last_ok_at IS NULL OR j.last_ok_at < p_now - j.expected_every) THEN 'stale'
             WHEN j.key = 'live-scores-ktff' AND p_now > j.records_expected_from + interval '45 minutes'
                  AND public.ktff_window_open(p_now) AND public.ktff_window_open(p_now - interval '45 minutes')
                  AND (j.last_ok_at IS NULL OR j.last_ok_at < p_now - interval '45 minutes') THEN 'stale'
             WHEN j.l_outcome = 'warning' THEN 'warning'
             ELSE 'ok' END AS state
      FROM job j
  )
  SELECT coalesce(jsonb_agg(jsonb_build_object(
    'key', j.key,
    'runner', j.runner,
    'kind', j.kind,
    'switchable', j.switchable,
    'paused', j.paused,
    'paused_note', j.paused_note,
    'paused_at', j.paused_at,
    'expected_every_seconds', extract(epoch FROM j.expected_every)::bigint,
    'schedule', j.schedule,
    'cron_active', j.cron_active,
    'last_run', CASE WHEN j.l_key IS NULL THEN NULL ELSE jsonb_build_object(
                  'started_at', j.l_started, 'finished_at', j.l_finished, 'outcome', j.l_outcome,
                  'error_class', CASE WHEN j.l_cut THEN 'cut_off' ELSE j.l_class END,
                  'source', j.l_source) || CASE WHEN j.l_outcome = 'warning' THEN jsonb_build_object('detail', (SELECT r.detail FROM public.data_job_runs r WHERE r.job_key = j.l_key AND r.started_at = j.l_started AND r.outcome = 'warning' ORDER BY r.id DESC LIMIT 1)) ELSE '{}'::jsonb END END,
    'last_ok_at', j.last_ok_at,
    'record_source', CASE WHEN j.l_key IS NULL THEN NULL ELSE j.l_rec END,
    'state', j.state,
    'attention', (j.state IN ('failed', 'stale') OR (j.state = 'inactive' AND j.expected_every IS NOT NULL))
  ) ORDER BY j.sort, j.key), '[]'::jsonb)
  FROM judged j
$function$;

REVOKE ALL ON FUNCTION public.data_jobs_overview(timestamptz) FROM PUBLIC, anon, authenticated, service_role;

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
  v_ovoid   oid := to_regprocedure('public.data_jobs_overview(timestamptz)');
  v_recoid  oid := to_regprocedure('public.record_data_job_run(text,text,text,text,text,timestamptz,jsonb)');
  v_ovnew   text;
  v_ovold   text;
  v_recnew  text;
  v_recold  text;
  v_ov_md5  constant text := '0c5335f12f8987e8e7452586e8ebb576';
  v_rec_md5 constant text := 'd4707408a7b146df8f1c10c08f6bed7c';
  v_ovfrags text[] := ARRAY[$wa$ WHEN 'warning' THEN 'warning'$wa$, $wb$
             WHEN j.l_outcome = 'warning' THEN 'warning'$wb$, $wc$ || CASE WHEN j.l_outcome = 'warning' THEN jsonb_build_object('detail', (SELECT r.detail FROM public.data_job_runs r WHERE r.job_key = j.l_key AND r.started_at = j.l_started AND r.outcome = 'warning' ORDER BY r.id DESC LIMIT 1)) ELSE '{}'::jsonb END$wc$];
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
  -- the match-only token: two nullable text columns, the two CHECKs, the SAME three own-row policies, the grants unchanged (positive control: service_role reads)
  IF (SELECT count(*) FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'ktff_follow_settings' AND column_name IN ('push_token', 'push_lang')
                  AND data_type = 'text' AND is_nullable = 'YES' AND column_default IS NULL) IS DISTINCT FROM 2 THEN
    RAISE EXCEPTION 'ktff_follow_settings.push_token / push_lang are not two nullable text columns without a default';
  END IF;
  SELECT pg_get_constraintdef(c.oid) INTO v_def FROM pg_constraint c WHERE c.conrelid = to_regclass('public.ktff_follow_settings') AND c.conname = 'ktff_follow_settings_push_token_check';
  IF v_def IS NULL OR strpos(v_def, 'Expo(nent)?PushToken') = 0 OR strpos(v_def, '{10,64}') = 0 THEN
    RAISE EXCEPTION 'ktff_follow_settings_push_token_check is not the set_guest_push format: %', coalesce(v_def, 'missing');
  END IF;
  SELECT pg_get_constraintdef(c.oid) INTO v_def FROM pg_constraint c WHERE c.conrelid = to_regclass('public.ktff_follow_settings') AND c.conname = 'ktff_follow_settings_push_lang_check';
  FOREACH v_o IN ARRAY ARRAY['English', 'Turkish', 'Arabic', 'Russian', 'Greek', 'French', 'Spanish', 'German', 'Persian'] LOOP
    IF v_def IS NULL OR strpos(v_def, '''' || v_o || '''') = 0 THEN RAISE EXCEPTION 'ktff_follow_settings_push_lang_check does not carry %', v_o; END IF;
  END LOOP;
  IF v_def LIKE '%''tr''%' OR v_def LIKE '%''en''%' THEN RAISE EXCEPTION 'ktff_follow_settings_push_lang_check allows an ISO code'; END IF;
  SELECT count(*), COALESCE(string_agg(policyname || ':' || cmd || ':' || array_to_string(roles, ','), ' | ' ORDER BY policyname), 'none') INTO v_n, v_names
    FROM pg_policies WHERE schemaname = 'public' AND tablename = 'ktff_follow_settings';
  RAISE NOTICE 'ktff_follow_settings policies: % (%)', v_n, v_names;
  IF v_n IS DISTINCT FROM 3
     OR (SELECT count(*) FROM pg_policies WHERE schemaname = 'public' AND tablename = 'ktff_follow_settings' AND permissive = 'PERMISSIVE' AND roles = ARRAY['authenticated']::name[]
                AND policyname IN ('ktff_follow_settings_select_own', 'ktff_follow_settings_insert_own', 'ktff_follow_settings_update_own')) IS DISTINCT FROM 3 THEN
    RAISE EXCEPTION 'ktff_follow_settings must carry exactly its three own-row policies TO authenticated';
  END IF;
  IF NOT has_table_privilege('authenticated', 'public.ktff_follow_settings', 'SELECT,INSERT,UPDATE')
     OR has_table_privilege('authenticated', 'public.ktff_follow_settings', 'DELETE,TRUNCATE,REFERENCES,TRIGGER')
     OR has_any_column_privilege('anon', 'public.ktff_follow_settings', 'SELECT,INSERT,UPDATE,REFERENCES')
     OR NOT has_column_privilege('service_role', 'public.ktff_follow_settings', 'push_token', 'SELECT')
     OR NOT has_column_privilege('authenticated', 'public.ktff_follow_settings', 'push_token', 'INSERT,UPDATE') THEN
    RAISE EXCEPTION 'ktff_follow_settings grants changed: authenticated is not SELECT/INSERT/UPDATE only, anon holds something, or a token column is not covered';
  END IF;
  IF NOT COALESCE((SELECT c.relrowsecurity FROM pg_class c WHERE c.oid = to_regclass('public.ktff_follow_settings')), false) THEN RAISE EXCEPTION 'ktff_follow_settings: RLS is off'; END IF;
  IF (SELECT count(*) FROM pg_constraint c WHERE c.conrelid = to_regclass('public.ktff_follow_settings') AND c.contype = 'f' AND c.confrelid = 'auth.users'::regclass AND c.confdeltype = 'c') IS DISTINCT FROM 1 THEN
    RAISE EXCEPTION 'ktff_follow_settings: the cascading foreign key to auth.users is gone';
  END IF;
  -- the helper now also looks at the settings token
  v_def := pg_get_functiondef(v_hoid);
  IF strpos(v_def, 'FROM public.ktff_follow_settings z WHERE z.user_id = p_user AND z.push_token IS NOT NULL') = 0 OR strpos(v_def, 'FROM public.profiles p WHERE p.id = p_user AND p.push_token IS NOT NULL') = 0 THEN
    RAISE EXCEPTION 'ktff_follow_skipped_no_token() does not read both tokens';
  END IF;

  -- Data jobs: the two CHECKs, and the two functions are the old text plus exactly the reviewed fragments
  SELECT pg_get_constraintdef(c.oid) INTO v_def FROM pg_constraint c WHERE c.conrelid = to_regclass('public.data_job_runs') AND c.conname = 'data_job_runs_outcome_check';
  FOREACH v_o IN ARRAY ARRAY['running', 'ok', 'failed', 'skipped_paused', 'warning'] LOOP
    IF v_def IS NULL OR strpos(v_def, '''' || v_o || '''') = 0 THEN RAISE EXCEPTION 'data_job_runs_outcome_check does not carry %', v_o; END IF;
  END LOOP;
  SELECT pg_get_constraintdef(c.oid) INTO v_def FROM pg_constraint c WHERE c.conrelid = to_regclass('public.data_job_runs') AND c.conname = 'data_job_runs_detail_check';
  IF v_def IS NULL OR strpos(v_def, 'unresolved_sides') = 0 OR strpos(v_def, 'no_token') = 0 OR strpos(v_def, '[0-9]{1,9}') = 0 THEN
    RAISE EXCEPTION 'data_job_runs_detail_check does not carry unresolved_sides and no_token as counts';
  END IF;
  SELECT p.prosrc INTO v_ovnew FROM pg_proc p WHERE p.oid = v_ovoid;
  v_ovold := v_ovnew;
  FOREACH v_f IN ARRAY v_ovfrags LOOP
    IF (length(v_ovnew) - length(replace(v_ovnew, v_f, ''))) / length(v_f) IS DISTINCT FROM 1 THEN
      RAISE EXCEPTION 'data_jobs_overview(): a reviewed fragment does not occur exactly once';
    END IF;
    v_ovold := replace(v_ovold, v_f, '');
  END LOOP;
  IF md5(v_ovold) IS DISTINCT FROM v_ov_md5 OR v_ovnew = v_ovold THEN RAISE EXCEPTION 'data_jobs_overview(): not the 20261276 body plus exactly the three reviewed fragments'; END IF;
  IF strpos(v_ovnew, '''attention'', (j.state IN (''failed'', ''stale'') OR (j.state = ''inactive'' AND j.expected_every IS NOT NULL))') = 0 THEN
    RAISE EXCEPTION 'data_jobs_overview(): the attention set changed (warning must stay outside it)';
  END IF;
  IF NOT COALESCE((SELECT NOT p.prosecdef AND p.proconfig = ARRAY['search_path=public'] FROM pg_proc p WHERE p.oid = v_ovoid), false)
     OR EXISTS (SELECT 1 FROM pg_proc p, aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) a WHERE p.oid = v_ovoid AND a.privilege_type = 'EXECUTE' AND a.grantee IS DISTINCT FROM p.proowner)
     OR (SELECT count(*) FROM jsonb_object_keys((SELECT e FROM jsonb_array_elements(public.data_jobs_overview(now())) e LIMIT 1))) IS DISTINCT FROM 15 THEN
    RAISE EXCEPTION 'data_jobs_overview(): flags, EXECUTE grants or the 15 output keys changed';
  END IF;
  SELECT p.prosrc INTO v_recnew FROM pg_proc p WHERE p.oid = v_recoid;
  v_recold := replace(v_recnew, '''skipped_paused'', ''warning'')', '''skipped_paused'')');
  IF (length(v_recnew) - length(v_recold)) IS DISTINCT FROM length(', ''warning''') OR md5(v_recold) IS DISTINCT FROM v_rec_md5 THEN
    RAISE EXCEPTION 'record_data_job_run(): not the 20261250 body plus the one reviewed fragment';
  END IF;
  IF (SELECT count(*) FROM pg_proc p WHERE p.pronamespace = 'public'::regnamespace AND p.proname = 'record_data_job_run') IS DISTINCT FROM 1
     OR NOT has_function_privilege('service_role', v_recoid, 'EXECUTE') OR has_function_privilege('authenticated', v_recoid, 'EXECUTE') OR has_function_privilege('anon', v_recoid, 'EXECUTE')
     OR EXISTS (SELECT 1 FROM pg_proc p, aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) a WHERE p.oid = v_recoid AND a.grantee = 0) THEN
    RAISE EXCEPTION 'record_data_job_run(): overload count or EXECUTE grants changed';
  END IF;
  RAISE NOTICE 'assertions true: gate = 20261275 body + four reviewed fragments, helper (both tokens), marker table (RLS on, 0 policies, service_role only), column + CHECKs, purge, settings token columns (3 own-row policies unchanged), Data jobs warning grade (overview, record function, two CHECKs)';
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
VALUES ('20261283_ktff_follow_no_token.sql', '5559aa4f4c26e436ff17a5c339a30e135163dd304dc1872cf6dfe545d3f35765')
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
