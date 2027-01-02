-- ═══════════════════════════════════════════════════════════════════════════
-- 20261290 — Events organiser: the grouped database migration (schema, RPCs, guards, nightlife rule, report path, timers)
-- ═══════════════════════════════════════════════════════════════════════════
--
-- WHAT APPLYING IT CHANGES FOR USERS: nothing. write_mode starts 'testers' with an empty tester list (nobody can add or edit an event),
--   nightlife_gate starts 'off' (nobody is hidden from anything), the two timers find nothing to do, and the app flags are off. Both go-live
--   switches are separate migrations, each with its own approval; this file cannot be turned into them from the app (the settings RPC refuses
--   write_mode 'all' and nightlife_gate 'on').
-- THE APPROVAL LOCK (Berke, 2026-12-16): no organiser event can be approved, new or edit, by anyone, until the two push functions
--   (send-weekend-digest, send-event-reminders) are updated for organiser events (slice 4). event_admin_settings.approvals_open starts false and
--   a CHECK constraint (event_admin_settings_approvals_locked) only allows false, so NO data write by any role can open it: not an admin, not
--   service_role, not set_event_admin_settings (it has no such argument), not even the database owner (the constraint stops that too). approve_event_submission
--   checks it first, straight after the admin check and before it reads, locks or writes anything, and raises APPROVALS_LOCKED (also when the row
--   is missing). A refused approval changes nothing. Withdraw, needs-fix, remove, cancel, drafts and sending for review are unaffected; Gişe
--   imports and Gişe approvals never touch it.
--   WHAT OPENS IT: a separate, later migration of slice 4, applied only with Berke's production-db approval, after both functions are updated and
--   deployed. That migration must refuse unless each function has recorded a real run with the new rules; it then drops the constraint and sets
--   approvals_open = true. This file does not contain that migration, the function changes or any run-log column. A re-run of this file after
--   that never closes or opens anything: the column and constraint are created with the table, and an existing table is left as it is.
--   NOTES FOR SLICE 4 (the admin screen): read approvals_open from admin_event_settings() BEFORE moving any photo to the public bucket, and move
--   the files back out again if the approval is refused (a refused approve_event_submission leaves the database untouched, but a file already
--   moved stays where it was moved).
-- FIRST-LINE STOPS THAT NEED NO MIGRATION: write_mode 'off'; nightlife_gate 'off'; pause event-review-alerts and event-draft-heads-up in
--   Veri İşleri. The undo of this file is 20261291.
--   write_mode 'off' STOPS adding and editing, NOT cancelling (Berke, 2026-12-16): an organiser can still cancel their own live event while the
--   switch is off, in any mode, and the people going get the cancelled push as normal (the reminder job never reads write_mode). The one
--   exception is cancel_my_event, which passes private.organiser_gate(true, true); every other organiser write calls the gate without the
--   second argument and is refused with EVENTS_CLOSED. All other cancel checks stay: signed-in non-guest, 18+, own or linked-place event,
--   approved and not over; a banned account may cancel. Cancelling also deletes that event's open edit submissions (draft, pending or
--   needs_fix), as it always did, so a cancelled event never has an edit waiting for review.
--
-- WHO CAN READ / WRITE WHAT AFTER IT (plain English)
--   events      Nobody but an admin writes it directly, and an admin only the old fields (status, rejection_reason, category, delete) of a
--               row that did not come from an organiser: for a row whose source is 'organizer' an admin may change the category and delete
--               it, but never its status or rejection_reason (the decisions go through remove_event / restore_hidden_event, so the AdminScreen
--               Approve button cannot bring a removed event back). The guard ev_guard_write (v3) trusts a ROLE (the owner postgres or
--               service_role, which is how approve, the importer and the cascades write) and otherwise needs a signed-in, non-guest admin;
--               the hidden / removed / report / test / owner / nightlife fields and "source = organizer" are written by the admin RPCs only. The six old write policies are gone except the three
--               restrictive ones (kept, they only deny). A customer reads approved events that are not hidden, and a test event only if
--               they are a listed tester; an admin reads all. A known minor never reads a nightlife event once the gate applies to them
--               (a RESTRICTIVE policy). Public columns: the 24 of 20261264 (all but organizer_id) + place_id, is_free, price_amount,
--               price_currency, venue_hint, poster_crop, is_nightlife, performers, music_genre. Private (no API grant): organizer_id,
--               owner_place_id, hidden_at, hidden_reason, restored_at, hide_count, restore_count, reports_alerted_at, removed_by_admin,
--               is_test, nightlife_override, first_approved_at, notify_followers (notify_followers does nothing yet and has no writer here;
--               it is false so that a later push job can never reach people about an event whose organiser was not asked).
--   genres      event_music_genres (a lookup table): anyone, signed in or not, reads ALL rows, switched-off ones too (an old event still needs its
--               label; the app filters is_active for the picker). Nobody writes it from the app: no client grant, no write policy. An admin adds,
--               edits or switches off a genre through admin_save_music_genre (one row, no database change), and sets the genre of an event that
--               did not come from an organiser through admin_set_event_genre. performers and music_genre of an organiser event change through
--               the review RPCs only (a direct admin write of them is refused, like the hidden and test fields).
--   submissions A person reaches their own drafts and sent events, or a place's for the CURRENT member of that place, only through the
--               RPCs. The table has no customer grant; an admin may read all of it. Photos live in a PRIVATE bucket under
--               <their id>/<submission>/<n>; an admin moves approved ones to a public path without any id in it. An upload is accepted only as
--               <their id>/<submission>/<1 to 4 digits>.<jpg|jpeg|png|webp> and only while the folder holds fewer than 12 files; a person may delete
--               a file only while the submission is a draft or needs a fix (never a pending, live, hidden, removed or cancelled one); an admin always
--               may. An account's own folder holds at most 200 private files in all (approved photos have moved out), and no upload is accepted
--               while Storage reports a signed-URL, resumable (tus) or S3 upload (those finish as super user, outside RLS: see PHOTO LOCK). A person holds at most 50 open drafts (draft or needs_fix): the 51st save, copy or edit is refused (TOO_MANY_DRAFTS).
--               A venue chosen from Keşfet counts only while that place is active and not hidden; its name and point are COPIED into the
--               submission at every send (and at a save while pending), and the admin publishes exactly the copy the review showed, never the
--               place's live text. A draft counts toward the limit of 50 only for a person who can still reach it (an ex-member of a place is
--               not blocked by the place's drafts).
--               remove_event's photos are moved by the admin client before the call (plan 3.8a).
--   places      A place has at most one linked account (unique index); an account may have several places. A person reads only their own
--               link and link requests, an admin reads all, but nobody with an app key reads WHO linked or decided (place_members.linked_by,
--               place_link_requests.decided_by: column grants leave them out; the admin RPCs reach them). When a place is unlinked its events
--               stay with the place (nobody owns them until a new account is linked, which then gets them); a person's drafts and sent items
--               stay theirs and go with their account. Link codes are stored as a sha256 hash only, shown once, 7 days, one use; a
--               wrong, used or expired code gives the same answer, and the 6th wrong try in an hour is refused even with the right code.
--   settings    Settings, the tester list, link codes, attempts, terms and their history, the alert state, cancel notices and tombstones:
--               RLS on, no policy, no client grant: only the admin RPCs and service_role reach them. app_public_config (the ADA WhatsApp
--               number, absent until an admin enters it) is readable by anyone and written only by an admin RPC.
--   functions   Every new function is revoked from PUBLIC and anon first and granted on purpose. Organiser RPCs: signed-in accounts (each
--               one refuses a guest, an under-18 and a no-date-of-birth account, and a banned one except cancel / withdraw / delete a
--               draft / unlink). Admin RPCs: signed-in non-guest admins. The two timers: service_role only. The helpers
--               can_see_nightlife(), i_am_event_tester() and event_link_status() answer about the caller / one event for anyone.
--
-- PHOTO LOCK. A signed upload URL (or a resumable / S3 upload) that was started while a submission was a draft is finished by Storage as super
--   user: RLS does not apply and an upsert keeps the object id, so a file could be swapped after the review. The send therefore records the eTag
--   of each private file next to its id (event_submissions.private_object_etags, same order); approve_event_submission publishes only the object
--   that has the recorded id AND the recorded eTag (the same id with another eTag: PHOTO_CHANGED, nothing published). A missing, empty or
--   multipart eTag (it contains '-': it would not survive the admin's move) makes the send answer PHOTO_UNREADABLE. event_submission_path_ok
--   refuses the INSERT while storage.operation names a sign, tus or s3 upload: the eTag is the lock, this only closes the door earlier.
--   WHAT THE eTAG PROVES: that the published file equals the file that was SENT, not the one the admin looked at (a file overwritten and put
--   back would pass). The admin screen must therefore compare the eTag of the bytes it displayed with private_object_etags (returned by
--   admin_event_review_queue, same order as the private photos in photos) BEFORE approving, and move the files back out of event-images
--   when approve refuses.
--   TO BE CONFIRMED WITH THE FIRST TESTER EVENT: an admin move keeps the eTag; if it does not, approve refuses (PHOTO_CHANGED: fails closed,
--   nothing goes live wrongly).
--
-- WHAT IT REPLACES, AND WHAT EVIDENCE EACH REPLACED BODY HAS (live-vs-repo). The preflight compares each live body's md5(prosrc) with the one
--   this file was written against and refuses the whole file, nothing applied, when one moved. That comparison runs only in the APPLY: a dry run
--   only prints this SQL and checks the ledger, it never looks at a live body.
--   ev_guard_write()                    live md5 of pg_get_functiondef d6d3cb25c4c0cc4d62892d1260ba5641 = 20261264's body: PROBE (run 48287988251)
--   event_public_card(uuid)             PROBE-CONFIRMED: run 47907971083 (2026-12-07) captured its full live text, and md5(prosrc) of that text is
--                                       13d62867a40c2305170c4489409c15ab = repo file 20261261's body. Replaced by DROP + CREATE (six columns are
--                                       appended, a return type cannot change in place); its ACL and comment are captured first, restored, asserted.
--   event_going_count(uuid)             repo file 20261261 (md5 a8e36815…): REPO ONLY
--   event_going_counts(uuid[])          repo file 20261261 (md5 589c516f…): REPO ONLY
--   my_event_plans()                    repo file 20261261 (md5 85e5d2ae…): REPO ONLY
--   explore_category_counts()           repo file 20260824 (md5 4458ac07…): REPO ONLY
--   check_in(…) / get_checkin_feed(…)   repo file 20261093 (md5 525ab1bf… / 1afbbfba…): REPO ONLY
--   auto_hide_reported_content()        repo file 20261183 §6, the latest definition (md5 3c9cf19c…): REPO ONLY
--   (checkin_write is NOT replaced: it is reached only through check_in, which now refuses a venue for a known minor.)
--   The repo-only md5s are what the PGlite harness computes from the repo text; if production differs the apply's preflight refuses with nothing
--   applied.
--
-- NOT IN THIS FILE (not approved yet): event picks, follow tables, follower push jobs, screens.
-- THE 13 SEEDED GENRES: The Turkish labels are the approved wording; the eight non-Turkish label sets (English, German, French, Spanish, Russian, Greek,
--   Arabic, Persian) are DRAFTS, not yet approved, and can be changed through admin_save_music_genre without a migration. The seed never
--   overwrites a later change (ON CONFLICT DO NOTHING).
-- THE NIGHTLIFE RULE is false only for a known minor (date of birth set, under 18 on the Famagusta date) while the gate applies to that
--   account (gate 'on', or 'testers' and the account is a tester). A guest, a visitor with no session and an account with no date of birth
--   are never hidden from anything here (the app asks the no-date-of-birth account to confirm once, client side).
-- THE MARK is_nightlife is stored by a trigger: category 'nightlife', or the venue is a Keşfet place of category 'venue', or an admin
--   override (Automatic / Always / Never, logged, never public). If the Events find table event_venue_places exists the venue text is
--   mapped through it too; it does not exist yet, so this file says so (NOTICE) and uses category + place_id only.
--
-- TIME ZONE: calendar rules (month for the allowance, the day for the brake, the 18th birthday for the gate, the summary times) use
--   Asia/Famagusta, the zone event_listed_until already uses.
-- DECISIONS MADE WHERE THE PLAN WAS SILENT ARE LISTED IN THE HAND-BACK REPORT, not here.
-- ═══════════════════════════════════════════════════════════════════════════

SET ROLE postgres;

BEGIN;

SET LOCAL lock_timeout = '5s';

-- ─── 0. Pre-flight: the database this file was written against ─────────────────────────────────────
-- Everything this file replaces is pinned to the body it was written against. A body that moved since (md5 of prosrc, or of
-- pg_get_functiondef for ev_guard_write) refuses the whole file with nothing applied. A re-run is accepted: a replaced body that
-- already carries this file's marker comment passes.
DO $pre$
DECLARE
  v_n int; v_def text; v_vals text[]; v_md5 text; r record;
