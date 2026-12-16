-- ═══════════════════════════════════════════════════════════════════════════
-- 20261291 — UNDO of 20261290 (Events organiser: the grouped database migration)
-- ═══════════════════════════════════════════════════════════════════════════
-- ledger:undo-of 20261290_events_organiser.sql
--
-- ⚠ NOT PART OF A NORMAL RELEASE. Written, dry-run and kept so that taking the organiser database half back is ONE approval. Apply it only on
--   Berke's explicit go. If 20261290 is not applied there is nothing to undo and this file refuses.
--
-- FIRST-LINE STOPS THAT NEED NO MIGRATION (use these before this file): write_mode 'off' (nobody can add or edit an event), nightlife_gate
--   'off' (nobody is hidden from anything), and pausing both timers from Veri İşleri (event-review-alerts, event-draft-heads-up).
--
-- THE FILE REFUSES (nothing applied, each with its own plain message that names the thing, never a total) unless ALL of these hold:
--   1. 20261290 is in the ledger and its objects are there (otherwise: nothing to undo / partly undone);
--   2. every body this file puts back is EXACTLY the one 20261290 installed: md5(prosrc) of each of the 8 replaced functions and of ev_guard_write
--      v3 is compared with the constants below (scripts/test-events-organiser-undo-sql.mjs recomputes them from 20261290 itself, so they cannot
--      drift; a later change to any of them is never overwritten, a body that merely carries a marker comment does not pass);
--   3. no organiser data exists that the undo would destroy or strand, checked one by one (the eight tables read here are locked ACCESS EXCLUSIVE first,
--      inside the 5 s lock timeout, so no row can arrive between the checks and the drops; the storage objects are not ours to lock):
--        an event_submissions row; an events row with source 'organizer'; a place_members row; a place_link_requests row; a content_reports row
--        of type event; a notifications row of type event_draft; an unsent event_cancel_notices row; a profile carrying any of the four organiser /
--        nightlife stamps; an object in the event-submissions bucket; an object in event-images under organiser/;
--   4. the two switches are not open: write_mode is not 'all' and nightlife_gate is not 'on' (set them back to testers / off first: an undo
--      under a live organiser release would pull the feature out from under people and, with the gate on, show minors what it hid).
--   Clear the data first (the go-live migration (a) deletes the test rows; real organiser content is Berke's call, never an undo's side effect).
--
-- WHAT IT PUTS BACK (md5 asserted, printed): the 8 function bodies 20261290 replaced (event_public_card by DROP + CREATE, its ACL and comment captured
--   first, restored and asserted; event_going_count, event_going_counts, my_event_plans, explore_category_counts, check_in, get_checkin_feed,
--   auto_hide_reported_content) exactly as the repo files that last defined them have them, and ev_guard_write v2 (20261264, md5 of
--   pg_get_functiondef d6d3cb25c4c0cc4d62892d1260ba5641, probed live in run 48287988251).
--   The events policies go back to 20261264's state: "organizer manage own events" and "read approved events" as they were; the nightlife policies
--   on events and places and every new policy are dropped; event_going_insert_own is 20261261's. The events trigger is BEFORE INSERT OR UPDATE
--   again. content_reports_content_type_check has the 9 live values; notifications_type_check loses only event_draft.
--   After this file, 20261268 (the undo of 20261264 and 20261266) can run again: its pre-flight and its own end-state checks are the 20261264 state.
--   It works the same whether 20261265 is recorded or not (nothing here touches the place-photo policies).
-- THE APPROVAL LOCK goes with the settings table (approvals_open and its CHECK constraint, whether it is still locked or was opened by the later slice-4
--   migration); an assertion at the end names both and the file refuses to commit if either remains.
-- WHAT IT REMOVES: the 16 tables of 20261290 (the version trigger goes with event_submissions), the 21 events columns, the 4 profiles columns,
--   every function, trigger, policy and grant of 20261290, the two cron jobs and their data_jobs rows, the storage policies of event-submissions and
--   the event-images unpublish policy, and, LAST (nothing refers to it any more), the music genre list.
-- WHAT IS LOST WITH IT (the file says so again as a NOTICE): the server settings and the tester list; the ADA WhatsApp number; the place terms and
--   their history; link codes and link attempts; the review history; admin-set nightlife overrides and the stored nightlife marks; the genres
--   an admin set on Gişe events and every performer / genre value on events; the whole genre list including label edits made after the seed;
--   the cancel and tombstone queues.
-- WHAT IT CANNOT DO: delete Storage objects or the bucket row (the storage schema refuses direct deletes; the bucket check above makes sure none
--   are left). The bucket event-submissions stays, private, empty of policies (nobody but service_role can read it). Places created for venues
--   stay as places.
-- WHO CAN READ / WRITE WHAT AFTER IT: exactly as after 20261264 and before 20261290 (see that file's header). 20261290 applies again afterwards
--   (and can be undone again; the ledger workflow "ledger:undo-of" records a second undo only if its row was cleared, as for 20261268).
-- HOW: gh workflow run supabase-migrate -f file=20261291_undo_events_organiser.sql (dry); -f apply=true only after Berke's go. Never in the same run as 20261290: it would take it straight back out; dispatch each file on its own.
-- ═══════════════════════════════════════════════════════════════════════════

SET ROLE postgres;

BEGIN;

SET LOCAL lock_timeout = '5s';

-- ─── 0. Pre-flight ────────────────────────────────────────────────────────────────────────────────
DO $pre$
DECLARE r record; v_md5 text;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.schema_migrations_applied WHERE filename = '20261290_events_organiser.sql') THEN
    RAISE EXCEPTION 'REFUSING: 20261290_events_organiser.sql is not recorded in the ledger, there is nothing to undo. Nothing applied.';
  END IF;
  IF to_regclass('public.event_submissions') IS NULL OR to_regclass('public.event_music_genres') IS NULL OR to_regprocedure('public.ev_guard_write()') IS NULL
     OR to_regclass('public.place_members') IS NULL OR to_regclass('public.place_link_requests') IS NULL OR to_regclass('public.event_cancel_notices') IS NULL THEN
    RAISE EXCEPTION 'REFUSING: 20261290 objects are missing (partly undone?). Nothing applied.';
  END IF;
  -- md5(prosrc) of the bodies exactly as 20261290 installs them (pairs read by the test, which recomputes them from 20261290)
  FOR r IN SELECT * FROM (VALUES
    ('public.event_public_card(uuid)', '0f08bcd6560f9176190ca4e5563678be'),
    ('public.event_going_count(uuid)', 'cad740e1687cbe10ffc5ee2a6a2b5bf3'),
    ('public.event_going_counts(uuid[])', '481dfb89e6f0aa812af1cde0f749254a'),
    ('public.my_event_plans()', 'bc2675d6948ef7660746eabda58ce8e8'),
    ('public.explore_category_counts()', '4c6c7b5fbe17326d27718561d381bb4c'),
    ('public.check_in(uuid,double precision,double precision,double precision)', '9e09e0286611d1c1c51c76c57c97ed90'),
    ('public.get_checkin_feed(uuid,timestamptz,uuid,integer,text)', 'a1528b1666f2981645170bcaeb2c94fd'),
    ('public.auto_hide_reported_content()', '0086880ee1dd279cc27ed29275904e37'),
    ('public.ev_guard_write()', 'c76a4aca4d779675535cb398ebd30879')) AS x(sig, want) LOOP
    IF to_regprocedure(r.sig) IS NULL THEN RAISE EXCEPTION 'REFUSING: % is missing. Nothing applied.', r.sig; END IF;
    SELECT md5(prosrc) INTO v_md5 FROM pg_proc WHERE oid = to_regprocedure(r.sig);
    IF v_md5 IS DISTINCT FROM r.want THEN
      RAISE EXCEPTION 'REFUSING: % is not the body 20261290 installed (changed since, or already restored). Nothing applied.', r.sig;
    END IF;
  END LOOP;
  -- The emptiness checks below and the DROPs further down must see the same tables: nobody may write a row between the two. The tables the checks
  -- read are locked ACCESS EXCLUSIVE first (lock_timeout 5 s above: a busy table refuses the undo, it never queues behind it). They were found to
  -- exist just above, so a missing object still gets its own message. storage.objects is not ours to lock: its two checks stay a moment-in-time read,
  -- which is why the file asks for the files to be removed through the Storage API first.
  BEGIN
    LOCK TABLE public.event_submissions, public.events, public.place_members, public.place_link_requests, public.content_reports,
               public.notifications, public.event_cancel_notices, public.profiles IN ACCESS EXCLUSIVE MODE;
  EXCEPTION WHEN lock_not_available THEN
    RAISE EXCEPTION 'REFUSING: a table the undo checks is busy and could not be locked within 5 seconds. Try again. Nothing applied.';
  END;
  FOR r IN SELECT x.t FROM unnest(ARRAY['event_submissions', 'events', 'place_members', 'place_link_requests', 'content_reports', 'notifications', 'event_cancel_notices', 'profiles']) AS x(t) LOOP
    IF NOT EXISTS (SELECT 1 FROM pg_locks l WHERE l.locktype = 'relation' AND l.relation = to_regclass('public.' || r.t) AND l.pid = pg_backend_pid()
                                              AND l.mode = 'AccessExclusiveLock' AND l.granted) THEN
      RAISE EXCEPTION 'REFUSING: % is not locked by this transaction (the undo must hold every table it checks). Nothing applied.', r.t;
    END IF;
  END LOOP;
  IF EXISTS (SELECT 1 FROM public.event_submissions) THEN
    RAISE EXCEPTION 'REFUSING: event submissions exist (drafts, pending or decided). The undo does not delete them. Nothing applied.';
  END IF;
  IF EXISTS (SELECT 1 FROM public.events WHERE source = 'organizer') THEN
    RAISE EXCEPTION 'REFUSING: events with source organizer exist. The undo does not delete them. Nothing applied.';
  END IF;
  IF EXISTS (SELECT 1 FROM public.place_members) THEN
    RAISE EXCEPTION 'REFUSING: place links (members) exist. The undo does not delete them. Nothing applied.';
  END IF;
  IF EXISTS (SELECT 1 FROM public.place_link_requests) THEN
    RAISE EXCEPTION 'REFUSING: place link requests exist. The undo does not delete them. Nothing applied.';
  END IF;
  IF EXISTS (SELECT 1 FROM public.content_reports WHERE content_type = 'event') THEN
    RAISE EXCEPTION 'REFUSING: reports on events exist. The undo does not delete them. Nothing applied.';
  END IF;
  IF EXISTS (SELECT 1 FROM public.notifications WHERE type = 'event_draft') THEN
    RAISE EXCEPTION 'REFUSING: draft-reminder notices (type event_draft) exist. The undo does not delete them. Nothing applied.';
  END IF;
  IF EXISTS (SELECT 1 FROM public.event_cancel_notices WHERE sent_at IS NULL) THEN
    RAISE EXCEPTION 'REFUSING: cancel notices that were not sent yet exist (people going to a deleted event). The undo does not drop them. Nothing applied.';
  END IF;
  IF EXISTS (SELECT 1 FROM public.profiles WHERE organizer_display_name IS NOT NULL OR nightlife_confirmed_at IS NOT NULL
                                              OR organiser_terms_at IS NOT NULL OR organiser_terms_version IS NOT NULL) THEN
    RAISE EXCEPTION 'REFUSING: profiles carry organiser or nightlife stamps (organiser name, terms, age confirmation). The undo does not wipe them. Nothing applied.';
  END IF;
  IF EXISTS (SELECT 1 FROM storage.objects WHERE bucket_id = 'event-submissions') THEN
    RAISE EXCEPTION 'REFUSING: files are still in the event-submissions bucket (the storage schema refuses deleting them from SQL). Remove them through the Storage API first. Nothing applied.';
  END IF;
  IF EXISTS (SELECT 1 FROM storage.objects WHERE bucket_id = 'event-images' AND name LIKE 'organiser/%') THEN
    RAISE EXCEPTION 'REFUSING: published organiser photos are still in event-images under organiser/. Remove them through the Storage API first. Nothing applied.';
  END IF;
  IF (SELECT write_mode FROM public.event_admin_settings) IS NOT DISTINCT FROM 'all' THEN
    RAISE EXCEPTION 'REFUSING: write_mode is all (organisers can write). Set it to off or testers first. Nothing applied.';
  END IF;
  IF (SELECT nightlife_gate FROM public.event_admin_settings) IS NOT DISTINCT FROM 'on' THEN
    RAISE EXCEPTION 'REFUSING: nightlife_gate is on (minors are being kept from nightlife). Set it to off first. Nothing applied.';
  END IF;
  RAISE NOTICE 'LOST WITH THIS UNDO: server settings and tester list; the ADA WhatsApp number; place terms and their history; link codes and attempts; review history; admin nightlife overrides and stored marks; admin-set genres and every performer/genre value on events; the genre list with its label edits; cancel and tombstone queues. Kept: venue places, the private event-submissions bucket row.';
  -- event_public_card goes back by DROP + CREATE (20261290 appended six columns): its ACL and comment are captured now and asserted after
  PERFORM set_config('undo1291.card_grantees', coalesce((SELECT string_agg(CASE WHEN a.grantee = 0 THEN 'PUBLIC' ELSE pg_get_userbyid(a.grantee) END, ',' ORDER BY a.grantee)
      FROM pg_proc p, aclexplode(p.proacl) a WHERE p.oid = 'public.event_public_card(uuid)'::regprocedure AND a.grantee <> p.proowner AND a.privilege_type = 'EXECUTE'), ''), true);
  PERFORM set_config('undo1291.card_acl', coalesce((SELECT string_agg(a::text, '|' ORDER BY a::text) FROM pg_proc p, unnest(p.proacl) a WHERE p.oid = 'public.event_public_card(uuid)'::regprocedure), ''), true);
  PERFORM set_config('undo1291.card_comment', coalesce(obj_description('public.event_public_card(uuid)'::regprocedure, 'pg_proc'), ''), true);
