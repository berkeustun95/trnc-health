-- ═══════════════════════════════════════════════════════════════════════════
-- 20261337 — Partner promo (Crunchy gift wheel): promo, consent and tap-count tables (database half)
-- ═══════════════════════════════════════════════════════════════════════════
--
-- ADDITIVE AND INERT. The one promo row is seeded is_active = false: nobody sees a card, no tap is counted. Switching it on
-- is a later, separate step (UPDATE public.partner_promos SET is_active = true WHERE key = 'crunchy-wheel'); switching it off
-- is the same line with false. Nothing here sends a push, adds a cron job or touches data_jobs.
--
-- ELIGIBILITY, one place: private.partner_offer_eligible(user) = a real account (auth.users.is_anonymous is not true) AND a
-- date of birth on the profile AND 18 or older on today's Asia/Famagusta date (private.is_adult_on, 20261164, the one home of
-- ADULT_AGE). No date of birth = not eligible. The push sender (a later file) must use this same function per recipient.
-- private.partner_offer_caller_eligible() is the same rule for the signed-in caller, and also refuses a session whose token
-- says it is a guest. Eligibility does not depend on profiles.role.
--
-- "LIVE", one place: private.partner_promo_live(key) = the promo row is_active AND its eatery is itself active.
--
-- WHO CAN READ / WRITE WHAT (plain English)
--   partner_promos          which promo exists, its partner, its link and on/off. RLS on, ZERO policies, no privilege of any kind
--                           for PUBLIC, anon, authenticated or service_role. Only the database owner and the functions below.
--   partner_offer_consents  one row per person who was asked about partner offers, and when they said yes. Same: no policy, no
--                           privilege. A person reads and changes ONLY their own row, only through the functions. Deleting the
--                           account deletes the row (foreign key to auth.users ON DELETE CASCADE).
--   partner_promo_taps      how many times the card was tapped, per day and place. Numbers only, no person. Same: no policy,
--                           no privilege.
--   partner_promo_for_me, my_partner_offers, set_partner_offers, mark_partner_offers_asked, record_partner_promo_tap:
--                           EXECUTE for authenticated only (which includes guests; each checks eligibility itself). anon,
--                           service_role and PUBLIC have none.
--     partner_promo_for_me       tells the caller whether the promo is live and whether they are eligible; the link and eatery id
--                                are returned only when both are true.
--     my_partner_offers          the caller's own switch state. An ineligible caller gets three falses.
--     set_partner_offers         the caller turns THEIR OWN partner offers on or off; refused when not eligible.
--     mark_partner_offers_asked  records that the caller was asked once; refused when not eligible.
--     record_partner_promo_tap   adds 1 to today's count; does nothing unless the promo is live and the caller is eligible.
--   private.partner_offer_eligible / partner_offer_caller_eligible / partner_promo_live: owner only (no API role).
--
-- Public logs: no user totals, ids or names are printed; every RAISE text is a fixed phrase.
-- Apply: supabase-migrate (needs 20261164). No dependency on 20261324. Held undo: 20261338_undo_partner_promos.sql (never
-- part of a release).
-- ═══════════════════════════════════════════════════════════════════════════

SET ROLE postgres;

BEGIN;

SET LOCAL lock_timeout = '5s';

-- ─── Pre-state ──────────────────────────────────────────────────────────────
DO $$
BEGIN
  IF to_regprocedure('private.is_adult_on(date,date)') IS NULL OR to_regprocedure('public.is_anonymous_session()') IS NULL THEN
    RAISE EXCEPTION 'REFUSING: a function this file relies on is missing (20261164 / 20260714). Nothing applied.';
  END IF;
  IF to_regclass('public.eatery_partners') IS NULL OR to_regclass('public.profiles') IS NULL OR to_regclass('auth.users') IS NULL THEN
    RAISE EXCEPTION 'REFUSING: a table this file needs is missing. Nothing applied.';
  END IF;
  IF (SELECT count(*) FROM public.eatery_partners WHERE slug = 'crunchy-express') IS DISTINCT FROM 1 THEN
    RAISE EXCEPTION 'REFUSING: the promo partner is not found exactly once. Nothing applied.';
  END IF;
  IF to_regclass('public.partner_promos') IS NOT NULL OR to_regclass('public.partner_offer_consents') IS NOT NULL
     OR to_regclass('public.partner_promo_taps') IS NOT NULL
     OR EXISTS (SELECT 1 FROM pg_proc WHERE proname IN ('partner_offer_eligible', 'partner_offer_caller_eligible', 'partner_promo_live',
                  'partner_promo_for_me', 'my_partner_offers', 'set_partner_offers', 'mark_partner_offers_asked', 'record_partner_promo_tap')) THEN
    RAISE EXCEPTION 'REFUSING: an object of this file already exists. Nothing applied.';
  END IF;