BEGIN
  IF to_regclass('public.events') IS NULL OR to_regclass('public.places') IS NULL OR to_regclass('public.profiles') IS NULL
     OR to_regclass('public.content_reports') IS NULL OR to_regclass('public.event_going') IS NULL
     OR to_regclass('public.notifications') IS NULL OR to_regclass('public.push_log') IS NULL
     OR to_regclass('public.data_jobs') IS NULL OR to_regclass('public.schema_migrations_applied') IS NULL
     OR to_regclass('storage.buckets') IS NULL OR to_regclass('auth.users') IS NULL OR to_regnamespace('private') IS NULL THEN
    RAISE EXCEPTION 'REFUSING: a table or schema this file needs is missing. Nothing applied.';
  END IF;
  IF to_regprocedure('public.is_admin()') IS NULL OR to_regprocedure('public.is_anonymous_session()') IS NULL
     OR to_regprocedure('public.i_am_adult()') IS NULL OR to_regprocedure('private.is_adult_on(date,date)') IS NULL
     OR to_regprocedure('public.contains_blocked_term(text)') IS NULL OR to_regprocedure('public.data_job_paused(text)') IS NULL
     OR to_regprocedure('public.event_listed_until(public.events)') IS NULL OR to_regprocedure('private.event_off_sale(public.events)') IS NULL THEN
    RAISE EXCEPTION 'REFUSING: a function this file needs is missing. Nothing applied.';
  END IF;
  IF to_regprocedure('cron.schedule(text,text,text)') IS NULL OR to_regclass('cron.job') IS NULL
     OR NOT EXISTS (SELECT 1 FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace WHERE n.nspname = 'net' AND p.proname = 'http_post') THEN
    RAISE EXCEPTION 'REFUSING: pg_cron or pg_net is missing. Nothing applied.';
  END IF;
  FOR r IN SELECT unnest(ARRAY['20261261_event_going.sql', '20261264_events_photos_security.sql', '20261266_place_photo_changes.sql']) AS f LOOP
    IF NOT EXISTS (SELECT 1 FROM public.schema_migrations_applied WHERE filename = r.f) THEN
      RAISE EXCEPTION 'REFUSING: % is not recorded in the ledger. Nothing applied.', r.f;
    END IF;
  END LOOP;
  IF NOT EXISTS (SELECT 1 FROM pg_attribute WHERE attrelid = 'storage.objects'::regclass AND attname = 'metadata' AND attnum > 0 AND NOT attisdropped) THEN
    RAISE EXCEPTION 'REFUSING: storage.objects has no metadata column (the photo eTag lock reads it). Nothing applied.';
  END IF;
  IF (SELECT pg_get_userbyid(relowner) FROM pg_class WHERE oid = 'public.events'::regclass) IS DISTINCT FROM 'postgres' THEN
    RAISE EXCEPTION 'REFUSING: public.events is not owned by postgres (the guard trusts the owner role). Nothing applied.';
  END IF;

  -- events: 25 columns (or the 46 of a re-run), the known 7 policies, the one trigger
  SELECT count(*) INTO v_n FROM pg_attribute WHERE attrelid = 'public.events'::regclass AND attnum > 0 AND NOT attisdropped;
  IF v_n NOT IN (25, 46) THEN
    RAISE EXCEPTION 'REFUSING: public.events has % columns, expected 25 (or 46 on a re-run). The column grants below would be wrong. Nothing applied.', v_n;
  END IF;
  SELECT count(*) INTO v_n FROM pg_policies WHERE schemaname = 'public' AND tablename = 'events';
  IF v_n NOT IN (6, 7) THEN
    RAISE EXCEPTION 'REFUSING: events has % policies, this file was written against the known 7 (or its own 7 on a re-run). Nothing applied.', v_n;
  END IF;
  IF (SELECT relrowsecurity FROM pg_class WHERE oid = 'public.events'::regclass) IS DISTINCT FROM true THEN
    RAISE EXCEPTION 'REFUSING: RLS is not enabled on events. Nothing applied.';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_attribute WHERE attrelid = 'public.events'::regclass AND attname = 'hidden_at' AND NOT attisdropped) THEN
    -- first run: the exact 7 policies, with the two quals this file replaces
    IF (SELECT string_agg(policyname, ', ' ORDER BY policyname COLLATE "C") FROM pg_policies WHERE schemaname = 'public' AND tablename = 'events')
         IS DISTINCT FROM 'admin manage all events, events_insert_admin_only, no_anon_delete_events, no_anon_insert_events, no_anon_update_events, organizer manage own events, read approved events' THEN
      RAISE EXCEPTION 'REFUSING: the events policy set is not the known 7. Nothing applied.';
    END IF;
    IF (SELECT qual FROM pg_policies WHERE schemaname = 'public' AND tablename = 'events' AND policyname = 'read approved events') IS DISTINCT FROM '(status = ''approved''::text)'
       OR (SELECT qual FROM pg_policies WHERE schemaname = 'public' AND tablename = 'events' AND policyname = 'organizer manage own events') IS DISTINCT FROM '(organizer_id = auth.uid())' THEN
      RAISE EXCEPTION 'REFUSING: "read approved events" / "organizer manage own events" are not the policies this file replaces. Nothing applied.';
    END IF;
  END IF;
  IF (SELECT count(*) FROM pg_trigger WHERE tgrelid = 'public.events'::regclass AND NOT tgisinternal AND tgname NOT IN ('ev_guard_write', 'events_set_nightlife', 'events_before_delete')) <> 0
     OR NOT EXISTS (SELECT 1 FROM pg_trigger WHERE tgrelid = 'public.events'::regclass AND tgname = 'ev_guard_write' AND NOT tgisinternal) THEN
    RAISE EXCEPTION 'REFUSING: the triggers on events are not the one this file was written against. Nothing applied.';
  END IF;

  -- content_reports: the live CHECK holds exactly the 9 values (or those + event on a re-run)
  SELECT pg_get_constraintdef(oid) INTO v_def FROM pg_constraint
   WHERE conname = 'content_reports_content_type_check' AND conrelid = 'public.content_reports'::regclass;
  IF v_def IS NULL THEN RAISE EXCEPTION 'REFUSING: content_reports_content_type_check is missing. Nothing applied.'; END IF;
  SELECT array_agg(m[1] ORDER BY m[1]) INTO v_vals FROM regexp_matches(v_def, '''([a-z_]+)''::text', 'g') AS r(m);
  IF v_vals IS DISTINCT FROM ARRAY['answer', 'facility', 'listing', 'message', 'place', 'profile', 'question', 'review', 'vehicle']
     AND v_vals IS DISTINCT FROM ARRAY['answer', 'event', 'facility', 'listing', 'message', 'place', 'profile', 'question', 'review', 'vehicle'] THEN
    RAISE EXCEPTION 'REFUSING: content_reports_content_type_check is not the 9 live values: %. Nothing applied.', v_vals;
  END IF;
  -- notifications.type: a plain value list that admits admin_alert
  SELECT pg_get_constraintdef(oid) INTO v_def FROM pg_constraint WHERE conname = 'notifications_type_check' AND conrelid = 'public.notifications'::regclass;
  IF v_def IS NULL OR v_def !~ '^CHECK \(\(type = ANY \(ARRAY\[''[a-z_]+''::text(, ''[a-z_]+''::text)*\]\)\)\)$' OR v_def NOT LIKE '%''admin_alert''%' THEN
    RAISE EXCEPTION 'REFUSING: notifications_type_check is not a plain value list admitting admin_alert: %. Nothing applied.', v_def;
  END IF;
  -- columns the code below reads
  IF (SELECT count(*) FROM pg_attribute WHERE attrelid = 'public.profiles'::regclass AND NOT attisdropped
        AND attname IN ('id', 'role', 'date_of_birth', 'display_name', 'push_token', 'preferred_language', 'ugc_banned_until', 'full_name')) <> 8
     OR (SELECT count(*) FROM pg_attribute WHERE attrelid = 'public.places'::regclass AND NOT attisdropped
        AND attname IN ('id', 'category', 'name', 'region', 'latitude', 'longitude', 'status', 'provider_id', 'submitted_by', 'hidden_at')) <> 10
     OR (SELECT count(*) FROM pg_attribute WHERE attrelid = 'public.data_jobs'::regclass AND NOT attisdropped AND attname = 'records_expected_from') <> 1 THEN
    RAISE EXCEPTION 'REFUSING: profiles / places / data_jobs lack a column this file reads. Nothing applied.';
  END IF;

  -- every body this file replaces, as it was written against (md5 of prosrc; ev_guard_write by pg_get_functiondef, probed live)
  FOR r IN SELECT * FROM (VALUES
      ('public.event_public_card(uuid)',            '13d62867a40c2305170c4489409c15ab'),
      ('public.event_going_count(uuid)',            'a8e36815e1faa887fe98b7957812287c'),
      ('public.event_going_counts(uuid[])',         '589c516f8b74d8afb150c72756c0437f'),
      ('public.my_event_plans()',                   '85e5d2ae60bd27f8a7924270e7cdda10'),
      ('public.explore_category_counts()',          '4458ac075496704d09906ff9f5914df1'),
      ('public.check_in(uuid,double precision,double precision,double precision)', '525ab1bf5421dcf5aeb2ab2e3408c3a0'),
      ('public.checkin_write(uuid,text,uuid,text,double precision,double precision,double precision,double precision,double precision)', '5d4ae51ca6b607b5f25d91a2e079316c'),
      ('public.get_checkin_feed(uuid,timestamptz,uuid,integer,text)', '1afbbfba3f7b0ed477b8c6d00f66a0a5'),
      ('public.auto_hide_reported_content()',       '3c9cf19cbf51d97048202bd90bcbe3fe')
    ) AS x(sig, want) LOOP
    IF to_regprocedure(r.sig) IS NULL THEN RAISE EXCEPTION 'REFUSING: % is missing. Nothing applied.', r.sig; END IF;
    SELECT md5(prosrc), prosrc LIKE '%-- organiser (20261290)%' INTO v_md5, v_def FROM pg_proc WHERE oid = to_regprocedure(r.sig);
    IF v_md5 IS DISTINCT FROM r.want AND v_def IS DISTINCT FROM 'true' THEN
      RAISE EXCEPTION 'REFUSING: the live body of % (md5 %) is not the one this file was written against. Re-derive from the live definition. Nothing applied.', r.sig, v_md5;
    END IF;
  END LOOP;
  v_def := pg_get_functiondef(to_regprocedure('public.ev_guard_write()'));
  IF md5(v_def) IS DISTINCT FROM 'd6d3cb25c4c0cc4d62892d1260ba5641' AND v_def NOT LIKE '%ev_guard_write v3 (20261290)%' THEN
    RAISE EXCEPTION 'REFUSING: live ev_guard_write (md5 %) is neither 20261264''s body (probed live, run 48287988251) nor this file''s. Nothing applied.', md5(v_def);
  END IF;
  IF (SELECT count(*) FROM pg_policies WHERE schemaname = 'public' AND tablename = 'event_going') IS DISTINCT FROM 3
     OR NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'public' AND tablename = 'event_going' AND policyname = 'event_going_insert_own' AND cmd = 'INSERT') THEN
    RAISE EXCEPTION 'REFUSING: event_going is not the 3 policies of 20261261. Nothing applied.';
  END IF;

  -- numbers the end-of-file assertions compare against, derived now
  PERFORM set_config('mig1290.storage_policies', (SELECT count(*) FROM pg_policies WHERE schemaname = 'storage' AND tablename = 'objects'
      AND policyname NOT IN ('event_submissions_insert', 'event_submissions_select', 'event_submissions_delete', 'event_submissions_admin_move', 'event_images_admin_unpublish'))::text, true);
  PERFORM set_config('mig1290.places_insert_triggers', (SELECT count(*) FROM pg_trigger WHERE tgrelid = 'public.places'::regclass AND NOT tgisinternal AND (tgtype & 4) <> 0)::text, true);
  PERFORM set_config('mig1290.places_triggers', (SELECT count(*) FROM pg_trigger WHERE tgrelid = 'public.places'::regclass AND NOT tgisinternal AND tgname <> 'places_after_category')::text, true);
  PERFORM set_config('mig1290.profiles_triggers', (SELECT count(*) FROM pg_trigger WHERE tgrelid = 'public.profiles'::regclass AND NOT tgisinternal AND tgname <> 'a_organiser_stamps_via_rpc')::text, true);
  PERFORM set_config('mig1290.content_reports_triggers', (SELECT count(*) FROM pg_trigger WHERE tgrelid = 'public.content_reports'::regclass AND NOT tgisinternal AND tgname <> 'a_event_report_guard')::text, true);
  PERFORM set_config('mig1290.first_run', CASE WHEN EXISTS (SELECT 1 FROM pg_attribute WHERE attrelid = 'public.events'::regclass AND attname = 'hidden_at' AND NOT attisdropped) THEN 'no' ELSE 'yes' END, true);
  PERFORM set_config('mig1290.events_stamp', (SELECT md5(coalesce(string_agg(id::text || coalesce(updated_at::text, '') || coalesce(last_seen_at::text, ''), ',' ORDER BY id), '')) FROM public.events), true);
  -- event_public_card is dropped and recreated below (its return type gains columns): its ACL and comment are captured now and asserted after
  PERFORM set_config('mig1290.card_grantees', coalesce((SELECT string_agg(CASE WHEN a.grantee = 0 THEN 'PUBLIC' ELSE pg_get_userbyid(a.grantee) END, ',' ORDER BY a.grantee)
      FROM pg_proc p, aclexplode(p.proacl) a WHERE p.oid = 'public.event_public_card(uuid)'::regprocedure AND a.grantee <> p.proowner AND a.privilege_type = 'EXECUTE'), ''), true);
  PERFORM set_config('mig1290.card_acl', coalesce((SELECT string_agg(a::text, '|' ORDER BY a::text) FROM pg_proc p, unnest(p.proacl) a WHERE p.oid = 'public.event_public_card(uuid)'::regprocedure), ''), true);
  PERFORM set_config('mig1290.card_comment', coalesce(obj_description('public.event_public_card(uuid)'::regprocedure, 'pg_proc'), ''), true);
  IF to_regclass('public.event_venue_places') IS NULL THEN
    RAISE NOTICE 'event_venue_places (Events find, Part 1) does not exist: the nightlife rule uses the category and place_id only. Part 1''s own migration adds its branch and re-runs the backfill and the mismatch check.';
  ELSE
    RAISE NOTICE 'event_venue_places exists: the nightlife rule also reads it (event location text = venue text, place category venue).';
  END IF;
END $pre$;

-- ─── 1. Music genres (a lookup table, so adding or removing a genre is one row, not a migration), then the events columns ──────────
-- labels hold EXACTLY the nine full English language names (the LANGUAGES keys), never an ISO code. is_active defaults to false (a new
-- genre is unpublished); the seed below sets true on purpose. Keys are never deleted or renamed: the foreign keys have no ON DELETE action.
CREATE TABLE IF NOT EXISTS public.event_music_genres (
  key        text        NOT NULL,
  sort_order integer     NOT NULL,
  is_active  boolean     NOT NULL DEFAULT false,
  labels     jsonb       NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT event_music_genres_pkey PRIMARY KEY (key),
  CONSTRAINT event_music_genres_key_check CHECK (key ~ '^[a-z][a-z0-9_]{1,39}$'),
  CONSTRAINT event_music_genres_labels_check CHECK (jsonb_typeof(labels) = 'object'
    AND labels ?& ARRAY['Turkish', 'English', 'German', 'French', 'Spanish', 'Russian', 'Greek', 'Arabic', 'Persian']
    AND labels - ARRAY['Turkish', 'English', 'German', 'French', 'Spanish', 'Russian', 'Greek', 'Arabic', 'Persian'] = '{}'::jsonb)
);
COMMENT ON TABLE public.event_music_genres IS
  'Music genre lookup for events and submissions. Anyone reads ALL rows (switched-off ones too: an old event still needs its label); nobody writes from the app (no client grant, no write policy): an admin uses admin_save_music_genre. labels = exactly the nine full English language names. Keys are never deleted or renamed. 20261290.';
INSERT INTO public.event_music_genres (key, sort_order, is_active, labels) VALUES
  ('turkish_pop', 10, true, '{"Turkish":"Türkçe pop","English":"Turkish pop","German":"Türkischer Pop","French":"Pop turque","Spanish":"Pop turco","Russian":"Турецкий поп","Greek":"Τουρκική ποπ","Arabic":"بوب تركي","Persian":"پاپ ترکی"}'::jsonb),
  ('foreign_pop', 20, true, '{"Turkish":"Yabancı pop","English":"International pop","German":"Internationaler Pop","French":"Pop internationale","Spanish":"Pop internacional","Russian":"Зарубежный поп","Greek":"Διεθνής ποπ","Arabic":"بوب عالمي","Persian":"پاپ خارجی"}'::jsonb),
  ('rock', 30, true, '{"Turkish":"Rock","English":"Rock","German":"Rock","French":"Rock","Spanish":"Rock","Russian":"Рок","Greek":"Ροκ","Arabic":"روك","Persian":"راک"}'::jsonb),
  ('electronic', 40, true, '{"Turkish":"Elektronik","English":"Electronic","German":"Elektronische Musik","French":"Électro","Spanish":"Electrónica","Russian":"Электроника","Greek":"Ηλεκτρονική","Arabic":"موسيقى إلكترونية","Persian":"الکترونیک"}'::jsonb),
  ('hiphop_rnb', 50, true, '{"Turkish":"Hip-hop / R&B","English":"Hip-hop / R&B","German":"Hip-Hop / R&B","French":"Hip-hop / R&B","Spanish":"Hip-hop / R&B","Russian":"Хип-хоп / R&B","Greek":"Χιπ χοπ / R&B","Arabic":"هيب هوب / آر أند بي","Persian":"هیپ‌هاپ / آر اند بی"}'::jsonb),
  ('latin', 60, true, '{"Turkish":"Latin","English":"Latin","German":"Latin","French":"Musique latine","Spanish":"Música latina","Russian":"Латино","Greek":"Λάτιν","Arabic":"لاتيني","Persian":"لاتین"}'::jsonb),
  ('jazz_blues', 70, true, '{"Turkish":"Caz / blues","English":"Jazz / blues","German":"Jazz / Blues","French":"Jazz / blues","Spanish":"Jazz / blues","Russian":"Джаз / блюз","Greek":"Τζαζ / μπλουζ","Arabic":"جاز / بلوز","Persian":"جاز / بلوز"}'::jsonb),
  ('folk', 80, true, '{"Turkish":"Halk müziği","English":"Folk music","German":"Volksmusik","French":"Musique folklorique","Spanish":"Música folclórica","Russian":"Народная музыка","Greek":"Παραδοσιακή μουσική","Arabic":"موسيقى شعبية","Persian":"موسیقی محلی"}'::jsonb),
  ('fasil_art_music', 90, true, '{"Turkish":"Fasıl / Türk sanat müziği","English":"Fasıl / Turkish art music","German":"Fasıl / Türkische Kunstmusik","French":"Fasıl / musique classique turque","Spanish":"Fasıl / música culta turca","Russian":"Фасыл / турецкая классика","Greek":"Φασίλ / τουρκικό έντεχνο","Arabic":"فاصل / موسيقى فنية تركية","Persian":"فاصیل / موسیقی هنری ترکی"}'::jsonb),
  ('arabesk', 100, true, '{"Turkish":"Arabesk","English":"Arabesk","German":"Arabesk","French":"Arabesk","Spanish":"Arabesk","Russian":"Арабеск","Greek":"Αραμπέσκ","Arabic":"أرابيسك","Persian":"عربسک"}'::jsonb),
  ('classical', 110, true, '{"Turkish":"Klasik müzik","English":"Classical","German":"Klassik","French":"Musique classique","Spanish":"Música clásica","Russian":"Классическая музыка","Greek":"Κλασική μουσική","Arabic":"موسيقى كلاسيكية","Persian":"موسیقی کلاسیک"}'::jsonb),
  ('acoustic', 120, true, '{"Turkish":"Akustik","English":"Acoustic","German":"Akustisch","French":"Acoustique","Spanish":"Acústica","Russian":"Акустика","Greek":"Ακουστική","Arabic":"أكوستيك","Persian":"آکوستیک"}'::jsonb),
  ('mixed', 130, true, '{"Turkish":"Karışık","English":"Mixed","German":"Gemischt","French":"Varié","Spanish":"Variada","Russian":"Микс","Greek":"Διάφορα","Arabic":"متنوع","Persian":"ترکیبی"}'::jsonb)
ON CONFLICT (key) DO NOTHING;

-- ─── 1b. events: new columns ──────────────────────────────────────────────────────────────────────
ALTER TABLE public.events
  ADD COLUMN IF NOT EXISTS place_id            uuid REFERENCES public.places (id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS owner_place_id      uuid REFERENCES public.places (id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS is_free             boolean,
  ADD COLUMN IF NOT EXISTS price_amount        numeric,
  ADD COLUMN IF NOT EXISTS price_currency      text,
  ADD COLUMN IF NOT EXISTS venue_hint          text,
  ADD COLUMN IF NOT EXISTS poster_crop         jsonb,
  ADD COLUMN IF NOT EXISTS hidden_at           timestamptz,
  ADD COLUMN IF NOT EXISTS hidden_reason       text,
  ADD COLUMN IF NOT EXISTS restored_at         timestamptz,
  ADD COLUMN IF NOT EXISTS hide_count          integer NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS restore_count       integer NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS reports_alerted_at  timestamptz,
  ADD COLUMN IF NOT EXISTS removed_by_admin    boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS is_test             boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS is_nightlife        boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS nightlife_override  boolean,
  ADD COLUMN IF NOT EXISTS performers          text[]  NOT NULL DEFAULT '{}',
  ADD COLUMN IF NOT EXISTS music_genre         text    REFERENCES public.event_music_genres (key),
  ADD COLUMN IF NOT EXISTS first_approved_at   timestamptz,
  ADD COLUMN IF NOT EXISTS notify_followers    boolean NOT NULL DEFAULT false;
COMMENT ON COLUMN public.events.notify_followers IS 'does nothing yet; false so that a later push job can never reach people about an event whose organiser was not asked. No writer in 20261290.';
COMMENT ON COLUMN public.events.first_approved_at IS 'Set once by approve_event_submission when a NEW organiser event is first approved; an edit approval never touches it. Gişe rows and rows from before stay NULL. Private. 20261290.';
ALTER TABLE public.events DROP CONSTRAINT IF EXISTS events_performers_check;
ALTER TABLE public.events ADD CONSTRAINT events_performers_check CHECK (cardinality(performers) <= 10);
ALTER TABLE public.events DROP CONSTRAINT IF EXISTS events_price_amount_check;
ALTER TABLE public.events ADD CONSTRAINT events_price_amount_check CHECK (price_amount IS NULL OR (price_amount >= 0 AND price_amount < 10000000));
ALTER TABLE public.events DROP CONSTRAINT IF EXISTS events_price_currency_check;
ALTER TABLE public.events ADD CONSTRAINT events_price_currency_check CHECK (price_currency IS NULL OR price_currency IN ('TRY', 'GBP', 'EUR'));
ALTER TABLE public.events DROP CONSTRAINT IF EXISTS events_venue_hint_check;
ALTER TABLE public.events ADD CONSTRAINT events_venue_hint_check CHECK (venue_hint IS NULL OR char_length(venue_hint) <= 80);
ALTER TABLE public.events DROP CONSTRAINT IF EXISTS events_poster_crop_check;
ALTER TABLE public.events ADD CONSTRAINT events_poster_crop_check CHECK (poster_crop IS NULL OR (jsonb_typeof(poster_crop) = 'object' AND char_length(poster_crop::text) <= 2000));
CREATE INDEX IF NOT EXISTS events_place_idx ON public.events (place_id) WHERE place_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS events_owner_place_idx ON public.events (owner_place_id) WHERE owner_place_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS events_organiser_idx ON public.events (organizer_id) WHERE source = 'organizer';
CREATE INDEX IF NOT EXISTS events_hidden_idx ON public.events (hidden_at) WHERE hidden_at IS NOT NULL;
CREATE INDEX IF NOT EXISTS events_music_genre_idx ON public.events (music_genre) WHERE music_genre IS NOT NULL;
CREATE INDEX IF NOT EXISTS content_reports_event_idx ON public.content_reports (content_id, created_at) WHERE content_type = 'event';

-- column privileges: the table-level SELECT is already gone (20261264). Nine of the new columns are public; the other twelve
-- (and organizer_id) stay private. service_role and the owner read everything.
GRANT SELECT (place_id, is_free, price_amount, price_currency, venue_hint, poster_crop, is_nightlife, performers, music_genre) ON public.events TO anon, authenticated;

-- ─── 2. profiles: four stamps, written only by RPCs ───────────────────────────────────────────────
ALTER TABLE public.profiles
  ADD COLUMN IF NOT EXISTS organizer_display_name text,
  ADD COLUMN IF NOT EXISTS nightlife_confirmed_at timestamptz,
  ADD COLUMN IF NOT EXISTS organiser_terms_at     timestamptz,
  ADD COLUMN IF NOT EXISTS organiser_terms_version text;
ALTER TABLE public.profiles DROP CONSTRAINT IF EXISTS profiles_organizer_display_name_check;
ALTER TABLE public.profiles ADD CONSTRAINT profiles_organizer_display_name_check
  CHECK (organizer_display_name IS NULL OR char_length(organizer_display_name) BETWEEN 2 AND 60);

-- ─── 3. Settings, testers, public config ──────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS public.event_admin_settings (
  id              boolean     NOT NULL DEFAULT true,
  write_mode      text        NOT NULL DEFAULT 'testers',
  nightlife_gate  text        NOT NULL DEFAULT 'off',
  daily_brake     integer     NOT NULL DEFAULT 5,
  default_monthly integer     NOT NULL DEFAULT 8,
  summary_times   text[]      NOT NULL DEFAULT ARRAY['09:00', '13:00', '18:00'],
  approvals_open  boolean     NOT NULL DEFAULT false,
  updated_at      timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT event_admin_settings_pkey PRIMARY KEY (id),
  CONSTRAINT event_admin_settings_approvals_locked CHECK (NOT approvals_open),
  CONSTRAINT event_admin_settings_one_row CHECK (id),
  CONSTRAINT event_admin_settings_write_mode_check CHECK (write_mode IN ('off', 'testers', 'all')),
  CONSTRAINT event_admin_settings_gate_check CHECK (nightlife_gate IN ('off', 'testers', 'on')),
  CONSTRAINT event_admin_settings_brake_check CHECK (daily_brake BETWEEN 1 AND 50),
  CONSTRAINT event_admin_settings_monthly_check CHECK (default_monthly BETWEEN 0 AND 500),
  CONSTRAINT event_admin_settings_times_check CHECK (cardinality(summary_times) BETWEEN 1 AND 6
                                                     AND array_position(summary_times, NULL) IS NULL)
);
INSERT INTO public.event_admin_settings (id) VALUES (true) ON CONFLICT (id) DO NOTHING;
COMMENT ON TABLE public.event_admin_settings IS
  'One row. write_mode off|testers|all (starts testers), nightlife_gate off|testers|on (starts off), daily brake, default monthly allowance, summary times (Famagusta HH:MM). RLS on, no policy, no client grant: read and written only by the admin RPCs. 20261290.';

CREATE TABLE IF NOT EXISTS public.event_testers (
  user_id  uuid        NOT NULL REFERENCES auth.users (id) ON DELETE CASCADE,
  added_by uuid,
  added_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT event_testers_pkey PRIMARY KEY (user_id)
);
COMMENT ON TABLE public.event_testers IS 'Accounts that may add events while write_mode = testers, and that the nightlife gate applies to while nightlife_gate = testers. RLS on, no policy, no client grant. 20261290.';

CREATE TABLE IF NOT EXISTS public.app_public_config (
  key        text        NOT NULL,
  value      text        NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT app_public_config_pkey PRIMARY KEY (key),
  CONSTRAINT app_public_config_key_check CHECK (key ~ '^[a-z0-9_]{1,40}$')
);
COMMENT ON TABLE public.app_public_config IS 'Public key/value config the app reads (anon + authenticated SELECT; written only by an admin RPC). Row ada_whatsapp (E.164) is absent until an admin enters it. 20261290.';

-- ─── 4. event_submissions: drafts, new events and edits ───────────────────────────────────────────
CREATE TABLE IF NOT EXISTS public.event_submissions (
  id                 uuid        NOT NULL DEFAULT gen_random_uuid(),
  author_id          uuid        NOT NULL REFERENCES auth.users (id) ON DELETE CASCADE,
  kind               text        NOT NULL,
  state              text        NOT NULL DEFAULT 'draft',
  event_id           uuid        REFERENCES public.events (id) ON DELETE CASCADE,
  copied_from        uuid,
  owner_place_id     uuid        REFERENCES public.places (id) ON DELETE SET NULL,
  title              text,
  description        text,
  category           text,
  start_date         timestamptz,
  end_date           timestamptz,
  place_id           uuid        REFERENCES public.places (id) ON DELETE SET NULL,
  venue_name         text,
  latitude           numeric,
  longitude          numeric,
  venue_hint         text,
  is_free            boolean,
  price_amount       numeric,
  price_currency     text,
  ticket_url         text,
  organizer_name     text,
  poster_crop        jsonb,
  performers         text[]      NOT NULL DEFAULT '{}',
  music_genre        text        REFERENCES public.event_music_genres (key),
  photos             text[]      NOT NULL DEFAULT '{}',
  private_object_ids uuid[]      NOT NULL DEFAULT '{}',
  private_object_etags text[]    NOT NULL DEFAULT '{}',
  version            integer     NOT NULL DEFAULT 1,
  first_submitted_at timestamptz,
  first_submitted_by uuid,
  last_touched_at    timestamptz NOT NULL DEFAULT now(),
  submitted_at       timestamptz,
  warned_at          timestamptz,
  fix_items          jsonb       NOT NULL DEFAULT '[]'::jsonb,
  prev_fix_items     jsonb       NOT NULL DEFAULT '[]'::jsonb,
  fixed_other        boolean     NOT NULL DEFAULT false,
  summarised_at      timestamptz,
  urgent_alerted_at  timestamptz,
  reviewed_at        timestamptz,
  created_at         timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT event_submissions_pkey PRIMARY KEY (id),
  CONSTRAINT event_submissions_kind_check CHECK (kind IN ('new', 'edit')),
  CONSTRAINT event_submissions_state_check CHECK (state IN ('draft', 'pending', 'needs_fix', 'removed', 'approved')),
  CONSTRAINT event_submissions_edit_target_check CHECK (kind = 'new' OR event_id IS NOT NULL),
  CONSTRAINT event_submissions_title_check CHECK (title IS NULL OR char_length(title) <= 120),
  CONSTRAINT event_submissions_description_check CHECK (description IS NULL OR char_length(description) <= 500),
  CONSTRAINT event_submissions_category_check CHECK (category IS NULL OR category IN ('music', 'nightlife', 'sports', 'arts', 'family', 'other')),
  CONSTRAINT event_submissions_venue_hint_check CHECK (venue_hint IS NULL OR char_length(venue_hint) <= 80),
  CONSTRAINT event_submissions_venue_name_check CHECK (venue_name IS NULL OR char_length(venue_name) <= 120),
  CONSTRAINT event_submissions_price_check CHECK (price_amount IS NULL OR (price_amount >= 0 AND price_amount < 10000000)),
  CONSTRAINT event_submissions_currency_check CHECK (price_currency IS NULL OR price_currency IN ('TRY', 'GBP', 'EUR')),
  CONSTRAINT event_submissions_ticket_check CHECK (ticket_url IS NULL OR (ticket_url ~* '^https://' AND char_length(ticket_url) <= 500)),
  CONSTRAINT event_submissions_organizer_name_check CHECK (organizer_name IS NULL OR char_length(organizer_name) <= 60),
  CONSTRAINT event_submissions_crop_check CHECK (poster_crop IS NULL OR (jsonb_typeof(poster_crop) = 'object' AND char_length(poster_crop::text) <= 2000)),
  CONSTRAINT event_submissions_dates_check CHECK ((start_date IS NULL OR isfinite(start_date)) AND (end_date IS NULL OR isfinite(end_date))),
  CONSTRAINT event_submissions_coords_check CHECK ((latitude IS NULL OR latitude BETWEEN -90 AND 90) AND (longitude IS NULL OR longitude BETWEEN -180 AND 180)),
  CONSTRAINT event_submissions_fix_items_check CHECK (jsonb_typeof(fix_items) = 'array' AND jsonb_typeof(prev_fix_items) = 'array'),
  CONSTRAINT event_submissions_performers_check CHECK (cardinality(performers) <= 10),
  CONSTRAINT event_submissions_photos_check CHECK (cardinality(photos) <= 6 AND cardinality(private_object_ids) <= 6),
  CONSTRAINT event_submissions_etags_check CHECK (cardinality(private_object_etags) = cardinality(private_object_ids)),
  CONSTRAINT event_submissions_version_check CHECK (version >= 1)
);
CREATE INDEX IF NOT EXISTS event_submissions_author_idx ON public.event_submissions (author_id, state);
CREATE INDEX IF NOT EXISTS event_submissions_place_idx ON public.event_submissions (owner_place_id, state) WHERE owner_place_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS event_submissions_queue_idx ON public.event_submissions (state, submitted_at);
CREATE INDEX IF NOT EXISTS event_submissions_event_idx ON public.event_submissions (event_id) WHERE event_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS event_submissions_allowance_idx ON public.event_submissions (first_submitted_by, first_submitted_at) WHERE kind = 'new';
CREATE UNIQUE INDEX IF NOT EXISTS event_submissions_one_open_edit ON public.event_submissions (event_id)
  WHERE kind = 'edit' AND state IN ('draft', 'pending', 'needs_fix');
COMMENT ON TABLE public.event_submissions IS
  'Organiser drafts, new events and edits of live events. Written only by the organiser/admin RPCs (SECURITY DEFINER); customers have no policy and no grant (reads go through my_event_submissions). Only an admin SELECT policy. Approved content is copied to events by approve_event_submission. photos = ONE ordered list (each item a private path <uid>/<submission>/<n>.<ext> or a public URL of the very event being edited; first = poster); version goes up by one on every content change, and the admin decisions refuse a version they did not review. 20261290.';

-- ─── 5. Places: members, codes, attempts, requests, terms ─────────────────────────────────────────
CREATE TABLE IF NOT EXISTS public.place_members (
  place_id   uuid        NOT NULL REFERENCES public.places (id) ON DELETE CASCADE,
  user_id    uuid        NOT NULL REFERENCES auth.users (id) ON DELETE CASCADE,
  linked_via text        NOT NULL,
  linked_by  uuid,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT place_members_pkey PRIMARY KEY (place_id, user_id),
  CONSTRAINT place_members_via_check CHECK (linked_via IN ('code', 'admin', 'request'))
);
-- ONE account per place. Dropping this index later is the whole change to allow several.
CREATE UNIQUE INDEX IF NOT EXISTS place_members_one_per_place ON public.place_members (place_id);
CREATE INDEX IF NOT EXISTS place_members_user_idx ON public.place_members (user_id);
COMMENT ON TABLE public.place_members IS 'Which account runs which Keşfet place (İşletmem). One account per place (unique index), an account may have several places. A person reads only their own rows; an admin reads all; written only by RPCs. 20261290.';

CREATE TABLE IF NOT EXISTS public.place_link_codes (
  id         uuid        NOT NULL DEFAULT gen_random_uuid(),
  place_id   uuid        NOT NULL REFERENCES public.places (id) ON DELETE CASCADE,
  code_hash  text        NOT NULL,
  created_by uuid,
  created_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL DEFAULT now() + interval '7 days',
  used_at    timestamptz,
  used_by    uuid,
  revoked_at timestamptz,
  CONSTRAINT place_link_codes_pkey PRIMARY KEY (id),
  CONSTRAINT place_link_codes_hash_check CHECK (code_hash ~ '^[0-9a-f]{64}$')
);
CREATE UNIQUE INDEX IF NOT EXISTS place_link_codes_hash_idx ON public.place_link_codes (code_hash);
CREATE UNIQUE INDEX IF NOT EXISTS place_link_codes_one_live ON public.place_link_codes (place_id) WHERE used_at IS NULL AND revoked_at IS NULL;
COMMENT ON TABLE public.place_link_codes IS 'Link codes as sha256 hex of the upper-cased code only (the code is returned once, never stored). 7 days, single use, one live code per place. RLS on, no policy, no grant: reached only by the DEFINER RPCs. 20261290.';

CREATE TABLE IF NOT EXISTS public.place_link_attempts (
  id      bigint      GENERATED ALWAYS AS IDENTITY,
  user_id uuid        NOT NULL REFERENCES auth.users (id) ON DELETE CASCADE,
  at      timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT place_link_attempts_pkey PRIMARY KEY (id)
);
CREATE INDEX IF NOT EXISTS place_link_attempts_user_idx ON public.place_link_attempts (user_id, at);
COMMENT ON TABLE public.place_link_attempts IS 'One row per WRONG link-code attempt (the refusal is a typed result, not a raise, so the row survives). 5 per hour per account. RLS on, no policy, no grant. 20261290.';

CREATE TABLE IF NOT EXISTS public.place_link_requests (
  id         uuid        NOT NULL DEFAULT gen_random_uuid(),
  user_id    uuid        NOT NULL REFERENCES auth.users (id) ON DELETE CASCADE,
  place_id   uuid        NOT NULL REFERENCES public.places (id) ON DELETE CASCADE,
  short_code text        NOT NULL,
  status     text        NOT NULL DEFAULT 'open',
  created_at timestamptz NOT NULL DEFAULT now(),
  decided_at timestamptz,
  decided_by uuid,
  CONSTRAINT place_link_requests_pkey PRIMARY KEY (id),
  CONSTRAINT place_link_requests_status_check CHECK (status IN ('open', 'approved', 'rejected')),
  CONSTRAINT place_link_requests_code_check CHECK (short_code ~ '^[A-Z2-9]{8}$')
);
CREATE UNIQUE INDEX IF NOT EXISTS place_link_requests_one_open ON public.place_link_requests (user_id, place_id) WHERE status = 'open';
CREATE INDEX IF NOT EXISTS place_link_requests_place_idx ON public.place_link_requests (place_id, status);
COMMENT ON TABLE public.place_link_requests IS 'WhatsApp-proof link requests (short code + status only: no phone, no message). A person reads their own rows, an admin all; written only by RPCs. 20261290.';

CREATE TABLE IF NOT EXISTS public.place_event_terms (
  place_id      uuid        NOT NULL REFERENCES public.places (id) ON DELETE CASCADE,
  is_partner    boolean     NOT NULL DEFAULT false,
  monthly_limit integer,
  updated_at    timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT place_event_terms_pkey PRIMARY KEY (place_id),
  CONSTRAINT place_event_terms_limit_check CHECK (monthly_limit IS NULL OR monthly_limit BETWEEN 0 AND 500)
);
COMMENT ON TABLE public.place_event_terms IS 'Per-place event terms set by an admin. No row = the default monthly number. monthly_limit NULL = no limit. RLS on, no policy, no client grant (admin RPCs only). 20261290.';

CREATE TABLE IF NOT EXISTS public.place_event_terms_log (
  id         bigint      GENERATED ALWAYS AS IDENTITY,
  place_id   uuid        NOT NULL,
  changed_by uuid,
  changed_at timestamptz NOT NULL DEFAULT now(),
  field      text        NOT NULL,
  old_value  text,
  new_value  text,
  CONSTRAINT place_event_terms_log_pkey PRIMARY KEY (id)
);
COMMENT ON TABLE public.place_event_terms_log IS 'Who changed which place term, when, from what to what. No FK on purpose (a place or admin deletion must not rewrite history). RLS on, no policy, no client grant. 20261290.';

-- ─── 6. Review history, cancel notices, photo-move queue, alert state ─────────────────────────────
CREATE TABLE IF NOT EXISTS public.event_review_log (
  id            bigint      GENERATED ALWAYS AS IDENTITY,
  event_id      uuid,
  submission_id uuid,
  actor         uuid,
  action        text        NOT NULL,
  detail        jsonb       NOT NULL DEFAULT '{}'::jsonb,
  at            timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT event_review_log_pkey PRIMARY KEY (id),
  CONSTRAINT event_review_log_detail_check CHECK (jsonb_typeof(detail) = 'object')
);
CREATE INDEX IF NOT EXISTS event_review_log_event_idx ON public.event_review_log (event_id, at);
COMMENT ON TABLE public.event_review_log IS 'Admin history of event decisions (approve, fix request, remove, restore, nightlife override). No FK on purpose; detail holds codes and keys, plus the free text the admin typed about a decision: the note to the organiser (fix request, removal) and the reason of a delete. Never anything the organiser or a reporter typed. Admin SELECT only. 20261290.';

CREATE TABLE IF NOT EXISTS public.event_cancel_notices (
  id         bigint      GENERATED ALWAYS AS IDENTITY,
  recipient  uuid        NOT NULL REFERENCES auth.users (id) ON DELETE CASCADE,
  title      text        NOT NULL,
  start_date timestamptz NOT NULL,
  queued_at  timestamptz NOT NULL DEFAULT now(),
  sent_at    timestamptz,
  CONSTRAINT event_cancel_notices_pkey PRIMARY KEY (id)
);
CREATE INDEX IF NOT EXISTS event_cancel_notices_due_idx ON public.event_cancel_notices (recipient) WHERE sent_at IS NULL;
COMMENT ON TABLE public.event_cancel_notices IS 'Cancel notices for people going to a deleted organiser event: recipient, event title and start only (no event id, no token). Queued by the BEFORE DELETE trigger on events; drained by send-event-reminders. RLS on, no policy, service_role only. 20261290.';

CREATE TABLE IF NOT EXISTS public.event_deleted_tombstones (
  id         bigint      GENERATED ALWAYS AS IDENTITY,
  owner_id   uuid        NOT NULL REFERENCES auth.users (id) ON DELETE CASCADE,
  deleted_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT event_deleted_tombstones_pkey PRIMARY KEY (id)
);
COMMENT ON TABLE public.event_deleted_tombstones IS 'One line per organiser event an admin deleted: owner and time only, no event content. Cleared after 30 days by event-maintenance. RLS on, no policy, service_role only. 20261290.';

CREATE TABLE IF NOT EXISTS public.event_photo_moves (
  id        bigint      GENERATED ALWAYS AS IDENTITY,
  event_id  uuid        NOT NULL,
  direction text        NOT NULL,
  reason    text        NOT NULL,
  queued_at timestamptz NOT NULL DEFAULT now(),
  done_at   timestamptz,
  CONSTRAINT event_photo_moves_pkey PRIMARY KEY (id),
  CONSTRAINT event_photo_moves_direction_check CHECK (direction IN ('to_private', 'to_public')),
  CONSTRAINT event_photo_moves_reason_check CHECK (reason IN ('hidden', 'cancelled', 'restored'))
);
CREATE INDEX IF NOT EXISTS event_photo_moves_due_idx ON public.event_photo_moves (queued_at) WHERE done_at IS NULL;
COMMENT ON TABLE public.event_photo_moves IS 'Queue of photo moves between event-images and event-submissions for events hidden by reports, cancelled by the organiser, or restored. SQL cannot move files: the event-maintenance function drains it (ended events are found by that function). RLS on, no policy, service_role only. 20261290.';

CREATE TABLE IF NOT EXISTS public.event_alert_state (
  id               boolean     NOT NULL DEFAULT true,
  last_summary_at  timestamptz,
  last_summary_key text,
  last_headsup_on  date,
  CONSTRAINT event_alert_state_pkey PRIMARY KEY (id),
  CONSTRAINT event_alert_state_one_row CHECK (id)
);
INSERT INTO public.event_alert_state (id) VALUES (true) ON CONFLICT (id) DO NOTHING;
COMMENT ON TABLE public.event_alert_state IS 'One row: when the review summaries and the draft heads-up last ran (so a slot fires once). RLS on, no policy, no grant. 20261290.';

-- ─── 7. RLS and grants on every new table ─────────────────────────────────────────────────────────
DO $rls$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['event_admin_settings', 'event_testers', 'app_public_config', 'event_submissions', 'place_members', 'place_link_codes',
                           'place_link_attempts', 'place_link_requests', 'place_event_terms', 'place_event_terms_log', 'event_review_log',
                           'event_cancel_notices', 'event_deleted_tombstones', 'event_photo_moves', 'event_alert_state', 'event_music_genres'] LOOP
    EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('REVOKE ALL ON public.%I FROM PUBLIC, anon, authenticated', t);
  END LOOP;
END $rls$;

DROP POLICY IF EXISTS "event_submissions_admin_select" ON public.event_submissions;
CREATE POLICY "event_submissions_admin_select" ON public.event_submissions FOR SELECT TO authenticated
  USING (NOT (select public.is_anonymous_session()) AND (select public.is_admin()));
GRANT SELECT ON public.event_submissions TO authenticated;

DROP POLICY IF EXISTS "place_members_select_own" ON public.place_members;
CREATE POLICY "place_members_select_own" ON public.place_members FOR SELECT TO authenticated
  USING (NOT (select public.is_anonymous_session()) AND (user_id = (select auth.uid()) OR (select public.is_admin())));
-- Column grants, not a table grant: the admin who linked the account (linked_by) is not for a customer to read.
GRANT SELECT (place_id, user_id, linked_via, created_at) ON public.place_members TO authenticated;

DROP POLICY IF EXISTS "place_link_requests_select_own" ON public.place_link_requests;
CREATE POLICY "place_link_requests_select_own" ON public.place_link_requests FOR SELECT TO authenticated
  USING (NOT (select public.is_anonymous_session()) AND (user_id = (select auth.uid()) OR (select public.is_admin())));
-- Column grants, not a table grant: the admin who decided (decided_by) is not for a customer to read.
GRANT SELECT (id, user_id, place_id, short_code, status, created_at, decided_at) ON public.place_link_requests TO authenticated;

DROP POLICY IF EXISTS "event_review_log_admin_select" ON public.event_review_log;
CREATE POLICY "event_review_log_admin_select" ON public.event_review_log FOR SELECT TO authenticated
  USING (NOT (select public.is_anonymous_session()) AND (select public.is_admin()));
GRANT SELECT ON public.event_review_log TO authenticated;

DROP POLICY IF EXISTS "app_public_config_select" ON public.app_public_config;
CREATE POLICY "app_public_config_select" ON public.app_public_config FOR SELECT TO anon, authenticated USING (true);
GRANT SELECT ON public.app_public_config TO anon, authenticated;

-- Genres: anyone (signed in or not) reads ALL rows, switched-off ones too; no client write grant and no write policy.
DROP POLICY IF EXISTS "event_music_genres_select" ON public.event_music_genres;
CREATE POLICY "event_music_genres_select" ON public.event_music_genres FOR SELECT TO anon, authenticated USING (true);
GRANT SELECT ON public.event_music_genres TO anon, authenticated;
GRANT SELECT ON public.event_music_genres TO service_role;

-- service_role (Edge Functions): the maintenance and reminder functions read and drain the queues.
GRANT SELECT, UPDATE, DELETE ON public.event_submissions TO service_role;
GRANT SELECT ON public.place_members, public.event_testers, public.event_admin_settings TO service_role;
GRANT SELECT, UPDATE, DELETE ON public.event_cancel_notices, public.event_photo_moves TO service_role;
GRANT SELECT, DELETE ON public.event_deleted_tombstones TO service_role;
GRANT SELECT, INSERT, UPDATE ON public.event_alert_state TO service_role;
GRANT SELECT ON public.event_review_log TO service_role;

-- notifications.type gains event_draft (the draft heads-up), the live values kept in order, as 20261183 / 20261242 did.
-- drift:extend-check notifications_type_check event_draft
DO $$
DECLARE v_def text; v_vals text[];
BEGIN
  SELECT pg_get_constraintdef(oid) INTO v_def FROM pg_constraint WHERE conname = 'notifications_type_check' AND conrelid = 'public.notifications'::regclass;
  SELECT array_agg(m[1] ORDER BY n) INTO v_vals FROM regexp_matches(v_def, '''([a-z_]+)''::text', 'g') WITH ORDINALITY AS r(m, n);
  IF 'event_draft' = ANY (v_vals) THEN
    RAISE NOTICE 'notifications_type_check already allows event_draft: unchanged';
  ELSE
    EXECUTE format('ALTER TABLE public.notifications DROP CONSTRAINT notifications_type_check, '
                   'ADD CONSTRAINT notifications_type_check CHECK (type IN (%s))',
                   (SELECT string_agg(quote_literal(v), ', ' ORDER BY n) FROM unnest(v_vals || 'event_draft'::text) WITH ORDINALITY AS u(v, n)));
  END IF;
END $$;

-- content_reports accepts 'event'
ALTER TABLE public.content_reports DROP CONSTRAINT IF EXISTS content_reports_content_type_check;
ALTER TABLE public.content_reports ADD CONSTRAINT content_reports_content_type_check
  CHECK (content_type = ANY (ARRAY['answer'::text, 'event'::text, 'facility'::text, 'listing'::text, 'message'::text,
                                   'place'::text, 'profile'::text, 'question'::text, 'review'::text, 'vehicle'::text]));

-- ─── 8. Private helpers (no client can call them; the DEFINER functions below do) ─────────────────
-- Time zone: every calendar rule here is Asia/Famagusta, the same zone event_listed_until uses (EET / EEST).
CREATE OR REPLACE FUNCTION private.is_event_tester(p_uid uuid)
 RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO ''
AS $f$ SELECT p_uid IS NOT NULL AND EXISTS (SELECT 1 FROM public.event_testers t WHERE t.user_id = p_uid) $f$;

CREATE OR REPLACE FUNCTION private.nightlife_gate_applies(p_uid uuid)
 RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO ''
AS $f$
  SELECT coalesce((SELECT CASE s.nightlife_gate WHEN 'on' THEN true WHEN 'testers' THEN private.is_event_tester(p_uid) ELSE false END
                     FROM public.event_admin_settings s WHERE s.id), false)
$f$;

-- False ONLY for a known minor (date of birth set and under 18, Famagusta date) while the gate applies to that person. No date of
-- birth, a guest, no session, an adult, or the gate off: true. The 18 itself lives in private.is_adult_on (20261164).
CREATE OR REPLACE FUNCTION private.can_see_nightlife(p_uid uuid)
 RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO ''
AS $f$
  SELECT NOT coalesce(p_uid IS NOT NULL
                      AND private.nightlife_gate_applies(p_uid)
                      AND EXISTS (SELECT 1 FROM public.profiles p
                                   WHERE p.id = p_uid AND p.date_of_birth IS NOT NULL
                                     AND NOT private.is_adult_on(p.date_of_birth, (now() AT TIME ZONE 'Asia/Famagusta')::date)), false)
$f$;

-- The nightlife mark: override first, then category, then a venue place (and, when Events find Part 1 exists, a venue text mapped to one).
CREATE OR REPLACE FUNCTION private.compute_is_nightlife(p_category text, p_place_id uuid, p_location text, p_override boolean)
 RETURNS boolean LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO ''
AS $f$
DECLARE v boolean;
BEGIN
  IF p_override IS NOT NULL THEN RETURN p_override; END IF;
  IF p_category IS NOT DISTINCT FROM 'nightlife' THEN RETURN true; END IF;
  IF p_place_id IS NOT NULL AND EXISTS (SELECT 1 FROM public.places p WHERE p.id = p_place_id AND p.category = 'venue') THEN RETURN true; END IF;
  IF p_location IS NOT NULL AND to_regclass('public.event_venue_places') IS NOT NULL THEN
    EXECUTE 'SELECT EXISTS (SELECT 1 FROM public.event_venue_places v JOIN public.places p ON p.id = v.place_id WHERE v.venue = $1 AND p.category = ''venue'')'
      INTO v USING p_location;
    IF coalesce(v, false) THEN RETURN true; END IF;
  END IF;
  RETURN false;
END
$f$;

CREATE OR REPLACE FUNCTION private.is_place_member(p_uid uuid, p_place uuid)
 RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO ''
AS $f$ SELECT p_uid IS NOT NULL AND p_place IS NOT NULL AND EXISTS (SELECT 1 FROM public.place_members m WHERE m.place_id = p_place AND m.user_id = p_uid) $f$;

-- Who may reach a submission or an event of an organiser: for a place-owned row ONLY the current member of that place (the author
-- who unlinked, or an account the place moved away from, is out); for any other row the author.
CREATE OR REPLACE FUNCTION private.row_accessible(p_uid uuid, p_owner_place uuid, p_author uuid)
 RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO ''
AS $f$
  SELECT p_uid IS NOT NULL AND CASE WHEN p_owner_place IS NOT NULL THEN private.is_place_member(p_uid, p_owner_place) ELSE p_author IS NOT DISTINCT FROM p_uid END
$f$;

-- The person a decision about a submission is for, and the organiser of the event it makes: for a place-owned row the place's CURRENT member (NULL
-- when the place has none: nobody to tell, the admin client sends no push); for any other row the author. Never an ex-member.
CREATE OR REPLACE FUNCTION private.notice_recipient(p_owner_place uuid, p_author uuid)
 RETURNS uuid LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO ''
AS $f$
  SELECT CASE WHEN p_owner_place IS NOT NULL THEN (SELECT m.user_id FROM public.place_members m WHERE m.place_id = p_owner_place LIMIT 1) ELSE p_author END
$f$;

CREATE OR REPLACE FUNCTION private.event_images_base()
 RETURNS text LANGUAGE sql IMMUTABLE SET search_path TO ''
AS $f$ SELECT 'https://jeihxnwqytnxtytgkzgf.supabase.co/storage/v1/object/public/event-images/'::text $f$;

CREATE OR REPLACE FUNCTION private.admin_gate()
 RETURNS uuid LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO ''
AS $f$
BEGIN
  IF auth.uid() IS NULL OR public.is_anonymous_session() OR NOT public.is_admin() THEN
    RAISE EXCEPTION 'ADMIN_ONLY';
  END IF;
  RETURN auth.uid();
END
$f$;

-- The server switch rule, in ONE place (the gate and the photo upload / delete policies both use it): write_mode 'all' = everyone, 'testers' = a listed
-- tester, 'off' = nobody; a missing settings row = nobody (fails closed). Callers: private.organiser_gate and public.event_submission_path_ok.
CREATE OR REPLACE FUNCTION private.organiser_switch_open(p_uid uuid)
 RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO ''
AS $f$
  SELECT coalesce((SELECT CASE s.write_mode WHEN 'all' THEN true WHEN 'testers' THEN private.is_event_tester(p_uid) ELSE false END
                     FROM public.event_admin_settings s WHERE s.id), false)
$f$;

-- The gate every organiser write passes: a real (non-guest) account, the server switch open for it, 18+ by date of birth, not banned.
-- p_ignore_switch (default false) skips ONLY the server-switch check: the one caller that passes it is cancel_my_event (Berke, 2026-12-16:
-- the emergency stop blocks adding and editing, never cancelling). A new organiser function gets the switch unless it names this argument.
CREATE OR REPLACE FUNCTION private.organiser_gate(p_allow_banned boolean DEFAULT false, p_ignore_switch boolean DEFAULT false)
 RETURNS uuid LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO ''
AS $f$
DECLARE v_uid uuid := auth.uid(); v_ban timestamptz;
BEGIN
  IF v_uid IS NULL OR public.is_anonymous_session() THEN RAISE EXCEPTION 'AUTH_REQUIRED'; END IF;
  IF p_ignore_switch IS NOT TRUE AND NOT private.organiser_switch_open(v_uid) THEN RAISE EXCEPTION 'EVENTS_CLOSED'; END IF;
  IF NOT public.i_am_adult() THEN RAISE EXCEPTION 'ADULT_ONLY'; END IF;
  IF NOT p_allow_banned THEN
    SELECT p.ugc_banned_until INTO v_ban FROM public.profiles p WHERE p.id = v_uid;
    IF v_ban IS NOT NULL AND v_ban > now() THEN RAISE EXCEPTION 'BANNED'; END IF;
  END IF;
  RETURN v_uid;
END
$f$;

-- Monthly allowance (3.4): used and limit for a place (members) or for an account (no place). limit NULL = no limit.
CREATE OR REPLACE FUNCTION private.event_allowance(p_uid uuid, p_place uuid, OUT used integer, OUT lim integer)
 LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO ''
