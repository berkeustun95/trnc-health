-- ═══════════════════════════════════════════════════════════════════════════
-- 20261269 — home_services: an owner can no longer change is_partner (guard fix)
-- ═══════════════════════════════════════════════════════════════════════════
-- THE BUG. hs_guard_owner_update() (BEFORE UPDATE trigger on home_services, SECURITY INVOKER) stops a non-admin owner changing
-- owner_id, verified, rejection_reason and status, but not is_partner. authenticated has UPDATE on is_partner, hs_update_self lets an
-- owner update their own row, and hs_select_public shows rows with status = 'active' AND is_partner. So the owner of an already
-- active, non-partner row could make it public with a hand-made API call. New owners are impossible since self-registration closed
-- (hs_insert_self WITH CHECK (false), 20261012); this closes the door for any owner row that still exists.
--
-- THE CHANGE. One block added to the function, same shape as the status one:
--   IF NEW.is_partner IS DISTINCT FROM OLD.is_partner THEN RAISE EXCEPTION 'home_services: is_partner is admin-only'; END IF;
-- Everything else is the LIVE body, read from pg_get_functiondef on 2026-12-10 (the catalog is the authority, not the old file):
-- SECURITY INVOKER, the auth.uid() IS NULL refusal ('no system-context updates allowed') and the admin early return are unchanged.
-- The no-JWT refusal is NOT relaxed. So an update with no JWT is refused before and after this file; the positive control for the new
-- block is the ADMIN path (an existing admin's sub), and the self-test also asserts the no-JWT refusal is unchanged.
--
-- WHO CAN DO WHAT AFTER THIS FILE. home_services UPDATE: an owner (owner_id = auth.uid()) can edit their own row's other columns
-- exactly as before; owner_id, verified, rejection_reason, status and now is_partner are admin-only (trigger). Admin: everything.
-- No policy, grant or table changes; nobody gains access. Reading is unchanged.
--
-- SELF-TEST (inside this transaction, leaves nothing behind). It INSERTs a fixture row (owner_id NULL: no FK, no real row touched)
-- as postgres inside a subtransaction that ends in a sentinel exception, so the fixture and everything done to it roll back. The
-- trigger is what is under test and it fires for any role, so the test runs as postgres with request.jwt.claims set via
-- set_config(..., true) (transaction-local; cleared again before the end). Testing as `authenticated` would add RLS but would
-- need an owner row with a valid auth.users FK, i.e. a real or fabricated user, which this file will not create.
-- ═══════════════════════════════════════════════════════════════════════════

SET ROLE postgres;

BEGIN;

SET LOCAL lock_timeout = '5s';

-- ─── 0. Pre-flight: the trigger must be able to fire the new line, and the live body must be the one this file edits ───────────
DO $pre$
DECLARE
  v_def  text;
  v_tg   record;
BEGIN
  IF to_regclass('public.home_services') IS NULL OR to_regprocedure('public.hs_guard_owner_update()') IS NULL THEN
    RAISE EXCEPTION 'REFUSING: home_services or hs_guard_owner_update() is missing. Nothing applied.';
  END IF;

  SELECT g.tgenabled, g.tgtype, g.tgattr::text AS cols, g.tgfoid, pg_get_triggerdef(g.oid) AS def
    INTO v_tg
    FROM pg_trigger g
   WHERE g.tgrelid = 'public.home_services'::regclass AND g.tgname = 'hs_guard_owner_update' AND NOT g.tgisinternal;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'REFUSING: trigger hs_guard_owner_update is not on home_services. Nothing applied.';
  END IF;
  IF v_tg.tgfoid IS DISTINCT FROM to_regprocedure('public.hs_guard_owner_update()')
     OR v_tg.tgenabled IS DISTINCT FROM 'O'
     OR (v_tg.tgtype & 1) = 0          -- row-level
     OR (v_tg.tgtype & 2) = 0          -- BEFORE
     OR (v_tg.tgtype & 16) = 0         -- UPDATE
     OR v_tg.cols IS DISTINCT FROM '' THEN  -- no UPDATE OF column list (or the new line might never fire)
    RAISE EXCEPTION 'REFUSING: the trigger would not fire the new line (must be enabled, BEFORE UPDATE, FOR EACH ROW, no column list). Live definition: % (tgenabled=%). Nothing applied.',
      v_tg.def, v_tg.tgenabled;
  END IF;

  v_def := pg_get_functiondef(to_regprocedure('public.hs_guard_owner_update()'));
  IF v_def ILIKE '%is_partner%'
     OR v_def ILIKE '%SECURITY DEFINER%'
     OR v_def NOT LIKE '%IF auth.uid() IS NULL THEN%'
     OR v_def NOT LIKE '%no system-context updates allowed%'
     OR v_def NOT LIKE '%NEW.owner_id IS DISTINCT FROM OLD.owner_id%'
     OR v_def NOT LIKE '%NEW.verified IS DISTINCT FROM OLD.verified%'
     OR v_def NOT LIKE '%NEW.rejection_reason IS DISTINCT FROM OLD.rejection_reason%'
     OR v_def NOT LIKE '%NEW.status IS DISTINCT FROM OLD.status%' THEN
    RAISE EXCEPTION 'REFUSING: the live hs_guard_owner_update() is not the body this file was written against (drift since 2026-12-10, or already fixed). Nothing applied.';
  END IF;
END $pre$;

-- ─── 1. The function: the live body plus ONE block ──────────────────────────────────────────────────────────────────────────
CREATE OR REPLACE FUNCTION public.hs_guard_owner_update()
 RETURNS trigger
 LANGUAGE plpgsql
AS $function$
DECLARE is_admin boolean;
BEGIN
  IF auth.uid() IS NULL THEN
    RAISE EXCEPTION 'home_services: no system-context updates allowed';
  END IF;

  SELECT EXISTS(SELECT 1 FROM profiles WHERE id = auth.uid() AND role = 'admin')
    INTO is_admin;
  IF is_admin THEN
    RETURN NEW;
  END IF;

  IF NEW.owner_id IS DISTINCT FROM OLD.owner_id THEN
    RAISE EXCEPTION 'home_services: owner_id is immutable';
  END IF;

  IF NEW.verified IS DISTINCT FROM OLD.verified THEN
    RAISE EXCEPTION 'home_services: verified is admin-only';
  END IF;

  IF NEW.rejection_reason IS DISTINCT FROM OLD.rejection_reason THEN
    RAISE EXCEPTION 'home_services: rejection_reason is admin-only';
  END IF;

  IF NEW.status IS DISTINCT FROM OLD.status THEN
    RAISE EXCEPTION 'home_services: status is admin-only';
  END IF;

  IF NEW.is_partner IS DISTINCT FROM OLD.is_partner THEN
    RAISE EXCEPTION 'home_services: is_partner is admin-only';
  END IF;

  RETURN NEW;
END
$function$;

-- ─── 2. Self-test (rolls back its own fixture) ───────────────────────────────────────────────────────────────────────────
DO $test$
DECLARE
  v_admin    uuid;
  v_user     uuid := gen_random_uuid();
  v_id       uuid;
  v_msg      text;
  r1_msg     text;  -- owner flips is_partner
  r1_value   boolean;
  r2_ok      boolean := false;  -- admin flips is_partner
  r2_value   boolean;
  r3_ok      boolean := false;  -- owner edits a non-guarded column
  r3_name    text;
  r4_msg     text;  -- no JWT
BEGIN
  SELECT id INTO v_admin FROM public.profiles WHERE role = 'admin' ORDER BY id LIMIT 1;
  IF v_admin IS NULL THEN
    RAISE EXCEPTION 'SELF-TEST ABORTED: no admin profile exists, so the positive control cannot run. Nothing applied.';
  END IF;

  BEGIN
    PERFORM set_config('request.jwt.claims', '', true);
    INSERT INTO public.home_services (owner_id, name, phone, district, coverage_districts, service_types)
    VALUES (NULL, 'zz guard self-test', '+90 000 000 0000', 'nicosia', ARRAY['nicosia'], ARRAY['handyman'])
    RETURNING id INTO v_id;

    -- (1) a non-admin cannot change is_partner
    PERFORM set_config('request.jwt.claims', json_build_object('sub', v_user)::text, true);
    BEGIN
      UPDATE public.home_services SET is_partner = true WHERE id = v_id;
      r1_msg := '<accepted>';
    EXCEPTION WHEN raise_exception THEN
      GET STACKED DIAGNOSTICS r1_msg = MESSAGE_TEXT;
    END;
    SELECT is_partner INTO r1_value FROM public.home_services WHERE id = v_id;

    -- (3) the same non-admin can still change a column the guard does not cover
    BEGIN
      UPDATE public.home_services SET name = 'zz guard self-test 2' WHERE id = v_id;
      r3_ok := true;
    EXCEPTION WHEN OTHERS THEN
      r3_ok := false;
    END;
    SELECT name INTO r3_name FROM public.home_services WHERE id = v_id;

    -- (2) positive control: an existing admin can change is_partner
    PERFORM set_config('request.jwt.claims', json_build_object('sub', v_admin)::text, true);
    BEGIN
      UPDATE public.home_services SET is_partner = true WHERE id = v_id;
      r2_ok := true;
    EXCEPTION WHEN OTHERS THEN
      r2_ok := false;
    END;
    SELECT is_partner INTO r2_value FROM public.home_services WHERE id = v_id;

    -- (4) no JWT at all: refused exactly as before this file
    PERFORM set_config('request.jwt.claims', '', true);
    BEGIN
      UPDATE public.home_services SET name = 'zz guard self-test 3' WHERE id = v_id;
      r4_msg := '<accepted>';
    EXCEPTION WHEN raise_exception THEN
      GET STACKED DIAGNOSTICS r4_msg = MESSAGE_TEXT;
    END;

    RAISE EXCEPTION 'guard self-test sentinel' USING ERRCODE = 'P0999';
  EXCEPTION WHEN SQLSTATE 'P0999' THEN
    NULL;  -- fixture and every change to it are rolled back; the variables above keep their values
  END;

  PERFORM set_config('request.jwt.claims', '', true);

  IF r1_msg IS DISTINCT FROM 'home_services: is_partner is admin-only' OR r1_value IS DISTINCT FROM false THEN
    RAISE EXCEPTION 'SELF-TEST FAILED (1): a non-admin is_partner flip answered "%" and is_partner afterwards = %', coalesce(r1_msg, '<null>'), coalesce(r1_value::text, '<null>');
  END IF;
  IF r3_ok IS NOT TRUE OR r3_name IS DISTINCT FROM 'zz guard self-test 2' THEN
    RAISE EXCEPTION 'SELF-TEST FAILED (3): a non-admin edit of an unguarded column did not go through (ok=%, name read back=%)', r3_ok, coalesce(r3_name, '<null>');
  END IF;
  IF r2_ok IS NOT TRUE OR r2_value IS DISTINCT FROM true THEN
    RAISE EXCEPTION 'SELF-TEST FAILED (2): the admin positive control did not flip is_partner (ok=%, value=%)', r2_ok, coalesce(r2_value::text, '<null>');
  END IF;
  IF r4_msg IS DISTINCT FROM 'home_services: no system-context updates allowed' THEN
    RAISE EXCEPTION 'SELF-TEST FAILED (4): a no-JWT update answered "%", expected the unchanged system-context refusal', coalesce(r4_msg, '<null>');
  END IF;
  IF EXISTS (SELECT 1 FROM public.home_services WHERE name LIKE 'zz guard self-test%') THEN
    RAISE EXCEPTION 'SELF-TEST FAILED: the fixture row was not rolled back';
  END IF;

  RAISE NOTICE 'hs_guard_owner_update self-test: non-admin is_partner flip refused, admin flip allowed, unguarded edit allowed, no-JWT still refused, fixture gone';
END $test$;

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
VALUES ('20261269_hs_guard_owner_is_partner.sql', '265b51332eeb20d24be9da469d553a8c47a171d7011a1633ea7ace86de00af64')
ON CONFLICT (filename) DO UPDATE
  SET checksum = excluded.checksum, applied_at = now(), applied_by = current_user;
-- ─── ledger:stamp:end ────────────────────────────────────────────────
COMMIT;

RESET ROLE;

NOTIFY pgrst, 'reload schema';

-- ─── Rollback (reference, not run) ───────────────────────────────────────────────────────────────────────────────────────────
--   Re-create hs_guard_owner_update() without the is_partner block (the live body of 2026-12-10, see supabase/probe results in the vault).
