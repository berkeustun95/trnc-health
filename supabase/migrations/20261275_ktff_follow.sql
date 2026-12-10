-- ═══════════════════════════════════════════════════════════════════════════
-- 20261275 — Canlı Skor follow: a star on a team, a bell on a match, one reminder and one result push per match
-- (backend only: nothing reaches the app until the follow UI ships behind its flag; no follow rows exist after this file)
-- ═══════════════════════════════════════════════════════════════════════════
--
-- ▶ ONE BLOCK: BEGIN … COMMIT with every assertion inside; a failing assertion applies nothing and the file is re-runnable.
--   Nothing printed is a user total or an id. Every test write happens in a subtransaction rolled back by a sentinel error
--   (SQLSTATE AD001); the new tables are fingerprinted before and after.
--
-- ─── WHAT IT ADDS ───────────────────────────────────────────────────────────
--   ktff_team_follows      one private row per (person, team): "I follow this club". Capped at 10 per person.
--   ktff_match_follows     one private row per (person, match): the bell. Capped at 30 per person. match_id has NO foreign key
--                          on purpose: the sync prunes and re-inserts fixture rows, a vanished id simply never fires.
--   ktff_follow_settings   one row per person: push_on (default true; NO row = on). The one switch of the follow screen.
--   ktff_follow_sends      send-once ledger, PK (person, match, kind) kind reminder | result. Only the Edge Function writes it.
--   ktff_follow_runs       one counts-only row per sender run (no person, no match id); 90-day purge.
--   ktff_fixtures          + home_team_id, away_team_id (nullable, = ktff_standings.team_id; the sync fills them, this file
--                          back-fills the existing rows with the same rule) + scored_at (when the score FIRST arrived).
--   ktff_follow_due()      the gate the cron asks before it calls the function (= ktff_follow_due_at(now()), testable at any instant).
--                          Owner / service_role only.
--   cron 'ktff-follow-push'   11,26,41,56 * * * *  (4 minutes after live-scores-ktff at 7,22,37,52): POSTs only when due.
--   cron 'purge-ktff-follows' 19 3 * * *            daily: match follows 30 days after kick-off, ledger 30 days, runs 90 days.
--   data_jobs: exactly one row per new cron job (ktff-follow-push: cron_http, push, switchable; purge-ktff-follows: cron_sql,
--   retention).
--
-- ─── RLS IN PLAIN ENGLISH ───────────────────────────────────────────────────
--   ktff_team_follows / ktff_match_follows (3 policies each, all TO authenticated; no anon policy, no UPDATE policy, no admin
--   policy): a signed-in person, GUESTS INCLUDED (Berke 2026-12-10: guests can follow and get pushes), can read, add and
--   remove ONLY their own rows (user_id = auth.uid()). Nobody else can read who follows what, admins included. The signed-out
--   anon role has no grant at all.
--   ktff_follow_settings (3 policies, TO authenticated): read, add and change ONLY your own row; no delete.
--   ktff_follow_sends / ktff_follow_runs: RLS on, ZERO policies, no grant to anon or authenticated: service_role only.
--   ktff_fixtures keeps its one public SELECT policy; the three new columns are public sport data (no person in them).
--   All five user_id foreign keys to auth.users are ON DELETE CASCADE (never SET NULL: the 20261029 lesson), so
--   delete_own_account removes a person's follows; this file proves it with a real call inside a rolled-back subtransaction.
--
-- ─── THE INSERT CHECKS (BEFORE INSERT triggers; the app reads the SQLSTATE and skips a stale row) ───
--   KF001  team not in ktff_standings (league_id, team_id)
--   KF002  match not in ktff_fixtures
--   KF003  match already has both scores
--   KF004  kick-off already passed (a NULL kick-off and a 00:00 "time not fixed yet" match are allowed, as on the screen)
--   KF005  10 team follows already     KF006  30 match follows already
--   A row that ALREADY exists is never counted and never refused by these checks: the trigger returns early, then the primary
--   key decides. So a signed-in person re-adding the guest's follows with an ignore-duplicates upsert (ON CONFLICT DO NOTHING)
--   gets no error, also at the cap. (The app must use ignore-duplicates: authenticated has no UPDATE grant, so a plain
--   merge-duplicates upsert would be refused.) The cap is race-safe: pg_advisory_xact_lock on the person serialises two
--   parallel inserts of the same person, and under READ COMMITTED (PostgREST) the count inside the lock sees the other commit.
--   created_at is forced to now() by the trigger, so nobody can back-date a follow to earn a reminder or a result.
--
-- ─── WHEN A SCORE "ARRIVED" (ktff_fixtures.scored_at, trigger set_ktff_scored_at) ───
--   Set to the clock when both scores go from empty to present on an UPDATE; cleared when KTFF blanks them; never moved while
--   they stay present (a corrected score keeps its time). A fixture INSERTED already scored (a back-fill, or a re-inserted row
--   after the sync's prune) gets NULL = undatable, so it can never fire an old result. Rows already scored when this file
--   applies keep NULL for the same reason. The sync never writes scored_at (the trigger ignores any value a writer sends).
--   HOW LATE KTFF TYPES SCORES, from match data only (no user data): scored_at - kickoff_at per fixture, e.g.
--   SELECT percentile_cont(0.5) WITHIN GROUP (ORDER BY scored_at - kickoff_at) FROM ktff_fixtures WHERE scored_at IS NOT NULL.
--
-- Apply: gh workflow run supabase-migrate -f file=20261275_ktff_follow.sql (dry), then -f apply=true after Berke's go.
-- Order: before the ktff-follow-push Edge Function is deployed, or after: with no follow rows ktff_follow_due() is false, so
-- the cron never POSTs. New columns => ends with NOTIFY pgrst.

SET ROLE postgres;

BEGIN;

SET LOCAL lock_timeout = '5s';

DO $$
BEGIN
  IF to_regclass('public.ktff_standings') IS NULL OR to_regclass('public.ktff_fixtures') IS NULL OR to_regclass('public.ktff_leagues') IS NULL THEN
    RAISE EXCEPTION 'REFUSING: 20261228_live_scores_ktff has not been applied. Nothing applied.';
  END IF;
  IF to_regclass('public.data_jobs') IS NULL OR to_regclass('public.data_job_runs') IS NULL THEN RAISE EXCEPTION 'REFUSING: 20261205_data_jobs has not been applied. Nothing applied.'; END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
                  WHERE n.nspname = 'net' AND p.proname = 'http_post' AND 'timeout_milliseconds' = ANY (p.proargnames)) THEN
    RAISE EXCEPTION 'REFUSING: net.http_post has no timeout_milliseconds parameter on this pg_net. Nothing applied.';
  END IF;
  IF (SELECT count(*) FROM vault.secrets WHERE name = 'novest_sync_key') IS DISTINCT FROM 1 THEN
    RAISE EXCEPTION 'REFUSING: Vault secret novest_sync_key is missing. Nothing applied.';
  END IF;
  IF to_regclass('public.ktff_follow_sends') IS NOT NULL OR to_regclass('public.ktff_team_follows') IS NOT NULL THEN
    RAISE EXCEPTION 'REFUSING: the ktff follow tables already exist. Nothing applied.';
  END IF;
END $$;

-- ─── 1. Fixture columns ─────────────────────────────────────────────────────
ALTER TABLE public.ktff_fixtures ADD COLUMN IF NOT EXISTS home_team_id int;
ALTER TABLE public.ktff_fixtures ADD COLUMN IF NOT EXISTS away_team_id int;
ALTER TABLE public.ktff_fixtures ADD COLUMN IF NOT EXISTS scored_at timestamptz;
COMMENT ON COLUMN public.ktff_fixtures.home_team_id IS 'ktff_standings.team_id of the home side (same league), NULL = unresolved. Written by the sync; never guessed. 20261275.';
COMMENT ON COLUMN public.ktff_fixtures.away_team_id IS 'ktff_standings.team_id of the away side (same league), NULL = unresolved. Written by the sync; never guessed. 20261275.';
COMMENT ON COLUMN public.ktff_fixtures.scored_at IS 'When both scores first became present (trigger set_ktff_scored_at); NULL = not scored or undatable (inserted already scored). scored_at - kickoff_at = how late KTFF typed the score. 20261275.';

-- One-time back-fill, the same rule as resolveTeamId in _shared/ktff.mjs: inside the league, the source logo address when
-- exactly one standings team has it; else the exact name (tr, then en) when exactly one has it (an ambiguous name stops at NULL);
-- else NULL. No row is guessed. Runs before the scored_at trigger exists, and never touches a score.
DO $$
DECLARE
  f      record;
  k      int;
  v_logo text;
  v_tr   text;
  v_en   text;
  v_id   int;
  v_cnt  int;
  v_min  int;
  v_ids  int[];
BEGIN
  FOR f IN SELECT match_id, league_id, home_team_tr, home_team_en, home_source_logo_url, away_team_tr, away_team_en, away_source_logo_url
             FROM public.ktff_fixtures WHERE home_team_id IS NULL OR away_team_id IS NULL LOOP
    v_ids := ARRAY[NULL, NULL]::int[];
    FOR k IN 1..2 LOOP
      v_logo := CASE k WHEN 1 THEN f.home_source_logo_url ELSE f.away_source_logo_url END;
      v_tr   := CASE k WHEN 1 THEN f.home_team_tr ELSE f.away_team_tr END;
      v_en   := CASE k WHEN 1 THEN f.home_team_en ELSE f.away_team_en END;
      v_id := NULL;
      IF coalesce(v_logo, '') <> '' THEN
        SELECT count(*), min(team_id) INTO v_cnt, v_min FROM public.ktff_standings WHERE league_id = f.league_id AND source_logo_url = v_logo;
        IF v_cnt = 1 THEN v_id := v_min; END IF;
      END IF;
      IF v_id IS NULL AND coalesce(v_tr, '') <> '' THEN
        SELECT count(*), min(team_id) INTO v_cnt, v_min FROM public.ktff_standings WHERE league_id = f.league_id AND team_tr = v_tr;
        IF v_cnt = 1 THEN v_id := v_min; END IF;
        IF v_cnt > 1 THEN v_en := NULL; END IF;     -- an ambiguous name stops at NULL (no fall-through to the other language)
      END IF;
      IF v_id IS NULL AND coalesce(v_en, '') <> '' THEN
        SELECT count(*), min(team_id) INTO v_cnt, v_min FROM public.ktff_standings WHERE league_id = f.league_id AND team_en = v_en;
        IF v_cnt = 1 THEN v_id := v_min; END IF;
      END IF;
      v_ids[k] := v_id;
    END LOOP;
    UPDATE public.ktff_fixtures SET home_team_id = coalesce(home_team_id, v_ids[1]), away_team_id = coalesce(away_team_id, v_ids[2]) WHERE match_id = f.match_id;
  END LOOP;