AS $f$
DECLARE v_m0 timestamp := date_trunc('month', now() AT TIME ZONE 'Asia/Famagusta');
BEGIN
  IF p_place IS NOT NULL THEN
    SELECT CASE WHEN t.place_id IS NULL THEN s.default_monthly ELSE t.monthly_limit END INTO lim
      FROM public.event_admin_settings s LEFT JOIN public.place_event_terms t ON t.place_id = p_place WHERE s.id;
    SELECT count(*)::integer INTO used FROM public.event_submissions e
     WHERE e.kind = 'new' AND e.owner_place_id = p_place AND e.state <> 'removed' AND e.first_submitted_at IS NOT NULL
       AND (e.first_submitted_at AT TIME ZONE 'Asia/Famagusta') >= v_m0 AND (e.first_submitted_at AT TIME ZONE 'Asia/Famagusta') < v_m0 + interval '1 month';
  ELSE
    SELECT s.default_monthly INTO lim FROM public.event_admin_settings s WHERE s.id;
    SELECT count(*)::integer INTO used FROM public.event_submissions e
     WHERE e.kind = 'new' AND e.owner_place_id IS NULL AND e.first_submitted_by = p_uid AND e.state <> 'removed' AND e.first_submitted_at IS NOT NULL
       AND (e.first_submitted_at AT TIME ZONE 'Asia/Famagusta') >= v_m0 AND (e.first_submitted_at AT TIME ZONE 'Asia/Famagusta') < v_m0 + interval '1 month';
  END IF;
END
$f$;

-- What a fix request stores per field and submit compares: a hash of the field's current value (change-back = not fixed). A venue chosen from
-- Keşfet is its place id alone: the copied name and point follow the place on every send, so a renamed place is not a "fixed" venue.
CREATE OR REPLACE FUNCTION private.event_field_hash(s public.event_submissions, p_field text)
 RETURNS text LANGUAGE sql STABLE SET search_path TO ''
AS $f$
  SELECT md5(CASE p_field
    WHEN 'title'       THEN coalesce(s.title, '')
    WHEN 'description' THEN coalesce(s.description, '')
    WHEN 'category'    THEN coalesce(s.category, '')
    WHEN 'start'       THEN coalesce(s.start_date::text, '') || '|' || coalesce(s.end_date::text, '')
    WHEN 'venue'       THEN CASE WHEN s.place_id IS NOT NULL THEN s.place_id::text
                                 ELSE concat_ws('|', s.place_id::text, s.venue_name, s.latitude::text, s.longitude::text) END
    WHEN 'hint'        THEN coalesce(s.venue_hint, '')
    WHEN 'price'       THEN concat_ws('|', s.is_free::text, s.price_amount::text, s.price_currency)
    WHEN 'ticket'      THEN coalesce(s.ticket_url, '')
    WHEN 'organiser'   THEN coalesce(s.organizer_name, '')
    WHEN 'poster'      THEN coalesce(s.photos[1], '') || '|' || coalesce(s.poster_crop::text, '')
    WHEN 'photos'      THEN array_to_string(s.photos, ',')
    WHEN 'performers'  THEN to_jsonb(s.performers)::text
    WHEN 'genre'       THEN coalesce(s.music_genre, '')
    ELSE '' END)
$f$;

-- ─── 9. Public helpers about the CALLER only (so they are no oracle on anybody else) ──────────────
CREATE OR REPLACE FUNCTION public.can_see_nightlife()
 RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public', 'pg_temp'
AS $f$ SELECT private.can_see_nightlife(auth.uid()) $f$;

CREATE OR REPLACE FUNCTION public.i_am_event_tester()
 RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public', 'pg_temp'
AS $f$ SELECT private.is_event_tester(auth.uid()) $f$;

-- going: may the caller take "I'm going" on this event? (approved, not started, not hidden, test events only for testers, nightlife)
CREATE OR REPLACE FUNCTION public.event_joinable(p_event uuid)
 RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public', 'pg_temp'
AS $f$
  SELECT EXISTS (SELECT 1 FROM public.events e
                  WHERE e.id = p_event AND e.status = 'approved' AND e.start_date > now() AND e.hidden_at IS NULL
                    AND (NOT e.is_test OR private.is_event_tester(auth.uid()))
                    AND (NOT e.is_nightlife OR private.can_see_nightlife(auth.uid())))
$f$;

-- storage: may the caller reach this event-submissions object (path <uid>/<submission>/<file>)? Read the helper's mode.
--   read:   whoever reaches the submission.
--   insert: a draft / needs_fix submission, into the caller's own folder, as <1 to 4 digits>.<jpg|jpeg|png|webp>, while the submission's folder holds
--           fewer than 12 files and the caller's own folder fewer than 200 (private files only: approved photos have moved out). Two uploads at
--           the very same moment can overshoot a limit by a few: the limits bound the folder, they do not meter it. Never while Storage reports a
--           signed-URL, resumable (tus) or S3 upload: those finish as super user and keep an existing object's id, so the recorded eTag is the lock
--           (submit_event / approve_event_submission); this only closes the door earlier.
--   delete: only while the submission is a draft or needs a fix: the files of a pending, live, hidden, removed or cancelled event are evidence an
--           organiser cannot remove (an admin can).
CREATE OR REPLACE FUNCTION public.event_submission_path_ok(p_name text, p_mode text)
 RETURNS boolean LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO 'public', 'pg_temp'
AS $f$
DECLARE v_sub uuid; v_state text; v_author uuid; v_place uuid;
BEGIN
  IF auth.uid() IS NULL OR public.is_anonymous_session() THEN RETURN false; END IF;
  BEGIN
    v_sub := (storage.foldername(p_name))[2]::uuid;
  EXCEPTION WHEN invalid_text_representation OR data_exception THEN
    RETURN false;
  END;
  SELECT s.state, s.author_id, s.owner_place_id INTO v_state, v_author, v_place FROM public.event_submissions s WHERE s.id = v_sub;
  IF NOT FOUND OR NOT private.row_accessible(auth.uid(), v_place, v_author) THEN RETURN false; END IF;
  -- Berke, 2026-12-16: only cancelling ignores the emergency stop. Adding or deleting a photo follows the same switch rule as every organiser write (the gate)
  -- (off: nobody, testers: testers, all: everyone) and is refused for a banned account; reading one's own photos stays allowed.
  IF p_mode IN ('insert', 'delete') AND (NOT private.organiser_switch_open(auth.uid())
     OR EXISTS (SELECT 1 FROM public.profiles pr WHERE pr.id = auth.uid() AND pr.ugc_banned_until IS NOT NULL AND pr.ugc_banned_until > now())) THEN
    RETURN false;
  END IF;
  RETURN CASE p_mode
    WHEN 'read'   THEN true
    WHEN 'insert' THEN v_state IN ('draft', 'needs_fix') AND (storage.foldername(p_name))[1] = auth.uid()::text
                       AND (storage.foldername(p_name))[2] = v_sub::text
                       AND p_name ~ '^[^/]+/[^/]+/[0-9]{1,4}\.(jpg|jpeg|png|webp)$'
                       AND coalesce(current_setting('storage.operation', true), '') !~* '(sign|tus|s3)'
                       AND (SELECT count(*) FROM storage.objects o WHERE o.bucket_id = 'event-submissions'
                                                                     AND o.name LIKE auth.uid()::text || '/' || v_sub::text || '/%') < 12
                       AND (SELECT count(*) FROM storage.objects o WHERE o.bucket_id = 'event-submissions'
                                                                     AND o.name LIKE auth.uid()::text || '/%') < 200
    WHEN 'delete' THEN v_state IN ('draft', 'needs_fix')
    ELSE false END;
END
$f$;

-- ─── 10. ev_guard_write v3: trust the ROLE, fail closed ───────────────────────────────────────────
-- Allowed without more questions: the table owner and service_role (migrations, cron, DEFINER functions owned by postgres, the Gişe importer;
-- FK cascades run as the owner, so account deletion passes). Everyone else is an API session and must be a real (non-guest) admin; even
-- then the fields only the RPCs may write are refused (hidden / removed / report / test / owner / nightlife, and performers, music_genre,
-- first_approved_at, notify_followers). On a row whose OLD.source is 'organizer' an admin may not change status or rejection_reason either: the
-- decisions go through remove_event / restore_hidden_event / the organiser's cancel (an AdminScreen Approve would bring a removed event back);
-- category and DELETE stay allowed, and a Gişe or manual row keeps its old direct status changes. Its source cannot be changed either (changing
-- it would open the status door). No GUC, no claim: a customer who sets any
-- setting still gets refused.
-- SECURITY INVOKER on purpose (current_user must be the caller), search_path empty and every name qualified.
CREATE OR REPLACE FUNCTION public.ev_guard_write()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY INVOKER
 SET search_path TO ''
AS $function$
BEGIN
  -- ev_guard_write v3 (20261290)
  IF current_user IN ('postgres', 'service_role') THEN
    IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
    RETURN NEW;
  END IF;
  IF auth.uid() IS NULL OR public.is_anonymous_session() OR NOT public.is_admin() THEN
    RAISE EXCEPTION 'events: direct writes are admin-only' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
  IF NEW.source IS NOT DISTINCT FROM 'organizer' AND (TG_OP = 'INSERT' OR OLD.source IS DISTINCT FROM 'organizer') THEN
    RAISE EXCEPTION 'events: organiser events are created by approve_event_submission only' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF TG_OP = 'UPDATE' THEN
    IF OLD.source IS NOT DISTINCT FROM 'organizer'
       AND (NEW.status IS DISTINCT FROM OLD.status OR NEW.rejection_reason IS DISTINCT FROM OLD.rejection_reason OR NEW.source IS DISTINCT FROM OLD.source) THEN
      RAISE EXCEPTION 'events: the status, rejection_reason and source of an organiser event are written by the admin RPCs only' USING ERRCODE = 'insufficient_privilege';
    END IF;
  END IF;
  IF TG_OP = 'INSERT' THEN
    IF NEW.hidden_at IS NOT NULL OR NEW.hidden_reason IS NOT NULL OR NEW.restored_at IS NOT NULL OR NEW.hide_count <> 0 OR NEW.restore_count <> 0
       OR NEW.reports_alerted_at IS NOT NULL OR NEW.removed_by_admin OR NEW.is_test OR NEW.is_nightlife OR NEW.nightlife_override IS NOT NULL
       OR NEW.owner_place_id IS NOT NULL OR cardinality(NEW.performers) <> 0 OR NEW.music_genre IS NOT NULL OR NEW.first_approved_at IS NOT NULL
       OR NEW.notify_followers THEN
      RAISE EXCEPTION 'events: hidden / removed / report / test / owner / nightlife / performer / genre / follower fields are written by the admin RPCs only' USING ERRCODE = 'insufficient_privilege';
    END IF;
  ELSE
    IF NEW.hidden_at IS DISTINCT FROM OLD.hidden_at OR NEW.hidden_reason IS DISTINCT FROM OLD.hidden_reason
       OR NEW.restored_at IS DISTINCT FROM OLD.restored_at OR NEW.hide_count IS DISTINCT FROM OLD.hide_count
       OR NEW.restore_count IS DISTINCT FROM OLD.restore_count OR NEW.reports_alerted_at IS DISTINCT FROM OLD.reports_alerted_at
       OR NEW.removed_by_admin IS DISTINCT FROM OLD.removed_by_admin OR NEW.is_test IS DISTINCT FROM OLD.is_test
       OR NEW.is_nightlife IS DISTINCT FROM OLD.is_nightlife OR NEW.nightlife_override IS DISTINCT FROM OLD.nightlife_override
       OR NEW.owner_place_id IS DISTINCT FROM OLD.owner_place_id OR NEW.organizer_id IS DISTINCT FROM OLD.organizer_id
       OR NEW.performers IS DISTINCT FROM OLD.performers OR NEW.music_genre IS DISTINCT FROM OLD.music_genre
       OR NEW.first_approved_at IS DISTINCT FROM OLD.first_approved_at OR NEW.notify_followers IS DISTINCT FROM OLD.notify_followers THEN
      RAISE EXCEPTION 'events: hidden / removed / report / test / owner / nightlife / performer / genre / follower fields are written by the admin RPCs only' USING ERRCODE = 'insufficient_privilege';
    END IF;
  END IF;
  RETURN NEW;
END
$function$;

DROP TRIGGER IF EXISTS ev_guard_write ON public.events;
CREATE TRIGGER ev_guard_write BEFORE INSERT OR UPDATE OR DELETE ON public.events
  FOR EACH ROW EXECUTE FUNCTION public.ev_guard_write();

-- ─── 11. is_nightlife is stored, by trigger ───────────────────────────────────────────────────────
CREATE OR REPLACE FUNCTION private.events_set_nightlife()
 RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path TO ''
AS $f$
BEGIN
  NEW.is_nightlife := private.compute_is_nightlife(NEW.category, NEW.place_id, NEW.location, NEW.nightlife_override);
  RETURN NEW;
END
$f$;
DROP TRIGGER IF EXISTS events_set_nightlife ON public.events;
CREATE TRIGGER events_set_nightlife BEFORE INSERT OR UPDATE OF category, place_id, location, nightlife_override ON public.events
  FOR EACH ROW EXECUTE FUNCTION private.events_set_nightlife();

-- A place whose category changes re-marks its events. AFTER UPDATE OF category ONLY: the INSERT-trigger count on places is pinned (20261207).
-- Only is_nightlife is written, so updated_at and last_seen_at are untouched.
CREATE OR REPLACE FUNCTION private.places_after_category()
 RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path TO ''
AS $f$
BEGIN
  UPDATE public.events e
     SET is_nightlife = private.compute_is_nightlife(e.category, e.place_id, e.location, e.nightlife_override)
   WHERE e.place_id = NEW.id
     AND e.is_nightlife IS DISTINCT FROM private.compute_is_nightlife(e.category, e.place_id, e.location, e.nightlife_override);
  RETURN NULL;
END
$f$;
DROP TRIGGER IF EXISTS places_after_category ON public.places;
CREATE TRIGGER places_after_category AFTER UPDATE OF category ON public.places
  FOR EACH ROW WHEN (OLD.category IS DISTINCT FROM NEW.category) EXECUTE FUNCTION private.places_after_category();

-- Backfill (no updated_at, no last_seen_at, no other column; ev_guard_write lets postgres through).
UPDATE public.events e
   SET is_nightlife = private.compute_is_nightlife(e.category, e.place_id, e.location, e.nightlife_override)
 WHERE e.is_nightlife IS DISTINCT FROM private.compute_is_nightlife(e.category, e.place_id, e.location, e.nightlife_override);

-- ─── 12. Deleting an organiser event: cancel notices for the others going, a tombstone for an admin delete ──
CREATE OR REPLACE FUNCTION private.events_before_delete()
 RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path TO ''
AS $f$
BEGIN
  IF OLD.source IS NOT DISTINCT FROM 'organizer' THEN
    IF OLD.status = 'approved' AND OLD.start_date > now() THEN
      INSERT INTO public.event_cancel_notices (recipient, title, start_date)
      SELECT g.user_id, OLD.title, OLD.start_date
        FROM public.event_going g
       WHERE g.event_id = OLD.id AND g.user_id IS DISTINCT FROM OLD.organizer_id
         AND EXISTS (SELECT 1 FROM auth.users u WHERE u.id = g.user_id);
    END IF;
    IF OLD.organizer_id IS NOT NULL AND auth.uid() IS NOT NULL AND public.is_admin() AND auth.uid() IS DISTINCT FROM OLD.organizer_id
       AND EXISTS (SELECT 1 FROM auth.users u WHERE u.id = OLD.organizer_id) THEN
      INSERT INTO public.event_deleted_tombstones (owner_id) VALUES (OLD.organizer_id);
    END IF;
  END IF;
  RETURN OLD;
END
$f$;
DROP TRIGGER IF EXISTS events_before_delete ON public.events;
CREATE TRIGGER events_before_delete BEFORE DELETE ON public.events
  FOR EACH ROW EXECUTE FUNCTION private.events_before_delete();

-- ─── 13. profiles: the four stamps are written only by RPCs ───────────────────────────────────────
-- INVOKER on purpose, like 20261284: a DEFINER trigger would see current_user = owner and never fire. A change from an API
-- session (authenticated / anon, a guest included) is refused; the DEFINER RPCs (current_user postgres), cron, migrations and
-- service_role pass. An unchanged value passes (the app saves the whole row).
CREATE OR REPLACE FUNCTION private.guard_organiser_stamps()
 RETURNS trigger LANGUAGE plpgsql SECURITY INVOKER SET search_path TO ''
AS $f$
BEGIN
  IF current_user IN ('authenticated', 'anon') THEN
    IF TG_OP = 'INSERT' THEN
      IF NEW.organizer_display_name IS NOT NULL OR NEW.nightlife_confirmed_at IS NOT NULL OR NEW.organiser_terms_at IS NOT NULL OR NEW.organiser_terms_version IS NOT NULL THEN
        RAISE EXCEPTION 'ORGANISER_STAMP_VIA_RPC';
      END IF;
    ELSIF NEW.organizer_display_name IS DISTINCT FROM OLD.organizer_display_name OR NEW.nightlife_confirmed_at IS DISTINCT FROM OLD.nightlife_confirmed_at
       OR NEW.organiser_terms_at IS DISTINCT FROM OLD.organiser_terms_at OR NEW.organiser_terms_version IS DISTINCT FROM OLD.organiser_terms_version THEN
      RAISE EXCEPTION 'ORGANISER_STAMP_VIA_RPC';
    END IF;
  END IF;
  RETURN NEW;
END
$f$;
DROP TRIGGER IF EXISTS a_organiser_stamps_via_rpc ON public.profiles;
CREATE TRIGGER a_organiser_stamps_via_rpc BEFORE INSERT OR UPDATE OF organizer_display_name, nightlife_confirmed_at, organiser_terms_at, organiser_terms_version
  ON public.profiles FOR EACH ROW EXECUTE FUNCTION private.guard_organiser_stamps();

-- ─── 14. Reports on events ────────────────────────────────────────────────────────────────────────
-- BEFORE INSERT, type event only: a real account, an organiser event that is live, not the reporter's own. (One report per account is the
-- existing UNIQUE (reporter_id, content_type, content_id).) DEFINER so it can read the event whatever RLS says.
CREATE OR REPLACE FUNCTION private.guard_event_report()
 RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path TO ''
AS $f$
DECLARE v_src text; v_status text; v_hidden timestamptz; v_org uuid; v_owner_place uuid; v_start timestamptz;
BEGIN
  IF NEW.content_type IS DISTINCT FROM 'event' THEN RETURN NEW; END IF;
  IF auth.uid() IS NOT NULL AND public.is_anonymous_session() THEN RAISE EXCEPTION 'REPORT_NOT_ALLOWED'; END IF;
  SELECT e.source, e.status, e.hidden_at, e.organizer_id, e.owner_place_id, e.start_date INTO v_src, v_status, v_hidden, v_org, v_owner_place, v_start
    FROM public.events e WHERE e.id = NEW.content_id;
  IF NOT FOUND OR v_src IS DISTINCT FROM 'organizer' OR v_status IS DISTINCT FROM 'approved' OR v_hidden IS NOT NULL THEN
    RAISE EXCEPTION 'REPORT_NOT_ALLOWED';
  END IF;
  IF v_org IS NOT DISTINCT FROM NEW.reporter_id OR private.is_place_member(NEW.reporter_id, v_owner_place) THEN
    RAISE EXCEPTION 'REPORT_NOT_ALLOWED';
  END IF;
  RETURN NEW;
END
$f$;
DROP TRIGGER IF EXISTS a_event_report_guard ON public.content_reports;
CREATE TRIGGER a_event_report_guard BEFORE INSERT ON public.content_reports
  FOR EACH ROW WHEN (NEW.content_type = 'event') EXECUTE FUNCTION private.guard_event_report();

-- ─── 15. Policies ─────────────────────────────────────────────────────────────────────────────────
-- events: nobody but an admin writes through the API any more (the owner policy is gone; all writes of an organiser go through the RPCs).
-- A person reads approved events that are not hidden by reports; a test event only if they are a tester; an admin reads everything.
DROP POLICY IF EXISTS "organizer manage own events" ON public.events;
DROP POLICY IF EXISTS "read approved events" ON public.events;
CREATE POLICY "read approved events" ON public.events FOR SELECT TO authenticated
  USING (status = 'approved' AND hidden_at IS NULL AND (NOT is_test OR (select public.i_am_event_tester())));
-- Nightlife (RESTRICTIVE): a known minor never reads a nightlife event, once the gate applies to them. Helper wrapped in (select …) so it runs once per query.
DROP POLICY IF EXISTS "events_hide_nightlife" ON public.events;
CREATE POLICY "events_hide_nightlife" ON public.events AS RESTRICTIVE FOR SELECT TO authenticated, anon
  USING (NOT is_nightlife OR (select public.can_see_nightlife()));
DROP POLICY IF EXISTS "places_hide_nightlife" ON public.places;
CREATE POLICY "places_hide_nightlife" ON public.places AS RESTRICTIVE FOR SELECT TO authenticated, anon
  USING (category IS DISTINCT FROM 'venue' OR (select public.can_see_nightlife()));

-- event_going: the same insert rule, now also hidden / test / nightlife (through a DEFINER helper: the events private columns are not readable by the caller)
DROP POLICY IF EXISTS "event_going_insert_own" ON public.event_going;
CREATE POLICY "event_going_insert_own" ON public.event_going
  FOR INSERT TO authenticated
  WITH CHECK (user_id = (select auth.uid()) AND NOT (select public.is_anonymous_session()) AND public.event_joinable(event_going.event_id));

-- ─── 16. Storage: the private bucket event-submissions, and the admin move in both directions ─────
INSERT INTO storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
VALUES ('event-submissions', 'event-submissions', false, 5242880, ARRAY['image/jpeg', 'image/png', 'image/webp'])
ON CONFLICT (id) DO UPDATE SET public = false, file_size_limit = excluded.file_size_limit, allowed_mime_types = excluded.allowed_mime_types;

DROP POLICY IF EXISTS "event_submissions_insert" ON storage.objects;
DROP POLICY IF EXISTS "event_submissions_select" ON storage.objects;
DROP POLICY IF EXISTS "event_submissions_delete" ON storage.objects;
DROP POLICY IF EXISTS "event_submissions_admin_move" ON storage.objects;
DROP POLICY IF EXISTS "event_images_admin_unpublish" ON storage.objects;
-- INSERT: only into the caller's own folder, for a submission they may reach that is still a draft / needs a fix.
CREATE POLICY "event_submissions_insert" ON storage.objects FOR INSERT TO authenticated
  WITH CHECK (bucket_id = 'event-submissions' AND NOT (select public.is_anonymous_session()) AND public.event_submission_path_ok(name, 'insert'));
-- SELECT: whoever reaches the submission (author, or the CURRENT member of its place), or an admin.
CREATE POLICY "event_submissions_select" ON storage.objects FOR SELECT TO authenticated
  USING (bucket_id = 'event-submissions' AND NOT (select public.is_anonymous_session())
         AND (public.event_submission_path_ok(name, 'read') OR (select public.is_admin())));
-- DELETE: the same people, but only while the submission is a draft or needs a fix (admins always).
CREATE POLICY "event_submissions_delete" ON storage.objects FOR DELETE TO authenticated
  USING (bucket_id = 'event-submissions' AND NOT (select public.is_anonymous_session())
         AND (public.event_submission_path_ok(name, 'delete') OR (select public.is_admin())));
-- UPDATE: an admin moves an object OUT of event-submissions INTO event-images (approve), and back out of event-images (remove / hide / restore).
-- No owner UPDATE policy: a photo is never overwritten in place.
CREATE POLICY "event_submissions_admin_move" ON storage.objects FOR UPDATE TO authenticated
  USING (bucket_id = 'event-submissions' AND NOT (select public.is_anonymous_session()) AND (select public.is_admin()))
  WITH CHECK (bucket_id = 'event-images' AND name LIKE 'organiser/%' AND NOT (select public.is_anonymous_session()) AND (select public.is_admin()));
CREATE POLICY "event_images_admin_unpublish" ON storage.objects FOR UPDATE TO authenticated
  USING (bucket_id = 'event-images' AND name LIKE 'organiser/%' AND NOT (select public.is_anonymous_session()) AND (select public.is_admin()))
  WITH CHECK (bucket_id = 'event-submissions' AND NOT (select public.is_anonymous_session()) AND (select public.is_admin()));

-- ─── 17. Organiser RPCs (SECURITY DEFINER, pinned search_path). Every write passes private.organiser_gate(); only cancel_my_event skips the server switch ───
-- Typed refusals are exception messages: AUTH_REQUIRED, EVENTS_CLOSED, APPROVALS_LOCKED (approve only), ADULT_ONLY, BANNED, NOT_FOUND, NOT_EDITABLE, BAD_FIELDS, BAD_PHOTOS,
-- PHOTOS_LOCKED, NOT_YOURS. A rule the UI must show (missing fields, past start, blocked word, limit, brake, unfixed items) is a RESULT:
-- {ok:false, code, ...}, so nothing is rolled back that should be kept.

CREATE OR REPLACE FUNCTION private.random_code(p_len integer)
 RETURNS text LANGUAGE plpgsql VOLATILE SET search_path TO ''
AS $f$
DECLARE c constant text := 'ABCDEFGHJKMNPQRSTUVWXYZ23456789'; b bytea; r text := ''; i int; k int;
BEGIN
  WHILE length(r) < p_len LOOP
    b := uuid_send(gen_random_uuid());
    FOR i IN 0..15 LOOP
      IF i IN (6, 8) THEN CONTINUE; END IF;
      k := get_byte(b, i);
      IF k < 248 THEN r := r || substr(c, (k % 31) + 1, 1); END IF;
      EXIT WHEN length(r) >= p_len;
    END LOOP;
  END LOOP;
  RETURN r;
END
$f$;

CREATE OR REPLACE FUNCTION private.code_hash(p_code text)
 RETURNS text LANGUAGE sql IMMUTABLE SET search_path TO ''
AS $f$ SELECT encode(sha256(convert_to(upper(regexp_replace(coalesce(p_code, ''), '[^A-Za-z0-9]', '', 'g')), 'UTF8')), 'hex') $f$;

-- A venue hint ("Tarif") may not carry a link, an e-mail, a messaging handle or a phone number. A phone number is 7 or more digits in ONE
-- run, spaces, dashes, dots and brackets between the digits ignored ("0392 123 45 67", "123-4567", "(0533) 111 22 33"); digits that letters
-- or other punctuation separate are not a run, so "2. kat", "No 15", "saat 21:30" and "Dereboyu, eczanenin karsisi 2. kat" pass.
-- A web address is a known ending after a dot ("name.com", "bit.ly/x", "site.xyz"), a scheme, "www.", a handle (@) or a messaging name.
CREATE OR REPLACE FUNCTION private.hint_has_contact(p_hint text)
 RETURNS boolean LANGUAGE sql IMMUTABLE SET search_path TO ''
AS $f$
  SELECT coalesce(
    p_hint ~* '(https?:|www\.|@|wa\.me|t\.me|bit\.ly|instagram|facebook|whatsapp|telegram|tiktok|snapchat|[a-z0-9]\.(com|net|org|edu|gov|info|biz|me|io|co|cy|tr|uk|eu|de|ru|gr|tv|ly|app|dev|xyz|shop|store|online|site|link|club)\M)'
    OR EXISTS (SELECT 1 FROM regexp_matches(p_hint, '[0-9][]0-9 ().[-]*', 'g') m
                WHERE char_length(regexp_replace(m[1], '[^0-9]', '', 'g')) >= 7),
    false)
$f$;

-- An item of the ordered photo list is a PUBLIC photo (an edit keeps one) when it is a URL under the event-images bucket; anything else
-- must be a private path of this very submission.
CREATE OR REPLACE FUNCTION private.photo_is_kept(p_item text)
 RETURNS boolean LANGUAGE sql IMMUTABLE SET search_path TO ''
AS $f$ SELECT p_item LIKE private.event_images_base() || '%' $f$;

-- The photos of a submission are well formed: at most 6, none empty or repeated, each either a private path <uid>/<this submission>/<n>.<ext>
-- or (edits only) a public URL that belongs to this very event.
CREATE OR REPLACE FUNCTION private.validate_submission_photos(s public.event_submissions)
 RETURNS void LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO ''
AS $f$
DECLARE v_item text; v_images text[]; v_kept boolean := false;
BEGIN
  IF cardinality(s.photos) > 6 OR array_position(s.photos, NULL) IS NOT NULL
     OR (SELECT count(DISTINCT x) FROM unnest(s.photos) x) IS DISTINCT FROM cardinality(s.photos) THEN
    RAISE EXCEPTION 'BAD_PHOTOS';
  END IF;
  FOREACH v_item IN ARRAY s.photos LOOP
    IF private.photo_is_kept(v_item) THEN
      v_kept := true;
    ELSIF v_item !~ ('^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/' || s.id::text || '/[0-9]+\.(jpg|jpeg|png|webp)$') THEN
      RAISE EXCEPTION 'BAD_PHOTOS';
    END IF;
  END LOOP;
  IF v_kept THEN
    IF s.kind IS DISTINCT FROM 'edit' THEN RAISE EXCEPTION 'BAD_PHOTOS'; END IF;
    SELECT e.images INTO v_images FROM public.events e WHERE e.id = s.event_id;
    FOREACH v_item IN ARRAY s.photos LOOP
      IF private.photo_is_kept(v_item) AND (v_images IS NULL OR NOT (v_item = ANY (v_images))) THEN RAISE EXCEPTION 'BAD_PHOTOS'; END IF;
    END LOOP;
  END IF;
END
$f$;

-- The name an event is shown under: the one typed for it, else the place's name, else the account's organiser name.
CREATE OR REPLACE FUNCTION private.submission_organiser_name(s public.event_submissions, p_uid uuid, p_place uuid)
 RETURNS text LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO ''
AS $f$
  SELECT coalesce(s.organizer_name,
                  CASE WHEN p_place IS NOT NULL THEN (SELECT pl.name FROM public.places pl WHERE pl.id = p_place) END,
                  (SELECT p.organizer_display_name FROM public.profiles p WHERE p.id = p_uid))
$f$;

-- THE ONE place the field, blocked-word, Tarif and start-time checks live. submit_event returns its result; a save in state pending and
-- the admin's approve raise it (message = its code, detail = the result), so nothing can reach "live" or stay "pending" unchecked.
-- NULL = nothing to complain about. p_choosing: the organiser is CHOOSING the genre in this very step (the send, or a pending save that changes it):
-- only then is a switched-off genre refused (GENRE_INACTIVE). An edit that keeps the live event's genre is waived, and the admin's approve never
-- passes true (a genre that was valid when the event was sent must not leave the admin stuck).
CREATE OR REPLACE FUNCTION private.submission_problems(s public.event_submissions, p_uid uuid, p_place uuid, p_choosing boolean DEFAULT false)
 RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO ''
AS $f$
DECLARE v_missing text[] := '{}'; v_name text := private.submission_organiser_name(s, p_uid, p_place);
BEGIN
  IF s.title IS NULL OR char_length(btrim(s.title)) < 3 THEN v_missing := v_missing || 'title'::text; END IF;
  IF s.start_date IS NULL THEN v_missing := v_missing || 'start'::text;
  ELSIF s.start_date <= now() THEN v_missing := v_missing || 'start_past'::text; END IF;
  IF s.end_date IS NOT NULL AND s.start_date IS NOT NULL AND s.end_date <= s.start_date THEN v_missing := v_missing || 'end'::text; END IF;
  IF s.category IS NULL THEN v_missing := v_missing || 'category'::text; END IF;
  -- the venue is a typed one (name + point) or a Keşfet place that is ACTIVE and not hidden: a place someone has only proposed (pending, rejected,
  -- staged, hidden) is not a venue, so its text can never reach the live event through the place link.
  IF s.place_id IS NULL THEN
    IF s.venue_name IS NULL OR s.latitude IS NULL OR s.longitude IS NULL THEN v_missing := v_missing || 'venue'::text; END IF;
  ELSIF NOT EXISTS (SELECT 1 FROM public.places pl WHERE pl.id = s.place_id AND pl.status = 'active' AND pl.hidden_at IS NULL) THEN
    v_missing := v_missing || 'venue'::text;
  END IF;
  IF s.is_free IS NULL OR (s.is_free = false AND (s.price_amount IS NULL OR s.price_amount <= 0 OR s.price_currency IS NULL)) THEN v_missing := v_missing || 'price'::text; END IF;
  IF v_name IS NULL OR char_length(btrim(v_name)) < 2 THEN v_missing := v_missing || 'organiser'::text; END IF;
  IF cardinality(v_missing) > 0 THEN
    RETURN jsonb_build_object('ok', false, 'code', 'FIELDS', 'missing', to_jsonb(v_missing));
  END IF;
  IF EXISTS (SELECT 1 FROM unnest(s.performers) n WHERE char_length(n) < 2 OR char_length(n) > 60) THEN
    RETURN jsonb_build_object('ok', false, 'code', 'PERFORMER_LENGTH');
  END IF;
  -- the word filter reads each performer on its own, never the names joined into one text
  IF public.contains_blocked_term(concat_ws(' ', s.title, s.description, s.venue_name, s.venue_hint, v_name))
     OR EXISTS (SELECT 1 FROM unnest(s.performers) n WHERE public.contains_blocked_term(n)) THEN
    RETURN jsonb_build_object('ok', false, 'code', 'BLOCKED');
  END IF;
  IF private.hint_has_contact(s.venue_hint) THEN
    RETURN jsonb_build_object('ok', false, 'code', 'HINT_CONTACT');
  END IF;
  IF EXISTS (SELECT 1 FROM unnest(s.performers) n WHERE private.hint_has_contact(n)) THEN
    RETURN jsonb_build_object('ok', false, 'code', 'PERFORMER_CONTACT');
  END IF;
  IF s.music_genre IS NOT NULL THEN
    IF s.category IS DISTINCT FROM 'music' AND s.category IS DISTINCT FROM 'nightlife' THEN
      RETURN jsonb_build_object('ok', false, 'code', 'GENRE_CATEGORY');
    END IF;
    IF p_choosing
       AND NOT EXISTS (SELECT 1 FROM public.event_music_genres g WHERE g.key = s.music_genre AND g.is_active)
       AND NOT (s.kind = 'edit' AND s.music_genre IS NOT DISTINCT FROM (SELECT e.music_genre FROM public.events e WHERE e.id = s.event_id)) THEN
      RETURN jsonb_build_object('ok', false, 'code', 'GENRE_INACTIVE');
    END IF;
  END IF;
  RETURN NULL;
END
$f$;

-- version: +1 on every change of what a reviewer reads (the admin decisions name the version they looked at). The recorded storage object ids
-- (private_object_ids and private_object_etags, written by the send) are part of it: deleting a file and uploading another at the SAME path changes no path, only the id,
-- so a resend raises the version and an approval of the version the admin looked at is refused. (A plain first send raises it once too: the
-- review queue shows the version after the send, so that costs nothing.)
CREATE OR REPLACE FUNCTION private.event_submission_version()
 RETURNS trigger LANGUAGE plpgsql SET search_path TO ''
AS $f$
BEGIN
  NEW.version := OLD.version + 1;
  RETURN NEW;
