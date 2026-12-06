-- ═══════════════════════════════════════════════════════════════════════════
-- event_share_daily — anonymous DAILY counters for sharing a single event (Etkinlikler).
--
-- ▶ ONE BLOCK: BEGIN … COMMIT with every assertion inside. A failing assertion applies
--   nothing, and the file is re-runnable.
--
-- ─── WHAT IT DOES, IN PLAIN ENGLISH ─────────────────────────────────────────
--   • One new table, event_share_daily: one row per (calendar day in Asia/Famagusta,
--     event id, event) holding one whole number, n. The events are the share taps
--     in the app (WhatsApp, Telegram, Viber, Messenger, SMS), the "app not installed" misses
--     of each, and the getadaapp.com page's own views, store taps, open-app taps and
--     app-link opens (15 in all, a CHECK allow-list).
--   • No user, device, session or IP column of any kind, and no way to tell two increments
--     apart. Nothing in this table belongs to a person: the counters are attached to an
--     event and a day, never to someone who shared or opened it.
--   • event_id has NO foreign key on purpose: the history must survive an
--     event being deleted (events are purged).
--   • One function, bump_event_stat(p_id, p_event), which anyone may call (the
--     getadaapp.com page server as anon; the app as authenticated, guests included). It adds
--     1 to today's row, and ONLY for an allow-listed event on an event that exists in status approved or cancelled
--     (an ended event page still counts its views).
--     A NULL, an unknown event or an unknown id does nothing and raises nothing, which also
--     keeps the table bounded: it can never hold an event id that never existed (or a draft one).
--   • Nobody but an admin can read the table, and nobody at all can write it directly.
--
-- ─── RLS IN PLAIN ENGLISH ───────────────────────────────────────────────────
--   READ   Admins only (public.is_admin()). Exactly ONE policy: SELECT, TO authenticated,
--          USING is_admin(). `TO authenticated` includes guest sessions, but a guest is
--          never an admin, so a guest, a customer and a provider read ZERO rows. A signed-out
--          (anon) caller has no SELECT privilege at all.
--   WRITE  Nobody. INSERT / UPDATE / DELETE / TRUNCATE are not granted to anon or
--          authenticated, and no write policy exists. The only write path a client has is
--          bump_event_stat(), a SECURITY DEFINER function that can add 1 to one row
--          of an allow-listed event for an existing event and cannot set a value,
--          decrement, touch another table or see who called it.
--   DATA   Nothing in this table belongs to a person, so no customer can read another
--          customer's data through it.
--
-- ─── WHY DAILY BUCKETS ──────────────────────────────────────────────────────
-- A single running total per event could not be purged or even inspected when spammed.
-- A row per day makes a burst visible as one odd day and fixable by an UPDATE on that day.
-- The anon key ships in the app bundle and the web page calls with it, so a public increment
-- endpoint stays spammable by construction; this makes that detectable, not impossible.
-- The day is the Asia/Famagusta calendar day, the same frame the admin screens read in.
--
-- ─── THE EVENT ALLOW-LIST ───────────────────────────────────────────────────
-- Held in the table CHECK and again in the function (callable by anyone, so its reach is kept
-- to exactly what ships). Adding an event is a new migration on purpose.
-- ═══════════════════════════════════════════════════════════════════════════

BEGIN;

SET ROLE postgres;

CREATE TABLE IF NOT EXISTS public.event_share_daily (
  day             date   NOT NULL,
  event_id        uuid   NOT NULL,
  event           text   NOT NULL,
  n               bigint NOT NULL DEFAULT 0,
  PRIMARY KEY (day, event_id, event),
  CONSTRAINT event_share_daily_event_check
    CHECK (event IN (
      'share_whatsapp','share_telegram','share_viber','share_messenger','share_sms',
      'share_missing_whatsapp','share_missing_telegram','share_missing_viber',
      'share_missing_messenger','share_missing_sms',
      'web_view','web_store_ios','web_store_android','web_open_app','app_link_open')),
  CONSTRAINT event_share_daily_n_check CHECK (n >= 0)
);