END $pre$;

-- ─── 1. Timers and their registry rows ─────────────────────────────────────────────────────────────
SELECT cron.unschedule('event-review-alerts')  WHERE EXISTS (SELECT 1 FROM cron.job WHERE jobname = 'event-review-alerts');
SELECT cron.unschedule('event-draft-heads-up') WHERE EXISTS (SELECT 1 FROM cron.job WHERE jobname = 'event-draft-heads-up');
DO $dj$
BEGIN
  IF to_regclass('public.data_job_runs') IS NOT NULL THEN
    EXECUTE 'DELETE FROM public.data_job_runs WHERE job_key IN (''event-review-alerts'', ''event-draft-heads-up'')';
  END IF;
  DELETE FROM public.data_jobs WHERE key IN ('event-review-alerts', 'event-draft-heads-up');
END $dj$;

-- ─── 2. Triggers, then policies ────────────────────────────────────────────────────────────────────
DROP TRIGGER IF EXISTS events_set_nightlife ON public.events;
DROP TRIGGER IF EXISTS events_before_delete ON public.events;
DROP TRIGGER IF EXISTS ev_guard_write ON public.events;
DROP TRIGGER IF EXISTS places_after_category ON public.places;
DROP TRIGGER IF EXISTS a_organiser_stamps_via_rpc ON public.profiles;
DROP TRIGGER IF EXISTS a_event_report_guard ON public.content_reports;
DROP TRIGGER IF EXISTS event_submissions_version ON public.event_submissions;

