-- ═══════════════════════════════════════════════════════════════════════════════════════════════════
-- 20261311 — UNDO of 20261310 (Events 2C database part: hidden Gişe events, the feed-absence ledger, the switch)
-- ═══════════════════════════════════════════════════════════════════════════════════════════════════
-- ledger:undo-of 20261310_events_gise_hide.sql
--
-- ⚠ NOT PART OF A NORMAL RELEASE. Written and kept so that taking 20261310 back out is ONE approval. Apply it only on Berke's explicit go.
--
-- WHAT IT DOES
--   • Every Gişe event that is hidden (hidden_at set) goes back to the storage of 20261292 / 20261301 / 2A: status 'rejected', rejection_reason = its hidden_reason,
--     hidden_at and hidden_reason NULL. That reverses the 20261310 move EXACTLY for the rows it moved (their hidden_reason is the old rejection_reason, and the
--     private.gise_hide_moved table names them); a row hidden after 20261310 (by hand through admin_hide_event, or by ADA) is put into the same rejected form so
--     it stays out of the app (an event the admin showed again meanwhile stays shown). Nothing outside source 'gisekibris' is touched.
--   • event_public_card goes back to the 20261290 body and its 18 columns (ACL and comment restored exactly); private.event_off_sale goes back to the 20261261 body
--     (md5 asserted before and after).
--   • event_reminder_sends rows of kind 'plan_check' are deleted and event_reminder_sends_kind_check is the three-kind check again.
--   • Dropped: public.my_event_plans_v2, admin_hide_event, admin_show_event, admin_gise_hidden_events, gise_feed_record, event_reminder_gise_state,
--     event_reminder_gise_mark_sent; the private helpers; private.gise_feed_absence, gise_admin_notices, gise_hide_moved; public.gise_hide_settings.
--   • The ledger row of 20261310 is deleted in the same transaction, so 20261310 can be applied again.
-- WHO CAN DO WHAT AFTER IT: exactly as before 20261310: a hide is status 'rejected' + a reason (the 2A switch writes it directly); nobody hides by itself; the shared page
--   and Gidiyorum know no hidden state; "Bilet satışı durdu" runs on the 20-hour rule. admin_audit rows written by the dropped functions stay (history).
-- IT REFUSES (nothing applied) unless: 20261310 is in the ledger; gise_hide_settings.live is FALSE (turn the switch off first: undoing while ADA hides by itself would
--   leave the push function and the app reading functions that are gone); the live bodies of event_off_sale and event_public_card are exactly 20261310's; the kind check is
--   the four-kind one.
-- ORDER: after the migration that turns the switch on (if one exists) has been undone.
-- ═══════════════════════════════════════════════════════════════════════════════════════════════════

SET ROLE postgres;

BEGIN;

SET LOCAL lock_timeout = '5s';

DO $pre$
DECLARE
  v_off_new constant text := '25e8907dda3b7ca82531bcfcb30c0d61';
  v_card_new constant text := '273232da0e9833bc21de6675c9fdc263';
  v_md5 text; v_def text;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.schema_migrations_applied WHERE filename = '20261310_events_gise_hide.sql') THEN
    RAISE EXCEPTION 'REFUSING: 20261310_events_gise_hide.sql is not in the ledger. Nothing applied.';
  END IF;
  IF to_regclass('public.gise_hide_settings') IS NULL OR to_regclass('private.gise_hide_moved') IS NULL THEN
    RAISE EXCEPTION 'REFUSING: the 20261310 tables are missing. Nothing applied.';
  END IF;
  PERFORM 1 FROM public.gise_hide_settings WHERE id FOR UPDATE;
  IF (SELECT live FROM public.gise_hide_settings WHERE id) IS DISTINCT FROM false THEN
    RAISE EXCEPTION 'REFUSING: gise_hide_settings.live is on. Turn the switch off first. Nothing applied.';
  END IF;
  SELECT md5(p.prosrc) INTO v_md5 FROM pg_proc p WHERE p.oid = to_regprocedure('private.event_off_sale(public.events)');
  IF v_md5 IS DISTINCT FROM v_off_new THEN RAISE EXCEPTION 'REFUSING: private.event_off_sale is not the 20261310 body (md5 %). Nothing applied.', v_md5; END IF;
  SELECT md5(p.prosrc) INTO v_md5 FROM pg_proc p WHERE p.oid = to_regprocedure('public.event_public_card(uuid)');
  IF v_md5 IS DISTINCT FROM v_card_new THEN RAISE EXCEPTION 'REFUSING: public.event_public_card is not the 20261310 body (md5 %). Nothing applied.', v_md5; END IF;
  v_def := pg_get_constraintdef((SELECT c.oid FROM pg_constraint c WHERE c.conname = 'event_reminder_sends_kind_check' AND c.conrelid = 'public.event_reminder_sends'::regclass));
  IF v_def IS NULL OR v_def NOT LIKE '%plan_check%' THEN RAISE EXCEPTION 'REFUSING: event_reminder_sends_kind_check is not the four-kind check. Nothing applied.'; END IF;