END
$f$;
DROP TRIGGER IF EXISTS event_submissions_version ON public.event_submissions;
CREATE TRIGGER event_submissions_version
  BEFORE UPDATE OF title, description, category, start_date, end_date, place_id, venue_name, latitude, longitude, venue_hint, is_free, price_amount,
                   price_currency, ticket_url, organizer_name, poster_crop, photos, private_object_ids, private_object_etags, performers, music_genre
  ON public.event_submissions FOR EACH ROW
  WHEN ((OLD.title, OLD.description, OLD.category, OLD.start_date, OLD.end_date, OLD.place_id, OLD.venue_name, OLD.latitude, OLD.longitude, OLD.venue_hint,
         OLD.is_free, OLD.price_amount, OLD.price_currency, OLD.ticket_url, OLD.organizer_name, OLD.poster_crop, OLD.photos, OLD.private_object_ids, OLD.private_object_etags, OLD.performers, OLD.music_genre)
        IS DISTINCT FROM
        (NEW.title, NEW.description, NEW.category, NEW.start_date, NEW.end_date, NEW.place_id, NEW.venue_name, NEW.latitude, NEW.longitude, NEW.venue_hint,
         NEW.is_free, NEW.price_amount, NEW.price_currency, NEW.ticket_url, NEW.organizer_name, NEW.poster_crop, NEW.photos, NEW.private_object_ids, NEW.private_object_etags, NEW.performers, NEW.music_genre))
  EXECUTE FUNCTION private.event_submission_version();

-- ── my_event_access: is the server switch open for this account? ('none' | 'open')
CREATE OR REPLACE FUNCTION public.my_event_access()
 RETURNS text LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO 'public', 'pg_temp'
AS $f$
DECLARE v_mode text;
BEGIN
  IF auth.uid() IS NULL OR public.is_anonymous_session() THEN RETURN 'none'; END IF;
  SELECT s.write_mode INTO v_mode FROM public.event_admin_settings s WHERE s.id;
  IF v_mode IS NOT DISTINCT FROM 'all' OR (v_mode IS NOT DISTINCT FROM 'testers' AND private.is_event_tester(auth.uid())) THEN RETURN 'open'; END IF;
  RETURN 'none';
END
$f$;

-- At most 50 open drafts (draft or needs_fix) per author that the author can still reach (an ex-member's drafts of a place they left do not count
-- against them): a new draft, a copy and a new edit each refuse the 51st with TOO_MANY_DRAFTS. The profile row
-- is locked first (the same lock submit_event takes after its submission), so two parallel calls cannot both see 49 and both pass.
CREATE OR REPLACE FUNCTION private.assert_draft_room(p_uid uuid)
 RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path TO ''
AS $f$
BEGIN
  PERFORM 1 FROM public.profiles p WHERE p.id = p_uid FOR UPDATE;
  IF (SELECT count(*) FROM public.event_submissions s WHERE s.author_id = p_uid AND s.state IN ('draft', 'needs_fix')
                                                                      AND private.row_accessible(p_uid, s.owner_place_id, s.author_id)) >= 50 THEN
    RAISE EXCEPTION 'TOO_MANY_DRAFTS';
  END IF;
END
$f$;

-- ── save_event_draft(id or null, fields): a draft is created or updated; nothing is sent. `photos` is ONE ordered list (first = poster).
-- In state pending a save runs the same checks as submit_event and is refused, nothing saved, when one fails (the exception message is the
-- code, the detail is the result); photos are locked while pending. `fixed_other` (the "Diğer" tick) is accepted only in needs_fix.
-- `performers`: a JSON array of strings (null = none); each is trimmed, blank ones are dropped, the order is kept; more than 10, a non-string
-- item or a name over 60 characters is BAD_FIELDS. `music_genre`: a key of event_music_genres (an unknown key is BAD_FIELDS through the foreign
-- key). A save does not judge the category rule: a draft may be half filled.
CREATE OR REPLACE FUNCTION public.save_event_draft(p_id uuid, p_fields jsonb)
 RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public', 'pg_temp'
AS $f$
DECLARE
  v_uid uuid := private.organiser_gate();
  s public.event_submissions%ROWTYPE;
  v_owner uuid;
  v_photos boolean;
  v_prob jsonb;
  v_perf text[];
  v_old_genre text;
BEGIN
  IF p_fields IS NULL OR jsonb_typeof(p_fields) <> 'object' THEN RAISE EXCEPTION 'BAD_FIELDS'; END IF;
  IF EXISTS (SELECT 1 FROM jsonb_object_keys(p_fields) k
              WHERE k NOT IN ('title', 'description', 'category', 'start_date', 'end_date', 'place_id', 'venue_name', 'latitude', 'longitude',
                              'venue_hint', 'is_free', 'price_amount', 'price_currency', 'ticket_url', 'organizer_name', 'poster_crop',
                              'photos', 'owner_place_id', 'fixed_other', 'performers', 'music_genre')) THEN
    RAISE EXCEPTION 'BAD_FIELDS';
  END IF;
  IF p_fields ? 'performers' THEN
    IF jsonb_typeof(p_fields -> 'performers') = 'null' THEN
      v_perf := '{}'::text[];
    ELSIF jsonb_typeof(p_fields -> 'performers') <> 'array'
          OR EXISTS (SELECT 1 FROM jsonb_array_elements(p_fields -> 'performers') x WHERE jsonb_typeof(x) <> 'string') THEN
      RAISE EXCEPTION 'BAD_FIELDS';
    ELSE
      SELECT coalesce(array_agg(q.n ORDER BY q.o), '{}'::text[]) INTO v_perf
        FROM (SELECT btrim(x #>> '{}') AS n, o FROM jsonb_array_elements(p_fields -> 'performers') WITH ORDINALITY a(x, o)) q WHERE q.n <> '';
      IF cardinality(v_perf) > 10 OR EXISTS (SELECT 1 FROM unnest(v_perf) n WHERE char_length(n) > 60) THEN RAISE EXCEPTION 'BAD_FIELDS'; END IF;
    END IF;
  END IF;
  v_photos := p_fields ? 'photos';
  IF p_id IS NULL THEN
    IF p_fields ? 'fixed_other' THEN RAISE EXCEPTION 'BAD_FIELDS'; END IF;
    v_owner := nullif(p_fields ->> 'owner_place_id', '')::uuid;
    IF v_owner IS NOT NULL AND NOT private.is_place_member(v_uid, v_owner) THEN RAISE EXCEPTION 'NOT_YOURS'; END IF;
    PERFORM private.assert_draft_room(v_uid);
    INSERT INTO public.event_submissions (author_id, kind, state, owner_place_id) VALUES (v_uid, 'new', 'draft', v_owner) RETURNING * INTO s;
  ELSE
    SELECT * INTO s FROM public.event_submissions WHERE id = p_id FOR UPDATE;
    IF NOT FOUND OR NOT private.row_accessible(v_uid, s.owner_place_id, s.author_id) THEN RAISE EXCEPTION 'NOT_FOUND'; END IF;
    IF s.state NOT IN ('draft', 'needs_fix', 'pending') THEN RAISE EXCEPTION 'NOT_EDITABLE'; END IF;
    IF s.state = 'pending' AND v_photos THEN RAISE EXCEPTION 'PHOTOS_LOCKED'; END IF;
    IF p_fields ? 'fixed_other' AND s.state IS DISTINCT FROM 'needs_fix' THEN RAISE EXCEPTION 'BAD_FIELDS'; END IF;
    IF p_fields ? 'owner_place_id' AND nullif(p_fields ->> 'owner_place_id', '')::uuid IS DISTINCT FROM s.owner_place_id THEN RAISE EXCEPTION 'BAD_FIELDS'; END IF;
  END IF;
  v_old_genre := s.music_genre;
  BEGIN
    UPDATE public.event_submissions u SET
      title          = CASE WHEN p_fields ? 'title'          THEN nullif(btrim(p_fields ->> 'title'), '')          ELSE u.title END,
      description    = CASE WHEN p_fields ? 'description'    THEN nullif(btrim(p_fields ->> 'description'), '')    ELSE u.description END,
      category       = CASE WHEN p_fields ? 'category'       THEN nullif(p_fields ->> 'category', '')              ELSE u.category END,
      start_date     = CASE WHEN p_fields ? 'start_date'     THEN nullif(p_fields ->> 'start_date', '')::timestamptz ELSE u.start_date END,
      end_date       = CASE WHEN p_fields ? 'end_date'       THEN nullif(p_fields ->> 'end_date', '')::timestamptz   ELSE u.end_date END,
      place_id       = CASE WHEN p_fields ? 'place_id'       THEN nullif(p_fields ->> 'place_id', '')::uuid        ELSE u.place_id END,
      venue_name     = CASE WHEN p_fields ? 'venue_name'     THEN nullif(btrim(p_fields ->> 'venue_name'), '')     ELSE u.venue_name END,
      latitude       = CASE WHEN p_fields ? 'latitude'       THEN nullif(p_fields ->> 'latitude', '')::numeric     ELSE u.latitude END,
      longitude      = CASE WHEN p_fields ? 'longitude'      THEN nullif(p_fields ->> 'longitude', '')::numeric    ELSE u.longitude END,
      venue_hint     = CASE WHEN p_fields ? 'venue_hint'     THEN nullif(btrim(p_fields ->> 'venue_hint'), '')     ELSE u.venue_hint END,
      is_free        = CASE WHEN p_fields ? 'is_free'        THEN nullif(p_fields ->> 'is_free', '')::boolean      ELSE u.is_free END,
      price_amount   = CASE WHEN p_fields ? 'price_amount'   THEN nullif(p_fields ->> 'price_amount', '')::numeric ELSE u.price_amount END,
      price_currency = CASE WHEN p_fields ? 'price_currency' THEN nullif(p_fields ->> 'price_currency', '')       ELSE u.price_currency END,
      ticket_url     = CASE WHEN p_fields ? 'ticket_url'     THEN nullif(btrim(p_fields ->> 'ticket_url'), '')     ELSE u.ticket_url END,
      organizer_name = CASE WHEN p_fields ? 'organizer_name' THEN nullif(btrim(p_fields ->> 'organizer_name'), '') ELSE u.organizer_name END,
      poster_crop    = CASE WHEN p_fields ? 'poster_crop'    THEN CASE WHEN jsonb_typeof(p_fields -> 'poster_crop') = 'null' THEN NULL ELSE p_fields -> 'poster_crop' END ELSE u.poster_crop END,
      performers     = CASE WHEN p_fields ? 'performers'     THEN v_perf ELSE u.performers END,
      music_genre    = CASE WHEN p_fields ? 'music_genre'    THEN nullif(btrim(p_fields ->> 'music_genre'), '') ELSE u.music_genre END,
      photos         = CASE WHEN v_photos THEN coalesce((SELECT array_agg(x ORDER BY o) FROM jsonb_array_elements_text(p_fields -> 'photos') WITH ORDINALITY a(x, o)), '{}'::text[]) ELSE u.photos END,
      private_object_ids = CASE WHEN v_photos THEN '{}'::uuid[] ELSE u.private_object_ids END,
      private_object_etags = CASE WHEN v_photos THEN '{}'::text[] ELSE u.private_object_etags END,
      fixed_other    = CASE WHEN p_fields ? 'fixed_other'    THEN coalesce((p_fields ->> 'fixed_other')::boolean, false) ELSE u.fixed_other END,
      last_touched_at = now(), warned_at = NULL
    WHERE u.id = s.id
    RETURNING * INTO s;
  EXCEPTION WHEN invalid_text_representation OR numeric_value_out_of_range OR datetime_field_overflow OR check_violation
                 OR invalid_datetime_format OR foreign_key_violation OR invalid_parameter_value THEN
    RAISE EXCEPTION 'BAD_FIELDS';
  END;
  IF v_photos THEN PERFORM private.validate_submission_photos(s); END IF;
  IF s.state = 'pending' THEN
    -- a Keşfet venue is its place's own name and point as of NOW: copied before the checks so the word filter reads the real name and the version moves
    IF s.place_id IS NOT NULL THEN
      UPDATE public.event_submissions u SET venue_name = left(pl.name, 120), latitude = pl.latitude::numeric, longitude = pl.longitude::numeric
        FROM public.places pl WHERE u.id = s.id AND pl.id = s.place_id AND pl.status = 'active' AND pl.hidden_at IS NULL;
      IF FOUND THEN SELECT * INTO s FROM public.event_submissions WHERE id = s.id; END IF;
    END IF;
    -- a switched-off genre is refused only when THIS save changes the genre (the organiser is choosing it now)
    v_prob := private.submission_problems(s, v_uid, s.owner_place_id, s.music_genre IS DISTINCT FROM v_old_genre);
    IF v_prob IS NOT NULL THEN RAISE EXCEPTION '%', v_prob ->> 'code' USING DETAIL = v_prob::text; END IF;
  END IF;
  RETURN s.id;
END
$f$;

-- ── submit_event: draft / needs_fix -> pending, once. The allowance is charged at the FIRST send of a new event only.
CREATE OR REPLACE FUNCTION public.submit_event(p_id uuid)
 RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public', 'pg_temp'
AS $f$
DECLARE
  v_uid uuid := private.organiser_gate();
  s public.event_submissions%ROWTYPE;
  v_place uuid;
  v_name text;
  v_prob jsonb;
  v_item jsonb;
  v_unfixed text[] := '{}';
  v_oids uuid[] := '{}';
  v_etags text[] := '{}';
  v_oid uuid;
  v_etag text;
  v_pname text; v_plat numeric; v_plng numeric;
  v_path text;
  v_used int; v_lim int; v_brake int; v_today_n int;
  v_first boolean;
BEGIN
  SELECT * INTO s FROM public.event_submissions WHERE id = p_id FOR UPDATE;
  IF NOT FOUND OR NOT private.row_accessible(v_uid, s.owner_place_id, s.author_id) THEN RAISE EXCEPTION 'NOT_FOUND'; END IF;
  IF s.state = 'pending' THEN RETURN jsonb_build_object('ok', true, 'state', 'pending', 'already', true); END IF;
  IF s.state NOT IN ('draft', 'needs_fix') THEN RAISE EXCEPTION 'NOT_EDITABLE'; END IF;
  -- lock order: the submission (above), the account, the place
  PERFORM 1 FROM public.profiles p WHERE p.id = v_uid FOR UPDATE;
  v_place := s.owner_place_id;
  IF s.kind = 'new' AND v_place IS NULL AND s.place_id IS NOT NULL AND private.is_place_member(v_uid, s.place_id) THEN v_place := s.place_id; END IF;
  IF v_place IS NOT NULL THEN PERFORM 1 FROM public.places pl WHERE pl.id = v_place FOR UPDATE; END IF;

  -- a Keşfet venue is its place's own name and point as of this send (the admin publishes exactly this copy); copied BEFORE the checks so the
  -- word filter reads the real name. A place that is not active and visible is left alone: the venue check below names it.
  IF s.place_id IS NOT NULL THEN
    SELECT left(pl.name, 120), pl.latitude::numeric, pl.longitude::numeric INTO v_pname, v_plat, v_plng
      FROM public.places pl WHERE pl.id = s.place_id AND pl.status = 'active' AND pl.hidden_at IS NULL;
    IF FOUND THEN s.venue_name := v_pname; s.latitude := v_plat; s.longitude := v_plng; END IF;
  END IF;

  v_name := private.submission_organiser_name(s, v_uid, v_place);
  v_prob := private.submission_problems(s, v_uid, v_place, true);
  IF v_prob IS NOT NULL THEN RETURN v_prob; END IF;

  -- photos: well formed, each private file exists, and its storage id AND eTag are recorded (approve needs the SAME file at the public path)
  PERFORM private.validate_submission_photos(s);
  FOREACH v_path IN ARRAY s.photos LOOP
    IF private.photo_is_kept(v_path) THEN CONTINUE; END IF;
    SELECT o.id, o.metadata ->> 'eTag' INTO v_oid, v_etag FROM storage.objects o WHERE o.bucket_id = 'event-submissions' AND o.name = v_path;
    IF NOT FOUND THEN RETURN jsonb_build_object('ok', false, 'code', 'PHOTO_MISSING'); END IF;
    -- a multipart eTag ('-') would not survive the admin's move: refuse it now rather than at approve
    IF v_etag IS NULL OR v_etag = '' OR position('-' IN v_etag) > 0 THEN RETURN jsonb_build_object('ok', false, 'code', 'PHOTO_UNREADABLE'); END IF;
    v_oids := v_oids || v_oid;
    v_etags := v_etags || v_etag;
  END LOOP;

  -- a fix request: every item must be fixed (a changed value; "other" by its tick). Change-back = not fixed.
  IF jsonb_array_length(s.fix_items) > 0 THEN
    FOR v_item IN SELECT x FROM jsonb_array_elements(s.fix_items) x LOOP
      IF v_item ->> 'field' = 'other' THEN
        IF NOT s.fixed_other THEN v_unfixed := v_unfixed || 'other'::text; END IF;
      ELSIF private.event_field_hash(s, v_item ->> 'field') IS NOT DISTINCT FROM (v_item ->> 'before_hash') THEN
        v_unfixed := v_unfixed || (v_item ->> 'field');
      END IF;
    END LOOP;
    IF cardinality(v_unfixed) > 0 THEN
      RETURN jsonb_build_object('ok', false, 'code', 'FIX_INCOMPLETE', 'unfixed', to_jsonb(v_unfixed));
    END IF;
  END IF;

  v_first := s.kind = 'new' AND s.first_submitted_at IS NULL;
  IF v_first THEN
    SELECT st.daily_brake INTO v_brake FROM public.event_admin_settings st WHERE st.id;
    SELECT count(*)::int INTO v_today_n FROM public.event_submissions e
     WHERE e.kind = 'new' AND e.first_submitted_by = v_uid AND e.first_submitted_at IS NOT NULL
       AND (e.first_submitted_at AT TIME ZONE 'Asia/Famagusta')::date = (now() AT TIME ZONE 'Asia/Famagusta')::date;
    IF v_today_n >= v_brake THEN RETURN jsonb_build_object('ok', false, 'code', 'DAILY_BRAKE'); END IF;
    SELECT a.used, a.lim INTO v_used, v_lim FROM private.event_allowance(v_uid, v_place) a;
    IF v_lim IS NOT NULL AND v_used >= v_lim THEN
      RETURN jsonb_build_object('ok', false, 'code', 'LIMIT_REACHED', 'used', v_used, 'limit', v_lim);
    END IF;
  END IF;

  UPDATE public.event_submissions u
     SET state = 'pending', submitted_at = now(), last_touched_at = now(), warned_at = NULL,
         owner_place_id = CASE WHEN v_first THEN v_place ELSE u.owner_place_id END,
         first_submitted_at = CASE WHEN v_first THEN now() ELSE u.first_submitted_at END,
         first_submitted_by = CASE WHEN v_first THEN v_uid ELSE u.first_submitted_by END,
         organizer_name = v_name, private_object_ids = v_oids, private_object_etags = v_etags,
         venue_name = s.venue_name, latitude = s.latitude, longitude = s.longitude,
         prev_fix_items = CASE WHEN jsonb_array_length(u.fix_items) > 0 THEN u.fix_items ELSE u.prev_fix_items END,
         fix_items = '[]'::jsonb, fixed_other = false, urgent_alerted_at = NULL, summarised_at = NULL
   WHERE u.id = s.id;
  IF v_first THEN
    SELECT a.used, a.lim INTO v_used, v_lim FROM private.event_allowance(v_uid, v_place) a;
  END IF;
  RETURN jsonb_build_object('ok', true, 'state', 'pending', 'used', v_used, 'limit', v_lim);
END
$f$;

-- ── start_event_edit: an edit of a LIVE event is a separate submission; the live version stays live until it is approved. Refused for an
-- event whose listing time is over (moving an old event to a new date would give it a free slot). The event row is locked, so two taps at
-- once get the same edit instead of a unique-index error.
CREATE OR REPLACE FUNCTION public.start_event_edit(p_event_id uuid)
 RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public', 'pg_temp'
AS $f$
DECLARE v_uid uuid := private.organiser_gate(); e public.events%ROWTYPE; v_id uuid;
BEGIN
  SELECT * INTO e FROM public.events WHERE id = p_event_id FOR UPDATE;
  IF NOT FOUND OR e.source IS DISTINCT FROM 'organizer' OR NOT private.row_accessible(v_uid, e.owner_place_id, e.organizer_id) THEN RAISE EXCEPTION 'NOT_FOUND'; END IF;
  IF e.status IS DISTINCT FROM 'approved' OR e.hidden_at IS NOT NULL OR now() >= public.event_listed_until(e) THEN RAISE EXCEPTION 'NOT_EDITABLE'; END IF;
  SELECT s.id INTO v_id FROM public.event_submissions s WHERE s.event_id = e.id AND s.kind = 'edit' AND s.state IN ('draft', 'pending', 'needs_fix');
  IF FOUND THEN RETURN v_id; END IF;
  PERFORM private.assert_draft_room(v_uid);
  INSERT INTO public.event_submissions (author_id, kind, state, event_id, owner_place_id, title, description, category, start_date, end_date, place_id,
                                        venue_name, latitude, longitude, venue_hint, is_free, price_amount, price_currency, ticket_url,
                                        organizer_name, poster_crop, performers, music_genre, photos)
  VALUES (v_uid, 'edit', 'draft', e.id, e.owner_place_id, e.title, e.description, e.category, e.start_date, e.end_date, e.place_id,
          left(e.location, 120), e.latitude, e.longitude, e.venue_hint, e.is_free, e.price_amount, e.price_currency, e.ticket_url,
          e.organizer_name, e.poster_crop, e.performers, e.music_genre,
          coalesce((SELECT array_agg(x ORDER BY o) FROM unnest(e.images) WITH ORDINALITY u(x, o) WHERE private.photo_is_kept(x)), '{}'::text[]))
  RETURNING id INTO v_id;
  RETURN v_id;
END
$f$;

-- ── cancel_my_event: the organiser cancels a live event (still allowed while banned, and while write_mode is 'off': the emergency stop blocks
-- adding and editing, never cancelling), not one that has already ended. Status 'cancelled' is
-- what send-event-reminders already reacts to, so NO cancel notice is queued here (the BEFORE DELETE trigger queues them for a delete only).
-- The people going keep their event_going rows (nothing is deleted here), which is what the push reads. Cancelling does delete the event's
-- OPEN edit submissions (draft, pending, needs_fix) in the last statement below: a cancelled event keeps no edit waiting for review.
CREATE OR REPLACE FUNCTION public.cancel_my_event(p_event_id uuid)
 RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public', 'pg_temp'
AS $f$
DECLARE v_uid uuid := private.organiser_gate(true, true); e public.events%ROWTYPE;
BEGIN
  SELECT * INTO e FROM public.events WHERE id = p_event_id FOR UPDATE;
  IF NOT FOUND OR e.source IS DISTINCT FROM 'organizer' OR NOT private.row_accessible(v_uid, e.owner_place_id, e.organizer_id) THEN RAISE EXCEPTION 'NOT_FOUND'; END IF;
  IF e.status IS DISTINCT FROM 'approved' OR now() >= public.event_listed_until(e) THEN RAISE EXCEPTION 'NOT_EDITABLE'; END IF;
  UPDATE public.events SET status = 'cancelled' WHERE id = e.id;
  IF e.hidden_at IS NULL THEN
    INSERT INTO public.event_photo_moves (event_id, direction, reason) VALUES (e.id, 'to_private', 'cancelled');
  END IF;
  DELETE FROM public.event_submissions WHERE event_id = e.id AND kind = 'edit' AND state IN ('draft', 'pending', 'needs_fix');
END
$f$;

-- ── withdraw_event_submission: pending -> draft (the first send stays counted)
CREATE OR REPLACE FUNCTION public.withdraw_event_submission(p_id uuid)
 RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public', 'pg_temp'
AS $f$
DECLARE v_uid uuid := private.organiser_gate(true); s public.event_submissions%ROWTYPE;
BEGIN
  SELECT * INTO s FROM public.event_submissions WHERE id = p_id FOR UPDATE;
  IF NOT FOUND OR NOT private.row_accessible(v_uid, s.owner_place_id, s.author_id) THEN RAISE EXCEPTION 'NOT_FOUND'; END IF;
  IF s.state IS DISTINCT FROM 'pending' THEN RAISE EXCEPTION 'NOT_EDITABLE'; END IF;
  UPDATE public.event_submissions SET state = 'draft', last_touched_at = now(), warned_at = NULL, urgent_alerted_at = NULL WHERE id = s.id;
END
$f$;

-- ── delete_my_draft: only a draft that never counted (a sent-then-withdrawn one would give the slot back; it expires instead)
CREATE OR REPLACE FUNCTION public.delete_my_draft(p_id uuid)
 RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public', 'pg_temp'
AS $f$
DECLARE v_uid uuid := private.organiser_gate(true); s public.event_submissions%ROWTYPE;
BEGIN
  SELECT * INTO s FROM public.event_submissions WHERE id = p_id FOR UPDATE;
  IF NOT FOUND OR NOT private.row_accessible(v_uid, s.owner_place_id, s.author_id) THEN RAISE EXCEPTION 'NOT_FOUND'; END IF;
  IF s.state NOT IN ('draft', 'needs_fix') THEN RAISE EXCEPTION 'NOT_EDITABLE'; END IF;
  IF s.kind = 'new' AND s.first_submitted_at IS NOT NULL THEN RAISE EXCEPTION 'COUNTS_ALREADY'; END IF;
  DELETE FROM public.event_submissions WHERE id = s.id;
END
$f$;

-- ── copy_event: a new draft with everything except the date. SQL cannot copy files: the photos of the source are returned for the client.
-- A switched-off genre is not carried over (music_genre stays empty in the copy: a removed genre is not used for new events).
CREATE OR REPLACE FUNCTION public.copy_event(p_source uuid)
 RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public', 'pg_temp'
AS $f$
DECLARE
  v_uid uuid := private.organiser_gate();
  s public.event_submissions%ROWTYPE;
  e public.events%ROWTYPE;
  v_new uuid;
  v_photos jsonb := '[]'::jsonb;
  v_owner uuid;
  v_base text := private.event_images_base();
BEGIN
  PERFORM private.assert_draft_room(v_uid);
  SELECT * INTO s FROM public.event_submissions WHERE id = p_source AND kind = 'new';
  IF FOUND AND private.row_accessible(v_uid, s.owner_place_id, s.author_id) THEN
    v_owner := CASE WHEN s.owner_place_id IS NOT NULL AND private.is_place_member(v_uid, s.owner_place_id) THEN s.owner_place_id END;
    INSERT INTO public.event_submissions (author_id, kind, state, copied_from, owner_place_id, title, description, category, place_id, venue_name, latitude, longitude,
                                          venue_hint, is_free, price_amount, price_currency, ticket_url, organizer_name, poster_crop, performers, music_genre)
    VALUES (v_uid, 'new', 'draft', s.id, v_owner, s.title, s.description, s.category, s.place_id, s.venue_name, s.latitude, s.longitude,
            s.venue_hint, s.is_free, s.price_amount, s.price_currency, s.ticket_url, s.organizer_name, s.poster_crop, s.performers,
            (SELECT g.key FROM public.event_music_genres g WHERE g.key = s.music_genre AND g.is_active))
    RETURNING id INTO v_new;
    IF s.event_id IS NOT NULL THEN
      SELECT * INTO e FROM public.events WHERE id = s.event_id;
      IF FOUND THEN
        SELECT coalesce(jsonb_agg(jsonb_build_object('bucket', 'event-images', 'path', substr(u, char_length(v_base) + 1)) ORDER BY o), '[]'::jsonb) INTO v_photos
          FROM unnest(coalesce(e.images, '{}'::text[])) WITH ORDINALITY x(u, o) WHERE u LIKE v_base || '%';
      END IF;
    END IF;
    IF jsonb_array_length(v_photos) = 0 THEN
      SELECT coalesce(jsonb_agg(CASE WHEN private.photo_is_kept(p) THEN jsonb_build_object('bucket', 'event-images', 'path', substr(p, char_length(v_base) + 1))
                                     ELSE jsonb_build_object('bucket', 'event-submissions', 'path', p) END ORDER BY o), '[]'::jsonb) INTO v_photos
        FROM unnest(s.photos) WITH ORDINALITY u(p, o);
    END IF;
    RETURN jsonb_build_object('submission_id', v_new, 'source_photos', v_photos);
  END IF;
  SELECT * INTO e FROM public.events WHERE id = p_source AND source = 'organizer';
  IF NOT FOUND OR NOT private.row_accessible(v_uid, e.owner_place_id, e.organizer_id) THEN RAISE EXCEPTION 'NOT_FOUND'; END IF;
  v_owner := CASE WHEN e.owner_place_id IS NOT NULL AND private.is_place_member(v_uid, e.owner_place_id) THEN e.owner_place_id END;
  INSERT INTO public.event_submissions (author_id, kind, state, copied_from, owner_place_id, title, description, category, place_id, venue_name, latitude, longitude,
                                        venue_hint, is_free, price_amount, price_currency, ticket_url, organizer_name, poster_crop, performers, music_genre)
  VALUES (v_uid, 'new', 'draft', e.id, v_owner, e.title, e.description, e.category, e.place_id, left(e.location, 120), e.latitude, e.longitude,
          e.venue_hint, e.is_free, e.price_amount, e.price_currency, e.ticket_url, e.organizer_name, e.poster_crop, e.performers,
          (SELECT g.key FROM public.event_music_genres g WHERE g.key = e.music_genre AND g.is_active))
  RETURNING id INTO v_new;
  SELECT coalesce(jsonb_agg(jsonb_build_object('bucket', 'event-images', 'path', substr(u, char_length(v_base) + 1)) ORDER BY o), '[]'::jsonb) INTO v_photos
    FROM unnest(coalesce(e.images, '{}'::text[])) WITH ORDINALITY x(u, o) WHERE u LIKE v_base || '%';
  RETURN jsonb_build_object('submission_id', v_new, 'source_photos', v_photos);
END
$f$;

-- ── my_event_submissions: the caller's own open submissions and live / past events (a place's, for its CURRENT member)
CREATE OR REPLACE FUNCTION public.my_event_submissions()
 RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO 'public', 'pg_temp'
AS $f$
DECLARE v_uid uuid := auth.uid(); v_out jsonb;
BEGIN
  IF v_uid IS NULL OR public.is_anonymous_session() THEN RETURN '[]'::jsonb; END IF;
  SELECT coalesce(jsonb_agg(x.j ORDER BY x.sort_at DESC, x.id), '[]'::jsonb) INTO v_out FROM (
    SELECT s.id, coalesce(s.start_date, s.created_at) AS sort_at,
           jsonb_build_object('type', 'submission', 'id', s.id, 'kind', s.kind, 'state', s.state, 'event_id', s.event_id, 'title', s.title,
             'description', s.description, 'category', s.category, 'start_date', s.start_date, 'end_date', s.end_date, 'place_id', s.place_id,
             'venue_name', s.venue_name, 'latitude', s.latitude, 'longitude', s.longitude, 'venue_hint', s.venue_hint, 'is_free', s.is_free,
             'price_amount', s.price_amount, 'price_currency', s.price_currency, 'ticket_url', s.ticket_url, 'organizer_name', s.organizer_name,
             'poster_crop', s.poster_crop, 'performers', to_jsonb(s.performers), 'music_genre', s.music_genre, 'photos', to_jsonb(s.photos), 'version', s.version,
             'owner_place_id', s.owner_place_id, 'fix_items', s.fix_items, 'last_touched_at', s.last_touched_at, 'first_submitted_at', s.first_submitted_at,
             'copied_from', s.copied_from, 'admin_note', (SELECT l.detail ->> 'note' FROM public.event_review_log l WHERE l.submission_id = s.id AND l.action IN ('fix', 'remove') ORDER BY l.id DESC LIMIT 1)) AS j
      FROM public.event_submissions s
     WHERE private.row_accessible(v_uid, s.owner_place_id, s.author_id) AND s.state IN ('draft', 'pending', 'needs_fix', 'removed')
       -- a live event the admin removed shows once, as the event row below (its 'new' submission is the same thing)
       AND NOT (s.state = 'removed' AND s.kind = 'new' AND s.event_id IS NOT NULL)
    UNION ALL
    SELECT e.id, e.start_date,
           jsonb_build_object('type', 'event', 'id', e.id,
             'status', CASE WHEN e.removed_by_admin THEN 'removed' WHEN e.status = 'cancelled' THEN 'cancelled' WHEN e.hidden_at IS NOT NULL THEN 'hidden'
                            WHEN now() >= public.event_listed_until(e) THEN 'past' ELSE 'live' END,
             'title', e.title, 'description', e.description, 'category', e.category, 'start_date', e.start_date, 'end_date', e.end_date, 'place_id', e.place_id,
             'venue_name', e.location, 'latitude', e.latitude, 'longitude', e.longitude, 'venue_hint', e.venue_hint, 'is_free', e.is_free,
             'price_amount', e.price_amount, 'price_currency', e.price_currency, 'ticket_url', e.ticket_url, 'organizer_name', e.organizer_name,
             'poster_crop', e.poster_crop, 'performers', to_jsonb(e.performers), 'music_genre', e.music_genre, 'images', to_jsonb(e.images), 'owner_place_id', e.owner_place_id,
             'going', (SELECT public.event_going_count(e.id)),
             'edit_submission_id', (SELECT s2.id FROM public.event_submissions s2 WHERE s2.event_id = e.id AND s2.kind = 'edit' AND s2.state IN ('draft', 'pending', 'needs_fix')),
             'admin_note', CASE WHEN e.removed_by_admin THEN (SELECT l.detail ->> 'note' FROM public.event_review_log l WHERE l.event_id = e.id AND l.action = 'remove' ORDER BY l.id DESC LIMIT 1) END)
      FROM public.events e
     WHERE e.source = 'organizer' AND e.organizer_id IS NOT NULL AND private.row_accessible(v_uid, e.owner_place_id, e.organizer_id)
  ) x;
  RETURN v_out;
END
$f$;

-- ── my_places: the places the caller runs, with this month's allowance
CREATE OR REPLACE FUNCTION public.my_places()
 RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO 'public', 'pg_temp'
AS $f$
DECLARE v_uid uuid := auth.uid();
BEGIN
  IF v_uid IS NULL OR public.is_anonymous_session() THEN RETURN '[]'::jsonb; END IF;
  RETURN coalesce((SELECT jsonb_agg(jsonb_build_object('place_id', m.place_id, 'name', p.name,
            'left', CASE WHEN a.lim IS NULL THEN NULL ELSE greatest(a.lim - a.used, 0) END, 'limit', a.lim, 'used', a.used) ORDER BY p.name)
       FROM public.place_members m JOIN public.places p ON p.id = m.place_id
       CROSS JOIN LATERAL private.event_allowance(v_uid, m.place_id) a
      WHERE m.user_id = v_uid), '[]'::jsonb);
END
$f$;

-- ── Linking a place ───────────────────────────────────────────────────────────────────────────────
-- A place moves to a new member: its events (organizer_id NULL after an unlink included) and its open submissions follow. (Unlinking leaves them with the
-- place: the row-access rule then lets nobody reach them until a new member is linked.)
CREATE OR REPLACE FUNCTION private.reassign_place_rows(p_place uuid, p_user uuid)
 RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path TO ''
AS $f$
BEGIN
  UPDATE public.events SET organizer_id = p_user WHERE owner_place_id = p_place AND organizer_id IS DISTINCT FROM p_user;
  UPDATE public.event_submissions SET author_id = p_user WHERE owner_place_id = p_place AND author_id IS DISTINCT FROM p_user AND state <> 'approved';
END
$f$;

-- A refusal that must be COUNTED returns a typed result (a raise would roll the attempt row back). Wrong, used and expired answer the
-- same ('invalid'). Five wrong attempts in the last hour refuse the sixth even with the right code (it is not even looked at). The
-- hash is sha256 of the upper-cased code with everything but letters and digits removed, hex. One lock per account, so parallel
-- guesses cannot pass the limit.
CREATE OR REPLACE FUNCTION public.redeem_place_link_code(p_code text)
 RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public', 'pg_temp'
AS $f$
DECLARE v_uid uuid := private.organiser_gate(); v_norm text; v_c public.place_link_codes%ROWTYPE; v_n int; v_name text;
BEGIN
  PERFORM pg_advisory_xact_lock(hashtextextended('placelink:' || v_uid::text, 0));
  DELETE FROM public.place_link_attempts a WHERE a.user_id = v_uid AND a.at <= now() - interval '1 hour';
  SELECT count(*) INTO v_n FROM public.place_link_attempts a WHERE a.user_id = v_uid AND a.at > now() - interval '1 hour';
  IF v_n >= 5 THEN RETURN jsonb_build_object('ok', false, 'reason', 'too_many'); END IF;
  v_norm := upper(regexp_replace(coalesce(p_code, ''), '[^A-Za-z0-9]', '', 'g'));
  IF char_length(v_norm) >= 10 THEN
    SELECT * INTO v_c FROM public.place_link_codes c
     WHERE c.code_hash = private.code_hash(v_norm) AND c.used_at IS NULL AND c.revoked_at IS NULL AND c.expires_at > now() FOR UPDATE;
  END IF;
  IF v_c.id IS NULL THEN
    INSERT INTO public.place_link_attempts (user_id) VALUES (v_uid);
    RETURN jsonb_build_object('ok', false, 'reason', 'invalid');
  END IF;
  PERFORM 1 FROM public.places pl WHERE pl.id = v_c.place_id FOR UPDATE;
  IF EXISTS (SELECT 1 FROM public.place_members m WHERE m.place_id = v_c.place_id) THEN
    INSERT INTO public.place_link_attempts (user_id) VALUES (v_uid);
    RETURN jsonb_build_object('ok', false, 'reason', 'invalid');
  END IF;
  UPDATE public.place_link_codes SET used_at = now(), used_by = v_uid WHERE id = v_c.id;
  INSERT INTO public.place_members (place_id, user_id, linked_via, linked_by) VALUES (v_c.place_id, v_uid, 'code', v_uid);
  PERFORM private.reassign_place_rows(v_c.place_id, v_uid);
  SELECT pl.name INTO v_name FROM public.places pl WHERE pl.id = v_c.place_id;
  RETURN jsonb_build_object('ok', true, 'place_id', v_c.place_id, 'name', v_name);
END
$f$;

-- WhatsApp proof: a short code the person sends from the place's own number; the admin approves in the admin screen. No phone, no message is stored.
CREATE OR REPLACE FUNCTION public.request_place_link(p_place_id uuid)
 RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public', 'pg_temp'
AS $f$
DECLARE v_uid uuid := private.organiser_gate(); v_code text; v_i int := 0;
BEGIN
  PERFORM pg_advisory_xact_lock(hashtextextended('placelink:' || v_uid::text, 0));
  IF NOT EXISTS (SELECT 1 FROM public.places pl WHERE pl.id = p_place_id AND pl.status = 'active')
     OR EXISTS (SELECT 1 FROM public.place_members m WHERE m.place_id = p_place_id) THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'unavailable');
  END IF;
  SELECT r.short_code INTO v_code FROM public.place_link_requests r WHERE r.user_id = v_uid AND r.place_id = p_place_id AND r.status = 'open';
  IF FOUND THEN RETURN jsonb_build_object('ok', true, 'code', v_code); END IF;
  IF (SELECT count(*) FROM public.place_link_requests r WHERE r.user_id = v_uid AND r.status = 'open') >= 5 THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'too_many_open');
  END IF;
  LOOP
    v_code := private.random_code(8);
    BEGIN
      INSERT INTO public.place_link_requests (user_id, place_id, short_code) VALUES (v_uid, p_place_id, v_code);
      EXIT;
    EXCEPTION WHEN unique_violation THEN
      v_i := v_i + 1;
      IF v_i > 5 THEN RAISE; END IF;
    END;
  END LOOP;
  RETURN jsonb_build_object('ok', true, 'code', v_code);
