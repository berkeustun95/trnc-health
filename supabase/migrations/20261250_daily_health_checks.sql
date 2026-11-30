-- ═══════════════════════════════════════════════════════════════════════════
-- 20261250 — daily-health: the "Data jobs" admin push names WHAT failed (PR A, migration half)
-- ═══════════════════════════════════════════════════════════════════════════
--
-- WHAT IT DOES, IN PLAIN ENGLISH
-- daily-health already works out WHY it is red (codes such as "duyurular_many_down", scripts/lib/health-verdict.mjs).
-- Until now the admin push only said "daily-health: failed". This file lets the job hand its codes to the database with its
-- run record, and lets the watchdog print them: "daily-health: failed · outside: Duyurular: 7 sites down, since 29.11 · ADA:
-- Eatery: partner site read broken". RED / GREEN IS NOT TOUCHED: a job is still failed exactly when its run row says failed,
-- data_jobs_overview() is not changed, and a run that arrives with a missing, empty or broken code list is still recorded
-- as failed (the list is dropped or replaced by a marker; the heartbeat row is never lost).
--
--   data_job_runs.checks                 new jsonb column: the code list of a FAILED run (NULL otherwise). A CHECK accepts only a
--                                        list that data_job_checks_valid() accepts, and only on outcome = 'failed'.
--   data_job_check_spec()                the closed vocabulary (check keys, codes, the kinds / n / at / old flags each code allows)
--                                        as ONE jsonb literal between the markers health-codes:begin / health-codes:end. It is
--                                        GENERATED from scripts/lib/health-verdict.mjs; scripts/check-health-codes-sql.mjs (pre-push)
--                                        fails when the two drift apart.
--   data_job_checks_valid(jsonb)         mirrors validateItem() in health-verdict.mjs, plus the list limits (1..50 objects, only the
--                                        known keys, `check` required, real calendar dates). Returns false for ANY input, never raises.
--   data_job_check_labels                code -> label (verbatim JS label, {n} / {at} placeholders kept). The words the push shows.
--   data_job_alert_state.last_checks     the code set the watchdog last announced (sorted code:kind pairs), for the "changed" line.
--   data_job_checks_text(jsonb, now, max) renders the list as the push text: outside items first, then ADA, each group word once,
--                                        items joined by " · ", never longer than max characters (ends " · …+N" when cut).
--   record_data_job_run(..., p_checks)   same function with one more LAST argument p_checks jsonb DEFAULT NULL. The old six-argument
--                                        function is dropped first (an overload would make PostgREST calls ambiguous). Callers send
--                                        named arguments, so both existing callers still bind. Checks are stored only for a failed run
--                                        and only when valid; an invalid list becomes the marker [{"check":"setup","code":"unlisted_check",
--                                        "kind":"ada"}]; NULL / JSON null / [] store NULL.
--   data_jobs_watchdog(timestamptz)      the 20261218 body, VERBATIM, with these edits only: for a job whose state is 'failed' and whose
--                                        last run failed it reads that run's checks; with checks the lines become
--                                        "<key>: failed · <text>", "<key>: still failed · <text>" and a new "<key>: changed · <text>"
--                                        (still red, but the code set differs from the one last announced); the text is cut so the
--                                        whole line fits the 300-character cap. WITHOUT checks every line is byte-identical to today.
--                                        last_checks is kept while the job needs attention and cleared on recovery.
--
-- WHO CAN READ / WRITE WHAT
--   data_job_check_labels: RLS ON, ZERO policies, every privilege revoked from PUBLIC, anon, authenticated AND service_role: only the
--     owner (postgres) and the functions that run as the owner touch it. It holds fixed words, no user data.
--   data_job_runs / data_jobs_alert_state: unchanged posture (RLS on, zero policies; service_role writes data_job_runs only). The new
--     columns hold codes, kinds, counts of SOURCES and dates, never user totals, ids, names or matched text.
--   data_job_check_spec(), data_job_checks_valid(jsonb): EXECUTE for service_role (a table CHECK runs its functions with the privileges
--     of the INSERTING role, and service_role inserts through record_data_job_run); revoked from PUBLIC, anon, authenticated.
--     Both are pure (no table read) and expose nothing but the fixed vocabulary.
--   data_job_checks_text(): EXECUTE for the OWNER ONLY (revoked from PUBLIC, anon, authenticated, service_role). INVOKER; the watchdog
--     calls it as the owner.
--   record_data_job_run(): EXECUTE for service_role ONLY (as before), INVOKER, search_path public.
--   data_jobs_watchdog(): unchanged posture: SECURITY DEFINER, search_path public, EXECUTE for the owner only, tells admins only
--     (profiles.role = 'admin', type 'admin_alert'). Customers, providers and guests are never notified.
--   1066_notification_type: data_jobs_watchdog already is one of the notification writers; this file replaces its body and adds NO
--     writer, so the writer count in verify_schema.sql stays as it is.
--
-- Public logs: no user totals and no ids are printed or stored; job names and codes are fine.
-- Apply: supabase-migrate. ADD COLUMN, so it ends with NOTIFY pgrst after COMMIT.
-- ═══════════════════════════════════════════════════════════════════════════

SET ROLE postgres;

BEGIN;

SET LOCAL lock_timeout = '5s';

-- ─── 0. Pre-flight ──────────────────────────────────────────────────────────
DO $$
BEGIN
  IF to_regclass('public.data_job_runs') IS NULL OR to_regclass('public.data_jobs_alert_state') IS NULL THEN
    RAISE EXCEPTION 'REFUSING: 20261205 / 20261211 (data_job_runs, data_jobs_alert_state) are not applied. Nothing applied.';
  END IF;
  IF to_regprocedure('public.data_jobs_watchdog(timestamptz)') IS NULL THEN
    RAISE EXCEPTION 'REFUSING: 20261211 (data_jobs_watchdog) is not applied. Nothing applied.';
  END IF;
  IF to_regprocedure('public.record_data_job_run(text,text,text,text,text,timestamptz)') IS NULL
     AND to_regprocedure('public.record_data_job_run(text,text,text,text,text,timestamptz,jsonb)') IS NULL THEN
    RAISE EXCEPTION 'REFUSING: record_data_job_run does not exist (20261205 is not applied). Nothing applied.';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.data_jobs WHERE key = 'daily-health') THEN
    RAISE EXCEPTION 'REFUSING: the daily-health registry row is missing. Nothing applied.';
  END IF;
END $$;

-- ─── 1. The closed vocabulary (generated from scripts/lib/health-verdict.mjs) ─
CREATE OR REPLACE FUNCTION public.data_job_check_spec()
 RETURNS jsonb
 LANGUAGE sql
 IMMUTABLE
 SET search_path TO 'public'