END $pre$;

SELECT set_config('mig1311.card_grantees', coalesce((SELECT string_agg(CASE WHEN a.grantee = 0 THEN 'PUBLIC' ELSE pg_get_userbyid(a.grantee) END, ',' ORDER BY a.grantee)
      FROM pg_proc p, aclexplode(p.proacl) a WHERE p.oid = 'public.event_public_card(uuid)'::regprocedure AND a.grantee <> p.proowner AND a.privilege_type = 'EXECUTE'), ''), true);
SELECT set_config('mig1311.card_acl', coalesce((SELECT string_agg(a::text, '|' ORDER BY a::text) FROM pg_proc p, unnest(p.proacl) a WHERE p.oid = 'public.event_public_card(uuid)'::regprocedure), ''), true);
SELECT set_config('mig1311.card_comment', coalesce(obj_description('public.event_public_card(uuid)'::regprocedure, 'pg_proc'), ''), true);

-- ─── 1. every hidden Gişe event back to "rejected + reason" ─────────────────────────────────────
UPDATE public.events
   SET status = 'rejected', rejection_reason = hidden_reason, hidden_at = NULL, hidden_reason = NULL
 WHERE source = 'gisekibris' AND hidden_at IS NOT NULL AND hidden_reason IS NOT NULL;
DO $left$
BEGIN
  IF EXISTS (SELECT 1 FROM public.events WHERE source = 'gisekibris' AND hidden_at IS NOT NULL) THEN
    RAISE EXCEPTION 'ABORTING: a hidden Gişe event has no hidden_reason and was not moved back.';
  END IF;
END $left$;

-- ─── 2. the reminder ledger ──────────────────────────────────────────────────────────────────────
DELETE FROM public.event_reminder_sends WHERE kind = 'plan_check';
ALTER TABLE public.event_reminder_sends DROP CONSTRAINT event_reminder_sends_kind_check;
ALTER TABLE public.event_reminder_sends ADD CONSTRAINT event_reminder_sends_kind_check CHECK (kind IN ('day_before', 'three_hours', 'off_sale'));

-- ─── 3. drop what 20261310 added ─────────────────────────────────────────────────────────────────
DROP FUNCTION public.gise_feed_record(text[], jsonb, boolean);
DROP FUNCTION public.event_reminder_gise_state();
DROP FUNCTION public.event_reminder_gise_mark_sent(uuid[]);
DROP FUNCTION public.admin_hide_event(uuid, text);
DROP FUNCTION public.admin_show_event(uuid);
DROP FUNCTION public.admin_gise_hidden_events(text);
DROP FUNCTION public.my_event_plans_v2();

-- ─── 4. event_off_sale and event_public_card back to their previous bodies ───────────────────────
CREATE OR REPLACE FUNCTION private.event_off_sale(e public.events)
RETURNS boolean
LANGUAGE sql
STABLE
SET search_path = public, pg_temp
AS $fn$
  SELECT e.status = 'cancelled'
      OR COALESCE(
           e.source = 'gisekibris'
           AND e.last_seen_at < (SELECT max(x.last_seen_at) FROM public.events x WHERE x.source = 'gisekibris') - interval '20 hours',
           false)