END $$;

CREATE INDEX IF NOT EXISTS ktff_fixtures_home_team_idx ON public.ktff_fixtures (home_team_id) WHERE home_team_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS ktff_fixtures_away_team_idx ON public.ktff_fixtures (away_team_id) WHERE away_team_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS ktff_fixtures_scored_at_idx ON public.ktff_fixtures (scored_at) WHERE scored_at IS NOT NULL;

CREATE OR REPLACE FUNCTION public.set_ktff_scored_at()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public, pg_temp
AS $fn$
DECLARE
  v_old boolean;
  v_new boolean;
BEGIN
  -- Whatever a writer sends for scored_at is ignored: only the empty -> present transition on an UPDATE stamps it.
  IF TG_OP = 'INSERT' THEN
    NEW.scored_at := NULL;
    RETURN NEW;
  END IF;
  v_old := nullif(btrim(coalesce(OLD.home_score, '')), '') IS NOT NULL AND nullif(btrim(coalesce(OLD.away_score, '')), '') IS NOT NULL;
  v_new := nullif(btrim(coalesce(NEW.home_score, '')), '') IS NOT NULL AND nullif(btrim(coalesce(NEW.away_score, '')), '') IS NOT NULL;
  IF NOT v_new THEN
    NEW.scored_at := NULL;
  ELSIF v_old THEN
    NEW.scored_at := OLD.scored_at;
  ELSE
    NEW.scored_at := clock_timestamp();
  END IF;
  RETURN NEW;
END;
$fn$;
COMMENT ON FUNCTION public.set_ktff_scored_at() IS
  'BEFORE INSERT OR UPDATE on ktff_fixtures: scored_at = clock when both scores go empty -> present (UPDATE only), NULL when blanked or inserted, never moved while present. Ignores a value sent by a writer. 20261275.';
REVOKE ALL ON FUNCTION public.set_ktff_scored_at() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS set_ktff_scored_at ON public.ktff_fixtures;
CREATE TRIGGER set_ktff_scored_at BEFORE INSERT OR UPDATE ON public.ktff_fixtures
  FOR EACH ROW EXECUTE FUNCTION public.set_ktff_scored_at();

-- ─── 2. The follow tables ───────────────────────────────────────────────────
CREATE TABLE public.ktff_team_follows (
  user_id    uuid        NOT NULL,
  team_id    int         NOT NULL,
  league_id  int         NOT NULL,
  team_name  text,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT ktff_team_follows_pkey PRIMARY KEY (user_id, team_id),
  CONSTRAINT ktff_team_follows_user_id_fkey FOREIGN KEY (user_id) REFERENCES auth.users (id) ON DELETE CASCADE,
  CONSTRAINT ktff_team_follows_team_name_check CHECK (team_name IS NULL OR length(team_name) <= 120)
);
CREATE INDEX ktff_team_follows_team_idx ON public.ktff_team_follows (team_id);

CREATE TABLE public.ktff_match_follows (
  user_id    uuid        NOT NULL,
  match_id   int         NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT ktff_match_follows_pkey PRIMARY KEY (user_id, match_id),
  CONSTRAINT ktff_match_follows_user_id_fkey FOREIGN KEY (user_id) REFERENCES auth.users (id) ON DELETE CASCADE
);
CREATE INDEX ktff_match_follows_match_idx ON public.ktff_match_follows (match_id);

CREATE TABLE public.ktff_follow_settings (
  user_id    uuid        NOT NULL,
  push_on    boolean     NOT NULL DEFAULT true,
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT ktff_follow_settings_pkey PRIMARY KEY (user_id),
  CONSTRAINT ktff_follow_settings_user_id_fkey FOREIGN KEY (user_id) REFERENCES auth.users (id) ON DELETE CASCADE
);

CREATE TABLE public.ktff_follow_sends (
  user_id             uuid        NOT NULL,
  match_id            int         NOT NULL,
  kind                text        NOT NULL,
  announced_kickoff_at timestamptz,
  re_reminded         boolean     NOT NULL DEFAULT false,
  sent_home_score     text,
  sent_away_score     text,
  correction_noted    boolean     NOT NULL DEFAULT false,
  sent_at             timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT ktff_follow_sends_pkey PRIMARY KEY (user_id, match_id, kind),
  CONSTRAINT ktff_follow_sends_user_id_fkey FOREIGN KEY (user_id) REFERENCES auth.users (id) ON DELETE CASCADE,
  CONSTRAINT ktff_follow_sends_kind_check CHECK (kind IN ('reminder', 'result')),
  CONSTRAINT ktff_follow_sends_shape_check CHECK (
    (kind = 'reminder' AND announced_kickoff_at IS NOT NULL AND sent_home_score IS NULL AND sent_away_score IS NULL)
    OR (kind = 'result' AND announced_kickoff_at IS NULL AND NOT re_reminded AND sent_home_score IS NOT NULL AND sent_away_score IS NOT NULL))
);
CREATE INDEX ktff_follow_sends_sent_idx ON public.ktff_follow_sends (sent_at);

CREATE TABLE public.ktff_follow_runs (
  id               bigint      GENERATED ALWAYS AS IDENTITY,
  started_at       timestamptz NOT NULL DEFAULT now(),
  finished_at      timestamptz,
  outcome          text        NOT NULL DEFAULT 'running',
  reminders        int         NOT NULL DEFAULT 0,
  re_reminders     int         NOT NULL DEFAULT 0,
  results          int         NOT NULL DEFAULT 0,
  combined_pushes  int         NOT NULL DEFAULT 0,
  corrections      int         NOT NULL DEFAULT 0,
  push_attempted   int         NOT NULL DEFAULT 0,
  push_ok          int         NOT NULL DEFAULT 0,
  push_errors      int         NOT NULL DEFAULT 0,
  error_kinds      jsonb       NOT NULL DEFAULT '{}'::jsonb,
  CONSTRAINT ktff_follow_runs_pkey PRIMARY KEY (id),
  CONSTRAINT ktff_follow_runs_outcome_check CHECK (outcome IN
    ('running', 'sent', 'partial', 'push_failed', 'nothing_due', 'quiet_hours', 'paused', 'testers_sent',
     'fixtures_query_failed', 'follows_query_failed', 'profiles_query_failed', 'claim_failed')),
  CONSTRAINT ktff_follow_runs_counts_check CHECK (
    reminders >= 0 AND re_reminders >= 0 AND results >= 0 AND combined_pushes >= 0 AND corrections >= 0
    AND push_attempted >= 0 AND push_ok >= 0 AND push_errors >= 0 AND push_ok + push_errors <= push_attempted),
  CONSTRAINT ktff_follow_runs_error_kinds_check CHECK (jsonb_typeof(error_kinds) = 'object'),
  CONSTRAINT ktff_follow_runs_finished_check CHECK (finished_at IS NULL OR finished_at >= started_at)
);
CREATE INDEX ktff_follow_runs_started_idx ON public.ktff_follow_runs (started_at);

COMMENT ON TABLE public.ktff_team_follows IS 'Canlı Skor: one private row per (person, team). Own rows only, guests included; cap 10 (KF005); checks KF001. See 20261275_ktff_follow.sql.';
COMMENT ON TABLE public.ktff_match_follows IS 'Canlı Skor: one private row per (person, match); no FK to fixtures on purpose. Own rows only, guests included; cap 30 (KF006); checks KF002-KF004. See 20261275_ktff_follow.sql.';
COMMENT ON TABLE public.ktff_follow_settings IS 'Canlı Skor: push_on per person; NO row = on. Own row only. See 20261275_ktff_follow.sql.';
COMMENT ON TABLE public.ktff_follow_sends IS 'Send-once ledger (person, match, kind reminder|result), claimed before the push. RLS on, no policy, no app grant: only ktff-follow-push (service role). See 20261275_ktff_follow.sql.';
COMMENT ON TABLE public.ktff_follow_runs IS 'One row per ktff-follow-push run: counts only (no person, no match id). RLS on, no policy, no app grant. 90-day purge. See 20261275_ktff_follow.sql.';

-- ─── 3. RLS, policies, grants ───────────────────────────────────────────────
ALTER TABLE public.ktff_team_follows   ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.ktff_match_follows  ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.ktff_follow_settings ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.ktff_follow_sends   ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.ktff_follow_runs    ENABLE ROW LEVEL SECURITY;

CREATE POLICY ktff_team_follows_select_own  ON public.ktff_team_follows  FOR SELECT TO authenticated USING (user_id = (select auth.uid()));
CREATE POLICY ktff_team_follows_insert_own  ON public.ktff_team_follows  FOR INSERT TO authenticated WITH CHECK (user_id = (select auth.uid()));
CREATE POLICY ktff_team_follows_delete_own  ON public.ktff_team_follows  FOR DELETE TO authenticated USING (user_id = (select auth.uid()));
CREATE POLICY ktff_match_follows_select_own ON public.ktff_match_follows FOR SELECT TO authenticated USING (user_id = (select auth.uid()));
CREATE POLICY ktff_match_follows_insert_own ON public.ktff_match_follows FOR INSERT TO authenticated WITH CHECK (user_id = (select auth.uid()));
CREATE POLICY ktff_match_follows_delete_own ON public.ktff_match_follows FOR DELETE TO authenticated USING (user_id = (select auth.uid()));
CREATE POLICY ktff_follow_settings_select_own ON public.ktff_follow_settings FOR SELECT TO authenticated USING (user_id = (select auth.uid()));
CREATE POLICY ktff_follow_settings_insert_own ON public.ktff_follow_settings FOR INSERT TO authenticated WITH CHECK (user_id = (select auth.uid()));
CREATE POLICY ktff_follow_settings_update_own ON public.ktff_follow_settings FOR UPDATE TO authenticated
  USING (user_id = (select auth.uid())) WITH CHECK (user_id = (select auth.uid()));

-- Supabase default privileges hand ALL on a new table to anon and authenticated by name.
REVOKE ALL ON public.ktff_team_follows, public.ktff_match_follows, public.ktff_follow_settings, public.ktff_follow_sends, public.ktff_follow_runs
  FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, DELETE ON public.ktff_team_follows, public.ktff_match_follows TO authenticated;
GRANT SELECT, INSERT, UPDATE ON public.ktff_follow_settings TO authenticated;
GRANT SELECT ON public.ktff_team_follows, public.ktff_match_follows, public.ktff_follow_settings TO service_role;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.ktff_follow_sends, public.ktff_follow_runs TO service_role;