AS $function$
  SELECT
  -- health-codes:begin
  '{"checks": ["hotels","novest_health","novest_photos","novest_text","duty_push","duty_send_once","notify","cars_health","cars_photo_meta","duyurular_health","duyurular_staleness","eatery_menu","eatery_partner_ids","feeds_freshness","watchdog","setup"],
   "codes": {
    "hotels_list_old": {"kinds":["ada"],"n":false,"at":false,"old":false},
    "novest_sync_stale": {"kinds":["ada"],"n":false,"at":false,"old":false},
    "novest_photos_missing": {"kinds":["ada"],"n":false,"at":false,"old":false},
    "novest_photo_policy": {"kinds":["ada"],"n":false,"at":false,"old":false},
    "novest_contact_text": {"kinds":["ada"],"n":false,"at":false,"old":false},
    "duty_push_stale": {"kinds":["ada"],"n":false,"at":false,"old":false},
    "duty_send_once": {"kinds":["ada"],"n":false,"at":false,"old":true},
    "notify_below": {"kinds":["ada"],"n":false,"at":false,"old":true},
    "cars_queue_old": {"kinds":["ada"],"n":false,"at":false,"old":false},
    "cars_expiry_cron": {"kinds":["ada"],"n":false,"at":false,"old":false},
    "cars_cleanup_late": {"kinds":["ada"],"n":false,"at":false,"old":false},
    "cars_photo_meta": {"kinds":["ada"],"n":false,"at":false,"old":false},
    "duyurular_fetch_gap": {"kinds":["ada"],"n":false,"at":false,"old":false},
    "duyurular_many_down": {"kinds":["outside","ada"],"n":true,"at":false,"old":false},
    "duyurular_cert": {"kinds":["outside"],"n":false,"at":false,"old":false},
    "duyurular_no_new": {"kinds":["ada"],"n":false,"at":true,"old":false},
    "duyurular_no_new_fetch_ok": {"kinds":["ada"],"n":false,"at":true,"old":false},
    "duyurular_banner": {"kinds":["ada"],"n":false,"at":false,"old":false},
    "duyurular_fetch_red": {"kinds":["ada"],"n":false,"at":false,"old":false},
    "duyurular_fetch_red_streak": {"kinds":["ada"],"n":false,"at":false,"old":true},
    "duyurular_runs_unreadable": {"kinds":["outside","ada"],"n":false,"at":false,"old":false},
    "duy_visible_low": {"kinds":["ada"],"n":false,"at":false,"old":false},
    "duy_newest_old": {"kinds":["ada"],"n":false,"at":false,"old":false},
    "duy_anon_mismatch": {"kinds":["ada"],"n":false,"at":false,"old":false},
    "eatery_menu_old": {"kinds":["ada"],"n":false,"at":false,"old":false},
    "eatery_site_down": {"kinds":["outside"],"n":false,"at":false,"old":false},
    "eatery_site_read": {"kinds":["ada"],"n":false,"at":false,"old":false},
    "eatery_id_gone": {"kinds":["ada"],"n":false,"at":false,"old":false},
    "eatery_no_id": {"kinds":["ada"],"n":false,"at":false,"old":false},
    "eatery_no_reader": {"kinds":["ada"],"n":false,"at":false,"old":false},
    "eatery_db_read": {"kinds":["ada"],"n":false,"at":false,"old":false},
    "feed_stale_gise": {"kinds":["ada"],"n":false,"at":false,"old":false},
    "feed_stale_duyurular": {"kinds":["ada"],"n":false,"at":false,"old":false},
    "feed_stale_novest": {"kinds":["ada"],"n":false,"at":false,"old":false},
    "feed_stale_daily_health": {"kinds":["ada"],"n":false,"at":false,"old":false},
    "feed_unreadable": {"kinds":["outside","ada"],"n":false,"at":false,"old":false},
    "watchdog_late": {"kinds":["ada"],"n":false,"at":false,"old":false},
    "health_setup_failed": {"kinds":["ada"],"n":false,"at":false,"old":false},
    "unlisted_check": {"kinds":["ada"],"n":false,"at":false,"old":false},
    "hotels_could_not_run": {"kinds":["ada"],"n":false,"at":false,"old":false},
    "novest_health_could_not_run": {"kinds":["ada"],"n":false,"at":false,"old":false},
    "novest_photos_could_not_run": {"kinds":["ada"],"n":false,"at":false,"old":false},
    "novest_text_could_not_run": {"kinds":["ada"],"n":false,"at":false,"old":false},
    "duty_push_could_not_run": {"kinds":["ada"],"n":false,"at":false,"old":false},
    "duty_send_once_could_not_run": {"kinds":["ada"],"n":false,"at":false,"old":false},
    "notify_could_not_run": {"kinds":["ada"],"n":false,"at":false,"old":false},
    "cars_health_could_not_run": {"kinds":["ada"],"n":false,"at":false,"old":false},
    "cars_photo_meta_could_not_run": {"kinds":["ada"],"n":false,"at":false,"old":false},
    "duyurular_health_could_not_run": {"kinds":["ada"],"n":false,"at":false,"old":false},
    "duyurular_staleness_could_not_run": {"kinds":["ada"],"n":false,"at":false,"old":false},
    "eatery_menu_could_not_run": {"kinds":["ada"],"n":false,"at":false,"old":false},
    "eatery_partner_ids_could_not_run": {"kinds":["ada"],"n":false,"at":false,"old":false},
    "feeds_freshness_could_not_run": {"kinds":["ada"],"n":false,"at":false,"old":false},
    "watchdog_could_not_run": {"kinds":["ada"],"n":false,"at":false,"old":false}
   }}'::jsonb
  -- health-codes:end
$function$;

-- ─── 2. The validator: false for anything that is not a good list, never an error ─
CREATE OR REPLACE FUNCTION public.data_job_checks_valid(p jsonb)
 RETURNS boolean
 LANGUAGE plpgsql
 IMMUTABLE
 SET search_path TO 'public'
AS $function$
DECLARE
  v_spec jsonb := public.data_job_check_spec();
  e      jsonb;
  v_c    jsonb;
  v_k    text;
  v_s    text;
  v_y    int;
  v_m    int;
  v_d    int;
  v_max  int;
  v_num  numeric;
BEGIN
  IF p IS NULL OR jsonb_typeof(p) IS DISTINCT FROM 'array' THEN RETURN false; END IF;
  IF jsonb_array_length(p) < 1 OR jsonb_array_length(p) > 50 THEN RETURN false; END IF;
  FOR e IN SELECT x FROM jsonb_array_elements(p) x LOOP
    IF jsonb_typeof(e) IS DISTINCT FROM 'object' THEN RETURN false; END IF;
    IF EXISTS (SELECT 1 FROM jsonb_object_keys(e) k
                WHERE k NOT IN ('check', 'code', 'kind', 'n', 'at', 'since', 'old_from', 'clears_on')) THEN RETURN false; END IF;
    -- check: required, a known key (or 'setup')
    IF NOT jsonb_exists(e, 'check') OR jsonb_typeof(e->'check') IS DISTINCT FROM 'string'
       OR NOT jsonb_exists(v_spec->'checks', e->>'check') THEN RETURN false; END IF;
    -- code: a known code; kind: one that code allows
    IF jsonb_typeof(e->'code') IS DISTINCT FROM 'string' THEN RETURN false; END IF;
    v_c := v_spec->'codes'->(e->>'code');
    IF v_c IS NULL OR jsonb_typeof(v_c) IS DISTINCT FROM 'object' THEN RETURN false; END IF;
    IF jsonb_typeof(e->'kind') IS DISTINCT FROM 'string' OR NOT jsonb_exists(v_c->'kinds', e->>'kind') THEN RETURN false; END IF;
    -- n: an integer 1..999, only on codes that carry one (and then required)
    IF (v_c->>'n')::boolean THEN
      IF jsonb_typeof(e->'n') IS DISTINCT FROM 'number' THEN RETURN false; END IF;
      v_num := (e->>'n')::numeric;
      IF v_num <> trunc(v_num) OR v_num < 1 OR v_num > 999 THEN RETURN false; END IF;
    ELSIF jsonb_exists(e, 'n') THEN RETURN false;
    END IF;
    -- at: optional, only where the label has {at}
    IF NOT (v_c->>'at')::boolean AND jsonb_exists(e, 'at') THEN RETURN false; END IF;
    -- since: required for outside, forbidden otherwise
    IF e->>'kind' = 'outside' THEN
      IF NOT jsonb_exists(e, 'since') THEN RETURN false; END IF;
    ELSIF jsonb_exists(e, 'since') THEN RETURN false;
    END IF;
    -- old_from + clears_on: only where allowed, both or neither
    IF (v_c->>'old')::boolean THEN
      IF jsonb_exists(e, 'old_from') IS DISTINCT FROM jsonb_exists(e, 'clears_on') THEN RETURN false; END IF;
    ELSIF jsonb_exists(e, 'old_from') OR jsonb_exists(e, 'clears_on') THEN RETURN false;
    END IF;
    -- every date key present: a string YYYY-MM-DD that is a real calendar date (regex + arithmetic, no cast, so no DateStyle)
    FOREACH v_k IN ARRAY ARRAY['at', 'since', 'old_from', 'clears_on'] LOOP
      IF jsonb_exists(e, v_k) THEN
        IF jsonb_typeof(e->v_k) IS DISTINCT FROM 'string' THEN RETURN false; END IF;
        v_s := e->>v_k;
        IF v_k = 'clears_on' AND v_s = 'by_hand' THEN CONTINUE; END IF;
        IF v_s !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$' THEN RETURN false; END IF;
        v_y := substr(v_s, 1, 4)::int;
        v_m := substr(v_s, 6, 2)::int;
        v_d := substr(v_s, 9, 2)::int;
        IF v_y < 1 OR v_m < 1 OR v_m > 12 OR v_d < 1 THEN RETURN false; END IF;
        v_max := CASE v_m WHEN 2 THEN 28 + (CASE WHEN (v_y % 4 = 0 AND v_y % 100 <> 0) OR v_y % 400 = 0 THEN 1 ELSE 0 END)
                          WHEN 4 THEN 30 WHEN 6 THEN 30 WHEN 9 THEN 30 WHEN 11 THEN 30 ELSE 31 END;
        IF v_d > v_max THEN RETURN false; END IF;
      END IF;
    END LOOP;
  END LOOP;
  RETURN true;
EXCEPTION WHEN OTHERS THEN
  RETURN false;
END;
$function$;

