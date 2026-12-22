-- ═══════════════════════════════════════════════════════════════════════════
-- 20261322 — UNDO of 20261321 (Yeme-İçme: automatic WhatsApp orders, database half)
-- ═══════════════════════════════════════════════════════════════════════════
-- ledger:undo-of 20261321_eatery_auto_orders.sql
--
-- ⚠ HELD: NEVER APPLIED, NOT PART OF A RELEASE. Written and kept so that taking 20261321 back out is ONE approval. Apply it only on Berke's explicit go.
--
-- WHAT IT DOES: unschedules the cron jobs eatery-order-send and purge-eatery-order-contacts and deletes their two data_jobs rows (with their run records and watchdog state); drops the wake trigger, the auto_order_enabled guard trigger on eatery_partners and the 17 functions
--   of 20261321 (ada_is_owner, eatery_auto_order_guard, place_eatery_order, eatery_order_fallback, admin_set_eatery_auto_order, admin_eatery_auto_orders, eatery_order_send_claim / _result, eatery_order_template_refused, eatery_order_confirm,
--   eatery_order_admin_alert, eatery_order_send_due / _due_ids / _sweep / _wake, eatery_order_contact_check, eatery_order_text); puts my_eatery_orders() back to its 20261193 body; drops the tables eatery_order_sends,
--   eatery_order_contacts and eatery_order_recipients (the send ledger, any contact rows and every recipient number go with them); drops eatery_orders.request_id and auto_result and eatery_partners.auto_order_enabled;
--   the column-level revokes on auto_order_enabled go with the column (the table had no client write privilege before either); the Vault secret ada_owner_user_id is NOT touched (it belongs to the owner, made by hand) and the audit rows in private.admin_audit stay (history, purged by their own 12-month job);
--   deletes the ledger row of 20261321 in the same transaction (so it can be applied again). create_eatery_order was never touched, so there is nothing to restore (its function text is asserted unchanged).
-- WHO CAN DO WHAT AFTER IT: exactly as before 20261321: guests and signed-in customers order through create_eatery_order and WhatsApp (wa.me); no automatic path, no contact data on the server.
-- IT REFUSES (nothing applied) unless: 20261321 is in the ledger; the Data jobs switch eatery-order-send is PAUSED (pause it first: nothing may be mid-send); no send is still sending / accepted / unknown / sent;
--   my_eatery_orders() is still 20261321's body (a later change is never overwritten).
-- ORDER: apply this file alone, after Berke's go; nothing else depends on 20261321.
-- ═══════════════════════════════════════════════════════════════════════════

SET ROLE postgres;

BEGIN;

SET LOCAL lock_timeout = '5s';

DO $pre$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.schema_migrations_applied WHERE filename = '20261321_eatery_auto_orders.sql') THEN
    RAISE EXCEPTION 'REFUSING: 20261321_eatery_auto_orders.sql is not recorded in the ledger, there is nothing to undo. Nothing applied.';
  END IF;
  IF to_regclass('public.eatery_order_sends') IS NULL OR to_regclass('public.eatery_order_contacts') IS NULL OR to_regclass('public.eatery_order_recipients') IS NULL
     OR to_regprocedure('public.place_eatery_order(uuid,jsonb,text,uuid,jsonb,jsonb)') IS NULL THEN
    RAISE EXCEPTION 'REFUSING: an object of 20261321 is missing (partly undone?). Nothing applied.';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.data_jobs WHERE key = 'eatery-order-send' AND paused) THEN
    RAISE EXCEPTION 'REFUSING: the Data jobs switch eatery-order-send is not paused. Pause it first. Nothing applied.';
  END IF;
  IF EXISTS (SELECT 1 FROM public.eatery_order_sends WHERE state IN ('sending', 'accepted', 'unknown', 'sent')) THEN
    RAISE EXCEPTION 'REFUSING: a send is still in flight. Wait until none is sending / accepted / unknown / sent. Nothing applied.';
  END IF;
  IF (SELECT p.prosrc NOT LIKE '%send_state%' FROM pg_proc p WHERE p.oid = to_regprocedure('public.my_eatery_orders()')) IS DISTINCT FROM false THEN
    RAISE EXCEPTION 'REFUSING: my_eatery_orders() is not the 20261321 body (changed since?). Nothing applied.';
  END IF;
  PERFORM set_config('ada.m1322_create_md5', md5(pg_get_functiondef(to_regprocedure('public.create_eatery_order(uuid,jsonb,text,text)'))), true);
END $pre$;

SELECT cron.unschedule('eatery-order-send') WHERE EXISTS (SELECT 1 FROM cron.job WHERE jobname = 'eatery-order-send');
SELECT cron.unschedule('purge-eatery-order-contacts') WHERE EXISTS (SELECT 1 FROM cron.job WHERE jobname = 'purge-eatery-order-contacts');