END $$;

-- ─── Tables ─────────────────────────────────────────────────────────────────
CREATE TABLE public.partner_promos (
  key       text    NOT NULL,
  eatery_id uuid    NOT NULL,
  url       text    NOT NULL,
  is_active boolean NOT NULL DEFAULT false,
  CONSTRAINT partner_promos_pkey PRIMARY KEY (key),
  CONSTRAINT partner_promos_eatery_id_fkey FOREIGN KEY (eatery_id) REFERENCES public.eatery_partners(id) ON DELETE CASCADE,
  CONSTRAINT partner_promos_url_check CHECK (url ~ '^https://[^[:space:]]+$')
);

CREATE TABLE public.partner_offer_consents (
  user_id     uuid NOT NULL,
  opted_in_at timestamptz,
  asked_at    timestamptz,
  CONSTRAINT partner_offer_consents_pkey PRIMARY KEY (user_id),
  CONSTRAINT partner_offer_consents_user_id_fkey FOREIGN KEY (user_id) REFERENCES auth.users(id) ON DELETE CASCADE
);

-- No foreign key to partner_promos on purpose: the counts are history and outlive a removed promo.
CREATE TABLE public.partner_promo_taps (
  promo_key text    NOT NULL,
  day       date    NOT NULL,
  surface   text    NOT NULL,
  taps      integer NOT NULL,
  CONSTRAINT partner_promo_taps_pkey PRIMARY KEY (promo_key, day, surface),
  CONSTRAINT partner_promo_taps_surface_check CHECK (surface IN ('eatery', 'home', 'push')),
  CONSTRAINT partner_promo_taps_taps_check CHECK (taps >= 0)
);

-- RLS on with no policy at all = no client row access; the REVOKE also removes Supabase's default table grants.
ALTER TABLE public.partner_promos ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.partner_offer_consents ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.partner_promo_taps ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.partner_promos, public.partner_offer_consents, public.partner_promo_taps FROM PUBLIC, anon, authenticated, service_role;

INSERT INTO public.partner_promos (key, eatery_id, url, is_active)
SELECT 'crunchy-wheel', p.id,
       'https://crunchyexpress.com/sans-carki/?utm_source=ada&utm_medium=app&utm_campaign=sans_carki', false
  FROM public.eatery_partners p WHERE p.slug = 'crunchy-express';

-- ─── Rule helpers (owner only) ──────────────────────────────────────────────
CREATE FUNCTION private.partner_offer_eligible(p_user uuid)
  RETURNS boolean
  LANGUAGE sql
  STABLE
  SECURITY DEFINER
  SET search_path = ''
AS $fn$
  SELECT COALESCE((SELECT u.is_anonymous IS NOT TRUE
                          AND private.is_adult_on(p.date_of_birth, (now() AT TIME ZONE 'Asia/Famagusta')::date)
                     FROM auth.users u
                     JOIN public.profiles p ON p.id = u.id
                    WHERE u.id = p_user), false)
$fn$;

CREATE FUNCTION private.partner_offer_caller_eligible()
  RETURNS boolean
  LANGUAGE sql
  STABLE
  SECURITY DEFINER
  SET search_path = ''
AS $fn$
  SELECT auth.uid() IS NOT NULL
     AND NOT public.is_anonymous_session()
     AND private.partner_offer_eligible(auth.uid())
$fn$;

CREATE FUNCTION private.partner_promo_live(p_key text)
  RETURNS boolean
  LANGUAGE sql
  STABLE
  SECURITY DEFINER
  SET search_path = ''
AS $fn$
  SELECT EXISTS (SELECT 1 FROM public.partner_promos pp
                   JOIN public.eatery_partners e ON e.id = pp.eatery_id
                  WHERE pp.key = p_key AND pp.is_active AND e.is_active)