-- ─── 4. The insert checks and the caps ──────────────────────────────────────
CREATE OR REPLACE FUNCTION public.ktff_team_follow_guard()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public, pg_temp
AS $fn$
DECLARE
  v_name text;
BEGIN
  -- Someone else's id: refuse as RLS would, BEFORE taking a lock keyed on that other person.
  IF (select auth.uid()) IS NOT NULL AND NEW.user_id IS DISTINCT FROM (select auth.uid()) THEN
    RAISE EXCEPTION 'new row violates row-level security policy for table "ktff_team_follows"' USING ERRCODE = '42501';
  END IF;
  -- One person's inserts run one at a time, so the count below cannot be raced past the cap by two parallel requests.
  PERFORM pg_advisory_xact_lock(hashtextextended('ktff_team_follows:' || NEW.user_id::text, 0));
  -- A row that already exists is neither counted nor refused: the primary key decides (ON CONFLICT DO NOTHING skips it).
  IF EXISTS (SELECT 1 FROM public.ktff_team_follows f WHERE f.user_id = NEW.user_id AND f.team_id = NEW.team_id) THEN
    RETURN NEW;
  END IF;
  SELECT coalesce(s.team_tr, s.team_en) INTO v_name FROM public.ktff_standings s WHERE s.league_id = NEW.league_id AND s.team_id = NEW.team_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'ktff_follow: unknown team' USING ERRCODE = 'KF001', HINT = 'skip this row: the team is not in the standings';
  END IF;
  IF (SELECT count(*) FROM public.ktff_team_follows f WHERE f.user_id = NEW.user_id) >= 10 THEN
    RAISE EXCEPTION 'ktff_follow: team limit reached' USING ERRCODE = 'KF005', HINT = 'at most 10 followed teams per person';
  END IF;
  NEW.team_name := left(v_name, 120);
  NEW.created_at := now();
  RETURN NEW;
END;
$fn$;
COMMENT ON FUNCTION public.ktff_team_follow_guard() IS
  'BEFORE INSERT on ktff_team_follows: foreign id -> 42501; advisory lock per person; an existing row passes untouched; KF001 unknown team; KF005 at 10 teams; team_name from the standings, created_at = now(). 20261275.';

CREATE OR REPLACE FUNCTION public.ktff_match_follow_guard()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public, pg_temp
AS $fn$
DECLARE
  f record;
BEGIN
  IF (select auth.uid()) IS NOT NULL AND NEW.user_id IS DISTINCT FROM (select auth.uid()) THEN
    RAISE EXCEPTION 'new row violates row-level security policy for table "ktff_match_follows"' USING ERRCODE = '42501';
  END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('ktff_match_follows:' || NEW.user_id::text, 0));
  IF EXISTS (SELECT 1 FROM public.ktff_match_follows m WHERE m.user_id = NEW.user_id AND m.match_id = NEW.match_id) THEN
    RETURN NEW;
  END IF;
  SELECT x.home_score, x.away_score, x.match_local, x.kickoff_at INTO f FROM public.ktff_fixtures x WHERE x.match_id = NEW.match_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'ktff_follow: unknown match' USING ERRCODE = 'KF002', HINT = 'skip this row: the match is not in the fixtures';
  END IF;
  IF nullif(btrim(coalesce(f.home_score, '')), '') IS NOT NULL AND nullif(btrim(coalesce(f.away_score, '')), '') IS NOT NULL THEN
    RAISE EXCEPTION 'ktff_follow: match already scored' USING ERRCODE = 'KF003', HINT = 'skip this row: the result is in';
  END IF;
  -- 00:00 is KTFF's "kick-off not fixed yet" (screens/LiveScoresScreen.js): allowed, like a NULL kick-off.
  IF f.kickoff_at IS NOT NULL AND f.kickoff_at <= now() AND coalesce(f.match_local, '') !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2} 00:00' THEN
    RAISE EXCEPTION 'ktff_follow: match already started' USING ERRCODE = 'KF004', HINT = 'skip this row: the kick-off has passed';
  END IF;
  IF (SELECT count(*) FROM public.ktff_match_follows m WHERE m.user_id = NEW.user_id) >= 30 THEN
    RAISE EXCEPTION 'ktff_follow: match limit reached' USING ERRCODE = 'KF006', HINT = 'at most 30 followed matches per person';
  END IF;
  NEW.created_at := now();
  RETURN NEW;
END;
$fn$;
COMMENT ON FUNCTION public.ktff_match_follow_guard() IS
  'BEFORE INSERT on ktff_match_follows: foreign id -> 42501; advisory lock per person; an existing row passes untouched; KF002 unknown match; KF003 already scored; KF004 kick-off passed (NULL and 00:00 allowed); KF006 at 30 matches; created_at = now(). 20261275.';

REVOKE ALL ON FUNCTION public.ktff_team_follow_guard(), public.ktff_match_follow_guard() FROM PUBLIC, anon, authenticated;

CREATE TRIGGER ktff_team_follow_guard BEFORE INSERT ON public.ktff_team_follows
  FOR EACH ROW EXECUTE FUNCTION public.ktff_team_follow_guard();
CREATE TRIGGER ktff_match_follow_guard BEFORE INSERT ON public.ktff_match_follows
  FOR EACH ROW EXECUTE FUNCTION public.ktff_match_follow_guard();

-- ─── 5. The gate ────────────────────────────────────────────────────────────
-- False in quiet hours (22:30-08:00 Asia/Famagusta) and when nothing can be sent. True when a followed fixture kicks off 15-75
-- minutes from now with a real time, or a followed score arrived within 24 h (kick-off within 3 days) for someone with no result
-- row yet. A person whose switch is off does not make it true. The function re-decides everything itself; this only saves calls.
-- Does a team follow cover a fixture side? KTFF's team_id is NOT proven unique across leagues (ktff_standings' key is (league_id, team_id)),
-- so a follow (stored by team_id, league_id = the league it was made in) matches a fixture of the SAME league, or any fixture when that
-- team_id sits in exactly ONE league of ktff_standings right now (a team that moved league keeps its follow; the id cannot mean
-- another club). The sender's plan.ts applies the same rule. The caller has already tied the id to the fixture's side.
CREATE OR REPLACE FUNCTION public.ktff_team_follow_matches(p_team_id int, p_follow_league int, p_fixture_league int)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY INVOKER
SET search_path = public, pg_temp
AS $$
  SELECT coalesce(p_team_id IS NOT NULL AND (p_follow_league = p_fixture_league
    OR (SELECT count(DISTINCT s.league_id) FROM public.ktff_standings s WHERE s.team_id = p_team_id) = 1), false)
$$;
COMMENT ON FUNCTION public.ktff_team_follow_matches(int, int, int) IS
  'A team follow covers a fixture side when the fixture is in the follow''s league, or the team_id sits in exactly one league of ktff_standings right now. Owner / service_role only. 20261275.';
REVOKE ALL ON FUNCTION public.ktff_team_follow_matches(int, int, int) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.ktff_team_follow_matches(int, int, int) TO service_role;

CREATE OR REPLACE FUNCTION public.ktff_follow_due_at(p_now timestamptz)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY INVOKER
SET search_path = public, pg_temp
AS $$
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
$$;
COMMENT ON FUNCTION public.ktff_follow_due_at(timestamptz) IS
  'The gate at a given instant (so it can be tested): false in quiet hours (22:30-08:00 Famagusta) or with nothing to send; true when a followed match is 15-75 min away (real time) or a followed score arrived in the last 24 h and has no result row. Owner / service_role only. 20261275.';
CREATE OR REPLACE FUNCTION public.ktff_follow_due()
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY INVOKER
SET search_path = public, pg_temp
AS $$ SELECT public.ktff_follow_due_at(now()) $$;
COMMENT ON FUNCTION public.ktff_follow_due() IS 'Gate of the ktff-follow-push cron: ktff_follow_due_at(now()). Owner / service_role only. 20261275.';
REVOKE ALL ON FUNCTION public.ktff_follow_due_at(timestamptz), public.ktff_follow_due() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.ktff_follow_due_at(timestamptz), public.ktff_follow_due() TO service_role;

-- ─── 5b. Run detail: a count on a Data jobs run, set by the sync after it recorded the run ───
-- The sync's own answer already says how many fixture sides it could not tie to a team; the run record could not carry it (p_checks is
-- stored on failed runs only). record_data_job_run is NOT touched: the sync sets this ONE column on the run id that call returned.
-- Counts only, from a closed key list: never a name, an id or a message.
ALTER TABLE public.data_job_runs ADD COLUMN IF NOT EXISTS detail jsonb;
ALTER TABLE public.data_job_runs DROP CONSTRAINT IF EXISTS data_job_runs_detail_check;
ALTER TABLE public.data_job_runs ADD CONSTRAINT data_job_runs_detail_check CHECK (
  detail IS NULL OR (
    CASE WHEN jsonb_typeof(detail) = 'object'
         THEN detail - ARRAY['unresolved_sides'] = '{}'::jsonb
              AND (detail -> 'unresolved_sides' IS NULL
                   OR (jsonb_typeof(detail -> 'unresolved_sides') = 'number' AND (detail ->> 'unresolved_sides') ~ '^[0-9]{1,9}$'))
         ELSE false END));
COMMENT ON COLUMN public.data_job_runs.detail IS
  'Counts about a run, any outcome: NULL or an object whose only allowed key is unresolved_sides (a non-negative integer: fixture sides the KTFF sync could not tie to a team). Never names or ids. Set once by data_job_run_set_detail. 20261275.';

CREATE OR REPLACE FUNCTION public.data_job_run_set_detail(p_run_id bigint, p_detail jsonb)
RETURNS boolean
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = public, pg_temp
AS $fn$
DECLARE
  v_n int;
BEGIN
  -- one run, once, object-shaped: anything else is refused (the CHECK enforces the key list and the value shape)
  IF p_run_id IS NULL OR p_detail IS NULL OR jsonb_typeof(p_detail) IS DISTINCT FROM 'object' THEN RETURN false; END IF;
  UPDATE public.data_job_runs SET detail = p_detail WHERE id = p_run_id AND detail IS NULL;
  GET DIAGNOSTICS v_n = ROW_COUNT;
  RETURN v_n = 1;
END;
$fn$;
COMMENT ON FUNCTION public.data_job_run_set_detail(bigint, jsonb) IS
  'Sets data_job_runs.detail on one run, once (NULL -> value); false for a missing run, a run that already has one or a non-object. service_role only. 20261275.';