COMMENT ON TABLE public.event_share_daily IS
  'Anonymous daily counters for sharing a single event: one row per Asia/Famagusta calendar day x '
  'event id x event. NO user, device, session or IP column and no dedup key; NO foreign '
  'key to events (history survives a deletion). Written only by bump_event_stat(); '
  'read only by admins. See 20261260_event_share_daily.sql.';

ALTER TABLE public.event_share_daily ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "event_share_daily_select_admin" ON public.event_share_daily;
CREATE POLICY "event_share_daily_select_admin" ON public.event_share_daily
  FOR SELECT TO authenticated
  USING ((select public.is_admin()));

-- Supabase default privileges hand ALL on a new table to anon and authenticated by name,
-- so REVOKE FROM PUBLIC alone would change nothing for them.
REVOKE ALL ON public.event_share_daily FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.event_share_daily TO authenticated;

-- SECURITY DEFINER: callers have no write privilege on the table and must not get one, and
-- the existence check must see events in every state (RLS would hide non-approved ones).
-- search_path is pinned. auth.uid() is deliberately never called: nothing here may attach to a
-- person. Every unknown input is a silent no-op (the callers are fire-and-forget); the
-- verification block below asserts the no-op instead of trusting it.
CREATE OR REPLACE FUNCTION public.bump_event_stat(p_id uuid, p_event text)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $fn$
DECLARE
  v_day date := (now() AT TIME ZONE 'Asia/Famagusta')::date;
BEGIN
  IF p_id IS NULL OR p_event IS NULL THEN
    RETURN;
  END IF;
  IF p_event NOT IN (
       'share_whatsapp','share_telegram','share_viber','share_messenger','share_sms',
       'share_missing_whatsapp','share_missing_telegram','share_missing_viber',
       'share_missing_messenger','share_missing_sms',
       'web_view','web_store_ios','web_store_android','web_open_app','app_link_open') THEN
    RETURN;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.events ev WHERE ev.id = p_id AND ev.status IN ('approved', 'cancelled')) THEN
    RETURN;
  END IF;

  INSERT INTO public.event_share_daily (day, event_id, event, n)
  VALUES (v_day, p_id, p_event, 1)
  ON CONFLICT (day, event_id, event)
  DO UPDATE SET n = public.event_share_daily.n + 1;
END;
$fn$;

COMMENT ON FUNCTION public.bump_event_stat(uuid, text) IS
  'Adds 1 to today''s (Asia/Famagusta) n of event_share_daily for an allow-listed event on '
  'an existing approved or cancelled event. Records no user, device or session. Unknown input is a no-op. '
  'See 20261260_event_share_daily.sql.';