$fn$;

-- ─── RPCs ───────────────────────────────────────────────────────────────────
CREATE FUNCTION public.partner_promo_for_me(p_key text)
  RETURNS jsonb
  LANGUAGE plpgsql
  STABLE
  SECURITY DEFINER
  SET search_path = public, pg_temp
AS $fn$
DECLARE
  v_live boolean := private.partner_promo_live(p_key);
  v_ok   boolean := private.partner_offer_caller_eligible();
  v_url  text;
  v_id   uuid;
BEGIN
  IF v_live AND v_ok THEN
    SELECT pp.url, pp.eatery_id INTO v_url, v_id FROM public.partner_promos pp WHERE pp.key = p_key;
  END IF;
  RETURN jsonb_build_object('active', v_live, 'eligible', v_ok, 'url', v_url, 'eatery_id', v_id);
END;
$fn$;

CREATE FUNCTION public.my_partner_offers()
  RETURNS jsonb
  LANGUAGE plpgsql
  STABLE
  SECURITY DEFINER
  SET search_path = public, pg_temp
AS $fn$
DECLARE
  v_ok    boolean := private.partner_offer_caller_eligible();
  v_in    boolean := false;
  v_asked boolean := false;
BEGIN
  IF v_ok THEN
    SELECT c.opted_in_at IS NOT NULL, c.asked_at IS NOT NULL INTO v_in, v_asked
      FROM public.partner_offer_consents c WHERE c.user_id = auth.uid();
  END IF;
  RETURN jsonb_build_object('eligible', v_ok, 'opted_in', COALESCE(v_in, false), 'asked', COALESCE(v_asked, false));
END;
$fn$;

CREATE FUNCTION public.set_partner_offers(p_on boolean)
  RETURNS jsonb
  LANGUAGE plpgsql
  VOLATILE
  SECURITY DEFINER
  SET search_path = public, pg_temp
AS $fn$
BEGIN
  IF NOT private.partner_offer_caller_eligible() THEN RAISE EXCEPTION 'PARTNER_OFFERS_NOT_ELIGIBLE' USING ERRCODE = '42501'; END IF;
  IF p_on IS NULL THEN RAISE EXCEPTION 'PARTNER_OFFERS_BAD_INPUT' USING ERRCODE = '22023'; END IF;

  INSERT INTO public.partner_offer_consents AS c (user_id, opted_in_at, asked_at)
  VALUES (auth.uid(), CASE WHEN p_on THEN now() END, now())
  ON CONFLICT (user_id) DO UPDATE
     SET opted_in_at = excluded.opted_in_at, asked_at = COALESCE(c.asked_at, excluded.asked_at);
  RETURN public.my_partner_offers();
END;
$fn$;

CREATE FUNCTION public.mark_partner_offers_asked()
  RETURNS jsonb
  LANGUAGE plpgsql
  VOLATILE
  SECURITY DEFINER
  SET search_path = public, pg_temp
AS $fn$
BEGIN
  IF NOT private.partner_offer_caller_eligible() THEN RAISE EXCEPTION 'PARTNER_OFFERS_NOT_ELIGIBLE' USING ERRCODE = '42501'; END IF;

  INSERT INTO public.partner_offer_consents AS c (user_id, asked_at)
  VALUES (auth.uid(), now())
  ON CONFLICT (user_id) DO UPDATE SET asked_at = COALESCE(c.asked_at, excluded.asked_at);
  RETURN public.my_partner_offers();
END;
$fn$;

CREATE FUNCTION public.record_partner_promo_tap(p_key text, p_surface text)
  RETURNS void
  LANGUAGE plpgsql
  VOLATILE
  SECURITY DEFINER
  SET search_path = public, pg_temp
AS $fn$
BEGIN
  IF NOT private.partner_promo_live(p_key) OR NOT private.partner_offer_caller_eligible() THEN RETURN; END IF;

  INSERT INTO public.partner_promo_taps AS t (promo_key, day, surface, taps)
  VALUES (p_key, (now() AT TIME ZONE 'Asia/Famagusta')::date, p_surface, 1)
  ON CONFLICT (promo_key, day, surface) DO UPDATE SET taps = t.taps + 1;
END;
$fn$;