DO $d$
BEGIN
  IF to_regclass('public.data_jobs_alert_state') IS NOT NULL THEN
    EXECUTE 'DELETE FROM public.data_jobs_alert_state WHERE job_key IN (''eatery-order-send'', ''purge-eatery-order-contacts'')';
  END IF;
END $d$;
DELETE FROM public.data_job_runs WHERE job_key IN ('eatery-order-send', 'purge-eatery-order-contacts');
DELETE FROM public.data_jobs WHERE key IN ('eatery-order-send', 'purge-eatery-order-contacts');

DROP TRIGGER IF EXISTS zz_eatery_partners_auto_order_guard ON public.eatery_partners;
DROP FUNCTION IF EXISTS public.eatery_auto_order_guard();
DROP FUNCTION IF EXISTS public.ada_is_owner();
DROP TRIGGER IF EXISTS eatery_order_sends_wake ON public.eatery_order_sends;
DROP FUNCTION IF EXISTS public.eatery_order_send_wake();
DROP FUNCTION IF EXISTS public.eatery_order_send_sweep();
DROP FUNCTION IF EXISTS public.eatery_order_send_due();
DROP FUNCTION IF EXISTS public.eatery_order_send_due_ids();
DROP FUNCTION IF EXISTS public.eatery_order_confirm(bigint, text, text);
DROP FUNCTION IF EXISTS public.eatery_order_template_refused(bigint, text, text);
DROP FUNCTION IF EXISTS public.eatery_order_send_result(bigint, text, text, boolean, text, text);
DROP FUNCTION IF EXISTS public.eatery_order_send_claim(bigint);
DROP FUNCTION IF EXISTS public.eatery_order_admin_alert(text);
DROP FUNCTION IF EXISTS public.admin_eatery_auto_orders();
DROP FUNCTION IF EXISTS public.admin_set_eatery_auto_order(uuid, boolean, text);
DROP FUNCTION IF EXISTS public.eatery_order_fallback(text);
DROP FUNCTION IF EXISTS public.place_eatery_order(uuid, jsonb, text, uuid, jsonb, jsonb);
DROP FUNCTION IF EXISTS public.eatery_order_contact_check(text, jsonb);
DROP FUNCTION IF EXISTS public.eatery_order_text(jsonb, integer, boolean);

-- my_eatery_orders: the 20261193 body, byte for byte
CREATE OR REPLACE FUNCTION public.my_eatery_orders()
  RETURNS jsonb
  LANGUAGE plpgsql
  STABLE
  SECURITY DEFINER
  SET search_path = public, pg_temp
AS $fn$
DECLARE
  v_uid uuid := auth.uid();
  v_res jsonb;
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION USING ERRCODE = 'P0001', MESSAGE = 'not_authenticated';
  END IF;
  SELECT COALESCE(jsonb_agg(x.j ORDER BY x.created_at DESC, x.code), '[]'::jsonb) INTO v_res
    FROM (SELECT o.created_at, o.code,
                 jsonb_build_object(
                   'code',           o.code,
                   'partner_id',     o.partner_id,
                   'partner_name',   p.name,
                   'total',          o.total,
                   'currency',       o.currency,
                   'created_at',     o.created_at,
                   'fulfilment',     o.fulfilment,
                   'order_status',   o.status,
                   'status_at',      o.status_at,
                   'cancel_reason',  o.cancel_reason,
                   'is_test',        o.is_test,
                   'status_enabled', p.order_status_enabled,
                   'status_open',    (now() < o.created_at + interval '12 hours' AND o.status NOT IN ('on_the_way','ready','cancelled')),
                   'notify_set',     (o.notify_token IS NOT NULL)) AS j
            FROM public.eatery_orders o
            JOIN public.eatery_partners p ON p.id = o.partner_id
           WHERE o.created_by = v_uid AND o.created_at > now() - interval '24 hours'
           ORDER BY o.created_at DESC, o.code
           LIMIT 20) x;
  RETURN v_res;
END;
$fn$;
ALTER FUNCTION public.my_eatery_orders() OWNER TO postgres;
REVOKE EXECUTE ON FUNCTION public.my_eatery_orders() FROM PUBLIC, anon, authenticated;
GRANT  EXECUTE ON FUNCTION public.my_eatery_orders() TO authenticated;
COMMENT ON FUNCTION public.my_eatery_orders() IS
  'The caller''s OWN eatery orders (created_by = auth.uid()) of the last 24 hours, newest first, max 20: code, partner_id, partner_name, total, currency, created_at, fulfilment, order_status, status_at, cancel_reason, is_test, status_enabled, status_open, notify_set. Never counts a view, never returns the push token. authenticated only (guests included). 20261193.';