DROP POLICY IF EXISTS "events_hide_nightlife" ON public.events;
DROP POLICY IF EXISTS "places_hide_nightlife" ON public.places;
DROP POLICY IF EXISTS "read approved events" ON public.events;
DROP POLICY IF EXISTS "organizer manage own events" ON public.events;
CREATE POLICY "read approved events" ON public.events AS PERMISSIVE FOR SELECT TO authenticated USING ((status = 'approved'::text));
CREATE POLICY "organizer manage own events" ON public.events AS PERMISSIVE FOR ALL TO authenticated
  USING ((organizer_id = auth.uid())) WITH CHECK ((organizer_id = auth.uid()));
DROP POLICY IF EXISTS "event_going_insert_own" ON public.event_going;
CREATE POLICY "event_going_insert_own" ON public.event_going
  FOR INSERT TO authenticated
  WITH CHECK (
    user_id = (select auth.uid()) AND NOT (select public.is_anonymous_session())
    AND EXISTS (SELECT 1 FROM public.events e
                 WHERE e.id = event_going.event_id AND e.status = 'approved' AND e.start_date > now())
  );
DROP POLICY IF EXISTS "event_submissions_insert" ON storage.objects;
DROP POLICY IF EXISTS "event_submissions_select" ON storage.objects;
DROP POLICY IF EXISTS "event_submissions_delete" ON storage.objects;
DROP POLICY IF EXISTS "event_submissions_admin_move" ON storage.objects;
DROP POLICY IF EXISTS "event_images_admin_unpublish" ON storage.objects;

-- ─── 3. The bodies, exactly as the repo files that last defined them ───────────────────────────────
CREATE OR REPLACE FUNCTION public.ev_guard_write()
 RETURNS trigger
 LANGUAGE plpgsql