ALTER FUNCTION private.partner_offer_eligible(uuid)       OWNER TO postgres;
ALTER FUNCTION private.partner_offer_caller_eligible()    OWNER TO postgres;
ALTER FUNCTION private.partner_promo_live(text)           OWNER TO postgres;
ALTER FUNCTION public.partner_promo_for_me(text)          OWNER TO postgres;
ALTER FUNCTION public.my_partner_offers()                 OWNER TO postgres;
ALTER FUNCTION public.set_partner_offers(boolean)         OWNER TO postgres;
ALTER FUNCTION public.mark_partner_offers_asked()         OWNER TO postgres;
ALTER FUNCTION public.record_partner_promo_tap(text, text) OWNER TO postgres;

REVOKE ALL ON FUNCTION private.partner_offer_eligible(uuid), private.partner_offer_caller_eligible(), private.partner_promo_live(text),
                       public.partner_promo_for_me(text), public.my_partner_offers(), public.set_partner_offers(boolean),
                       public.mark_partner_offers_asked(), public.record_partner_promo_tap(text, text)
  FROM PUBLIC, anon, authenticated, service_role;
-- Signed-in sessions only (guests included: each function refuses them itself). The private helpers stay owner only.
GRANT EXECUTE ON FUNCTION public.partner_promo_for_me(text), public.my_partner_offers(), public.set_partner_offers(boolean),
                          public.mark_partner_offers_asked(), public.record_partner_promo_tap(text, text) TO authenticated;

COMMENT ON TABLE public.partner_promos IS
  'One row per partner promo: eatery, https link, on/off (off by default). No client access; read through partner_promo_for_me. 20261337.';
COMMENT ON TABLE public.partner_offer_consents IS
  'Partner offers: when a person was asked and when they opted in (NULL = off). Own row only, through the RPCs; deleted with the account. 20261337.';
COMMENT ON TABLE public.partner_promo_taps IS
  'Promo card taps per Famagusta day and place (eatery / home / push). Counts only, no person. 20261337.';
COMMENT ON FUNCTION private.partner_offer_eligible(uuid) IS
  'The one rule for partner offers: real account, date of birth present, 18+ on the Famagusta date. Every RPC and the push sender use it. 20261337.';

-- ═══ VERIFICATION — inside the transaction ══════════════════════════════════
DO $$
DECLARE
  t     text;
  v_f   record;
  v_n   int := 0;
BEGIN
  FOREACH t IN ARRAY ARRAY['partner_promos', 'partner_offer_consents', 'partner_promo_taps'] LOOP
    IF (SELECT relrowsecurity FROM pg_class WHERE oid = to_regclass('public.' || t)) IS DISTINCT FROM true THEN
      RAISE EXCEPTION 'RLS is not on for %. Rolled back.', t;
    END IF;
    IF EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'public' AND tablename = t) THEN
      RAISE EXCEPTION '% must have no policy. Rolled back.', t;
    END IF;
    IF EXISTS (SELECT 1 FROM unnest(ARRAY['anon', 'authenticated', 'service_role']) r
                WHERE has_table_privilege(r, 'public.' || t, 'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER')
                   OR has_any_column_privilege(r, 'public.' || t, 'SELECT,INSERT,UPDATE,REFERENCES'))
       OR EXISTS (SELECT 1 FROM pg_class c, aclexplode(c.relacl) a WHERE c.oid = to_regclass('public.' || t) AND a.grantee = 0) THEN
      RAISE EXCEPTION 'an API role or PUBLIC holds a privilege on %. Rolled back.', t;
    END IF;
  END LOOP;

  FOR v_f IN
    SELECT p.oid, p.oid::regprocedure::text AS sig, n.nspname, p.prosecdef, p.proacl FROM pg_proc p
      JOIN pg_namespace n ON n.oid = p.pronamespace
     WHERE p.proname IN ('partner_offer_eligible', 'partner_offer_caller_eligible', 'partner_promo_live',
             'partner_promo_for_me', 'my_partner_offers', 'set_partner_offers', 'mark_partner_offers_asked', 'record_partner_promo_tap')
  LOOP
    v_n := v_n + 1;
    IF v_f.prosecdef IS DISTINCT FROM true OR v_f.proacl IS NULL OR EXISTS (SELECT 1 FROM aclexplode(v_f.proacl) a WHERE a.grantee = 0)
       OR has_function_privilege('anon', v_f.oid, 'EXECUTE') OR has_function_privilege('service_role', v_f.oid, 'EXECUTE')
       OR has_function_privilege('authenticated', v_f.oid, 'EXECUTE') IS DISTINCT FROM (v_f.nspname = 'public') THEN
      RAISE EXCEPTION 'DEFINER or EXECUTE is wrong on %. Rolled back.', v_f.sig;
    END IF;
  END LOOP;
  IF v_n IS DISTINCT FROM 8 THEN
    RAISE EXCEPTION 'expected eight functions of this file. Rolled back.';
  END IF;

  IF (SELECT count(*) FROM public.partner_promos) IS DISTINCT FROM 1
     OR (SELECT count(*) FROM public.partner_promos pp JOIN public.eatery_partners e ON e.id = pp.eatery_id
          WHERE pp.key = 'crunchy-wheel' AND pp.is_active IS FALSE AND e.slug = 'crunchy-express') IS DISTINCT FROM 1 THEN
    RAISE EXCEPTION 'the promo is not the one inactive seeded row. Rolled back.';
  END IF;
