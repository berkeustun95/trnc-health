-- ═══════════════════════════════════════════════════════════════════════════
-- 20261272 — Admin redesign slice 0 (file c): global search and atomic report moderation
-- ═══════════════════════════════════════════════════════════════════════════
--
-- Contents (two admin functions, no table, no policy, no trigger):
--   1. public.admin_global_search(q): one box for the admin app. Returns {users, partners, reports}.
--        users     = the first 8 rows of admin_find_users(q) (file 20261270; reused, not copied: same matching on display name /
--                    e-mail / exact id, same LIKE escaping, same 2-character floor, FULL e-mail for admins).
--        partners  = the first 8 rows of admin_partner_directory() (file 20261271; every partner kind it lists, locked ones
--                    included) whose name contains q.
--        reports   = the first 8 content reports whose reason or details contain q, whose content type equals q, or whose id /
--                    content id equals q exactly; pending first, then newest. Each row: id, content_type, content_id, reason,
--                    status, created_at and the first 140 characters of the details. No reporter, no author.
--      Under 2 characters: three empty lists. q is only ever a bound value: no dynamic SQL, LIKE wildcards are escaped.
--   2. public.admin_moderate_report(report_id, action, ban_duration): the Reports tab's decision as ONE transaction.
--        action   'hide'        hide the reported content, report -> actioned
--                 'restore'     unhide the reported content, report -> dismissed (the old Restore button's meaning)
--                 'dismiss'     leave the content as it is, report -> dismissed
--                 'remove_ban'  hide the content AND block its author (ban_duration '7d' | '30d' | 'permanent', required),
--                               report -> actioned
--      The report, the content and the ban change together or not at all: any refusal after a write rolls the whole call
--      back, the content hide included (a provider-role author turns the ban into PROVIDER_LOCKED and the hide goes with it).
--      resolved_by is auth.uid(), set here; the client has no way to say who resolved. Every other pending report on the SAME
--      content is resolved in the same step (the Reports tab shows one decision per item, as before). The call is audited
--      (private.admin_audit: 'moderate_report' on the report, plus 'set_blocked' on the author for remove_ban).
--      The function writes NO notification. It returns the kind of author message the client should send AFTER the call has
--      committed, through the existing notifyAuthor: 'hidden' (facility / place / vehicle / listing), 'removed' (review /
--      question / answer / message), 'restored' (facility / place / vehicle / listing), 'banned', or null (nothing to send:
--      dismiss, and restoring a review / question / answer / message, exactly as the old tab behaved), plus author_id.
--
-- HOW EACH CONTENT TYPE IS ACTIONED (the same mechanics the Reports tab used; hide = hidden_at now() and hidden_reason
-- 'admin_removed', restore = both NULL):
--   review -> reviews, question -> questions, answer -> answers, facility -> facilities, place -> places,
--   message -> messages, vehicle -> vehicles: a direct UPDATE of those two columns, as the tab did through the admin UPDATE
--       policies (guard_moderation_columns lets an admin through; this function runs with the admin's own session claims).
--   listing -> marketplace_listings: through the existing public.admin_set_listing_hidden(id, hidden), which owns the
--       app.trusted_marketplace guard flag.
--   profile -> UNSUPPORTED_TYPE for hide / restore / remove_ban: profiles has no hidden_at, and what "hidden" means for a person
--       was never decided (the tab suppresses every write action on a profile report). 'dismiss' still works.
--   Author of the content (for remove_ban and the returned author_id): reviews.customer_id, questions.customer_id,
--   answers.provider_id, facilities.provider_id, places.submitted_by, messages.sender_id, vehicles.owner_id,
--   marketplace_listings.owner_id: the mapping admin_content_author and the tab already use.
--
-- RESTORE AND THE UNDO (decision): a report that is no longer pending is refused with ALREADY_RESOLVED for EVERY action, restore
-- included. The 5-second Undo in the Reports tab is a client delay BEFORE this function is called (Berke, decision 5), so the
-- server needs no undo and offers no way to re-open a resolved report. Restoring content whose report was already actioned is
-- done from the tab that owns the content (Cars / Bandabuliya / facility), as before.
--
-- Refusal codes (RAISE message, SQLSTATE P0001 unless noted):
--   NOT_ADMIN (42501) · BAD_ACTION · BAD_DURATION (remove_ban without 7d / 30d / permanent) · NOT_FOUND (no such report)
--   · ALREADY_RESOLVED · UNSUPPORTED_TYPE · CONTENT_GONE (the reported content no longer exists: only dismiss can close the report)
--   · NO_AUTHOR (remove_ban and the content has no author: a deleted account, a dealer or imported listing)
--   · SELF (the author is the caller) · ADMIN (the author is an admin) · GUEST_TARGET (the author is a guest)
--   · PROVIDER_LOCKED (the author's role is not customer: provider, organizer, estate agent, home-service provider, ...).
--
-- WHO CAN READ / WRITE WHAT AFTER THIS FILE
--   Both functions: EXECUTE for authenticated only (revoked from PUBLIC, anon, service_role); each refuses at its first statement
--   with NOT_ADMIN unless the caller is an admin with a real (non-guest) session. A customer, a provider, a guest and a signed-out
--   caller can search nothing and moderate nothing. No table, column, policy or trigger is added or changed; the only writes are
--   the ones the functions make on behalf of an admin (the two content columns, the report's resolution columns, the author's
--   ban column, the audit log). Admin_global_search writes nothing.
--
-- Public logs: no ids, e-mails, names or counts are printed. The self-test borrows real rows inside a sub-transaction that
-- always rolls back (the sentinel raise below); nothing it changes survives.
-- Apply: with the other slice-0 files in ONE supabase-migrate run (name order, after 20261271); dry first, then -f apply=true after Berke's go.
-- ═══════════════════════════════════════════════════════════════════════════

SET ROLE postgres;

BEGIN;

SET LOCAL lock_timeout = '5s';

-- ─── Pre-state ──────────────────────────────────────────────────────────────
DO $$
BEGIN
  IF to_regclass('public.content_reports') IS NULL OR to_regclass('private.admin_audit') IS NULL
     OR to_regclass('public.reviews') IS NULL OR to_regclass('public.questions') IS NULL OR to_regclass('public.answers') IS NULL
     OR to_regclass('public.facilities') IS NULL OR to_regclass('public.places') IS NULL OR to_regclass('public.messages') IS NULL
     OR to_regclass('public.vehicles') IS NULL OR to_regclass('public.marketplace_listings') IS NULL
     OR to_regclass('public.notifications') IS NULL THEN
    RAISE EXCEPTION 'REFUSING: a table this file needs is missing (is 20261270 applied?). Nothing applied.';
  END IF;
  IF to_regprocedure('public.admin_find_users(text)') IS NULL OR to_regprocedure('public.admin_partner_directory()') IS NULL
     OR to_regprocedure('public.admin_set_listing_hidden(uuid,boolean)') IS NULL
     OR to_regprocedure('public.is_admin()') IS NULL OR to_regprocedure('public.is_anonymous_session()') IS NULL THEN
    RAISE EXCEPTION 'REFUSING: a function this file relies on is missing (are 20261270 and 20261271 applied?). Nothing applied.';
  END IF;
  IF (SELECT count(*) FROM information_schema.columns
       WHERE table_schema = 'public' AND column_name IN ('hidden_at', 'hidden_reason')
         AND table_name IN ('reviews', 'questions', 'answers', 'facilities', 'places', 'messages', 'vehicles', 'marketplace_listings')) <> 16 THEN
    RAISE EXCEPTION 'REFUSING: a reported-content table lacks hidden_at / hidden_reason. Nothing applied.';
  END IF;
  IF (SELECT count(*) FROM information_schema.columns
       WHERE table_schema = 'public' AND table_name = 'content_reports'
         AND column_name IN ('id', 'reporter_id', 'content_type', 'content_id', 'reason', 'details', 'status', 'resolved_at', 'resolved_by', 'created_at')) <> 10 THEN
    RAISE EXCEPTION 'REFUSING: public.content_reports lacks a column this file uses. Nothing applied.';
  END IF;
  IF EXISTS (SELECT 1 FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
              WHERE n.nspname = 'public' AND p.proname IN ('admin_global_search', 'admin_moderate_report')) THEN
    RAISE EXCEPTION 'REFUSING: this file''s objects already exist. Nothing applied.';
  END IF;
END $$;

-- ─── 1. Global search ───────────────────────────────────────────────────────
CREATE FUNCTION public.admin_global_search(p_q text)
  RETURNS jsonb
  LANGUAGE plpgsql
  STABLE
  SECURITY DEFINER
  SET search_path = ''
AS $fn$
DECLARE
  v_q        text := btrim(COALESCE(p_q, ''));
  v_pat      text;
  v_users    jsonb;
  v_partners jsonb;
  v_reports  jsonb;
BEGIN
  IF NOT public.is_admin() OR public.is_anonymous_session() THEN
    RAISE EXCEPTION 'NOT_ADMIN' USING ERRCODE = '42501';
  END IF;
  IF char_length(v_q) < 2 THEN
    RETURN jsonb_build_object('users', '[]'::jsonb, 'partners', '[]'::jsonb, 'reports', '[]'::jsonb);
  END IF;
  v_pat := '%' || replace(replace(replace(v_q, '\', '\\'), '%', '\%'), '_', '\_') || '%';

  SELECT COALESCE(jsonb_agg(x.e ORDER BY x.n), '[]'::jsonb) INTO v_users
    FROM jsonb_array_elements(public.admin_find_users(v_q)) WITH ORDINALITY AS x(e, n)
   WHERE x.n <= 8;

  SELECT COALESCE(jsonb_agg(y.e ORDER BY y.n), '[]'::jsonb) INTO v_partners
    FROM (SELECT x.e, x.n
            FROM jsonb_array_elements(public.admin_partner_directory()) WITH ORDINALITY AS x(e, n)
           WHERE (x.e ->> 'name') ILIKE v_pat ESCAPE '\'
           ORDER BY x.n
           LIMIT 8) y;

  SELECT COALESCE(jsonb_agg(z.j ORDER BY z.pend DESC, z.created_at DESC, z.id), '[]'::jsonb) INTO v_reports
    FROM (SELECT cr.id, cr.created_at, (cr.status = 'pending') AS pend,
                 jsonb_build_object('id', cr.id, 'content_type', cr.content_type, 'content_id', cr.content_id,
                                    'reason', cr.reason, 'status', cr.status, 'created_at', cr.created_at,
                                    'details', left(cr.details, 140)) AS j
            FROM public.content_reports cr
           WHERE cr.id::text = v_q
              OR cr.content_id::text = v_q
              OR cr.content_type = lower(v_q)
              OR cr.reason ILIKE v_pat ESCAPE '\'
              OR cr.details ILIKE v_pat ESCAPE '\'
           ORDER BY (cr.status = 'pending') DESC, cr.created_at DESC, cr.id
           LIMIT 8) z;

  RETURN jsonb_build_object('users', v_users, 'partners', v_partners, 'reports', v_reports);
END
$fn$;

-- ─── 2. Atomic report moderation ────────────────────────────────────────────
-- search_path is public, pg_temp here (not empty like every other admin function): its UPDATEs fire the legacy content-table triggers, and
-- some of those (facilities_guard_update) are neither SECURITY DEFINER nor carry their own SET and read an unqualified profiles, so they
-- inherit THIS function's path (an empty one failed 42P01 on the first production apply). Every reference written in this body stays schema-qualified.
CREATE FUNCTION public.admin_moderate_report(p_report_id uuid, p_action text, p_ban_duration text DEFAULT NULL)
  RETURNS jsonb
  LANGUAGE plpgsql
  SECURITY DEFINER
  SET search_path = public, pg_temp
AS $fn$
DECLARE
  v_type   text;
  v_cid    uuid;
  v_status text;
  v_found  boolean;
  v_author uuid;
  v_hide   boolean;
  v_a_role text;
  v_a_gst  boolean;
  v_until  timestamptz;
  v_new    text;
  v_n      int;
  v_tell   text;
BEGIN
  IF NOT public.is_admin() OR public.is_anonymous_session() THEN
    RAISE EXCEPTION 'NOT_ADMIN' USING ERRCODE = '42501';
  END IF;
  IF p_action IS NULL OR p_action NOT IN ('hide', 'restore', 'dismiss', 'remove_ban') THEN
    RAISE EXCEPTION 'BAD_ACTION' USING ERRCODE = 'P0001';
  END IF;
  IF p_action = 'remove_ban' AND (p_ban_duration IS NULL OR p_ban_duration NOT IN ('7d', '30d', 'permanent')) THEN
    RAISE EXCEPTION 'BAD_DURATION' USING ERRCODE = 'P0001';
  END IF;

  SELECT cr.content_type, cr.content_id INTO v_type, v_cid FROM public.content_reports cr WHERE cr.id = p_report_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'NOT_FOUND' USING ERRCODE = 'P0001';
  END IF;
  -- Lock every pending report on this content (id order, so two admins on one item queue instead of deadlocking), then
  -- read this report's status again: it is the post-lock value that decides.
  PERFORM 1 FROM public.content_reports cr
   WHERE cr.content_type = v_type AND cr.content_id = v_cid AND cr.status = 'pending'
   ORDER BY cr.id FOR UPDATE;
  SELECT cr.status INTO v_status FROM public.content_reports cr WHERE cr.id = p_report_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'NOT_FOUND' USING ERRCODE = 'P0001';
  END IF;
  IF v_status IS DISTINCT FROM 'pending' THEN
    RAISE EXCEPTION 'ALREADY_RESOLVED' USING ERRCODE = 'P0001';
  END IF;

  IF p_action <> 'dismiss' THEN
    IF v_type NOT IN ('review', 'question', 'answer', 'facility', 'place', 'message', 'vehicle', 'listing') THEN
      RAISE EXCEPTION 'UNSUPPORTED_TYPE' USING ERRCODE = 'P0001';
    END IF;
    -- The reported content and its author (NULL author = nobody to ban or to tell).
    CASE v_type
      WHEN 'review'   THEN SELECT x.customer_id,  true INTO v_author, v_found FROM public.reviews x WHERE x.id = v_cid;
      WHEN 'question' THEN SELECT x.customer_id,  true INTO v_author, v_found FROM public.questions x WHERE x.id = v_cid;
      WHEN 'answer'   THEN SELECT x.provider_id,  true INTO v_author, v_found FROM public.answers x WHERE x.id = v_cid;
      WHEN 'facility' THEN SELECT x.provider_id,  true INTO v_author, v_found FROM public.facilities x WHERE x.id = v_cid;
      WHEN 'place'    THEN SELECT x.submitted_by, true INTO v_author, v_found FROM public.places x WHERE x.id = v_cid;
      WHEN 'message'  THEN SELECT x.sender_id,    true INTO v_author, v_found FROM public.messages x WHERE x.id = v_cid;
      WHEN 'vehicle'  THEN SELECT x.owner_id,     true INTO v_author, v_found FROM public.vehicles x WHERE x.id = v_cid;
      WHEN 'listing'  THEN SELECT x.owner_id,     true INTO v_author, v_found FROM public.marketplace_listings x WHERE x.id = v_cid;
    END CASE;
    IF v_found IS NOT TRUE THEN
      RAISE EXCEPTION 'CONTENT_GONE' USING ERRCODE = 'P0001';
    END IF;
    IF p_action = 'remove_ban' AND v_author IS NULL THEN
      RAISE EXCEPTION 'NO_AUTHOR' USING ERRCODE = 'P0001';
    END IF;

    -- Content FIRST, then the ban (the order the tab used): if the ban is refused the hide is rolled back with it.
    IF p_action <> 'restore' THEN v_hide := true; ELSE v_hide := false; END IF;
    CASE v_type
      WHEN 'review'   THEN UPDATE public.reviews SET hidden_at = CASE WHEN v_hide THEN now() END, hidden_reason = CASE WHEN v_hide THEN 'admin_removed' END WHERE id = v_cid;
      WHEN 'question' THEN UPDATE public.questions SET hidden_at = CASE WHEN v_hide THEN now() END, hidden_reason = CASE WHEN v_hide THEN 'admin_removed' END WHERE id = v_cid;
      WHEN 'answer'   THEN UPDATE public.answers SET hidden_at = CASE WHEN v_hide THEN now() END, hidden_reason = CASE WHEN v_hide THEN 'admin_removed' END WHERE id = v_cid;
      WHEN 'facility' THEN UPDATE public.facilities SET hidden_at = CASE WHEN v_hide THEN now() END, hidden_reason = CASE WHEN v_hide THEN 'admin_removed' END WHERE id = v_cid;
      WHEN 'place'    THEN UPDATE public.places SET hidden_at = CASE WHEN v_hide THEN now() END, hidden_reason = CASE WHEN v_hide THEN 'admin_removed' END WHERE id = v_cid;
      WHEN 'message'  THEN UPDATE public.messages SET hidden_at = CASE WHEN v_hide THEN now() END, hidden_reason = CASE WHEN v_hide THEN 'admin_removed' END WHERE id = v_cid;
      WHEN 'vehicle'  THEN UPDATE public.vehicles SET hidden_at = CASE WHEN v_hide THEN now() END, hidden_reason = CASE WHEN v_hide THEN 'admin_removed' END WHERE id = v_cid;
      WHEN 'listing'  THEN PERFORM public.admin_set_listing_hidden(v_cid, v_hide);
    END CASE;

    IF p_action = 'remove_ban' THEN
      SELECT p.role, u.is_anonymous INTO v_a_role, v_a_gst
        FROM public.profiles p JOIN auth.users u ON u.id = p.id
       WHERE p.id = v_author FOR UPDATE OF p;
      IF NOT FOUND THEN
        RAISE EXCEPTION 'NO_AUTHOR' USING ERRCODE = 'P0001';
      END IF;
      IF v_author IS NOT DISTINCT FROM auth.uid() THEN
        RAISE EXCEPTION 'SELF' USING ERRCODE = 'P0001';
      END IF;
      IF v_a_role = 'admin' THEN
        RAISE EXCEPTION 'ADMIN' USING ERRCODE = 'P0001';
      END IF;
      IF v_a_gst THEN
        RAISE EXCEPTION 'GUEST_TARGET' USING ERRCODE = 'P0001';
      END IF;
      IF v_a_role IS NULL OR v_a_role <> 'customer' THEN
        RAISE EXCEPTION 'PROVIDER_LOCKED' USING ERRCODE = 'P0001';
      END IF;
      v_until := CASE p_ban_duration
                   WHEN '7d'  THEN now() + interval '7 days'
                   WHEN '30d' THEN now() + interval '30 days'
                   ELSE TIMESTAMPTZ '2999-01-01 00:00:00+00'
                 END;
      UPDATE public.profiles SET ugc_banned_until = v_until WHERE id = v_author;
    END IF;
  END IF;

  v_new := CASE p_action WHEN 'hide' THEN 'actioned' WHEN 'remove_ban' THEN 'actioned' ELSE 'dismissed' END;
  UPDATE public.content_reports
     SET status = v_new, resolved_at = now(), resolved_by = auth.uid()
   WHERE content_type = v_type AND content_id = v_cid AND status = 'pending';
  GET DIAGNOSTICS v_n = ROW_COUNT;

  INSERT INTO private.admin_audit (actor_id, action, target_kind, target_ref, detail)
  VALUES (auth.uid(), 'moderate_report', 'report', p_report_id::text,
          jsonb_build_object('action', p_action, 'content_type', v_type, 'status', v_new, 'resolved', v_n));
  IF p_action = 'remove_ban' THEN
    INSERT INTO private.admin_audit (actor_id, action, target_kind, target_ref, detail)
    VALUES (auth.uid(), 'set_blocked', 'user', v_author::text, jsonb_build_object('duration', p_ban_duration, 'via', 'report'));
  END IF;

  v_tell := CASE p_action
              WHEN 'hide'       THEN CASE WHEN v_type IN ('facility', 'place', 'vehicle', 'listing') THEN 'hidden' ELSE 'removed' END
              WHEN 'restore'    THEN CASE WHEN v_type IN ('facility', 'place', 'vehicle', 'listing') THEN 'restored' END
              WHEN 'remove_ban' THEN 'banned'
            END;
  RETURN jsonb_build_object('action', p_action, 'status', v_new, 'resolved', v_n, 'notify', v_tell,
                            'author_id', CASE WHEN v_tell IS NULL THEN NULL ELSE v_author END,
                            'ban_duration', CASE WHEN p_action = 'remove_ban' THEN p_ban_duration END);
END
$fn$;

DO $$
DECLARE f text;
BEGIN
  FOREACH f IN ARRAY ARRAY['public.admin_global_search(text)', 'public.admin_moderate_report(uuid,text,text)'] LOOP
    EXECUTE format('ALTER FUNCTION %s OWNER TO postgres', f);
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC, anon, service_role', f);
    EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO authenticated', f);
  END LOOP;
END $$;

COMMENT ON FUNCTION public.admin_global_search(text) IS 'Admin only: {users, partners, reports}, at most 8 of each, from a query of 2+ characters (users via admin_find_users, partners via admin_partner_directory, reports by reason / details / content type / exact id). Writes nothing. 20261272.';
COMMENT ON FUNCTION public.admin_moderate_report(uuid, text, text) IS 'Admin only: hide | restore | dismiss | remove_ban (7d / 30d / permanent) on a PENDING report in one transaction (content, ban, every pending report on that content, audit); resolved_by = the caller. Returns {notify, author_id, ...} for the client to send after commit; writes no notification. Refuses BAD_ACTION, BAD_DURATION, NOT_FOUND, ALREADY_RESOLVED, UNSUPPORTED_TYPE, CONTENT_GONE, NO_AUTHOR, SELF, ADMIN, GUEST_TARGET, PROVIDER_LOCKED. 20261272.';

-- ─── Self-test (inside the transaction; the sentinel raise rolls every change back) ──────
-- Real rows are borrowed and changed only inside the sub-transaction. Output carries step numbers and codes only.
DO $$
DECLARE
  v_admin   uuid;
  v_c       uuid;
  v_d       uuid;
  v_nobody  uuid := gen_random_uuid();
  v_claims0 text := current_setting('request.jwt.claims', true);
  cl_admin  text;
  cl_adminguest text;
  cl_cust   text;
  r         record;
  v_msg     text;
  v_state   text;
  v_ok      boolean;
  v_pass    boolean;
  v_step    text := 'start';
  v_cid     uuid;
  v_rid     uuid;
  v_res     jsonb;
  v_hid     boolean;
  v_why     text;
  v_rst     record;
  v_tell    text;
  v_tested  int := 0;
  v_rev     uuid;
  v_author  uuid;
  v_notif0  bigint;
  v_notif1  bigint;
  v_until   timestamptz;
  v_bans0   bigint;
  v_prov0   bigint;
BEGIN
  SELECT p.id INTO v_admin FROM public.profiles p JOIN auth.users u ON u.id = p.id
   WHERE p.role = 'admin' AND NOT u.is_anonymous ORDER BY p.id LIMIT 1;
  SELECT p.id INTO v_c FROM public.profiles p JOIN auth.users u ON u.id = p.id
   WHERE p.role = 'customer' AND NOT u.is_anonymous ORDER BY p.id LIMIT 1;
  SELECT p.id INTO v_d FROM public.profiles p JOIN auth.users u ON u.id = p.id
   WHERE p.role = 'customer' AND NOT u.is_anonymous AND p.id IS DISTINCT FROM v_c ORDER BY p.id DESC LIMIT 1;
  IF v_admin IS NULL OR v_c IS NULL OR v_d IS NULL THEN
    RAISE EXCEPTION 'S0C_SELFTEST: need one admin and two customer profiles to run the controls with';
  END IF;
  cl_admin      := json_build_object('sub', v_admin, 'role', 'authenticated')::text;
  cl_adminguest := json_build_object('sub', v_admin, 'role', 'authenticated', 'is_anonymous', true)::text;
  cl_cust       := json_build_object('sub', v_c, 'role', 'authenticated')::text;

  SELECT count(*) FILTER (WHERE ugc_banned_until IS NOT NULL), count(*) FILTER (WHERE role NOT IN ('customer', 'admin')) INTO v_bans0, v_prov0 FROM public.profiles;

  BEGIN
    SELECT count(*) INTO v_notif0 FROM public.notifications;

    -- Group 1: both functions x every kind of caller (the admin row is each denial's positive control), then argument refusals.
    v_step := 'g1';
    FOR r IN
      SELECT f.o AS o1, c.o AS o2, f.fname || ' / ' || c.cname AS label, c.claims, c.dbrole, f.stmt, c.want, f.admin_want
        FROM (VALUES
                (1, 'global_search',   format('SELECT public.admin_global_search(%L)', 'zz'), 'OK'),
                (2, 'moderate_report', format('SELECT public.admin_moderate_report(%L, %L)', v_nobody, 'dismiss'), 'NOT_FOUND')
             ) f(o, fname, stmt, admin_want)
        CROSS JOIN (VALUES
                (1, 'customer',              cl_cust,       'authenticated', 'NOT_ADMIN'),
                (2, 'admin sub, guest flag', cl_adminguest, 'authenticated', 'NOT_ADMIN'),
                (3, 'signed in, no sub',     '',            'authenticated', 'NOT_ADMIN'),
                (4, 'anon role',             '',            'anon',          'PERM'),
                (5, 'admin',                 cl_admin,      'authenticated', 'ADMIN_CASE')
             ) c(o, cname, claims, dbrole, want)
       ORDER BY f.o, c.o
    LOOP
      PERFORM set_config('request.jwt.claims', r.claims, true);
      EXECUTE 'SET LOCAL ROLE ' || quote_ident(r.dbrole);
      v_ok := true; v_msg := NULL; v_state := NULL;
      BEGIN
        EXECUTE r.stmt;
      EXCEPTION WHEN OTHERS THEN
        v_ok := false; v_msg := SQLERRM; v_state := SQLSTATE;
      END;
      EXECUTE 'SET LOCAL ROLE postgres';
      v_pass := CASE
        WHEN r.want = 'PERM' THEN NOT v_ok AND v_state = '42501' AND v_msg LIKE 'permission denied%'
        WHEN r.want = 'ADMIN_CASE' AND r.admin_want = 'OK' THEN v_ok
        WHEN r.want = 'ADMIN_CASE' THEN NOT v_ok AND v_msg = r.admin_want
        ELSE NOT v_ok AND v_msg = r.want
      END;
      IF NOT v_pass THEN
        RAISE EXCEPTION 'S0C_SELFTEST g1 % (%): got [%] [%], wanted [%]', r.o1 * 10 + r.o2, r.label, CASE WHEN v_msg IS NULL THEN 'OK' WHEN v_msg ~ '^[A-Z_]{3,40}$' THEN v_msg ELSE '(withheld)' END, COALESCE(v_state, '-'), r.want;
      END IF;
    END LOOP;

    FOR r IN
      SELECT * FROM (VALUES
        (10, 'unknown action',          format('SELECT public.admin_moderate_report(%L, %L)', v_nobody, 'nuke'), 'BAD_ACTION'),
        (11, 'null action',             format('SELECT public.admin_moderate_report(%L, NULL)', v_nobody), 'BAD_ACTION'),
        (12, 'ban without a duration',  format('SELECT public.admin_moderate_report(%L, %L)', v_nobody, 'remove_ban'), 'BAD_DURATION'),
        (13, 'ban with a wrong duration', format('SELECT public.admin_moderate_report(%L, %L, %L)', v_nobody, 'remove_ban', 'forever'), 'BAD_DURATION'),
        (14, 'unknown report',          format('SELECT public.admin_moderate_report(%L, %L)', v_nobody, 'hide'), 'NOT_FOUND'),
        (15, 'search under the floor returns three empty lists', format('SELECT 1 / CASE WHEN public.admin_global_search(%L) = %L::jsonb THEN 1 ELSE 0 END', 'a', '{"users":[],"partners":[],"reports":[]}'), 'OK'),
        (16, 'search shape: three arrays', format('SELECT 1 / CASE WHEN jsonb_typeof(public.admin_global_search(%L) -> %L) = %L AND jsonb_typeof(public.admin_global_search(%L) -> %L) = %L AND jsonb_typeof(public.admin_global_search(%L) -> %L) = %L THEN 1 ELSE 0 END',
                                                    'ab', 'users', 'array', 'ab', 'partners', 'array', 'ab', 'reports', 'array'), 'OK'),
        (17, 'search: a query made only of wildcards matches nothing (they are literal)', format('SELECT 1 / CASE WHEN jsonb_array_length(public.admin_global_search(%L) -> %L) = 0 AND jsonb_array_length(public.admin_global_search(%L) -> %L) = 0 AND jsonb_array_length(public.admin_global_search(%L) -> %L) = 0 THEN 1 ELSE 0 END',
                                                    '%_%_%', 'users', '%_%_%', 'partners', '%_%_%', 'reports'), 'OK')
      ) t(n, label, stmt, want)
    LOOP
      v_step := 'g1b ' || r.n;
      PERFORM set_config('request.jwt.claims', cl_admin, true);
      EXECUTE 'SET LOCAL ROLE authenticated';
      v_ok := true; v_msg := NULL;
      BEGIN
        EXECUTE r.stmt;
      EXCEPTION WHEN OTHERS THEN
        v_ok := false; v_msg := SQLERRM;
      END;
      EXECUTE 'SET LOCAL ROLE postgres';
      v_pass := CASE WHEN r.want = 'OK' THEN v_ok ELSE NOT v_ok AND v_msg IS NOT DISTINCT FROM r.want END;
      IF NOT v_pass THEN
        RAISE EXCEPTION 'S0C_SELFTEST g1b % (%): got [%], wanted [%]', r.n, r.label, CASE WHEN v_msg IS NULL THEN 'OK' WHEN v_msg ~ '^[A-Z_]{3,40}$' THEN v_msg ELSE '(withheld)' END, r.want;
      END IF;
    END LOOP;

    -- Group 2: every content type with a real row: hide, restore, dismiss, and the second call refused.
    FOR r IN SELECT * FROM (VALUES ('review', 'reviews'), ('question', 'questions'), ('answer', 'answers'), ('facility', 'facilities'),
                                   ('place', 'places'), ('message', 'messages'), ('vehicle', 'vehicles'), ('listing', 'marketplace_listings')) t(ctype, tbl)
    LOOP
      v_cid := NULL;
      EXECUTE format('SELECT id FROM public.%I ORDER BY id LIMIT 1', r.tbl) INTO v_cid;
      CONTINUE WHEN v_cid IS NULL;
      v_tested := v_tested + 1;
      v_step := r.ctype || ' fixture';
      DELETE FROM public.content_reports WHERE reporter_id = v_admin AND content_type = r.ctype AND content_id = v_cid;
      INSERT INTO public.content_reports (reporter_id, content_type, content_id, reason, status)
      VALUES (v_admin, r.ctype, v_cid, 'other', 'pending') RETURNING id INTO v_rid;

      -- hide (the pre-set resolved_by names somebody else: the function must overwrite it with the caller)
      v_step := r.ctype || ' hide';
      PERFORM set_config('request.jwt.claims', cl_admin, true);
      IF r.ctype = 'listing' THEN PERFORM set_config('app.trusted_marketplace', 'on', true); END IF;
      EXECUTE format('UPDATE public.%I SET hidden_at = NULL, hidden_reason = NULL WHERE id = $1', r.tbl) USING v_cid;
      IF r.ctype = 'listing' THEN PERFORM set_config('app.trusted_marketplace', 'off', true); END IF;
      UPDATE public.content_reports SET resolved_by = v_c WHERE id = v_rid;
      EXECUTE 'SET LOCAL ROLE authenticated';
      v_res := public.admin_moderate_report(v_rid, 'hide');
      EXECUTE 'SET LOCAL ROLE postgres';
      EXECUTE format('SELECT hidden_at IS NOT NULL, hidden_reason FROM public.%I WHERE id = $1', r.tbl) INTO v_hid, v_why USING v_cid;
      SELECT cr.status, cr.resolved_by, cr.resolved_at INTO v_rst FROM public.content_reports cr WHERE cr.id = v_rid;
      v_tell := CASE WHEN r.ctype IN ('facility', 'place', 'vehicle', 'listing') THEN 'hidden' ELSE 'removed' END;
      IF v_hid IS NOT TRUE OR v_why IS DISTINCT FROM 'admin_removed' OR v_rst.status IS DISTINCT FROM 'actioned'
         OR v_rst.resolved_by IS DISTINCT FROM v_admin OR v_rst.resolved_at IS NULL OR v_res ->> 'notify' IS DISTINCT FROM v_tell THEN
        RAISE EXCEPTION 'S0C_SELFTEST % hide: content or report not as expected', r.ctype;
      END IF;

      -- the second call on a resolved report is refused, for every action (restore included)
      v_step := r.ctype || ' again';
      EXECUTE 'SET LOCAL ROLE authenticated';
      v_ok := true; v_msg := NULL;
      BEGIN
        PERFORM public.admin_moderate_report(v_rid, 'restore');
      EXCEPTION WHEN OTHERS THEN v_ok := false; v_msg := SQLERRM;
      END;
      EXECUTE 'SET LOCAL ROLE postgres';
      IF v_ok OR v_msg IS DISTINCT FROM 'ALREADY_RESOLVED' THEN
        RAISE EXCEPTION 'S0C_SELFTEST % again: wanted ALREADY_RESOLVED, got [%]', r.ctype, CASE WHEN v_msg IS NULL THEN 'OK' WHEN v_msg ~ '^[A-Z_]{3,40}$' THEN v_msg ELSE '(withheld)' END;
      END IF;

      -- restore (report open again, content hidden)
      v_step := r.ctype || ' restore';
      UPDATE public.content_reports SET status = 'pending', resolved_at = NULL, resolved_by = NULL WHERE id = v_rid;
      EXECUTE 'SET LOCAL ROLE authenticated';
      v_res := public.admin_moderate_report(v_rid, 'restore');
      EXECUTE 'SET LOCAL ROLE postgres';
      EXECUTE format('SELECT hidden_at IS NOT NULL, hidden_reason FROM public.%I WHERE id = $1', r.tbl) INTO v_hid, v_why USING v_cid;
      SELECT cr.status, cr.resolved_by INTO v_rst FROM public.content_reports cr WHERE cr.id = v_rid;
      v_tell := CASE WHEN r.ctype IN ('facility', 'place', 'vehicle', 'listing') THEN 'restored' END;
      IF v_hid IS NOT FALSE OR v_why IS NOT NULL OR v_rst.status IS DISTINCT FROM 'dismissed' OR v_rst.resolved_by IS DISTINCT FROM v_admin
         OR v_res ->> 'notify' IS DISTINCT FROM v_tell THEN
        RAISE EXCEPTION 'S0C_SELFTEST % restore: content or report not as expected', r.ctype;
      END IF;

      -- dismiss leaves the content as it is (hidden here)
      v_step := r.ctype || ' dismiss';
      IF r.ctype = 'listing' THEN PERFORM set_config('app.trusted_marketplace', 'on', true); END IF;
      EXECUTE format('UPDATE public.%I SET hidden_at = now(), hidden_reason = %L WHERE id = $1', r.tbl, 'admin_removed') USING v_cid;
      IF r.ctype = 'listing' THEN PERFORM set_config('app.trusted_marketplace', 'off', true); END IF;
      UPDATE public.content_reports SET status = 'pending', resolved_at = NULL, resolved_by = NULL WHERE id = v_rid;
      EXECUTE 'SET LOCAL ROLE authenticated';
      v_res := public.admin_moderate_report(v_rid, 'dismiss');
      EXECUTE 'SET LOCAL ROLE postgres';
      EXECUTE format('SELECT hidden_at IS NOT NULL FROM public.%I WHERE id = $1', r.tbl) INTO v_hid USING v_cid;
      SELECT cr.status, cr.resolved_by INTO v_rst FROM public.content_reports cr WHERE cr.id = v_rid;
      IF v_hid IS NOT TRUE OR v_rst.status IS DISTINCT FROM 'dismissed' OR v_rst.resolved_by IS DISTINCT FROM v_admin OR v_res ->> 'notify' IS NOT NULL THEN
        RAISE EXCEPTION 'S0C_SELFTEST % dismiss: content or report not as expected', r.ctype;
      END IF;
    END LOOP;
    IF v_tested = 0 THEN RAISE NOTICE 'S0C_SELFTEST: no reported-content row of any type to borrow, the per-type cases are skipped'; END IF;

    -- Group 3: a profile report can only be dismissed; a report on content that is gone can only be dismissed.
    v_step := 'g3';
    DELETE FROM public.content_reports WHERE reporter_id = v_admin AND content_type = 'profile' AND content_id = v_d;
    INSERT INTO public.content_reports (reporter_id, content_type, content_id, reason, status)
    VALUES (v_admin, 'profile', v_d, 'other', 'pending') RETURNING id INTO v_rid;
    PERFORM set_config('request.jwt.claims', cl_admin, true);
    EXECUTE 'SET LOCAL ROLE authenticated';
    FOR r IN SELECT * FROM (VALUES ('hide'), ('restore')) t(a) LOOP
      v_ok := true; v_msg := NULL;
      BEGIN
        PERFORM public.admin_moderate_report(v_rid, r.a);
      EXCEPTION WHEN OTHERS THEN v_ok := false; v_msg := SQLERRM;
      END;
      IF v_ok OR v_msg IS DISTINCT FROM 'UNSUPPORTED_TYPE' THEN
        EXECUTE 'SET LOCAL ROLE postgres';
        RAISE EXCEPTION 'S0C_SELFTEST profile %: wanted UNSUPPORTED_TYPE, got [%]', r.a, CASE WHEN v_msg IS NULL THEN 'OK' WHEN v_msg ~ '^[A-Z_]{3,40}$' THEN v_msg ELSE '(withheld)' END;
      END IF;
    END LOOP;
    v_ok := true; v_msg := NULL;
    BEGIN
      PERFORM public.admin_moderate_report(v_rid, 'remove_ban', '7d');
    EXCEPTION WHEN OTHERS THEN v_ok := false; v_msg := SQLERRM;
    END;
    IF v_ok OR v_msg IS DISTINCT FROM 'UNSUPPORTED_TYPE' THEN
      EXECUTE 'SET LOCAL ROLE postgres';
      RAISE EXCEPTION 'S0C_SELFTEST profile remove_ban: wanted UNSUPPORTED_TYPE, got [%]', CASE WHEN v_msg IS NULL THEN 'OK' WHEN v_msg ~ '^[A-Z_]{3,40}$' THEN v_msg ELSE '(withheld)' END;
    END IF;
    v_res := public.admin_moderate_report(v_rid, 'dismiss');
    EXECUTE 'SET LOCAL ROLE postgres';
    IF v_res ->> 'status' IS DISTINCT FROM 'dismissed' THEN RAISE EXCEPTION 'S0C_SELFTEST profile dismiss failed'; END IF;

    INSERT INTO public.content_reports (reporter_id, content_type, content_id, reason, status)
    VALUES (v_admin, 'review', gen_random_uuid(), 'other', 'pending') RETURNING id INTO v_rid;
    EXECUTE 'SET LOCAL ROLE authenticated';
    v_ok := true; v_msg := NULL;
    BEGIN
      PERFORM public.admin_moderate_report(v_rid, 'hide');
    EXCEPTION WHEN OTHERS THEN v_ok := false; v_msg := SQLERRM;
    END;
    IF v_ok OR v_msg IS DISTINCT FROM 'CONTENT_GONE' THEN
      EXECUTE 'SET LOCAL ROLE postgres';
      RAISE EXCEPTION 'S0C_SELFTEST gone content: wanted CONTENT_GONE, got [%]', CASE WHEN v_msg IS NULL THEN 'OK' WHEN v_msg ~ '^[A-Z_]{3,40}$' THEN v_msg ELSE '(withheld)' END;
    END IF;
    v_res := public.admin_moderate_report(v_rid, 'dismiss');
    EXECUTE 'SET LOCAL ROLE postgres';

    -- Group 4: remove_ban on a review written by a customer: the atomic hide + ban, and the provider refusal that undoes the hide.
    v_rev := NULL; v_author := NULL;
    SELECT x.id, x.customer_id INTO v_rev, v_author
      FROM public.reviews x JOIN public.profiles p ON p.id = x.customer_id JOIN auth.users u ON u.id = p.id
     WHERE p.role = 'customer' AND NOT u.is_anonymous AND x.customer_id IS DISTINCT FROM v_admin ORDER BY x.id LIMIT 1;
    IF v_rev IS NULL THEN
      RAISE NOTICE 'S0C_SELFTEST: no review by a customer to borrow, the remove_ban cases are skipped';
    ELSE
      v_step := 'ban fixture';
      DELETE FROM public.content_reports WHERE reporter_id = v_admin AND content_type = 'review' AND content_id = v_rev;
      INSERT INTO public.content_reports (reporter_id, content_type, content_id, reason, status)
      VALUES (v_admin, 'review', v_rev, 'other', 'pending') RETURNING id INTO v_rid;
      PERFORM set_config('request.jwt.claims', cl_admin, true);
      UPDATE public.reviews SET hidden_at = NULL, hidden_reason = NULL WHERE id = v_rev;
      UPDATE public.profiles SET ugc_banned_until = NULL WHERE id = v_author;
      -- the author becomes a provider in system context (no JWT): the lock then refuses the ban
      PERFORM set_config('request.jwt.claims', '', true);
      UPDATE public.profiles SET role = 'provider' WHERE id = v_author;
      PERFORM set_config('request.jwt.claims', cl_admin, true);
      v_step := 'ban atomicity';
      EXECUTE 'SET LOCAL ROLE authenticated';
      v_ok := true; v_msg := NULL;
      BEGIN
        PERFORM public.admin_moderate_report(v_rid, 'remove_ban', '7d');
      EXCEPTION WHEN OTHERS THEN v_ok := false; v_msg := SQLERRM;
      END;
      EXECUTE 'SET LOCAL ROLE postgres';
      IF v_ok OR v_msg IS DISTINCT FROM 'PROVIDER_LOCKED' THEN
        RAISE EXCEPTION 'S0C_SELFTEST atomicity: wanted PROVIDER_LOCKED, got [%]', CASE WHEN v_msg IS NULL THEN 'OK' WHEN v_msg ~ '^[A-Z_]{3,40}$' THEN v_msg ELSE '(withheld)' END;
      END IF;
      SELECT (x.hidden_at IS NOT NULL) INTO v_hid FROM public.reviews x WHERE x.id = v_rev;
      SELECT cr.status, cr.resolved_by, cr.resolved_at INTO v_rst FROM public.content_reports cr WHERE cr.id = v_rid;
      IF v_hid IS NOT FALSE OR v_rst.status IS DISTINCT FROM 'pending' OR v_rst.resolved_by IS NOT NULL OR v_rst.resolved_at IS NOT NULL
         OR EXISTS (SELECT 1 FROM private.admin_audit WHERE action = 'moderate_report' AND target_ref = v_rid::text)
         OR EXISTS (SELECT 1 FROM public.profiles WHERE id = v_author AND ugc_banned_until IS NOT NULL) THEN
        RAISE EXCEPTION 'S0C_SELFTEST atomicity: the refused ban left a trace (content hidden, report resolved, audit row or ban)';
      END IF;
      -- positive control: the same call on the same rows works once the author is a customer again
      PERFORM set_config('request.jwt.claims', '', true);
      UPDATE public.profiles SET role = 'customer' WHERE id = v_author;
      PERFORM set_config('request.jwt.claims', cl_admin, true);
      v_step := 'ban effect';
      EXECUTE 'SET LOCAL ROLE authenticated';
      v_res := public.admin_moderate_report(v_rid, 'remove_ban', '7d');
      EXECUTE 'SET LOCAL ROLE postgres';
      SELECT (x.hidden_at IS NOT NULL), x.hidden_reason INTO v_hid, v_why FROM public.reviews x WHERE x.id = v_rev;
      SELECT cr.status, cr.resolved_by INTO v_rst FROM public.content_reports cr WHERE cr.id = v_rid;
      SELECT p.ugc_banned_until INTO v_until FROM public.profiles p WHERE p.id = v_author;
      IF v_hid IS NOT TRUE OR v_why IS DISTINCT FROM 'admin_removed' OR v_rst.status IS DISTINCT FROM 'actioned' OR v_rst.resolved_by IS DISTINCT FROM v_admin
         OR v_until IS DISTINCT FROM now() + interval '7 days' OR v_res ->> 'notify' IS DISTINCT FROM 'banned'
         OR (v_res ->> 'author_id')::uuid IS DISTINCT FROM v_author THEN
        RAISE EXCEPTION 'S0C_SELFTEST remove_ban: content, report or ban not as expected';
      END IF;
      IF (SELECT count(*) FROM private.admin_audit WHERE actor_id = v_admin AND at = now()
             AND ((action = 'moderate_report' AND target_ref = v_rid::text) OR (action = 'set_blocked' AND target_ref = v_author::text))) <> 2 THEN
        RAISE EXCEPTION 'S0C_SELFTEST remove_ban: the two audit rows are not there';
      END IF;
    END IF;

    -- the function wrote no notification
    SELECT count(*) INTO v_notif1 FROM public.notifications;
    IF v_notif1 IS DISTINCT FROM v_notif0 THEN
      RAISE EXCEPTION 'S0C_SELFTEST: a moderation call wrote a notification (the client sends the author message)';
    END IF;

    v_step := 'end';
    RAISE EXCEPTION 'S0C_SELFTEST_ROLLBACK';
  EXCEPTION WHEN OTHERS THEN
    IF SQLERRM IS DISTINCT FROM 'S0C_SELFTEST_ROLLBACK' THEN
      EXECUTE 'SET LOCAL ROLE postgres';
      IF SQLERRM LIKE 'S0C_SELFTEST%' THEN RAISE; END IF;
      RAISE EXCEPTION 'S0C_SELFTEST step [%] failed with sqlstate %, message %', v_step, SQLSTATE,
        CASE WHEN SQLERRM ~ '^[A-Z_]{3,40}$' THEN SQLERRM ELSE '(withheld)' END;
    END IF;
  END;
  PERFORM set_config('request.jwt.claims', COALESCE(v_claims0, ''), true);
  EXECUTE 'SET LOCAL ROLE postgres';

  -- the sub-transaction left nothing behind
  IF EXISTS (SELECT 1 FROM private.admin_audit WHERE action IN ('moderate_report', 'set_blocked') AND at = now()) THEN
    RAISE EXCEPTION 'the self-test did not roll back (audit)';
  END IF;
  IF (SELECT count(*) FILTER (WHERE ugc_banned_until IS NOT NULL) FROM public.profiles) IS DISTINCT FROM v_bans0
     OR (SELECT count(*) FILTER (WHERE role NOT IN ('customer', 'admin')) FROM public.profiles) IS DISTINCT FROM v_prov0 THEN
    RAISE EXCEPTION 'the self-test did not roll back (profiles)';
  END IF;
END $$;

-- ─── Assertions: grants, gate, code shape (catalog reads; nothing printed is user data) ───
DO $$
DECLARE
  f text;
  v_def text;
  v_pre text;
  v_gate text := '  IF NOT public.is_admin() OR public.is_anonymous_session() THEN' || E'\n' || '    RAISE EXCEPTION ''NOT_ADMIN''';
BEGIN
  FOREACH f IN ARRAY ARRAY['public.admin_global_search(text)', 'public.admin_moderate_report(uuid,text,text)'] LOOP
    IF to_regprocedure(f) IS NULL THEN RAISE EXCEPTION '% is missing', f; END IF;
    IF NOT COALESCE((SELECT p.prosecdef AND pg_get_userbyid(p.proowner) = 'postgres' AND p.proconfig = CASE WHEN f = 'public.admin_moderate_report(uuid,text,text)' THEN ARRAY['search_path=public, pg_temp'] ELSE ARRAY['search_path=""'] END FROM pg_proc p WHERE p.oid = to_regprocedure(f)), false) THEN
      RAISE EXCEPTION '% is not SECURITY DEFINER / owner postgres / its exact search_path (moderation: public, pg_temp; search: empty)', f;
    END IF;
    IF has_function_privilege('anon', to_regprocedure(f), 'EXECUTE') OR NOT has_function_privilege('authenticated', to_regprocedure(f), 'EXECUTE')
       OR has_function_privilege('service_role', to_regprocedure(f), 'EXECUTE')
       OR EXISTS (SELECT 1 FROM pg_proc p, aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) a WHERE p.oid = to_regprocedure(f) AND a.grantee = 0) THEN
      RAISE EXCEPTION '% EXECUTE is wrong (want authenticated only)', f;
    END IF;
    v_def := pg_get_functiondef(to_regprocedure(f));
    v_pre := substring(v_def FROM position('BEGIN' IN v_def) FOR position(v_gate IN v_def) - position('BEGIN' IN v_def));
    IF position(v_gate IN v_def) = 0 OR v_pre ~* '(select|update|insert|delete|from)' THEN
      RAISE EXCEPTION '% lost its admin gate (it must be the first statement)', f;
    END IF;
    -- no dynamic SQL: the query text never reaches an executed string
    IF v_def ~* '\mexecute\M' THEN RAISE EXCEPTION '% builds dynamic SQL', f; END IF;
  END LOOP;

  v_def := pg_get_functiondef(to_regprocedure('public.admin_global_search(text)'));
  IF position('public.admin_find_users(v_q)' IN v_def) = 0 OR position('public.admin_partner_directory()' IN v_def) = 0
     OR position('ESCAPE ''\''' IN v_def) = 0 OR v_def ~* '(insert|update|delete) ' THEN
    RAISE EXCEPTION 'admin_global_search lost a code shape (reuse of the user and partner functions, LIKE escape, read-only)';
  END IF;

  v_def := pg_get_functiondef(to_regprocedure('public.admin_moderate_report(uuid,text,text)'));
  IF position('''BAD_ACTION''' IN v_def) = 0 OR position('''BAD_DURATION''' IN v_def) = 0 OR position('''NOT_FOUND''' IN v_def) = 0
     OR position('''ALREADY_RESOLVED''' IN v_def) = 0 OR position('''UNSUPPORTED_TYPE''' IN v_def) = 0 OR position('''CONTENT_GONE''' IN v_def) = 0
     OR position('''NO_AUTHOR''' IN v_def) = 0 OR position('''SELF''' IN v_def) = 0 OR position('''ADMIN''' IN v_def) = 0
     OR position('''GUEST_TARGET''' IN v_def) = 0 OR position('''PROVIDER_LOCKED''' IN v_def) = 0
     OR position('resolved_by = auth.uid()' IN v_def) = 0 OR position('INSERT INTO private.admin_audit' IN v_def) = 0
     OR position('public.admin_set_listing_hidden(v_cid, v_hide)' IN v_def) = 0 OR position('FOR UPDATE' IN v_def) = 0 THEN
    RAISE EXCEPTION 'admin_moderate_report lost a refusal or a write';
  END IF;
  -- it writes no notification (the 1066_notification_type writer count is untouched)
  IF v_def ~* '(insert_notification|notifications)' THEN
    RAISE EXCEPTION 'admin_moderate_report touches notifications';
  END IF;
  -- the client cannot name who resolved: no parameter carries it
  IF (SELECT pg_get_function_arguments(to_regprocedure('public.admin_moderate_report(uuid,text,text)'))) IS DISTINCT FROM
     'p_report_id uuid, p_action text, p_ban_duration text DEFAULT NULL::text' THEN
    RAISE EXCEPTION 'admin_moderate_report has an unexpected argument list';
  END IF;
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
VALUES ('20261272_admin_search_moderation.sql', '1e6acb2566f015c14a1daf4a26cec8d27c00ca50534e066f9396c77d8114f920')
ON CONFLICT (filename) DO UPDATE
  SET checksum = excluded.checksum, applied_at = now(), applied_by = current_user;
-- ─── ledger:stamp:end ────────────────────────────────────────────────
COMMIT;

RESET ROLE;

NOTIFY pgrst, 'reload schema';

-- ─── Verification after applying (read-only, run alone) ─────────────────────
--   verify_schema QUERY 1: the 20261272_admin_search_moderation rows read OK.
--
-- ─── Rollback ───────────────────────────────────────────────────────────────
--   DROP FUNCTION public.admin_global_search(text), public.admin_moderate_report(uuid, text, text);
--   then restore the verify_schema pin on the vehicles-touching DEFINER set, and delete the schema_migrations_applied row.