END
$f$;

-- Unlinking = immediate loss of access, the events stay with the PLACE: their account link is cut (events.organizer_id NULL) so that deleting the
-- ex-member's account later neither removes the place's live events nor queues cancel notices. A new link gives them to the new member (reassign_place_rows).
-- Drafts and sent items (event_submissions) keep their author: those of an ex-member who deletes the account go with it. Deleting the PLACE itself
-- (owner_place_id goes NULL) after this would leave an event nobody owns but an admin: accepted. Only a person who WAS the member releases anything.
CREATE OR REPLACE FUNCTION private.release_place_events(p_place uuid)
 RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path TO ''
AS $f$
BEGIN
  UPDATE public.events SET organizer_id = NULL WHERE owner_place_id = p_place AND organizer_id IS NOT NULL;
END
$f$;

CREATE OR REPLACE FUNCTION public.unlink_my_place(p_place_id uuid)
 RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public', 'pg_temp'
AS $f$
DECLARE v_uid uuid := private.organiser_gate(true);
BEGIN
  PERFORM 1 FROM public.places pl WHERE pl.id = p_place_id FOR UPDATE;
  DELETE FROM public.place_members WHERE place_id = p_place_id AND user_id = v_uid;
  IF FOUND THEN PERFORM private.release_place_events(p_place_id); END IF;
END
$f$;

-- ── Profile stamps, by RPC only ───────────────────────────────────────────────────────────────────
CREATE OR REPLACE FUNCTION public.set_organizer_name(p_name text)
 RETURNS text LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public', 'pg_temp'
AS $f$
DECLARE v_uid uuid := private.organiser_gate(); v_name text := btrim(coalesce(p_name, ''));
BEGIN
  IF char_length(v_name) NOT BETWEEN 2 AND 60 THEN RAISE EXCEPTION 'BAD_FIELDS'; END IF;
  IF public.contains_blocked_term(v_name) THEN RAISE EXCEPTION 'BLOCKED'; END IF;
  UPDATE public.profiles SET organizer_display_name = v_name WHERE id = v_uid;
  RETURN v_name;
END
$f$;

-- Guests and anyone WITH a date of birth are refused: the one-time confirm is for accounts that have none.
CREATE OR REPLACE FUNCTION public.confirm_nightlife_age()
 RETURNS timestamptz LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public', 'pg_temp'
AS $f$
DECLARE v_uid uuid := auth.uid(); v_at timestamptz;
BEGIN
  IF v_uid IS NULL OR public.is_anonymous_session() THEN RAISE EXCEPTION 'AUTH_REQUIRED'; END IF;
  IF EXISTS (SELECT 1 FROM public.profiles p WHERE p.id = v_uid AND p.date_of_birth IS NOT NULL) THEN RAISE EXCEPTION 'HAS_DOB'; END IF;
  UPDATE public.profiles SET nightlife_confirmed_at = coalesce(nightlife_confirmed_at, now()) WHERE id = v_uid RETURNING nightlife_confirmed_at INTO v_at;
  RETURN v_at;
END
$f$;

CREATE OR REPLACE FUNCTION public.accept_organiser_terms(p_version text)
 RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public', 'pg_temp'
AS $f$
DECLARE v_uid uuid := private.organiser_gate();
BEGIN
  IF p_version IS NULL OR p_version !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$' THEN RAISE EXCEPTION 'BAD_FIELDS'; END IF;
  UPDATE public.profiles SET organiser_terms_at = now(), organiser_terms_version = p_version WHERE id = v_uid;
END
$f$;

-- ── The share page's question: ok | adult_only | gone. Callable by anyone; answers about one event and the caller.
CREATE OR REPLACE FUNCTION public.event_link_status(p_event_id uuid)
 RETURNS text LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO 'public', 'pg_temp'
AS $f$
DECLARE e public.events%ROWTYPE;
BEGIN
  SELECT * INTO e FROM public.events WHERE id = p_event_id;
  IF NOT FOUND OR e.status NOT IN ('approved', 'cancelled') OR e.hidden_at IS NOT NULL
     OR (e.is_test AND NOT private.is_event_tester(auth.uid())) THEN
    RETURN 'gone';
  END IF;
  IF e.is_nightlife AND NOT private.can_see_nightlife(auth.uid()) THEN RETURN 'adult_only'; END IF;
  RETURN 'ok';
END
$f$;

-- ─── 18. Admin RPCs (admin_gate: a real admin session, never a guest; typed errors; a history row) ─────
-- The three that decide about a submission RETURN the person to tell as author_id and a kind, so the admin client sends the push with its existing
-- notifyUser pattern (utils/adminNotify.js): this file writes no organiser notification. For a place-owned row that person is the place's CURRENT
-- member (never an ex-member); author_id NULL = nobody to tell (the place has no member now): the admin client sends no push.

CREATE OR REPLACE FUNCTION private.log_event_review(p_event uuid, p_sub uuid, p_actor uuid, p_action text, p_detail jsonb)
 RETURNS void LANGUAGE sql SECURITY DEFINER SET search_path TO ''
AS $f$ INSERT INTO public.event_review_log (event_id, submission_id, actor, action, detail) VALUES (p_event, p_sub, p_actor, p_action, coalesce(p_detail, '{}'::jsonb)) $f$;

-- approve: the photos must already be at the public path (the admin client moved them), as the SAME files that were uploaded (the recorded
-- object id AND eTag: PHOTO_CHANGED when the id is the same but the content is not), in the organiser's order. p_version is the version the admin looked at (admin_event_review_queue): a changed submission is refused, so nothing
-- unreviewed goes live. The eTag proves published = SENT, not = what the admin saw: the admin screen compares the eTag of the bytes it displayed with private_object_etags (review queue) before approving, and moves the files back out of event-images when this refuses.
-- unreviewed goes live. The field / blocked-word / Tarif / start checks run again here (a start that has passed meanwhile included).
CREATE OR REPLACE FUNCTION public.approve_event_submission(p_id uuid, p_version integer)
 RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public', 'pg_temp'
AS $f$
DECLARE
  v_admin uuid := private.admin_gate();
  s public.event_submissions%ROWTYPE;
  v_images text[] := '{}';
  v_item text;
  v_pub text;
  v_k int := 0;
  v_mode text;
  v_oid uuid; v_etag text;
  v_event uuid;
  v_prob jsonb;
  v_who uuid;
BEGIN
  IF (SELECT st.approvals_open FROM public.event_admin_settings st WHERE st.id) IS NOT TRUE THEN RAISE EXCEPTION 'APPROVALS_LOCKED'; END IF;
  SELECT * INTO s FROM public.event_submissions WHERE id = p_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'NOT_FOUND'; END IF;
  IF s.state IS DISTINCT FROM 'pending' THEN RAISE EXCEPTION 'NOT_PENDING'; END IF;
  IF p_version IS DISTINCT FROM s.version THEN RAISE EXCEPTION 'CHANGED_SINCE_REVIEW'; END IF;
  -- the place row is locked before its member is read (unlink locks it first too), so an unlink cannot slip between the read and the insert
  IF s.owner_place_id IS NOT NULL THEN PERFORM 1 FROM public.places pl WHERE pl.id = s.owner_place_id FOR UPDATE; END IF;
  v_who := private.notice_recipient(s.owner_place_id, s.author_id);
  PERFORM private.validate_submission_photos(s);
  v_prob := private.submission_problems(s, s.author_id, s.owner_place_id, false);
  IF v_prob IS NOT NULL THEN RAISE EXCEPTION '%', v_prob ->> 'code' USING DETAIL = v_prob::text; END IF;
  FOREACH v_item IN ARRAY s.photos LOOP
    IF private.photo_is_kept(v_item) THEN
      v_images := v_images || v_item;
    ELSE
      v_k := v_k + 1;
      v_pub := 'organiser/' || s.id::text || '/' || regexp_replace(v_item, '^.*/', '');
      SELECT o.id, o.metadata ->> 'eTag' INTO v_oid, v_etag FROM storage.objects o WHERE o.bucket_id = 'event-images' AND o.name = v_pub;
      IF v_oid IS DISTINCT FROM s.private_object_ids[v_k]
         OR EXISTS (SELECT 1 FROM storage.objects o WHERE o.bucket_id = 'event-submissions' AND o.name = v_item) THEN
        RAISE EXCEPTION 'PUBLISH_PHOTOS_FIRST';
      END IF;
      -- the same object id with other content: a file swapped after the review (a move keeps the eTag, never storage.objects.version)
      IF v_etag IS NULL OR v_etag = '' OR v_etag IS DISTINCT FROM s.private_object_etags[v_k] THEN RAISE EXCEPTION 'PHOTO_CHANGED'; END IF;
      v_images := v_images || (private.event_images_base() || v_pub);
    END IF;
  END LOOP;
  IF v_k IS DISTINCT FROM coalesce(cardinality(s.private_object_ids), 0) THEN RAISE EXCEPTION 'PUBLISH_PHOTOS_FIRST'; END IF;
  SELECT st.write_mode INTO v_mode FROM public.event_admin_settings st WHERE st.id;
  IF s.kind = 'new' THEN
    INSERT INTO public.events (organizer_id, organizer_name, title, description, images, start_date, end_date, location, latitude, longitude, category,
                               status, source, place_id, owner_place_id, is_free, price_amount, price_currency, venue_hint, poster_crop, ticket_url, is_test,
                               performers, music_genre, first_approved_at)
    VALUES (v_who, s.organizer_name, s.title, s.description, v_images, s.start_date, s.end_date, s.venue_name, s.latitude, s.longitude, s.category,
            'approved', 'organizer', s.place_id, s.owner_place_id, s.is_free, s.price_amount, s.price_currency, s.venue_hint, s.poster_crop, s.ticket_url,
            v_mode IS DISTINCT FROM 'all', s.performers, s.music_genre, now())
    RETURNING id INTO v_event;
  ELSE
    v_event := s.event_id;
    UPDATE public.events SET organizer_name = s.organizer_name, title = s.title, description = s.description, images = v_images, start_date = s.start_date,
           end_date = s.end_date, location = s.venue_name, latitude = s.latitude, longitude = s.longitude, category = s.category, place_id = s.place_id, is_free = s.is_free,
           price_amount = s.price_amount, price_currency = s.price_currency, venue_hint = s.venue_hint, poster_crop = s.poster_crop, ticket_url = s.ticket_url,
           performers = s.performers, music_genre = s.music_genre
     WHERE id = s.event_id AND status = 'approved' AND source = 'organizer' AND hidden_at IS NULL;
    IF NOT FOUND THEN RAISE EXCEPTION 'NOT_EDITABLE'; END IF;
  END IF;
  UPDATE public.event_submissions SET state = 'approved', event_id = v_event, reviewed_at = now(), last_touched_at = now() WHERE id = s.id;
  PERFORM private.log_event_review(v_event, s.id, v_admin, 'approve', jsonb_build_object('kind', s.kind));
  RETURN jsonb_build_object('author_id', v_who, 'kind', 'approved', 'event_id', v_event, 'title', s.title);
END
$f$;

-- request a fix: one or several items {field, reason_key, note}; each stores a hash of the current value so a change-back is not a fix.
-- p_version: the version the admin looked at; a changed submission is refused.
CREATE OR REPLACE FUNCTION public.request_event_fix(p_id uuid, p_items jsonb, p_version integer)
 RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public', 'pg_temp'
AS $f$
DECLARE
  v_admin uuid := private.admin_gate();
  s public.event_submissions%ROWTYPE;
  v_item jsonb; v_out jsonb := '[]'::jsonb; v_field text;
BEGIN
  IF p_items IS NULL OR jsonb_typeof(p_items) <> 'array' OR jsonb_array_length(p_items) NOT BETWEEN 1 AND 8 THEN RAISE EXCEPTION 'BAD_ITEMS'; END IF;
  SELECT * INTO s FROM public.event_submissions WHERE id = p_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'NOT_FOUND'; END IF;
  IF s.state IS DISTINCT FROM 'pending' THEN RAISE EXCEPTION 'NOT_PENDING'; END IF;
  IF p_version IS DISTINCT FROM s.version THEN RAISE EXCEPTION 'CHANGED_SINCE_REVIEW'; END IF;
  FOR v_item IN SELECT x FROM jsonb_array_elements(p_items) x LOOP
    v_field := v_item ->> 'field';
    IF v_field IS NULL OR v_field NOT IN ('title', 'description', 'category', 'start', 'venue', 'hint', 'price', 'ticket', 'organiser', 'poster', 'photos', 'performers', 'genre', 'other')
       OR coalesce(v_item ->> 'reason_key', '') !~ '^[a-z_]{2,40}$' OR char_length(coalesce(v_item ->> 'note', '')) > 300 THEN
      RAISE EXCEPTION 'BAD_ITEMS';
    END IF;
    v_out := v_out || jsonb_build_array(jsonb_build_object('field', v_field, 'reason_key', v_item ->> 'reason_key', 'note', nullif(v_item ->> 'note', ''),
                                                           'before_hash', private.event_field_hash(s, v_field)));
  END LOOP;
  UPDATE public.event_submissions SET state = 'needs_fix', fix_items = v_out, fixed_other = false, reviewed_at = now(), last_touched_at = now(),
         warned_at = NULL, urgent_alerted_at = NULL WHERE id = s.id;
  PERFORM private.log_event_review(s.event_id, s.id, v_admin, 'fix',
            jsonb_build_object('fields', (SELECT jsonb_agg(i ->> 'field') FROM jsonb_array_elements(v_out) i),
                               'reasons', (SELECT jsonb_agg(i ->> 'reason_key') FROM jsonb_array_elements(v_out) i),
                               'note', (SELECT i ->> 'note' FROM jsonb_array_elements(v_out) i WHERE i ->> 'note' IS NOT NULL LIMIT 1)));
  RETURN jsonb_build_object('author_id', private.notice_recipient(s.owner_place_id, s.author_id), 'kind', 'fix', 'n', jsonb_array_length(v_out), 'title', s.title);
END
$f$;

-- remove: a live organiser event (cancelled + removed_by_admin: send-event-reminders already reacts to the status) or a submission.
-- p_version is required for a submission (the version the admin looked at); a live event has no version.
CREATE OR REPLACE FUNCTION public.remove_event(p_id uuid, p_reason text, p_note text DEFAULT NULL, p_version integer DEFAULT NULL)
 RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public', 'pg_temp'
AS $f$
DECLARE
  v_admin uuid := private.admin_gate();
  e public.events%ROWTYPE; s public.event_submissions%ROWTYPE;
BEGIN
  IF p_reason IS NULL OR p_reason !~ '^[a-z_]{2,40}$' OR char_length(coalesce(p_note, '')) > 300 THEN RAISE EXCEPTION 'BAD_ITEMS'; END IF;
  SELECT * INTO e FROM public.events WHERE id = p_id AND source = 'organizer' FOR UPDATE;
  IF FOUND THEN
    IF e.removed_by_admin THEN RAISE EXCEPTION 'NOT_EDITABLE'; END IF;
    UPDATE public.events SET status = 'cancelled', removed_by_admin = true WHERE id = e.id;
    UPDATE public.event_submissions SET state = 'removed', reviewed_at = now() WHERE event_id = e.id AND kind = 'new';
    DELETE FROM public.event_submissions WHERE event_id = e.id AND kind = 'edit' AND state IN ('draft', 'pending', 'needs_fix');
    UPDATE public.content_reports SET status = 'actioned', resolved_at = now(), resolved_by = v_admin
     WHERE content_type = 'event' AND content_id = e.id AND status = 'pending';
    PERFORM private.log_event_review(e.id, NULL, v_admin, 'remove', jsonb_build_object('reason', p_reason, 'note', nullif(p_note, '')));
    RETURN jsonb_build_object('author_id', e.organizer_id, 'kind', 'removed', 'title', e.title);
  END IF;
  SELECT * INTO s FROM public.event_submissions WHERE id = p_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'NOT_FOUND'; END IF;
  IF s.state NOT IN ('pending', 'needs_fix', 'draft') THEN RAISE EXCEPTION 'NOT_EDITABLE'; END IF;
  IF p_version IS DISTINCT FROM s.version THEN RAISE EXCEPTION 'CHANGED_SINCE_REVIEW'; END IF;
  UPDATE public.event_submissions SET state = 'removed', reviewed_at = now(), last_touched_at = now() WHERE id = s.id;
  PERFORM private.log_event_review(s.event_id, s.id, v_admin, 'remove', jsonb_build_object('reason', p_reason, 'note', nullif(p_note, '')));
  RETURN jsonb_build_object('author_id', private.notice_recipient(s.owner_place_id, s.author_id), 'kind', 'removed', 'title', s.title);
END
$f$;

-- restore an event the reports hid: live again, the report count starts fresh (restored_at), the open reports are resolved
CREATE OR REPLACE FUNCTION public.restore_hidden_event(p_event_id uuid)
 RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public', 'pg_temp'
AS $f$
DECLARE v_admin uuid := private.admin_gate(); e public.events%ROWTYPE;
BEGIN
  SELECT * INTO e FROM public.events WHERE id = p_event_id AND source = 'organizer' FOR UPDATE;
  IF NOT FOUND OR e.hidden_at IS NULL OR e.removed_by_admin OR e.status IS DISTINCT FROM 'approved' THEN RAISE EXCEPTION 'NOT_EDITABLE'; END IF;
  UPDATE public.events SET hidden_at = NULL, hidden_reason = NULL, restored_at = now(), restore_count = restore_count + 1 WHERE id = e.id;
  UPDATE public.content_reports SET status = 'dismissed', resolved_at = now(), resolved_by = v_admin
   WHERE content_type = 'event' AND content_id = e.id AND status = 'pending';
  INSERT INTO public.event_photo_moves (event_id, direction, reason) VALUES (e.id, 'to_public', 'restored');
  PERFORM private.log_event_review(e.id, NULL, v_admin, 'restore', '{}'::jsonb);
END
$f$;

-- the number the admin's Delete confirm shows: people going, the organiser not counted
CREATE OR REPLACE FUNCTION public.admin_event_delete_count(p_event_id uuid)
 RETURNS integer LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO 'public', 'pg_temp'
AS $f$
BEGIN
  PERFORM private.admin_gate();
  RETURN (SELECT count(*)::integer FROM public.event_going g JOIN public.events e ON e.id = g.event_id
           WHERE g.event_id = p_event_id AND g.user_id IS DISTINCT FROM e.organizer_id);
END
$f$;

-- the review queue: oldest first, partner and under-24-hours first; flags the admin screen shows
CREATE OR REPLACE FUNCTION public.admin_event_review_queue()
 RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO 'public', 'pg_temp'
AS $f$
BEGIN
  PERFORM private.admin_gate();
  RETURN coalesce((SELECT jsonb_agg(q.j ORDER BY q.urgent DESC, q.submitted_at) FROM (
    SELECT s.submitted_at,
           (s.start_date < now() + interval '24 hours' OR coalesce(t.is_partner, false)) AS urgent,
           jsonb_build_object('id', s.id, 'kind', s.kind, 'state', s.state, 'event_id', s.event_id, 'author_id', s.author_id, 'title', s.title,
             'description', s.description, 'category', s.category, 'start_date', s.start_date, 'end_date', s.end_date, 'place_id', s.place_id,
             'venue_name', s.venue_name, 'latitude', s.latitude, 'longitude', s.longitude, 'venue_hint', s.venue_hint, 'is_free', s.is_free,
             'place_category', pl.category,
             'price_amount', s.price_amount, 'price_currency', s.price_currency, 'ticket_url', s.ticket_url, 'organizer_name', s.organizer_name,
             'performers', to_jsonb(s.performers), 'music_genre', s.music_genre,
             'photos', to_jsonb(s.photos), 'private_object_etags', to_jsonb(s.private_object_etags), 'version', s.version, 'submitted_at', s.submitted_at,
             'partner', coalesce(t.is_partner, false), 'starts_within_24h', s.start_date < now() + interval '24 hours',
             'banned', coalesce((SELECT p.ugc_banned_until > now() FROM public.profiles p WHERE p.id = s.author_id), false),
             'venue_linked_elsewhere', (s.place_id IS NOT NULL AND EXISTS (SELECT 1 FROM public.place_members m WHERE m.place_id = s.place_id AND m.user_id IS DISTINCT FROM s.author_id)),
             'possible_duplicate', EXISTS (SELECT 1 FROM public.events e WHERE e.source = 'organizer' AND e.status = 'approved' AND e.id IS DISTINCT FROM s.event_id
                                              AND lower(e.title) = lower(s.title) AND e.start_date = s.start_date),
             'live', CASE WHEN s.kind = 'edit' THEN (SELECT jsonb_build_object('title', e.title, 'description', e.description, 'category', e.category,
                         'start_date', e.start_date, 'end_date', e.end_date, 'venue_name', e.location, 'venue_hint', e.venue_hint, 'is_free', e.is_free,
                         'price_amount', e.price_amount, 'price_currency', e.price_currency, 'ticket_url', e.ticket_url, 'images', to_jsonb(e.images),
                         'performers', to_jsonb(e.performers), 'music_genre', e.music_genre)
                         FROM public.events e WHERE e.id = s.event_id) END) AS j
      FROM public.event_submissions s
      LEFT JOIN public.place_event_terms t ON t.place_id = coalesce(s.owner_place_id, s.place_id)
      LEFT JOIN public.places pl ON pl.id = s.place_id
     WHERE s.state = 'pending') q), '[]'::jsonb);
END
$f$;

-- events hidden by reports, for the admin's restore list: the reasons people gave and how many, never who reported (no reporter id, no name,
-- no free text of a reporter). hide_count / restore_count say how often this event went round.
CREATE OR REPLACE FUNCTION public.admin_hidden_events()
 RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO 'public', 'pg_temp'
AS $f$
BEGIN
  PERFORM private.admin_gate();
  RETURN coalesce((SELECT jsonb_agg(q.j ORDER BY q.hidden_at DESC, q.id) FROM (
    SELECT e.id, e.hidden_at,
           jsonb_build_object('event_id', e.id, 'title', e.title, 'start_date', e.start_date, 'hidden_at', e.hidden_at, 'hidden_reason', e.hidden_reason,
             'hide_count', e.hide_count, 'restore_count', e.restore_count, 'organizer_id', e.organizer_id, 'owner_place_id', e.owner_place_id,
             'report_count', (SELECT count(*)::int FROM public.content_reports r WHERE r.content_type = 'event' AND r.content_id = e.id
                                 AND r.created_at > coalesce(e.restored_at, '-infinity'::timestamptz)),
             'reasons', coalesce((SELECT jsonb_object_agg(g.reason, g.n) FROM (
                                    SELECT r.reason, count(*)::int AS n FROM public.content_reports r
                                     WHERE r.content_type = 'event' AND r.content_id = e.id AND r.created_at > coalesce(e.restored_at, '-infinity'::timestamptz)
                                     GROUP BY r.reason) g), '{}'::jsonb)) AS j
      FROM public.events e
     WHERE e.source = 'organizer' AND e.hidden_at IS NOT NULL AND e.status = 'approved') q), '[]'::jsonb);
END
$f$;

-- the private flags of the events on the admin's list (the columns themselves have no API grant)
CREATE OR REPLACE FUNCTION public.admin_event_flags(p_ids uuid[])
 RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO 'public', 'pg_temp'
AS $f$
BEGIN
  PERFORM private.admin_gate();
  RETURN coalesce((SELECT jsonb_agg(jsonb_build_object('event_id', e.id, 'is_test', e.is_test, 'nightlife_override', e.nightlife_override,
                                                       'is_nightlife', e.is_nightlife, 'hidden_at', e.hidden_at, 'removed_by_admin', e.removed_by_admin,
                                                       'owner_place_id', e.owner_place_id) ORDER BY e.id)
                     FROM public.events e WHERE e.id = ANY (p_ids[1:200])), '[]'::jsonb);
END
$f$;

-- ── Places: venue, link codes, link / move / unlink, WhatsApp requests, terms ─────────────────────
CREATE OR REPLACE FUNCTION public.create_place_link_code(p_place_id uuid)
 RETURNS text LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public', 'pg_temp'
AS $f$
DECLARE v_admin uuid := private.admin_gate(); v_code text;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.places pl WHERE pl.id = p_place_id AND pl.status = 'active') THEN RAISE EXCEPTION 'NOT_FOUND'; END IF;
  IF EXISTS (SELECT 1 FROM public.place_members m WHERE m.place_id = p_place_id) THEN RAISE EXCEPTION 'ALREADY_LINKED'; END IF;
  UPDATE public.place_link_codes SET revoked_at = now() WHERE place_id = p_place_id AND used_at IS NULL AND revoked_at IS NULL;
  v_code := private.random_code(12);
  INSERT INTO public.place_link_codes (place_id, code_hash, created_by) VALUES (p_place_id, private.code_hash(v_code), v_admin);
  PERFORM private.log_event_review(NULL, NULL, v_admin, 'place_code', jsonb_build_object('place_id', p_place_id));
  RETURN v_code;
END
$f$;

CREATE OR REPLACE FUNCTION public.admin_create_venue_place(p_name text, p_lat numeric, p_lng numeric, p_region text, p_phone text DEFAULT NULL)
 RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public', 'pg_temp'
AS $f$
DECLARE v_admin uuid := private.admin_gate(); v_id uuid; v_code text;
BEGIN
  IF p_name IS NULL OR char_length(btrim(p_name)) NOT BETWEEN 2 AND 120 OR p_lat IS NULL OR p_lng IS NULL OR p_lat NOT BETWEEN -90 AND 90 OR p_lng NOT BETWEEN -180 AND 180 THEN RAISE EXCEPTION 'BAD_FIELDS'; END IF;
  INSERT INTO public.places (category, name, region, latitude, longitude, phone, status, submitted_by)
  VALUES ('venue', btrim(p_name), p_region, p_lat, p_lng, nullif(btrim(p_phone), ''), 'active', v_admin)
  RETURNING id INTO v_id;
  v_code := private.random_code(12);
  INSERT INTO public.place_link_codes (place_id, code_hash, created_by) VALUES (v_id, private.code_hash(v_code), v_admin);
  PERFORM private.log_event_review(NULL, NULL, v_admin, 'venue_created', jsonb_build_object('place_id', v_id));
  RETURN jsonb_build_object('place_id', v_id, 'code', v_code);
END
$f$;

-- link: one account per place; the place's events and open submissions follow the member
CREATE OR REPLACE FUNCTION private.link_place(p_place uuid, p_user uuid, p_via text, p_by uuid, p_replace boolean)
 RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path TO ''
AS $f$
BEGIN
  PERFORM 1 FROM public.places pl WHERE pl.id = p_place FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'NOT_FOUND'; END IF;
  IF NOT EXISTS (SELECT 1 FROM auth.users u WHERE u.id = p_user AND u.is_anonymous IS NOT TRUE) THEN RAISE EXCEPTION 'NOT_FOUND'; END IF;
  IF p_replace THEN
    DELETE FROM public.place_members WHERE place_id = p_place;
  ELSIF EXISTS (SELECT 1 FROM public.place_members m WHERE m.place_id = p_place) THEN
    RAISE EXCEPTION 'ALREADY_LINKED';
  END IF;
  INSERT INTO public.place_members (place_id, user_id, linked_via, linked_by) VALUES (p_place, p_user, p_via, p_by);
  UPDATE public.place_link_codes SET revoked_at = now() WHERE place_id = p_place AND used_at IS NULL AND revoked_at IS NULL;
  PERFORM private.reassign_place_rows(p_place, p_user);
END
$f$;

CREATE OR REPLACE FUNCTION public.admin_link_place(p_place_id uuid, p_user_id uuid)
 RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public', 'pg_temp'
AS $f$
DECLARE v_admin uuid := private.admin_gate();
BEGIN
  PERFORM private.link_place(p_place_id, p_user_id, 'admin', v_admin, false);
  PERFORM private.log_event_review(NULL, NULL, v_admin, 'place_link', jsonb_build_object('place_id', p_place_id));
END
$f$;

CREATE OR REPLACE FUNCTION public.admin_move_place(p_place_id uuid, p_user_id uuid)
 RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public', 'pg_temp'
AS $f$
DECLARE v_admin uuid := private.admin_gate();
BEGIN
  PERFORM private.link_place(p_place_id, p_user_id, 'admin', v_admin, true);
  PERFORM private.log_event_review(NULL, NULL, v_admin, 'place_move', jsonb_build_object('place_id', p_place_id));
END
$f$;

CREATE OR REPLACE FUNCTION public.admin_unlink_place(p_place_id uuid)
 RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public', 'pg_temp'
AS $f$
DECLARE v_admin uuid := private.admin_gate();
BEGIN
  PERFORM 1 FROM public.places pl WHERE pl.id = p_place_id FOR UPDATE;
  DELETE FROM public.place_members WHERE place_id = p_place_id;
  IF FOUND THEN PERFORM private.release_place_events(p_place_id); END IF;
  PERFORM private.log_event_review(NULL, NULL, v_admin, 'place_unlink', jsonb_build_object('place_id', p_place_id));
END
$f$;

-- the list the admin works from: open WhatsApp requests, with the place's public phone (to compare against the WhatsApp sender)
CREATE OR REPLACE FUNCTION public.admin_place_link_requests()
 RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO 'public', 'pg_temp'
AS $f$
BEGIN
  PERFORM private.admin_gate();
  RETURN coalesce((SELECT jsonb_agg(jsonb_build_object('id', r.id, 'user_id', r.user_id, 'place_id', r.place_id, 'place_name', p.name, 'place_phone', p.phone,
                                                       'short_code', r.short_code, 'created_at', r.created_at) ORDER BY r.created_at)
                     FROM public.place_link_requests r JOIN public.places p ON p.id = r.place_id WHERE r.status = 'open'), '[]'::jsonb);
END
$f$;

CREATE OR REPLACE FUNCTION public.decide_place_link_request(p_id uuid, p_approve boolean)
 RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public', 'pg_temp'