AS $function$
DECLARE is_admin boolean;
BEGIN
  -- ev_guard_write v2 (20261264)
  IF auth.uid() IS NULL THEN
    RETURN NEW;
  END IF;

  SELECT EXISTS(SELECT 1 FROM profiles WHERE id = auth.uid() AND role = 'admin')
    INTO is_admin;
  IF is_admin THEN
    RETURN NEW;
  END IF;

  IF TG_OP = 'INSERT' THEN
    IF NEW.status IS DISTINCT FROM 'draft' THEN
      RAISE EXCEPTION 'events: new rows must be draft';
    END IF;
    IF NEW.rejection_reason IS NOT NULL THEN
      RAISE EXCEPTION 'events: rejection_reason is admin-only';
    END IF;
    IF NEW.source IS DISTINCT FROM 'manual' OR NEW.external_id IS NOT NULL OR NEW.last_seen_at IS NOT NULL THEN
      RAISE EXCEPTION 'events: source, external_id and last_seen_at are admin-only';
    END IF;
    RETURN NEW;
  END IF;

  -- UPDATE
  IF NEW.organizer_id IS DISTINCT FROM OLD.organizer_id THEN
    RAISE EXCEPTION 'events: organizer_id is immutable';
  END IF;
  IF NEW.source IS DISTINCT FROM OLD.source
     OR NEW.external_id IS DISTINCT FROM OLD.external_id
     OR NEW.last_seen_at IS DISTINCT FROM OLD.last_seen_at THEN
    RAISE EXCEPTION 'events: source, external_id and last_seen_at are admin-only';
  END IF;
  IF OLD.status = 'cancelled' THEN
    RAISE EXCEPTION 'events: a cancelled event cannot be edited by its organiser';
  END IF;
  IF NEW.status IS DISTINCT FROM OLD.status
     AND NOT (OLD.status = 'draft' AND NEW.status = 'pending') THEN
    RAISE EXCEPTION 'events: status is admin-only';
  END IF;
  IF NEW.rejection_reason IS DISTINCT FROM OLD.rejection_reason THEN
    RAISE EXCEPTION 'events: rejection_reason is admin-only';
  END IF;

  -- An edit to an approved event sends it back to review (only a real change; updated_at alone is not one).
  IF OLD.status = 'approved' AND NEW.status = 'approved'
     AND (to_jsonb(NEW) - 'updated_at') IS DISTINCT FROM (to_jsonb(OLD) - 'updated_at') THEN
    NEW.status := 'pending';
  END IF;

  RETURN NEW;
END
$function$;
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
DROP FUNCTION public.event_public_card(uuid);
CREATE FUNCTION public.event_public_card(p_id uuid)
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
DO $card$
DECLARE g text; v_cmt text := nullif(current_setting('undo1291.card_comment'), ''); v_want text[]; v_have text[];
BEGIN
  EXECUTE 'REVOKE ALL ON FUNCTION public.event_public_card(uuid) FROM PUBLIC, anon, authenticated, service_role';
  FOREACH g IN ARRAY string_to_array(current_setting('undo1291.card_grantees'), ',') LOOP
    IF g <> '' THEN EXECUTE format('GRANT EXECUTE ON FUNCTION public.event_public_card(uuid) TO %s', CASE WHEN g = 'PUBLIC' THEN 'PUBLIC' ELSE quote_ident(g) END); END IF;
  END LOOP;
  IF v_cmt IS NOT NULL THEN EXECUTE format('COMMENT ON FUNCTION public.event_public_card(uuid) IS %L', v_cmt); END IF;
  SELECT array_agg(x ORDER BY x) INTO v_have FROM (SELECT a::text AS x FROM pg_proc p, unnest(coalesce(p.proacl, ARRAY[]::aclitem[])) a WHERE p.oid = 'public.event_public_card(uuid)'::regprocedure) q;
  SELECT array_agg(x ORDER BY x) INTO v_want FROM unnest(string_to_array(current_setting('undo1291.card_acl'), '|')) x WHERE x <> '';
  IF v_have IS DISTINCT FROM v_want THEN RAISE EXCEPTION 'event_public_card ACL was not restored exactly: now %, before %', v_have, v_want; END IF;
  IF coalesce(obj_description('public.event_public_card(uuid)'::regprocedure, 'pg_proc'), '') IS DISTINCT FROM coalesce(v_cmt, '') THEN
    RAISE EXCEPTION 'event_public_card comment was not restored exactly';
  END IF;
END $card$;
CREATE OR REPLACE FUNCTION public.explore_category_counts()
RETURNS TABLE(category text, n bigint)
LANGUAGE sql
SECURITY DEFINER
SET search_path TO 'public'
AS $$
  SELECT category, count(*) FROM places WHERE status = 'active' GROUP BY category;
$$;
CREATE OR REPLACE FUNCTION public.check_in(p_place_id uuid, p_lat double precision,
                                           p_lng double precision, p_accuracy double precision)
 RETURNS TABLE(checkin_id uuid, created_at timestamptz, already boolean)
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_me    uuid := auth.uid();
  v_prof  profiles%ROWTYPE;
  v_place places%ROWTYPE;
BEGIN
  IF v_me IS NULL OR is_anonymous_session() THEN
    RAISE EXCEPTION 'AUTH_REQUIRED';
  END IF;
  v_prof := checkin_guard_person(v_me);

  SELECT * INTO v_place FROM places
   WHERE id = p_place_id AND status = 'active' AND hidden_at IS NULL
     AND latitude IS NOT NULL AND longitude IS NOT NULL;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'PLACE_NOT_FOUND';
  END IF;

  RETURN QUERY SELECT * FROM checkin_write(v_me, v_prof.display_name, p_place_id, NULL,
    v_place.latitude, v_place.longitude, p_lat, p_lng, p_accuracy);