REVOKE ALL ON FUNCTION public.bump_event_stat(uuid, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.bump_event_stat(uuid, text) TO anon, authenticated;

-- ═══ VERIFICATION — inside the transaction ══════════════════════════════════
-- Nothing printed here is a user total or id. Every write the checks make happens in a
-- subtransaction that is rolled back by a sentinel error (SQLSTATE AD001); a fingerprint
-- of the whole table taken before and after proves nothing survived.
DO $$
DECLARE
  v_rls       boolean;
  v_pol       int;
  v_pol_names text;
  v_cols      text;
  v_cfg       text[];
  v_def       text;
  v_admin     uuid;
  v_ev_id     uuid;
  v_ghost     uuid := gen_random_uuid();
  v_draft     uuid;
  v_cx        uuid;
  v_ev        text;
  v_events    constant text[] := ARRAY[
    'share_whatsapp','share_telegram','share_viber','share_messenger','share_sms',
    'share_missing_whatsapp','share_missing_telegram','share_missing_viber',
    'share_missing_messenger','share_missing_sms',
    'web_view','web_store_ios','web_store_android','web_open_app','app_link_open'];
  v_fp0       text;
  v_fp1       text;
  v_fp        text;
  v_day       date;
  v_n0 bigint; v_n1 bigint;
  v_i         int := 0;
  v_denied    boolean;
  v_priv      text;
  v_rolled    boolean := false;
  v_guest     constant text :=
    '{"sub":"00000000-0000-4000-8000-0000000000e2","role":"authenticated","is_anonymous":true}';
BEGIN
  -- ── RLS and the FULL policy set ──────────────────────────────────────────
  SELECT c.relrowsecurity INTO v_rls
    FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
   WHERE n.nspname = 'public' AND c.relname = 'event_share_daily';
  IF v_rls IS DISTINCT FROM true THEN
    RAISE EXCEPTION 'RLS is not enabled on event_share_daily (relrowsecurity = %)', v_rls;
  END IF;

  SELECT count(*), string_agg(policyname || '(' || cmd || ',' || permissive || ',' || roles::text || ')', ', ' ORDER BY policyname)
    INTO v_pol, v_pol_names
    FROM pg_policies WHERE schemaname = 'public' AND tablename = 'event_share_daily';
  RAISE NOTICE 'event_share_daily policies (%): %', v_pol, coalesce(v_pol_names, '<none>');
  IF v_pol IS DISTINCT FROM 1 THEN
    RAISE EXCEPTION 'expected exactly 1 policy on event_share_daily, found %: %', v_pol, coalesce(v_pol_names, '<none>');
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM pg_policies
     WHERE schemaname = 'public' AND tablename = 'event_share_daily'
       AND policyname = 'event_share_daily_select_admin'
       AND cmd = 'SELECT' AND permissive = 'PERMISSIVE'
       AND roles = ARRAY['authenticated']::name[]
       AND position('is_admin' IN qual) > 0
       AND with_check IS NULL
  ) THEN
    RAISE EXCEPTION 'the one policy on event_share_daily is not SELECT / authenticated / is_admin(): %', v_pol_names;
  END IF;

  -- ── Columns: the set IS the fact (no user / device / session / IP column) ─
  SELECT string_agg(column_name || ':' || data_type, ', ' ORDER BY column_name) INTO v_cols
    FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'event_share_daily';
  RAISE NOTICE 'event_share_daily columns: %', v_cols;
  IF v_cols IS DISTINCT FROM 'day:date, event:text, event_id:uuid, n:bigint' THEN
    RAISE EXCEPTION 'event_share_daily columns are not exactly the four anonymous ones: %', v_cols;
  END IF;

  -- ── Constraints, read from the catalog; every allow-listed event is in the CHECK ─
  SELECT pg_get_constraintdef(oid) INTO v_def FROM pg_constraint
   WHERE conrelid = 'public.event_share_daily'::regclass AND conname = 'event_share_daily_event_check';
  IF v_def IS NULL THEN
    RAISE EXCEPTION 'event_share_daily_event_check is missing';
  END IF;
  FOREACH v_ev IN ARRAY v_events LOOP
    IF position('''' || v_ev || '''' IN v_def) = 0 THEN
      RAISE EXCEPTION 'event_share_daily_event_check lacks %: %', v_ev, v_def;
    END IF;
  END LOOP;
  IF (length(v_def) - length(replace(v_def, '::text', ''))) / length('::text') IS DISTINCT FROM array_length(v_events, 1) THEN
    RAISE NOTICE 'event CHECK rendering (informational): %', v_def;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = 'public.event_share_daily'::regclass
                  AND conname = 'event_share_daily_n_check' AND contype = 'c')
     OR NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = 'public.event_share_daily'::regclass
                  AND contype = 'p')
     OR EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = 'public.event_share_daily'::regclass
                  AND contype = 'f') THEN
    RAISE EXCEPTION 'event_share_daily must have its primary key and n check, and NO foreign key';
  END IF;

  -- ── Table grants, asked of the catalog per role (not trusted from the file) ─
  FOREACH v_priv IN ARRAY ARRAY['SELECT','INSERT','UPDATE','DELETE','TRUNCATE','REFERENCES','TRIGGER'] LOOP
    IF has_table_privilege('anon', 'public.event_share_daily', v_priv) THEN
      RAISE EXCEPTION 'anon holds % on event_share_daily', v_priv;
    END IF;
    IF has_table_privilege('authenticated', 'public.event_share_daily', v_priv) IS DISTINCT FROM (v_priv = 'SELECT') THEN
      RAISE EXCEPTION 'authenticated privilege % on event_share_daily is not as designed (SELECT only)', v_priv;
    END IF;
  END LOOP;
  IF has_any_column_privilege('anon', 'public.event_share_daily', 'SELECT,INSERT,UPDATE,REFERENCES')
     OR has_any_column_privilege('authenticated', 'public.event_share_daily', 'INSERT,UPDATE,REFERENCES') THEN
    RAISE EXCEPTION 'a column-level grant on event_share_daily reaches anon or authenticated';
  END IF;
  IF EXISTS (SELECT 1 FROM pg_class c, aclexplode(c.relacl) a
              WHERE c.oid = 'public.event_share_daily'::regclass AND a.grantee = 0) THEN
    RAISE EXCEPTION 'PUBLIC holds a privilege on event_share_daily';
  END IF;
  -- positive control for the denial loop: the SELECT it allowed is the one that exists
  IF NOT has_table_privilege('authenticated', 'public.event_share_daily', 'SELECT') THEN
    RAISE EXCEPTION 'CONTROL FAILED: authenticated cannot SELECT, so the admin read path is dead';
  END IF;

  -- ── The function: one overload, DEFINER, pinned path, EXECUTE as designed ─
  IF (SELECT count(*) FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
       WHERE n.nspname = 'public' AND p.proname = 'bump_event_stat') IS DISTINCT FROM 1 THEN
    RAISE EXCEPTION 'bump_event_stat must exist exactly once (no overloads)';
  END IF;
  SELECT p.proconfig INTO v_cfg FROM pg_proc p
   WHERE p.oid = 'public.bump_event_stat(uuid, text)'::regprocedure AND p.prosecdef;
  IF v_cfg IS NULL OR NOT EXISTS (SELECT 1 FROM unnest(v_cfg) x WHERE x LIKE 'search_path=%') THEN
    RAISE EXCEPTION 'bump_event_stat is not SECURITY DEFINER with a pinned search_path (proconfig = %)',
      coalesce(array_to_string(v_cfg, ', '), '<null / not definer>');
  END IF;
  IF NOT has_function_privilege('anon', 'public.bump_event_stat(uuid, text)', 'EXECUTE')
     OR NOT has_function_privilege('authenticated', 'public.bump_event_stat(uuid, text)', 'EXECUTE') THEN
    RAISE EXCEPTION 'bump_event_stat EXECUTE does not reach both anon and authenticated';
  END IF;
  IF EXISTS (SELECT 1 FROM pg_proc p, aclexplode(p.proacl) a
              WHERE p.oid = 'public.bump_event_stat(uuid, text)'::regprocedure AND a.grantee = 0)
     OR (SELECT proacl IS NULL FROM pg_proc WHERE oid = 'public.bump_event_stat(uuid, text)'::regprocedure) THEN
    RAISE EXCEPTION 'PUBLIC still holds EXECUTE on bump_event_stat (or the ACL is the default)';
  END IF;
  IF strpos(pg_get_functiondef('public.bump_event_stat(uuid, text)'::regprocedure), 'auth.uid()') > 0 THEN
    RAISE EXCEPTION 'bump_event_stat reads auth.uid(); nothing here may attach to a person';
  END IF;

  -- ── Behaviour, in a subtransaction that is always rolled back ────────────
  SELECT id INTO v_admin FROM public.profiles WHERE role = 'admin' ORDER BY id LIMIT 1;
  IF v_admin IS NULL THEN
    RAISE EXCEPTION 'no admin profile to run the positive control with';
  END IF;
  -- Fixture events live inside the rolled-back subtransaction below (title, organizer_name, status, start_date
  -- are the only NOT NULL columns without a default, as in 20261038).

  SELECT md5(coalesce(string_agg(t::text, '|' ORDER BY t.day, t.event_id, t.event), '')) INTO v_fp0
    FROM public.event_share_daily t;

  BEGIN
    v_day := (now() AT TIME ZONE 'Asia/Famagusta')::date;
    INSERT INTO public.events (title, organizer_name, status, start_date)
    VALUES ('zz-probe-20261260', 'zz-probe-20261260', 'approved', now() + interval '400 days')
    RETURNING id INTO v_ev_id;
    INSERT INTO public.events (title, organizer_name, status, start_date)
    VALUES ('zz-probe-20261260-draft', 'zz-probe-20261260', 'draft', now() + interval '400 days')
    RETURNING id INTO v_draft;

    -- Positive control: every allow-listed event on a real event adds exactly 1,
    -- and a second call adds exactly 1 more (the ON CONFLICT path).
    FOREACH v_ev IN ARRAY v_events LOOP
      v_i := v_i + 1;
      SELECT coalesce(max(n), 0) INTO v_n0 FROM public.event_share_daily
       WHERE day = v_day AND event_id = v_ev_id AND event = v_ev;
      PERFORM public.bump_event_stat(v_ev_id, v_ev);
      SELECT coalesce(max(n), 0) INTO v_n1 FROM public.event_share_daily
       WHERE day = v_day AND event_id = v_ev_id AND event = v_ev;
      IF v_n1 - v_n0 IS DISTINCT FROM 1 THEN
        RAISE EXCEPTION 'bump of allow-listed event % added % (expected 1)', v_ev, v_n1 - v_n0;
      END IF;
      PERFORM public.bump_event_stat(v_ev_id, v_ev);
      SELECT coalesce(max(n), 0) INTO v_n0 FROM public.event_share_daily
       WHERE day = v_day AND event_id = v_ev_id AND event = v_ev;
      IF v_n0 - v_n1 IS DISTINCT FROM 1 THEN
        RAISE EXCEPTION 'second bump of % added % (expected 1)', v_ev, v_n0 - v_n1;
      END IF;
    END LOOP;
    IF (SELECT count(*) FROM public.event_share_daily WHERE day = v_day AND event_id = v_ev_id) IS DISTINCT FROM array_length(v_events, 1) THEN
      RAISE EXCEPTION 'the bumps did not create exactly one row per event';
    END IF;

    -- No-ops: nothing changes, nothing raises.
    SELECT md5(coalesce(string_agg(t::text, '|' ORDER BY t.day, t.event_id, t.event), '')) INTO v_fp
      FROM public.event_share_daily t;
    PERFORM public.bump_event_stat(v_ghost, 'share_whatsapp');
    PERFORM public.bump_event_stat(v_draft, 'share_whatsapp');   -- a draft event is not countable
    PERFORM public.bump_event_stat(v_ev_id, 'share_fax');
    PERFORM public.bump_event_stat(v_ev_id, 'SHARE_WHATSAPP');
    PERFORM public.bump_event_stat(v_ev_id, '');
    PERFORM public.bump_event_stat(NULL, 'share_whatsapp');
    PERFORM public.bump_event_stat(v_ev_id, NULL);
    PERFORM public.bump_event_stat(NULL, NULL);
    IF (SELECT md5(coalesce(string_agg(t::text, '|' ORDER BY t.day, t.event_id, t.event), ''))
          FROM public.event_share_daily t) IS DISTINCT FROM v_fp THEN
      RAISE EXCEPTION 'an unknown id / unknown event / NULL bump changed the table';
    END IF;

    -- Positive control for the status filter: a CANCELLED event (its ended page) still counts.
    INSERT INTO public.events (title, organizer_name, status, start_date)
    VALUES ('zz-probe-20261260-cx', 'zz-probe-20261260', 'cancelled', now() + interval '400 days')
    RETURNING id INTO v_cx;
    PERFORM public.bump_event_stat(v_cx, 'web_view');
    IF (SELECT n FROM public.event_share_daily WHERE day = v_day AND event_id = v_cx AND event = 'web_view') IS DISTINCT FROM 1 THEN
      RAISE EXCEPTION 'a cancelled event did not count a web_view';
    END IF;

    -- The CHECKs hold even for the owner (a direct insert is not the function's job to catch).
    v_denied := false;
    BEGIN
      INSERT INTO public.event_share_daily (day, event_id, event, n) VALUES (v_day, v_ev_id, 'share_fax', 1);
    EXCEPTION WHEN check_violation THEN v_denied := true;
    END;
    IF NOT v_denied THEN RAISE EXCEPTION 'the event CHECK accepted an unknown event'; END IF;
    v_denied := false;
    BEGIN
      UPDATE public.event_share_daily SET n = -1 WHERE event_id = v_ev_id AND event = 'web_view';
    EXCEPTION WHEN check_violation THEN v_denied := true;
    END;
    IF NOT v_denied THEN RAISE EXCEPTION 'the n CHECK accepted a negative count'; END IF;

    -- The legitimate path works for the real callers: signed-out anon, and a guest.
    SELECT n INTO v_n0 FROM public.event_share_daily
     WHERE day = v_day AND event_id = v_ev_id AND event = 'web_view';
    SET LOCAL ROLE anon;
    PERFORM set_config('request.jwt.claims', '', true);
    PERFORM public.bump_event_stat(v_ev_id, 'web_view');
    RESET ROLE;
    SET LOCAL ROLE authenticated;
    PERFORM set_config('request.jwt.claims', v_guest, true);
    PERFORM public.bump_event_stat(v_ev_id, 'web_view');
    RESET ROLE;
    SELECT n INTO v_n1 FROM public.event_share_daily
     WHERE day = v_day AND event_id = v_ev_id AND event = 'web_view';
    IF v_n1 - v_n0 IS DISTINCT FROM 2 THEN
      RAISE EXCEPTION 'anon + guest bump did not add 2 (added %)', v_n1 - v_n0;
    END IF;

    -- Direct writes are refused to a guest and to anon (the bump above is the control).
    SET LOCAL ROLE authenticated;
    PERFORM set_config('request.jwt.claims', v_guest, true);
    FOREACH v_priv IN ARRAY ARRAY['INSERT','UPDATE','DELETE'] LOOP
      v_denied := false;
      BEGIN
        IF v_priv = 'INSERT' THEN
          INSERT INTO public.event_share_daily (day, event_id, event, n)
          VALUES (v_day - 1, v_ev_id, 'web_view', 5);
        ELSIF v_priv = 'UPDATE' THEN
          UPDATE public.event_share_daily SET n = 999999;
        ELSE
          DELETE FROM public.event_share_daily;
        END IF;
      EXCEPTION WHEN insufficient_privilege THEN v_denied := true;
      END;
      IF NOT v_denied THEN
        RAISE EXCEPTION 'a guest session could % event_share_daily directly', v_priv;
      END IF;
    END LOOP;
    RESET ROLE;
    SET LOCAL ROLE anon;
    PERFORM set_config('request.jwt.claims', '', true);
    FOREACH v_priv IN ARRAY ARRAY['INSERT','UPDATE','DELETE','SELECT'] LOOP
      v_denied := false;
      BEGIN
        IF v_priv = 'INSERT' THEN
          INSERT INTO public.event_share_daily (day, event_id, event, n)
          VALUES (v_day - 1, v_ev_id, 'web_view', 5);
        ELSIF v_priv = 'UPDATE' THEN
          UPDATE public.event_share_daily SET n = 999999;
        ELSIF v_priv = 'DELETE' THEN
          DELETE FROM public.event_share_daily;
        ELSE
          PERFORM 1 FROM public.event_share_daily LIMIT 1;
        END IF;
      EXCEPTION WHEN insufficient_privilege THEN v_denied := true;
      END;
      IF NOT v_denied THEN
        RESET ROLE;
        RAISE EXCEPTION 'signed-out anon could % event_share_daily directly', v_priv;
      END IF;
    END LOOP;
    RESET ROLE;

    -- Guest denial with a positive admin control, while rows demonstrably exist.
    SELECT count(*) INTO v_n0 FROM public.event_share_daily;
    IF v_n0 < 1 THEN
      RAISE EXCEPTION 'CONTROL FAILED: no row exists for the read checks';
    END IF;
    SET LOCAL ROLE authenticated;
    PERFORM set_config('request.jwt.claims', v_guest, true);
    SELECT count(*) INTO v_n1 FROM public.event_share_daily;
    IF v_n1 IS DISTINCT FROM 0 THEN
      RAISE EXCEPTION 'a guest session can read event_share_daily rows';
    END IF;
    PERFORM set_config('request.jwt.claims',
      json_build_object('sub', v_admin, 'role', 'authenticated', 'is_anonymous', false)::text, true);
    SELECT count(*) INTO v_n1 FROM public.event_share_daily;
    RESET ROLE;
    IF v_n1 IS DISTINCT FROM v_n0 THEN
      RAISE EXCEPTION 'CONTROL FAILED: an admin does not see every row (saw %, table has %)', v_n1, v_n0;
    END IF;

    RAISE EXCEPTION 'rollback checks' USING ERRCODE = 'AD001';
  EXCEPTION WHEN SQLSTATE 'AD001' THEN
    v_rolled := true;
  END;

  RESET ROLE;
  PERFORM set_config('request.jwt.claims', '', true);
  IF NOT v_rolled THEN
    RAISE EXCEPTION 'the verification subtransaction did not end in its rollback';
  END IF;
  SELECT md5(coalesce(string_agg(t::text, '|' ORDER BY t.day, t.event_id, t.event), '')) INTO v_fp1
    FROM public.event_share_daily t;
  IF v_fp1 IS DISTINCT FROM v_fp0 THEN
    RAISE EXCEPTION 'the verification writes survived their rollback';
  END IF;

  RAISE NOTICE 'event_share_daily verified: RLS on, 1 admin-read policy, no write grants, % allow-listed events bump, unknown id/event/NULL no-op, anon + guest bump ok, direct writes denied, guest read denied, admin read ok, test writes rolled back (table fingerprint unchanged)', v_i;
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
VALUES ('20261260_event_share_daily.sql', '6059be23038f1ebb015fefac11c0e4c12fc33befc4c4433c28809eff8110b6a6')
ON CONFLICT (filename) DO UPDATE
  SET checksum = excluded.checksum, applied_at = now(), applied_by = current_user;
-- ─── ledger:stamp:end ────────────────────────────────────────────────
COMMIT;
RESET ROLE;

NOTIFY pgrst, 'reload schema';

-- ─── REVERT ────────────────────────────────────────────────────────────────
--   BEGIN;
--     SET ROLE postgres;
--     DROP FUNCTION IF EXISTS public.bump_event_stat(uuid, text);
--     DROP TABLE IF EXISTS public.event_share_daily;   -- policy goes with it
--   COMMIT;
--   RESET ROLE;
--   NOTIFY pgrst, 'reload schema';
