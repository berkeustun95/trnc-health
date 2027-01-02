-- ═══════════════════════════════════════════════════════════════════════════
-- 20261288 — admin_swap_duty(): the admin "Swap duty list entry" write, server side
-- ═══════════════════════════════════════════════════════════════════════════
--
-- WHY. duty_list has RLS on and ONE policy, a SELECT for authenticated (probe #787). The admin screen's direct UPDATE
-- therefore matched 0 rows with no error, and admin-push then announced the row's UNCHANGED name to every customer.
-- No UPDATE policy is added here, on purpose: a policy would let any admin session rewrite any roster column on any row.
-- Instead one DEFINER function does exactly what the hand-written swaps did (20261107, 20261114, 20261287): change
-- name, address and phone of ONE row, copying address and phone from the pharmacy's latest roster row in the SAME
-- region that has a phone; date, region and hours stay.
--
-- WHAT IS ADDED
--   public.duty_swaps                audit log of every swap (also what the admin-push edge function reads to verify a
--                                    duty_swap push). Keeps the overwritten name, address and phone, so a swap can always
--                                    be undone; region is nullable like duty_list.region. duty_list_id has NO foreign key (the roster is reloaded) and
--                                    admin_id has NO foreign key (an FK from an audit table broke account deletion before).
--   public.admin_swap_duty(uuid,text)            DEFINER, VOLATILE. The write. Returns jsonb.
--   public.admin_duty_swap_candidates(uuid)      DEFINER, STABLE. The picker list. Returns a table.
--
-- admin_swap_duty RETURNS (never raises for a business refusal)
--   {"ok": false, "error": "<code>"}   code = bad_request | not_found | same_pharmacy | already_on_duty | wrong_region
--                                             | no_roster_phone | unknown_pharmacy
--   {"ok": true, "swap_id", "old_name", "coords_missing", "row": {id, duty_date, region, name, address, phone, open_from, open_until}}
--   A caller who is not a signed-in, non-guest admin gets an exception 'not_admin' (SQLSTATE 42501), before anything is read.
--   coords_missing = true when pharmacy_coords has no pin the duty screen would use for the new name in the row's region
--   (same key, same region gate, non-null lat/lng as utils/dutyFacilityMatch.js buildCoordsIndex / dutyRowCoords). Never invented.
--
-- WHO CAN READ / WRITE WHAT, IN PLAIN ENGLISH
--   duty_swaps: nobody but the service role (which may SELECT). RLS is ON, ZERO policies, every privilege is revoked
--     from PUBLIC, anon and authenticated, admins-in-the-app included. Only admin_swap_duty (owner postgres) writes it.
--   admin_swap_duty / admin_duty_swap_candidates: EXECUTE for authenticated only (not anon, not PUBLIC); the body refuses
--     guests and non-admins with 42501. The candidates function reads duty_list and pharmacy_coords, which any signed-in
--     user can already read; it exposes nothing new. DEFINER (not INVOKER) because pharmacy_name_key()'s grants are not
--     in the repo and an INVOKER caller would depend on them; the function is read-only and gated.
--   duty_list keeps exactly its one SELECT policy; this file asserts that.
--
-- The function writes no notifications, so the 1066_notification_type writer count is unchanged.
-- Prints no user ids and no user-row counts.
--
-- Apply: supabase-migrate (dry first). Not applied until Berke's go.
-- ═══════════════════════════════════════════════════════════════════════════

SET ROLE postgres;

BEGIN;

SET LOCAL lock_timeout = '5s';

CREATE TABLE IF NOT EXISTS public.duty_swaps (
  id           uuid        NOT NULL DEFAULT gen_random_uuid(),
  duty_list_id uuid        NOT NULL,
  duty_date    date        NOT NULL,
  region       text,
  old_name     text        NOT NULL,
  old_address  text,
  old_phone    text,
  new_name     text        NOT NULL,
  admin_id     uuid        NOT NULL,
  created_at   timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT duty_swaps_pkey PRIMARY KEY (id)
);

CREATE INDEX IF NOT EXISTS duty_swaps_row_created_idx ON public.duty_swaps (duty_list_id, created_at DESC);

COMMENT ON TABLE public.duty_swaps IS
  'Audit log of admin duty-list swaps, written only by admin_swap_duty(); read by the admin-push edge function (service_role) to verify a duty_swap push. RLS on, zero policies. No foreign keys on purpose (the roster is reloaded; account deletion). 20261288.';

ALTER TABLE public.duty_swaps ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE public.duty_swaps FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT ON TABLE public.duty_swaps TO service_role;

-- ─── The write ──────────────────────────────────────────────────────────────
CREATE OR REPLACE FUNCTION public.admin_swap_duty(p_duty_list_id uuid, p_new_name text)
  RETURNS jsonb
  LANGUAGE plpgsql
  VOLATILE
  SECURITY DEFINER
  SET search_path = public, pg_temp
AS $fn$
DECLARE
  v_date     date;
  v_t        public.duty_list%ROWTYPE;
  v_src      public.duty_list%ROWTYPE;
  v_new_key  text;
  v_before   int;
  v_after    int;
  v_changed  int;
  v_swap     uuid;
  v_row      public.duty_list%ROWTYPE;
  v_missing  boolean;
BEGIN
  IF auth.uid() IS NULL OR public.is_anonymous_session() OR NOT public.is_admin() THEN
    RAISE EXCEPTION 'not_admin' USING ERRCODE = '42501';
  END IF;

  IF p_duty_list_id IS NULL OR p_new_name IS NULL OR btrim(p_new_name) = '' THEN
    RETURN jsonb_build_object('ok', false, 'error', 'bad_request');
  END IF;

  SELECT d.duty_date INTO v_date FROM public.duty_list d WHERE d.id = p_duty_list_id;
  IF v_date IS NULL THEN
    RETURN jsonb_build_object('ok', false, 'error', 'not_found');
  END IF;

  -- Two swaps on one day serialise here; then the target row is locked and re-read.
  PERFORM pg_advisory_xact_lock(hashtext('duty_swap:' || v_date::text));
  SELECT * INTO v_t FROM public.duty_list d WHERE d.id = p_duty_list_id FOR UPDATE;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('ok', false, 'error', 'not_found');
  END IF;

  v_new_key := public.pharmacy_name_key(p_new_name);

  IF v_new_key IS NOT DISTINCT FROM public.pharmacy_name_key(v_t.name) THEN
    RETURN jsonb_build_object('ok', false, 'error', 'same_pharmacy');
  END IF;

  IF EXISTS (SELECT 1 FROM public.duty_list d
              WHERE d.duty_date = v_t.duty_date AND public.pharmacy_name_key(d.name) IS NOT DISTINCT FROM v_new_key) THEN
    RETURN jsonb_build_object('ok', false, 'error', 'already_on_duty');
  END IF;

  SELECT * INTO v_src FROM public.duty_list d
   WHERE d.name = p_new_name AND d.region IS NOT DISTINCT FROM v_t.region
     AND d.phone IS NOT NULL AND btrim(d.phone) <> ''
   ORDER BY d.duty_date DESC LIMIT 1;
  IF NOT FOUND THEN
    IF EXISTS (SELECT 1 FROM public.duty_list d WHERE d.name = p_new_name AND d.region IS NOT DISTINCT FROM v_t.region) THEN
      RETURN jsonb_build_object('ok', false, 'error', 'no_roster_phone');
    ELSIF EXISTS (SELECT 1 FROM public.duty_list d WHERE d.name = p_new_name) THEN
      RETURN jsonb_build_object('ok', false, 'error', 'wrong_region');
    ELSE
      RETURN jsonb_build_object('ok', false, 'error', 'unknown_pharmacy');
    END IF;
  END IF;

  SELECT count(*) INTO v_before FROM public.duty_list d WHERE d.duty_date = v_t.duty_date;

  UPDATE public.duty_list d SET name = v_src.name, address = v_src.address, phone = v_src.phone
   WHERE d.id = v_t.id
   RETURNING * INTO v_row;
  GET DIAGNOSTICS v_changed = ROW_COUNT;

  SELECT count(*) INTO v_after FROM public.duty_list d WHERE d.duty_date = v_t.duty_date;
  IF v_changed IS DISTINCT FROM 1 OR v_after IS DISTINCT FROM v_before THEN
    RAISE EXCEPTION 'duty swap changed % row(s); day rows % -> %; rolled back', v_changed, v_before, v_after;
  END IF;

  INSERT INTO public.duty_swaps (duty_list_id, duty_date, region, old_name, old_address, old_phone, new_name, admin_id)
  VALUES (v_t.id, v_t.duty_date, v_t.region, v_t.name, v_t.address, v_t.phone, v_row.name, auth.uid())
  RETURNING id INTO v_swap;

  -- Same lookup the duty screen does first: pharmacy_coords by name key, non-null pin, region-gated
  -- (equal after NFC / whitespace collapse / trim, or 'Mesarya' for Üst / Alt Mesarya).
  v_missing := NOT EXISTS (
    SELECT 1 FROM public.pharmacy_coords c
     WHERE c.name_key = public.pharmacy_name_key(v_row.name) AND c.lat IS NOT NULL AND c.lng IS NOT NULL
       AND btrim(regexp_replace(normalize(COALESCE(c.region, ''), NFC), '\s+', ' ', 'g')) <> ''
       AND btrim(regexp_replace(normalize(COALESCE(v_row.region, ''), NFC), '\s+', ' ', 'g')) <> ''
       AND (btrim(regexp_replace(normalize(c.region, NFC), '\s+', ' ', 'g')) = btrim(regexp_replace(normalize(v_row.region, NFC), '\s+', ' ', 'g'))
            OR (btrim(regexp_replace(normalize(c.region, NFC), '\s+', ' ', 'g')) = 'Mesarya'
                AND btrim(regexp_replace(normalize(v_row.region, NFC), '\s+', ' ', 'g')) IN ('Üst Mesarya', 'Alt Mesarya'))));

  RETURN jsonb_build_object(
    'ok', true,
    'swap_id', v_swap,
    'old_name', v_t.name,
    'coords_missing', v_missing,
    'row', jsonb_build_object('id', v_row.id, 'duty_date', v_row.duty_date, 'region', v_row.region, 'name', v_row.name,
                              'address', v_row.address, 'phone', v_row.phone, 'open_from', v_row.open_from, 'open_until', v_row.open_until));
END;
$fn$;
ALTER FUNCTION public.admin_swap_duty(uuid, text) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.admin_swap_duty(uuid, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.admin_swap_duty(uuid, text) TO authenticated;
COMMENT ON FUNCTION public.admin_swap_duty(uuid, text) IS
  'Admin only (signed-in non-guest admin; anything else = 42501 not_admin). Swaps the pharmacy on ONE duty_list row: name, address and phone become those of the latest roster row of p_new_name in the same region that has a phone; date, region and hours stay. Business refusals return {ok:false,error} (bad_request, not_found, same_pharmacy, already_on_duty, wrong_region, no_roster_phone, unknown_pharmacy). Serialised per duty date; logs to duty_swaps. Returns {ok, swap_id, old_name, coords_missing, row}. 20261288.';

-- ─── The picker list ────────────────────────────────────────────────────────
CREATE OR REPLACE FUNCTION public.admin_duty_swap_candidates(p_duty_list_id uuid)
  RETURNS TABLE (name text, address text, phone text, last_duty_date date, has_coords boolean)
  LANGUAGE plpgsql
  STABLE
  SECURITY DEFINER
  SET search_path = public, pg_temp
AS $fn$
#variable_conflict use_column
BEGIN
  IF auth.uid() IS NULL OR public.is_anonymous_session() OR NOT public.is_admin() THEN
    RAISE EXCEPTION 'not_admin' USING ERRCODE = '42501';
  END IF;

  RETURN QUERY
  WITH tgt AS (
    SELECT t.duty_date AS t_date, t.region AS t_region FROM public.duty_list t WHERE t.id = p_duty_list_id
  ), on_day AS (
    SELECT public.pharmacy_name_key(o.name) AS k
      FROM public.duty_list o JOIN tgt ON o.duty_date = tgt.t_date
  ), latest AS (
    SELECT DISTINCT ON (l.name) l.name AS l_name, l.address AS l_address, l.phone AS l_phone, l.duty_date AS l_date
      FROM public.duty_list l JOIN tgt ON l.region IS NOT DISTINCT FROM tgt.t_region
     WHERE l.phone IS NOT NULL AND btrim(l.phone) <> ''
     ORDER BY l.name, l.duty_date DESC
  )
  SELECT lt.l_name, lt.l_address, lt.l_phone, lt.l_date,
         EXISTS (
           SELECT 1 FROM public.pharmacy_coords c, tgt
            WHERE c.name_key = public.pharmacy_name_key(lt.l_name) AND c.lat IS NOT NULL AND c.lng IS NOT NULL
              AND btrim(regexp_replace(normalize(COALESCE(c.region, ''), NFC), '\s+', ' ', 'g')) <> ''
              AND btrim(regexp_replace(normalize(COALESCE(tgt.t_region, ''), NFC), '\s+', ' ', 'g')) <> ''
              AND (btrim(regexp_replace(normalize(c.region, NFC), '\s+', ' ', 'g')) = btrim(regexp_replace(normalize(tgt.t_region, NFC), '\s+', ' ', 'g'))
                   OR (btrim(regexp_replace(normalize(c.region, NFC), '\s+', ' ', 'g')) = 'Mesarya'
                       AND btrim(regexp_replace(normalize(tgt.t_region, NFC), '\s+', ' ', 'g')) IN ('Üst Mesarya', 'Alt Mesarya')))
         )
    FROM latest lt
   WHERE NOT EXISTS (SELECT 1 FROM on_day od WHERE od.k IS NOT DISTINCT FROM public.pharmacy_name_key(lt.l_name))
   ORDER BY lt.l_name;
END;
$fn$;
ALTER FUNCTION public.admin_duty_swap_candidates(uuid) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.admin_duty_swap_candidates(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.admin_duty_swap_candidates(uuid) TO authenticated;
COMMENT ON FUNCTION public.admin_duty_swap_candidates(uuid) IS
  'Admin only (42501 otherwise). The swap picker: distinct roster pharmacies in the region of duty row p_duty_list_id that have a phone row, each with its latest phone row address / phone / date and whether a pharmacy_coords pin exists, excluding pharmacies already on duty that date. Read-only. Server side so a client read of duty_list does not hit the PostgREST row cap. 20261288.';

-- ─── Post-state ─────────────────────────────────────────────────────────────
DO $$
DECLARE
  v_fn     text;
  v_oid    oid;
  v_n      int;
  v_names  text;
  v_role   text;
  v_priv   text;
  v_state  text;
BEGIN
  FOREACH v_fn IN ARRAY ARRAY['public.admin_swap_duty(uuid,text)', 'public.admin_duty_swap_candidates(uuid)'] LOOP
    v_oid := to_regprocedure(v_fn);
    IF v_oid IS NULL THEN RAISE EXCEPTION 'post-state: % is missing. Rolled back.', v_fn; END IF;
    IF NOT (SELECT p.prosecdef FROM pg_proc p WHERE p.oid = v_oid) THEN
      RAISE EXCEPTION 'post-state: % is not SECURITY DEFINER. Rolled back.', v_fn;
    END IF;
    IF NOT COALESCE((SELECT p.proconfig @> ARRAY['search_path=public, pg_temp'] FROM pg_proc p WHERE p.oid = v_oid), false) THEN
      RAISE EXCEPTION 'post-state: % does not carry search_path = public, pg_temp. Rolled back.', v_fn;
    END IF;
    IF (SELECT pg_get_userbyid(p.proowner) FROM pg_proc p WHERE p.oid = v_oid) IS DISTINCT FROM 'postgres' THEN
      RAISE EXCEPTION 'post-state: % is not owned by postgres. Rolled back.', v_fn;
    END IF;
    IF has_function_privilege('anon', v_oid, 'EXECUTE')
       OR EXISTS (SELECT 1 FROM pg_proc p, LATERAL aclexplode(p.proacl) a WHERE p.oid = v_oid AND a.grantee = 0 AND a.privilege_type = 'EXECUTE') THEN
      RAISE EXCEPTION 'post-state: % is executable by anon or PUBLIC. Rolled back.', v_fn;
    END IF;
    IF NOT has_function_privilege('authenticated', v_oid, 'EXECUTE') THEN
      RAISE EXCEPTION 'post-state: authenticated cannot execute % (positive control). Rolled back.', v_fn;
    END IF;
    RAISE NOTICE 'post-state: % exists, DEFINER, search_path pinned, owner postgres, authenticated only', v_fn;
  END LOOP;

  -- The gate answers before anything is read: no JWT here, so auth.uid() is NULL and both calls must raise 42501.
  BEGIN
    PERFORM public.admin_swap_duty(gen_random_uuid(), 'x');
    RAISE EXCEPTION 'post-state: admin_swap_duty answered a caller with no session. Rolled back.';
  EXCEPTION WHEN insufficient_privilege THEN
    NULL;
  END;
  BEGIN
    PERFORM * FROM public.admin_duty_swap_candidates(gen_random_uuid());
    RAISE EXCEPTION 'post-state: admin_duty_swap_candidates answered a caller with no session. Rolled back.';
  EXCEPTION WHEN insufficient_privilege THEN
    NULL;
  END;

  -- duty_list: the FULL policy set is still exactly one SELECT policy (no UPDATE / INSERT / DELETE / ALL).
  SELECT count(*), string_agg(policyname || ':' || cmd, ', ' ORDER BY policyname)
    INTO v_n, v_names FROM pg_policies WHERE schemaname = 'public' AND tablename = 'duty_list';
  RAISE NOTICE 'duty_list policies: % (%)', v_n, v_names;
  IF v_n IS DISTINCT FROM 1
     OR EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'public' AND tablename = 'duty_list' AND cmd IS DISTINCT FROM 'SELECT') THEN
    RAISE EXCEPTION 'post-state: duty_list must keep exactly one SELECT policy; found %: %. Rolled back.', v_n, v_names;
  END IF;
  IF NOT COALESCE((SELECT relrowsecurity FROM pg_class WHERE oid = to_regclass('public.duty_list')), false) THEN
    RAISE EXCEPTION 'post-state: duty_list has RLS off. Rolled back.';
  END IF;

  -- duty_swaps: RLS on, zero policies, no client privilege; service_role may SELECT (positive control).
  IF NOT COALESCE((SELECT relrowsecurity FROM pg_class WHERE oid = to_regclass('public.duty_swaps')), false) THEN
    RAISE EXCEPTION 'post-state: duty_swaps has RLS off. Rolled back.';
  END IF;
  SELECT count(*), COALESCE(string_agg(policyname, ', '), '(none)') INTO v_n, v_names
    FROM pg_policies WHERE schemaname = 'public' AND tablename = 'duty_swaps';
  RAISE NOTICE 'duty_swaps policies: % (%)', v_n, v_names;
  IF v_n IS DISTINCT FROM 0 THEN RAISE EXCEPTION 'post-state: duty_swaps must carry ZERO policies; found %. Rolled back.', v_n; END IF;
  FOREACH v_role IN ARRAY ARRAY['anon', 'authenticated'] LOOP
    FOREACH v_priv IN ARRAY ARRAY['SELECT', 'INSERT', 'UPDATE', 'DELETE', 'TRUNCATE', 'REFERENCES', 'TRIGGER'] LOOP
      IF has_table_privilege(v_role, 'public.duty_swaps', v_priv) THEN
        RAISE EXCEPTION 'post-state: % holds % on duty_swaps. Rolled back.', v_role, v_priv;
      END IF;
    END LOOP;
    IF has_any_column_privilege(v_role, 'public.duty_swaps', 'SELECT,INSERT,UPDATE,REFERENCES') THEN
      RAISE EXCEPTION 'post-state: a duty_swaps column is reachable by %. Rolled back.', v_role;
    END IF;
  END LOOP;
  IF EXISTS (SELECT 1 FROM pg_class c, LATERAL aclexplode(c.relacl) a WHERE c.oid = to_regclass('public.duty_swaps') AND a.grantee = 0) THEN
    RAISE EXCEPTION 'post-state: duty_swaps is granted to PUBLIC. Rolled back.';
  END IF;
  IF NOT has_table_privilege('service_role', 'public.duty_swaps', 'SELECT') THEN
    RAISE EXCEPTION 'post-state: service_role lost SELECT on duty_swaps (positive control). Rolled back.';
  END IF;
  FOREACH v_priv IN ARRAY ARRAY['INSERT', 'UPDATE', 'DELETE', 'TRUNCATE'] LOOP
    IF has_table_privilege('service_role', 'public.duty_swaps', v_priv) THEN
      RAISE EXCEPTION 'post-state: service_role holds % on duty_swaps (want SELECT only). Rolled back.', v_priv;
    END IF;
  END LOOP;
  IF EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = to_regclass('public.duty_swaps') AND contype = 'f') THEN
    RAISE EXCEPTION 'post-state: duty_swaps has a foreign key (want none). Rolled back.';
  END IF;
  v_state := 'duty_swaps: RLS on, 0 policies, anon/authenticated no privilege, service_role SELECT only';
  RAISE NOTICE '%', v_state;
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
VALUES ('20261288_admin_swap_duty.sql', '01adca46e8aada1244a7df47f9ce3a393d4de149f3aff135a27015375db378e0')
ON CONFLICT (filename) DO UPDATE
  SET checksum = excluded.checksum, applied_at = now(), applied_by = current_user;
-- ─── ledger:stamp:end ────────────────────────────────────────────────
COMMIT;

RESET ROLE;