END;
$function$;
CREATE OR REPLACE FUNCTION public.get_checkin_feed(
  p_place_id        uuid        DEFAULT NULL,
  p_before_at       timestamptz DEFAULT NULL,
  p_before_id       uuid        DEFAULT NULL,
  p_limit           integer     DEFAULT 20,
  p_google_place_id text        DEFAULT NULL
)
 RETURNS TABLE(checkin_id uuid, created_at timestamptz, place_id uuid, place_name text,
               place_name_i18n jsonb, place_category text, display_name text,
               avatar_url text, is_mine boolean, google_place_id text)
 LANGUAGE plpgsql
 STABLE
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_me uuid := auth.uid();
BEGIN
  IF v_me IS NULL OR is_anonymous_session() THEN
    RAISE EXCEPTION 'AUTH_REQUIRED';
  END IF;

  RETURN QUERY
  SELECT c.id, c.created_at, pl.id, pl.name, pl.name_i18n, pl.category,
         c.display_name_snapshot, p.avatar_url, (c.user_id = v_me), c.google_place_id
    FROM checkins c
    JOIN profiles p ON p.id = c.user_id
    LEFT JOIN places pl ON pl.id = c.place_id
   WHERE (c.google_place_id IS NOT NULL OR (pl.status = 'active' AND pl.hidden_at IS NULL))
     AND (p_place_id IS NULL OR c.place_id = p_place_id)
     AND (p_google_place_id IS NULL OR c.google_place_id = p_google_place_id)
     AND (p_before_at IS NULL OR c.created_at < p_before_at
          OR (c.created_at = p_before_at AND c.id < p_before_id))
     AND (
       c.user_id = v_me
       OR (    p.checkins_public IS TRUE
           AND p.display_name IS NOT NULL
           AND (p.ugc_banned_until IS NULL OR p.ugc_banned_until <= now())
           AND NOT EXISTS (
             SELECT 1 FROM blocks b
              WHERE (b.blocker_id = v_me AND b.blocked_id = c.user_id)
                 OR (b.blocker_id = c.user_id AND b.blocked_id = v_me)))
     )
   ORDER BY c.created_at DESC, c.id DESC
   LIMIT least(greatest(coalesce(p_limit, 20), 1), 50);
END;
$function$;
CREATE OR REPLACE FUNCTION public.auto_hide_reported_content()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE v_count int;
BEGIN
  -- Dükkân (20261183): ONE report hides a listing (Berke 2026-11-07). Before the 3-reporter count.
  IF NEW.content_type = 'listing' THEN
    PERFORM set_config('app.trusted_marketplace', 'on', true);
    UPDATE marketplace_listings SET hidden_at = now(), hidden_reason = 'auto_reports'
     WHERE id = NEW.content_id AND hidden_at IS NULL;
    PERFORM set_config('app.trusted_marketplace', 'off', true);
    RETURN NEW;
  END IF;
  SELECT count(DISTINCT reporter_id) INTO v_count
  FROM content_reports
  WHERE content_type = NEW.content_type AND content_id = NEW.content_id;
  IF v_count < 3 THEN RETURN NEW; END IF;
  IF NEW.content_type = 'review' THEN
    UPDATE reviews    SET hidden_at = now(), hidden_reason = 'auto_reports' WHERE id = NEW.content_id AND hidden_at IS NULL;
  ELSIF NEW.content_type = 'question' THEN
    UPDATE questions  SET hidden_at = now(), hidden_reason = 'auto_reports' WHERE id = NEW.content_id AND hidden_at IS NULL;
  ELSIF NEW.content_type = 'answer' THEN
    UPDATE answers    SET hidden_at = now(), hidden_reason = 'auto_reports' WHERE id = NEW.content_id AND hidden_at IS NULL;
  ELSIF NEW.content_type = 'facility' THEN
    UPDATE facilities SET hidden_at = now(), hidden_reason = 'auto_reports' WHERE id = NEW.content_id AND hidden_at IS NULL;
  ELSIF NEW.content_type = 'place' THEN
    UPDATE places     SET hidden_at = now(), hidden_reason = 'auto_reports' WHERE id = NEW.content_id AND hidden_at IS NULL;
  ELSIF NEW.content_type = 'vehicle' THEN
    UPDATE vehicles   SET hidden_at = now(), hidden_reason = 'auto_reports' WHERE id = NEW.content_id AND hidden_at IS NULL;
  END IF;
  RETURN NEW;
END;
$function$;
CREATE TRIGGER ev_guard_write BEFORE INSERT OR UPDATE ON public.events FOR EACH ROW EXECUTE FUNCTION public.ev_guard_write();

