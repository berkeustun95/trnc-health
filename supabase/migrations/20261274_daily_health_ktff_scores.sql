-- ═══════════════════════════════════════════════════════════════════════════
-- 20261274 — daily-health: the KTFF score check gets its own codes in the Data jobs vocabulary
-- ═══════════════════════════════════════════════════════════════════════════
--
-- WHAT IT DOES, IN PLAIN ENGLISH
-- daily-health gains one check, "ktff:scores": red when a KTFF match kicked off 6+ hours ago and still has no score
-- (scripts/check-ktff-scores.mjs; a KTFF "00:00" kick-off is a placeholder and only counts from the day after). Its verdict is
-- handed to record_data_job_run(p_checks) like every other daily-health check, so the admin push reads
-- "daily-health: failed · ADA: KTFF: match without score 6 h+". The Data jobs watchdog is NOT changed: it already renders whatever
-- the closed vocabulary lists. This file only adds to that vocabulary:
--
--   data_job_check_spec()          CREATE OR REPLACE with the 20261253 literal regenerated from scripts/lib/health-verdict.mjs:
--                                  one new check key, "ktff_scores" (before "setup"), and two new codes, both kind ada, no n / at /
--                                  old / item: "ktff_score_missing" and the automatic "ktff_scores_could_not_run". Between the
--                                  markers health-codes:begin / health-codes:end; scripts/check-health-codes-sql.mjs (pre-push)
--                                  keeps it equal to the JS file. Same signature, language, volatility, search_path, owner and ACL.
--   data_job_check_labels          two new rows (the words the push shows), ON CONFLICT DO UPDATE so a second run is harmless:
--                                    ktff_score_missing          'KTFF: match without score 6 h+'
--                                    ktff_scores_could_not_run   'KTFF scores: check could not run'
--                                  label_item stays NULL on both (the named wording is for the six eatery codes only).
--   data_job_checks_valid / data_job_checks_text / data_jobs_watchdog / record_data_job_run: NOT touched.
--
-- DEPLOY / APPLY ORDER for the whole branch (feat/ktff-stale-alert): function deploy first (it starts recording KTFF runs), then
-- ONE supabase-migrate run with both files, in name order:
--     -f files="20261273_ktff_freshness.sql 20261274_daily_health_ktff_scores.sql"
-- BETWEEN THE MERGE AND THE APPLY: the new daily-health step exists but the database does not know its codes yet, so a red KTFF score
-- check is stored as the "unlisted_check" marker and the push reads "Unlisted check" (the GitHub issue still names the check). Nothing
-- is lost and nothing breaks; the words become exact the moment this file applies. A green run is unaffected.
--
-- WHO CAN READ / WRITE WHAT (no new policy, no new grant, no new table)
--   data_job_check_labels: RLS ON, ZERO policies, every privilege revoked from PUBLIC, anon, authenticated AND service_role, as before:
--     only the owner and functions that run as the owner touch it. The two new rows are fixed words, no data.
--   data_job_check_spec(): EXECUTE for service_role only (a table CHECK needs it); anon, authenticated and PUBLIC cannot. Unchanged.
--   Customers, providers and guests are never notified; only profiles.role = 'admin' get the push, as before. No notification writer
--   is added (the 1066_notification_type writer count is unchanged).
--
-- Public logs: this file prints no user totals, ids, secrets or server addresses.
-- Apply: supabase-migrate (with 20261273, see above). No ADD COLUMN, so no NOTIFY pgrst.
-- ═══════════════════════════════════════════════════════════════════════════

SET ROLE postgres;

BEGIN;

SET LOCAL lock_timeout = '5s';

-- ─── 0. Pre-flight ──────────────────────────────────────────────────────────
DO $$
BEGIN
  IF to_regclass('public.data_job_check_labels') IS NULL OR to_regprocedure('public.data_job_check_spec()') IS NULL
     OR to_regprocedure('public.data_job_checks_valid(jsonb)') IS NULL OR to_regprocedure('public.data_job_checks_text(jsonb,timestamptz,integer)') IS NULL
     OR NOT EXISTS (SELECT 1 FROM pg_attribute a WHERE a.attrelid = to_regclass('public.data_job_check_labels') AND a.attname = 'label_item' AND NOT a.attisdropped) THEN
    RAISE EXCEPTION 'REFUSING: 20261250 + 20261253 (daily-health checks, item names) are not both applied. Nothing applied.';
  END IF;
END $$;

