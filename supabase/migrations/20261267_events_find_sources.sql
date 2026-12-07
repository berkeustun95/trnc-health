-- ═══════════════════════════════════════════════════════════════════════════
-- events "find" (round 2, DB slice): event_venue_places, event_sources, preview_official_events()
-- (Behind EVENTS_FIND_LIVE = false: nothing here is reachable from the live app. Additive only: the
--  events table, its columns, policies, grants and triggers are NOT touched.)
--
-- ▶ ONE BLOCK: BEGIN … COMMIT with every assertion inside. A failing assertion applies nothing, and the
--   file is re-runnable. The proof writes fixtures and rolls them back by a sentinel; it prints no totals
--   and no ids (Actions logs are public).
--
-- ─── WHAT IT DOES, IN PLAIN ENGLISH ─────────────────────────────────────────
--   • event_venue_places: a short, hand-curated list "this event venue text = that Explore place", so an
--     event at 'Chamada Club' can open the Chamada Beach Club page. Never matched automatically. Four rows
--     are seeded (Berke, 2026-12-07); each place id must exist exactly once in places or nothing applies.
--     Pera Mackenzie is deliberately NOT linked.
--   • event_sources: which official source (a municipality / university) announced an event, with the link
--     to the original post. Written only by the import (service role).
--   • preview_official_events(): lets the ADA Preview app (and only it) list the official events that are
--     still DRAFT, so they can be checked before go-live. The production app reads only approved rows.
--
-- ─── RLS / GRANTS IN PLAIN ENGLISH ──────────────────────────────────────────
--   event_venue_places (1 policy)
--     READ   everyone, signed in or not (anon, guests, customers): it is a public venue → place map.
--     WRITE  nobody through the API (no INSERT/UPDATE/DELETE policy, no grant). Only the table owner / the
--            service role, i.e. a migration or the import, can change it.
--   event_sources (1 policy)
--     READ   signed-in sessions only (guests included, anon NOT), and only the rows of an event that is
--            approved AND that the caller's own events policy lets them see. A draft / pending / rejected
--            event's sources are invisible (an event's organiser seeing their own draft is not enough: the
--            policy demands status = 'approved').
--     WRITE  nobody through the API. Service role only (the import).
--   preview_official_events() (SECURITY DEFINER, search_path '', owner postgres, STABLE)
--     Returns NOTHING unless the request carries the ADA Preview key (public.is_previewer()). With the key,
--     whoever is signed in (or not): the official DRAFT events that have not yet left the list, the same
--     columns the app list reads, plus their sources. Never organizer_id. It is callable by anon and
--     authenticated, so the Preview app works logged out; a production request without the key gets an
--     empty set. Read only.
--   ⚠ Deviation from the 20261120 reuse contract ("is_previewer() only in SELECT policies, paired with an
--     unpublished restriction"): here it gates a read-only SECURITY DEFINER function, paired with
--     status = 'draft' AND source = 'official' AND at least one event_sources row (a customer can label their own
--     draft 'official'; only service_role writes event_sources). The verify_schema policy counters (they count POLICIES) are
--     unaffected; the contract is kept in spirit (previewer-only, unpublished rows only, no writes).
--
-- ─── NOTES ──────────────────────────────────────────────────────────────────
--   "still listed" is inlined (end_date, else 06:00 Asia/Famagusta the day after the local start date) rather
--   than calling event_listed_until(), so this file does not depend on 20261261 being applied.
-- ═══════════════════════════════════════════════════════════════════════════

BEGIN;

SET ROLE postgres;

-- ─── Pre-state ──────────────────────────────────────────────────────────────
DO $$
BEGIN
  IF to_regclass('public.events') IS NULL OR to_regclass('public.places') IS NULL
     OR to_regprocedure('public.is_previewer()') IS NULL OR to_regnamespace('private') IS NULL THEN
    RAISE EXCEPTION 'pre-state: events, places, is_previewer() (20261120) or schema private missing. Nothing applied.';
  END IF;
END $$;

-- ─── event_venue_places ─────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS public.event_venue_places (
  venue      text        NOT NULL,
  place_id   uuid        NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT event_venue_places_pkey PRIMARY KEY (venue),
  CONSTRAINT event_venue_places_place_id_fkey FOREIGN KEY (place_id) REFERENCES public.places (id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS event_venue_places_place_idx ON public.event_venue_places (place_id);
COMMENT ON TABLE public.event_venue_places IS
  'Hand-curated event venue text -> Explore place link (never auto-matched). Public read; no API writes. 20261267.';
ALTER TABLE public.event_venue_places ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "event_venue_places_select" ON public.event_venue_places;
CREATE POLICY "event_venue_places_select" ON public.event_venue_places
  FOR SELECT TO anon, authenticated USING (true);
REVOKE ALL ON public.event_venue_places FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.event_venue_places TO anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.event_venue_places TO service_role;

DO $$
DECLARE r record; v_n int;
BEGIN
  FOR r IN SELECT * FROM (VALUES
      ('Chamada Club',         'fc64a82e-d758-49df-91fb-f099734e1504'::uuid),
      ('Esentepe Public Beach','87172510-afce-48f9-9be8-e311601f03bd'::uuid),
      ('Bellapais Manastırı',  'd1d9761c-a9e8-4f62-8b3b-4c0b6b8fdf7c'::uuid),
      ('Salamis Antik Tiyatro','28f69a7c-48f1-4a51-b84e-37beda5e29b8'::uuid)) AS x(venue, pid) LOOP
    SELECT count(*) INTO v_n FROM public.places WHERE id = r.pid;
    IF v_n IS DISTINCT FROM 1 THEN
      RAISE EXCEPTION 'seed: venue "%" -> expected exactly one places row for the id, found %. Nothing applied.', r.venue, v_n;
    END IF;
    INSERT INTO public.event_venue_places (venue, place_id) VALUES (r.venue, r.pid) ON CONFLICT (venue) DO NOTHING;
  END LOOP;
END $$;

-- ─── event_sources ──────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS public.event_sources (
  id            uuid        NOT NULL DEFAULT gen_random_uuid(),
  event_id      uuid        NOT NULL,
  source        text        NOT NULL,
  external_id   text        NOT NULL,
  url           text        NOT NULL,
  title_i18n    jsonb,
  first_seen_at timestamptz NOT NULL DEFAULT now(),
  last_seen_at  timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT event_sources_pkey PRIMARY KEY (id),
  CONSTRAINT event_sources_event_id_fkey FOREIGN KEY (event_id) REFERENCES public.events (id) ON DELETE CASCADE,
  CONSTRAINT event_sources_source_check CHECK (source IN ('gazimagusa', 'girne', 'arucad', 'eul', 'ciu')),
  CONSTRAINT event_sources_external_id_check CHECK (char_length(external_id) BETWEEN 1 AND 200),
  CONSTRAINT event_sources_url_check CHECK (url ~ '^https://' AND char_length(url) <= 2000),
  CONSTRAINT event_sources_title_i18n_check CHECK (
    title_i18n IS NULL OR (
      jsonb_typeof(title_i18n) = 'object'
      AND title_i18n <> '{}'::jsonb
      AND (title_i18n - 'tr' - 'en') = '{}'::jsonb
      AND COALESCE(jsonb_typeof(title_i18n -> 'tr'), 'string') = 'string'
      AND COALESCE(jsonb_typeof(title_i18n -> 'en'), 'string') = 'string'
      AND char_length(COALESCE(title_i18n ->> 'tr', '')) <= 300
      AND char_length(COALESCE(title_i18n ->> 'en', '')) <= 300)),
  CONSTRAINT event_sources_source_external_id_key UNIQUE (source, external_id)
);
CREATE INDEX IF NOT EXISTS event_sources_event_idx ON public.event_sources (event_id);
COMMENT ON TABLE public.event_sources IS
  'Official-source mentions of an event (the municipality / university post). Signed-in read of approved events only; service-role writes. 20261267.';
ALTER TABLE public.event_sources ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "event_sources_select_approved" ON public.event_sources;
CREATE POLICY "event_sources_select_approved" ON public.event_sources
  FOR SELECT TO authenticated
  USING (EXISTS (SELECT 1 FROM public.events e WHERE e.id = event_sources.event_id AND e.status = 'approved'));
REVOKE ALL ON public.event_sources FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.event_sources TO authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.event_sources TO service_role;

-- ─── preview_official_events() ──────────────────────────────────────────────
CREATE OR REPLACE FUNCTION public.preview_official_events()
RETURNS TABLE (
  id uuid, title text, description text, description_i18n jsonb, images text[],
  start_date timestamptz, end_date timestamptz, location text, location_url text,
  organizer_name text, category text, ticket_url text, latitude numeric, longitude numeric,
  price_from numeric, price_text text, source text, sources jsonb)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $fn$
  SELECT e.id, e.title, e.description, e.description_i18n, e.images,
         e.start_date, e.end_date, e.location, e.location_url,
         e.organizer_name, e.category, e.ticket_url, e.latitude, e.longitude,
         e.price_from, e.price_text, e.source,
         COALESCE((SELECT jsonb_agg(jsonb_build_object('source', s.source, 'url', s.url, 'title_i18n', s.title_i18n)
                                    ORDER BY s.source, s.external_id)
                     FROM public.event_sources s WHERE s.event_id = e.id), '[]'::jsonb)
    FROM public.events e
   WHERE (SELECT public.is_previewer())
     AND e.source = 'official' AND e.status = 'draft'
     AND EXISTS (SELECT 1 FROM public.event_sources es WHERE es.event_id = e.id)
     AND COALESCE(e.end_date,
           (((e.start_date AT TIME ZONE 'Asia/Famagusta')::date + 1)::timestamp + interval '6 hours') AT TIME ZONE 'Asia/Famagusta'
         ) > now()
   ORDER BY e.start_date, e.id
$fn$;
ALTER FUNCTION public.preview_official_events() OWNER TO postgres;
REVOKE ALL ON FUNCTION public.preview_official_events() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.preview_official_events() TO anon, authenticated;
COMMENT ON FUNCTION public.preview_official_events() IS
  'Official DRAFT events (still listed) with their sources, for the ADA Preview app only: empty unless is_previewer(). Never organizer_id. Read only. 20261267.';

-- ─── Post-state + proof ─────────────────────────────────────────────────────
DO $$
DECLARE
  t text; v_n int; v_names text; v_fn record; v_hashes int; v_ok boolean;
  v_d uuid; v_old uuid; v_dm uuid; v_ap uuid; v_self uuid; v_nself int;
  r record; h record; v_cnt int; v_srcs jsonb; v_report text := '';
  c_key constant text := 'zz-20261267-probe-key-not-a-secret';
BEGIN
  -- Seed: exactly the 4 curated rows, mapped as intended.
  SELECT count(*) INTO v_n FROM public.event_venue_places;
  IF v_n IS DISTINCT FROM 4 THEN RAISE EXCEPTION 'event_venue_places has % rows, expected exactly the 4 seeds', v_n; END IF;
  SELECT count(*) INTO v_n FROM public.event_venue_places v WHERE (v.venue, v.place_id::text) IN (
    ('Chamada Club', 'fc64a82e-d758-49df-91fb-f099734e1504'), ('Esentepe Public Beach', '87172510-afce-48f9-9be8-e311601f03bd'),
    ('Bellapais Manastırı', 'd1d9761c-a9e8-4f62-8b3b-4c0b6b8fdf7c'), ('Salamis Antik Tiyatro', '28f69a7c-48f1-4a51-b84e-37beda5e29b8'));
  IF v_n IS DISTINCT FROM 4 THEN RAISE EXCEPTION 'event_venue_places rows do not match the approved mapping (% of 4)', v_n; END IF;
  IF EXISTS (SELECT 1 FROM public.event_venue_places WHERE venue ILIKE '%Mackenzie%') THEN RAISE EXCEPTION 'Pera Mackenzie must not be linked'; END IF;

  -- Full policy sets (permissive-OR: assert everything reaching each table, print the names).
  FOREACH t IN ARRAY ARRAY['event_venue_places', 'event_sources'] LOOP
    IF NOT (SELECT c.relrowsecurity FROM pg_class c WHERE c.oid = to_regclass('public.' || t)) THEN RAISE EXCEPTION '% has RLS off', t; END IF;
    SELECT count(*), string_agg(policyname::text, ', ' ORDER BY policyname) INTO v_n, v_names FROM pg_policies WHERE schemaname = 'public' AND tablename = t;
    IF v_n IS DISTINCT FROM 1 THEN RAISE EXCEPTION '% has % policies (%), expected exactly 1', t, v_n, v_names; END IF;
    v_report := v_report || format(E'\n  %s policies (%s): %s', t, v_n, v_names);
  END LOOP;
  IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'public' AND tablename = 'event_venue_places' AND policyname = 'event_venue_places_select'
                 AND cmd = 'SELECT' AND permissive = 'PERMISSIVE' AND roles::text[] = ARRAY['anon', 'authenticated']::text[] AND qual = 'true' AND with_check IS NULL) THEN
    RAISE EXCEPTION 'event_venue_places_select has the wrong shape';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'public' AND tablename = 'event_sources' AND policyname = 'event_sources_select_approved'
                 AND cmd = 'SELECT' AND permissive = 'PERMISSIVE' AND roles::text[] = ARRAY['authenticated']::text[]
                 AND qual LIKE '%approved%' AND qual LIKE '%events%' AND with_check IS NULL) THEN
    RAISE EXCEPTION 'event_sources_select_approved has the wrong shape';
  END IF;

  -- Grants by name (has_table_privilege resolves inherited grants).
  IF NOT has_table_privilege('anon', 'public.event_venue_places', 'SELECT') OR NOT has_table_privilege('authenticated', 'public.event_venue_places', 'SELECT')
     OR has_table_privilege('anon', 'public.event_venue_places', 'INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER')
     OR has_table_privilege('authenticated', 'public.event_venue_places', 'INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER') THEN
    RAISE EXCEPTION 'event_venue_places grants wrong (want SELECT only for anon + authenticated)';
  END IF;
  IF NOT has_table_privilege('authenticated', 'public.event_sources', 'SELECT')
     OR has_table_privilege('anon', 'public.event_sources', 'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER')
     OR has_table_privilege('authenticated', 'public.event_sources', 'INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER') THEN
    RAISE EXCEPTION 'event_sources grants wrong (want SELECT for authenticated only, nothing for anon)';
  END IF;
  IF NOT has_table_privilege('service_role', 'public.event_sources', 'SELECT,INSERT,UPDATE,DELETE') THEN RAISE EXCEPTION 'service_role cannot write event_sources'; END IF;

  -- Function shape.
  SELECT p.provolatile, p.prosecdef, p.proconfig, pg_get_userbyid(p.proowner) AS owner, pg_get_function_result(p.oid) AS res INTO v_fn
    FROM pg_proc p WHERE p.oid = to_regprocedure('public.preview_official_events()');
  IF v_fn.provolatile IS DISTINCT FROM 's' OR v_fn.prosecdef IS DISTINCT FROM true OR v_fn.owner IS DISTINCT FROM 'postgres'
     OR NOT (v_fn.proconfig @> ARRAY['search_path=""']) THEN
    RAISE EXCEPTION 'preview_official_events: volatile=% definer=% owner=% config=%', v_fn.provolatile, v_fn.prosecdef, v_fn.owner, v_fn.proconfig;
  END IF;
  IF v_fn.res LIKE '%organizer_id%' OR v_fn.res NOT LIKE '%sources jsonb%' OR v_fn.res NOT LIKE '%title text%' THEN RAISE EXCEPTION 'preview_official_events returns the wrong columns: %', v_fn.res; END IF;
  IF NOT has_function_privilege('anon', 'public.preview_official_events()', 'EXECUTE') OR NOT has_function_privilege('authenticated', 'public.preview_official_events()', 'EXECUTE') THEN
    RAISE EXCEPTION 'preview_official_events EXECUTE missing for anon or authenticated';
  END IF;
  IF EXISTS (SELECT 1 FROM pg_proc p, aclexplode(p.proacl) a WHERE p.oid = to_regprocedure('public.preview_official_events()') AND a.grantee = 0) THEN
    RAISE EXCEPTION 'preview_official_events is EXECUTE-able by PUBLIC';
  END IF;

  -- Behaviour proof on fixtures, rolled back by a sentinel.
  SELECT count(*) INTO v_hashes FROM private.preview_key_hashes;
  PERFORM set_config('request.jwt.claims', '', true);
  BEGIN
    INSERT INTO private.preview_key_hashes (hash, label) VALUES (encode(sha256(convert_to(c_key, 'UTF8')), 'hex'), 'zz probe 20261267');
    INSERT INTO public.events (title, organizer_name, status, start_date, source, external_id)
      VALUES ('zz-probe-20261267-official-draft', 'zz-probe', 'draft', now() + interval '3 days', 'official', 'zz-20261267-a') RETURNING id INTO v_d;
    INSERT INTO public.events (title, organizer_name, status, start_date, end_date, source, external_id)
      VALUES ('zz-probe-20261267-official-past', 'zz-probe', 'draft', now() - interval '3 days', now() - interval '2 days', 'official', 'zz-20261267-b') RETURNING id INTO v_old;
    INSERT INTO public.events (title, organizer_name, status, start_date, source, external_id)
      VALUES ('zz-probe-20261267-manual-draft', 'zz-probe', 'draft', now() + interval '3 days', 'manual', NULL) RETURNING id INTO v_dm;
    INSERT INTO public.events (title, organizer_name, status, start_date, source, external_id)
      VALUES ('zz-probe-20261267-official-approved', 'zz-probe', 'approved', now() + interval '3 days', 'official', 'zz-20261267-c') RETURNING id INTO v_ap;
    INSERT INTO public.events (title, organizer_name, status, start_date, source, external_id)
      VALUES ('zz-probe-20261267-self-labelled-official', 'zz-probe', 'draft', now() + interval '3 days', 'official', 'zz-20261267-d') RETURNING id INTO v_self;
    INSERT INTO public.event_sources (event_id, source, external_id, url, title_i18n) VALUES
      (v_d, 'girne', 'zz-1', 'https://example.invalid/a', '{"tr":"zz","en":"zz"}'),
      (v_ap, 'girne', 'zz-2', 'https://example.invalid/b', NULL),
      (v_old, 'girne', 'zz-3', 'https://example.invalid/c', NULL),
      (v_dm, 'girne', 'zz-4', 'https://example.invalid/d', NULL);

    -- CHECK constraints refuse bad rows (each with a good row above as the control).
    FOR h IN SELECT * FROM (VALUES
        ('bad source',   $q$INSERT INTO public.event_sources (event_id, source, external_id, url) VALUES ('%s','nope','zz-x','https://example.invalid/x')$q$),
        ('empty id',     $q$INSERT INTO public.event_sources (event_id, source, external_id, url) VALUES ('%s','girne','','https://example.invalid/x')$q$),
        ('http url',     $q$INSERT INTO public.event_sources (event_id, source, external_id, url) VALUES ('%s','girne','zz-x','http://example.invalid/x')$q$),
        ('empty titles', $q$INSERT INTO public.event_sources (event_id, source, external_id, url, title_i18n) VALUES ('%s','girne','zz-x','https://example.invalid/x','{}')$q$),
        ('extra key',    $q$INSERT INTO public.event_sources (event_id, source, external_id, url, title_i18n) VALUES ('%s','girne','zz-x','https://example.invalid/x','{"fr":"a"}')$q$),
        ('long title',   $q$INSERT INTO public.event_sources (event_id, source, external_id, url, title_i18n) VALUES ('%s','girne','zz-x','https://example.invalid/x', jsonb_build_object('tr', repeat('a',301)))$q$),
        ('dup key',      $q$INSERT INTO public.event_sources (event_id, source, external_id, url) VALUES ('%s','girne','zz-1','https://example.invalid/x')$q$)
      ) AS y(what, sqltxt) LOOP
      v_ok := false;
      BEGIN EXECUTE format(h.sqltxt, v_d); EXCEPTION WHEN check_violation OR unique_violation THEN v_ok := true; END;
      IF NOT v_ok THEN RAISE EXCEPTION 'event_sources accepted: %', h.what; END IF;
    END LOOP;

    FOR r IN SELECT * FROM (VALUES
        ('anon',   'anon',          ''),
        ('guest',  'authenticated', json_build_object('sub', gen_random_uuid(), 'role', 'authenticated', 'is_anonymous', true)::text),
        ('user',   'authenticated', json_build_object('sub', gen_random_uuid(), 'role', 'authenticated')::text)
      ) AS x(who, rl, claims) LOOP
      FOR h IN SELECT * FROM (VALUES ('no header', ''), ('wrong header', json_build_object('x-ada-preview-key', 'zz-wrong')::text),
                                     ('key header', json_build_object('x-ada-preview-key', c_key)::text)) AS y(what, hdr) LOOP
        EXECUTE format('SET LOCAL ROLE %I', r.rl);
        PERFORM set_config('request.jwt.claims', r.claims, true);
        PERFORM set_config('request.headers', h.hdr, true);
        SELECT count(*) INTO v_n FROM public.preview_official_events() WHERE title LIKE 'zz-probe-20261267-%';
        SELECT count(*) INTO v_cnt FROM public.preview_official_events() WHERE id = v_d;
        SELECT count(*) INTO v_nself FROM public.preview_official_events() WHERE id = v_self;
        v_srcs := (SELECT sources FROM public.preview_official_events() WHERE id = v_d);
        RESET ROLE;
        PERFORM set_config('request.jwt.claims', '', true);
        PERFORM set_config('request.headers', '', true);
        IF h.what = 'key header' THEN
          -- positive control: the draft official future event comes back with its one source; the past, manual, approved and source-less self-labelled ones do not.
          IF v_n IS DISTINCT FROM 1 OR v_cnt IS DISTINCT FROM 1 OR jsonb_array_length(v_srcs) IS DISTINCT FROM 1 OR v_srcs -> 0 ->> 'source' IS DISTINCT FROM 'girne' THEN
            RAISE EXCEPTION 'CONTROL FAILED: % / key header gets % probe rows (want exactly the one official draft), sources %', r.who, v_n, v_srcs;
          END IF;
          -- a draft that merely labels itself 'official' has no event_sources row (only service_role writes them): never listed.
          IF v_nself IS DISTINCT FROM 0 THEN RAISE EXCEPTION '% / key header lists a self-labelled official draft with no source row', r.who; END IF;
        ELSIF v_n IS DISTINCT FROM 0 OR v_cnt IS DISTINCT FROM 0 OR v_nself IS DISTINCT FROM 0 THEN
          RAISE EXCEPTION '% / % gets % probe rows from preview_official_events()', r.who, h.what, v_n;
        END IF;
      END LOOP;
      v_report := v_report || format(E'\n  %s: preview_official_events empty without the key, exactly the official future draft with it', r.who);
    END LOOP;

    -- event_sources: guest + user read the approved event's source, never the draft's; anon is refused outright.
    FOR r IN SELECT * FROM (VALUES
        ('guest', json_build_object('sub', gen_random_uuid(), 'role', 'authenticated', 'is_anonymous', true)::text),
        ('user',  json_build_object('sub', gen_random_uuid(), 'role', 'authenticated')::text)) AS x(who, claims) LOOP
      SET LOCAL ROLE authenticated;
      PERFORM set_config('request.jwt.claims', r.claims, true);
      SELECT count(*) INTO v_n FROM public.event_sources WHERE event_id = v_ap;
      SELECT count(*) INTO v_cnt FROM public.event_sources WHERE event_id = v_d;
      RESET ROLE;
      PERFORM set_config('request.jwt.claims', '', true);
      IF v_n IS DISTINCT FROM 1 THEN RAISE EXCEPTION 'CONTROL FAILED: % cannot read the approved event''s source (%)', r.who, v_n; END IF;
      IF v_cnt IS DISTINCT FROM 0 THEN RAISE EXCEPTION '% reads the draft event''s source', r.who; END IF;
      v_report := v_report || format(E'\n  %s: reads approved-event sources (1), draft-event sources (0)', r.who);
    END LOOP;

    SET LOCAL ROLE anon;
    v_ok := false;
    BEGIN PERFORM 1 FROM public.event_sources; EXCEPTION WHEN insufficient_privilege THEN v_ok := true; END;
    IF NOT v_ok THEN RESET ROLE; RAISE EXCEPTION 'anon can read event_sources'; END IF;
    SELECT count(*) INTO v_n FROM public.event_venue_places;   -- positive control: anon still reads the venue map
    RESET ROLE;
    IF v_n IS DISTINCT FROM 4 THEN RAISE EXCEPTION 'CONTROL FAILED: anon reads % venue rows, want 4', v_n; END IF;

    -- Writes refused for anon + authenticated, on both tables.
    FOREACH t IN ARRAY ARRAY['anon', 'authenticated'] LOOP
      FOR h IN SELECT * FROM (VALUES
          ('venue INSERT',  format($q$INSERT INTO public.event_venue_places (venue, place_id) SELECT 'zz', place_id FROM public.event_venue_places LIMIT 1$q$)),
          ('venue UPDATE',  'UPDATE public.event_venue_places SET venue = venue'),
          ('venue DELETE',  'DELETE FROM public.event_venue_places'),
          ('sources INSERT', format($q$INSERT INTO public.event_sources (event_id, source, external_id, url) VALUES ('%s','girne','zz-w','https://example.invalid/w')$q$, v_d)),
          ('sources UPDATE', 'UPDATE public.event_sources SET url = url'),
          ('sources DELETE', 'DELETE FROM public.event_sources')) AS y(what, sqltxt) LOOP
        EXECUTE format('SET LOCAL ROLE %I', t);
        v_ok := false;
        BEGIN EXECUTE h.sqltxt; EXCEPTION WHEN insufficient_privilege THEN v_ok := true; END;
        RESET ROLE;
        IF NOT v_ok THEN RAISE EXCEPTION '% could run %', t, h.what; END IF;
      END LOOP;
    END LOOP;
    IF (SELECT count(*) FROM public.event_venue_places) IS DISTINCT FROM 4
       OR (SELECT count(*) FROM public.event_sources WHERE event_id IN (v_d, v_ap)) IS DISTINCT FROM 2 THEN
      RAISE EXCEPTION 'a refused write changed rows';
    END IF;
    -- Positive control for the write denials: the service role can write.
    SET LOCAL ROLE service_role;
    INSERT INTO public.event_sources (event_id, source, external_id, url) VALUES (v_d, 'girne', 'zz-svc', 'https://example.invalid/svc');
    RESET ROLE;
    v_report := v_report || E'\n  anon + authenticated: INSERT/UPDATE/DELETE refused on both tables; service_role insert works';

    RAISE EXCEPTION USING ERRCODE = 'P0001', MESSAGE = 'zz-sentinel';
  EXCEPTION WHEN raise_exception THEN
    IF SQLERRM IS DISTINCT FROM 'zz-sentinel' THEN RAISE; END IF;
  END;
  RESET ROLE;
  PERFORM set_config('request.headers', '', true);

  IF EXISTS (SELECT 1 FROM public.events WHERE title LIKE 'zz-probe-20261267-%')
     OR EXISTS (SELECT 1 FROM public.event_sources WHERE external_id LIKE 'zz-%')
     OR (SELECT count(*) FROM private.preview_key_hashes) IS DISTINCT FROM v_hashes THEN
    RAISE EXCEPTION 'probe rows survived the sentinel';
  END IF;
  RAISE NOTICE '20261267 OK:%', v_report;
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
VALUES ('20261267_events_find_sources.sql', '5df09a673fbce3aad63e49076e17350e212202f06135bd79ef8589b7a7beeab4')
ON CONFLICT (filename) DO UPDATE
  SET checksum = excluded.checksum, applied_at = now(), applied_by = current_user;
-- ─── ledger:stamp:end ────────────────────────────────────────────────
COMMIT;
RESET ROLE;
NOTIFY pgrst, 'reload schema';