-- ─── 4. Functions, tables, columns ─────────────────────────────────────────────────────────────────
DO $drop$
DECLARE r record;
BEGIN
  FOR r IN SELECT p.oid::regprocedure AS sig FROM pg_proc p
            WHERE (p.pronamespace = 'public'::regnamespace AND p.proname = ANY (ARRAY['can_see_nightlife', 'i_am_event_tester', 'event_joinable', 'event_submission_path_ok', 'my_event_access', 'save_event_draft', 'submit_event', 'start_event_edit', 'cancel_my_event', 'withdraw_event_submission', 'delete_my_draft', 'copy_event', 'my_event_submissions', 'my_places', 'redeem_place_link_code', 'request_place_link', 'unlink_my_place', 'set_organizer_name', 'confirm_nightlife_age', 'accept_organiser_terms', 'event_link_status', 'approve_event_submission', 'request_event_fix', 'remove_event', 'restore_hidden_event', 'admin_event_delete_count', 'admin_event_review_queue', 'create_place_link_code', 'admin_create_venue_place', 'admin_link_place', 'admin_move_place', 'admin_unlink_place', 'admin_place_link_requests', 'decide_place_link_request', 'set_place_terms', 'admin_event_settings', 'set_event_admin_settings', 'admin_find_event_tester', 'admin_add_event_tester', 'admin_remove_event_tester', 'set_ada_whatsapp', 'set_nightlife_override', 'admin_delete_event', 'admin_hidden_events', 'admin_event_flags', 'admin_save_music_genre', 'admin_set_event_genre', 'event_review_alerts', 'event_draft_heads_up']))
               OR (p.pronamespace = 'private'::regnamespace AND p.proname = ANY (ARRAY['random_code', 'code_hash', 'hint_has_contact', 'validate_submission_photos', 'is_event_tester', 'nightlife_gate_applies', 'can_see_nightlife', 'compute_is_nightlife', 'is_place_member', 'row_accessible', 'event_images_base', 'admin_gate', 'organiser_gate', 'organiser_switch_open', 'event_allowance', 'event_field_hash', 'events_set_nightlife', 'places_after_category', 'events_before_delete', 'guard_organiser_stamps', 'guard_event_report', 'reassign_place_rows', 'log_event_review', 'link_place', 'push_one', 'photo_is_kept', 'submission_organiser_name', 'submission_problems', 'event_submission_version', 'event_draft_heads_up_at', 'assert_draft_room', 'release_place_events', 'notice_recipient'])) LOOP
    EXECUTE 'DROP FUNCTION ' || r.sig::text;
  END LOOP;
END $drop$;
DROP TABLE IF EXISTS public.event_admin_settings;
DROP TABLE IF EXISTS public.event_testers;
DROP TABLE IF EXISTS public.app_public_config;
DROP TABLE IF EXISTS public.event_submissions;
DROP TABLE IF EXISTS public.place_members;
DROP TABLE IF EXISTS public.place_link_codes;
DROP TABLE IF EXISTS public.place_link_attempts;
DROP TABLE IF EXISTS public.place_link_requests;
DROP TABLE IF EXISTS public.place_event_terms;
DROP TABLE IF EXISTS public.place_event_terms_log;
DROP TABLE IF EXISTS public.event_review_log;
DROP TABLE IF EXISTS public.event_cancel_notices;
DROP TABLE IF EXISTS public.event_deleted_tombstones;
DROP TABLE IF EXISTS public.event_photo_moves;
DROP TABLE IF EXISTS public.event_alert_state;
-- (the genre list is dropped after the events columns below: events.music_genre points at it)

DROP INDEX IF EXISTS public.events_organiser_idx;
DROP INDEX IF EXISTS public.content_reports_event_idx;
DROP INDEX IF EXISTS public.events_music_genre_idx;
ALTER TABLE public.events DROP COLUMN IF EXISTS place_id,
  DROP COLUMN IF EXISTS owner_place_id,
  DROP COLUMN IF EXISTS is_free,
  DROP COLUMN IF EXISTS price_amount,
  DROP COLUMN IF EXISTS price_currency,
  DROP COLUMN IF EXISTS venue_hint,
  DROP COLUMN IF EXISTS poster_crop,
  DROP COLUMN IF EXISTS hidden_at,
  DROP COLUMN IF EXISTS hidden_reason,
  DROP COLUMN IF EXISTS restored_at,
  DROP COLUMN IF EXISTS hide_count,
  DROP COLUMN IF EXISTS restore_count,
  DROP COLUMN IF EXISTS reports_alerted_at,
  DROP COLUMN IF EXISTS removed_by_admin,
  DROP COLUMN IF EXISTS is_test,
  DROP COLUMN IF EXISTS is_nightlife,
  DROP COLUMN IF EXISTS nightlife_override,
  DROP COLUMN IF EXISTS performers,
  DROP COLUMN IF EXISTS music_genre,
  DROP COLUMN IF EXISTS first_approved_at,
  DROP COLUMN IF EXISTS notify_followers;
DROP TABLE IF EXISTS public.event_music_genres;
ALTER TABLE public.profiles DROP COLUMN IF EXISTS organizer_display_name,
  DROP COLUMN IF EXISTS nightlife_confirmed_at,
  DROP COLUMN IF EXISTS organiser_terms_at,
  DROP COLUMN IF EXISTS organiser_terms_version;

-- ─── 5. The two CHECKs ─────────────────────────────────────────────────────────────────────────────
ALTER TABLE public.content_reports DROP CONSTRAINT IF EXISTS content_reports_content_type_check;
ALTER TABLE public.content_reports ADD CONSTRAINT content_reports_content_type_check
  CHECK (content_type = ANY (ARRAY['answer'::text, 'facility'::text, 'listing'::text, 'message'::text,
                                   'place'::text, 'profile'::text, 'question'::text, 'review'::text, 'vehicle'::text]));