-- What the spec function looks like now (derived), kept in a transaction-local setting (no object is created), so the assertions
-- below compare against the live shape, not a remembered one.
SELECT set_config('ada.spec_before', (SELECT concat_ws('|', p.proowner::regrole::text, p.prosecdef::text, p.provolatile::text, p.proconfig::text, p.proacl::text, p.prolang::text)
                                        FROM pg_proc p WHERE p.oid = to_regprocedure('public.data_job_check_spec()')), true);

-- ─── 1. The closed vocabulary (generated from scripts/lib/health-verdict.mjs) ─
CREATE OR REPLACE FUNCTION public.data_job_check_spec()
 RETURNS jsonb
 LANGUAGE sql
 IMMUTABLE
 SET search_path TO 'public'
AS $function$
  SELECT
  -- health-codes:begin
  '{"checks": ["hotels","novest_health","novest_photos","novest_text","duty_push","duty_send_once","notify","cars_health","cars_photo_meta","duyurular_health","duyurular_staleness","eatery_menu","eatery_partner_ids","feeds_freshness","watchdog","ktff_scores","setup"],
   "codes": {
    "hotels_list_old": {"kinds":["ada"],"n":false,"at":false,"old":false,"item":false},
    "novest_sync_stale": {"kinds":["ada"],"n":false,"at":false,"old":false,"item":false},
    "novest_photos_missing": {"kinds":["ada"],"n":false,"at":false,"old":false,"item":false},
    "novest_photo_policy": {"kinds":["ada"],"n":false,"at":false,"old":false,"item":false},
    "novest_contact_text": {"kinds":["ada"],"n":false,"at":false,"old":false,"item":false},
    "duty_push_stale": {"kinds":["ada"],"n":false,"at":false,"old":false,"item":false},
    "duty_send_once": {"kinds":["ada"],"n":false,"at":false,"old":true,"item":false},
    "notify_below": {"kinds":["ada"],"n":false,"at":false,"old":true,"item":false},
    "cars_queue_old": {"kinds":["ada"],"n":false,"at":false,"old":false,"item":false},
    "cars_expiry_cron": {"kinds":["ada"],"n":false,"at":false,"old":false,"item":false},
    "cars_cleanup_late": {"kinds":["ada"],"n":false,"at":false,"old":false,"item":false},
    "cars_photo_meta": {"kinds":["ada"],"n":false,"at":false,"old":false,"item":false},
    "duyurular_fetch_gap": {"kinds":["ada"],"n":false,"at":false,"old":false,"item":false},
    "duyurular_many_down": {"kinds":["outside","ada"],"n":true,"at":false,"old":false,"item":false},
    "duyurular_cert": {"kinds":["outside"],"n":false,"at":false,"old":false,"item":false},
    "duyurular_no_new": {"kinds":["ada"],"n":false,"at":true,"old":false,"item":false},
    "duyurular_no_new_fetch_ok": {"kinds":["ada"],"n":false,"at":true,"old":false,"item":false},
    "duyurular_banner": {"kinds":["ada"],"n":false,"at":false,"old":false,"item":false},
    "duyurular_fetch_red": {"kinds":["ada"],"n":false,"at":false,"old":false,"item":false},
    "duyurular_fetch_red_streak": {"kinds":["ada"],"n":false,"at":false,"old":true,"item":false},
    "duyurular_runs_unreadable": {"kinds":["outside","ada"],"n":false,"at":false,"old":false,"item":false},
    "duy_visible_low": {"kinds":["ada"],"n":false,"at":false,"old":false,"item":false},
    "duy_newest_old": {"kinds":["ada"],"n":false,"at":false,"old":false,"item":false},
    "duy_anon_mismatch": {"kinds":["ada"],"n":false,"at":false,"old":false,"item":false},
    "eatery_menu_old": {"kinds":["ada"],"n":false,"at":true,"old":false,"item":true},
    "eatery_site_down": {"kinds":["outside"],"n":false,"at":false,"old":false,"item":true},
    "eatery_site_read": {"kinds":["ada"],"n":false,"at":false,"old":false,"item":true},
    "eatery_id_gone": {"kinds":["ada"],"n":false,"at":false,"old":false,"item":true},
    "eatery_no_id": {"kinds":["ada"],"n":false,"at":false,"old":false,"item":true},
    "eatery_no_reader": {"kinds":["ada"],"n":false,"at":false,"old":false,"item":true},
    "eatery_db_read": {"kinds":["ada"],"n":false,"at":false,"old":false,"item":false},
    "feed_stale_gise": {"kinds":["ada"],"n":false,"at":false,"old":false,"item":false},
    "feed_stale_duyurular": {"kinds":["ada"],"n":false,"at":false,"old":false,"item":false},
    "feed_stale_novest": {"kinds":["ada"],"n":false,"at":false,"old":false,"item":false},
    "feed_stale_daily_health": {"kinds":["ada"],"n":false,"at":false,"old":false,"item":false},
    "feed_unreadable": {"kinds":["outside","ada"],"n":false,"at":false,"old":false,"item":false},
    "watchdog_late": {"kinds":["ada"],"n":false,"at":false,"old":false,"item":false},
    "ktff_score_missing": {"kinds":["ada"],"n":false,"at":false,"old":false,"item":false},
    "health_setup_failed": {"kinds":["ada"],"n":false,"at":false,"old":false,"item":false},
    "unlisted_check": {"kinds":["ada"],"n":false,"at":false,"old":false,"item":false},
    "hotels_could_not_run": {"kinds":["ada"],"n":false,"at":false,"old":false,"item":false},
    "novest_health_could_not_run": {"kinds":["ada"],"n":false,"at":false,"old":false,"item":false},
    "novest_photos_could_not_run": {"kinds":["ada"],"n":false,"at":false,"old":false,"item":false},
    "novest_text_could_not_run": {"kinds":["ada"],"n":false,"at":false,"old":false,"item":false},
    "duty_push_could_not_run": {"kinds":["ada"],"n":false,"at":false,"old":false,"item":false},
    "duty_send_once_could_not_run": {"kinds":["ada"],"n":false,"at":false,"old":false,"item":false},
    "notify_could_not_run": {"kinds":["ada"],"n":false,"at":false,"old":false,"item":false},
    "cars_health_could_not_run": {"kinds":["ada"],"n":false,"at":false,"old":false,"item":false},
    "cars_photo_meta_could_not_run": {"kinds":["ada"],"n":false,"at":false,"old":false,"item":false},
    "duyurular_health_could_not_run": {"kinds":["ada"],"n":false,"at":false,"old":false,"item":false},
    "duyurular_staleness_could_not_run": {"kinds":["ada"],"n":false,"at":false,"old":false,"item":false},
    "eatery_menu_could_not_run": {"kinds":["ada"],"n":false,"at":false,"old":false,"item":false},
    "eatery_partner_ids_could_not_run": {"kinds":["ada"],"n":false,"at":false,"old":false,"item":false},
    "feeds_freshness_could_not_run": {"kinds":["ada"],"n":false,"at":false,"old":false,"item":false},
    "watchdog_could_not_run": {"kinds":["ada"],"n":false,"at":false,"old":false,"item":false},
    "ktff_scores_could_not_run": {"kinds":["ada"],"n":false,"at":false,"old":false,"item":false}
   }}'::jsonb
  -- health-codes:end