REVOKE ALL ON FUNCTION public.data_job_run_set_detail(bigint, jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.data_job_run_set_detail(bigint, jsonb) TO service_role;

-- ─── 6. Cron jobs and their registry rows ───────────────────────────────────
-- 'ktff-follow-push' 11,26,41,56: four minutes after live-scores-ktff (7,22,37,52) so a score the sync just stored is seen. Read from
-- every cron.schedule in supabase/migrations/: no other job uses minutes 11, 26, 41 or 56 of the hour; the only overlap is the daily
-- in-database purge-google-places-cache at 03:41, which sends nothing. 'purge-ktff-follows' 03:19 is used by no other job.
SELECT cron.unschedule('ktff-follow-push') WHERE EXISTS (SELECT 1 FROM cron.job WHERE jobname = 'ktff-follow-push');
SELECT cron.schedule('ktff-follow-push', '11,26,41,56 * * * *', $job$
  SELECT net.http_post(
    url     := 'https://jeihxnwqytnxtytgkzgf.supabase.co/functions/v1/ktff-follow-push',
    headers := jsonb_build_object('Content-Type', 'application/json', 'Authorization', 'Bearer ' ||
                 (SELECT decrypted_secret FROM vault.decrypted_secrets WHERE name = 'novest_sync_key')),
    body    := '{}'::jsonb,
    timeout_milliseconds := 120000)
  WHERE public.ktff_follow_due();
$job$);

SELECT cron.unschedule('purge-ktff-follows') WHERE EXISTS (SELECT 1 FROM cron.job WHERE jobname = 'purge-ktff-follows');
SELECT cron.schedule('purge-ktff-follows', '19 3 * * *', $job$
  DELETE FROM public.ktff_match_follows m
   WHERE EXISTS (SELECT 1 FROM public.ktff_fixtures f WHERE f.match_id = m.match_id AND f.kickoff_at < now() - interval '30 days')
      OR (NOT EXISTS (SELECT 1 FROM public.ktff_fixtures f WHERE f.match_id = m.match_id) AND m.created_at < now() - interval '30 days');
  DELETE FROM public.ktff_follow_sends WHERE sent_at < now() - interval '30 days';
  DELETE FROM public.ktff_follow_runs WHERE started_at < now() - interval '90 days';
$job$);

INSERT INTO public.data_jobs (key, runner, kind, cron_jobnames, schedule_note, switchable, expected_every, sort) VALUES
  ('ktff-follow-push',  'cron_http', 'push',      ARRAY['ktff-follow-push'],  NULL, true,  NULL, 64),
  ('purge-ktff-follows', 'cron_sql', 'retention', ARRAY['purge-ktff-follows'], NULL, false, interval '36 hours', 65)
ON CONFLICT (key) DO NOTHING;

-- ═══ VERIFICATION — inside the transaction ══════════════════════════════════
DO $$
DECLARE
  v_t       text;
  v_n       int;
  v_names   text;
  v_cmd     text;
  v_sig     record;
  v_cfg     text[];
  v_denied  boolean;
  v_state   text;
  v_u1 uuid; v_u2 uuid; v_u3 uuid;
  v_c1 text; v_c2 text; v_cg text;
  v_lg      int;
  v_lg2     int;
  v_team0   int := 2000000000;
  v_m_ok    int := 2000000001;
  v_m_scored int := 2000000002;
  v_m_past  int := 2000000003;
  v_m_null  int := 2000000004;
  v_m_tbd   int := 2000000005;
  v_mbase   int := 2000001000;
  v_run     bigint;
  v_ts1 timestamptz; v_ts2 timestamptz; v_ts3 timestamptz;
  v_fp0 text; v_fp1 text;
  v_rolled  boolean := false;
  v_step    text := 'start';
BEGIN
  -- ── RLS on all five, and the FULL policy set reaching them ────────────────
  SELECT count(*), string_agg(c.relname, ', ' ORDER BY c.relname) INTO v_n, v_names
    FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
   WHERE n.nspname = 'public' AND c.relrowsecurity
     AND c.relname IN ('ktff_team_follows', 'ktff_match_follows', 'ktff_follow_settings', 'ktff_follow_sends', 'ktff_follow_runs');
  IF v_n IS DISTINCT FROM 5 THEN RAISE EXCEPTION 'RLS is on for % of 5 follow tables: %', v_n, v_names; END IF;
  RAISE NOTICE 'RLS on: %', v_names;

  SELECT count(*), string_agg(tablename || '.' || policyname || '[' || cmd || ',' || permissive || ',' || roles::text || ']', '; ' ORDER BY tablename, policyname)
    INTO v_n, v_names FROM pg_policies
   WHERE schemaname = 'public' AND tablename IN ('ktff_team_follows', 'ktff_match_follows', 'ktff_follow_settings', 'ktff_follow_sends', 'ktff_follow_runs');
  RAISE NOTICE 'follow policies (%): %', v_n, v_names;
  IF v_n IS DISTINCT FROM 9 THEN RAISE EXCEPTION 'the follow tables carry % policies, expected exactly 9: %', v_n, v_names; END IF;
  IF (SELECT count(*) FROM pg_policies WHERE schemaname = 'public' AND tablename IN ('ktff_follow_sends', 'ktff_follow_runs')) IS DISTINCT FROM 0 THEN
    RAISE EXCEPTION 'ktff_follow_sends / ktff_follow_runs must have no policy';
  END IF;
  IF (SELECT count(*) FROM pg_policies WHERE schemaname = 'public' AND tablename IN ('ktff_team_follows', 'ktff_match_follows', 'ktff_follow_settings')
        AND permissive = 'PERMISSIVE' AND roles::text = '{authenticated}' AND coalesce(qual, with_check) LIKE '%auth.uid()%'
        AND policyname IN ('ktff_team_follows_select_own', 'ktff_team_follows_insert_own', 'ktff_team_follows_delete_own',
                           'ktff_match_follows_select_own', 'ktff_match_follows_insert_own', 'ktff_match_follows_delete_own',
                           'ktff_follow_settings_select_own', 'ktff_follow_settings_insert_own', 'ktff_follow_settings_update_own')) IS DISTINCT FROM 9 THEN
    RAISE EXCEPTION 'the nine follow policies are not the nine own-row authenticated ones';
  END IF;
  IF EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'public' AND tablename IN ('ktff_team_follows', 'ktff_match_follows', 'ktff_follow_settings')
               AND (position('is_anonymous_session' IN coalesce(qual, with_check)) > 0 OR 'anon' = ANY (roles::text[]) OR 'public' = ANY (roles::text[]))) THEN
    RAISE EXCEPTION 'a follow policy excludes guests or reaches anon / public';
  END IF;
  -- the fixtures table keeps exactly its one public SELECT policy (20261228)
  IF (SELECT count(*) FROM pg_policies WHERE schemaname = 'public' AND tablename = 'ktff_fixtures') IS DISTINCT FROM 1 THEN
    RAISE EXCEPTION 'ktff_fixtures no longer has exactly one policy';
  END IF;

  -- ── grants, asked of the catalog ───────────────────────────────────────────
  FOREACH v_t IN ARRAY ARRAY['ktff_team_follows', 'ktff_match_follows'] LOOP
    IF NOT (has_table_privilege('authenticated', 'public.' || v_t, 'SELECT') AND has_table_privilege('authenticated', 'public.' || v_t, 'INSERT')
            AND has_table_privilege('authenticated', 'public.' || v_t, 'DELETE')) THEN
      RAISE EXCEPTION 'positive control: authenticated lacks SELECT/INSERT/DELETE on %', v_t;
    END IF;
    IF has_table_privilege('authenticated', 'public.' || v_t, 'UPDATE') OR has_any_column_privilege('authenticated', 'public.' || v_t, 'UPDATE')
       OR has_table_privilege('authenticated', 'public.' || v_t, 'TRUNCATE,REFERENCES,TRIGGER') THEN
      RAISE EXCEPTION 'authenticated can update / truncate %', v_t;
    END IF;
  END LOOP;
  IF NOT (has_table_privilege('authenticated', 'public.ktff_follow_settings', 'SELECT,INSERT,UPDATE'))
     OR has_table_privilege('authenticated', 'public.ktff_follow_settings', 'DELETE,TRUNCATE,REFERENCES,TRIGGER') THEN
    RAISE EXCEPTION 'ktff_follow_settings grants for authenticated are not SELECT, INSERT, UPDATE only';
  END IF;
  FOREACH v_t IN ARRAY ARRAY['ktff_team_follows', 'ktff_match_follows', 'ktff_follow_settings', 'ktff_follow_sends', 'ktff_follow_runs'] LOOP
    IF has_table_privilege('anon', 'public.' || v_t, 'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER')
       OR has_any_column_privilege('anon', 'public.' || v_t, 'SELECT,INSERT,UPDATE,REFERENCES') THEN
      RAISE EXCEPTION 'anon holds a privilege on %', v_t;
    END IF;
    IF EXISTS (SELECT 1 FROM pg_class c, aclexplode(c.relacl) a WHERE c.oid = ('public.' || v_t)::regclass AND a.grantee = 0) THEN
      RAISE EXCEPTION 'PUBLIC holds a privilege on %', v_t;
    END IF;
  END LOOP;
  FOREACH v_t IN ARRAY ARRAY['ktff_follow_sends', 'ktff_follow_runs'] LOOP
    IF has_table_privilege('authenticated', 'public.' || v_t, 'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER')
       OR has_any_column_privilege('authenticated', 'public.' || v_t, 'SELECT,INSERT,UPDATE,REFERENCES') THEN
      RAISE EXCEPTION 'authenticated holds a privilege on %', v_t;
    END IF;
    IF NOT has_table_privilege('service_role', 'public.' || v_t, 'SELECT,INSERT,UPDATE,DELETE') THEN
      RAISE EXCEPTION 'positive control: service_role cannot use %', v_t;
    END IF;
  END LOOP;
  IF NOT has_table_privilege('service_role', 'public.ktff_team_follows', 'SELECT') OR NOT has_table_privilege('service_role', 'public.ktff_match_follows', 'SELECT')
     OR NOT has_table_privilege('service_role', 'public.ktff_follow_settings', 'SELECT') THEN
    RAISE EXCEPTION 'positive control: service_role cannot read the follow tables';
  END IF;

  -- ── foreign keys: every one to auth.users, every one ON DELETE CASCADE ─────
  SELECT count(*), string_agg(c.conrelid::regclass::text || ':' || c.confdeltype::text, ', ' ORDER BY c.conrelid::regclass::text) INTO v_n, v_names
    FROM pg_constraint c
   WHERE c.contype = 'f' AND c.conrelid IN (to_regclass('public.ktff_team_follows'), to_regclass('public.ktff_match_follows'),
         to_regclass('public.ktff_follow_settings'), to_regclass('public.ktff_follow_sends'));
  IF v_n IS DISTINCT FROM 4 OR EXISTS (SELECT 1 FROM pg_constraint c WHERE c.contype = 'f'
        AND c.conrelid IN (to_regclass('public.ktff_team_follows'), to_regclass('public.ktff_match_follows'), to_regclass('public.ktff_follow_settings'), to_regclass('public.ktff_follow_sends'))
        AND (c.confrelid IS DISTINCT FROM 'auth.users'::regclass OR c.confdeltype IS DISTINCT FROM 'c')) THEN
    RAISE EXCEPTION 'follow foreign keys are not exactly four cascading ones to auth.users: %', v_names;
  END IF;
  RAISE NOTICE 'follow foreign keys (all to auth.users, c = CASCADE): %', v_names;
  IF EXISTS (SELECT 1 FROM pg_constraint WHERE contype = 'f' AND conrelid IN (to_regclass('public.ktff_match_follows'), to_regclass('public.ktff_follow_runs')) AND confrelid IS DISTINCT FROM 'auth.users'::regclass) THEN
    RAISE EXCEPTION 'ktff_match_follows must have no foreign key to fixtures, and ktff_follow_runs none at all';
  END IF;

  -- ── functions: kind, pinned search_path, EXECUTE as designed ───────────────
  FOR v_sig IN SELECT * FROM (VALUES
      ('public.ktff_team_follow_guard()', false), ('public.ktff_match_follow_guard()', false), ('public.set_ktff_scored_at()', false),
      ('public.ktff_follow_due()', false), ('public.ktff_follow_due_at(timestamptz)', false),
      ('public.ktff_team_follow_matches(int,int,int)', false), ('public.data_job_run_set_detail(bigint,jsonb)', false)) s(sig, definer) LOOP
    SELECT p.proconfig INTO v_cfg FROM pg_proc p WHERE p.oid = to_regprocedure(v_sig.sig) AND p.prosecdef = v_sig.definer;
    IF v_cfg IS NULL OR NOT EXISTS (SELECT 1 FROM unnest(v_cfg) x WHERE x LIKE 'search_path=%') THEN
      RAISE EXCEPTION '% is missing, DEFINER, or has no pinned search_path', v_sig.sig;
    END IF;
    IF has_function_privilege('anon', v_sig.sig, 'EXECUTE') OR has_function_privilege('authenticated', v_sig.sig, 'EXECUTE')
       OR EXISTS (SELECT 1 FROM pg_proc p, aclexplode(p.proacl) a WHERE p.oid = to_regprocedure(v_sig.sig) AND a.grantee = 0)
       OR (SELECT p.proacl IS NULL FROM pg_proc p WHERE p.oid = to_regprocedure(v_sig.sig)) THEN
      RAISE EXCEPTION '% is executable by anon, authenticated or PUBLIC (or still has the default ACL)', v_sig.sig;
    END IF;
    RAISE NOTICE 'function ok: % (invoker, pinned, no client EXECUTE)', v_sig.sig;
  END LOOP;
  IF NOT (has_function_privilege('service_role', 'public.ktff_follow_due()', 'EXECUTE') AND has_function_privilege('service_role', 'public.ktff_follow_due_at(timestamptz)', 'EXECUTE')) THEN
    RAISE EXCEPTION 'positive control: service_role cannot execute the gate';
  END IF;
  IF NOT (has_function_privilege('service_role', 'public.ktff_team_follow_matches(int,int,int)', 'EXECUTE') AND has_function_privilege('service_role', 'public.data_job_run_set_detail(bigint,jsonb)', 'EXECUTE')) THEN
    RAISE EXCEPTION 'positive control: service_role cannot execute the team matcher or the run-detail setter';
  END IF;
  IF (SELECT count(*) FROM pg_constraint WHERE conrelid = 'public.data_job_runs'::regclass AND conname = 'data_job_runs_detail_check') IS DISTINCT FROM 1
     OR (SELECT count(*) FROM pg_proc WHERE pronamespace = 'public'::regnamespace AND proname IN ('data_job_run_set_detail', 'ktff_team_follow_matches')) IS DISTINCT FROM 2 THEN
    RAISE EXCEPTION 'the run-detail constraint or one of the two new functions is missing or overloaded';
  END IF;
  SELECT count(*) INTO v_n FROM pg_trigger WHERE NOT tgisinternal AND tgrelid = 'public.ktff_fixtures'::regclass AND tgname = 'set_ktff_scored_at'
     AND (tgtype & 1) = 1 AND (tgtype & 2) = 2 AND (tgtype & 4) = 4 AND (tgtype & 16) = 16;   -- row, before, insert, update
  IF v_n IS DISTINCT FROM 1 THEN RAISE EXCEPTION 'set_ktff_scored_at is not one BEFORE INSERT OR UPDATE row trigger'; END IF;

  -- ── cron jobs and registry ─────────────────────────────────────────────────
  SELECT command INTO v_cmd FROM cron.job WHERE jobname = 'ktff-follow-push' AND active AND schedule = '11,26,41,56 * * * *';
  IF v_cmd IS NULL OR (SELECT count(*) FROM cron.job WHERE jobname = 'ktff-follow-push') IS DISTINCT FROM 1
     OR v_cmd NOT LIKE '%/functions/v1/ktff-follow-push%' OR v_cmd NOT LIKE '%vault.decrypted_secrets WHERE name = ''novest_sync_key''%'
     OR v_cmd NOT LIKE '%net.http_post(%' OR v_cmd NOT LIKE '%WHERE public.ktff_follow_due()%' OR v_cmd NOT LIKE '%timeout_milliseconds := 120000%'
     OR v_cmd LIKE '%eyJ%' OR v_cmd LIKE '%sb_secret%' THEN
    RAISE EXCEPTION 'ktff-follow-push is not exactly one active, gated, Vault-keyed job at 11,26,41,56';
  END IF;
  IF (SELECT count(*) FROM cron.job WHERE jobname <> 'ktff-follow-push' AND schedule = '11,26,41,56 * * * *') IS DISTINCT FROM 0 THEN
    RAISE EXCEPTION 'another job shares the ktff-follow-push schedule';
  END IF;
  SELECT command INTO v_cmd FROM cron.job WHERE jobname = 'purge-ktff-follows' AND active AND schedule = '19 3 * * *';
  IF v_cmd IS NULL OR (SELECT count(*) FROM cron.job WHERE jobname = 'purge-ktff-follows') IS DISTINCT FROM 1
     OR v_cmd NOT LIKE '%DELETE FROM public.ktff_match_follows m%' OR v_cmd NOT LIKE '%DELETE FROM public.ktff_follow_sends WHERE sent_at < now() - interval ''30 days''%'
     OR v_cmd NOT LIKE '%DELETE FROM public.ktff_follow_runs WHERE started_at < now() - interval ''90 days''%' THEN
    RAISE EXCEPTION 'purge-ktff-follows is not the active daily 30-day / 90-day purge at 19 3';
  END IF;
  IF (SELECT count(*) FROM cron.job WHERE jobname <> 'purge-ktff-follows' AND schedule = '19 3 * * *') IS DISTINCT FROM 0 THEN
    RAISE EXCEPTION 'another job shares the purge-ktff-follows schedule';
  END IF;
  IF (SELECT count(*) FROM public.data_jobs d WHERE d.cron_jobnames @> ARRAY['ktff-follow-push']) IS DISTINCT FROM 1
     OR NOT EXISTS (SELECT 1 FROM public.data_jobs WHERE key = 'ktff-follow-push' AND runner = 'cron_http' AND kind = 'push' AND switchable AND NOT paused
                      AND cron_jobnames = ARRAY['ktff-follow-push'] AND schedule_note IS NULL)
     OR (SELECT count(*) FROM public.data_jobs d WHERE d.cron_jobnames @> ARRAY['purge-ktff-follows']) IS DISTINCT FROM 1
     OR NOT EXISTS (SELECT 1 FROM public.data_jobs WHERE key = 'purge-ktff-follows' AND runner = 'cron_sql' AND kind = 'retention' AND NOT switchable AND NOT paused
                      AND cron_jobnames = ARRAY['purge-ktff-follows'] AND schedule_note IS NULL) THEN
    RAISE EXCEPTION 'the two new cron jobs are not each covered by exactly one data_jobs row of the intended shape';
  END IF;
  SELECT count(*) INTO v_n FROM cron.job j WHERE (SELECT count(*) FROM public.data_jobs d WHERE j.jobname = ANY (d.cron_jobnames)) IS DISTINCT FROM 1;
  IF v_n IS DISTINCT FROM 0 THEN RAISE EXCEPTION '% cron job(s) lack exactly one data_jobs row', v_n; END IF;

  -- ── behaviour, in a subtransaction that is always rolled back ──────────────
  SELECT array_agg(id ORDER BY id) FILTER (WHERE rn <= 3) INTO v_cfg FROM (
    SELECT u.id::text AS id, row_number() OVER (ORDER BY u.id) AS rn
      FROM auth.users u JOIN public.profiles p ON p.id = u.id
     WHERE coalesce(u.is_anonymous, false) = false
       AND NOT EXISTS (SELECT 1 FROM public.facilities f WHERE f.provider_id = u.id)) s;
  IF v_cfg IS NULL OR array_length(v_cfg, 1) < 3 THEN
    RAISE EXCEPTION 'need three real non-guest, non-provider accounts to run the positive controls with';
  END IF;
  v_u1 := v_cfg[1]::uuid; v_u2 := v_cfg[2]::uuid; v_u3 := v_cfg[3]::uuid;
  v_c1 := json_build_object('sub', v_u1, 'role', 'authenticated', 'is_anonymous', false)::text;
  v_c2 := json_build_object('sub', v_u2, 'role', 'authenticated', 'is_anonymous', false)::text;
  -- the SAME person as v_c1 carrying a guest claim: the policies must treat a guest exactly like a signed-up person
  v_cg := json_build_object('sub', v_u1, 'role', 'authenticated', 'is_anonymous', true)::text;

  SELECT md5(coalesce((SELECT string_agg(t::text, '|' ORDER BY t.user_id, t.team_id) FROM public.ktff_team_follows t), '')
          || '#' || coalesce((SELECT string_agg(t::text, '|' ORDER BY t.user_id, t.match_id) FROM public.ktff_match_follows t), '')
          || '#' || coalesce((SELECT string_agg(t::text, '|' ORDER BY t.user_id) FROM public.ktff_follow_settings t), '')
          || '#' || coalesce((SELECT string_agg(t::text, '|' ORDER BY t.user_id, t.match_id, t.kind) FROM public.ktff_follow_sends t), '')
          || '#' || coalesce((SELECT string_agg(t.id::text, '|' ORDER BY t.id) FROM public.ktff_follow_runs t), '')) INTO v_fp0;

  BEGIN
    PERFORM set_config('request.jwt.claims', '', true);
    SELECT league_id INTO v_lg FROM public.ktff_leagues ORDER BY league_id LIMIT 1;
    IF v_lg IS NULL THEN INSERT INTO public.ktff_leagues (league_id) VALUES (1); v_lg := 1; END IF;

    v_step := 'fixtures';
    -- fixtures of the test: 12 teams, and matches for every rule
    FOR i IN 0..11 LOOP
      INSERT INTO public.ktff_standings (league_id, team_id, team_tr, team_en) VALUES (v_lg, v_team0 + i, 'zz-probe-20261275-' || i, 'zz-probe-20261275-' || i);
    END LOOP;
    INSERT INTO public.ktff_fixtures (match_id, league_id, week, match_local, kickoff_at, home_team_id, away_team_id) VALUES
      (v_m_ok, v_lg, 99, '2099-01-01 15:00', now() + interval '2 days', v_team0, v_team0 + 1),
      (v_m_past, v_lg, 99, '2020-01-01 15:00', now() - interval '2 days', v_team0, v_team0 + 1),
      (v_m_null, v_lg, 99, NULL, NULL, v_team0, v_team0 + 1),
      (v_m_tbd, v_lg, 99, '2020-01-01 00:00', now() - interval '3 days', v_team0, v_team0 + 1);
    INSERT INTO public.ktff_fixtures (match_id, league_id, week, match_local, kickoff_at, home_score, away_score) VALUES
      (v_m_scored, v_lg, 99, '2099-01-01 15:00', now() + interval '2 days', '2', '1');
    FOR i IN 0..31 LOOP
      INSERT INTO public.ktff_fixtures (match_id, league_id, week, match_local, kickoff_at) VALUES (v_mbase + i, v_lg, 99, '2099-01-01 15:00', now() + interval '2 days');
    END LOOP;

    v_step := 'scored_at rules';
    -- ── scored_at: the rules, with the clock moving between steps ──
    IF (SELECT scored_at FROM public.ktff_fixtures WHERE match_id = v_m_scored) IS NOT NULL THEN RAISE EXCEPTION 'a fixture INSERTED already scored got a scored_at'; END IF;
    INSERT INTO public.ktff_fixtures (match_id, league_id, week, match_local, kickoff_at, scored_at) VALUES (v_m_scored + 100, v_lg, 99, '2099-01-01 15:00', now() + interval '2 days', now() - interval '5 days');
    IF (SELECT scored_at FROM public.ktff_fixtures WHERE match_id = v_m_scored + 100) IS NOT NULL THEN RAISE EXCEPTION 'an unscored fixture INSERTED with a writer-supplied scored_at kept it'; END IF;
    INSERT INTO public.ktff_fixtures (match_id, league_id, week, match_local, kickoff_at, home_score, away_score, scored_at) VALUES (v_m_scored + 101, v_lg, 99, '2099-01-01 15:00', now() + interval '2 days', '1', '1', now() - interval '5 days');
    IF (SELECT scored_at FROM public.ktff_fixtures WHERE match_id = v_m_scored + 101) IS NOT NULL THEN RAISE EXCEPTION 'a scored fixture INSERTED with a writer-supplied scored_at kept it'; END IF;
    UPDATE public.ktff_fixtures SET updated_at = now() WHERE match_id = v_m_scored;
    IF (SELECT scored_at FROM public.ktff_fixtures WHERE match_id = v_m_scored) IS NOT NULL THEN RAISE EXCEPTION 're-writing an old scored row gave it a scored_at'; END IF;
    UPDATE public.ktff_fixtures SET home_score = '1', away_score = '0', scored_at = now() - interval '9 days' WHERE match_id = v_m_ok;
    SELECT scored_at INTO v_ts1 FROM public.ktff_fixtures WHERE match_id = v_m_ok;
    IF v_ts1 IS NULL OR v_ts1 < now() - interval '1 minute' THEN RAISE EXCEPTION 'empty -> present did not stamp scored_at with the clock (or a writer value was accepted)'; END IF;
    PERFORM pg_sleep(0.02);
    UPDATE public.ktff_fixtures SET home_score = '1', away_score = '0', updated_at = now() WHERE match_id = v_m_ok;
    SELECT scored_at INTO v_ts2 FROM public.ktff_fixtures WHERE match_id = v_m_ok;
    UPDATE public.ktff_fixtures SET home_score = '2', away_score = '0' WHERE match_id = v_m_ok;   -- a correction keeps its time
    SELECT scored_at INTO v_ts3 FROM public.ktff_fixtures WHERE match_id = v_m_ok;
    IF v_ts2 IS DISTINCT FROM v_ts1 OR v_ts3 IS DISTINCT FROM v_ts1 THEN RAISE EXCEPTION 'scored_at moved while the scores stayed present'; END IF;
    INSERT INTO public.ktff_fixtures AS x (match_id, league_id, week, home_score, away_score, match_local)
      VALUES (v_m_ok, v_lg, 99, '2', '0', '2099-01-01 15:00') ON CONFLICT (match_id) DO UPDATE SET home_score = excluded.home_score, away_score = excluded.away_score, match_local = excluded.match_local;
    IF (SELECT scored_at FROM public.ktff_fixtures WHERE match_id = v_m_ok) IS DISTINCT FROM v_ts1 THEN RAISE EXCEPTION 'an upsert re-write moved scored_at'; END IF;
    UPDATE public.ktff_fixtures SET home_score = NULL, away_score = NULL WHERE match_id = v_m_ok;
    IF (SELECT scored_at FROM public.ktff_fixtures WHERE match_id = v_m_ok) IS NOT NULL THEN RAISE EXCEPTION 'blanking the scores did not clear scored_at'; END IF;
    UPDATE public.ktff_fixtures SET home_score = '', away_score = '' WHERE match_id = v_m_ok;
    IF (SELECT scored_at FROM public.ktff_fixtures WHERE match_id = v_m_ok) IS NOT NULL THEN RAISE EXCEPTION 'empty-string scores count as a score'; END IF;

    v_step := 'owner reads and writes';
    -- ── the owner: own team follow works, is readable by the owner and NOT by another person (control first) ──
    SET LOCAL ROLE authenticated;
    PERFORM set_config('request.jwt.claims', v_c1, true);
    INSERT INTO public.ktff_team_follows (user_id, team_id, league_id, created_at) VALUES (v_u1, v_team0, v_lg, now() - interval '30 days');
    IF (SELECT count(*) FROM public.ktff_team_follows) IS DISTINCT FROM 1 THEN RESET ROLE; RAISE EXCEPTION 'CONTROL FAILED: the owner cannot read their own team follow'; END IF;
    IF (SELECT team_name FROM public.ktff_team_follows WHERE team_id = v_team0) IS DISTINCT FROM 'zz-probe-20261275-0'
       OR (SELECT created_at FROM public.ktff_team_follows WHERE team_id = v_team0) < now() - interval '1 minute' THEN
      RESET ROLE; RAISE EXCEPTION 'team_name / created_at were not set by the trigger (a client can back-date a follow)';
    END IF;
    PERFORM set_config('request.jwt.claims', v_c2, true);
    IF (SELECT count(*) FROM public.ktff_team_follows) IS DISTINCT FROM 0 THEN RESET ROLE; RAISE EXCEPTION 'another customer can read someone''s team follows'; END IF;
    DELETE FROM public.ktff_team_follows WHERE user_id = v_u1;
    GET DIAGNOSTICS v_n = ROW_COUNT;
    IF v_n IS DISTINCT FROM 0 THEN RESET ROLE; RAISE EXCEPTION 'another customer deleted a team follow'; END IF;
    v_denied := false;
    BEGIN INSERT INTO public.ktff_team_follows (user_id, team_id, league_id) VALUES (v_u1, v_team0 + 1, v_lg);
    EXCEPTION WHEN insufficient_privilege THEN v_denied := true; END;
    IF NOT v_denied THEN RESET ROLE; RAISE EXCEPTION 'a person inserted a team follow for someone else'; END IF;
    -- the guest claim (same id, is_anonymous true) behaves like the owner: reads, inserts, deletes
    PERFORM set_config('request.jwt.claims', v_cg, true);
    IF (SELECT count(*) FROM public.ktff_team_follows) IS DISTINCT FROM 1 THEN RESET ROLE; RAISE EXCEPTION 'a guest session cannot read its own team follow'; END IF;
    INSERT INTO public.ktff_team_follows (user_id, team_id, league_id) VALUES (v_u1, v_team0 + 1, v_lg);
    INSERT INTO public.ktff_match_follows (user_id, match_id) VALUES (v_u1, v_m_ok);
    DELETE FROM public.ktff_team_follows WHERE user_id = v_u1 AND team_id = v_team0 + 1;
    GET DIAGNOSTICS v_n = ROW_COUNT;
    IF v_n IS DISTINCT FROM 1 THEN RESET ROLE; RAISE EXCEPTION 'CONTROL FAILED: a guest session could not remove its own team follow'; END IF;
    -- the other person cannot read the match follow either
    PERFORM set_config('request.jwt.claims', v_c2, true);
    IF (SELECT count(*) FROM public.ktff_match_follows) IS DISTINCT FROM 0 THEN RESET ROLE; RAISE EXCEPTION 'another customer can read someone''s match follows'; END IF;
    v_denied := false;
    BEGIN INSERT INTO public.ktff_match_follows (user_id, match_id) VALUES (v_u1, v_m_null);
    EXCEPTION WHEN insufficient_privilege THEN v_denied := true; END;
    IF NOT v_denied THEN RESET ROLE; RAISE EXCEPTION 'a person inserted a match follow for someone else'; END IF;
    RESET ROLE;

    v_step := 'signed-out anon';
    -- ── signed-out anon: no grant at all (control: the owner path above worked) ──
    SET LOCAL ROLE anon;
    PERFORM set_config('request.jwt.claims', '', true);
    FOREACH v_t IN ARRAY ARRAY['ktff_team_follows', 'ktff_match_follows', 'ktff_follow_settings'] LOOP
      v_denied := false;
      BEGIN EXECUTE format('SELECT 1 FROM public.%I LIMIT 1', v_t); EXCEPTION WHEN insufficient_privilege THEN v_denied := true; END;
      IF NOT v_denied THEN RESET ROLE; RAISE EXCEPTION 'signed-out anon could read %', v_t; END IF;
    END LOOP;
    v_denied := false;
    BEGIN INSERT INTO public.ktff_team_follows (user_id, team_id, league_id) VALUES (v_u1, v_team0 + 2, v_lg);
    EXCEPTION WHEN insufficient_privilege THEN v_denied := true; END;
    IF NOT v_denied THEN RESET ROLE; RAISE EXCEPTION 'signed-out anon inserted a team follow'; END IF;
    RESET ROLE;

    v_step := 'insert checks';
    -- ── the insert checks, each beside a control that the same person can still insert a valid row ──
    SET LOCAL ROLE authenticated;
    PERFORM set_config('request.jwt.claims', v_c1, true);
    v_state := NULL;
    BEGIN INSERT INTO public.ktff_team_follows (user_id, team_id, league_id) VALUES (v_u1, v_team0 + 3000, v_lg); v_state := 'ACCEPTED';
    EXCEPTION WHEN SQLSTATE 'KF001' THEN v_state := 'KF001'; END;
    IF v_state IS DISTINCT FROM 'KF001' THEN RESET ROLE; RAISE EXCEPTION 'an unknown team was %', v_state; END IF;
    v_state := NULL;
    BEGIN INSERT INTO public.ktff_match_follows (user_id, match_id) VALUES (v_u1, 2099999999); v_state := 'ACCEPTED';
    EXCEPTION WHEN SQLSTATE 'KF002' THEN v_state := 'KF002'; END;
    IF v_state IS DISTINCT FROM 'KF002' THEN RESET ROLE; RAISE EXCEPTION 'an unknown match was %', v_state; END IF;
    v_state := NULL;
    BEGIN INSERT INTO public.ktff_match_follows (user_id, match_id) VALUES (v_u1, v_m_scored); v_state := 'ACCEPTED';
    EXCEPTION WHEN SQLSTATE 'KF003' THEN v_state := 'KF003'; END;
    IF v_state IS DISTINCT FROM 'KF003' THEN RESET ROLE; RAISE EXCEPTION 'a scored match was %', v_state; END IF;
    v_state := NULL;
    BEGIN INSERT INTO public.ktff_match_follows (user_id, match_id) VALUES (v_u1, v_m_past); v_state := 'ACCEPTED';
    EXCEPTION WHEN SQLSTATE 'KF004' THEN v_state := 'KF004'; END;
    IF v_state IS DISTINCT FROM 'KF004' THEN RESET ROLE; RAISE EXCEPTION 'a match that started was %', v_state; END IF;
    INSERT INTO public.ktff_match_follows (user_id, match_id) VALUES (v_u1, v_m_null);     -- NULL kick-off: allowed
    INSERT INTO public.ktff_match_follows (user_id, match_id) VALUES (v_u1, v_m_tbd);      -- 00:00 with a past date: allowed
    -- a re-add of a row that exists: no error with DO NOTHING, 0 rows
    INSERT INTO public.ktff_match_follows (user_id, match_id) VALUES (v_u1, v_m_ok) ON CONFLICT DO NOTHING;
    GET DIAGNOSTICS v_n = ROW_COUNT;
    IF v_n IS DISTINCT FROM 0 THEN RESET ROLE; RAISE EXCEPTION 're-adding an existing match follow inserted % rows', v_n; END IF;

    v_step := 'caps';
    -- ── the caps: 10 teams, 30 matches; an existing row is never refused or counted ──
    DELETE FROM public.ktff_team_follows WHERE user_id = v_u1;
    DELETE FROM public.ktff_match_follows WHERE user_id = v_u1;
    FOR i IN 0..9 LOOP INSERT INTO public.ktff_team_follows (user_id, team_id, league_id) VALUES (v_u1, v_team0 + i, v_lg); END LOOP;
    v_state := NULL;
    BEGIN INSERT INTO public.ktff_team_follows (user_id, team_id, league_id) VALUES (v_u1, v_team0 + 10, v_lg); v_state := 'ACCEPTED';
    EXCEPTION WHEN SQLSTATE 'KF005' THEN v_state := 'KF005'; END;
    IF v_state IS DISTINCT FROM 'KF005' THEN RESET ROLE; RAISE EXCEPTION 'the 11th team follow was %', v_state; END IF;
    INSERT INTO public.ktff_team_follows (user_id, team_id, league_id) VALUES (v_u1, v_team0 + 4, v_lg) ON CONFLICT DO NOTHING;   -- at the cap, existing row
    GET DIAGNOSTICS v_n = ROW_COUNT;
    IF v_n IS DISTINCT FROM 0 THEN RESET ROLE; RAISE EXCEPTION 're-adding an existing team follow at the cap inserted % rows', v_n; END IF;
    v_state := NULL;
    BEGIN INSERT INTO public.ktff_team_follows (user_id, team_id, league_id) VALUES (v_u1, v_team0 + 4, v_lg); v_state := 'ACCEPTED';
    EXCEPTION WHEN unique_violation THEN v_state := 'unique_violation'; WHEN SQLSTATE 'KF005' THEN v_state := 'KF005'; END;
    IF v_state IS DISTINCT FROM 'unique_violation' THEN RESET ROLE; RAISE EXCEPTION 'a plain duplicate at the cap answered % instead of the primary key', v_state; END IF;
    PERFORM set_config('request.jwt.claims', v_c2, true);       -- control: the cap is per person
    INSERT INTO public.ktff_team_follows (user_id, team_id, league_id) VALUES (v_u2, v_team0 + 10, v_lg);
    PERFORM set_config('request.jwt.claims', v_c1, true);
    FOR i IN 0..29 LOOP INSERT INTO public.ktff_match_follows (user_id, match_id) VALUES (v_u1, v_mbase + i); END LOOP;
    v_state := NULL;
    BEGIN INSERT INTO public.ktff_match_follows (user_id, match_id) VALUES (v_u1, v_mbase + 30); v_state := 'ACCEPTED';
    EXCEPTION WHEN SQLSTATE 'KF006' THEN v_state := 'KF006'; END;
    IF v_state IS DISTINCT FROM 'KF006' THEN RESET ROLE; RAISE EXCEPTION 'the 31st match follow was %', v_state; END IF;
    INSERT INTO public.ktff_match_follows (user_id, match_id) VALUES (v_u1, v_mbase + 7) ON CONFLICT DO NOTHING;
    GET DIAGNOSTICS v_n = ROW_COUNT;
    IF v_n IS DISTINCT FROM 0 THEN RESET ROLE; RAISE EXCEPTION 're-adding an existing match follow at the cap inserted % rows', v_n; END IF;

    v_step := 'settings';
    -- ── settings: own row only, guest claim as the owner ──
    PERFORM set_config('request.jwt.claims', v_cg, true);
    INSERT INTO public.ktff_follow_settings (user_id, push_on) VALUES (v_u1, false);
    UPDATE public.ktff_follow_settings SET push_on = true WHERE user_id = v_u1;
    GET DIAGNOSTICS v_n = ROW_COUNT;
    IF v_n IS DISTINCT FROM 1 THEN RESET ROLE; RAISE EXCEPTION 'CONTROL FAILED: a guest session cannot change its own switch'; END IF;
    PERFORM set_config('request.jwt.claims', v_c2, true);
    UPDATE public.ktff_follow_settings SET push_on = false WHERE user_id = v_u1;
    GET DIAGNOSTICS v_n = ROW_COUNT;
    IF v_n IS DISTINCT FROM 0 THEN RESET ROLE; RAISE EXCEPTION 'another customer changed someone''s switch'; END IF;
    IF (SELECT count(*) FROM public.ktff_follow_settings) IS DISTINCT FROM 0 THEN RESET ROLE; RAISE EXCEPTION 'another customer can read someone''s switch'; END IF;
    v_denied := false;
    BEGIN INSERT INTO public.ktff_follow_settings (user_id, push_on) VALUES (v_u1, false);
    EXCEPTION WHEN insufficient_privilege THEN v_denied := true; END;
    IF NOT v_denied THEN RESET ROLE; RAISE EXCEPTION 'a person inserted a switch row for someone else'; END IF;
    RESET ROLE;

    v_step := 'ledger and runs';
    -- ── ledger and runs: service_role works (control), the app roles do not ──
    SET LOCAL ROLE service_role;
    INSERT INTO public.ktff_follow_sends (user_id, match_id, kind, announced_kickoff_at) VALUES (v_u1, v_m_ok, 'reminder', now() + interval '1 hour');
    INSERT INTO public.ktff_follow_sends (user_id, match_id, kind, announced_kickoff_at) VALUES (v_u1, v_m_ok, 'reminder', now()) ON CONFLICT DO NOTHING;
    GET DIAGNOSTICS v_n = ROW_COUNT;
    IF v_n IS DISTINCT FROM 0 THEN RESET ROLE; RAISE EXCEPTION 'the ledger claimed the same (user, match, kind) twice'; END IF;
    INSERT INTO public.ktff_follow_sends (user_id, match_id, kind, sent_home_score, sent_away_score) VALUES (v_u1, v_m_ok, 'result', '1', '0');
    INSERT INTO public.ktff_follow_runs (outcome) VALUES ('nothing_due');
    RESET ROLE;
    v_denied := false;
    BEGIN INSERT INTO public.ktff_follow_sends (user_id, match_id, kind) VALUES (v_u1, v_m_null, 'reminder'); EXCEPTION WHEN check_violation THEN v_denied := true; END;
    IF NOT v_denied THEN RAISE EXCEPTION 'the ledger shape CHECK accepted a reminder without announced_kickoff_at'; END IF;
    FOREACH v_t IN ARRAY ARRAY['ktff_follow_sends', 'ktff_follow_runs'] LOOP
      FOREACH v_state IN ARRAY ARRAY['SELECT', 'INSERT', 'DELETE'] LOOP
        v_denied := false;
        SET LOCAL ROLE authenticated;
        PERFORM set_config('request.jwt.claims', v_c1, true);
        BEGIN
          IF v_state = 'SELECT' THEN EXECUTE format('SELECT 1 FROM public.%I LIMIT 1', v_t);
          ELSIF v_state = 'INSERT' THEN
            IF v_t = 'ktff_follow_sends' THEN INSERT INTO public.ktff_follow_sends (user_id, match_id, kind, announced_kickoff_at) VALUES (v_u1, v_m_null, 'reminder', now());
            ELSE INSERT INTO public.ktff_follow_runs (outcome) VALUES ('sent'); END IF;
          ELSE EXECUTE format('DELETE FROM public.%I', v_t); END IF;
        EXCEPTION WHEN insufficient_privilege THEN v_denied := true; END;
        RESET ROLE;
        IF NOT v_denied THEN RAISE EXCEPTION 'authenticated could % %', v_state, v_t; END IF;
      END LOOP;
    END LOOP;

    v_step := 'gate';
    -- ── the gate is callable by the owner and not by a client ──
    PERFORM public.ktff_follow_due();
    SET LOCAL ROLE authenticated;
    v_denied := false;
    BEGIN PERFORM public.ktff_follow_due(); EXCEPTION WHEN insufficient_privilege THEN v_denied := true; END;
    IF NOT v_denied THEN RESET ROLE; RAISE EXCEPTION 'authenticated could execute ktff_follow_due'; END IF;
    v_denied := false;
    BEGIN PERFORM public.ktff_follow_due_at(now()); EXCEPTION WHEN insufficient_privilege THEN v_denied := true; END;
    RESET ROLE;
    IF NOT v_denied THEN RAISE EXCEPTION 'authenticated could execute ktff_follow_due_at'; END IF;

    v_step := 'team follows by league';
    -- ── team follows match by team AND league, unless the id sits in one league only (positive controls first) ──
    v_lg2 := CASE WHEN v_lg = 1 THEN 2 ELSE 1 END;
    INSERT INTO public.ktff_leagues (league_id) VALUES (v_lg2) ON CONFLICT DO NOTHING;
    INSERT INTO public.ktff_standings (league_id, team_id, team_tr, team_en) VALUES (v_lg2, v_team0 + 1, 'zz-probe-20261275-twin', 'zz-probe-20261275-twin');
    IF public.ktff_team_follow_matches(v_team0, v_lg, v_lg) IS DISTINCT FROM true THEN RAISE EXCEPTION 'CONTROL FAILED: a follow does not match a fixture of its own league'; END IF;
    IF public.ktff_team_follow_matches(v_team0 + 5, 99, v_lg2) IS DISTINCT FROM true THEN RAISE EXCEPTION 'a team that sits in one league only (it moved) lost its follow'; END IF;
    IF public.ktff_team_follow_matches(v_team0, v_lg2, v_lg) IS DISTINCT FROM true THEN RAISE EXCEPTION 'a team in exactly one league (it moved) lost its follow'; END IF;
    IF public.ktff_team_follow_matches(v_team0 + 1, v_lg2, v_lg2) IS DISTINCT FROM true THEN RAISE EXCEPTION 'CONTROL FAILED: a follow does not match a fixture of its own league (the shared id)'; END IF;
    IF public.ktff_team_follow_matches(v_team0 + 1, 99, v_lg2) IS DISTINCT FROM false THEN RAISE EXCEPTION 'a team id that sits in two leagues matched a fixture outside its followed league'; END IF;
    IF public.ktff_team_follow_matches(NULL, v_lg, v_lg) IS DISTINCT FROM false THEN RAISE EXCEPTION 'an unresolved side matched a follow'; END IF;

    v_step := 'run detail';
    -- ── run detail: counts only; the setter is service_role only (control), once, one run ──
    INSERT INTO public.data_job_runs (job_key, outcome, source) VALUES ('ktff-follow-push', 'ok', 'edge') RETURNING id INTO v_run;
    FOREACH v_state IN ARRAY ARRAY['{"unresolved_sides": 3}', '{"unresolved_sides": 0}', '{}'] LOOP
      UPDATE public.data_job_runs SET detail = v_state::jsonb WHERE id = v_run;
    END LOOP;
    FOREACH v_state IN ARRAY ARRAY['{"unresolved_sides": -1}', '{"unresolved_sides": "3"}', '{"unresolved_sides": 1.5}', '{"unresolved_sides": null}', '{"team": "x"}',
                                   '{"unresolved_sides": 1, "team": "x"}', '[3]', '3', '"Alpha"'] LOOP
      v_denied := false;
      BEGIN UPDATE public.data_job_runs SET detail = v_state::jsonb WHERE id = v_run; EXCEPTION WHEN check_violation THEN v_denied := true; END;
      IF NOT v_denied THEN RAISE EXCEPTION 'data_job_runs.detail accepted %', v_state; END IF;
    END LOOP;
    UPDATE public.data_job_runs SET detail = NULL WHERE id = v_run;
    SET LOCAL ROLE authenticated;
    v_denied := false;
    BEGIN PERFORM public.data_job_run_set_detail(v_run, '{"unresolved_sides": 1}'::jsonb); EXCEPTION WHEN insufficient_privilege THEN v_denied := true; END;
    RESET ROLE;
    IF NOT v_denied THEN RAISE EXCEPTION 'authenticated could execute data_job_run_set_detail'; END IF;
    SET LOCAL ROLE anon;
    v_denied := false;
    BEGIN PERFORM public.data_job_run_set_detail(v_run, '{"unresolved_sides": 1}'::jsonb); EXCEPTION WHEN insufficient_privilege THEN v_denied := true; END;
    RESET ROLE;
    IF NOT v_denied THEN RAISE EXCEPTION 'anon could execute data_job_run_set_detail'; END IF;
    SET LOCAL ROLE service_role;
    IF public.data_job_run_set_detail(v_run, '{"unresolved_sides": 4}'::jsonb) IS DISTINCT FROM true THEN RESET ROLE; RAISE EXCEPTION 'CONTROL FAILED: service_role could not set a run detail'; END IF;
    IF public.data_job_run_set_detail(v_run, '{"unresolved_sides": 5}'::jsonb) IS DISTINCT FROM false
       OR public.data_job_run_set_detail(v_run + 1000000, '{"unresolved_sides": 5}'::jsonb) IS DISTINCT FROM false
       OR public.data_job_run_set_detail(NULL, '{"unresolved_sides": 5}'::jsonb) IS DISTINCT FROM false
       OR public.data_job_run_set_detail(v_run, '[1]'::jsonb) IS DISTINCT FROM false THEN
      RESET ROLE; RAISE EXCEPTION 'the run-detail setter overwrote a detail, or accepted a missing run / NULL / non-object';
    END IF;
    RESET ROLE;
    IF (SELECT detail FROM public.data_job_runs WHERE id = v_run) IS DISTINCT FROM '{"unresolved_sides": 4}'::jsonb THEN RAISE EXCEPTION 'the run detail is not the one the setter wrote'; END IF;
    IF (SELECT outcome FROM public.data_job_runs WHERE id = v_run) IS DISTINCT FROM 'ok' THEN RAISE EXCEPTION 'setting a detail changed the outcome'; END IF;

    v_step := 'account deletion';
    -- ── account deletion: a real delete_own_account with follow rows present, inside this rollback ──
    IF to_regprocedure('public.delete_own_account()') IS NULL THEN RAISE EXCEPTION 'delete_own_account does not exist'; END IF;
    PERFORM set_config('request.jwt.claims', v_c1, true);
    PERFORM public.delete_own_account();
    PERFORM set_config('request.jwt.claims', '', true);
    IF EXISTS (SELECT 1 FROM auth.users WHERE id = v_u1) THEN RAISE EXCEPTION 'delete_own_account did not delete the account'; END IF;
    IF EXISTS (SELECT 1 FROM public.ktff_team_follows WHERE user_id = v_u1) OR EXISTS (SELECT 1 FROM public.ktff_match_follows WHERE user_id = v_u1)
       OR EXISTS (SELECT 1 FROM public.ktff_follow_settings WHERE user_id = v_u1) OR EXISTS (SELECT 1 FROM public.ktff_follow_sends WHERE user_id = v_u1) THEN
      RAISE EXCEPTION 'deleting the account left follow rows behind (the foreign keys do not cascade)';
    END IF;
    IF NOT EXISTS (SELECT 1 FROM public.ktff_team_follows WHERE user_id = v_u2) THEN RAISE EXCEPTION 'CONTROL FAILED: the deletion removed another person''s follow'; END IF;

    RAISE EXCEPTION 'rollback checks' USING ERRCODE = 'AD001';
  EXCEPTION
    WHEN SQLSTATE 'AD001' THEN
      v_rolled := true;
    WHEN OTHERS THEN
      -- only the step, the message and the code: a PostgreSQL DETAIL can quote a real row (a uuid), and this text reaches the public Actions log
      RAISE EXCEPTION '20261275 test failed at [%]: % (SQLSTATE %)', v_step, SQLERRM, SQLSTATE;
  END;

  RESET ROLE;
  PERFORM set_config('request.jwt.claims', '', true);
  IF NOT v_rolled THEN RAISE EXCEPTION 'the verification subtransaction did not end in its rollback'; END IF;
  SELECT md5(coalesce((SELECT string_agg(t::text, '|' ORDER BY t.user_id, t.team_id) FROM public.ktff_team_follows t), '')
          || '#' || coalesce((SELECT string_agg(t::text, '|' ORDER BY t.user_id, t.match_id) FROM public.ktff_match_follows t), '')
          || '#' || coalesce((SELECT string_agg(t::text, '|' ORDER BY t.user_id) FROM public.ktff_follow_settings t), '')
          || '#' || coalesce((SELECT string_agg(t::text, '|' ORDER BY t.user_id, t.match_id, t.kind) FROM public.ktff_follow_sends t), '')
          || '#' || coalesce((SELECT string_agg(t.id::text, '|' ORDER BY t.id) FROM public.ktff_follow_runs t), '')) INTO v_fp1;
  IF v_fp1 IS DISTINCT FROM v_fp0 THEN RAISE EXCEPTION 'the verification writes survived their rollback'; END IF;
  IF EXISTS (SELECT 1 FROM public.ktff_fixtures WHERE match_id >= 2000000000) OR EXISTS (SELECT 1 FROM public.ktff_standings WHERE team_id >= 2000000000) THEN
    RAISE EXCEPTION 'the test fixtures survived their rollback';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM auth.users WHERE id = v_u1) THEN RAISE EXCEPTION 'the rolled-back account deletion was not rolled back'; END IF;
  IF EXISTS (SELECT 1 FROM public.ktff_fixtures WHERE scored_at IS NOT NULL) THEN
    RAISE EXCEPTION 'a fixture already had a scored_at when this file applied: existing scored rows must stay undatable (NULL)';
  END IF;

  RAISE NOTICE 'ktff follow verified: RLS on all five, nine own-row policies (guest claim handled as the owner), sends + runs 0 policies and no app grant, 4 cascading FKs, caps 10/30 incl. re-add at the cap, KF001-KF006, scored_at rules, gate service-only, delete_own_account cascades, test writes rolled back (fingerprint unchanged)';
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
VALUES ('20261275_ktff_follow.sql', '8824728b7005d024893e1fa1a274a78a93b303c3f81549ee437de91a4c69df57')
ON CONFLICT (filename) DO UPDATE
  SET checksum = excluded.checksum, applied_at = now(), applied_by = current_user;
-- ─── ledger:stamp:end ────────────────────────────────────────────────
COMMIT;
RESET ROLE;
NOTIFY pgrst, 'reload schema';