-- A CHECK constraint calls its functions with the privileges of the INSERTING role. service_role inserts through
-- record_data_job_run (INVOKER), so it needs EXECUTE on both; nobody else does.
REVOKE ALL ON FUNCTION public.data_job_check_spec() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.data_job_checks_valid(jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.data_job_check_spec() TO service_role;
GRANT EXECUTE ON FUNCTION public.data_job_checks_valid(jsonb) TO service_role;

-- ─── 3. data_job_runs.checks ────────────────────────────────────────────────
ALTER TABLE public.data_job_runs ADD COLUMN IF NOT EXISTS checks jsonb;
ALTER TABLE public.data_job_runs DROP CONSTRAINT IF EXISTS data_job_runs_checks_check;
ALTER TABLE public.data_job_runs ADD CONSTRAINT data_job_runs_checks_check
  CHECK (checks IS NULL OR (outcome = 'failed' AND public.data_job_checks_valid(checks)));
COMMENT ON COLUMN public.data_job_runs.checks IS
  'The named reasons of a FAILED run: a JSON list of {check, code, kind, n?, at?, since?, old_from?, clears_on?} from the closed vocabulary data_job_check_spec(). Codes, kinds, source counts and dates only. NULL for any other outcome. 20261250.';

-- ─── 4. data_job_check_labels: the words the push shows ─────────────────────
CREATE TABLE IF NOT EXISTS public.data_job_check_labels (
  code  text NOT NULL,
  label text NOT NULL,
  CONSTRAINT data_job_check_labels_pkey PRIMARY KEY (code),
  CONSTRAINT data_job_check_labels_code_check CHECK (jsonb_exists(public.data_job_check_spec()->'codes', code)),
  CONSTRAINT data_job_check_labels_label_check CHECK (char_length(label) BETWEEN 1 AND 40 AND label !~ '[\r\n]')
);
COMMENT ON TABLE public.data_job_check_labels IS
  'code -> label for data_job_checks_text(), verbatim from scripts/lib/health-verdict.mjs ({n} / {at} placeholders kept). RLS on, zero policies, no grants: only the owner and the functions it owns touch it. 20261250.';
ALTER TABLE public.data_job_check_labels ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.data_job_check_labels FROM PUBLIC, anon, authenticated, service_role;

INSERT INTO public.data_job_check_labels (code, label) VALUES
  ('hotels_list_old', 'Hotels: KITOB list over 1 year old'),
  ('novest_sync_stale', 'Novest: sync stale'),
  ('novest_photos_missing', 'Novest: >10% listings photo-less'),
  ('novest_photo_policy', 'Novest: photo-hide policy off'),
  ('novest_contact_text', 'Novest: contact data in text'),
  ('duty_push_stale', 'Duty push: none sent in 36 h'),
  ('duty_send_once', 'Duty push: re-sent/failed batch'),
  ('notify_below', 'Admin/provider alerts below 95%'),
  ('cars_queue_old', 'Cars: approval >48 h'),
  ('cars_expiry_cron', 'Cars: expiry cron not running'),
  ('cars_cleanup_late', 'Cars: photo cleanup late'),
  ('cars_photo_meta', 'Cars: photo carries GPS/Exif'),
  ('duyurular_fetch_gap', 'Duyurular: no fetch in 2 h'),
  ('duyurular_many_down', 'Duyurular: {n} sites down'),
  ('duyurular_cert', 'Duyurular: site certificate changed'),
  ('duyurular_no_new', 'Duyurular: no new item since {at}'),
  ('duyurular_no_new_fetch_ok', 'Duyurular: none new since {at}, fetch ok'),
  ('duyurular_banner', 'Duyurular: banner unreadable'),
  ('duyurular_fetch_red', 'Duyurular: fetch run red'),
  ('duyurular_fetch_red_streak', 'Duyurular: 2 fetch runs red'),
  ('duyurular_runs_unreadable', 'Duyurular: GitHub runs unreadable'),
  ('duy_visible_low', 'Duyurular: few visible'),
  ('duy_newest_old', 'Duyurular: newest >7 days'),
  ('duy_anon_mismatch', 'Duyurular: app count mismatch'),
  ('eatery_menu_old', 'Eatery: menu check overdue'),
  ('eatery_site_down', 'Eatery: partner site unreadable'),
  ('eatery_site_read', 'Eatery: partner site read broken'),
  ('eatery_id_gone', 'Eatery: cart id gone'),
  ('eatery_no_id', 'Eatery: item has no id'),
  ('eatery_no_reader', 'Eatery: no site reader'),
  ('eatery_db_read', 'Eatery: menu read failed'),
  ('feed_stale_gise', 'Gişe Kıbrıs: no sync 48 h'),
  ('feed_stale_duyurular', 'Duyurular: no sync 48 h'),
  ('feed_stale_novest', 'Novest photos: no sync 48 h'),
  ('feed_stale_daily_health', 'Daily-health: no run 48 h'),
  ('feed_unreadable', 'Feeds: GitHub API unreadable'),
  ('watchdog_late', 'Watchdog silent 3 h+'),
  ('health_setup_failed', 'Health job setup failed'),
  ('unlisted_check', 'Unlisted check'),
  ('hotels_could_not_run', 'Hotels: check could not run'),
  ('novest_health_could_not_run', 'Novest sync: check could not run'),
  ('novest_photos_could_not_run', 'Novest photos: check could not run'),
  ('novest_text_could_not_run', 'Novest text: check could not run'),
  ('duty_push_could_not_run', 'Duty push: check could not run'),
  ('duty_send_once_could_not_run', 'Duty send-once: check could not run'),
  ('notify_could_not_run', 'Notify: check could not run'),
  ('cars_health_could_not_run', 'Cars: check could not run'),
  ('cars_photo_meta_could_not_run', 'Cars photos: check could not run'),
  ('duyurular_health_could_not_run', 'Duyurular: check could not run'),
  ('duyurular_staleness_could_not_run', 'Duyurular content: check could not run'),
  ('eatery_menu_could_not_run', 'Eatery menu: check could not run'),
  ('eatery_partner_ids_could_not_run', 'Eatery ids: check could not run'),
  ('feeds_freshness_could_not_run', 'Feeds: check could not run'),
  ('watchdog_could_not_run', 'Watchdog: check could not run')
ON CONFLICT (code) DO UPDATE SET label = excluded.label;

DO $$
DECLARE
  v_missing text;
  v_extra   text;
BEGIN
  SELECT string_agg(k, ', ' ORDER BY k) INTO v_missing
    FROM jsonb_object_keys(public.data_job_check_spec()->'codes') k
   WHERE NOT EXISTS (SELECT 1 FROM public.data_job_check_labels l WHERE l.code = k);
  SELECT string_agg(l.code, ', ' ORDER BY l.code) INTO v_extra
    FROM public.data_job_check_labels l
   WHERE NOT jsonb_exists(public.data_job_check_spec()->'codes', l.code);
  IF v_missing IS NOT NULL OR v_extra IS NOT NULL THEN
    RAISE EXCEPTION 'labels and spec disagree. codes without a label: %; labels without a code: %', coalesce(v_missing, '(none)'), coalesce(v_extra, '(none)');
  END IF;
  RAISE NOTICE 'labels = spec codes (both directions, none missing, none extra)';
END $$;

-- ─── 5. What the watchdog last announced ────────────────────────────────────
ALTER TABLE public.data_jobs_alert_state ADD COLUMN IF NOT EXISTS last_checks text;
COMMENT ON COLUMN public.data_jobs_alert_state.last_checks IS
  'The sorted code:kind pairs the watchdog last announced for this job while it needs attention (NULL = none / recovered). 20261250.';

-- ─── 6. The renderer ────────────────────────────────────────────────────────
CREATE OR REPLACE FUNCTION public.data_job_checks_text(p_checks jsonb, p_now timestamptz, p_max int DEFAULT NULL)
 RETURNS text
 LANGUAGE plpgsql
 STABLE
 SET search_path TO 'public'
AS $function$
DECLARE
  g        int;
  it       jsonb;
  v_label  text;
  v_t      text;
  v_s      text;
  v_d      int;
  v_today  date;
  v_seen   text[];
  v_pieces text[] := ARRAY[]::text[];
  v_total  int;
  v_full   text;
  v_cand   text;
  k        int;
BEGIN
  IF p_checks IS NULL OR jsonb_typeof(p_checks) IS DISTINCT FROM 'array' OR jsonb_array_length(p_checks) = 0 THEN
    RETURN NULL;
  END IF;
  v_today := (p_now AT TIME ZONE 'UTC')::date;
  FOR g IN 0 .. 1 LOOP
    v_seen := ARRAY[]::text[];
    FOR it IN SELECT a.x FROM jsonb_array_elements(p_checks) WITH ORDINALITY AS a(x, o)
               WHERE jsonb_typeof(a.x) = 'object' AND ((a.x->>'kind' = 'outside') = (g = 0)) ORDER BY a.o LOOP
      v_label := coalesce((SELECT l.label FROM public.data_job_check_labels l WHERE l.code = it->>'code'), 'Unlisted check');
      IF jsonb_typeof(it->'at') = 'string' THEN
        v_s := it->>'at';
        v_label := replace(v_label, '{at}', substr(v_s, 9, 2) || '.' || substr(v_s, 6, 2));
      ELSE
        v_label := replace(v_label, ' since {at}', '');
      END IF;
      v_label := replace(v_label, '{n}', coalesce(it->>'n', ''));
      IF g = 0 THEN
        v_s := it->>'since';
        v_d := v_today - make_date(substr(v_s, 1, 4)::int, substr(v_s, 6, 2)::int, substr(v_s, 9, 2)::int);
        IF v_d >= 3 THEN
          v_t := v_label || ', ' || v_d || ' days, needs action';
        ELSE
          v_t := v_label || ', since ' || substr(v_s, 9, 2) || '.' || substr(v_s, 6, 2);
        END IF;
      ELSIF jsonb_exists(it, 'old_from') THEN
        v_t := v_label || ', old event ' || substr(it->>'old_from', 9, 2) || '.' || substr(it->>'old_from', 6, 2) || ', '
               || CASE WHEN it->>'clears_on' = 'by_hand' THEN 'clears by hand'
                       ELSE 'clears ' || substr(it->>'clears_on', 9, 2) || '.' || substr(it->>'clears_on', 6, 2) END;
      ELSE
        v_t := v_label;
      END IF;
      IF v_t = ANY (v_seen) THEN CONTINUE; END IF;
      v_pieces := v_pieces || (CASE WHEN cardinality(v_seen) = 0 THEN CASE WHEN g = 0 THEN 'outside: ' ELSE 'ADA: ' END ELSE '' END || v_t);
      v_seen := v_seen || v_t;
    END LOOP;
  END LOOP;
  v_total := cardinality(v_pieces);
  IF v_total = 0 THEN RETURN NULL; END IF;
  v_full := array_to_string(v_pieces, ' · ');
  IF p_max IS NULL OR char_length(v_full) <= p_max THEN RETURN v_full; END IF;
  FOR k IN REVERSE v_total - 1 .. 0 LOOP
    v_cand := CASE WHEN k = 0 THEN '…+' || v_total
                   ELSE array_to_string(v_pieces[1:k], ' · ') || ' · …+' || (v_total - k) END;
    IF char_length(v_cand) <= p_max THEN RETURN v_cand; END IF;
  END LOOP;
  RETURN nullif(left('…+' || v_total, greatest(p_max, 0)), '');
EXCEPTION WHEN OTHERS THEN
  RETURN NULL;
END;
$function$;

REVOKE ALL ON FUNCTION public.data_job_checks_text(jsonb, timestamptz, int) FROM PUBLIC, anon, authenticated, service_role;

-- ─── 7. record_data_job_run with checks (the old six-argument function goes: no overload) ─
DROP FUNCTION IF EXISTS public.record_data_job_run(text, text, text, text, text, timestamptz);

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
  IF p_outcome IS NULL OR p_outcome NOT IN ('ok', 'failed', 'skipped_paused') THEN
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

REVOKE ALL ON FUNCTION public.record_data_job_run(text, text, text, text, text, timestamptz, jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.record_data_job_run(text, text, text, text, text, timestamptz, jsonb) TO service_role;

-- ─── 8. The watchdog: the 20261218 body with the checks edits only ──────────
CREATE OR REPLACE FUNCTION public.data_jobs_watchdog(p_now timestamptz DEFAULT now())
 RETURNS integer
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_ov       jsonb;
  e          jsonb;
  s          public.data_jobs_alert_state;
  v_key      text;
  v_state    text;
  v_word     text;
  v_att      boolean;
  v_paused   boolean;
  v_note     text;
  v_pat      timestamptz;
  v_last_att boolean;
  v_last_pau boolean;
  v_alerted  timestamptz;
  v_rem      timestamptz;
  v_known    boolean;
  v_checks   jsonb;
  v_text     text;
  v_line     text;
  v_sig      text;
  v_lastchk  text;
  v_newchk   text;
  v_slot     boolean;
  v_lines    text[] := ARRAY[]::text[];
  v_fpos     int[] := ARRAY[]::int[];
  v_fchk     jsonb[] := ARRAY[]::jsonb[];
  v_room     int;
  v_j        int;
  v_changes  jsonb := '[]'::jsonb;
  v_has_admin boolean;
  r          record;
  ttl        text := 'Data jobs';
  bdy        text := '';
  v_i        int;
  v_total    int;
  req        bigint;
  n          integer := 0;
BEGIN
  PERFORM pg_advisory_xact_lock(hashtext('data_jobs_watchdog'));
  v_ov := public.data_jobs_overview(p_now);
  v_slot := extract(isodow FROM (p_now AT TIME ZONE 'Asia/Famagusta')) = 1
        AND extract(hour FROM (p_now AT TIME ZONE 'Asia/Famagusta')) = 9
        AND extract(minute FROM (p_now AT TIME ZONE 'Asia/Famagusta')) < 30;

  FOR e IN SELECT x FROM jsonb_array_elements(v_ov) x LOOP
    v_key    := e->>'key';
    v_state  := e->>'state';
    v_att    := (e->>'attention')::boolean;
    v_paused := (e->>'paused')::boolean;
    v_note   := e->>'paused_note';
    v_pat    := (e->>'paused_at')::timestamptz;
    v_word   := CASE v_state WHEN 'failed' THEN 'failed' WHEN 'stale' THEN 'stale' WHEN 'inactive' THEN 'off' ELSE v_state END;
    SELECT * INTO s FROM public.data_jobs_alert_state WHERE job_key = v_key;
    v_known    := FOUND;
    v_last_att := CASE WHEN v_known THEN s.last_attention ELSE false END;
    v_last_pau := CASE WHEN v_known THEN s.last_paused ELSE false END;
    v_alerted  := CASE WHEN v_known THEN s.alerted_at END;
    v_rem      := CASE WHEN v_known THEN s.reminded_at END;
    v_lastchk  := CASE WHEN v_known THEN s.last_checks END;

    -- the named reasons of the run that made the job red (only a failed job whose last real run failed carries them)
    v_checks := NULL;
    v_sig    := NULL;
    IF v_att AND v_state = 'failed' AND e->'last_run'->>'outcome' = 'failed' THEN
      SELECT j.checks INTO v_checks FROM public.data_job_runs j
       WHERE j.job_key = v_key AND j.started_at = (e->'last_run'->>'started_at')::timestamptz AND j.outcome = 'failed'
       ORDER BY j.id DESC LIMIT 1;
      IF v_checks IS NOT NULL THEN
        SELECT string_agg(DISTINCT q.p, ',' ORDER BY q.p) INTO v_sig
          FROM (SELECT ((x->>'code') || ':' || (x->>'kind')) COLLATE "C" AS p
                  FROM jsonb_array_elements(v_checks) x
                 WHERE jsonb_typeof(x) = 'object') q;
      END IF;
    END IF;
    v_newchk := CASE WHEN v_att THEN coalesce(v_sig, v_lastchk) ELSE NULL END;
    v_line := NULL;

    IF v_att AND NOT v_last_att THEN
      v_line := (v_key || ': ' || v_word);
      v_alerted := p_now;
    ELSIF v_att AND v_last_att AND v_sig IS NOT NULL AND v_lastchk IS NOT NULL AND v_sig IS DISTINCT FROM v_lastchk THEN
      v_line := (v_key || ': changed');
      v_alerted := p_now;
    ELSIF v_att AND v_last_att AND (v_alerted IS NULL OR v_alerted < p_now - interval '24 hours') THEN
      v_line := (v_key || ': still ' || v_word);
      v_alerted := p_now;
    ELSIF NOT v_att AND v_last_att THEN
      IF NOT v_paused THEN
        v_line := (v_key || ': recovered');
      END IF;
      v_alerted := NULL;
    END IF;

    IF v_line IS NOT NULL THEN
      v_lines := v_lines || v_line;
      IF v_att AND v_checks IS NOT NULL THEN
        v_fpos := v_fpos || cardinality(v_lines);
        v_fchk := v_fchk || v_checks;
      END IF;
    END IF;

    IF v_paused IS DISTINCT FROM v_last_pau THEN
      IF v_paused THEN
        v_lines := v_lines || (v_key || ': paused (' || left(coalesce(v_note, ''), 60) || CASE WHEN char_length(coalesce(v_note, '')) > 60 THEN '…' ELSE '' END || ')');
      ELSE
        v_lines := v_lines || (v_key || ': resumed');
        v_rem := NULL;
      END IF;
    ELSIF v_slot AND v_paused AND (v_rem IS NULL OR v_rem < p_now - interval '6 days') THEN
      v_lines := v_lines || (v_key || ': still paused (' || coalesce(to_char(v_pat AT TIME ZONE 'Asia/Famagusta', 'DD.MM'), '?') || ', '
                             || left(coalesce(v_note, ''), 60) || CASE WHEN char_length(coalesce(v_note, '')) > 60 THEN '…' ELSE '' END || ')');
      v_rem := p_now;
    END IF;

    IF NOT v_known OR v_att IS DISTINCT FROM v_last_att OR v_paused IS DISTINCT FROM v_last_pau
       OR v_newchk IS DISTINCT FROM v_lastchk
       OR v_alerted IS DISTINCT FROM (CASE WHEN v_known THEN s.alerted_at END) OR v_rem IS DISTINCT FROM (CASE WHEN v_known THEN s.reminded_at END) THEN
      v_changes := v_changes || jsonb_build_array(jsonb_build_object('k', v_key, 'a', v_att, 'p', v_paused, 'al', v_alerted, 'rm', v_rem, 'lc', v_newchk));
    END IF;
  END LOOP;

  IF cardinality(v_lines) > 0 THEN
    SELECT EXISTS (SELECT 1 FROM profiles WHERE role = 'admin') INTO v_has_admin;
    IF NOT v_has_admin THEN
      RETURN 0;
    END IF;
  END IF;

  IF jsonb_array_length(v_changes) > 0 THEN
    INSERT INTO public.data_jobs_alert_state (job_key, last_attention, last_paused, alerted_at, reminded_at, last_checks)
    SELECT c.k, c.a, c.p, c.al, c.rm, c.lc
      FROM jsonb_to_recordset(v_changes) AS c(k text, a boolean, p boolean, al timestamptz, rm timestamptz, lc text)
    ON CONFLICT (job_key) DO UPDATE
      SET last_attention = excluded.last_attention, last_paused = excluded.last_paused,
          alerted_at = excluded.alerted_at, reminded_at = excluded.reminded_at, last_checks = excluded.last_checks;
  END IF;

  IF cardinality(v_lines) = 0 THEN
    RETURN 0;
  END IF;

  v_total := cardinality(v_lines);
  v_room := 300 - (cardinality(v_lines) - 1);
  FOR v_i IN 1 .. v_total LOOP
    v_room := v_room - char_length(v_lines[v_i]);
  END LOOP;
  FOR v_j IN 1 .. cardinality(v_fpos) LOOP
    EXIT WHEN v_room - 3 < 1;
    v_text := public.data_job_checks_text(v_fchk[v_j], p_now, v_room - 3);
    IF v_text IS NOT NULL THEN
      v_lines[v_fpos[v_j]] := v_lines[v_fpos[v_j]] || ' · ' || v_text;
      v_room := v_room - 3 - char_length(v_text);
    END IF;
  END LOOP;
  FOR v_i IN 1 .. v_total LOOP
    IF v_i > 1 AND char_length(bdy) + 1 + char_length(v_lines[v_i]) > 300 THEN
      bdy := bdy || E'\n…+' || (v_total - v_i + 1);
      EXIT;
    END IF;
    bdy := bdy || CASE WHEN v_i > 1 THEN E'\n' ELSE '' END || v_lines[v_i];
  END LOOP;

  FOR r IN SELECT id, push_token FROM profiles WHERE role = 'admin' LOOP
    INSERT INTO notifications (user_id, title, body, type) VALUES (r.id, ttl, bdy, 'admin_alert');
    req := NULL;
    IF r.push_token IS NOT NULL THEN
      SELECT net.http_post(
        url     := 'https://exp.host/--/api/v2/push/send',
        body    := jsonb_build_object('to', r.push_token, 'title', ttl, 'body', bdy, 'sound', 'default',
                     'data', jsonb_build_object('screen', 'admin', 'tab', 'datajobs')),
        headers := jsonb_build_object('Content-Type', 'application/json')) INTO req;
    END IF;
    INSERT INTO push_log (user_id, kind, request_id) VALUES (r.id, 'data_jobs_alert', req);
    n := n + 1;
  END LOOP;
  RETURN n;
END;
$function$;

REVOKE ALL ON FUNCTION public.data_jobs_watchdog(timestamptz) FROM PUBLIC, anon, authenticated, service_role;

-- ─── 9. Assertions (inside the transaction; a failure rolls the file back) ──
DO $$
DECLARE
  v_t     text;
  v_oid   regclass;
  v_n     int;
  v_names text;
  v_role  text;
  v_priv  text;
  v_fn    text;
  r       record;
BEGIN
  -- tables: owner, RLS, the FULL policy set (count + print), no privilege where none is meant
  FOREACH v_t IN ARRAY ARRAY['data_job_check_labels', 'data_job_runs', 'data_jobs_alert_state'] LOOP
    v_oid := to_regclass('public.' || v_t);
    IF v_oid IS NULL THEN RAISE EXCEPTION '% is missing', v_t; END IF;
    IF (SELECT relowner::regrole::text FROM pg_class WHERE oid = v_oid) IS DISTINCT FROM 'postgres' THEN
      RAISE EXCEPTION '% is not owned by postgres (SET ROLE postgres missing?)', v_t;
    END IF;
    IF (SELECT relrowsecurity FROM pg_class WHERE oid = v_oid) IS DISTINCT FROM true THEN
      RAISE EXCEPTION 'RLS is not enabled on %', v_t;
    END IF;
    SELECT count(*), coalesce(string_agg(policyname || ':' || cmd, ', ' ORDER BY policyname), '(none)')
      INTO v_n, v_names FROM pg_policies WHERE schemaname = 'public' AND tablename = v_t;
    IF v_n IS DISTINCT FROM 0 THEN
      RAISE EXCEPTION '% must carry ZERO policies; found %: %', v_t, v_n, v_names;
    END IF;
    RAISE NOTICE '% policies: % (%)', v_t, v_n, v_names;
    FOREACH v_role IN ARRAY ARRAY['anon', 'authenticated'] LOOP
      FOREACH v_priv IN ARRAY ARRAY['SELECT', 'INSERT', 'UPDATE', 'DELETE', 'TRUNCATE', 'REFERENCES', 'TRIGGER'] LOOP
        IF has_table_privilege(v_role, v_oid, v_priv) THEN RAISE EXCEPTION '% holds % on %', v_role, v_priv, v_t; END IF;
      END LOOP;
    END LOOP;
  END LOOP;
  -- the two tables that keep service_role: positive control that the denial above is not a blanket revoke
  FOREACH v_priv IN ARRAY ARRAY['SELECT', 'INSERT', 'UPDATE', 'DELETE'] LOOP
    IF NOT has_table_privilege('service_role', 'public.data_job_runs', v_priv) THEN RAISE EXCEPTION 'service_role lost % on data_job_runs', v_priv; END IF;
  END LOOP;
  -- the alert state and the labels belong to the owner alone
  FOREACH v_t IN ARRAY ARRAY['data_job_check_labels', 'data_jobs_alert_state'] LOOP
    IF has_table_privilege('service_role', 'public.' || v_t, 'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER') THEN
      RAISE EXCEPTION 'service_role holds a privilege on %', v_t;
    END IF;
    IF EXISTS (SELECT 1 FROM pg_attribute a WHERE a.attrelid = to_regclass('public.' || v_t) AND a.attnum > 0 AND NOT a.attisdropped
                AND (has_column_privilege('anon', a.attrelid, a.attnum, 'SELECT,INSERT,UPDATE,REFERENCES')
                  OR has_column_privilege('authenticated', a.attrelid, a.attnum, 'SELECT,INSERT,UPDATE,REFERENCES')
                  OR has_column_privilege('service_role', a.attrelid, a.attnum, 'SELECT,INSERT,UPDATE,REFERENCES'))) THEN
      RAISE EXCEPTION 'a client role holds a column privilege on %', v_t;
    END IF;
    IF NOT has_table_privilege('postgres', 'public.' || v_t, 'SELECT,INSERT,UPDATE,DELETE') THEN RAISE EXCEPTION 'the owner cannot use %', v_t; END IF;
  END LOOP;
  FOREACH v_role IN ARRAY ARRAY['anon', 'authenticated'] LOOP
    IF EXISTS (SELECT 1 FROM pg_attribute a WHERE a.attrelid = 'public.data_job_runs'::regclass AND a.attnum > 0 AND NOT a.attisdropped
                AND (has_column_privilege(v_role, a.attrelid, a.attnum, 'SELECT,INSERT,UPDATE,REFERENCES'))) THEN
      RAISE EXCEPTION '% holds a column privilege on data_job_runs', v_role;
    END IF;
  END LOOP;

  -- the new columns exist with their types
  IF (SELECT format_type(a.atttypid, a.atttypmod) FROM pg_attribute a WHERE a.attrelid = 'public.data_job_runs'::regclass AND a.attname = 'checks' AND NOT a.attisdropped) IS DISTINCT FROM 'jsonb' THEN
    RAISE EXCEPTION 'data_job_runs.checks is missing or not jsonb';
  END IF;
  IF (SELECT format_type(a.atttypid, a.atttypmod) FROM pg_attribute a WHERE a.attrelid = 'public.data_jobs_alert_state'::regclass AND a.attname = 'last_checks' AND NOT a.attisdropped) IS DISTINCT FROM 'text' THEN
    RAISE EXCEPTION 'data_jobs_alert_state.last_checks is missing or not text';
  END IF;
  IF (SELECT pg_get_constraintdef(oid) FROM pg_constraint WHERE conrelid = 'public.data_job_runs'::regclass AND conname = 'data_job_runs_checks_check')
       NOT LIKE '%data_job_checks_valid(checks)%' THEN
    RAISE EXCEPTION 'data_job_runs_checks_check is missing or does not call the validator';
  END IF;

  -- functions: owner postgres; exactly one record_data_job_run (no overload); ACLs with positive controls
  FOREACH v_fn IN ARRAY ARRAY['public.data_job_check_spec()', 'public.data_job_checks_valid(jsonb)', 'public.data_job_checks_text(jsonb,timestamptz,integer)',
                             'public.record_data_job_run(text,text,text,text,text,timestamptz,jsonb)', 'public.data_jobs_watchdog(timestamptz)'] LOOP
    IF to_regprocedure(v_fn) IS NULL THEN RAISE EXCEPTION '% is missing', v_fn; END IF;
    IF (SELECT pg_get_userbyid(p.proowner) FROM pg_proc p WHERE p.oid = to_regprocedure(v_fn)) IS DISTINCT FROM 'postgres' THEN
      RAISE EXCEPTION '% is not owned by postgres', v_fn;
    END IF;
  END LOOP;
  SELECT count(*) INTO v_n FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace WHERE n.nspname = 'public' AND p.proname = 'record_data_job_run';
  IF v_n IS DISTINCT FROM 1 THEN RAISE EXCEPTION 'record_data_job_run must exist exactly once, found %', v_n; END IF;
  -- spec + valid: service_role yes (positive control), anon / authenticated / PUBLIC no
  FOREACH v_fn IN ARRAY ARRAY['public.data_job_check_spec()', 'public.data_job_checks_valid(jsonb)', 'public.record_data_job_run(text,text,text,text,text,timestamptz,jsonb)'] LOOP
    IF NOT has_function_privilege('service_role', v_fn, 'EXECUTE') THEN RAISE EXCEPTION 'service_role cannot EXECUTE %', v_fn; END IF;
    IF has_function_privilege('anon', v_fn, 'EXECUTE') OR has_function_privilege('authenticated', v_fn, 'EXECUTE') THEN
      RAISE EXCEPTION 'a client role can EXECUTE %', v_fn;
    END IF;
    IF EXISTS (SELECT 1 FROM pg_proc p, LATERAL aclexplode(p.proacl) a WHERE p.oid = to_regprocedure(v_fn) AND a.privilege_type = 'EXECUTE' AND a.grantee = 0) THEN
      RAISE EXCEPTION '% is EXECUTE-able by PUBLIC', v_fn;
    END IF;
    IF EXISTS (SELECT 1 FROM pg_proc p, LATERAL aclexplode(p.proacl) a WHERE p.oid = to_regprocedure(v_fn) AND a.privilege_type = 'EXECUTE'
                 AND a.grantee <> p.proowner AND pg_get_userbyid(a.grantee) <> 'service_role') THEN
      RAISE EXCEPTION '% is EXECUTE-able by a role other than the owner and service_role', v_fn;
    END IF;
  END LOOP;
  -- text + watchdog: nobody but the owner (positive control: the owner holds it)
  FOREACH v_fn IN ARRAY ARRAY['public.data_job_checks_text(jsonb,timestamptz,integer)', 'public.data_jobs_watchdog(timestamptz)'] LOOP
    IF (SELECT p.proacl IS NULL FROM pg_proc p WHERE p.oid = to_regprocedure(v_fn)) THEN RAISE EXCEPTION '% carries the default ACL (NULL)', v_fn; END IF;
    IF EXISTS (SELECT 1 FROM pg_proc p, LATERAL aclexplode(p.proacl) a WHERE p.oid = to_regprocedure(v_fn) AND a.privilege_type = 'EXECUTE' AND a.grantee <> p.proowner) THEN
      RAISE EXCEPTION '% is EXECUTE-able by a role other than its owner', v_fn;
    END IF;
    IF NOT has_function_privilege('postgres', v_fn, 'EXECUTE') THEN RAISE EXCEPTION 'the owner cannot EXECUTE %', v_fn; END IF;
  END LOOP;
  -- SECURITY DEFINER only on the watchdog; every one pinned to search_path public
  SELECT string_agg(p.proname, ', ' ORDER BY p.proname) INTO v_names FROM pg_proc p
   WHERE p.oid IN (to_regprocedure('public.data_job_check_spec()'), to_regprocedure('public.data_job_checks_valid(jsonb)'),
                   to_regprocedure('public.data_job_checks_text(jsonb,timestamptz,integer)'),
                   to_regprocedure('public.record_data_job_run(text,text,text,text,text,timestamptz,jsonb)'), to_regprocedure('public.data_jobs_watchdog(timestamptz)'))
     AND p.prosecdef;
  IF v_names IS DISTINCT FROM 'data_jobs_watchdog' THEN RAISE EXCEPTION 'SECURITY DEFINER set must be exactly the watchdog, found: %', coalesce(v_names, '(none)'); END IF;
  FOR r IN SELECT p.proname, p.proconfig FROM pg_proc p
            WHERE p.oid IN (to_regprocedure('public.data_job_check_spec()'), to_regprocedure('public.data_job_checks_valid(jsonb)'),
                            to_regprocedure('public.data_job_checks_text(jsonb,timestamptz,integer)'),
                            to_regprocedure('public.record_data_job_run(text,text,text,text,text,timestamptz,jsonb)'), to_regprocedure('public.data_jobs_watchdog(timestamptz)')) LOOP
    IF r.proconfig IS DISTINCT FROM ARRAY['search_path=public'] THEN RAISE EXCEPTION '% is not pinned to search_path=public', r.proname; END IF;
  END LOOP;
  -- the watchdog carries the new shapes and the old ones it must keep
  v_fn := pg_get_functiondef(to_regprocedure('public.data_jobs_watchdog(timestamptz)'));
  IF v_fn NOT LIKE '%(v_key || '': changed'')%' OR v_fn NOT LIKE '%(v_key || '': still '' || v_word)%' OR v_fn NOT LIKE '%(v_key || '': recovered'')%'
     OR v_fn NOT LIKE '%data_job_checks_text(v_fchk[v_j], p_now, v_room - 3)%'
     OR v_fn NOT LIKE '%v_alerted < p_now - interval ''24 hours''%' OR v_fn NOT LIKE '%INSERT INTO notifications (user_id, title, body, type) VALUES (r.id, ttl, bdy, ''admin_alert'')%' THEN
    RAISE EXCEPTION 'the watchdog body lacks an expected code shape';
  END IF;
END $$;

-- ─── 9b. The validator, the CHECK, the renderer and the recorder, measured ───
DO $$
DECLARE
  v_ok   jsonb[];
  v_bad  jsonb[];
  j      jsonb;
  v_i    int;
  v_out  text;
  v_id   bigint;
  v_ids  bigint[] := ARRAY[]::bigint[];
  v_got  jsonb;
  v_now  timestamptz := '2026-11-30 12:00:00+00';
  v_res  text;
  v_cnt  int;
  v_role_probe text;
  r      record;
  v_marker jsonb := '[{"check":"setup","code":"unlisted_check","kind":"ada"}]';
  v_valid jsonb := '[{"check":"duyurular_health","code":"duyurular_many_down","kind":"outside","n":7,"since":"2026-11-29"},{"check":"duyurular_health","code":"duyurular_no_new_fetch_ok","kind":"ada","at":"2026-11-26"}]';
BEGIN
  -- validator: positives (one of each kind and flag), then negatives; none may raise
  v_ok := ARRAY[
    '[{"check":"hotels","code":"hotels_list_old","kind":"ada"}]',
    '[{"check":"duyurular_health","code":"duyurular_many_down","kind":"outside","n":7,"since":"2026-11-29"}]',
    '[{"check":"duyurular_health","code":"duyurular_many_down","kind":"ada","n":999}]',
    '[{"check":"duyurular_health","code":"duyurular_no_new","kind":"ada"}]',
    '[{"check":"duyurular_health","code":"duyurular_no_new","kind":"ada","at":"2026-02-28"}]',
    '[{"check":"duty_send_once","code":"duty_send_once","kind":"ada","old_from":"2026-11-20","clears_on":"by_hand"}]',
    '[{"check":"notify","code":"notify_below","kind":"ada","old_from":"2028-02-29","clears_on":"2028-03-30"}]',
    '[{"check":"setup","code":"health_setup_failed","kind":"ada"}]',
    '[{"check":"eatery_menu","code":"eatery_site_down","kind":"outside","since":"2026-11-01"}]',
    '[{"check":"feeds_freshness","code":"feed_stale_daily_health","kind":"ada"}]',
    '[{"check":"setup","code":"unlisted_check","kind":"ada"}]',
    '[{"check":"watchdog","code":"watchdog_could_not_run","kind":"ada"}]'
  ]::jsonb[];
  v_bad := ARRAY[
    'null', '"x"', '5', 'true', '{}', '[]', '[[]]', '["x"]', '[null]', '[1]', '[{}]', '{"check":"hotels","code":"hotels_list_old","kind":"ada"}',
    '[{"code":"hotels_list_old","kind":"ada"}]',
    '[{"check":"nope","code":"hotels_list_old","kind":"ada"}]',
    '[{"check":null,"code":"hotels_list_old","kind":"ada"}]',
    '[{"check":"hotels","code":"nope","kind":"ada"}]',
    '[{"check":"hotels","code":null,"kind":"ada"}]',
    '[{"check":"hotels","code":"hotels_list_old","kind":"outside","since":"2026-11-29"}]',
    '[{"check":"hotels","code":"hotels_list_old","kind":null}]',
    '[{"check":"hotels","code":"hotels_list_old"}]',
    '[{"check":"hotels","code":"hotels_list_old","kind":"ada","extra":1}]',
    '[{"check":"hotels","code":"hotels_list_old","kind":"ada","n":1}]',
    '[{"check":"duyurular_health","code":"duyurular_many_down","kind":"ada"}]',
    '[{"check":"duyurular_health","code":"duyurular_many_down","kind":"ada","n":0}]',
    '[{"check":"duyurular_health","code":"duyurular_many_down","kind":"ada","n":1000}]',
    '[{"check":"duyurular_health","code":"duyurular_many_down","kind":"ada","n":1.5}]',
    '[{"check":"duyurular_health","code":"duyurular_many_down","kind":"ada","n":"3"}]',
    '[{"check":"duyurular_health","code":"duyurular_many_down","kind":"ada","n":null}]',
    '[{"check":"duyurular_health","code":"duyurular_many_down","kind":"ada","n":1e30}]',
    '[{"check":"duyurular_health","code":"duyurular_many_down","kind":"ada","n":[3]}]',
    '[{"check":"hotels","code":"hotels_list_old","kind":"ada","at":"2026-11-29"}]',
    '[{"check":"duyurular_health","code":"duyurular_no_new","kind":"ada","at":"2026-02-30"}]',
    '[{"check":"duyurular_health","code":"duyurular_no_new","kind":"ada","at":"2026-99-99"}]',
    '[{"check":"duyurular_health","code":"duyurular_no_new","kind":"ada","at":"2027-02-29"}]',
    '[{"check":"duyurular_health","code":"duyurular_no_new","kind":"ada","at":"2026-1-5"}]',
    '[{"check":"duyurular_health","code":"duyurular_no_new","kind":"ada","at":"2026-11-29x"}]',
    '[{"check":"duyurular_health","code":"duyurular_no_new","kind":"ada","at":null}]',
    '[{"check":"duyurular_health","code":"duyurular_no_new","kind":"ada","at":20261129}]',
    '[{"check":"duyurular_health","code":"duyurular_no_new","kind":"ada","at":"0000-01-01"}]',
    '[{"check":"eatery_menu","code":"eatery_site_down","kind":"outside"}]',
    '[{"check":"eatery_menu","code":"eatery_site_down","kind":"outside","since":"2026-02-30"}]',
    '[{"check":"eatery_menu","code":"eatery_site_down","kind":"outside","since":null}]',
    '[{"check":"hotels","code":"hotels_list_old","kind":"ada","since":"2026-11-29"}]',
    '[{"check":"duty_send_once","code":"duty_send_once","kind":"ada","old_from":"2026-11-20"}]',
    '[{"check":"duty_send_once","code":"duty_send_once","kind":"ada","clears_on":"by_hand"}]',
    '[{"check":"duty_send_once","code":"duty_send_once","kind":"ada","old_from":"by_hand","clears_on":"by_hand"}]',
    '[{"check":"duty_send_once","code":"duty_send_once","kind":"ada","old_from":"2026-11-20","clears_on":"soon"}]',
    '[{"check":"duty_send_once","code":"duty_send_once","kind":"ada","old_from":"2026-11-20","clears_on":null}]',
    '[{"check":"hotels","code":"hotels_list_old","kind":"ada","old_from":"2026-11-20","clears_on":"by_hand"}]'
  ]::jsonb[];
  FOREACH j IN ARRAY v_ok LOOP
    IF public.data_job_checks_valid(j) IS DISTINCT FROM true THEN RAISE EXCEPTION 'validator refuses a valid fixture: %', left(j::text, 120); END IF;
  END LOOP;
  FOREACH j IN ARRAY v_bad LOOP
    IF public.data_job_checks_valid(j) IS DISTINCT FROM false THEN RAISE EXCEPTION 'validator accepts (or raises on) a bad fixture: %', left(j::text, 120); END IF;
  END LOOP;
  IF public.data_job_checks_valid(NULL) IS DISTINCT FROM false THEN RAISE EXCEPTION 'validator: SQL NULL must be false'; END IF;
  -- 51 items refused, 50 accepted
  IF public.data_job_checks_valid((SELECT jsonb_agg(v_marker->0) FROM generate_series(1, 51))) IS DISTINCT FROM false
     OR public.data_job_checks_valid((SELECT jsonb_agg(v_marker->0) FROM generate_series(1, 50))) IS DISTINCT FROM true THEN
    RAISE EXCEPTION 'validator: the 1..50 item limit is wrong';
  END IF;
  RAISE NOTICE 'validator: % valid fixtures accepted, % bad fixtures + NULL + the 51-item list refused, none raised', cardinality(v_ok), cardinality(v_bad);

  -- renderer fixtures (labels from the table)
  FOR r IN SELECT * FROM (VALUES
    ('outside, 2 days -> since',
      '[{"check":"duyurular_health","code":"duyurular_many_down","kind":"outside","n":7,"since":"2026-11-28"}]',
      'outside: Duyurular: 7 sites down, since 28.11'),
    ('outside, 3 days -> needs action',
      '[{"check":"duyurular_health","code":"duyurular_many_down","kind":"outside","n":7,"since":"2026-11-27"}]',
      'outside: Duyurular: 7 sites down, 3 days, needs action'),
    ('ADA, with at',
      '[{"check":"duyurular_health","code":"duyurular_no_new_fetch_ok","kind":"ada","at":"2026-11-26"}]',
      'ADA: Duyurular: none new since 26.11, fetch ok'),
    ('ADA, at absent',
      '[{"check":"duyurular_health","code":"duyurular_no_new","kind":"ada"}]',
      'ADA: Duyurular: no new item'),
    ('old event with a date',
      '[{"check":"duty_send_once","code":"duty_send_once","kind":"ada","old_from":"2026-11-20","clears_on":"2026-12-20"}]',
      'ADA: Duty push: re-sent/failed batch, old event 20.11, clears 20.12'),
    ('old event by hand',
      '[{"check":"duty_send_once","code":"duty_send_once","kind":"ada","old_from":"2026-11-20","clears_on":"by_hand"}]',
      'ADA: Duty push: re-sent/failed batch, old event 20.11, clears by hand'),
    ('unknown code (no label row)',
      '[{"check":"setup","code":"zz_no_such_code","kind":"ada"}]',
      'ADA: Unlisted check'),
    ('outside first, group word once, items joined by a dot, duplicates once',
      '[{"check":"hotels","code":"hotels_list_old","kind":"ada"},{"check":"duyurular_health","code":"duyurular_many_down","kind":"outside","n":7,"since":"2026-11-29"},{"check":"hotels","code":"hotels_list_old","kind":"ada"},{"check":"novest_health","code":"novest_sync_stale","kind":"ada"},{"check":"eatery_menu","code":"eatery_site_down","kind":"outside","since":"2026-11-29"}]',
      'outside: Duyurular: 7 sites down, since 29.11 · Eatery: partner site unreadable, since 29.11 · ADA: Hotels: KITOB list over 1 year old · Novest: sync stale'),
    ('the approved example',
      '[{"check":"duyurular_health","code":"duyurular_no_new_fetch_ok","kind":"ada","at":"2026-11-26"},{"check":"duyurular_health","code":"duyurular_many_down","kind":"outside","n":7,"since":"2026-11-29"}]',
      'outside: Duyurular: 7 sites down, since 29.11 · ADA: Duyurular: none new since 26.11, fetch ok')
  ) AS f(name, items, want) LOOP
    v_out := public.data_job_checks_text(r.items::jsonb, v_now);
    IF v_out IS DISTINCT FROM r.want THEN RAISE EXCEPTION 'renderer, %: got [%] want [%]', r.name, v_out, r.want; END IF;
  END LOOP;
  IF public.data_job_checks_text(NULL, v_now) IS NOT NULL OR public.data_job_checks_text('{}'::jsonb, v_now) IS NOT NULL
     OR public.data_job_checks_text('[]'::jsonb, v_now) IS NOT NULL OR public.data_job_checks_text('"x"'::jsonb, v_now) IS NOT NULL THEN
    RAISE EXCEPTION 'renderer: NULL / not an array / empty must give NULL';
  END IF;
  -- truncation: never over p_max, the cut ends with " · …+N" and N counts the items not shown
  j := '[{"check":"hotels","code":"hotels_list_old","kind":"ada"},{"check":"novest_health","code":"novest_sync_stale","kind":"ada"},{"check":"novest_photos","code":"novest_photos_missing","kind":"ada"},{"check":"duty_push","code":"duty_push_stale","kind":"ada"}]';
  v_out := public.data_job_checks_text(j, v_now, 80);
  IF v_out IS DISTINCT FROM 'ADA: Hotels: KITOB list over 1 year old · Novest: sync stale · …+2' THEN RAISE EXCEPTION 'renderer truncation: got [%]', v_out; END IF;
  FOR v_i IN 1 .. 200 LOOP
    v_out := public.data_job_checks_text(j, v_now, v_i);
    IF v_out IS NOT NULL AND char_length(v_out) > v_i THEN RAISE EXCEPTION 'renderer: % chars exceeds p_max %', char_length(v_out), v_i; END IF;
  END LOOP;
  IF public.data_job_checks_text(j, v_now, 1000) IS DISTINCT FROM public.data_job_checks_text(j, v_now) THEN RAISE EXCEPTION 'renderer: a roomy p_max must not change the text'; END IF;
  RAISE NOTICE 'renderer: fixtures match (since / needs action / ADA / old event / by hand / at absent / unknown code / order / truncation)';

  -- the CHECK on the table, measured as the postgres owner (the ids are deleted again at the end)
  INSERT INTO public.data_job_runs (job_key, outcome, source, checks) VALUES ('daily-health', 'failed', 'github', v_valid) RETURNING id INTO v_id;
  v_ids := v_ids || v_id;
  FOREACH j IN ARRAY ARRAY['[{"x":1}]', '[]', 'null', '"x"']::jsonb[] LOOP
    BEGIN
      INSERT INTO public.data_job_runs (job_key, outcome, source, checks) VALUES ('daily-health', 'failed', 'github', j) RETURNING id INTO v_id;
      v_ids := v_ids || v_id;
      RAISE EXCEPTION 'the CHECK accepted a bad list: %', j;
    EXCEPTION WHEN check_violation THEN NULL;
    END;
  END LOOP;
  BEGIN
    INSERT INTO public.data_job_runs (job_key, outcome, source, checks) VALUES ('daily-health', 'ok', 'github', v_valid) RETURNING id INTO v_id;
    v_ids := v_ids || v_id;
    RAISE EXCEPTION 'the CHECK accepted a valid list on an ok run';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  INSERT INTO public.data_job_runs (job_key, outcome, source) VALUES ('daily-health', 'ok', 'github') RETURNING id INTO v_id;
  v_ids := v_ids || v_id;

  -- service_role through its own door (positive control for the grants), then the denials
  SET LOCAL ROLE service_role;
  v_id := public.record_data_job_run('daily-health', 'failed', 'probe', NULL, 'github', NULL, v_valid);
  v_ids := v_ids || v_id;
  SELECT checks INTO v_got FROM public.data_job_runs WHERE id = v_id;
  IF v_got IS DISTINCT FROM v_valid THEN SET LOCAL ROLE postgres; RAISE EXCEPTION 'record: failed + valid list was not stored as sent'; END IF;
  INSERT INTO public.data_job_runs (job_key, outcome, source, checks) VALUES ('daily-health', 'failed', 'github', v_valid) RETURNING id INTO v_id;
  v_ids := v_ids || v_id;
  v_id := public.record_data_job_run('daily-health', 'failed', 'probe', NULL, 'github', NULL, '[{"check":"hotels","code":"no_such","kind":"ada"}]');
  v_ids := v_ids || v_id;
  SELECT checks INTO v_got FROM public.data_job_runs WHERE id = v_id;
  IF v_got IS DISTINCT FROM v_marker THEN SET LOCAL ROLE postgres; RAISE EXCEPTION 'record: an invalid list must store the marker, got %', v_got; END IF;
  v_id := public.record_data_job_run('daily-health', 'ok', NULL, NULL, 'github', NULL, v_valid);
  v_ids := v_ids || v_id;
  SELECT checks INTO v_got FROM public.data_job_runs WHERE id = v_id;
  IF v_got IS NOT NULL THEN SET LOCAL ROLE postgres; RAISE EXCEPTION 'record: an ok run must store NULL checks'; END IF;
  v_id := public.record_data_job_run('daily-health', 'failed', 'probe', NULL, 'github', NULL, '[]');
  v_ids := v_ids || v_id;
  SELECT checks INTO v_got FROM public.data_job_runs WHERE id = v_id;
  IF v_got IS NOT NULL THEN SET LOCAL ROLE postgres; RAISE EXCEPTION 'record: failed + [] must store NULL checks'; END IF;
  v_id := public.record_data_job_run('daily-health', 'failed', 'probe', NULL, 'github', NULL, 'null'::jsonb);
  v_ids := v_ids || v_id;
  SELECT checks INTO v_got FROM public.data_job_runs WHERE id = v_id;
  IF v_got IS NOT NULL THEN SET LOCAL ROLE postgres; RAISE EXCEPTION 'record: failed + JSON null must store NULL checks'; END IF;
  v_id := public.record_data_job_run('daily-health', 'failed', 'probe');
  v_ids := v_ids || v_id;
  SELECT checks INTO v_got FROM public.data_job_runs WHERE id = v_id;
  IF v_got IS NOT NULL THEN SET LOCAL ROLE postgres; RAISE EXCEPTION 'record: no list at all must store NULL checks'; END IF;
  BEGIN
    INSERT INTO public.data_job_runs (job_key, outcome, source, checks) VALUES ('daily-health', 'failed', 'github', '[{"x":1}]') RETURNING id INTO v_id;
    v_ids := v_ids || v_id;
    SET LOCAL ROLE postgres; RAISE EXCEPTION 'the CHECK accepted a bad list from service_role';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  SET LOCAL ROLE postgres;

  v_res := '';
  FOREACH v_role_probe IN ARRAY ARRAY['anon', 'authenticated'] LOOP
    EXECUTE format('SET LOCAL ROLE %I', v_role_probe);
    BEGIN
      PERFORM public.record_data_job_run('daily-health', 'failed', 'probe', NULL, 'github', NULL, v_valid);
      v_res := v_res || v_role_probe || ' ALLOWED; ';
    EXCEPTION WHEN insufficient_privilege THEN NULL;
    END;
    BEGIN
      PERFORM public.data_job_checks_valid(v_valid);
      v_res := v_res || v_role_probe || ' valid() ALLOWED; ';
    EXCEPTION WHEN insufficient_privilege THEN NULL;
    END;
    BEGIN
      PERFORM public.data_job_checks_text(v_valid, v_now);
      v_res := v_res || v_role_probe || ' text() ALLOWED; ';
    EXCEPTION WHEN insufficient_privilege THEN NULL;
    END;
    BEGIN
      PERFORM 1 FROM public.data_job_check_labels LIMIT 1;
      v_res := v_res || v_role_probe || ' labels read ALLOWED; ';
    EXCEPTION WHEN insufficient_privilege THEN NULL;
    END;
    SET LOCAL ROLE postgres;
  END LOOP;
  SET LOCAL ROLE service_role;
  BEGIN
    PERFORM public.data_job_checks_text(v_valid, v_now);
    v_res := v_res || 'service_role text() ALLOWED; ';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  BEGIN
    PERFORM public.data_jobs_watchdog(v_now);
    v_res := v_res || 'service_role watchdog ALLOWED; ';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  BEGIN
    PERFORM 1 FROM public.data_job_check_labels LIMIT 1;
    v_res := v_res || 'service_role labels read ALLOWED; ';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  SET LOCAL ROLE postgres;
  IF v_res <> '' THEN RAISE EXCEPTION 'denials broke: %', v_res; END IF;

  -- the probe rows go again, by the ids they returned (a re-run is safe)
  DELETE FROM public.data_job_runs WHERE id = ANY (v_ids);
  GET DIAGNOSTICS v_cnt = ROW_COUNT;
  IF v_cnt IS DISTINCT FROM cardinality(v_ids) THEN RAISE EXCEPTION 'probe cleanup removed % rows, expected %', v_cnt, cardinality(v_ids); END IF;
  RAISE NOTICE 'CHECK + recorder: valid list stored, invalid list -> marker, ok / [] / null / none -> NULL, bad direct insert refused; anon / authenticated refused; % probe rows removed by id', v_cnt;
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
VALUES ('20261250_daily_health_checks.sql', '87931dd89c027b9a89a7e680d97cae2773f90688d832ae7e8e1d87018f15a203')
ON CONFLICT (filename) DO UPDATE
  SET checksum = excluded.checksum, applied_at = now(), applied_by = current_user;
-- ─── ledger:stamp:end ────────────────────────────────────────────────
COMMIT;
RESET ROLE;

NOTIFY pgrst, 'reload schema';

-- ─── Rollback ──
--   Restore the six-argument record_data_job_run from 20261205 after DROPping the seven-argument one, CREATE OR REPLACE
--   data_jobs_watchdog from 20261218, then DROP CONSTRAINT data_job_runs_checks_check, DROP COLUMN data_job_runs.checks,
--   DROP COLUMN data_jobs_alert_state.last_checks, DROP TABLE data_job_check_labels, DROP FUNCTION data_job_checks_text,
--   data_job_checks_valid, data_job_check_spec.