AS $f$
DECLARE v_admin uuid := private.admin_gate(); r public.place_link_requests%ROWTYPE;
BEGIN
  SELECT * INTO r FROM public.place_link_requests WHERE id = p_id FOR UPDATE;
  IF NOT FOUND OR r.status IS DISTINCT FROM 'open' THEN RAISE EXCEPTION 'NOT_FOUND'; END IF;
  IF p_approve THEN PERFORM private.link_place(r.place_id, r.user_id, 'request', v_admin, false); END IF;
  UPDATE public.place_link_requests SET status = CASE WHEN p_approve THEN 'approved' ELSE 'rejected' END, decided_at = now(), decided_by = v_admin WHERE id = r.id;
  PERFORM private.log_event_review(NULL, NULL, v_admin, CASE WHEN p_approve THEN 'link_request_approved' ELSE 'link_request_rejected' END, jsonb_build_object('place_id', r.place_id));
  RETURN jsonb_build_object('user_id', r.user_id, 'place_id', r.place_id, 'approved', p_approve);
END
$f$;

-- terms: partner switch and the monthly number (or no limit); every change is logged (who, when, field, old, new)
CREATE OR REPLACE FUNCTION public.set_place_terms(p_place_id uuid, p_is_partner boolean, p_monthly_limit integer, p_no_limit boolean)
 RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public', 'pg_temp'
AS $f$
DECLARE v_admin uuid := private.admin_gate(); o public.place_event_terms%ROWTYPE; v_default int; v_new_limit int; v_old_limit text; v_old_partner boolean;
BEGIN
  IF p_is_partner IS NULL OR p_no_limit IS NULL OR (NOT p_no_limit AND (p_monthly_limit IS NULL OR p_monthly_limit NOT BETWEEN 0 AND 500)) THEN RAISE EXCEPTION 'BAD_FIELDS'; END IF;
  IF NOT EXISTS (SELECT 1 FROM public.places pl WHERE pl.id = p_place_id) THEN RAISE EXCEPTION 'NOT_FOUND'; END IF;
  SELECT * INTO o FROM public.place_event_terms WHERE place_id = p_place_id FOR UPDATE;
  SELECT st.default_monthly INTO v_default FROM public.event_admin_settings st WHERE st.id;
  v_new_limit := CASE WHEN p_no_limit THEN NULL ELSE p_monthly_limit END;
  v_old_partner := coalesce(o.is_partner, false);
  v_old_limit := CASE WHEN o.place_id IS NULL THEN 'default:' || v_default ELSE coalesce(o.monthly_limit::text, 'none') END;
  INSERT INTO public.place_event_terms (place_id, is_partner, monthly_limit) VALUES (p_place_id, p_is_partner, v_new_limit)
  ON CONFLICT (place_id) DO UPDATE SET is_partner = excluded.is_partner, monthly_limit = excluded.monthly_limit, updated_at = now();
  IF v_old_partner IS DISTINCT FROM p_is_partner THEN
    INSERT INTO public.place_event_terms_log (place_id, changed_by, field, old_value, new_value) VALUES (p_place_id, v_admin, 'is_partner', v_old_partner::text, p_is_partner::text);
  END IF;
  IF v_old_limit IS DISTINCT FROM coalesce(v_new_limit::text, 'none') THEN
    INSERT INTO public.place_event_terms_log (place_id, changed_by, field, old_value, new_value) VALUES (p_place_id, v_admin, 'monthly_limit', v_old_limit, coalesce(v_new_limit::text, 'none'));
  END IF;
  RETURN jsonb_build_object('place_id', p_place_id, 'is_partner', p_is_partner, 'monthly_limit', v_new_limit,
                            'used', (SELECT a.used FROM private.event_allowance(NULL, p_place_id) a));
END
$f$;

-- ── Settings, testers, WhatsApp number, nightlife override ────────────────────────────────────────
-- Neither go-live switch can be thrown from here: write_mode 'all' and nightlife_gate 'on' are their own migrations, each with Berke's approval.
-- Nor can the approval lock (approvals_open, shown read-only in the settings below): no argument here names it and a CHECK constraint holds it false.
CREATE OR REPLACE FUNCTION public.admin_event_settings()
 RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO 'public', 'pg_temp'
AS $f$
BEGIN
  PERFORM private.admin_gate();
  RETURN jsonb_build_object(
    'settings', (SELECT to_jsonb(s) - 'id' FROM public.event_admin_settings s WHERE s.id),
    'testers', coalesce((SELECT jsonb_agg(jsonb_build_object('user_id', t.user_id, 'name', coalesce(p.full_name, p.display_name), 'added_at', t.added_at) ORDER BY t.added_at)
                           FROM public.event_testers t LEFT JOIN public.profiles p ON p.id = t.user_id), '[]'::jsonb),
    'whatsapp', (SELECT c.value FROM public.app_public_config c WHERE c.key = 'ada_whatsapp'),
    'terms', coalesce((SELECT jsonb_agg(jsonb_build_object('place_id', t.place_id, 'name', p.name, 'is_partner', t.is_partner, 'monthly_limit', t.monthly_limit,
                                                           'used', (SELECT a.used FROM private.event_allowance(NULL, t.place_id) a),
                                                           'log', coalesce((SELECT jsonb_agg(jsonb_build_object('at', l.changed_at, 'field', l.field, 'old', l.old_value, 'new', l.new_value) ORDER BY l.id DESC)
                                                                              FROM public.place_event_terms_log l WHERE l.place_id = t.place_id), '[]'::jsonb)) ORDER BY p.name)
                        FROM public.place_event_terms t JOIN public.places p ON p.id = t.place_id), '[]'::jsonb),
    'live_nightlife', (SELECT count(*) FROM public.events e WHERE e.is_nightlife AND e.status = 'approved' AND e.hidden_at IS NULL AND NOT e.is_test
                          AND now() < public.event_listed_until(e)));
END
$f$;

CREATE OR REPLACE FUNCTION public.set_event_admin_settings(p_write_mode text DEFAULT NULL, p_nightlife_gate text DEFAULT NULL, p_daily_brake integer DEFAULT NULL,
                                                           p_default_monthly integer DEFAULT NULL, p_summary_times text[] DEFAULT NULL)
 RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public', 'pg_temp'
AS $f$
DECLARE v_admin uuid := private.admin_gate(); v_t text;
BEGIN
  IF p_write_mode IS NOT NULL AND p_write_mode NOT IN ('off', 'testers') THEN RAISE EXCEPTION 'GO_LIVE_IS_A_MIGRATION'; END IF;
  IF p_nightlife_gate IS NOT NULL AND p_nightlife_gate NOT IN ('off', 'testers') THEN RAISE EXCEPTION 'GO_LIVE_IS_A_MIGRATION'; END IF;
  IF p_summary_times IS NOT NULL THEN
    FOREACH v_t IN ARRAY p_summary_times LOOP
      IF v_t IS NULL OR v_t !~ '^([01][0-9]|2[0-3]):[0-5][0-9]$' THEN RAISE EXCEPTION 'BAD_FIELDS'; END IF;
    END LOOP;
  END IF;
  UPDATE public.event_admin_settings SET
    write_mode = coalesce(p_write_mode, write_mode), nightlife_gate = coalesce(p_nightlife_gate, nightlife_gate),
    daily_brake = coalesce(p_daily_brake, daily_brake), default_monthly = coalesce(p_default_monthly, default_monthly),
    summary_times = coalesce(p_summary_times, summary_times), updated_at = now()
   WHERE id;
  PERFORM private.log_event_review(NULL, NULL, v_admin, 'settings', jsonb_build_object('write_mode', p_write_mode, 'nightlife_gate', p_nightlife_gate));
END
$f$;

CREATE OR REPLACE FUNCTION public.admin_find_event_tester(p_email text)
 RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO 'public', 'pg_temp'
AS $f$
DECLARE v_id uuid;
BEGIN
  PERFORM private.admin_gate();
  SELECT u.id INTO v_id FROM auth.users u WHERE lower(u.email) = lower(btrim(coalesce(p_email, ''))) AND u.is_anonymous IS NOT TRUE LIMIT 1;
  IF v_id IS NULL THEN RETURN NULL; END IF;
  RETURN (SELECT jsonb_build_object('user_id', p.id, 'name', coalesce(p.full_name, p.display_name)) FROM public.profiles p WHERE p.id = v_id);
END
$f$;

CREATE OR REPLACE FUNCTION public.admin_add_event_tester(p_user_id uuid)
 RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public', 'pg_temp'
AS $f$
DECLARE v_admin uuid := private.admin_gate();
BEGIN
  IF NOT EXISTS (SELECT 1 FROM auth.users u WHERE u.id = p_user_id AND u.is_anonymous IS NOT TRUE) THEN RAISE EXCEPTION 'NOT_FOUND'; END IF;
  INSERT INTO public.event_testers (user_id, added_by) VALUES (p_user_id, v_admin) ON CONFLICT (user_id) DO NOTHING;
END
$f$;

CREATE OR REPLACE FUNCTION public.admin_remove_event_tester(p_user_id uuid)
 RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public', 'pg_temp'
AS $f$
BEGIN
  PERFORM private.admin_gate();
  DELETE FROM public.event_testers WHERE user_id = p_user_id;
END
$f$;

CREATE OR REPLACE FUNCTION public.set_ada_whatsapp(p_number text)
 RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public', 'pg_temp'
AS $f$
BEGIN
  PERFORM private.admin_gate();
  IF p_number IS NULL OR btrim(p_number) = '' THEN
    DELETE FROM public.app_public_config WHERE key = 'ada_whatsapp';
  ELSIF btrim(p_number) !~ '^\+[1-9][0-9]{7,14}$' THEN
    RAISE EXCEPTION 'BAD_FIELDS';
  ELSE
    INSERT INTO public.app_public_config (key, value) VALUES ('ada_whatsapp', btrim(p_number))
    ON CONFLICT (key) DO UPDATE SET value = excluded.value, updated_at = now();
  END IF;
END
$f$;

-- Automatic (NULL) / Always (true) / Never (false); logged, never public
CREATE OR REPLACE FUNCTION public.set_nightlife_override(p_event_id uuid, p_value boolean)
 RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public', 'pg_temp'
AS $f$
DECLARE v_admin uuid := private.admin_gate(); v_old boolean;
BEGIN
  SELECT e.nightlife_override INTO v_old FROM public.events e WHERE e.id = p_event_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'NOT_FOUND'; END IF;
  UPDATE public.events SET nightlife_override = p_value WHERE id = p_event_id;
  PERFORM private.log_event_review(p_event_id, NULL, v_admin, 'nightlife_override',
            jsonb_build_object('old', coalesce(v_old::text, 'auto'), 'new', coalesce(p_value::text, 'auto')));
END
$f$;

-- ── Genres: one row through this function adds, edits or switches off a genre (no database change). Nobody deletes or renames a key. The key,
-- the label set (EXACTLY the nine full English language names, each a non-blank string of at most 40 characters) and the sort order are
-- checked; the history keeps the key and is_active only.
CREATE OR REPLACE FUNCTION public.admin_save_music_genre(p_key text, p_sort_order integer, p_is_active boolean, p_labels jsonb)
 RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public', 'pg_temp'
AS $f$
DECLARE
  v_admin uuid := private.admin_gate();
  v_langs text[] := ARRAY['Turkish', 'English', 'German', 'French', 'Spanish', 'Russian', 'Greek', 'Arabic', 'Persian'];
  v_l text; v_txt text; v_clean jsonb := '{}'::jsonb;
BEGIN
  IF p_key IS NULL OR p_key !~ '^[a-z][a-z0-9_]{1,39}$' OR p_sort_order IS NULL OR p_is_active IS NULL
     OR p_labels IS NULL OR jsonb_typeof(p_labels) <> 'object' OR NOT (p_labels ?& v_langs) OR (p_labels - v_langs) <> '{}'::jsonb THEN
    RAISE EXCEPTION 'BAD_FIELDS';
  END IF;
  FOREACH v_l IN ARRAY v_langs LOOP
    IF jsonb_typeof(p_labels -> v_l) <> 'string' THEN RAISE EXCEPTION 'BAD_FIELDS'; END IF;
    v_txt := btrim(p_labels ->> v_l);
    IF char_length(v_txt) = 0 OR char_length(v_txt) > 40 THEN RAISE EXCEPTION 'BAD_FIELDS'; END IF;
    v_clean := v_clean || jsonb_build_object(v_l, v_txt);
  END LOOP;
  INSERT INTO public.event_music_genres (key, sort_order, is_active, labels) VALUES (p_key, p_sort_order, p_is_active, v_clean)
  ON CONFLICT (key) DO UPDATE SET sort_order = excluded.sort_order, is_active = excluded.is_active, labels = excluded.labels, updated_at = now();
  PERFORM private.log_event_review(NULL, NULL, v_admin, 'genre_save', jsonb_build_object('key', p_key, 'is_active', p_is_active));
END
$f$;

-- The genre of an event that did NOT come from an organiser (a Gişe event): an organiser event changes through review. NULL clears it;
-- otherwise the event's category must be music or nightlife and the key active, else BAD_GENRE. Old and new key are logged.
CREATE OR REPLACE FUNCTION public.admin_set_event_genre(p_event_id uuid, p_genre text)
 RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public', 'pg_temp'
AS $f$
DECLARE v_admin uuid := private.admin_gate(); e public.events%ROWTYPE;
BEGIN
  SELECT * INTO e FROM public.events WHERE id = p_event_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'NOT_FOUND'; END IF;
  IF e.source IS NOT DISTINCT FROM 'organizer' THEN RAISE EXCEPTION 'NOT_EDITABLE'; END IF;
  IF p_genre IS NOT NULL AND (e.category IS NULL OR e.category NOT IN ('music', 'nightlife')
       OR NOT EXISTS (SELECT 1 FROM public.event_music_genres g WHERE g.key = p_genre AND g.is_active)) THEN
    RAISE EXCEPTION 'BAD_GENRE';
  END IF;
  UPDATE public.events SET music_genre = p_genre WHERE id = e.id;
  PERFORM private.log_event_review(e.id, NULL, v_admin, 'genre', jsonb_build_object('old', e.music_genre, 'new', p_genre));
END
$f$;

-- Delete an organiser event at once (content that must go now). The admin-only history keeps the owner, the time and the typed reason, never
-- the event's title or any of its content; the BEFORE DELETE trigger queues
-- the cancel notices and the tombstone; photos are swept by event-maintenance (SQL cannot delete Storage files). The event row is gone, so
-- it no longer counts in anyone's allowance.
CREATE OR REPLACE FUNCTION public.admin_delete_event(p_event_id uuid, p_reason text)
 RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public', 'pg_temp'
AS $f$
DECLARE v_admin uuid := private.admin_gate(); e public.events%ROWTYPE;
BEGIN
  IF p_reason IS NULL OR char_length(btrim(p_reason)) NOT BETWEEN 3 AND 300 THEN RAISE EXCEPTION 'REASON_REQUIRED'; END IF;
  SELECT * INTO e FROM public.events WHERE id = p_event_id AND source = 'organizer' FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'NOT_FOUND'; END IF;
  PERFORM private.log_event_review(NULL, NULL, v_admin, 'delete', jsonb_build_object('reason', btrim(p_reason), 'owner_id', e.organizer_id));
  DELETE FROM public.event_submissions WHERE event_id = e.id;
  DELETE FROM public.events WHERE id = e.id;
  RETURN jsonb_build_object('author_id', e.organizer_id, 'kind', 'deleted', 'title', e.title);
END
$f$;

-- ─── 19. Replaced bodies: the nightlife rule and the new hidden / test rows, in the functions that read them ───────────────
-- Each body is the live one (md5 pinned in the preflight) plus the marked lines. CREATE OR REPLACE keeps each function's ACL and comment.
-- With nightlife_gate off, write_mode testers and no hidden or test event, every one of them returns what it returned before.
-- The rule is "false only for a known minor while the gate applies"; a guest, a signed-out visitor and an adult always see everything.

CREATE OR REPLACE FUNCTION public.event_going_count(p_event uuid)
RETURNS integer
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $fn$
  -- organiser (20261290)
  SELECT CASE WHEN c.n >= 3 THEN c.n::integer END
    FROM (SELECT count(*) AS n
            FROM public.event_going g
            JOIN public.events e ON e.id = g.event_id
           WHERE g.event_id = p_event AND e.status IN ('approved', 'cancelled')
             AND e.hidden_at IS NULL
             AND (NOT e.is_test OR public.i_am_event_tester())
             AND (NOT e.is_nightlife OR public.can_see_nightlife())) c
$fn$;

CREATE OR REPLACE FUNCTION public.event_going_counts(p_ids uuid[])
RETURNS TABLE (event_id uuid, n integer)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $fn$
  -- organiser (20261290)
  SELECT g.event_id, count(*)::integer
    FROM public.event_going g
    JOIN public.events e ON e.id = g.event_id
   WHERE g.event_id = ANY (p_ids[1:200]) AND e.status IN ('approved', 'cancelled')
     AND e.hidden_at IS NULL
     AND (NOT e.is_test OR public.i_am_event_tester())
     AND (NOT e.is_nightlife OR public.can_see_nightlife())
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
  -- organiser (20261290)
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
     AND e.hidden_at IS NULL
     AND (NOT e.is_test OR public.i_am_event_tester())
     AND (NOT e.is_nightlife OR public.can_see_nightlife())
   ORDER BY e.start_date, e.id
$fn$;

-- event_public_card: the 12 columns and their values are unchanged (an organiser event that has ended or been cancelled keeps no public photo,
-- no ticket and no count: image NULL); six columns are APPENDED so the share page can tell a cancelled event from an ended one, an organiser
-- event from a Gişe one, and show the price and the nightlife mark. A return type cannot change in place: DROP + CREATE, with the exact ACL
-- and comment restored and asserted (the grantees were captured in the preflight).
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
DECLARE g text; v_cmt text := nullif(current_setting('mig1290.card_comment'), ''); v_want text[]; v_have text[];
BEGIN
  EXECUTE 'REVOKE ALL ON FUNCTION public.event_public_card(uuid) FROM PUBLIC, anon, authenticated, service_role';
  FOREACH g IN ARRAY string_to_array(current_setting('mig1290.card_grantees'), ',') LOOP
    IF g <> '' THEN EXECUTE format('GRANT EXECUTE ON FUNCTION public.event_public_card(uuid) TO %s', CASE WHEN g = 'PUBLIC' THEN 'PUBLIC' ELSE quote_ident(g) END); END IF;
  END LOOP;
  IF v_cmt IS NOT NULL THEN EXECUTE format('COMMENT ON FUNCTION public.event_public_card(uuid) IS %L', v_cmt); END IF;
  SELECT array_agg(x ORDER BY x) INTO v_have FROM (SELECT a::text AS x FROM pg_proc p, unnest(coalesce(p.proacl, ARRAY[]::aclitem[])) a WHERE p.oid = 'public.event_public_card(uuid)'::regprocedure) q;
  SELECT array_agg(x ORDER BY x) INTO v_want FROM unnest(string_to_array(current_setting('mig1290.card_acl'), '|')) x WHERE x <> '';
  IF v_have IS DISTINCT FROM v_want THEN
    RAISE EXCEPTION 'event_public_card ACL was not restored exactly: now %, before %', v_have, v_want;
  END IF;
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
  -- organiser (20261290)
  SELECT category, count(*) FROM places WHERE status = 'active' AND (category IS DISTINCT FROM 'venue' OR public.can_see_nightlife()) GROUP BY category;
$$;

-- check_in: a known minor cannot check in at a venue while the gate applies (the same answer as a place that does not exist).
-- checkin_write is left as it is: it is reached only through check_in (all roles revoked) and carries no place category.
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
     AND latitude IS NOT NULL AND longitude IS NOT NULL
     -- organiser (20261290)
     AND (category IS DISTINCT FROM 'venue' OR public.can_see_nightlife());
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
     -- organiser (20261290)
     AND (pl.id IS NULL OR pl.category IS DISTINCT FROM 'venue' OR public.can_see_nightlife())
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

-- auto_hide_reported_content: the 20261183 body with ONE added block (between the begin and end lines): three DIFFERENT people reporting an
-- organiser event since it was last restored hide it. The listing branch before it and the 3-reporter count after it are untouched.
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
  -- organiser (20261290) event branch: begin
  IF NEW.content_type = 'event' THEN
    -- two reports at the same moment: the second waits here and then counts the first
    PERFORM 1 FROM events ev0 WHERE ev0.id = NEW.content_id FOR UPDATE;
    SELECT count(DISTINCT cr.reporter_id) INTO v_count
      FROM content_reports cr
     WHERE cr.content_type = 'event' AND cr.content_id = NEW.content_id
       AND cr.created_at > coalesce((SELECT ev.restored_at FROM events ev WHERE ev.id = NEW.content_id), '-infinity'::timestamptz);
    IF v_count >= 3 THEN
      UPDATE events SET hidden_at = now(), hidden_reason = 'auto_reports', hide_count = hide_count + 1
       WHERE id = NEW.content_id AND hidden_at IS NULL AND source = 'organizer';
      IF FOUND THEN
        INSERT INTO event_photo_moves (event_id, direction, reason) VALUES (NEW.content_id, 'to_private', 'hidden');
      END IF;
    END IF;
    RETURN NEW;
  END IF;
  -- organiser (20261290) event branch: end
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

-- ─── 20. The two timers ────────────────────────────────────────────────────────────────────────────
-- Both are SECURITY DEFINER, EXECUTE for service_role only (pg_cron runs them as postgres), paused from the admin's Veri İşleri switch
-- (public.data_job_paused), and send nothing (no http call, no row) when nothing is due. One bad recipient never stops the others.

CREATE OR REPLACE FUNCTION private.push_one(p_token text, p_title text, p_body text, p_data jsonb)
 RETURNS bigint LANGUAGE plpgsql SECURITY DEFINER SET search_path TO ''
AS $f$
DECLARE req bigint;
BEGIN
  IF p_token IS NULL THEN RETURN NULL; END IF;
  SELECT net.http_post(
    url     := 'https://exp.host/--/api/v2/push/send',
    body    := jsonb_build_object('to', p_token, 'title', p_title, 'body', p_body, 'sound', 'default', 'data', p_data),
    headers := jsonb_build_object('Content-Type', 'application/json')) INTO req;
  RETURN req;
END
$f$;

-- Review alerts: urgent items at once (starts within 24 hours, a partner place, an event hidden by reports) and the summaries at the
-- set times. While write_mode is not 'all', only admins on the tester list are told.
CREATE OR REPLACE FUNCTION public.event_review_alerts()
 RETURNS integer LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public'
AS $function$
DECLARE
  s        public.event_admin_settings%ROWTYPE;
  st       public.event_alert_state%ROWTYPE;
  v_all    boolean;
  v_urgent integer; v_hidden integer; v_pending integer;
  v_slot   text; v_t text; v_now timestamp := now() AT TIME ZONE 'Asia/Famagusta';
  r        record;
  req      bigint;
  n        integer := 0;
  v_sent   integer;
BEGIN
  IF public.data_job_paused('event-review-alerts') THEN RETURN 0; END IF;
  SELECT * INTO s FROM event_admin_settings WHERE id;
  SELECT * INTO st FROM event_alert_state WHERE id FOR UPDATE;
  v_all := s.write_mode = 'all';

  SELECT count(*) INTO v_urgent FROM event_submissions q
    LEFT JOIN place_event_terms t ON t.place_id = coalesce(q.owner_place_id, q.place_id)
   WHERE q.state = 'pending' AND q.urgent_alerted_at IS NULL AND (q.start_date < now() + interval '24 hours' OR coalesce(t.is_partner, false));
  SELECT count(*) INTO v_hidden FROM events e WHERE e.source = 'organizer' AND e.status = 'approved' AND e.hidden_at IS NOT NULL AND e.reports_alerted_at IS NULL;

  IF v_urgent + v_hidden > 0 THEN
    v_sent := 0;
    FOR r IN SELECT p.id, p.push_token FROM profiles p
              WHERE p.role = 'admin' AND (v_all OR EXISTS (SELECT 1 FROM event_testers x WHERE x.user_id = p.id)) LOOP
      BEGIN
        INSERT INTO notifications (user_id, title, body, type)
        VALUES (r.id, 'Etkinlikler', (v_urgent + v_hidden) || ' etkinlik acil bekliyor', 'admin_alert');
        req := private.push_one(r.push_token, 'Etkinlikler', (v_urgent + v_hidden) || ' etkinlik acil bekliyor',
                                jsonb_build_object('screen', 'admin', 'tab', 'events'));
        INSERT INTO push_log (user_id, kind, request_id) VALUES (r.id, 'event_review_urgent', req);
        v_sent := v_sent + 1;
      EXCEPTION WHEN OTHERS THEN
        RAISE WARNING 'event_review_alerts: one recipient failed (SQLSTATE %)', SQLSTATE;
      END;
    END LOOP;
    IF v_sent > 0 THEN
      UPDATE event_submissions q SET urgent_alerted_at = now()
       WHERE q.state = 'pending' AND q.urgent_alerted_at IS NULL
         AND (q.start_date < now() + interval '24 hours'
              OR coalesce((SELECT t.is_partner FROM place_event_terms t WHERE t.place_id = coalesce(q.owner_place_id, q.place_id)), false));
      UPDATE events SET reports_alerted_at = now() WHERE source = 'organizer' AND status = 'approved' AND hidden_at IS NOT NULL AND reports_alerted_at IS NULL;
      n := n + v_sent;
    END IF;
  END IF;

  -- summaries: the latest set time that has passed today fires once (its key is stored)
  v_slot := NULL;
  FOREACH v_t IN ARRAY s.summary_times LOOP
    IF (v_now::date + v_t::time) <= v_now AND (v_slot IS NULL OR v_t > v_slot) THEN v_slot := v_t; END IF;
  END LOOP;
  IF v_slot IS NOT NULL AND coalesce(st.last_summary_key, '') < (v_now::date)::text || 'T' || v_slot THEN
    SELECT count(*) INTO v_pending FROM event_submissions q WHERE q.state = 'pending' AND q.summarised_at IS NULL;
    v_sent := 0;
    IF v_pending > 0 THEN
      FOR r IN SELECT p.id, p.push_token FROM profiles p
                WHERE p.role = 'admin' AND (v_all OR EXISTS (SELECT 1 FROM event_testers x WHERE x.user_id = p.id)) LOOP
        BEGIN
          INSERT INTO notifications (user_id, title, body, type)
          VALUES (r.id, 'Etkinlikler', v_pending || ' etkinlik onay bekliyor', 'admin_alert');
          req := private.push_one(r.push_token, 'Etkinlikler', v_pending || ' etkinlik onay bekliyor',
                                  jsonb_build_object('screen', 'admin', 'tab', 'events'));
          INSERT INTO push_log (user_id, kind, request_id) VALUES (r.id, 'event_review_summary', req);
          v_sent := v_sent + 1;
        EXCEPTION WHEN OTHERS THEN
          RAISE WARNING 'event_review_alerts: one recipient failed (SQLSTATE %)', SQLSTATE;
        END;
      END LOOP;
      IF v_sent > 0 THEN
        UPDATE event_submissions SET summarised_at = now() WHERE state = 'pending' AND summarised_at IS NULL;
        n := n + v_sent;
      END IF;
    END IF;
    IF v_pending = 0 OR v_sent > 0 THEN
      UPDATE event_alert_state SET last_summary_key = (v_now::date)::text || 'T' || v_slot, last_summary_at = now() WHERE id;
    END IF;
  END IF;
  RETURN n;
END
$function$;