$function$;

REVOKE ALL ON FUNCTION public.data_job_check_spec() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.data_job_check_spec() TO service_role;

-- ─── 2. The words the push shows ────────────────────────────────────────────
INSERT INTO public.data_job_check_labels (code, label) VALUES
  ('ktff_score_missing', 'KTFF: match without score 6 h+'),
  ('ktff_scores_could_not_run', 'KTFF scores: check could not run')
ON CONFLICT (code) DO UPDATE SET label = excluded.label;

-- ─── 3. Assertions (inside the transaction; a failure rolls the file back) ──
DO $$
DECLARE
  v_n     int;
  v_names text;
  a       record;
  j       jsonb;
  v_ok    jsonb[];
  v_bad   jsonb[];
BEGIN
  -- the spec function keeps owner, volatility, language, search_path, SECURITY INVOKER and ACL exactly as before (derived from the pre-state)
  SELECT p.proowner::regrole::text AS owner, p.prosecdef, p.provolatile, p.proconfig::text AS config, p.proacl::text AS acl, p.prolang
    INTO a FROM pg_proc p WHERE p.oid = to_regprocedure('public.data_job_check_spec()');
  RAISE NOTICE 'spec fn: owner % secdef % volatility % config % acl %', a.owner, a.prosecdef, a.provolatile, a.config, a.acl;
  IF concat_ws('|', a.owner, a.prosecdef::text, a.provolatile::text, a.config, a.acl, a.prolang::text) IS DISTINCT FROM current_setting('ada.spec_before', true) THEN
    RAISE EXCEPTION 'data_job_check_spec() changed shape (owner / SECURITY / volatility / config / ACL / language)';
  END IF;
  IF a.owner IS DISTINCT FROM 'postgres' OR a.prosecdef OR a.provolatile IS DISTINCT FROM 'i' OR a.config IS DISTINCT FROM '{search_path=public}' THEN
    RAISE EXCEPTION 'data_job_check_spec() must be postgres-owned, INVOKER, IMMUTABLE, search_path=public (found % / % / % / %)', a.owner, a.prosecdef, a.provolatile, a.config;
  END IF;
  IF NOT has_function_privilege('service_role', 'public.data_job_check_spec()', 'EXECUTE') THEN RAISE EXCEPTION 'service_role cannot EXECUTE the spec'; END IF;
  IF has_function_privilege('anon', 'public.data_job_check_spec()', 'EXECUTE') OR has_function_privilege('authenticated', 'public.data_job_check_spec()', 'EXECUTE') THEN
    RAISE EXCEPTION 'a client role can EXECUTE the spec';
  END IF;
  IF EXISTS (SELECT 1 FROM pg_proc p, LATERAL aclexplode(p.proacl) x WHERE p.oid = to_regprocedure('public.data_job_check_spec()') AND x.privilege_type = 'EXECUTE' AND x.grantee = 0) THEN
    RAISE EXCEPTION 'PUBLIC can EXECUTE the spec';
  END IF;

  -- the new vocabulary entries
  IF NOT jsonb_exists(public.data_job_check_spec()->'checks', 'ktff_scores') OR (public.data_job_check_spec()->'checks'->>(jsonb_array_length(public.data_job_check_spec()->'checks') - 1)) IS DISTINCT FROM 'setup' THEN
    RAISE EXCEPTION 'spec: checks must list ktff_scores and still end with setup';
  END IF;
  IF public.data_job_check_spec()->'codes'->'ktff_score_missing' IS DISTINCT FROM '{"kinds":["ada"],"n":false,"at":false,"old":false,"item":false}'::jsonb
     OR public.data_job_check_spec()->'codes'->'ktff_scores_could_not_run' IS DISTINCT FROM '{"kinds":["ada"],"n":false,"at":false,"old":false,"item":false}'::jsonb THEN
    RAISE EXCEPTION 'spec: the two KTFF codes have the wrong shape';
  END IF;
  -- the item flag still sits on exactly the six eatery codes (20261253), and the new codes are not among them
  SELECT count(*), string_agg(k, ', ' ORDER BY k) INTO v_n, v_names FROM jsonb_each(public.data_job_check_spec()->'codes') e(k, v) WHERE (v->>'item')::boolean;
  IF v_n IS DISTINCT FROM 6 OR v_names IS DISTINCT FROM 'eatery_id_gone, eatery_menu_old, eatery_no_id, eatery_no_reader, eatery_site_down, eatery_site_read' THEN
    RAISE EXCEPTION 'spec: item must stay true on exactly the six eatery codes, found % (%)', v_n, coalesce(v_names, '(none)');
  END IF;

  -- labels <-> spec, both directions (derived)
  SELECT count(*) INTO v_n FROM jsonb_object_keys(public.data_job_check_spec()->'codes') k WHERE NOT EXISTS (SELECT 1 FROM public.data_job_check_labels l WHERE l.code = k);
  IF v_n <> 0 THEN RAISE EXCEPTION '% spec code(s) have no label', v_n; END IF;
  SELECT count(*) INTO v_n FROM public.data_job_check_labels l WHERE NOT jsonb_exists(public.data_job_check_spec()->'codes', l.code);
  IF v_n <> 0 THEN RAISE EXCEPTION '% label(s) have no spec code', v_n; END IF;
  SELECT count(*) INTO v_n FROM jsonb_object_keys(public.data_job_check_spec()->'codes');
  IF v_n IS DISTINCT FROM (SELECT count(*) FROM public.data_job_check_labels) THEN RAISE EXCEPTION 'spec code count and label count differ'; END IF;
  RAISE NOTICE 'vocabulary: % codes, each with a label', v_n;
  IF (SELECT label FROM public.data_job_check_labels WHERE code = 'ktff_score_missing') IS DISTINCT FROM 'KTFF: match without score 6 h+'
     OR (SELECT label FROM public.data_job_check_labels WHERE code = 'ktff_scores_could_not_run') IS DISTINCT FROM 'KTFF scores: check could not run' THEN
    RAISE EXCEPTION 'the KTFF label rows are wrong';
  END IF;
  -- label_item: still exactly the six eatery rows, none of the KTFF ones
  SELECT count(*), string_agg(code, ', ' ORDER BY code) INTO v_n, v_names FROM public.data_job_check_labels WHERE label_item IS NOT NULL;
  IF v_n IS DISTINCT FROM 6 OR v_names IS DISTINCT FROM 'eatery_id_gone, eatery_menu_old, eatery_no_id, eatery_no_reader, eatery_site_down, eatery_site_read' THEN
    RAISE EXCEPTION 'label_item must stay on exactly the six eatery codes, found % (%)', v_n, coalesce(v_names, '(none)');
  END IF;
  IF EXISTS (SELECT 1 FROM public.data_job_check_labels l WHERE (l.label_item IS NOT NULL) IS DISTINCT FROM coalesce((public.data_job_check_spec()->'codes'->l.code->>'item')::boolean, false)) THEN
    RAISE EXCEPTION 'label_item and the spec item flag disagree';
  END IF;

  -- the validator: the new item is accepted, bad variants and unknown codes are refused, old fixtures still behave (controls)
  v_ok := ARRAY[
    '[{"check":"ktff_scores","code":"ktff_score_missing","kind":"ada"}]',
    '[{"check":"ktff_scores","code":"ktff_scores_could_not_run","kind":"ada"}]',
    '[{"check":"ktff_scores","code":"ktff_score_missing","kind":"ada"},{"check":"hotels","code":"hotels_list_old","kind":"ada"}]',
    '[{"check":"eatery_menu","code":"eatery_menu_old","kind":"ada","item":"bidda-badadez","at":"2026-10-30"}]',
    '[{"check":"hotels","code":"hotels_list_old","kind":"ada"}]'
  ]::jsonb[];
  v_bad := ARRAY[
    '[{"check":"ktff_scores","code":"ktff_score_gone","kind":"ada"}]',
    '[{"check":"ktff_scores","code":"ktff_score_missing","kind":"outside","since":"2026-12-01"}]',
    '[{"check":"ktff_scores","code":"ktff_score_missing","kind":"ada","n":3}]',
    '[{"check":"ktff_scores","code":"ktff_score_missing","kind":"ada","item":"x-1"}]',
    '[{"check":"ktff_scores","code":"ktff_score_missing","kind":"ada","at":"2026-12-01"}]',
    '[{"check":"ktff_nope","code":"ktff_score_missing","kind":"ada"}]',
    '[{"check":"hotels","code":"hotels_list_old","kind":"ada","item":"x-1"}]'
  ]::jsonb[];
  FOREACH j IN ARRAY v_ok LOOP
    IF public.data_job_checks_valid(j) IS DISTINCT FROM true THEN RAISE EXCEPTION 'validator refuses a valid fixture: %', left(j::text, 140); END IF;
  END LOOP;
  FOREACH j IN ARRAY v_bad LOOP
    IF public.data_job_checks_valid(j) IS DISTINCT FROM false THEN RAISE EXCEPTION 'validator accepts (or raises on) a bad fixture: %', left(j::text, 140); END IF;
  END LOOP;
  RAISE NOTICE 'validator: % fixtures accepted, % refused, none raised', cardinality(v_ok), cardinality(v_bad);

  -- the renderer prints the new label for a KTFF item and still prints an old one (positive controls)
  IF public.data_job_checks_text('[{"check":"ktff_scores","code":"ktff_score_missing","kind":"ada"}]'::jsonb, '2026-12-14 05:07:00+00'::timestamptz, 300) IS DISTINCT FROM 'ADA: KTFF: match without score 6 h+' THEN
    RAISE EXCEPTION 'the renderer does not print the KTFF label (got %)', public.data_job_checks_text('[{"check":"ktff_scores","code":"ktff_score_missing","kind":"ada"}]'::jsonb, '2026-12-14 05:07:00+00'::timestamptz, 300);
  END IF;
  IF public.data_job_checks_text('[{"check":"hotels","code":"hotels_list_old","kind":"ada"}]'::jsonb, '2026-12-14 05:07:00+00'::timestamptz, 300) IS DISTINCT FROM 'ADA: Hotels: KITOB list over 1 year old' THEN
    RAISE EXCEPTION 'the renderer changed an old label';
  END IF;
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
VALUES ('20261274_daily_health_ktff_scores.sql', '189745a2e66e7940704c0eba04a2447a2c4aeb83be05c6ad13459785256f812b')
ON CONFLICT (filename) DO UPDATE
  SET checksum = excluded.checksum, applied_at = now(), applied_by = current_user;
-- ─── ledger:stamp:end ────────────────────────────────────────────────
COMMIT;
RESET ROLE;

-- ─── Rollback ──
--   Put the 20261253 data_job_check_spec() literal back and DELETE FROM data_job_check_labels WHERE code IN
--   ('ktff_score_missing', 'ktff_scores_could_not_run') (labels first fails: the CHECK needs the code in the spec, so DELETE the rows
--   BEFORE restoring the old literal). A daily-health run that carried the new codes would then be stored as "Unlisted check".
