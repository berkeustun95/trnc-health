-- ═══════════════════════════════════════════════════════════════════════════
-- event_going — "Gidiyorum" (I'm going) for Etkinlikler, its reminder ledger and run log.
-- (Events social, behind EVENTS_SOCIAL_LIVE = false: nothing here is reachable from the live app.)
--
-- ▶ ONE BLOCK: BEGIN … COMMIT with every assertion inside. A failing assertion applies
--   nothing, and the file is re-runnable.
--
-- ─── WHAT IT DOES, IN PLAIN ENGLISH ─────────────────────────────────────────
--   • event_going: one row per (person, event) saying "I am going". It is PRIVATE to the person.
--     Deleting the account (auth.users) or the event removes the rows (ON DELETE CASCADE).
--   • event_going_count(event) / event_going_counts(ids): the ONLY way anyone else learns about
--     going. They return a number only when it is 3 or more, and NULL (or no row) for 0, 1 and 2,
--     so a small group can never be pointed at ("2 going" is never shown).
--   • my_event_plans(): the signed-in person's own list ("Planlarım"), with each event's state.
--   • event_public_card(event): what the getadaapp.com page shows to a signed-out visitor. It
--     returns nothing for draft / pending / rejected events. Once the event is over (or has left
--     the Gişe Kıbrıs feed, or is cancelled) it hides the ticket link and the going count.
--   • event_reminder_sends: a send-once ledger, one row per (person, event, kind) with kind
--     day_before / three_hours / off_sale. Only the reminder Edge Function (service role) touches it.
--   • event_reminder_runs: counts only, one row per reminder run (no person, no event id).
--   • private.event_off_sale(event) and public.event_listed_until(event): two pure helpers
--     (see below). Not callable by the app.
--
-- ─── RLS IN PLAIN ENGLISH ───────────────────────────────────────────────────
--   event_going (3 policies, all TO authenticated; there is no anon policy, no UPDATE policy and
--   no admin policy):
--     READ    only your own rows, and only if you are NOT a guest session
--             (user_id = auth.uid() AND NOT is_anonymous_session()). Nobody can read anybody
--             else's rows, an admin included; the 3+ count functions are the only window.
--     INSERT  only for yourself, not as a guest, and only on an event that is approved and has
--             not started yet. A past, draft, pending, rejected or cancelled event is refused.
--     DELETE  only your own rows, not as a guest ("not going any more").
--     UPDATE  nobody (a row has no editable field).
--     `TO authenticated` includes guest sessions, so the "NOT is_anonymous_session()" clause is
--     what excludes them; the checks below run it with a real person's id carrying a guest claim,
--     so it is that clause (not a user-id mismatch) that refuses, with the real person as control.
--   event_reminder_sends / event_reminder_runs: RLS on, ZERO policies, no grant to anon or
--     authenticated. Nobody with an app key can read or write them; only the service role (which
--     bypasses RLS) and the table owner can.
--   The SECURITY DEFINER functions: event_going_count(s) and event_public_card are callable by anon and
--     authenticated and return only the count rule / public card above; my_event_plans is callable by
--     authenticated only and returns the CALLER's own rows (a guest gets nothing); the two helpers are
--     callable by nobody but the owner and the functions above.
--   A customer can therefore never read another customer's going rows.
--
-- ─── THE TWO HELPERS ────────────────────────────────────────────────────────
--   event_listed_until(e) mirrors utils/eventVisibility.js eventListedUntil: end_date when set, else
--     06:00 Asia/Famagusta on the day after the local start date.
--   private.event_off_sale(e): true when the event is cancelled, or it is a gisekibris event whose
--     last_seen_at is more than 20 hours older than the newest gisekibris last_seen_at (it has dropped
--     out of the feed). A NULL last_seen_at is treated as "not off sale" (never seen is unknown).
--
-- ─── DEVIATION FROM THE CONTRACT ────────────────────────────────────────────
--   events has no `image` column. The `image` output is COALESCE(NULLIF(images[1], ''), source_image_url).
--   event_going_counts() looks at the FIRST 200 ids and ignores the rest.
-- ═══════════════════════════════════════════════════════════════════════════

BEGIN;

SET ROLE postgres;

CREATE SCHEMA IF NOT EXISTS private;

-- ─── event_going ────────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS public.event_going (
  user_id    uuid        NOT NULL,
  event_id   uuid        NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT event_going_pkey PRIMARY KEY (user_id, event_id),
  CONSTRAINT event_going_user_id_fkey  FOREIGN KEY (user_id)  REFERENCES auth.users (id)  ON DELETE CASCADE,
  CONSTRAINT event_going_event_id_fkey FOREIGN KEY (event_id) REFERENCES public.events (id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS event_going_event_idx ON public.event_going (event_id);

COMMENT ON TABLE public.event_going IS
  'Gidiyorum: one private row per (person, event). Read/insert/delete only by the owner and never as a guest; '
  'others see only event_going_count(s), which return a number only from 3 up. See 20261261_event_going.sql.';

ALTER TABLE public.event_going ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "event_going_select_own" ON public.event_going;
CREATE POLICY "event_going_select_own" ON public.event_going
  FOR SELECT TO authenticated
  USING (user_id = (select auth.uid()) AND NOT (select public.is_anonymous_session()));

DROP POLICY IF EXISTS "event_going_insert_own" ON public.event_going;
CREATE POLICY "event_going_insert_own" ON public.event_going
  FOR INSERT TO authenticated
  WITH CHECK (
    user_id = (select auth.uid()) AND NOT (select public.is_anonymous_session())
    AND EXISTS (SELECT 1 FROM public.events e
                 WHERE e.id = event_going.event_id AND e.status = 'approved' AND e.start_date > now())
  );

DROP POLICY IF EXISTS "event_going_delete_own" ON public.event_going;
CREATE POLICY "event_going_delete_own" ON public.event_going
  FOR DELETE TO authenticated
  USING (user_id = (select auth.uid()) AND NOT (select public.is_anonymous_session()));

-- Supabase default privileges hand ALL on a new table to anon and authenticated by name.
REVOKE ALL ON public.event_going FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, DELETE ON public.event_going TO authenticated;
GRANT SELECT ON public.event_going TO service_role;

-- ─── event_reminder_sends: the send-once ledger (service role only) ─────────
CREATE TABLE IF NOT EXISTS public.event_reminder_sends (
  user_id  uuid        NOT NULL,
  event_id uuid        NOT NULL,
  kind     text        NOT NULL,
  sent_at  timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT event_reminder_sends_pkey PRIMARY KEY (user_id, event_id, kind),
  CONSTRAINT event_reminder_sends_kind_check CHECK (kind IN ('day_before', 'three_hours', 'off_sale')),
  CONSTRAINT event_reminder_sends_user_id_fkey  FOREIGN KEY (user_id)  REFERENCES auth.users (id)  ON DELETE CASCADE,
  CONSTRAINT event_reminder_sends_event_id_fkey FOREIGN KEY (event_id) REFERENCES public.events (id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS event_reminder_sends_event_idx ON public.event_reminder_sends (event_id);
COMMENT ON TABLE public.event_reminder_sends IS
  'Send-once ledger of event reminder pushes (day_before / three_hours / off_sale). RLS on, no policy, no app grant: '
  'only the send-event-reminders Edge Function (service role) writes it. See 20261261_event_going.sql.';
ALTER TABLE public.event_reminder_sends ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.event_reminder_sends FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.event_reminder_sends TO service_role;

-- ─── event_reminder_runs: counts only ───────────────────────────────────────
CREATE TABLE IF NOT EXISTS public.event_reminder_runs (
  id              bigint      GENERATED ALWAYS AS IDENTITY,
  started_at      timestamptz NOT NULL DEFAULT now(),
  finished_at     timestamptz,
  outcome         text        NOT NULL DEFAULT 'running',
  claimed         int         NOT NULL DEFAULT 0,
  off_sale_events int         NOT NULL DEFAULT 0,
  push_attempted  int         NOT NULL DEFAULT 0,
  push_ok         int         NOT NULL DEFAULT 0,
  push_errors     int         NOT NULL DEFAULT 0,
  error_kinds     jsonb       NOT NULL DEFAULT '{}'::jsonb,
  CONSTRAINT event_reminder_runs_pkey PRIMARY KEY (id),
  CONSTRAINT event_reminder_runs_outcome_check CHECK (outcome IN
    ('running', 'sent', 'partial', 'push_failed', 'nothing_due', 'off_sale_capped',
     'events_query_failed', 'going_query_failed', 'profiles_query_failed', 'claim_failed')),
  CONSTRAINT event_reminder_runs_counts_check CHECK (
    claimed >= 0 AND off_sale_events >= 0 AND push_attempted >= 0 AND push_ok >= 0 AND push_errors >= 0
    AND push_ok + push_errors <= push_attempted),
  CONSTRAINT event_reminder_runs_error_kinds_check CHECK (jsonb_typeof(error_kinds) = 'object'),
  CONSTRAINT event_reminder_runs_finished_check CHECK (finished_at IS NULL OR finished_at >= started_at)
);
COMMENT ON TABLE public.event_reminder_runs IS
  'One row per send-event-reminders run: counts only (no person, no event id). RLS on, no policy, no app grant. '
  'See 20261261_event_going.sql.';
ALTER TABLE public.event_reminder_runs ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.event_reminder_runs FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.event_reminder_runs TO service_role;

-- ─── Helpers ────────────────────────────────────────────────────────────────
CREATE OR REPLACE FUNCTION public.event_listed_until(e public.events)
RETURNS timestamptz
LANGUAGE sql
STABLE
SET search_path = public, pg_temp
AS $fn$
  SELECT COALESCE(
    e.end_date,
    (((e.start_date AT TIME ZONE 'Asia/Famagusta')::date + 1)::timestamp + interval '6 hours') AT TIME ZONE 'Asia/Famagusta'
  )
$fn$;
COMMENT ON FUNCTION public.event_listed_until(public.events) IS
  'When an event stops being listed: end_date, else 06:00 Asia/Famagusta the day after the local start date. '
  'Mirrors utils/eventVisibility.js eventListedUntil. Owner-only. See 20261261_event_going.sql.';
REVOKE ALL ON FUNCTION public.event_listed_until(public.events) FROM PUBLIC, anon, authenticated;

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
REVOKE ALL ON FUNCTION private.event_off_sale(public.events) FROM PUBLIC, anon, authenticated;

-- ─── The count rule: a number only from 3 up ────────────────────────────────
CREATE OR REPLACE FUNCTION public.event_going_count(p_event uuid)
RETURNS integer
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $fn$
  SELECT CASE WHEN c.n >= 3 THEN c.n::integer END
    FROM (SELECT count(*) AS n
            FROM public.event_going g
            JOIN public.events e ON e.id = g.event_id
           WHERE g.event_id = p_event AND e.status IN ('approved', 'cancelled')) c
$fn$;
COMMENT ON FUNCTION public.event_going_count(uuid) IS
  'How many people are going, but only when it is 3 or more; NULL for 0, 1 and 2 (and for an unknown or draft event). '
  'See 20261261_event_going.sql.';
REVOKE ALL ON FUNCTION public.event_going_count(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.event_going_count(uuid) TO anon, authenticated;

CREATE OR REPLACE FUNCTION public.event_going_counts(p_ids uuid[])
RETURNS TABLE (event_id uuid, n integer)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $fn$
  SELECT g.event_id, count(*)::integer
    FROM public.event_going g
    JOIN public.events e ON e.id = g.event_id
   WHERE g.event_id = ANY (p_ids[1:200]) AND e.status IN ('approved', 'cancelled')
   GROUP BY g.event_id
  HAVING count(*) >= 3
$fn$;
COMMENT ON FUNCTION public.event_going_counts(uuid[]) IS
  'event_going_count for a list (the first 200 ids): only events with 3 or more going get a row. See 20261261_event_going.sql.';
REVOKE ALL ON FUNCTION public.event_going_counts(uuid[]) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.event_going_counts(uuid[]) TO anon, authenticated;

-- ─── Planlarım: the caller's own plans ──────────────────────────────────────
CREATE OR REPLACE FUNCTION public.my_event_plans()
RETURNS TABLE (
  event_id uuid, title text, start_date timestamptz, end_date timestamptz, location text, image text,
  latitude double precision, longitude double precision, ended boolean, off_sale boolean, going_since timestamptz
)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $fn$
  SELECT e.id, e.title, e.start_date, e.end_date, e.location,
         COALESCE(NULLIF(e.images[1], ''), e.source_image_url),
         e.latitude::double precision, e.longitude::double precision,
         (now() >= public.event_listed_until(e) OR private.event_off_sale(e)),
         private.event_off_sale(e),
         g.created_at
    FROM public.event_going g
    JOIN public.events e ON e.id = g.event_id
   WHERE g.user_id = (select auth.uid())
     AND NOT (select public.is_anonymous_session())
     AND e.status IN ('approved', 'cancelled')
   ORDER BY e.start_date, e.id
$fn$;
COMMENT ON FUNCTION public.my_event_plans() IS
  'The signed-in caller''s own going list with ended / off_sale flags. A guest or signed-out caller gets nothing. '
  'See 20261261_event_going.sql.';
REVOKE ALL ON FUNCTION public.my_event_plans() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.my_event_plans() TO authenticated;

-- ─── The public event page (anon) ───────────────────────────────────────────
CREATE OR REPLACE FUNCTION public.event_public_card(p_id uuid)
RETURNS TABLE (
  id uuid, title text, start_date timestamptz, end_date timestamptz, location text, image text, category text,
  price_text text, price_from numeric, ticket_url text, going_count integer, ended boolean
)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $fn$
  SELECT e.id, e.title, e.start_date, e.end_date, e.location,
         COALESCE(NULLIF(e.images[1], ''), e.source_image_url),
         e.category, e.price_text, e.price_from,
         CASE WHEN x.ended THEN NULL ELSE e.ticket_url END,
         CASE WHEN x.ended THEN NULL ELSE public.event_going_count(e.id) END,
         x.ended
    FROM public.events e
   CROSS JOIN LATERAL (SELECT (now() >= public.event_listed_until(e) OR private.event_off_sale(e)) AS ended) x
   WHERE e.id = p_id AND e.status IN ('approved', 'cancelled')
$fn$;
COMMENT ON FUNCTION public.event_public_card(uuid) IS
  'Public event page data. Zero rows unless approved or cancelled. Once ended (past, off sale or cancelled) the ticket '
  'link and the going count are NULL. See 20261261_event_going.sql.';
REVOKE ALL ON FUNCTION public.event_public_card(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.event_public_card(uuid) TO anon, authenticated;

-- ═══ VERIFICATION — inside the transaction ══════════════════════════════════
-- Nothing printed is a user total or id. Every write happens in a subtransaction rolled back by a sentinel
-- error (SQLSTATE AD001); fingerprints of the three new tables taken before and after prove nothing survived.
DO $$
DECLARE
  v_t         text;
  v_rls       boolean;
  v_pol       int;
  v_pol_names text;
  v_priv      text;
  v_sig       record;
  v_cfg       text[];
  v_denied    boolean;
  v_n         int;
  v_n2        int;
  v_u1 uuid; v_u2 uuid; v_u3 uuid;
  v_e1 uuid; v_e_past uuid; v_e_draft uuid; v_e_cx uuid; v_e_gk_now uuid; v_e_gk_old uuid; v_e_gk_19 uuid;
  v_c1 text; v_c2 text; v_cg text;
  v_fp0 text; v_fp1 text;
  v_rolled    boolean := false;
  v_card      record;
BEGIN
  -- ── RLS on all three, and the FULL policy set of each ─────────────────────
  FOREACH v_t IN ARRAY ARRAY['event_going', 'event_reminder_sends', 'event_reminder_runs'] LOOP
    SELECT c.relrowsecurity INTO v_rls FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
     WHERE n.nspname = 'public' AND c.relname = v_t;
    IF v_rls IS DISTINCT FROM true THEN RAISE EXCEPTION 'RLS is not enabled on % (relrowsecurity = %)', v_t, v_rls; END IF;

    SELECT count(*), string_agg(policyname || '(' || cmd || ',' || permissive || ',' || roles::text || ')', ', ' ORDER BY policyname)
      INTO v_pol, v_pol_names FROM pg_policies WHERE schemaname = 'public' AND tablename = v_t;
    RAISE NOTICE '% policies (%): %', v_t, v_pol, coalesce(v_pol_names, '<none>');
    IF v_pol IS DISTINCT FROM (CASE WHEN v_t = 'event_going' THEN 3 ELSE 0 END) THEN
      RAISE EXCEPTION 'unexpected policy count on %: % (%)', v_t, v_pol, coalesce(v_pol_names, '<none>');
    END IF;
  END LOOP;
  SELECT string_agg(policyname || ':' || cmd || ':' || permissive || ':' || roles::text, ',' ORDER BY policyname) INTO v_pol_names
    FROM pg_policies WHERE schemaname = 'public' AND tablename = 'event_going';
  IF v_pol_names IS DISTINCT FROM 'event_going_delete_own:DELETE:PERMISSIVE:{authenticated},event_going_insert_own:INSERT:PERMISSIVE:{authenticated},event_going_select_own:SELECT:PERMISSIVE:{authenticated}' THEN
    RAISE EXCEPTION 'event_going policies are not exactly the three own-row ones: %', v_pol_names;
  END IF;
  IF (SELECT count(*) FROM pg_policies WHERE schemaname = 'public' AND tablename = 'event_going'
        AND (position('is_anonymous_session' IN coalesce(qual, with_check)) = 0
             OR position('auth.uid()' IN coalesce(qual, with_check)) = 0)) IS DISTINCT FROM 0 THEN
    RAISE EXCEPTION 'an event_going policy does not carry both the own-row and the not-a-guest clause';
  END IF;

  -- ── Table grants per role, asked of the catalog ───────────────────────────
  FOREACH v_t IN ARRAY ARRAY['event_going', 'event_reminder_sends', 'event_reminder_runs'] LOOP
    FOREACH v_priv IN ARRAY ARRAY['SELECT','INSERT','UPDATE','DELETE','TRUNCATE','REFERENCES','TRIGGER'] LOOP
      IF has_table_privilege('anon', 'public.' || v_t, v_priv) THEN
        RAISE EXCEPTION 'anon holds % on %', v_priv, v_t;
      END IF;
      IF has_table_privilege('authenticated', 'public.' || v_t, v_priv)
           IS DISTINCT FROM (v_t = 'event_going' AND v_priv IN ('SELECT', 'INSERT', 'DELETE')) THEN
        RAISE EXCEPTION 'authenticated privilege % on % is not as designed', v_priv, v_t;
      END IF;
    END LOOP;
    IF has_any_column_privilege('anon', 'public.' || v_t, 'SELECT,INSERT,UPDATE,REFERENCES')
       OR has_any_column_privilege('authenticated', 'public.' || v_t, 'UPDATE,REFERENCES')
       OR (v_t <> 'event_going' AND has_any_column_privilege('authenticated', 'public.' || v_t, 'SELECT,INSERT')) THEN
      RAISE EXCEPTION 'a column-level grant on % reaches anon or authenticated', v_t;
    END IF;
    IF EXISTS (SELECT 1 FROM pg_class c, aclexplode(c.relacl) a WHERE c.oid = ('public.' || v_t)::regclass AND a.grantee = 0) THEN
      RAISE EXCEPTION 'PUBLIC holds a privilege on %', v_t;
    END IF;
  END LOOP;
  -- positive controls: the allowed paths exist
  IF NOT has_table_privilege('authenticated', 'public.event_going', 'INSERT')
     OR NOT has_table_privilege('service_role', 'public.event_reminder_sends', 'INSERT')
     OR NOT has_table_privilege('service_role', 'public.event_reminder_runs', 'INSERT')
     OR NOT has_table_privilege('service_role', 'public.event_going', 'SELECT') THEN
    RAISE EXCEPTION 'CONTROL FAILED: an allowed grant (authenticated INSERT on event_going / service_role on the ledger) is missing';
  END IF;

  -- ── Foreign keys cascade (read from the catalog) ──────────────────────────
  IF (SELECT count(*) FROM pg_constraint c
       WHERE c.contype = 'f' AND c.confdeltype = 'c'
         AND c.conrelid IN ('public.event_going'::regclass, 'public.event_reminder_sends'::regclass)
         AND ((c.confrelid = 'auth.users'::regclass) OR (c.confrelid = 'public.events'::regclass))) IS DISTINCT FROM 4 THEN
    RAISE EXCEPTION 'event_going and event_reminder_sends must each cascade from auth.users and events (4 foreign keys)';
  END IF;

  -- ── Functions: one overload each, definer / invoker as designed, pinned path, EXECUTE as designed ─
  FOR v_sig IN
    SELECT * FROM (VALUES
      ('public', 'event_going_count',  'public.event_going_count(uuid)',   true,  true,  true),
      ('public', 'event_going_counts', 'public.event_going_counts(uuid[])', true,  true,  true),
      ('public', 'event_public_card',  'public.event_public_card(uuid)',   true,  true,  true),
      ('public', 'my_event_plans',     'public.my_event_plans()',          true,  false, true),
      ('public', 'event_listed_until', 'public.event_listed_until(public.events)', false, false, false),
      ('private', 'event_off_sale',    'private.event_off_sale(public.events)',    false, false, false)
    ) AS x(sch, fname, sig, definer, anon_ok, auth_ok)
  LOOP
    IF (SELECT count(*) FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
         WHERE n.nspname = v_sig.sch AND p.proname = v_sig.fname) IS DISTINCT FROM 1 THEN
      RAISE EXCEPTION '% must exist exactly once (no overloads)', v_sig.fname;
    END IF;
    SELECT p.proconfig INTO v_cfg FROM pg_proc p WHERE p.oid = to_regprocedure(v_sig.sig) AND p.prosecdef IS NOT DISTINCT FROM v_sig.definer;
    IF v_cfg IS NULL OR NOT EXISTS (SELECT 1 FROM unnest(v_cfg) x WHERE x LIKE 'search_path=%') THEN
      RAISE EXCEPTION '% is not (definer = %) with a pinned search_path (proconfig = %)', v_sig.sig, v_sig.definer, coalesce(array_to_string(v_cfg, ', '), '<null / wrong kind>');
    END IF;
    IF (SELECT p.proacl IS NULL FROM pg_proc p WHERE p.oid = to_regprocedure(v_sig.sig))
       OR EXISTS (SELECT 1 FROM pg_proc p, aclexplode(p.proacl) a WHERE p.oid = to_regprocedure(v_sig.sig) AND a.grantee = 0) THEN
      RAISE EXCEPTION 'PUBLIC still holds EXECUTE on % (or the ACL is the default)', v_sig.sig;
    END IF;
    IF has_function_privilege('anon', v_sig.sig, 'EXECUTE') IS DISTINCT FROM v_sig.anon_ok
       OR has_function_privilege('authenticated', v_sig.sig, 'EXECUTE') IS DISTINCT FROM v_sig.auth_ok THEN
      RAISE EXCEPTION 'EXECUTE on % is not as designed (anon %, authenticated %)', v_sig.sig, v_sig.anon_ok, v_sig.auth_ok;
    END IF;
    RAISE NOTICE 'function ok: % (definer %, anon %, authenticated %)', v_sig.sig, v_sig.definer, v_sig.anon_ok, v_sig.auth_ok;
  END LOOP;
  IF strpos(pg_get_functiondef('public.event_going_count(uuid)'::regprocedure), 'c.n >= 3') = 0
     OR strpos(pg_get_functiondef('public.event_going_counts(uuid[])'::regprocedure), 'HAVING count(*) >= 3') = 0 THEN
    RAISE EXCEPTION 'the 3+ count rule is missing from event_going_count / event_going_counts';
  END IF;

  -- ── Behaviour, in a subtransaction that is always rolled back ─────────────
  SELECT array_agg(id ORDER BY id) FILTER (WHERE rn <= 3) INTO v_cfg FROM (
    SELECT u.id::text AS id, row_number() OVER (ORDER BY u.id) AS rn
      FROM auth.users u JOIN public.profiles p ON p.id = u.id
     WHERE coalesce(u.is_anonymous, false) = false) s;
  IF v_cfg IS NULL OR array_length(v_cfg, 1) < 3 THEN
    RAISE EXCEPTION 'need three real non-guest accounts to run the positive controls with';
  END IF;
  v_u1 := v_cfg[1]::uuid; v_u2 := v_cfg[2]::uuid; v_u3 := v_cfg[3]::uuid;
  v_c1 := json_build_object('sub', v_u1, 'role', 'authenticated', 'is_anonymous', false)::text;
  v_c2 := json_build_object('sub', v_u2, 'role', 'authenticated', 'is_anonymous', false)::text;
  -- the SAME person as v_c1 but carrying a guest claim: only the not-a-guest clause can refuse this
  v_cg := json_build_object('sub', v_u1, 'role', 'authenticated', 'is_anonymous', true)::text;

  SELECT md5(coalesce((SELECT string_agg(t::text, '|' ORDER BY t.user_id, t.event_id) FROM public.event_going t), '')
          || '#' || coalesce((SELECT string_agg(t::text, '|' ORDER BY t.user_id, t.event_id, t.kind) FROM public.event_reminder_sends t), '')
          || '#' || coalesce((SELECT string_agg(t.id::text, '|' ORDER BY t.id) FROM public.event_reminder_runs t), '')) INTO v_fp0;

  BEGIN
    PERFORM set_config('request.jwt.claims', '', true);

    INSERT INTO public.events (title, organizer_name, status, start_date, end_date, ticket_url, category)
    VALUES ('zz-probe-20261261', 'zz-probe', 'approved', now() + interval '400 days', now() + interval '401 days', 'https://example.invalid/t?aff=1', 'other')
    RETURNING id INTO v_e1;
    INSERT INTO public.events (title, organizer_name, status, start_date, end_date, ticket_url)
    VALUES ('zz-probe-20261261-past', 'zz-probe', 'approved', now() - interval '3 days', now() - interval '2 days', 'https://example.invalid/past')
    RETURNING id INTO v_e_past;
    INSERT INTO public.events (title, organizer_name, status, start_date)
    VALUES ('zz-probe-20261261-draft', 'zz-probe', 'draft', now() + interval '400 days') RETURNING id INTO v_e_draft;
    INSERT INTO public.events (title, organizer_name, status, start_date, end_date, ticket_url)
    VALUES ('zz-probe-20261261-cx', 'zz-probe', 'cancelled', now() + interval '400 days', now() + interval '401 days', 'https://example.invalid/cx')
    RETURNING id INTO v_e_cx;
    INSERT INTO public.events (title, organizer_name, status, start_date, end_date, source, last_seen_at)
    VALUES ('zz-probe-20261261-gk-now', 'zz-probe', 'approved', now() + interval '400 days', now() + interval '401 days', 'gisekibris', now())
    RETURNING id INTO v_e_gk_now;
    INSERT INTO public.events (title, organizer_name, status, start_date, end_date, source, last_seen_at)
    VALUES ('zz-probe-20261261-gk-old', 'zz-probe', 'approved', now() + interval '400 days', now() + interval '401 days', 'gisekibris', now() - interval '21 hours')
    RETURNING id INTO v_e_gk_old;
    INSERT INTO public.events (title, organizer_name, status, start_date, end_date, source, last_seen_at)
    VALUES ('zz-probe-20261261-gk-19', 'zz-probe', 'approved', now() + interval '400 days', now() + interval '401 days', 'gisekibris', now() - interval '19 hours')
    RETURNING id INTO v_e_gk_19;

    -- ── the helpers ──
    IF (SELECT public.event_listed_until(e) FROM public.events e WHERE e.id = v_e1) IS DISTINCT FROM (SELECT end_date FROM public.events WHERE id = v_e1) THEN
      RAISE EXCEPTION 'event_listed_until ignored end_date';
    END IF;
    -- no end_date: 06:00 Famagusta the day after the local start date. 2026-12-10 23:30 local -> 2026-12-11 06:00 local = 04:00 UTC (winter, +02).
    UPDATE public.events SET end_date = NULL, start_date = '2026-12-10 21:30+00' WHERE id = v_e_draft;
    IF (SELECT public.event_listed_until(e) FROM public.events e WHERE e.id = v_e_draft) IS DISTINCT FROM '2026-12-11 04:00+00'::timestamptz THEN
      RAISE EXCEPTION 'event_listed_until (winter, no end_date) is %, expected 2026-12-11 04:00 UTC', (SELECT public.event_listed_until(e) FROM public.events e WHERE e.id = v_e_draft);
    END IF;
    UPDATE public.events SET start_date = '2027-07-10 18:00+00' WHERE id = v_e_draft;   -- 21:00 local (+03)
    IF (SELECT public.event_listed_until(e) FROM public.events e WHERE e.id = v_e_draft) IS DISTINCT FROM '2027-07-11 03:00+00'::timestamptz THEN
      RAISE EXCEPTION 'event_listed_until (summer, no end_date) is %, expected 2027-07-11 03:00 UTC', (SELECT public.event_listed_until(e) FROM public.events e WHERE e.id = v_e_draft);
    END IF;
    UPDATE public.events SET start_date = now() + interval '400 days' WHERE id = v_e_draft;

    IF (SELECT private.event_off_sale(e) FROM public.events e WHERE e.id = v_e1) IS DISTINCT FROM false
       OR (SELECT private.event_off_sale(e) FROM public.events e WHERE e.id = v_e_cx) IS DISTINCT FROM true
       OR (SELECT private.event_off_sale(e) FROM public.events e WHERE e.id = v_e_gk_now) IS DISTINCT FROM false
       OR (SELECT private.event_off_sale(e) FROM public.events e WHERE e.id = v_e_gk_19) IS DISTINCT FROM false
       OR (SELECT private.event_off_sale(e) FROM public.events e WHERE e.id = v_e_gk_old) IS DISTINCT FROM true THEN
      RAISE EXCEPTION 'private.event_off_sale: manual false / cancelled true / seen-now false / 19 h false / 21 h true did not all hold';
    END IF;

    -- ── the count rule: NULL at 0, 1 and 2; 3 at 3 ──
    INSERT INTO public.event_going (user_id, event_id) VALUES (v_u1, v_e1);
    IF public.event_going_count(v_e1) IS NOT NULL THEN RAISE EXCEPTION 'event_going_count returned a number for 1 going'; END IF;
    INSERT INTO public.event_going (user_id, event_id) VALUES (v_u2, v_e1);
    IF public.event_going_count(v_e1) IS NOT NULL THEN RAISE EXCEPTION 'event_going_count returned a number for 2 going'; END IF;
    IF EXISTS (SELECT 1 FROM public.event_going_counts(ARRAY[v_e1])) THEN RAISE EXCEPTION 'event_going_counts returned a row for 2 going'; END IF;
    IF public.event_going_count(v_e_past) IS NOT NULL THEN RAISE EXCEPTION 'event_going_count returned a number for 0 going'; END IF;
    INSERT INTO public.event_going (user_id, event_id) VALUES (v_u3, v_e1);
    IF public.event_going_count(v_e1) IS DISTINCT FROM 3 THEN RAISE EXCEPTION 'event_going_count did not return 3 for 3 going'; END IF;
    SELECT count(*), max(n) INTO v_n, v_n2 FROM public.event_going_counts(ARRAY[v_e1, v_e_past, v_e_draft, gen_random_uuid()]);
    IF v_n IS DISTINCT FROM 1 OR v_n2 IS DISTINCT FROM 3 THEN RAISE EXCEPTION 'event_going_counts did not return exactly the one event with 3 going'; END IF;
    IF EXISTS (SELECT 1 FROM public.event_going_counts(NULL)) THEN RAISE EXCEPTION 'event_going_counts(NULL) returned rows'; END IF;
    -- the past event gets 3 going too: the count itself is fine, the public card must still hide it
    INSERT INTO public.event_going (user_id, event_id) VALUES (v_u1, v_e_past), (v_u2, v_e_past), (v_u3, v_e_past);
    -- a draft event never counts
    INSERT INTO public.event_going (user_id, event_id) VALUES (v_u1, v_e_draft), (v_u2, v_e_draft), (v_u3, v_e_draft);
    IF public.event_going_count(v_e_draft) IS NOT NULL THEN RAISE EXCEPTION 'a draft event returned a going count'; END IF;
    -- u1 also goes to the off-sale and the cancelled event (for my_event_plans)
    INSERT INTO public.event_going (user_id, event_id) VALUES (v_u1, v_e_gk_old), (v_u1, v_e_cx);

    -- anon and a guest can call the count (the legitimate paths)
    SET LOCAL ROLE anon;
    PERFORM set_config('request.jwt.claims', '', true);
    IF public.event_going_count(v_e1) IS DISTINCT FROM 3 THEN RESET ROLE; RAISE EXCEPTION 'anon cannot read the 3+ count'; END IF;
    IF public.event_going_count(v_e_cx) IS NOT NULL THEN RESET ROLE; RAISE EXCEPTION 'anon saw a number for one going'; END IF;
    RESET ROLE;
    SET LOCAL ROLE authenticated;
    PERFORM set_config('request.jwt.claims', v_cg, true);
    IF public.event_going_count(v_e1) IS DISTINCT FROM 3 THEN RESET ROLE; RAISE EXCEPTION 'a guest cannot read the 3+ count'; END IF;
    RESET ROLE;

    -- ── the public card: live event ──
    SET LOCAL ROLE anon;
    PERFORM set_config('request.jwt.claims', '', true);
    SELECT * INTO v_card FROM public.event_public_card(v_e1);
    IF v_card.id IS DISTINCT FROM v_e1 OR v_card.ended IS DISTINCT FROM false
       OR v_card.going_count IS DISTINCT FROM 3 OR v_card.ticket_url IS DISTINCT FROM 'https://example.invalid/t?aff=1' THEN
      RESET ROLE; RAISE EXCEPTION 'public card of a live event: ended %, going %, ticket link % (expected false / 3 / unchanged)', v_card.ended, v_card.going_count, v_card.ticket_url;
    END IF;
    -- past event: ended, link and count hidden (control: the same event still has 3 going and the card exists)
    SELECT * INTO v_card FROM public.event_public_card(v_e_past);
    IF v_card.id IS DISTINCT FROM v_e_past OR v_card.ended IS DISTINCT FROM true OR v_card.ticket_url IS NOT NULL OR v_card.going_count IS NOT NULL THEN
      RESET ROLE; RAISE EXCEPTION 'public card of a past event: ended %, link %, going % (expected true / NULL / NULL)', v_card.ended, v_card.ticket_url, v_card.going_count;
    END IF;
    SELECT * INTO v_card FROM public.event_public_card(v_e_cx);
    IF v_card.id IS DISTINCT FROM v_e_cx OR v_card.ended IS DISTINCT FROM true OR v_card.ticket_url IS NOT NULL THEN
      RESET ROLE; RAISE EXCEPTION 'public card of a cancelled event must exist, ended, no link';
    END IF;
    SELECT * INTO v_card FROM public.event_public_card(v_e_gk_old);
    IF v_card.ended IS DISTINCT FROM true OR v_card.ticket_url IS NOT NULL THEN
      RESET ROLE; RAISE EXCEPTION 'public card of an off-sale (dropped from feed) event must be ended';
    END IF;
    IF EXISTS (SELECT 1 FROM public.event_public_card(v_e_draft)) THEN RESET ROLE; RAISE EXCEPTION 'public card returned a draft event'; END IF;
    IF EXISTS (SELECT 1 FROM public.event_public_card(gen_random_uuid())) THEN RESET ROLE; RAISE EXCEPTION 'public card returned an unknown id'; END IF;
    RESET ROLE;

    -- ── my_event_plans: own rows only, approved/cancelled only, flags ──
    SET LOCAL ROLE authenticated;
    PERFORM set_config('request.jwt.claims', v_c1, true);
    SELECT count(*) INTO v_n FROM public.my_event_plans();     -- e1, past, gk_old, cx (draft excluded)
    SELECT count(*) INTO v_n2 FROM public.my_event_plans() WHERE ended;
    IF v_n IS DISTINCT FROM 4 OR v_n2 IS DISTINCT FROM 3 THEN
      RESET ROLE; RAISE EXCEPTION 'my_event_plans for the owner: % rows / % ended (expected 4 / 3)', v_n, v_n2;
    END IF;
    IF (SELECT off_sale FROM public.my_event_plans() WHERE event_id = v_e_gk_old) IS DISTINCT FROM true
       OR (SELECT off_sale FROM public.my_event_plans() WHERE event_id = v_e1) IS DISTINCT FROM false THEN
      RESET ROLE; RAISE EXCEPTION 'my_event_plans off_sale flag wrong';
    END IF;
    PERFORM set_config('request.jwt.claims', v_c2, true);
    SELECT count(*) INTO v_n FROM public.my_event_plans();     -- e1, past (draft excluded): u2 sees only its own rows
    IF v_n IS DISTINCT FROM 2 THEN RESET ROLE; RAISE EXCEPTION 'my_event_plans for a second person returned % rows (expected its own 2)', v_n; END IF;
    PERFORM set_config('request.jwt.claims', v_cg, true);       -- the guest claim on the same person: nothing
    SELECT count(*) INTO v_n FROM public.my_event_plans();
    IF v_n IS DISTINCT FROM 0 THEN RESET ROLE; RAISE EXCEPTION 'a guest session read my_event_plans rows'; END IF;
    RESET ROLE;
    SET LOCAL ROLE anon;
    PERFORM set_config('request.jwt.claims', '', true);
    v_denied := false;
    BEGIN PERFORM * FROM public.my_event_plans(); EXCEPTION WHEN insufficient_privilege THEN v_denied := true; END;
    RESET ROLE;
    IF NOT v_denied THEN RAISE EXCEPTION 'signed-out anon could call my_event_plans'; END IF;

    -- ── event_going RLS: the real person is the control, the guest claim is the denial ──
    SET LOCAL ROLE authenticated;
    PERFORM set_config('request.jwt.claims', v_c1, true);
    SELECT count(*) INTO v_n FROM public.event_going;           -- own rows only: e1, past, draft, gk_old, cx
    IF v_n IS DISTINCT FROM 5 THEN RESET ROLE; RAISE EXCEPTION 'CONTROL FAILED: the owner reads % of its own 5 rows', v_n; END IF;
    IF EXISTS (SELECT 1 FROM public.event_going WHERE user_id IS DISTINCT FROM v_u1) THEN
      RESET ROLE; RAISE EXCEPTION 'a customer can read another customer''s going rows';
    END IF;
    PERFORM set_config('request.jwt.claims', v_cg, true);
    SELECT count(*) INTO v_n FROM public.event_going;
    IF v_n IS DISTINCT FROM 0 THEN RESET ROLE; RAISE EXCEPTION 'a guest session read % going rows', v_n; END IF;
    v_denied := false;
    BEGIN INSERT INTO public.event_going (user_id, event_id) VALUES (v_u1, v_e_gk_now);
    EXCEPTION WHEN insufficient_privilege THEN v_denied := true; END;
    IF NOT v_denied THEN RESET ROLE; RAISE EXCEPTION 'a guest session inserted into event_going'; END IF;
    DELETE FROM public.event_going WHERE user_id = v_u1;
    GET DIAGNOSTICS v_n = ROW_COUNT;
    IF v_n IS DISTINCT FROM 0 THEN RESET ROLE; RAISE EXCEPTION 'a guest session deleted % going rows', v_n; END IF;

    PERFORM set_config('request.jwt.claims', v_c1, true);
    -- control: the same person, not a guest, inserts on a future approved event
    INSERT INTO public.event_going (user_id, event_id) VALUES (v_u1, v_e_gk_now);
    -- refusals: someone else's id, a past event, a draft that already had a row (use another draft), a cancelled event
    v_denied := false;
    BEGIN INSERT INTO public.event_going (user_id, event_id) VALUES (v_u2, v_e_gk_now);
    EXCEPTION WHEN insufficient_privilege THEN v_denied := true; END;
    IF NOT v_denied THEN RESET ROLE; RAISE EXCEPTION 'a person inserted a going row for someone else'; END IF;
    v_denied := false;
    BEGIN INSERT INTO public.event_going (user_id, event_id) VALUES (v_u1, v_e_gk_19);
          DELETE FROM public.event_going WHERE user_id = v_u1 AND event_id = v_e_gk_19;
    EXCEPTION WHEN insufficient_privilege THEN v_denied := true; END;
    IF v_denied THEN RESET ROLE; RAISE EXCEPTION 'CONTROL FAILED: a future approved event refused the owner'; END IF;
    FOREACH v_priv IN ARRAY ARRAY['past', 'draft', 'cancelled'] LOOP
      v_denied := false;
      BEGIN
        DELETE FROM public.event_going WHERE user_id = v_u1 AND event_id IN (v_e_past, v_e_draft, v_e_cx);
        INSERT INTO public.event_going (user_id, event_id)
        VALUES (v_u1, CASE v_priv WHEN 'past' THEN v_e_past WHEN 'draft' THEN v_e_draft ELSE v_e_cx END);
      EXCEPTION WHEN insufficient_privilege THEN v_denied := true; END;
      IF NOT v_denied THEN RESET ROLE; RAISE EXCEPTION 'event_going accepted a going row on a % event', v_priv; END IF;
    END LOOP;
    -- no UPDATE for anyone
    v_denied := false;
    BEGIN UPDATE public.event_going SET created_at = now() WHERE user_id = v_u1;
    EXCEPTION WHEN insufficient_privilege THEN v_denied := true; END;
    IF NOT v_denied THEN RESET ROLE; RAISE EXCEPTION 'an UPDATE on event_going was allowed'; END IF;
    -- DELETE: own row goes (control), another person's row is untouched
    PERFORM set_config('request.jwt.claims', v_c2, true);
    DELETE FROM public.event_going WHERE event_id = v_e1 AND user_id = v_u1;
    GET DIAGNOSTICS v_n = ROW_COUNT;
    IF v_n IS DISTINCT FROM 0 THEN RESET ROLE; RAISE EXCEPTION 'a person deleted another person''s going row'; END IF;
    DELETE FROM public.event_going WHERE event_id = v_e1 AND user_id = v_u2;
    GET DIAGNOSTICS v_n = ROW_COUNT;
    IF v_n IS DISTINCT FROM 1 THEN RESET ROLE; RAISE EXCEPTION 'CONTROL FAILED: a person could not delete their own going row'; END IF;
    RESET ROLE;
    SET LOCAL ROLE anon;
    PERFORM set_config('request.jwt.claims', '', true);
    FOREACH v_priv IN ARRAY ARRAY['SELECT', 'INSERT', 'DELETE'] LOOP
      v_denied := false;
      BEGIN
        IF v_priv = 'SELECT' THEN PERFORM 1 FROM public.event_going LIMIT 1;
        ELSIF v_priv = 'INSERT' THEN INSERT INTO public.event_going (user_id, event_id) VALUES (v_u1, v_e_gk_19);
        ELSE DELETE FROM public.event_going; END IF;
      EXCEPTION WHEN insufficient_privilege THEN v_denied := true; END;
      IF NOT v_denied THEN RESET ROLE; RAISE EXCEPTION 'signed-out anon could % event_going', v_priv; END IF;
    END LOOP;
    RESET ROLE;

    -- ── the events delete cascades to both tables ──
    INSERT INTO public.event_reminder_sends (user_id, event_id, kind) VALUES (v_u1, v_e_gk_now, 'day_before');
    DELETE FROM public.events WHERE id = v_e_gk_now;
    IF EXISTS (SELECT 1 FROM public.event_going WHERE event_id = v_e_gk_now)
       OR EXISTS (SELECT 1 FROM public.event_reminder_sends WHERE event_id = v_e_gk_now) THEN
      RAISE EXCEPTION 'deleting an event left going or ledger rows behind';
    END IF;

    -- ── the ledger: service role works (control), app roles do not; ON CONFLICT DO NOTHING claims once ──
    SET LOCAL ROLE service_role;
    INSERT INTO public.event_reminder_sends (user_id, event_id, kind) VALUES (v_u1, v_e1, 'three_hours');
    INSERT INTO public.event_reminder_sends (user_id, event_id, kind) VALUES (v_u1, v_e1, 'three_hours') ON CONFLICT DO NOTHING;
    GET DIAGNOSTICS v_n = ROW_COUNT;
    IF v_n IS DISTINCT FROM 0 THEN RESET ROLE; RAISE EXCEPTION 'the ledger claimed the same (user, event, kind) twice'; END IF;
    INSERT INTO public.event_reminder_runs (outcome) VALUES ('nothing_due');
    SELECT count(*) INTO v_n FROM public.event_reminder_sends WHERE event_id = v_e1;
    IF v_n IS DISTINCT FROM 1 THEN RESET ROLE; RAISE EXCEPTION 'CONTROL FAILED: the service role could not use the ledger'; END IF;
    RESET ROLE;
    v_denied := false;
    BEGIN INSERT INTO public.event_reminder_sends (user_id, event_id, kind) VALUES (v_u1, v_e1, 'nope');
    EXCEPTION WHEN check_violation THEN v_denied := true; END;
    IF NOT v_denied THEN RAISE EXCEPTION 'the ledger kind CHECK accepted an unknown kind'; END IF;
    FOREACH v_t IN ARRAY ARRAY['event_reminder_sends', 'event_reminder_runs'] LOOP
      FOREACH v_priv IN ARRAY ARRAY['SELECT', 'INSERT', 'DELETE'] LOOP
        v_denied := false;
        SET LOCAL ROLE authenticated;
        PERFORM set_config('request.jwt.claims', v_c1, true);
        BEGIN
          IF v_priv = 'SELECT' THEN EXECUTE format('SELECT 1 FROM public.%I LIMIT 1', v_t);
          ELSIF v_priv = 'INSERT' THEN
            IF v_t = 'event_reminder_sends' THEN INSERT INTO public.event_reminder_sends (user_id, event_id, kind) VALUES (v_u1, v_e1, 'day_before');
            ELSE INSERT INTO public.event_reminder_runs (outcome) VALUES ('sent'); END IF;
          ELSE EXECUTE format('DELETE FROM public.%I', v_t); END IF;
        EXCEPTION WHEN insufficient_privilege THEN v_denied := true; END;
        RESET ROLE;
        IF NOT v_denied THEN RAISE EXCEPTION 'authenticated could % %', v_priv, v_t; END IF;
      END LOOP;
    END LOOP;

    RAISE EXCEPTION 'rollback checks' USING ERRCODE = 'AD001';
  EXCEPTION WHEN SQLSTATE 'AD001' THEN
    v_rolled := true;
  END;

  RESET ROLE;
  PERFORM set_config('request.jwt.claims', '', true);
  IF NOT v_rolled THEN RAISE EXCEPTION 'the verification subtransaction did not end in its rollback'; END IF;
  SELECT md5(coalesce((SELECT string_agg(t::text, '|' ORDER BY t.user_id, t.event_id) FROM public.event_going t), '')
          || '#' || coalesce((SELECT string_agg(t::text, '|' ORDER BY t.user_id, t.event_id, t.kind) FROM public.event_reminder_sends t), '')
          || '#' || coalesce((SELECT string_agg(t.id::text, '|' ORDER BY t.id) FROM public.event_reminder_runs t), '')) INTO v_fp1;
  IF v_fp1 IS DISTINCT FROM v_fp0 THEN RAISE EXCEPTION 'the verification writes survived their rollback'; END IF;

  RAISE NOTICE 'event_going verified: RLS on all three, 3 own-row policies (guest clause isolated), ledger + runs have 0 policies and no app grant, FKs cascade, 3+ count NULL at 0/1/2 and 3 at 3, public card hides link and count once ended, my_event_plans own rows only, test writes rolled back (fingerprint unchanged)';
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
VALUES ('20261261_event_going.sql', '8c135a454f7d8eda231515ac44afcf0ae08ff8559ac7d31204a16fed259e0fe0')
ON CONFLICT (filename) DO UPDATE
  SET checksum = excluded.checksum, applied_at = now(), applied_by = current_user;
-- ─── ledger:stamp:end ────────────────────────────────────────────────
COMMIT;
RESET ROLE;

NOTIFY pgrst, 'reload schema';

-- ─── REVERT ────────────────────────────────────────────────────────────────
--   BEGIN;
--     SET ROLE postgres;
--     DROP FUNCTION IF EXISTS public.event_public_card(uuid);
--     DROP FUNCTION IF EXISTS public.my_event_plans();
--     DROP FUNCTION IF EXISTS public.event_going_counts(uuid[]);
--     DROP FUNCTION IF EXISTS public.event_going_count(uuid);
--     DROP FUNCTION IF EXISTS private.event_off_sale(public.events);
--     DROP FUNCTION IF EXISTS public.event_listed_until(public.events);
--     DROP TABLE IF EXISTS public.event_reminder_runs, public.event_reminder_sends, public.event_going;
--   COMMIT;
--   RESET ROLE;
--   NOTIFY pgrst, 'reload schema';