$fn$;
COMMENT ON FUNCTION private.event_off_sale(public.events) IS
  'True for a cancelled event, or a gisekibris event more than 20 h older than the newest gisekibris last_seen_at. '
  'Owner-only. See 20261261_event_going.sql.';

DROP FUNCTION public.event_public_card(uuid);
CREATE FUNCTION public.event_public_card(p_id uuid)
RETURNS TABLE (
  id uuid, title text, start_date timestamptz, end_date timestamptz, location text, image text, category text,
  price_text text, price_from numeric, ticket_url text, going_count integer, ended boolean,
  is_organiser boolean, cancelled boolean, is_free boolean, price_amount numeric, price_currency text, is_nightlife boolean
)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $fn$
  -- organiser (20261290)
  SELECT e.id, e.title, e.start_date, e.end_date, e.location,
         CASE WHEN e.source = 'organizer' AND x.ended THEN NULL ELSE COALESCE(NULLIF(e.images[1], ''), e.source_image_url) END,
         e.category, e.price_text, e.price_from,
         CASE WHEN x.ended THEN NULL ELSE e.ticket_url END,
         CASE WHEN x.ended THEN NULL ELSE public.event_going_count(e.id) END,
         x.ended,
         e.source = 'organizer', e.status = 'cancelled', e.is_free, e.price_amount, e.price_currency, e.is_nightlife
    FROM public.events e
   CROSS JOIN LATERAL (SELECT (now() >= public.event_listed_until(e) OR private.event_off_sale(e)) AS ended) x
   WHERE e.id = p_id AND e.status IN ('approved', 'cancelled')
     AND e.hidden_at IS NULL
     AND (NOT e.is_test OR public.i_am_event_tester())
     AND (NOT e.is_nightlife OR public.can_see_nightlife())
$fn$;
DO $card$
DECLARE g text; v_cmt text := nullif(current_setting('mig1311.card_comment'), ''); v_want text[]; v_have text[];
BEGIN
  EXECUTE 'REVOKE ALL ON FUNCTION public.event_public_card(uuid) FROM PUBLIC, anon, authenticated, service_role';
  FOREACH g IN ARRAY string_to_array(current_setting('mig1311.card_grantees'), ',') LOOP
    IF g <> '' THEN EXECUTE format('GRANT EXECUTE ON FUNCTION public.event_public_card(uuid) TO %s', CASE WHEN g = 'PUBLIC' THEN 'PUBLIC' ELSE quote_ident(g) END); END IF;
  END LOOP;
  IF v_cmt IS NOT NULL THEN EXECUTE format('COMMENT ON FUNCTION public.event_public_card(uuid) IS %L', v_cmt); END IF;
  SELECT array_agg(x ORDER BY x) INTO v_have FROM (SELECT a::text AS x FROM pg_proc p, unnest(coalesce(p.proacl, ARRAY[]::aclitem[])) a WHERE p.oid = 'public.event_public_card(uuid)'::regprocedure) q;
  SELECT array_agg(x ORDER BY x) INTO v_want FROM unnest(string_to_array(current_setting('mig1311.card_acl'), '|')) x WHERE x <> '';
  IF v_have IS DISTINCT FROM v_want THEN RAISE EXCEPTION 'event_public_card ACL was not restored exactly: now %, before %', v_have, v_want; END IF;
  IF coalesce(obj_description('public.event_public_card(uuid)'::regprocedure, 'pg_proc'), '') IS DISTINCT FROM coalesce(v_cmt, '') THEN
    RAISE EXCEPTION 'event_public_card comment was not restored exactly';
  END IF;
END $card$;