END $$;

-- Behaviour, with four fabricated accounts, inside a subtransaction that a sentinel (SQLSTATE AD001) rolls back: nothing made
-- here survives. Each refusal sits beside the same call succeeding for the 30-year-old.
DO $selftest$
DECLARE
  uAdult uuid := gen_random_uuid(); uMinor uuid := gen_random_uuid(); uNoDob uuid := gen_random_uuid(); uGuest uuid := gen_random_uuid();
  v_all    uuid[];
  r        record;
  j        jsonb;
  v_msg    text;
  v_rolled boolean := false;
BEGIN
  v_all := ARRAY[uAdult, uMinor, uNoDob, uGuest];
  BEGIN
    PERFORM set_config('request.jwt.claims', '', true);
    INSERT INTO auth.users (id, email, is_anonymous)
    SELECT x, CASE WHEN x = uGuest THEN NULL ELSE 'selftest-promo-' || x::text || '@example.invalid' END, x = uGuest FROM unnest(v_all) x;
    INSERT INTO public.profiles (id, role) SELECT x, 'customer' FROM unnest(v_all) x ON CONFLICT (id) DO NOTHING;
    UPDATE public.profiles SET date_of_birth = (now() - interval '30 years')::date WHERE id IN (uAdult, uGuest);
    UPDATE public.profiles SET date_of_birth = (now() - interval '17 years')::date WHERE id = uMinor;
    IF (SELECT count(*) FROM public.profiles WHERE id = ANY (v_all) AND date_of_birth IS NOT NULL) IS DISTINCT FROM 3 THEN
      RAISE EXCEPTION 'PROMO_SELFTEST: the fabricated accounts did not land';
    END IF;
    UPDATE public.partner_promos SET is_active = true WHERE key = 'crunchy-wheel';
    IF private.partner_promo_live('crunchy-wheel') IS DISTINCT FROM true THEN
      RAISE EXCEPTION 'PROMO_SELFTEST: the promo does not read live when switched on';
    END IF;

    IF private.partner_offer_eligible(uAdult) IS DISTINCT FROM true OR private.partner_offer_eligible(uMinor) IS DISTINCT FROM false
       OR private.partner_offer_eligible(uNoDob) IS DISTINCT FROM false OR private.partner_offer_eligible(uGuest) IS DISTINCT FROM false
       OR private.partner_offer_eligible(NULL) IS DISTINCT FROM false THEN
      RAISE EXCEPTION 'PROMO_SELFTEST: the eligibility rule answers wrongly';
    END IF;

    FOR r IN SELECT * FROM (VALUES (uAdult, false, true), (uMinor, false, false), (uNoDob, false, false), (uGuest, true, false), (uAdult, true, false)) c(uid, guest, ok) LOOP
      PERFORM set_config('request.jwt.claims', json_build_object('sub', r.uid, 'role', 'authenticated', 'is_anonymous', r.guest)::text, true);
      SET LOCAL ROLE authenticated;
      j := public.partner_promo_for_me('crunchy-wheel');
      IF (j ->> 'eligible')::boolean IS DISTINCT FROM r.ok OR ((j ->> 'url') IS NOT NULL) IS DISTINCT FROM r.ok
         OR ((j ->> 'eatery_id') IS NOT NULL) IS DISTINCT FROM r.ok THEN
        RAISE EXCEPTION 'PROMO_SELFTEST: partner_promo_for_me answers wrongly';
      END IF;
      v_msg := NULL;
      BEGIN
        j := public.set_partner_offers(true);
      EXCEPTION WHEN insufficient_privilege THEN v_msg := SQLERRM;
      END;
      IF r.ok AND (v_msg IS NOT NULL OR (j ->> 'opted_in')::boolean IS DISTINCT FROM true OR (j ->> 'asked')::boolean IS DISTINCT FROM true) THEN
        RAISE EXCEPTION 'PROMO_SELFTEST: an adult cannot opt in';
      END IF;
      IF NOT r.ok AND v_msg IS DISTINCT FROM 'PARTNER_OFFERS_NOT_ELIGIBLE' THEN
        RAISE EXCEPTION 'PROMO_SELFTEST: an ineligible caller was not refused';
      END IF;
      v_msg := NULL;
      BEGIN
        PERFORM public.mark_partner_offers_asked();
      EXCEPTION WHEN insufficient_privilege THEN v_msg := SQLERRM;
      END;
      IF (v_msg IS NULL) IS DISTINCT FROM r.ok THEN
        RAISE EXCEPTION 'PROMO_SELFTEST: mark_partner_offers_asked answers wrongly';
      END IF;
      PERFORM public.record_partner_promo_tap('crunchy-wheel', 'eatery');
      v_msg := NULL;
      BEGIN
        PERFORM 1 FROM public.partner_offer_consents;
      EXCEPTION WHEN insufficient_privilege THEN v_msg := SQLERRM;
      END;
      IF v_msg IS NULL THEN RAISE EXCEPTION 'PROMO_SELFTEST: a signed-in session reads the consent table'; END IF;
      SET LOCAL ROLE postgres;
    END LOOP;

    SET LOCAL ROLE anon;
    v_msg := NULL;
    BEGIN
      PERFORM public.partner_promo_for_me('crunchy-wheel');
    EXCEPTION WHEN insufficient_privilege THEN v_msg := SQLERRM;
    END;
    SET LOCAL ROLE postgres;
    IF v_msg IS NULL THEN RAISE EXCEPTION 'PROMO_SELFTEST: anon can call the RPC'; END IF;

    IF (SELECT count(*) FROM public.partner_offer_consents WHERE user_id = ANY (v_all)) IS DISTINCT FROM 1
       OR (SELECT sum(taps) FROM public.partner_promo_taps WHERE promo_key = 'crunchy-wheel') IS DISTINCT FROM 1 THEN
      RAISE EXCEPTION 'PROMO_SELFTEST: something was written for an ineligible caller';
    END IF;
    DELETE FROM auth.users WHERE id = uAdult;
    IF EXISTS (SELECT 1 FROM public.partner_offer_consents WHERE user_id = uAdult) THEN
      RAISE EXCEPTION 'PROMO_SELFTEST: the consent row survived the account';
    END IF;
    RAISE EXCEPTION 'promo selftest sentinel' USING ERRCODE = 'AD001';
  EXCEPTION WHEN SQLSTATE 'AD001' THEN v_rolled := true;
  END;
  IF NOT v_rolled THEN RAISE EXCEPTION 'PROMO_SELFTEST: the sentinel did not fire'; END IF;
  IF EXISTS (SELECT 1 FROM auth.users WHERE id = ANY (v_all)) OR EXISTS (SELECT 1 FROM public.partner_promo_taps)
     OR EXISTS (SELECT 1 FROM public.partner_promos WHERE is_active) THEN
    RAISE EXCEPTION 'PROMO_SELFTEST: the self-test did not roll back';
  END IF;
  RAISE NOTICE 'partner promo: tables, rule, functions and grants verified; the promo is off';
END $selftest$;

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
VALUES ('20261337_partner_promos.sql', 'dcaf7709f3168d7d47b8ca100c3b822c651fb6addb8e693226c0b0c4a43a9576')
ON CONFLICT (filename) DO UPDATE
  SET checksum = excluded.checksum, applied_at = now(), applied_by = current_user;
-- ─── ledger:stamp:end ────────────────────────────────────────────────
COMMIT;

RESET ROLE;
NOTIFY pgrst, 'reload schema';