DROP TABLE IF EXISTS public.eatery_order_sends;
DROP TABLE IF EXISTS public.eatery_order_contacts;
DROP TABLE IF EXISTS public.eatery_order_recipients;
ALTER TABLE public.eatery_orders DROP COLUMN IF EXISTS request_id;
ALTER TABLE public.eatery_orders DROP COLUMN IF EXISTS auto_result;
ALTER TABLE public.eatery_partners DROP COLUMN IF EXISTS auto_order_enabled;

DELETE FROM public.schema_migrations_applied WHERE filename = '20261321_eatery_auto_orders.sql';

-- verification:begin
DO $chk$
DECLARE
  v_n int;
BEGIN
  IF to_regclass('public.eatery_order_sends') IS NOT NULL OR to_regclass('public.eatery_order_contacts') IS NOT NULL OR to_regclass('public.eatery_order_recipients') IS NOT NULL THEN
    RAISE EXCEPTION 'UNDO: a table of 20261321 is still there.';
  END IF;
  SELECT count(*) INTO v_n FROM pg_proc p WHERE p.pronamespace = 'public'::regnamespace AND p.proname IN ('place_eatery_order', 'eatery_order_fallback', 'admin_set_eatery_auto_order', 'admin_eatery_auto_orders',
         'eatery_order_send_claim', 'eatery_order_send_result', 'eatery_order_template_refused', 'eatery_order_confirm', 'eatery_order_admin_alert', 'eatery_order_send_due', 'eatery_order_send_due_ids',
         'eatery_order_send_sweep', 'eatery_order_send_wake', 'eatery_order_contact_check', 'eatery_order_text', 'ada_is_owner', 'eatery_auto_order_guard');
  IF v_n IS DISTINCT FROM 0 THEN
    RAISE EXCEPTION 'UNDO: % function(s) of 20261321 are still there.', v_n;
  END IF;
  IF EXISTS (SELECT 1 FROM pg_trigger WHERE tgname IN ('zz_eatery_partners_auto_order_guard', 'eatery_order_sends_wake') AND NOT tgisinternal) THEN
    RAISE EXCEPTION 'UNDO: a trigger of 20261321 is still there.';
  END IF;
  IF EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = 'public' AND ((table_name = 'eatery_orders' AND column_name IN ('request_id', 'auto_result'))
                                                                                         OR (table_name = 'eatery_partners' AND column_name = 'auto_order_enabled'))) THEN
    RAISE EXCEPTION 'UNDO: a column of 20261321 is still there.';
  END IF;
  IF EXISTS (SELECT 1 FROM cron.job WHERE jobname IN ('eatery-order-send', 'purge-eatery-order-contacts'))
     OR EXISTS (SELECT 1 FROM public.data_jobs WHERE key IN ('eatery-order-send', 'purge-eatery-order-contacts')) THEN
    RAISE EXCEPTION 'UNDO: a cron job or data_jobs row of 20261321 is still there.';
  END IF;
  IF (SELECT count(*) FROM pg_proc WHERE pronamespace = 'public'::regnamespace AND proname = 'my_eatery_orders') IS DISTINCT FROM 1
     OR (SELECT p.prosrc LIKE '%send_state%' OR p.prosrc NOT LIKE '%''notify_set'',     (o.notify_token IS NOT NULL))%' FROM pg_proc p WHERE p.oid = to_regprocedure('public.my_eatery_orders()')) THEN
    RAISE EXCEPTION 'UNDO: my_eatery_orders() is not the 20261193 body.';
  END IF;
  IF NOT has_function_privilege('authenticated', 'public.my_eatery_orders()', 'EXECUTE') OR has_function_privilege('anon', 'public.my_eatery_orders()', 'EXECUTE') THEN
    RAISE EXCEPTION 'UNDO: my_eatery_orders() EXECUTE is not authenticated only.';
  END IF;
  IF md5(pg_get_functiondef(to_regprocedure('public.create_eatery_order(uuid,jsonb,text,text)'))) IS DISTINCT FROM current_setting('ada.m1322_create_md5', true) THEN
    RAISE EXCEPTION 'UNDO: create_eatery_order changed.';
  END IF;
END $chk$;
-- verification:end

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
VALUES ('20261322_undo_eatery_auto_orders.sql', 'f6e5218aff1c5640f20bdfbb3152bbd81f806815a185c00fbbecda2d5cd7a69f')
ON CONFLICT (filename) DO UPDATE
  SET checksum = excluded.checksum, applied_at = now(), applied_by = current_user;
-- ─── ledger:stamp:end ────────────────────────────────────────────────
COMMIT;

RESET ROLE;

NOTIFY pgrst, 'reload schema';