-- ─── 5. the tables, the helpers, the switch ──────────────────────────────────────────────────────
DROP TABLE private.gise_admin_notices;
DROP TABLE private.gise_feed_absence;
DROP TABLE private.gise_hide_moved;
DROP FUNCTION private.event_counts_cancelled(public.events);
DROP FUNCTION private.gise_hide_live();
DROP TABLE public.gise_hide_settings;
DROP FUNCTION private.tr_fold(text);
DROP FUNCTION private.gise_hide_at(text);
DROP FUNCTION private.gise_hide_recognised(text);
DROP FUNCTION private.gise_hide_kind(text);

-- ═══ VERIFICATION — inside the transaction ═══════════════════════════════════════════════════════
DO $chk$
DECLARE
  v_off_old constant text := 'd92f10c54e6f8ab8884c43ed6f8bcdf2';
  v_card_old constant text := '0f08bcd6560f9176190ca4e5563678be';
  v_n int;
BEGIN
  IF (SELECT md5(p.prosrc) FROM pg_proc p WHERE p.oid = to_regprocedure('private.event_off_sale(public.events)')) IS DISTINCT FROM v_off_old THEN
    RAISE EXCEPTION 'UNDO_GISE_HIDE: event_off_sale is not the 20261261 body again';
  END IF;
  IF (SELECT md5(p.prosrc) FROM pg_proc p WHERE p.oid = to_regprocedure('public.event_public_card(uuid)')) IS DISTINCT FROM v_card_old THEN
    RAISE EXCEPTION 'UNDO_GISE_HIDE: event_public_card is not the 20261290 body again';
  END IF;
  IF (SELECT cardinality(p.proargnames) FROM pg_proc p WHERE p.oid = 'public.event_public_card(uuid)'::regprocedure) IS DISTINCT FROM 19 THEN
    RAISE EXCEPTION 'UNDO_GISE_HIDE: event_public_card must have 18 output columns again';
  END IF;
  SELECT count(*) INTO v_n FROM pg_proc p WHERE (p.pronamespace = 'public'::regnamespace AND p.proname IN ('gise_feed_record', 'event_reminder_gise_state', 'event_reminder_gise_mark_sent',
           'admin_hide_event', 'admin_show_event', 'admin_gise_hidden_events', 'my_event_plans_v2'))
        OR (p.pronamespace = 'private'::regnamespace AND p.proname IN ('event_counts_cancelled', 'gise_hide_live', 'gise_hide_kind', 'gise_hide_recognised', 'gise_hide_at', 'tr_fold'));
  IF v_n <> 0 THEN RAISE EXCEPTION 'UNDO_GISE_HIDE: % 20261310 functions are still there', v_n; END IF;
  IF to_regclass('public.gise_hide_settings') IS NOT NULL OR to_regclass('private.gise_feed_absence') IS NOT NULL OR to_regclass('private.gise_admin_notices') IS NOT NULL
     OR to_regclass('private.gise_hide_moved') IS NOT NULL THEN RAISE EXCEPTION 'UNDO_GISE_HIDE: a 20261310 table is still there'; END IF;
  IF EXISTS (SELECT 1 FROM public.events WHERE source = 'gisekibris' AND hidden_at IS NOT NULL) THEN RAISE EXCEPTION 'UNDO_GISE_HIDE: a Gişe event is still hidden by hidden_at'; END IF;
  IF (SELECT pg_get_constraintdef(c.oid) FROM pg_constraint c WHERE c.conname = 'event_reminder_sends_kind_check' AND c.conrelid = 'public.event_reminder_sends'::regclass) LIKE '%plan_check%' THEN
    RAISE EXCEPTION 'UNDO_GISE_HIDE: the kind check still has plan_check';
  END IF;
END $chk$;

DELETE FROM public.schema_migrations_applied WHERE filename = '20261310_events_gise_hide.sql';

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
VALUES ('20261311_undo_events_gise_hide.sql', '38f2b6ab136af8bed2e6af45a9d82e1335c8965318c8d64953e661a440acf443')
ON CONFLICT (filename) DO UPDATE
  SET checksum = excluded.checksum, applied_at = now(), applied_by = current_user;
-- ─── ledger:stamp:end ────────────────────────────────────────────────
COMMIT;

RESET ROLE;

NOTIFY pgrst, 'reload schema';