DO $nt$
DECLARE v_def text; v_vals text[];
BEGIN
  SELECT pg_get_constraintdef(oid) INTO v_def FROM pg_constraint WHERE conname = 'notifications_type_check' AND conrelid = 'public.notifications'::regclass;
  SELECT array_agg(m[1] ORDER BY n) INTO v_vals FROM regexp_matches(v_def, '''([a-z_]+)''::text', 'g') WITH ORDINALITY AS r(m, n);
  v_vals := array_remove(v_vals, 'event_draft');
  EXECUTE format('ALTER TABLE public.notifications DROP CONSTRAINT notifications_type_check, ADD CONSTRAINT notifications_type_check CHECK (type IN (%s))',
                 (SELECT string_agg(quote_literal(v), ', ' ORDER BY n) FROM unnest(v_vals) WITH ORDINALITY AS u(v, n)));
END $nt$;

-- ─── 6. Verification: the restored state, printed, aborts the whole file ───────────────────────────
-- verification:begin
DO $$
DECLARE r record; v_md5 text; v_n int; v_s text;
BEGIN
  FOR r IN SELECT * FROM (VALUES ('public.event_public_card(uuid)', '13d62867a40c2305170c4489409c15ab'),
    ('public.event_going_count(uuid)', 'a8e36815e1faa887fe98b7957812287c'),
    ('public.event_going_counts(uuid[])', '589c516f8b74d8afb150c72756c0437f'),
    ('public.my_event_plans()', '85e5d2ae60bd27f8a7924270e7cdda10'),
    ('public.explore_category_counts()', '4458ac075496704d09906ff9f5914df1'),
    ('public.check_in(uuid,double precision,double precision,double precision)', '525ab1bf5421dcf5aeb2ab2e3408c3a0'),
    ('public.get_checkin_feed(uuid,timestamptz,uuid,integer,text)', '1afbbfba3f7b0ed477b8c6d00f66a0a5'),
    ('public.auto_hide_reported_content()', '3c9cf19cbf51d97048202bd90bcbe3fe')) AS x(sig, want) LOOP
    SELECT md5(prosrc) INTO v_md5 FROM pg_proc WHERE oid = to_regprocedure(r.sig);
    RAISE NOTICE '% md5 %', r.sig, v_md5;
    IF v_md5 IS DISTINCT FROM r.want THEN RAISE EXCEPTION '% is not the restored body (md5 %, want %)', r.sig, v_md5, r.want; END IF;
  END LOOP;
  v_md5 := md5(pg_get_functiondef(to_regprocedure('public.ev_guard_write()')));
  RAISE NOTICE 'ev_guard_write functiondef md5 %', v_md5;
  IF v_md5 IS DISTINCT FROM 'd6d3cb25c4c0cc4d62892d1260ba5641' THEN RAISE EXCEPTION 'ev_guard_write is not 20261264''s v2 (md5 %)', v_md5; END IF;
  SELECT count(*), string_agg(policyname || ':' || permissive || ':' || cmd, ', ' ORDER BY policyname) INTO v_n, v_s FROM pg_policies WHERE schemaname = 'public' AND tablename = 'events';
  RAISE NOTICE 'events policies: %', v_s;
  IF v_s IS DISTINCT FROM 'admin manage all events:PERMISSIVE:ALL, events_insert_admin_only:RESTRICTIVE:INSERT, no_anon_delete_events:RESTRICTIVE:DELETE, no_anon_insert_events:RESTRICTIVE:INSERT, no_anon_update_events:RESTRICTIVE:UPDATE, organizer manage own events:PERMISSIVE:ALL, read approved events:PERMISSIVE:SELECT' THEN
    RAISE EXCEPTION 'events policies are not the 7 of 20261264: %', v_s;
  END IF;
  SELECT count(*) INTO v_n FROM pg_attribute WHERE attrelid = 'public.events'::regclass AND attnum > 0 AND NOT attisdropped;
  IF v_n IS DISTINCT FROM 25 THEN RAISE EXCEPTION 'events has % columns, expected 25', v_n; END IF;
  SELECT count(*) INTO v_n FROM pg_attribute a WHERE a.attrelid = 'public.events'::regclass AND a.attnum > 0 AND NOT a.attisdropped AND has_column_privilege('anon', 'public.events', a.attname, 'SELECT');
  IF v_n IS DISTINCT FROM 24 THEN RAISE EXCEPTION 'anon reads % events columns, expected the 24 of 20261264', v_n; END IF;
  SELECT string_agg(tgname, ', ' ORDER BY tgname) INTO v_s FROM pg_trigger WHERE tgrelid = 'public.events'::regclass AND NOT tgisinternal;
  IF v_s IS DISTINCT FROM 'ev_guard_write' THEN RAISE EXCEPTION 'triggers on events: %', v_s; END IF;
  IF (SELECT pg_get_triggerdef(oid) FROM pg_trigger WHERE tgrelid = 'public.events'::regclass AND tgname = 'ev_guard_write') NOT LIKE '%BEFORE INSERT OR UPDATE ON%' THEN
    RAISE EXCEPTION 'ev_guard_write is not BEFORE INSERT OR UPDATE again';
  END IF;
  SELECT string_agg(c.relname || '.' || t.tgname, ', ' ORDER BY c.relname, t.tgname) INTO v_s FROM pg_trigger t JOIN pg_class c ON c.oid = t.tgrelid
   WHERE t.tgname IN ('places_after_category', 'a_organiser_stamps_via_rpc', 'a_event_report_guard', 'event_submissions_version', 'events_set_nightlife', 'events_before_delete');
  IF v_s IS NOT NULL THEN RAISE EXCEPTION 'triggers of 20261290 remain: %', v_s; END IF;
  IF EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'public' AND tablename = 'places' AND policyname = 'places_hide_nightlife') THEN RAISE EXCEPTION 'places_hide_nightlife remains'; END IF;
  IF to_regclass('public.events_music_genre_idx') IS NOT NULL OR to_regclass('public.events_organiser_idx') IS NOT NULL OR to_regclass('public.content_reports_event_idx') IS NOT NULL THEN
    RAISE EXCEPTION 'an index of 20261290 remains';
  END IF;
  IF (SELECT public FROM storage.buckets WHERE id = 'event-submissions') IS DISTINCT FROM false THEN
    RAISE EXCEPTION 'the event-submissions bucket row must stay and be private';
  END IF;
  IF EXISTS (SELECT 1 FROM pg_proc p WHERE (p.pronamespace = 'public'::regnamespace AND p.proname = ANY (ARRAY['can_see_nightlife', 'i_am_event_tester', 'event_joinable', 'event_submission_path_ok', 'my_event_access', 'save_event_draft', 'submit_event', 'start_event_edit', 'cancel_my_event', 'withdraw_event_submission', 'delete_my_draft', 'copy_event', 'my_event_submissions', 'my_places', 'redeem_place_link_code', 'request_place_link', 'unlink_my_place', 'set_organizer_name', 'confirm_nightlife_age', 'accept_organiser_terms', 'event_link_status', 'approve_event_submission', 'request_event_fix', 'remove_event', 'restore_hidden_event', 'admin_event_delete_count', 'admin_event_review_queue', 'create_place_link_code', 'admin_create_venue_place', 'admin_link_place', 'admin_move_place', 'admin_unlink_place', 'admin_place_link_requests', 'decide_place_link_request', 'set_place_terms', 'admin_event_settings', 'set_event_admin_settings', 'admin_find_event_tester', 'admin_add_event_tester', 'admin_remove_event_tester', 'set_ada_whatsapp', 'set_nightlife_override', 'admin_delete_event', 'admin_hidden_events', 'admin_event_flags', 'admin_save_music_genre', 'admin_set_event_genre', 'event_review_alerts', 'event_draft_heads_up']))
                                         OR (p.pronamespace = 'private'::regnamespace AND p.proname = ANY (ARRAY['random_code', 'code_hash', 'hint_has_contact', 'validate_submission_photos', 'is_event_tester', 'nightlife_gate_applies', 'can_see_nightlife', 'compute_is_nightlife', 'is_place_member', 'row_accessible', 'event_images_base', 'admin_gate', 'organiser_gate', 'organiser_switch_open', 'event_allowance', 'event_field_hash', 'events_set_nightlife', 'places_after_category', 'events_before_delete', 'guard_organiser_stamps', 'guard_event_report', 'reassign_place_rows', 'log_event_review', 'link_place', 'push_one', 'photo_is_kept', 'submission_organiser_name', 'submission_problems', 'event_submission_version', 'event_draft_heads_up_at', 'assert_draft_room', 'release_place_events', 'notice_recipient']))) THEN
    RAISE EXCEPTION 'a 20261290 function is still there';
  END IF;
  IF EXISTS (SELECT 1 FROM pg_class c WHERE c.relnamespace = 'public'::regnamespace AND c.relname = ANY (ARRAY['event_admin_settings', 'event_testers', 'app_public_config', 'event_submissions', 'place_members', 'place_link_codes', 'place_link_attempts', 'place_link_requests', 'place_event_terms', 'place_event_terms_log', 'event_review_log', 'event_cancel_notices', 'event_deleted_tombstones', 'event_photo_moves', 'event_alert_state', 'event_music_genres'])) THEN RAISE EXCEPTION 'a 20261290 table is still there'; END IF;
  IF EXISTS (SELECT 1 FROM cron.job WHERE jobname IN ('event-review-alerts', 'event-draft-heads-up')) THEN RAISE EXCEPTION 'a 20261290 cron job is still there'; END IF;
  IF EXISTS (SELECT 1 FROM public.data_jobs WHERE key IN ('event-review-alerts', 'event-draft-heads-up')) THEN RAISE EXCEPTION 'a 20261290 data_jobs row is still there'; END IF;
  SELECT string_agg(policyname, ', ' ORDER BY policyname) INTO v_s FROM pg_policies WHERE schemaname = 'storage' AND tablename = 'objects'
     AND policyname IN ('event_submissions_insert', 'event_submissions_select', 'event_submissions_delete', 'event_submissions_admin_move', 'event_images_admin_unpublish');
  IF v_s IS NOT NULL THEN RAISE EXCEPTION 'storage policies of 20261290 remain: %', v_s; END IF;
  IF (SELECT count(*) FROM pg_policies WHERE schemaname = 'public' AND tablename = 'event_going') IS DISTINCT FROM 3 THEN RAISE EXCEPTION 'event_going is not the 3 policies of 20261261'; END IF;
  IF EXISTS (SELECT 1 FROM pg_attribute WHERE attrelid = 'public.profiles'::regclass AND attname = ANY (ARRAY['organizer_display_name', 'nightlife_confirmed_at', 'organiser_terms_at', 'organiser_terms_version']) AND NOT attisdropped) THEN
    RAISE EXCEPTION 'a 20261290 profiles column remains';
  END IF;
  IF to_regclass('public.event_admin_settings') IS NOT NULL OR EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'event_admin_settings_approvals_locked')
     OR EXISTS (SELECT 1 FROM pg_attribute WHERE attname = 'approvals_open' AND attrelid = ANY (ARRAY(SELECT c.oid FROM pg_class c WHERE c.relnamespace = 'public'::regnamespace)) AND NOT attisdropped) THEN
    RAISE EXCEPTION 'the approval lock (approvals_open and its constraint) is still there';
  END IF;
  SELECT pg_get_constraintdef(oid) INTO v_s FROM pg_constraint WHERE conname = 'content_reports_content_type_check';
  IF v_s LIKE '%event%' THEN RAISE EXCEPTION 'content_reports still admits event'; END IF;
  SELECT pg_get_constraintdef(oid) INTO v_s FROM pg_constraint WHERE conname = 'notifications_type_check';
  IF v_s LIKE '%event_draft%' OR v_s NOT LIKE '%admin_alert%' THEN RAISE EXCEPTION 'notifications_type_check wrong: %', v_s; END IF;
END $$;
-- verification:end

-- The ledger row of the migration this file undoes goes in the same transaction (so it can be applied again).
DELETE FROM public.schema_migrations_applied WHERE filename = '20261290_events_organiser.sql';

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
VALUES ('20261291_undo_events_organiser.sql', 'cfb07b856935e978c80fcc5faa8d62bb08ced85370ad75565e0d0ed729bdcc56')
ON CONFLICT (filename) DO UPDATE
  SET checksum = excluded.checksum, applied_at = now(), applied_by = current_user;
-- ─── ledger:stamp:end ────────────────────────────────────────────────
COMMIT;

RESET ROLE;

NOTIFY pgrst, 'reload schema';