-- Draft heads-up: day 27 after the last touch (withdrawn drafts included), once per draft, one push per person (combined when several), in the
-- person's language (full English names; English when the language is unknown). It is meant for 11:00 Famagusta all year: cron fires it at
-- 08:00 and 09:00 UTC and it runs only in the hour whose Famagusta clock says 11 (summer EEST 08:00 UTC, winter EET 09:00 UTC), at most once a day.
-- Left out: an account banned right now, a draft its person can no longer reach (a place's draft after unlink or move), and everyone the
-- server switch is closed for (write_mode off, or testers and not a tester). private.event_draft_heads_up_at takes the clock so it can be
-- tested at any hour; the public timer passes now().
CREATE OR REPLACE FUNCTION private.event_draft_heads_up_at(p_now timestamptz)
 RETURNS integer LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public'
AS $function$
DECLARE
  r record; tx record;
  v_local timestamp := p_now AT TIME ZONE 'Asia/Famagusta';
  v_today date := v_local::date;
  v_title text; v_body text; v_name text; req bigint;
  n integer := 0;
BEGIN
  IF public.data_job_paused('event-draft-heads-up') THEN RETURN 0; END IF;
  IF extract(hour FROM v_local) <> 11 THEN RETURN 0; END IF;
  IF (SELECT a.last_headsup_on FROM event_alert_state a WHERE a.id) IS NOT DISTINCT FROM v_today THEN RETURN 0; END IF;
  FOR r IN
    SELECT d.author_id, p.push_token, p.preferred_language, count(*)::integer AS n_drafts, min(d.title) AS one_title
      FROM event_submissions d
      JOIN profiles p ON p.id = d.author_id
      JOIN event_admin_settings st ON st.id
     WHERE d.state = 'draft' AND d.warned_at IS NULL AND d.last_touched_at <= p_now - interval '27 days'
       AND (p.ugc_banned_until IS NULL OR p.ugc_banned_until <= p_now)
       AND private.row_accessible(d.author_id, d.owner_place_id, d.author_id)
       AND (st.write_mode = 'all' OR (st.write_mode = 'testers' AND private.is_event_tester(d.author_id)))
     GROUP BY d.author_id, p.push_token, p.preferred_language
  LOOP
    BEGIN
      SELECT * INTO tx FROM (
        SELECT 1 AS pri, x.* FROM (VALUES
          ('English', 'Your draft will be deleted soon', 'Your draft %s will be deleted in 3 days. Open it if you want to keep going.', '%s of your drafts will be deleted in 3 days. Open them if you want to keep going.', 'Untitled event'),
          ('Turkish', 'Taslağın yakında silinecek', '%s taslağı 3 gün içinde silinecek. Devam etmek istersen aç.', '%s taslağın 3 gün içinde silinecek. Devam etmek istersen aç.', 'Adsız etkinlik'),
          ('German',  'Dein Entwurf wird bald gelöscht', 'Dein Entwurf %s wird in 3 Tagen gelöscht. Öffne ihn, wenn du weitermachen möchtest.', '%s deiner Entwürfe werden in 3 Tagen gelöscht. Öffne sie, wenn du weitermachen möchtest.', 'Veranstaltung ohne Titel'),
          ('French',  'Ton brouillon sera bientôt supprimé', 'Ton brouillon %s sera supprimé dans 3 jours. Ouvre-le si tu veux continuer.', '%s de tes brouillons seront supprimés dans 3 jours. Ouvre-les si tu veux continuer.', 'Événement sans titre'),
          ('Spanish', 'Tu borrador se eliminará pronto', 'Tu borrador %s se eliminará en 3 días. Ábrelo si quieres seguir.', '%s de tus borradores se eliminarán en 3 días. Ábrelos si quieres seguir.', 'Evento sin título'),
          ('Russian', 'Ваш черновик скоро будет удалён', 'Черновик %s будет удалён через 3 дня. Откройте его, если хотите продолжить.', 'Через 3 дня будут удалены ваши черновики (%s). Откройте их, если хотите продолжить.', 'Мероприятие без названия'),
          ('Greek',   'Το προσχέδιό σου θα διαγραφεί σύντομα', 'Το προσχέδιο %s θα διαγραφεί σε 3 ημέρες. Άνοιξέ το αν θέλεις να συνεχίσεις.', '%s από τα προσχέδιά σου θα διαγραφούν σε 3 ημέρες. Άνοιξέ τα αν θέλεις να συνεχίσεις.', 'Εκδήλωση χωρίς τίτλο'),
          ('Arabic',  'سيتم حذف مسودتك قريبًا', 'سيتم حذف مسودة %s خلال 3 أيام. افتحها إذا أردت المتابعة.', 'سيتم حذف %s من مسوداتك خلال 3 أيام. افتحها إذا أردت المتابعة.', 'فعالية بدون عنوان'),
          ('Persian', 'پیش‌نویس شما به‌زودی حذف می‌شود', 'پیش‌نویس %s تا ۳ روز دیگر حذف می‌شود. اگر می‌خواهید ادامه بدهید، بازش کنید.', '%s مورد از پیش‌نویس‌های شما تا ۳ روز دیگر حذف می‌شوند. اگر می‌خواهید ادامه بدهید، بازشان کنید.', 'رویداد بدون عنوان')
        ) AS x(lang, ttl, one, many, untitled)
        WHERE x.lang = coalesce(r.preferred_language, 'English')
        UNION ALL
        SELECT 2, 'English', 'Your draft will be deleted soon', 'Your draft %s will be deleted in 3 days. Open it if you want to keep going.', '%s of your drafts will be deleted in 3 days. Open them if you want to keep going.', 'Untitled event'
      ) q ORDER BY q.pri LIMIT 1;
      v_title := tx.ttl;
      v_name := coalesce(nullif(btrim(r.one_title), ''), tx.untitled);
      v_body := CASE WHEN r.n_drafts = 1 THEN format(tx.one, v_name) ELSE format(tx.many, r.n_drafts) END;
      INSERT INTO notifications (user_id, title, body, type) VALUES (r.author_id, v_title, v_body, 'event_draft');
      req := private.push_one(r.push_token, v_title, v_body, jsonb_build_object('screen', 'events', 'view', 'mine'));
      INSERT INTO push_log (user_id, kind, request_id) VALUES (r.author_id, 'event_draft_headsup', req);
      UPDATE event_submissions SET warned_at = now()
       WHERE author_id = r.author_id AND state = 'draft' AND warned_at IS NULL AND last_touched_at <= p_now - interval '27 days'
         AND private.row_accessible(author_id, owner_place_id, author_id);
      n := n + 1;
    EXCEPTION WHEN OTHERS THEN
      RAISE WARNING 'event_draft_heads_up: one recipient failed (SQLSTATE %)', SQLSTATE;
    END;
  END LOOP;
  UPDATE event_alert_state SET last_headsup_on = v_today WHERE id;
  RETURN n;
END
$function$;

CREATE OR REPLACE FUNCTION public.event_draft_heads_up()
 RETURNS integer LANGUAGE sql SECURITY DEFINER SET search_path TO 'public'
AS $f$ SELECT private.event_draft_heads_up_at(now()) $f$;

REVOKE ALL ON FUNCTION private.push_one(text, text, text, jsonb) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION private.event_draft_heads_up_at(timestamptz) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.event_review_alerts() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.event_draft_heads_up() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.event_review_alerts() TO service_role;
GRANT EXECUTE ON FUNCTION public.event_draft_heads_up() TO service_role;

INSERT INTO public.data_jobs (key, runner, kind, cron_jobnames, switchable, expected_every, sort) VALUES
  ('event-review-alerts',  'cron_sql', 'reminder', ARRAY['event-review-alerts'],  true, interval '1 hour',   35),
  ('event-draft-heads-up', 'cron_sql', 'reminder', ARRAY['event-draft-heads-up'], true, interval '36 hours', 36)
ON CONFLICT (key) DO NOTHING;

SELECT cron.unschedule('event-review-alerts')  WHERE EXISTS (SELECT 1 FROM cron.job WHERE jobname = 'event-review-alerts');
SELECT cron.unschedule('event-draft-heads-up') WHERE EXISTS (SELECT 1 FROM cron.job WHERE jobname = 'event-draft-heads-up');
SELECT cron.schedule('event-review-alerts',  '*/5 * * * *', 'SELECT public.event_review_alerts();');
SELECT cron.schedule('event-draft-heads-up', '0 8,9 * * *', 'SELECT public.event_draft_heads_up();');

-- ─── 21. Function grants: nothing is callable by accident ─────────────────────────────────────────
-- A new function is born with anon and authenticated in its ACL by name, so each one is revoked first and granted on purpose.
DO $grants$
DECLARE r record;
BEGIN
  -- private helpers and trigger functions: nobody calls them directly (the DEFINER functions and the triggers do)
  FOR r IN SELECT p.oid::regprocedure AS sig FROM pg_proc p
            WHERE p.pronamespace = 'private'::regnamespace
              AND p.proname = ANY (ARRAY['random_code', 'code_hash', 'hint_has_contact', 'validate_submission_photos', 'is_event_tester', 'nightlife_gate_applies',
                'can_see_nightlife', 'compute_is_nightlife', 'is_place_member', 'row_accessible', 'event_images_base', 'admin_gate', 'organiser_gate',
                'organiser_switch_open',
                'event_allowance', 'event_field_hash', 'events_set_nightlife', 'places_after_category', 'events_before_delete', 'guard_organiser_stamps',
                'guard_event_report', 'reassign_place_rows', 'log_event_review', 'link_place', 'push_one', 'photo_is_kept', 'submission_organiser_name',
                'submission_problems', 'event_submission_version', 'event_draft_heads_up_at', 'assert_draft_room', 'release_place_events', 'notice_recipient']) LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC, anon, authenticated, service_role', r.sig);
  END LOOP;
  -- signed-in RPCs (guests are `authenticated` too: each of them refuses a guest inside); the admin ones check is_admin() inside
  FOR r IN SELECT p.oid::regprocedure AS sig FROM pg_proc p
            WHERE p.pronamespace = 'public'::regnamespace
              AND p.proname = ANY (ARRAY['event_joinable', 'event_submission_path_ok', 'my_event_access', 'save_event_draft', 'submit_event', 'start_event_edit',
                'cancel_my_event', 'withdraw_event_submission', 'delete_my_draft', 'copy_event', 'my_event_submissions', 'my_places', 'redeem_place_link_code',
                'request_place_link', 'unlink_my_place', 'set_organizer_name', 'confirm_nightlife_age', 'accept_organiser_terms',
                'approve_event_submission', 'request_event_fix', 'remove_event', 'restore_hidden_event', 'admin_event_delete_count', 'admin_event_review_queue',
                'create_place_link_code', 'admin_create_venue_place', 'admin_link_place', 'admin_move_place', 'admin_unlink_place', 'admin_place_link_requests',
                'decide_place_link_request', 'set_place_terms', 'admin_event_settings', 'set_event_admin_settings', 'admin_find_event_tester',
                'admin_add_event_tester', 'admin_remove_event_tester', 'set_ada_whatsapp', 'set_nightlife_override', 'admin_delete_event',
                'admin_hidden_events', 'admin_event_flags', 'admin_save_music_genre', 'admin_set_event_genre']) LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC, anon', r.sig);
    EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO authenticated', r.sig);
  END LOOP;
  -- answers about the caller only, also for a visitor with no account (policies and the share page call them)
  FOR r IN SELECT p.oid::regprocedure AS sig FROM pg_proc p
            WHERE p.pronamespace = 'public'::regnamespace AND p.proname = ANY (ARRAY['can_see_nightlife', 'i_am_event_tester', 'event_link_status']) LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC', r.sig);
    EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO anon, authenticated', r.sig);
  END LOOP;
END $grants$;

-- ─── 22. VERIFICATION — aborts the whole file; nothing printed is a user total or id ──────────────────
-- The behaviour of the RPCs (who may call what, the allowance, the codes, the reports, account deletion, the nightlife gate, the old-vs-new
-- side by side, the undo) is proven in scripts/test-events-organiser-sql.mjs. This block proves the STRUCTURE on the real catalogs and the
-- few behaviours that need no account: the importer path, the guard against a non-admin, the settings defaults. Writes happen in a
-- subtransaction rolled back by a sentinel error (SQLSTATE AD001).
-- verification:begin
DO $$
DECLARE
  v_b boolean; v_cv boolean; v_cm int; v_n int; v_rows int; v_s text; v_t text; r record; v_ok boolean := false; v_rolled boolean := false; v_names text[];
  v_pub text[] := ARRAY['id','organizer_name','title','description','images','start_date','end_date','location','location_url','status','rejection_reason',
    'created_at','category','ticket_url','latitude','longitude','price_from','price_text','source','external_id','updated_at','source_image_url',
    'description_i18n','last_seen_at','place_id','is_free','price_amount','price_currency','venue_hint','poster_crop','is_nightlife','performers','music_genre'];
  v_priv text[] := ARRAY['organizer_id','owner_place_id','hidden_at','hidden_reason','restored_at','hide_count','restore_count','reports_alerted_at',
    'removed_by_admin','is_test','nightlife_override','first_approved_at','notify_followers'];
  v_tables text[] := ARRAY['event_admin_settings','event_testers','app_public_config','event_submissions','place_members','place_link_codes',
    'place_link_attempts','place_link_requests','place_event_terms','place_event_terms_log','event_review_log','event_cancel_notices',
    'event_deleted_tombstones','event_photo_moves','event_alert_state','event_music_genres'];
  v_pubfn text[] := ARRAY['event_joinable','event_submission_path_ok','my_event_access','save_event_draft','submit_event','start_event_edit','cancel_my_event',
    'withdraw_event_submission','delete_my_draft','copy_event','my_event_submissions','my_places','redeem_place_link_code','request_place_link',
    'unlink_my_place','set_organizer_name','confirm_nightlife_age','accept_organiser_terms','approve_event_submission','request_event_fix','remove_event',
    'restore_hidden_event','admin_event_delete_count','admin_event_review_queue','create_place_link_code','admin_create_venue_place','admin_link_place',
    'admin_move_place','admin_unlink_place','admin_place_link_requests','decide_place_link_request','set_place_terms','admin_event_settings',
    'set_event_admin_settings','admin_find_event_tester','admin_add_event_tester','admin_remove_event_tester','set_ada_whatsapp','set_nightlife_override',
    'admin_delete_event','admin_hidden_events','admin_event_flags','admin_save_music_genre','admin_set_event_genre'];
  v_privfn text[] := ARRAY['random_code','code_hash','hint_has_contact','validate_submission_photos','is_event_tester','nightlife_gate_applies',
    'can_see_nightlife','compute_is_nightlife','is_place_member','row_accessible','event_images_base','admin_gate','organiser_gate','organiser_switch_open','event_allowance',
    'event_field_hash','events_set_nightlife','places_after_category','events_before_delete','guard_organiser_stamps','guard_event_report',
    'reassign_place_rows','log_event_review','link_place','push_one','photo_is_kept','submission_organiser_name','submission_problems',
    'event_submission_version','event_draft_heads_up_at','assert_draft_room','release_place_events','notice_recipient'];
BEGIN
  -- ── events: columns, both ways (derived from the catalog, printed) ────────────────────────────────
  SELECT string_agg(a.attname, ',' ORDER BY a.attname) INTO v_s FROM pg_attribute a
   WHERE a.attrelid = 'public.events'::regclass AND a.attnum > 0 AND NOT a.attisdropped AND has_column_privilege('anon', 'public.events', a.attname, 'SELECT');
  SELECT string_agg(x, ',' ORDER BY x) INTO v_t FROM unnest(v_pub) x;
  RAISE NOTICE 'events columns readable by anon: %', v_s;
  IF v_s IS DISTINCT FROM v_t THEN RAISE EXCEPTION 'anon reads the wrong events columns: % (want %)', v_s, v_t; END IF;
  SELECT string_agg(a.attname, ',' ORDER BY a.attname) INTO v_s FROM pg_attribute a
   WHERE a.attrelid = 'public.events'::regclass AND a.attnum > 0 AND NOT a.attisdropped AND has_column_privilege('authenticated', 'public.events', a.attname, 'SELECT');
  IF v_s IS DISTINCT FROM v_t THEN RAISE EXCEPTION 'authenticated reads the wrong events columns: %', v_s; END IF;
  SELECT string_agg(a.attname, ',' ORDER BY a.attname) INTO v_s FROM pg_attribute a
   WHERE a.attrelid = 'public.events'::regclass AND a.attnum > 0 AND NOT a.attisdropped AND a.attname <> ALL (v_pub);
  SELECT string_agg(x, ',' ORDER BY x) INTO v_t FROM unnest(v_priv) x;
  IF v_s IS DISTINCT FROM v_t THEN RAISE EXCEPTION 'the private events columns are not the 13 expected: % (want %)', v_s, v_t; END IF;
  IF has_table_privilege('anon', 'public.events', 'SELECT') OR has_table_privilege('authenticated', 'public.events', 'SELECT') THEN
    RAISE EXCEPTION 'a table-level SELECT on events is back';
  END IF;
  -- events policies: the full set, printed
  SELECT count(*), string_agg(policyname || ':' || permissive || ':' || cmd, ', ' ORDER BY policyname) INTO v_n, v_s FROM pg_policies WHERE schemaname = 'public' AND tablename = 'events';
  RAISE NOTICE 'events policies: %', v_s;
  IF v_s IS DISTINCT FROM 'admin manage all events:PERMISSIVE:ALL, events_hide_nightlife:RESTRICTIVE:SELECT, events_insert_admin_only:RESTRICTIVE:INSERT, no_anon_delete_events:RESTRICTIVE:DELETE, no_anon_insert_events:RESTRICTIVE:INSERT, no_anon_update_events:RESTRICTIVE:UPDATE, read approved events:PERMISSIVE:SELECT' THEN
    RAISE EXCEPTION 'events policies are not the expected 7: %', v_s;
  END IF;
  SELECT string_agg(tgname, ', ' ORDER BY tgname) INTO v_s FROM pg_trigger WHERE tgrelid = 'public.events'::regclass AND NOT tgisinternal;
  IF v_s IS DISTINCT FROM 'ev_guard_write, events_before_delete, events_set_nightlife' THEN RAISE EXCEPTION 'events triggers: %', v_s; END IF;
  IF (SELECT pg_get_triggerdef(oid) FROM pg_trigger WHERE tgrelid = 'public.events'::regclass AND tgname = 'ev_guard_write') NOT LIKE '%BEFORE INSERT OR DELETE OR UPDATE%' THEN
    RAISE EXCEPTION 'ev_guard_write does not cover INSERT, UPDATE and DELETE';
  END IF;
  SELECT string_agg(tgname, ', ' ORDER BY tgname) INTO v_s FROM pg_trigger WHERE tgrelid = 'public.event_submissions'::regclass AND NOT tgisinternal;
  IF v_s IS DISTINCT FROM 'event_submissions_version' THEN RAISE EXCEPTION 'event_submissions triggers: %', v_s; END IF;
  IF EXISTS (SELECT 1 FROM pg_attribute WHERE attrelid = 'public.event_submissions'::regclass AND attname IN ('private_paths', 'kept_urls') AND NOT attisdropped)
     OR (SELECT count(*) FROM pg_attribute WHERE attrelid = 'public.event_submissions'::regclass AND attname IN ('photos', 'version') AND NOT attisdropped) <> 2 THEN
    RAISE EXCEPTION 'event_submissions must carry ONE ordered photos list and a version (no private_paths / kept_urls)';
  END IF;
  SELECT p.proargnames[2:13] INTO v_names FROM pg_proc p WHERE p.oid = 'public.event_public_card(uuid)'::regprocedure;
  IF v_names IS DISTINCT FROM ARRAY['id','title','start_date','end_date','location','image','category','price_text','price_from','ticket_url','going_count','ended'] THEN
    RAISE EXCEPTION 'event_public_card: the first 12 columns changed: %', v_names;
  END IF;
  IF (SELECT cardinality(p.proargnames) FROM pg_proc p WHERE p.oid = 'public.event_public_card(uuid)'::regprocedure) IS DISTINCT FROM 19 THEN
    RAISE EXCEPTION 'event_public_card must have 18 output columns';
  END IF;
  IF (SELECT count(*) FROM pg_trigger WHERE tgrelid = 'public.places'::regclass AND NOT tgisinternal AND (tgtype & 4) <> 0) IS DISTINCT FROM current_setting('mig1290.places_insert_triggers')::int THEN
    RAISE EXCEPTION 'the INSERT-trigger count on places changed (20261207 pins it)';
  END IF;
  IF (SELECT count(*) FROM pg_trigger WHERE tgrelid = 'public.places'::regclass AND NOT tgisinternal) IS DISTINCT FROM current_setting('mig1290.places_triggers')::int + 1
     OR (SELECT count(*) FROM pg_trigger WHERE tgrelid = 'public.profiles'::regclass AND NOT tgisinternal) IS DISTINCT FROM current_setting('mig1290.profiles_triggers')::int + 1
     OR (SELECT count(*) FROM pg_trigger WHERE tgrelid = 'public.content_reports'::regclass AND NOT tgisinternal) IS DISTINCT FROM current_setting('mig1290.content_reports_triggers')::int + 1 THEN
    RAISE EXCEPTION 'this file added more (or fewer) than one trigger each to places, profiles and content_reports';
  END IF;
  IF (SELECT count(*) FROM pg_policies WHERE schemaname = 'public' AND tablename = 'event_going') IS DISTINCT FROM 3 THEN RAISE EXCEPTION 'event_going lost or gained a policy'; END IF;

  -- ── the 16 new tables: RLS on, the full policy set, no client write grant ─────────────────────────
  FOREACH v_t IN ARRAY v_tables LOOP
    IF (SELECT relrowsecurity FROM pg_class WHERE oid = to_regclass('public.' || v_t)) IS DISTINCT FROM true THEN RAISE EXCEPTION 'RLS is not on for %', v_t; END IF;
    IF has_table_privilege('anon', 'public.' || v_t, 'INSERT,UPDATE,DELETE,TRUNCATE') OR has_table_privilege('authenticated', 'public.' || v_t, 'INSERT,UPDATE,DELETE,TRUNCATE') THEN
      RAISE EXCEPTION 'a client role can write %', v_t;
    END IF;
    IF has_table_privilege('anon', 'public.' || v_t, 'SELECT') AND v_t NOT IN ('app_public_config', 'event_music_genres') THEN RAISE EXCEPTION 'anon can read %', v_t; END IF;
  END LOOP;
  SELECT string_agg(tablename || '.' || policyname || ':' || permissive || ':' || cmd, ', ' ORDER BY tablename, policyname) INTO v_s
    FROM pg_policies WHERE schemaname = 'public' AND tablename = ANY (v_tables);
  RAISE NOTICE 'new-table policies: %', v_s;
  IF v_s IS DISTINCT FROM 'app_public_config.app_public_config_select:PERMISSIVE:SELECT, event_music_genres.event_music_genres_select:PERMISSIVE:SELECT, event_review_log.event_review_log_admin_select:PERMISSIVE:SELECT, event_submissions.event_submissions_admin_select:PERMISSIVE:SELECT, place_link_requests.place_link_requests_select_own:PERMISSIVE:SELECT, place_members.place_members_select_own:PERMISSIVE:SELECT' THEN
    RAISE EXCEPTION 'the policies on the new tables are not the 6 expected: %', v_s;
  END IF;
  FOREACH v_t IN ARRAY ARRAY['event_admin_settings','event_testers','place_link_codes','place_link_attempts','place_event_terms','place_event_terms_log','event_cancel_notices','event_deleted_tombstones','event_photo_moves','event_alert_state'] LOOP
    IF has_table_privilege('authenticated', 'public.' || v_t, 'SELECT') THEN RAISE EXCEPTION 'authenticated can read %', v_t; END IF;
  END LOOP;
  -- admin ids: the two own-row tables are readable by column; the admin who linked / decided is not among them (anon reads nothing of either)
  FOR r IN SELECT * FROM (VALUES ('place_members', 'linked_by'), ('place_link_requests', 'decided_by')) AS x(t, c) LOOP
    IF has_table_privilege('authenticated', 'public.' || r.t, 'SELECT') OR has_column_privilege('authenticated', 'public.' || r.t, r.c, 'SELECT')
       OR has_table_privilege('anon', 'public.' || r.t, 'SELECT') OR has_column_privilege('anon', 'public.' || r.t, r.c, 'SELECT') THEN
      RAISE EXCEPTION '% of % is readable by an app role (or a table-level SELECT is back)', r.c, r.t;
    END IF;
    SELECT count(*) FILTER (WHERE has_column_privilege('authenticated', a.attrelid, a.attname, 'SELECT')), count(*) INTO v_n, v_rows
      FROM pg_attribute a WHERE a.attrelid = to_regclass('public.' || r.t) AND a.attnum > 0 AND NOT a.attisdropped;
    RAISE NOTICE '% columns readable by authenticated: % of %', r.t, v_n, v_rows;
    IF v_n IS DISTINCT FROM v_rows - 1 THEN RAISE EXCEPTION 'authenticated must read every column of % except %: % of % readable', r.t, r.c, v_n, v_rows; END IF;
  END LOOP;

  -- ── genres: on the first run exactly the 13 seeded ones, all active, each label set exactly the nine language names; nobody writes from the app
  IF current_setting('mig1290.first_run', true) IS NOT DISTINCT FROM 'yes' AND (SELECT count(*) FROM public.event_music_genres WHERE is_active) IS DISTINCT FROM 13 THEN
    RAISE EXCEPTION 'the 13 seeded genres are not there and active';
  END IF;
  IF EXISTS (SELECT 1 FROM public.event_music_genres g WHERE NOT (g.labels ?& ARRAY['Turkish','English','German','French','Spanish','Russian','Greek','Arabic','Persian'])
             OR g.labels - ARRAY['Turkish','English','German','French','Spanish','Russian','Greek','Arabic','Persian'] <> '{}'::jsonb) THEN
    RAISE EXCEPTION 'a genre label set is not exactly the nine language names';
  END IF;
  IF has_table_privilege('anon', 'public.event_music_genres', 'SELECT') IS DISTINCT FROM true OR has_table_privilege('authenticated', 'public.event_music_genres', 'SELECT') IS DISTINCT FROM true
     OR NOT has_table_privilege('service_role', 'public.event_music_genres', 'SELECT') THEN
    RAISE EXCEPTION 'the genre table must be readable by anon, authenticated and service_role';
  END IF;

  -- ── functions: who may execute what, read from the catalog ─────────────────────────────────────────
  FOR r IN SELECT p.oid::regprocedure AS sig, p.proname, p.pronamespace::regnamespace::text AS ns FROM pg_proc p
            WHERE (p.pronamespace = 'public'::regnamespace AND p.proname = ANY (v_pubfn || ARRAY['event_review_alerts','event_draft_heads_up','can_see_nightlife','i_am_event_tester','event_link_status']))
               OR (p.pronamespace = 'private'::regnamespace AND p.proname = ANY (v_privfn)) LOOP
    IF r.ns = 'private' THEN
      IF has_function_privilege('anon', r.sig, 'EXECUTE') OR has_function_privilege('authenticated', r.sig, 'EXECUTE') OR has_function_privilege('service_role', r.sig, 'EXECUTE') THEN
        RAISE EXCEPTION 'private function % is executable by an API role', r.sig;
      END IF;
    ELSIF r.proname IN ('event_review_alerts', 'event_draft_heads_up') THEN
      IF has_function_privilege('anon', r.sig, 'EXECUTE') OR has_function_privilege('authenticated', r.sig, 'EXECUTE') OR NOT has_function_privilege('service_role', r.sig, 'EXECUTE') THEN
        RAISE EXCEPTION 'timer % must be service_role only', r.sig;
      END IF;
    ELSIF r.proname IN ('can_see_nightlife', 'i_am_event_tester', 'event_link_status') THEN
      IF NOT (has_function_privilege('anon', r.sig, 'EXECUTE') AND has_function_privilege('authenticated', r.sig, 'EXECUTE')) THEN RAISE EXCEPTION '% must be callable by anyone', r.sig; END IF;
    ELSE
      IF has_function_privilege('anon', r.sig, 'EXECUTE') OR NOT has_function_privilege('authenticated', r.sig, 'EXECUTE') THEN RAISE EXCEPTION '% must be authenticated-only', r.sig; END IF;
    END IF;
  END LOOP;
  SELECT count(*) INTO v_n FROM pg_proc p WHERE (p.pronamespace = 'public'::regnamespace AND p.proname = ANY (v_pubfn || ARRAY['event_review_alerts','event_draft_heads_up','can_see_nightlife','i_am_event_tester','event_link_status']))
                                             OR (p.pronamespace = 'private'::regnamespace AND p.proname = ANY (v_privfn));
  RAISE NOTICE 'functions of this file found: %', v_n;
  IF v_n IS DISTINCT FROM 44 + 5 + 33 THEN RAISE EXCEPTION 'expected 82 functions of this file, found %', v_n; END IF;
  -- the photo lock, the venue copy, the notice recipient and the source guard are in the installed bodies (shapes, anchored to code)
  IF (SELECT count(*) FROM pg_constraint WHERE conrelid = 'public.event_submissions'::regclass AND conname = 'event_submissions_etags_check') <> 1
     OR NOT EXISTS (SELECT 1 FROM pg_attribute WHERE attrelid = 'public.event_submissions'::regclass AND attname = 'private_object_etags' AND NOT attisdropped) THEN
    RAISE EXCEPTION 'event_submissions: private_object_etags or its cardinality CHECK is missing';
  END IF;
  IF (SELECT p.prosrc FROM pg_proc p WHERE p.oid = to_regprocedure('public.approve_event_submission(uuid,integer)')) !~ 'o\.metadata ->> ''eTag'' INTO v_oid, v_etag'
     OR (SELECT p.prosrc FROM pg_proc p WHERE p.oid = to_regprocedure('public.approve_event_submission(uuid,integer)')) !~ 'RAISE EXCEPTION ''PHOTO_CHANGED'''
     OR (SELECT p.prosrc FROM pg_proc p WHERE p.oid = to_regprocedure('public.approve_event_submission(uuid,integer)')) ~ 'FROM public\.places WHERE id = s\.place_id'
     OR (SELECT p.prosrc FROM pg_proc p WHERE p.oid = to_regprocedure('public.approve_event_submission(uuid,integer)')) !~ 'private\.notice_recipient\(s\.owner_place_id, s\.author_id\)' THEN
    RAISE EXCEPTION 'approve_event_submission is not the round-5 body (eTag check, stored venue, notice recipient)';
  END IF;
  IF (SELECT p.prosrc FROM pg_proc p WHERE p.oid = to_regprocedure('public.event_submission_path_ok(text,text)')) !~ 'current_setting\(''storage\.operation'', true\)'
     OR (SELECT p.prosrc FROM pg_proc p WHERE p.oid = to_regprocedure('public.event_submission_path_ok(text,text)')) !~ '\|\| ''/%''\) < 200' THEN
    RAISE EXCEPTION 'event_submission_path_ok lost the signed-upload door or the 200-file cap';
  END IF;
  IF (SELECT p.prosrc FROM pg_proc p WHERE p.oid = to_regprocedure('public.ev_guard_write()')) !~ 'NEW\.source IS DISTINCT FROM OLD\.source' THEN
    RAISE EXCEPTION 'ev_guard_write does not refuse a source change on an organiser row';
  END IF;
  -- every replaced body carries the marker
  FOR r IN SELECT unnest(ARRAY['public.event_public_card(uuid)', 'public.event_going_count(uuid)', 'public.event_going_counts(uuid[])', 'public.my_event_plans()',
      'public.explore_category_counts()', 'public.check_in(uuid,double precision,double precision,double precision)',
      'public.get_checkin_feed(uuid,timestamptz,uuid,integer,text)', 'public.auto_hide_reported_content()']) AS sig LOOP
    IF (SELECT prosrc NOT LIKE '%-- organiser (20261290)%' FROM pg_proc WHERE oid = to_regprocedure(r.sig)) THEN RAISE EXCEPTION '% was not replaced', r.sig; END IF;
  END LOOP;
  -- the report trigger path still holds the writer shapes 20261286 counts: no hidden_ write added to the eight tables, events is not one of them
  IF (SELECT prosrc FROM pg_proc WHERE oid = 'public.auto_hide_reported_content()'::regprocedure) !~ 'UPDATE events SET hidden_at = now\(\), hidden_reason = ''auto_reports'', hide_count' THEN
    RAISE EXCEPTION 'the event branch of auto_hide_reported_content is not the expected statement';
  END IF;
  IF (SELECT prosrc FROM pg_proc WHERE oid = 'public.auto_hide_reported_content()'::regprocedure) !~ 'FROM events ev0 WHERE ev0\.id = NEW\.content_id FOR UPDATE' THEN
    RAISE EXCEPTION 'the event branch of auto_hide_reported_content does not lock the event row before counting';
  END IF;
  IF EXISTS (SELECT 1 FROM pg_proc WHERE oid IN ('public.event_review_alerts()'::regprocedure, 'private.event_draft_heads_up_at(timestamptz)'::regprocedure)
                                    AND (prosrc ~ 'WHEN OTHERS THEN NULL' OR prosrc NOT LIKE '%RAISE WARNING%')) THEN
    RAISE EXCEPTION 'a timer swallows a recipient failure silently';
  END IF;

  -- ── storage ───────────────────────────────────────────────────────────────────────────────────────
  IF (SELECT public FROM storage.buckets WHERE id = 'event-submissions') IS DISTINCT FROM false THEN RAISE EXCEPTION 'event-submissions must be a private bucket'; END IF;
  SELECT count(*) INTO v_n FROM pg_policies WHERE schemaname = 'storage' AND tablename = 'objects';
  IF v_n IS DISTINCT FROM current_setting('mig1290.storage_policies')::int + 5 THEN RAISE EXCEPTION 'storage.objects has % policies, expected % + 5', v_n, current_setting('mig1290.storage_policies'); END IF;
  SELECT count(*) INTO v_n FROM pg_policies WHERE schemaname = 'storage' AND tablename = 'objects'
     AND policyname IN ('event_submissions_insert', 'event_submissions_select', 'event_submissions_delete', 'event_submissions_admin_move', 'event_images_admin_unpublish')
     AND (coalesce(qual, '') || coalesce(with_check, '')) ~ '(place-photos|place-submissions|marketplace-photos|photo-quarantine)';
  IF v_n <> 0 THEN RAISE EXCEPTION 'a storage policy of this file names a place or marketplace bucket (20261265 counts those)'; END IF;

  -- ── constraints, settings, registry ──────────────────────────────────────────────────────────────
  SELECT pg_get_constraintdef(oid) INTO v_s FROM pg_constraint WHERE conname = 'content_reports_content_type_check' AND conrelid = 'public.content_reports'::regclass;
  IF v_s NOT LIKE '%''event''%' OR (SELECT count(*) FROM regexp_matches(v_s, '''[a-z_]+''::text', 'g')) <> 10 THEN RAISE EXCEPTION 'content_reports CHECK is not the 10 values: %', v_s; END IF;
  SELECT pg_get_constraintdef(oid) INTO v_s FROM pg_constraint WHERE conname = 'notifications_type_check' AND conrelid = 'public.notifications'::regclass;
  IF v_s NOT LIKE '%''event_draft''%' OR v_s NOT LIKE '%''admin_alert''%' THEN RAISE EXCEPTION 'notifications_type_check lost a type: %', v_s; END IF;
  IF (SELECT write_mode || '/' || nightlife_gate FROM public.event_admin_settings WHERE id) IS DISTINCT FROM 'testers/off' AND current_setting('mig1290.first_run', true) IS NOT DISTINCT FROM 'yes' THEN
    RAISE EXCEPTION 'settings do not start at testers/off';
  END IF;
  -- the approval lock: column, default, constraint, value, and the check at the top of approve_event_submission (read from the live body)
  IF NOT EXISTS (SELECT 1 FROM pg_attribute a JOIN pg_attrdef d ON d.adrelid = a.attrelid AND d.adnum = a.attnum
                  WHERE a.attrelid = 'public.event_admin_settings'::regclass AND a.attname = 'approvals_open' AND a.attnotnull AND NOT a.attisdropped
                    AND a.atttypid = 'boolean'::regtype AND pg_get_expr(d.adbin, d.adrelid) = 'false') THEN
    RAISE EXCEPTION 'event_admin_settings.approvals_open is not boolean NOT NULL DEFAULT false';
  END IF;
  SELECT s.approvals_open INTO v_b FROM public.event_admin_settings s WHERE s.id;
  SELECT pg_get_constraintdef(c.oid), c.convalidated INTO v_t, v_cv FROM pg_constraint c
   WHERE c.conrelid = 'public.event_admin_settings'::regclass AND c.conname = 'event_admin_settings_approvals_locked';
  RAISE NOTICE 'approval lock: value %, constraint % (validated %)', v_b, coalesce(v_t, '(absent: opened by a later migration)'), v_cv;
  -- locked = value false AND exactly CHECK ((NOT approvals_open)) and validated: any other check on that column (IS NOT NULL ...) does not hold it shut
  IF (v_b IS NOT DISTINCT FROM false OR current_setting('mig1290.first_run', true) IS NOT DISTINCT FROM 'yes')
     AND (v_b IS DISTINCT FROM false OR v_t IS DISTINCT FROM 'CHECK ((NOT approvals_open))' OR v_cv IS NOT TRUE) THEN
    RAISE EXCEPTION 'the approval lock is not on (value %, constraint %, validated %)', v_b, v_t, v_cv;
  END IF;
  IF v_b IS NOT DISTINCT FROM true AND v_t IS NOT NULL THEN RAISE EXCEPTION 'approvals_open is true with its constraint still there'; END IF;
  SELECT p.prosrc INTO v_t FROM pg_proc p WHERE p.oid = to_regprocedure('public.approve_event_submission(uuid,integer)');
  IF v_t IS NULL OR position('IS NOT TRUE THEN RAISE EXCEPTION ''APPROVALS_LOCKED''' IN v_t) = 0 OR position('approvals_open' IN v_t) NOT BETWEEN 1 AND position('APPROVALS_LOCKED' IN v_t)
     OR position('APPROVALS_LOCKED' IN v_t) > position('FOR UPDATE' IN v_t) OR position('APPROVALS_LOCKED' IN v_t) > position('FROM public.event_submissions' IN v_t) THEN
    RAISE EXCEPTION 'approve_event_submission does not check the approval lock before it reads or locks anything';
  END IF;
  -- the emergency stop blocks adding and editing, never cancelling. ALLOWLIST: exactly ONE function is named organiser_gate in public + private; across
  -- every OTHER function there (only the gate's own oid is left out) every organiser_gate(...) call, comments stripped, has exactly the argument text
  -- '' or 'true'; 'true, true' only in cancel_my_event. Any other spelling (named, TRUE, NOT false, NULL, a quoted name) fails: a call this check cannot
  -- read is a call it refuses. No body may mention the gate inside a comment or a string that looks like one (the count of mentions must be the same
  -- before and after the comments are stripped), and no function with a SQL-standard body (prosqlbody) may depend on the gate. Defaults both false.
  SELECT pg_get_function_arguments(to_regprocedure('private.organiser_gate(boolean,boolean)')) INTO v_s;
  IF v_s IS DISTINCT FROM 'p_allow_banned boolean DEFAULT false, p_ignore_switch boolean DEFAULT false' THEN
    RAISE EXCEPTION 'organiser_gate allowlist broken: arguments are not (p_allow_banned false, p_ignore_switch false): %', v_s;
  END IF;
  SELECT count(*) INTO v_n FROM pg_proc p WHERE p.proname = 'organiser_gate' AND p.pronamespace IN ('public'::regnamespace, 'private'::regnamespace);
  IF v_n <> 1 THEN RAISE EXCEPTION 'organiser_gate allowlist broken: % functions are named organiser_gate in public and private (want exactly 1)', v_n; END IF;
  SELECT count(*) INTO v_n FROM pg_proc p JOIN pg_depend d ON d.classid = 'pg_proc'::regclass AND d.objid = p.oid AND d.refclassid = 'pg_proc'::regclass
   WHERE d.refobjid = to_regprocedure('private.organiser_gate(boolean,boolean)')::oid AND p.prosqlbody IS NOT NULL;
  IF v_n <> 0 THEN RAISE EXCEPTION 'organiser_gate allowlist broken: % function(s) with a SQL-standard body depend on the gate (their calls cannot be read)', v_n; END IF;
  WITH src AS (
    SELECT p.proname AS n, p.prosrc AS raw, regexp_replace(regexp_replace(p.prosrc, '/\*.*?\*/', '', 'g'), '--[^\n]*', '', 'g') AS b
      FROM pg_proc p WHERE p.pronamespace IN ('public'::regnamespace, 'private'::regnamespace)
       AND p.oid IS DISTINCT FROM to_regprocedure('private.organiser_gate(boolean,boolean)')::oid),
  calls AS (
    SELECT src.n, btrim(regexp_replace(m[1], '\s*,\s*', ', ', 'g')) AS a FROM src, regexp_matches(src.b, 'organiser_gate\s*\(([^)]*)\)', 'gi') m)
  SELECT (SELECT string_agg(DISTINCT c.n || '(' || c.a || ')', '; ' ORDER BY c.n || '(' || c.a || ')') FROM calls c
           WHERE NOT (c.a IN ('', 'true') OR (c.a = 'true, true' AND c.n = 'cancel_my_event'))),
         (SELECT count(*) FROM calls c WHERE c.n = 'cancel_my_event' AND c.a = 'true, true'),
         (SELECT count(*) FROM src, regexp_matches(src.b, 'organiser_gate', 'gi')) - (SELECT count(*) FROM calls),
         (SELECT count(*) FROM src, regexp_matches(src.raw, 'organiser_gate', 'gi')) - (SELECT count(*) FROM src, regexp_matches(src.b, 'organiser_gate', 'gi'))
    INTO v_s, v_n, v_rows, v_cm;
  RAISE NOTICE 'organiser_gate calls outside the allowlist: %', coalesce(v_s, '(none)');
  IF v_s IS NOT NULL OR v_n <> 1 OR v_rows <> 0 OR v_cm <> 0 THEN
    RAISE EXCEPTION 'organiser_gate allowlist broken: outside it [%], cancel_my_event true-true calls %, mentions not read as a call %, mentions hidden in comments %', v_s, v_n, v_rows, v_cm;
  END IF;
  IF (SELECT count(*) FROM public.event_admin_settings) <> 1 OR (SELECT count(*) FROM public.event_alert_state) <> 1 THEN RAISE EXCEPTION 'a one-row table is not one row'; END IF;
  IF EXISTS (SELECT 1 FROM public.app_public_config WHERE key = 'ada_whatsapp') AND current_setting('mig1290.first_run', true) IS NOT DISTINCT FROM 'yes' THEN
    RAISE EXCEPTION 'the whatsapp row must be absent until an admin enters it';
  END IF;
  SELECT string_agg(key, ',' ORDER BY key) INTO v_s FROM public.data_jobs WHERE key IN ('event-review-alerts', 'event-draft-heads-up');
  IF v_s IS DISTINCT FROM 'event-draft-heads-up,event-review-alerts' THEN RAISE EXCEPTION 'data_jobs rows: %', v_s; END IF;
  SELECT string_agg(jobname || ' ' || schedule, ', ' ORDER BY jobname) INTO v_s FROM cron.job WHERE jobname IN ('event-review-alerts', 'event-draft-heads-up');
  IF v_s IS DISTINCT FROM 'event-draft-heads-up 0 8,9 * * *, event-review-alerts */5 * * * *' THEN RAISE EXCEPTION 'cron jobs: %', v_s; END IF;

  -- ── nightlife: the stored mark equals the rule on every row; the backfill touched nothing else ─────
  SELECT count(*) INTO v_n FROM public.events e WHERE e.is_nightlife IS DISTINCT FROM private.compute_is_nightlife(e.category, e.place_id, e.location, e.nightlife_override);
  RAISE NOTICE 'nightlife mismatch count: %', v_n;
  IF v_n <> 0 THEN RAISE EXCEPTION 'is_nightlife does not match the rule on % rows', v_n; END IF;
  IF (SELECT md5(coalesce(string_agg(id::text || coalesce(updated_at::text, '') || coalesce(last_seen_at::text, ''), ',' ORDER BY id), '')) FROM public.events)
       IS DISTINCT FROM current_setting('mig1290.events_stamp') THEN
    RAISE EXCEPTION 'the is_nightlife backfill changed updated_at or last_seen_at of an event (it must not)';
  END IF;

  -- ── behaviour that needs no account, in a subtransaction rolled back by a sentinel ───────────────────
  BEGIN
    -- the importer path: service_role insert and update of a Gişe-shaped row works and gets its mark from the category
    SET LOCAL ROLE service_role;
    INSERT INTO public.events (title, description, start_date, location, category, source, external_id, status, price_text, organizer_name, last_seen_at)
    VALUES ('zz-verify-import', 'd', now() + interval '3 days', 'zz', 'nightlife', 'gisekibris', 'zz-verify-1', 'approved', 'free', 'zz', now());
    UPDATE public.events SET title = 'zz-verify-import-2', last_seen_at = now() WHERE external_id = 'zz-verify-1' AND source = 'gisekibris';
    IF NOT FOUND THEN RAISE EXCEPTION 'importer UPDATE found no row'; END IF;
    RESET ROLE;
    SET LOCAL ROLE postgres;
    IF (SELECT is_nightlife FROM public.events WHERE external_id = 'zz-verify-1') IS DISTINCT FROM true THEN RAISE EXCEPTION 'importer row has no nightlife mark'; END IF;
    -- a signed-in non-admin (random id, a customer by absence from profiles) cannot write events
    PERFORM set_config('request.jwt.claims', '{"sub":"00000000-0000-4000-8000-0000000000ff","role":"authenticated"}', true);
    SET LOCAL ROLE authenticated;
    BEGIN
      INSERT INTO public.events (title, start_date, status, organizer_name) VALUES ('zz-verify-customer', now(), 'draft', 'zz');
      RAISE EXCEPTION 'a non-admin could INSERT an event';
    EXCEPTION WHEN insufficient_privilege OR raise_exception OR check_violation OR not_null_violation THEN
      IF SQLERRM LIKE 'a non-admin could%' THEN RAISE; END IF;
    END;
    BEGIN
      UPDATE public.events SET title = 'zz-hijack' WHERE external_id = 'zz-verify-1';
      GET DIAGNOSTICS v_n = ROW_COUNT;
      IF v_n <> 0 THEN RAISE EXCEPTION 'a non-admin could UPDATE an event'; END IF;
    EXCEPTION WHEN insufficient_privilege OR raise_exception THEN
      IF SQLERRM LIKE 'a non-admin could%' THEN RAISE; END IF;
    END;
    RESET ROLE;
    SET LOCAL ROLE postgres;
    RAISE EXCEPTION 'verification sentinel' USING ERRCODE = 'AD001';
  EXCEPTION WHEN SQLSTATE 'AD001' THEN v_rolled := true;
  END;
  IF NOT v_rolled THEN RAISE EXCEPTION 'the verification sentinel did not fire'; END IF;
  IF EXISTS (SELECT 1 FROM public.events WHERE external_id = 'zz-verify-1') THEN RAISE EXCEPTION 'a verification row survived the rollback'; END IF;
  RAISE NOTICE '20261290 verification: all structural checks passed';
END $$;
-- ── the accounts the structure checks above cannot reach: temporary fabricated accounts (random ids, e-mails at example.invalid; an admin,
-- three adult customers, a known minor, an account with no date of birth; a "guest" is an adult's id carrying the anonymous claim), driven
-- through the real functions under the real roles, then rolled back by a sentinel (SQLSTATE AD001). Pattern: 20261286's self-test. Every
-- denial has a positive control. Nothing printed is an id or a total. The write mode starts at testers, so the accounts that write are
-- added to the tester list inside the rolled-back block.
DO $acct$
DECLARE
  uAdm uuid := gen_random_uuid(); uA uuid := gen_random_uuid(); uB uuid := gen_random_uuid(); uC uuid := gen_random_uuid();
  uMin uuid := gen_random_uuid(); uNod uuid := gen_random_uuid();
  v_all uuid[]; v_nil uuid := '99999999-9999-4999-8999-999999999999';
  cl_adm text; cl_gadm text; cl_a text; cl_g text; cl_b text; cl_min text; cl_nod text;
  v_plc uuid := gen_random_uuid(); v_ev1 uuid := gen_random_uuid(); v_up uuid := gen_random_uuid(); v_past uuid := gen_random_uuid();
  v_gis uuid := gen_random_uuid(); v_draft uuid := gen_random_uuid(); v_org uuid := gen_random_uuid();
  v_writes text[]; v_admins text[];
  r record; v_err text; v_rows int; v_bool boolean; v_ok boolean; v_n int := 0; v_n0 int; v_rolled boolean := false; v_wm text; v_mode0 text; v_chk boolean; v_open boolean; v_sub uuid := gen_random_uuid(); v_h text;
BEGIN
  v_all := ARRAY[uAdm, uA, uB, uC, uMin, uNod];
  cl_adm  := json_build_object('sub', uAdm, 'role', 'authenticated')::text;
  cl_gadm := json_build_object('sub', uAdm, 'role', 'authenticated', 'is_anonymous', true)::text;
  cl_a    := json_build_object('sub', uA, 'role', 'authenticated')::text;
  cl_g    := json_build_object('sub', uA, 'role', 'authenticated', 'is_anonymous', true)::text;
  cl_b    := json_build_object('sub', uB, 'role', 'authenticated')::text;
  cl_min  := json_build_object('sub', uMin, 'role', 'authenticated')::text;
  cl_nod  := json_build_object('sub', uNod, 'role', 'authenticated')::text;
  v_writes := ARRAY[
    'SELECT public.save_event_draft(NULL, ''{"title":"abc"}''::jsonb)', format('SELECT public.submit_event(%L)', v_nil),
    format('SELECT public.start_event_edit(%L)', v_nil), format('SELECT public.cancel_my_event(%L)', v_nil),
    format('SELECT public.withdraw_event_submission(%L)', v_nil), format('SELECT public.delete_my_draft(%L)', v_nil),
    format('SELECT public.copy_event(%L)', v_nil), 'SELECT public.redeem_place_link_code(''ABCDEFGHJK'')',
    format('SELECT public.request_place_link(%L)', v_nil), format('SELECT public.unlink_my_place(%L)', v_nil),
    'SELECT public.set_organizer_name(''Zz Name'')', 'SELECT public.accept_organiser_terms(''2026-12-15'')', 'SELECT public.confirm_nightlife_age()'];
  v_admins := ARRAY[
    format('SELECT public.approve_event_submission(%L, 1)', v_nil), format('SELECT public.request_event_fix(%L, ''[]''::jsonb, 1)', v_nil),
    format('SELECT public.remove_event(%L, ''zz_reason'')', v_nil), format('SELECT public.restore_hidden_event(%L)', v_nil),
    format('SELECT public.admin_event_delete_count(%L)', v_nil), 'SELECT public.admin_event_review_queue()', 'SELECT public.admin_hidden_events()',
    format('SELECT public.admin_event_flags(ARRAY[%L]::uuid[])', v_nil), format('SELECT public.create_place_link_code(%L)', v_nil),
    format('SELECT public.admin_link_place(%L, %L)', v_nil, v_nil), format('SELECT public.admin_unlink_place(%L)', v_nil),
    format('SELECT public.set_place_terms(%L, true, 1, false)', v_nil), 'SELECT public.set_event_admin_settings(NULL, NULL, NULL, NULL, NULL)',
    format('SELECT public.admin_delete_event(%L, ''zz reason'')', v_nil), format('SELECT public.set_nightlife_override(%L, true)', v_nil),
    'SELECT public.admin_event_settings()', format('SELECT public.admin_set_event_genre(%L, NULL)', v_nil),
    'SELECT public.admin_save_music_genre(''zz_selftest'', 1, false, ''{}''::jsonb)'];

  SELECT write_mode INTO v_mode0 FROM public.event_admin_settings WHERE id;
  BEGIN
    PERFORM set_config('request.jwt.claims', '', true);
    EXECUTE 'SET LOCAL ROLE postgres';
    -- the checks below assume the first-apply state (testers + the four listed testers): a re-run while write_mode is 'off' or 'all' must not fail with a misleading refusal.
    -- The change is inside the block the sentinel rolls back, and read back after it.
    UPDATE public.event_admin_settings SET write_mode = 'testers' WHERE id;
    INSERT INTO auth.users (id, email, is_anonymous)
      SELECT x, 'selftest-organiser-' || x::text || '@example.invalid', false FROM unnest(v_all) x;
    INSERT INTO public.profiles (id, role) SELECT x, 'customer' FROM unnest(v_all) x ON CONFLICT (id) DO NOTHING;
    UPDATE public.profiles SET role = 'admin' WHERE id = uAdm;
    UPDATE public.profiles SET date_of_birth = (now() - interval '30 years')::date WHERE id IN (uAdm, uA, uB, uC);
    UPDATE public.profiles SET date_of_birth = (now() - interval '16 years')::date WHERE id = uMin;
    IF (SELECT count(*) FROM public.profiles WHERE id = ANY (v_all)) <> 6 OR (SELECT count(*) FROM public.profiles WHERE id = uAdm AND role = 'admin') <> 1
       OR (SELECT count(*) FROM public.profiles WHERE id IN (uA, uB, uC, uAdm) AND date_of_birth IS NOT NULL) <> 4
       OR (SELECT count(*) FROM public.profiles WHERE id = uNod AND date_of_birth IS NOT NULL) <> 0 THEN
      RAISE EXCEPTION 'ORGANISER_SELFTEST: the fabricated accounts did not land';
    END IF;
    INSERT INTO public.event_testers (user_id) VALUES (uA), (uB), (uMin), (uNod);
    INSERT INTO public.places (id, category, name, region, status, submitted_by) VALUES (v_plc, 'museum', 'Zz organiser selftest place', 'nicosia', 'active', uAdm);
    INSERT INTO public.events (id, organizer_name, title, start_date, status, source) VALUES (v_ev1, 'zz', 'zz organiser selftest event', now() + interval '3 days', 'pending', 'manual');
    INSERT INTO public.event_submissions (id, author_id, kind, state, title) VALUES (v_draft, uA, 'new', 'draft', 'zz organiser selftest draft');
    INSERT INTO public.events (id, organizer_id, organizer_name, title, start_date, status, source) VALUES (v_org, uB, 'zz', 'zz organiser selftest organiser row', now() + interval '3 days', 'approved', 'organizer');

    FOR r IN
      SELECT * FROM (
        -- 1. a customer's direct write to events is refused even after setting every app.* setting there is; the admin's old direct writes are the positive control
        SELECT 'customer UPDATE on events (app settings set)'::text AS lbl, cl_a AS claims, 'authenticated'::text AS rl,
               format('UPDATE public.events SET title = ''zz'' WHERE id = %L', v_ev1) AS stmt, 'refuse'::text AS want, ''::text AS frag
        UNION ALL SELECT 'customer INSERT on events', cl_a, 'authenticated',
               'INSERT INTO public.events (organizer_name, title, start_date, status) VALUES (''zz'', ''zz'', now(), ''approved'')', 'refuse', ''
        UNION ALL SELECT 'customer DELETE on events', cl_a, 'authenticated', format('DELETE FROM public.events WHERE id = %L', v_ev1), 'refuse', ''
        UNION ALL SELECT 'guest-admin UPDATE on events', cl_gadm, 'authenticated', format('UPDATE public.events SET status = ''rejected'' WHERE id = %L', v_ev1), 'refuse', ''
        UNION ALL SELECT 'admin direct hide is RPC only', cl_adm, 'authenticated', format('UPDATE public.events SET hidden_at = now() WHERE id = %L', v_ev1), 'refuse', 'RPC'
        UNION ALL SELECT 'admin direct is_test is RPC only', cl_adm, 'authenticated', format('UPDATE public.events SET is_test = true WHERE id = %L', v_ev1), 'refuse', 'RPC'
        UNION ALL SELECT 'admin direct performers is RPC only', cl_adm, 'authenticated', format('UPDATE public.events SET performers = ARRAY[''zz''] WHERE id = %L', v_ev1), 'refuse', 'RPC'
        UNION ALL SELECT 'admin direct genre is RPC only', cl_adm, 'authenticated', format('UPDATE public.events SET music_genre = ''rock'' WHERE id = %L', v_ev1), 'refuse', 'RPC'
        UNION ALL SELECT 'admin direct notify_followers is RPC only', cl_adm, 'authenticated', format('UPDATE public.events SET notify_followers = true WHERE id = %L', v_ev1), 'refuse', 'RPC'
        UNION ALL SELECT 'admin direct first_approved_at is RPC only', cl_adm, 'authenticated', format('UPDATE public.events SET first_approved_at = now() WHERE id = %L', v_ev1), 'refuse', 'RPC'
        UNION ALL SELECT 'POSITIVE: admin direct status change (AdminScreen)', cl_adm, 'authenticated', format('UPDATE public.events SET status = ''approved'' WHERE id = %L', v_ev1), 'allow', ''
        UNION ALL SELECT 'POSITIVE: admin direct category change', cl_adm, 'authenticated', format('UPDATE public.events SET category = ''arts'' WHERE id = %L', v_ev1), 'allow', ''
        UNION ALL SELECT 'POSITIVE: admin direct rejection', cl_adm, 'authenticated', format('UPDATE public.events SET status = ''rejected'', rejection_reason = ''zz'' WHERE id = %L', v_ev1), 'allow', ''
        -- an ORGANISER row: the decisions go through the RPCs, so a direct status or rejection_reason write (the AdminScreen buttons) is refused; its category is not
        UNION ALL SELECT 'admin direct status on an organiser row is RPC only', cl_adm, 'authenticated', format('UPDATE public.events SET status = ''cancelled'' WHERE id = %L', v_org), 'refuse', 'RPC'
        UNION ALL SELECT 'admin direct rejection_reason on an organiser row is RPC only', cl_adm, 'authenticated', format('UPDATE public.events SET rejection_reason = ''zz'' WHERE id = %L', v_org), 'refuse', 'RPC'
        UNION ALL SELECT 'POSITIVE: admin direct category change on an organiser row', cl_adm, 'authenticated', format('UPDATE public.events SET category = ''arts'' WHERE id = %L', v_org), 'allow', ''
        -- 2. a guest claim on an adult id is refused on EVERY organiser write; the same id without the claim is not refused as a guest
        UNION ALL SELECT 'guest claim: ' || w, cl_g, 'authenticated', w, 'refuse', 'AUTH_REQUIRED' FROM unnest(v_writes) w
        UNION ALL SELECT 'POSITIVE same id, no claim: ' || w, cl_a, 'authenticated', w, 'notfrag', 'AUTH_REQUIRED' FROM unnest(v_writes) w
        -- the admin RPCs: the guest claim on the admin's id, and a plain customer, are refused; the admin is not
        UNION ALL SELECT 'guest-admin claim: ' || w, cl_gadm, 'authenticated', w, 'refuse', 'ADMIN_ONLY' FROM unnest(v_admins) w
        UNION ALL SELECT 'customer: ' || w, cl_a, 'authenticated', w, 'refuse', 'ADMIN_ONLY' FROM unnest(v_admins) w
        UNION ALL SELECT 'POSITIVE admin: ' || w, cl_adm, 'authenticated', w, 'notfrag', 'ADMIN_ONLY' FROM unnest(v_admins) w
        -- 3. a known minor and an account with no date of birth are refused on add / copy / link; an adult is not
        UNION ALL SELECT 'minor save', cl_min, 'authenticated', 'SELECT public.save_event_draft(NULL, ''{"title":"abc"}''::jsonb)', 'refuse', 'ADULT_ONLY'
        UNION ALL SELECT 'no-DOB save', cl_nod, 'authenticated', 'SELECT public.save_event_draft(NULL, ''{"title":"abc"}''::jsonb)', 'refuse', 'ADULT_ONLY'
        UNION ALL SELECT 'minor copy', cl_min, 'authenticated', format('SELECT public.copy_event(%L)', v_nil), 'refuse', 'ADULT_ONLY'
        UNION ALL SELECT 'no-DOB copy', cl_nod, 'authenticated', format('SELECT public.copy_event(%L)', v_nil), 'refuse', 'ADULT_ONLY'
        UNION ALL SELECT 'minor link', cl_min, 'authenticated', format('SELECT public.request_place_link(%L)', v_plc), 'refuse', 'ADULT_ONLY'
        UNION ALL SELECT 'no-DOB link', cl_nod, 'authenticated', format('SELECT public.request_place_link(%L)', v_plc), 'refuse', 'ADULT_ONLY'
        UNION ALL SELECT 'POSITIVE adult save', cl_a, 'authenticated', 'SELECT public.save_event_draft(NULL, ''{"title":"abc"}''::jsonb)', 'allow', ''
        UNION ALL SELECT 'POSITIVE adult copy gets past the age gate', cl_a, 'authenticated', format('SELECT public.copy_event(%L)', v_nil), 'notfrag', 'ADULT_ONLY'
        UNION ALL SELECT 'POSITIVE adult link request', cl_a, 'authenticated', format('SELECT public.request_place_link(%L)', v_plc), 'allow', ''
        -- 4. another customer cannot see or write my draft
        UNION ALL SELECT 'other customer cannot edit my draft', cl_b, 'authenticated', format('SELECT public.save_event_draft(%L, ''{"title":"hijack"}''::jsonb)', v_draft), 'refuse', 'NOT_FOUND'
        UNION ALL SELECT 'other customer cannot send my draft', cl_b, 'authenticated', format('SELECT public.submit_event(%L)', v_draft), 'refuse', 'NOT_FOUND'
        UNION ALL SELECT 'other customer cannot delete my draft', cl_b, 'authenticated', format('SELECT public.delete_my_draft(%L)', v_draft), 'refuse', 'NOT_FOUND'
        UNION ALL SELECT 'other customer does not list my draft', cl_b, 'authenticated',
               format('SELECT NOT EXISTS (SELECT 1 FROM jsonb_array_elements(public.my_event_submissions()) x WHERE x ->> ''id'' = %L)', v_draft::text), 'true', ''
        UNION ALL SELECT 'other customer reads no submission row', cl_b, 'authenticated', 'SELECT count(*) = 0 FROM public.event_submissions', 'true', ''
        UNION ALL SELECT 'POSITIVE the owner lists it', cl_a, 'authenticated',
               format('SELECT EXISTS (SELECT 1 FROM jsonb_array_elements(public.my_event_submissions()) x WHERE x ->> ''id'' = %L)', v_draft::text), 'true', ''
        UNION ALL SELECT 'POSITIVE the owner edits it', cl_a, 'authenticated', format('SELECT public.save_event_draft(%L, ''{"title":"zz mine"}''::jsonb)', v_draft), 'allow', ''
        UNION ALL SELECT 'POSITIVE an admin reads submission rows', cl_adm, 'authenticated', 'SELECT count(*) >= 1 FROM public.event_submissions', 'true', ''
        UNION ALL SELECT 'cancel notices unreadable as a customer', cl_a, 'authenticated', 'SELECT count(*) FROM public.event_cancel_notices', 'refuse', ''
        UNION ALL SELECT 'POSITIVE cancel notices readable as service_role', '', 'service_role', 'SELECT count(*) FROM public.event_cancel_notices', 'allow', ''
        -- the genre table: anyone reads every row; nobody writes it from the app
        UNION ALL SELECT 'genres: a customer cannot INSERT', cl_a, 'authenticated', 'INSERT INTO public.event_music_genres (key, sort_order, labels) VALUES (''zz_selftest'', 1, ''{}''::jsonb)', 'refuse', ''
        UNION ALL SELECT 'genres: a customer cannot UPDATE', cl_a, 'authenticated', 'UPDATE public.event_music_genres SET is_active = false', 'refuse', ''
        UNION ALL SELECT 'genres: an ADMIN cannot write the table directly either', cl_adm, 'authenticated', 'UPDATE public.event_music_genres SET is_active = false', 'refuse', ''
        UNION ALL SELECT 'POSITIVE genres: anon reads rows', '', 'anon', 'SELECT count(*) >= 1 FROM public.event_music_genres', 'true', ''
        UNION ALL SELECT 'POSITIVE genres: a customer reads rows', cl_a, 'authenticated', 'SELECT count(*) >= 1 FROM public.event_music_genres', 'true', ''
      ) c
    LOOP
      PERFORM set_config('app.trusted_events', 'on', true);
      PERFORM set_config('app.trusted_marketplace', 'on', true);
      PERFORM set_config('app.admin_write', 'on', true);
      PERFORM set_config('request.jwt.claims', r.claims, true);
      EXECUTE format('SET LOCAL ROLE %I', r.rl);
      v_err := NULL; v_rows := NULL; v_bool := NULL;
      BEGIN
        IF r.want IN ('true', 'false') THEN EXECUTE r.stmt INTO v_bool;
        ELSE EXECUTE r.stmt; GET DIAGNOSTICS v_rows = ROW_COUNT; END IF;
      EXCEPTION WHEN OTHERS THEN v_err := SQLERRM;
      END;
      EXECUTE 'SET LOCAL ROLE postgres';
      PERFORM set_config('request.jwt.claims', '', true);
      v_ok := CASE r.want
        WHEN 'refuse'  THEN (v_err IS NOT NULL OR v_rows = 0) AND (r.frag = '' OR v_err LIKE '%' || r.frag || '%')
        WHEN 'allow'   THEN v_err IS NULL AND v_rows >= 1
        WHEN 'notfrag' THEN v_err IS NULL OR v_err NOT LIKE '%' || r.frag || '%'
        WHEN 'true'    THEN v_err IS NULL AND v_bool IS TRUE
        ELSE false END;
      IF NOT coalesce(v_ok, false) THEN
        RAISE EXCEPTION 'ORGANISER_SELFTEST: "%" expected %, got error [%] rows [%] value [%]', r.lbl, r.want, v_err, v_rows, v_bool;
      END IF;
      v_n := v_n + 1;
    END LOOP;
    RAISE NOTICE 'ORGANISER_SELFTEST: % checks passed (denials with their positive controls)', v_n;

    -- 4b. THE EMERGENCY STOP, BEHAVIOUR: with write_mode 'off', every gated organiser write is refused with EVENTS_CLOSED as an adult account, and
    -- cancel_my_event is NOT (it gets as far as NOT_FOUND for an event that does not exist). confirm_nightlife_age does not use the gate. The
    -- setting is put back afterwards and read back.
    SELECT write_mode INTO v_wm FROM public.event_admin_settings WHERE id;
    UPDATE public.event_admin_settings SET write_mode = 'off' WHERE id;
    FOR r IN SELECT w AS stmt FROM unnest(v_writes) w WHERE w NOT LIKE '%confirm_nightlife_age%' LOOP
      PERFORM set_config('request.jwt.claims', cl_a, true);
      EXECUTE 'SET LOCAL ROLE authenticated';
      v_err := NULL;
      BEGIN EXECUTE r.stmt; EXCEPTION WHEN OTHERS THEN v_err := SQLERRM; END;
      EXECUTE 'SET LOCAL ROLE postgres';
      PERFORM set_config('request.jwt.claims', '', true);
      IF r.stmt LIKE '%cancel_my_event%' THEN
        IF v_err IS DISTINCT FROM 'NOT_FOUND' THEN RAISE EXCEPTION 'ORGANISER_SELFTEST: write_mode off: cancel_my_event must reach NOT_FOUND, got [%]', v_err; END IF;
      ELSIF v_err IS DISTINCT FROM 'EVENTS_CLOSED' THEN
        RAISE EXCEPTION 'ORGANISER_SELFTEST: write_mode off: "%" must be refused with EVENTS_CLOSED, got [%]', r.stmt, v_err;
      END IF;
      v_n := v_n + 1;
    END LOOP;
    UPDATE public.event_admin_settings SET write_mode = v_wm WHERE id;
    IF (SELECT write_mode FROM public.event_admin_settings WHERE id) IS DISTINCT FROM v_wm THEN RAISE EXCEPTION 'ORGANISER_SELFTEST: write_mode was not put back'; END IF;
    RAISE NOTICE 'ORGANISER_SELFTEST: write_mode off refuses every gated write except cancel_my_event';

    -- 4c. THE APPROVAL LOCK, BEHAVIOUR: while it is on, an admin's approval is refused with APPROVALS_LOCKED and changes nothing; then the lock is opened
    -- the way the future migration will (drop the constraint, set true) and the same call no longer says APPROVALS_LOCKED; then it is put back. Only the
    -- first half runs when the real state is already open (a re-run after the future migration).
    SELECT approvals_open INTO v_open FROM public.event_admin_settings WHERE id;
    INSERT INTO public.event_submissions (id, author_id, kind, state, title) VALUES (v_sub, uA, 'new', 'pending', 'zz approval lock');
    IF v_open IS NOT TRUE THEN
      v_h := (SELECT (SELECT count(*) FROM public.events WHERE source = 'organizer')::text || '/' || (SELECT count(*) FROM public.event_review_log)::text || '/'
                     || (SELECT count(*) FROM public.event_photo_moves)::text || '/' || (SELECT string_agg(state || version::text, ',') FROM public.event_submissions WHERE id = v_sub));
      PERFORM set_config('request.jwt.claims', cl_adm, true);
      EXECUTE 'SET LOCAL ROLE authenticated';
      v_err := NULL;
      BEGIN PERFORM public.approve_event_submission(v_sub, 1); EXCEPTION WHEN OTHERS THEN v_err := SQLERRM; END;
      EXECUTE 'SET LOCAL ROLE postgres';
      PERFORM set_config('request.jwt.claims', '', true);
      IF v_err IS DISTINCT FROM 'APPROVALS_LOCKED' THEN RAISE EXCEPTION 'ORGANISER_SELFTEST: approval lock on: the admin approval must say APPROVALS_LOCKED, got [%]', v_err; END IF;
      IF v_h IS DISTINCT FROM (SELECT (SELECT count(*) FROM public.events WHERE source = 'organizer')::text || '/' || (SELECT count(*) FROM public.event_review_log)::text || '/'
                     || (SELECT count(*) FROM public.event_photo_moves)::text || '/' || (SELECT string_agg(state || version::text, ',') FROM public.event_submissions WHERE id = v_sub)) THEN
        RAISE EXCEPTION 'ORGANISER_SELFTEST: a refused approval changed something';
      END IF;
      v_chk := false;
      BEGIN UPDATE public.event_admin_settings SET approvals_open = true WHERE id; EXCEPTION WHEN check_violation THEN v_chk := true; END;
      IF NOT v_chk THEN RAISE EXCEPTION 'ORGANISER_SELFTEST: while locked, setting approvals_open = true must be refused with check_violation'; END IF;
      ALTER TABLE public.event_admin_settings DROP CONSTRAINT event_admin_settings_approvals_locked;
      UPDATE public.event_admin_settings SET approvals_open = true WHERE id;
      PERFORM set_config('request.jwt.claims', cl_adm, true);
      EXECUTE 'SET LOCAL ROLE authenticated';
      v_err := NULL;
      BEGIN PERFORM public.approve_event_submission(v_sub, 1); EXCEPTION WHEN OTHERS THEN v_err := SQLERRM; END;
      EXECUTE 'SET LOCAL ROLE postgres';
      PERFORM set_config('request.jwt.claims', '', true);
      IF v_err IS NOT DISTINCT FROM 'APPROVALS_LOCKED' THEN RAISE EXCEPTION 'ORGANISER_SELFTEST: the lock was opened the future way and the approval still says APPROVALS_LOCKED'; END IF;
      UPDATE public.event_admin_settings SET approvals_open = false WHERE id;
      ALTER TABLE public.event_admin_settings ADD CONSTRAINT event_admin_settings_approvals_locked CHECK (NOT approvals_open);
      RAISE NOTICE 'ORGANISER_SELFTEST: approvals are refused while locked and reach the real checks once opened the future way';
    END IF;

    -- 5. REAL account deletion: an account with a place link, a live upcoming place event (two other people going), a past event, a draft and a
    -- pending submission is deleted; the link, events, submissions and own going rows go, the place stays, exactly 2 cancel notices are queued.
    INSERT INTO public.place_members (place_id, user_id, linked_via) VALUES (v_plc, uA, 'admin');
    INSERT INTO public.events (id, organizer_id, organizer_name, title, start_date, status, source, owner_place_id)
      VALUES (v_up, uA, 'zz', 'zz upcoming organiser event', now() + interval '3 days', 'approved', 'organizer', v_plc),
             (v_past, uA, 'zz', 'zz past organiser event', now() - interval '3 days', 'approved', 'organizer', NULL);
    INSERT INTO public.events (id, organizer_name, title, start_date, status, source, external_id, last_seen_at)
      VALUES (v_gis, 'zz', 'zz importer event', now() + interval '3 days', 'approved', 'gisekibris', 'zz-selftest-organiser', now());
    INSERT INTO public.event_going (user_id, event_id) SELECT u, e FROM unnest(ARRAY[uA, uB, uC]) u, unnest(ARRAY[v_up, v_past, v_gis]) e;
    INSERT INTO public.event_submissions (author_id, kind, state, title) VALUES (uA, 'new', 'pending', 'zz pending one');
    SELECT count(*) INTO v_n0 FROM public.event_cancel_notices WHERE recipient IN (uB, uC);
    IF v_n0 <> 0 THEN RAISE EXCEPTION 'ORGANISER_SELFTEST: cancel notices existed before the deletion'; END IF;
    DELETE FROM auth.users WHERE id = uA;
    IF (SELECT count(*) FROM public.place_members WHERE place_id = v_plc) <> 0
       OR (SELECT count(*) FROM public.events WHERE id IN (v_up, v_past)) <> 0
       OR (SELECT count(*) FROM public.event_submissions WHERE author_id = uA) <> 0
       OR (SELECT count(*) FROM public.event_going WHERE user_id = uA) <> 0
       OR (SELECT count(*) FROM public.places WHERE id = v_plc) <> 1
       OR (SELECT count(*) FROM public.events WHERE id = v_gis) <> 1 THEN
      RAISE EXCEPTION 'ORGANISER_SELFTEST: account deletion left or removed the wrong rows';
    END IF;
    SELECT count(*) INTO v_n0 FROM public.event_cancel_notices WHERE recipient IN (uB, uC);
    IF v_n0 <> 2 THEN RAISE EXCEPTION 'ORGANISER_SELFTEST: account deletion queued % cancel notices, expected exactly 2', v_n0; END IF;
    DELETE FROM public.events WHERE id = v_gis;
    SELECT count(*) INTO v_n0 FROM public.event_cancel_notices WHERE recipient IN (uB, uC);
    IF v_n0 <> 2 THEN RAISE EXCEPTION 'ORGANISER_SELFTEST: deleting an importer event queued a notice (positive control failed)'; END IF;
    RAISE NOTICE 'ORGANISER_SELFTEST: account deletion queued exactly 2 cancel notices';

    RAISE EXCEPTION 'organiser selftest sentinel' USING ERRCODE = 'AD001';
  EXCEPTION WHEN SQLSTATE 'AD001' THEN v_rolled := true;
  END;
  IF NOT v_rolled THEN RAISE EXCEPTION 'ORGANISER_SELFTEST: the sentinel did not fire'; END IF;
  IF (SELECT write_mode FROM public.event_admin_settings WHERE id) IS DISTINCT FROM v_mode0 THEN RAISE EXCEPTION 'ORGANISER_SELFTEST: write_mode was not restored after the self-test'; END IF;
  IF v_open IS NOT TRUE AND ((SELECT approvals_open FROM public.event_admin_settings WHERE id) IS DISTINCT FROM false
     OR NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = 'public.event_admin_settings'::regclass AND conname = 'event_admin_settings_approvals_locked')) THEN
    RAISE EXCEPTION 'ORGANISER_SELFTEST: the approval lock is not locked again after the self-test';
  END IF;
  IF (SELECT count(*) FROM auth.users WHERE id = ANY (v_all)) <> 0 OR (SELECT count(*) FROM public.places WHERE id = v_plc) <> 0
     OR (SELECT count(*) FROM public.events WHERE id IN (v_ev1, v_up, v_past, v_gis, v_org)) <> 0 OR (SELECT count(*) FROM public.event_submissions WHERE id = v_draft) <> 0 THEN
    RAISE EXCEPTION 'ORGANISER_SELFTEST: the self-test did not roll back (a fabricated row remains)';
  END IF;
END $acct$;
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
VALUES ('20261290_events_organiser.sql', '6afbc9712af21bfa4d797926dcce932e79fca0415e6dcdcacde3534f284bf4e1')
ON CONFLICT (filename) DO UPDATE
  SET checksum = excluded.checksum, applied_at = now(), applied_by = current_user;
-- ─── ledger:stamp:end ────────────────────────────────────────────────
COMMIT;

RESET ROLE;

NOTIFY pgrst, 'reload schema';
