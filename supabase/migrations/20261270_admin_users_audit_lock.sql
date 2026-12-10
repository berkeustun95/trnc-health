-- ═══════════════════════════════════════════════════════════════════════════
-- 20261270 — Admin redesign slice 0 (file b): users, the admin audit log, the provider lock
-- ═══════════════════════════════════════════════════════════════════════════
--
-- Contents:
--   1. private.admin_audit: who did what to whom, written only by the admin functions below. RLS on, ZERO policies, no
--      privilege for PUBLIC / anon / authenticated / service_role (table, columns). Rows are kept 12 months (section 5).
--      A delete of a profile nulls the deleted person's id out of the log (AFTER DELETE trigger, no foreign key, no
--      RAISE path: it can never block an account deletion). public.admin_audit_recent(limit) is the admin read.
--   2. private.guard_provider_profile() + trigger on public.profiles (BEFORE UPDATE OF role, ugc_banned_until): a row
--      whose role is NOT customer/admin (provider, organizer, estate_agent, home_service_provider, ...) can no longer have
--      its role or its posting ban changed by anyone holding a user session, admins included: PROVIDER_LOCKED.
--      "System context" = no user JWT (auth.uid() IS NULL: migrations, cron, service-key jobs, the SQL runner) and passes.
--      LIVE EFFECT ON THE OLD ADMIN TABS (Users / Agents / Home services / Insurance write profiles.role directly): a
--      provider-role row can no longer be demoted or banned from the app. Berke accepted this (2026-12-09, Q8). Moving a
--      CUSTOMER row to a provider role is unaffected (the lock looks at the OLD role).
--   3. Admin functions (all SECURITY DEFINER, search_path empty, gate = is_admin() AND NOT is_anonymous_session()):
--        admin_find_users(q)          search by display name / e-mail / exact id; FULL e-mail (Berke, 2026-12-09)
--        admin_recent_signups(limit)  newest non-guest accounts
--        admin_user_card(user_id)     profile, e-mail, role, ban, platform (derived, no raw user agent), reports AGAINST
--                                     their content and reports FILED by them, side by side
--        admin_set_user_role(user_id, new_role)      customer <-> admin only
--        admin_set_user_blocked(user_id, duration)   '7d' | '30d' | 'permanent' | 'none'
--      Refusal codes (RAISE message, SQLSTATE P0001 unless noted):
--        NOT_ADMIN (42501) · BAD_ROLE · BAD_DURATION · NOT_FOUND · GUEST_TARGET · PROVIDER_LOCKED (role)
--        · SELF_DEMOTE · LAST_ADMIN · SELF · ADMIN · PROVIDER (block) · GUEST_TARGET (block).
--   4. Both writers append to the audit log in the same statement block as the change.
--   5. Retention (Berke: keep 12 months, then delete): pg_cron 'purge-admin-audit', daily 03:47 UTC, plus its data_jobs row
--      (kind retention, not switchable, stale after 36 hours).
--
-- WHO CAN READ / WRITE WHAT AFTER THIS FILE
--   private.admin_audit: nobody through the API. No privilege for PUBLIC, anon, authenticated or service_role (the service
--     key included); RLS on with no policy. Only the SECURITY DEFINER functions below (owner postgres) write it, and only
--     admin_audit_recent reads it for the app. The retention cron job runs as postgres.
--   The five admin functions + admin_audit_recent: EXECUTE for authenticated only (revoked from PUBLIC, anon, service_role).
--     Each refuses at its first statement with NOT_ADMIN unless the caller is an admin with a real (non-guest) session. A
--     customer, a provider, a guest and a signed-out caller can read or write none of it.
--   The admin e-mail view: only an admin session, only through admin_find_users / admin_recent_signups / admin_user_card.
--   private.guard_provider_profile / admin_audit_forget_user / helpers: no EXECUTE for any client role; they run as triggers
--     or are called by the functions above.
--
-- TRIGGER ORDER on public.profiles BEFORE UPDATE (alphabetical): check_profile_name_content, guard_checkin_notice_columns,
-- guard_marketplace_notice_columns, guard_profile_ban, guard_provider_profile (this file; profiles_age_confirmed_stamp is
-- OF age_confirmed_at only). For a ban change on a provider row: a non-admin session is refused first by guard_profile_ban
-- ('ugc_banned_until is admin-only'), an admin session passes it and meets PROVIDER_LOCKED here, a no-JWT ban change is
-- refused by guard_profile_ban exactly as before (unchanged). For a role change the only guard is this one.
--
-- Public logs: no ids, e-mails, names or counts are printed. The self-test borrows real rows inside a sub-transaction that
-- always rolls back (the sentinel raise below); nothing it changes survives.
-- Apply: with the other slice-0 files in ONE supabase-migrate run (name order); dry first, then -f apply=true after Berke's go.
-- ═══════════════════════════════════════════════════════════════════════════

SET ROLE postgres;

BEGIN;

SET LOCAL lock_timeout = '5s';

-- ─── Pre-state ──────────────────────────────────────────────────────────────
DO $$
BEGIN
  IF to_regclass('public.profiles') IS NULL OR to_regclass('auth.users') IS NULL OR to_regclass('auth.sessions') IS NULL
     OR to_regclass('public.content_reports') IS NULL OR to_regclass('public.data_jobs') IS NULL
     OR to_regnamespace('private') IS NULL THEN
    RAISE EXCEPTION 'REFUSING: a table or schema this file needs is missing. Nothing applied.';
  END IF;
  IF to_regprocedure('public.is_admin()') IS NULL OR to_regprocedure('public.is_anonymous_session()') IS NULL
     OR to_regprocedure('auth.uid()') IS NULL OR to_regprocedure('public.guard_profile_ban_column()') IS NULL THEN
    RAISE EXCEPTION 'REFUSING: an auth helper this file relies on is missing. Nothing applied.';
  END IF;
  IF (SELECT count(*) FROM information_schema.columns
       WHERE table_schema = 'public' AND table_name = 'profiles' AND column_name IN ('id', 'role', 'ugc_banned_until', 'display_name')) <> 4 THEN
    RAISE EXCEPTION 'REFUSING: public.profiles lacks a column this file reads. Nothing applied.';
  END IF;
  IF to_regclass('private.admin_audit') IS NOT NULL
     OR EXISTS (SELECT 1 FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
                 WHERE (n.nspname = 'public' AND p.proname IN ('admin_find_users', 'admin_recent_signups', 'admin_user_card',
                          'admin_set_user_role', 'admin_set_user_blocked', 'admin_audit_recent'))
                    OR (n.nspname = 'private' AND p.proname IN ('guard_provider_profile', 'admin_audit_forget_user',
                          'admin_audit_scrub_user', 'admin_ua_platform', 'admin_would_leave_no_admin'))) THEN
    RAISE EXCEPTION 'REFUSING: this file''s objects already exist. Nothing applied.';
  END IF;
  IF EXISTS (SELECT 1 FROM pg_trigger WHERE tgrelid = 'public.profiles'::regclass AND tgname IN ('guard_provider_profile', 'admin_audit_forget_user')) THEN
    RAISE EXCEPTION 'REFUSING: a trigger of this file already exists. Nothing applied.';
  END IF;
  IF EXISTS (SELECT 1 FROM cron.job WHERE jobname = 'purge-admin-audit') OR EXISTS (SELECT 1 FROM public.data_jobs WHERE key = 'purge-admin-audit') THEN
    RAISE EXCEPTION 'REFUSING: the purge-admin-audit job or registry row already exists. Nothing applied.';
  END IF;
END $$;

-- ─── 1. private.admin_audit ─────────────────────────────────────────────────
-- No foreign key on purpose (an FK to users has broken account deletion before): actor_id / target_ref are plain values,
-- nulled by the trigger below when the person they name is deleted. detail carries role names / durations, never ids.
CREATE TABLE private.admin_audit (
  id          uuid        NOT NULL DEFAULT gen_random_uuid(),
  at          timestamptz NOT NULL DEFAULT now(),
  actor_id    uuid,
  action      text        NOT NULL,
  target_kind text        NOT NULL,
  target_ref  text,
  detail      jsonb       NOT NULL DEFAULT '{}'::jsonb,
  CONSTRAINT admin_audit_pkey PRIMARY KEY (id),
  CONSTRAINT admin_audit_action_check CHECK (action ~ '^[a-z_]{1,64}$'),
  CONSTRAINT admin_audit_target_kind_check CHECK (target_kind ~ '^[a-z_]{1,32}$')
);
CREATE INDEX admin_audit_at_idx ON private.admin_audit (at DESC);
CREATE INDEX admin_audit_actor_idx ON private.admin_audit (actor_id);
CREATE INDEX admin_audit_target_idx ON private.admin_audit (target_kind, target_ref);
ALTER TABLE private.admin_audit ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE private.admin_audit FROM PUBLIC, anon, authenticated, service_role;
COMMENT ON TABLE private.admin_audit IS
  'Admin action log (who changed what, when). Written only by the SECURITY DEFINER admin functions; read only through admin_audit_recent. RLS on, no policy, no privilege for PUBLIC / anon / authenticated / service_role. No foreign keys: a profile delete nulls the person out of actor_id / target_ref (AFTER DELETE trigger). Kept 12 months (cron purge-admin-audit). 20261270.';

-- The scrub. Nulling (not deleting) keeps the fact that "an admin changed a role at time T" while the deleted person
-- stops being identifiable. The trigger function swallows its own errors on purpose: a privacy scrub must never be the
-- reason an account deletion fails (the retention job deletes the rows anyway within 12 months). RAISE LOG carries no id.
CREATE FUNCTION private.admin_audit_scrub_user(p_id uuid)
  RETURNS void
  LANGUAGE plpgsql
  SECURITY DEFINER
  SET search_path = ''
AS $fn$
BEGIN
  UPDATE private.admin_audit SET actor_id = NULL WHERE actor_id = p_id;
  UPDATE private.admin_audit SET target_ref = NULL WHERE target_kind = 'user' AND target_ref = p_id::text;
END
$fn$;
ALTER FUNCTION private.admin_audit_scrub_user(uuid) OWNER TO postgres;
REVOKE ALL ON FUNCTION private.admin_audit_scrub_user(uuid) FROM PUBLIC, anon, authenticated, service_role;

CREATE FUNCTION private.admin_audit_forget_user()
  RETURNS trigger
  LANGUAGE plpgsql
  SECURITY DEFINER
  SET search_path = ''
AS $fn$
BEGIN
  BEGIN
    PERFORM private.admin_audit_scrub_user(OLD.id);
  EXCEPTION WHEN OTHERS THEN
    RAISE LOG 'admin_audit_forget_user: scrub skipped (sqlstate %)', SQLSTATE;
  END;
  RETURN OLD;
END
$fn$;
ALTER FUNCTION private.admin_audit_forget_user() OWNER TO postgres;
REVOKE ALL ON FUNCTION private.admin_audit_forget_user() FROM PUBLIC, anon, authenticated, service_role;

CREATE TRIGGER admin_audit_forget_user AFTER DELETE ON public.profiles
  FOR EACH ROW EXECUTE FUNCTION private.admin_audit_forget_user();

-- ─── 2. The provider lock ───────────────────────────────────────────────────
-- "No user JWT" = auth.uid() IS NULL, the test hs_guard_owner_update already uses. auth.uid() reads request.jwt.claims /
-- request.jwt.claim.sub, which only PostgREST sets from a verified token (a service key carries no sub). No function in
-- public / private sets those settings (the self-test below scans pg_proc for the shape), so a user session cannot
-- reach the system-context branch from inside the database.
CREATE FUNCTION private.guard_provider_profile()
  RETURNS trigger
  LANGUAGE plpgsql
  SECURITY DEFINER
  SET search_path = ''
AS $fn$
BEGIN
  IF auth.uid() IS NOT NULL
     AND OLD.role IS NOT NULL AND OLD.role NOT IN ('customer', 'admin')
     AND (NEW.role IS DISTINCT FROM OLD.role OR NEW.ugc_banned_until IS DISTINCT FROM OLD.ugc_banned_until) THEN
    RAISE EXCEPTION 'PROVIDER_LOCKED' USING ERRCODE = 'P0001';
  END IF;
  RETURN NEW;
END
$fn$;
ALTER FUNCTION private.guard_provider_profile() OWNER TO postgres;
REVOKE ALL ON FUNCTION private.guard_provider_profile() FROM PUBLIC, anon, authenticated, service_role;

CREATE TRIGGER guard_provider_profile BEFORE UPDATE OF role, ugc_banned_until ON public.profiles
  FOR EACH ROW EXECUTE FUNCTION private.guard_provider_profile();

-- ─── 3. Helpers (no client EXECUTE) ─────────────────────────────────────────
-- A platform word from a session's user agent; the raw string never leaves the database.
CREATE FUNCTION private.admin_ua_platform(p_ua text)
  RETURNS text
  LANGUAGE sql
  IMMUTABLE
  SET search_path = ''
AS $fn$
  SELECT CASE
           WHEN p_ua IS NULL OR btrim(p_ua) = '' THEN 'unknown'
           WHEN p_ua ~* '(cfnetwork|darwin)' THEN 'ios'
           WHEN p_ua ~* '(okhttp|dalvik)' THEN 'android'
           WHEN p_ua ~* 'mozilla' THEN 'web'
           ELSE 'unknown'
         END
$fn$;
ALTER FUNCTION private.admin_ua_platform(text) OWNER TO postgres;
REVOKE ALL ON FUNCTION private.admin_ua_platform(text) FROM PUBLIC, anon, authenticated, service_role;

-- True when no admin OTHER than p_target exists. Locks every admin row first (id order, so two admins demoting each
-- other at once queue instead of deadlocking); the count is a new statement after the lock, so it sees the other
-- transaction's committed result.
CREATE FUNCTION private.admin_would_leave_no_admin(p_target uuid)
  RETURNS boolean
  LANGUAGE plpgsql
  SECURITY DEFINER
  SET search_path = ''
AS $fn$
BEGIN
  PERFORM 1 FROM public.profiles p WHERE p.role = 'admin' ORDER BY p.id FOR UPDATE;
  RETURN NOT EXISTS (SELECT 1 FROM public.profiles p WHERE p.role = 'admin' AND p.id IS DISTINCT FROM p_target);
END
$fn$;
ALTER FUNCTION private.admin_would_leave_no_admin(uuid) OWNER TO postgres;
REVOKE ALL ON FUNCTION private.admin_would_leave_no_admin(uuid) FROM PUBLIC, anon, authenticated, service_role;

-- ─── 4. The admin functions ─────────────────────────────────────────────────
CREATE FUNCTION public.admin_audit_recent(p_limit integer DEFAULT 50)
  RETURNS jsonb
  LANGUAGE plpgsql
  STABLE
  SECURITY DEFINER
  SET search_path = ''
AS $fn$
BEGIN
  IF NOT public.is_admin() OR public.is_anonymous_session() THEN
    RAISE EXCEPTION 'NOT_ADMIN' USING ERRCODE = '42501';
  END IF;
  RETURN COALESCE((
    SELECT jsonb_agg(jsonb_build_object('id', x.id, 'at', x.at, 'actor_id', x.actor_id, 'action', x.action,
                                        'target_kind', x.target_kind, 'target_ref', x.target_ref, 'detail', x.detail)
                     ORDER BY x.at DESC, x.id)
      FROM (SELECT a.* FROM private.admin_audit a
             ORDER BY a.at DESC, a.id
             LIMIT LEAST(GREATEST(COALESCE(p_limit, 50), 1), 200)) x), '[]'::jsonb);
END
$fn$;

CREATE FUNCTION public.admin_find_users(p_q text)
  RETURNS jsonb
  LANGUAGE plpgsql
  STABLE
  SECURITY DEFINER
  SET search_path = ''
AS $fn$
DECLARE
  v_q   text := btrim(COALESCE(p_q, ''));
  v_pat text;
BEGIN
  IF NOT public.is_admin() OR public.is_anonymous_session() THEN
    RAISE EXCEPTION 'NOT_ADMIN' USING ERRCODE = '42501';
  END IF;
  IF char_length(v_q) < 2 THEN
    RETURN '[]'::jsonb;
  END IF;
  v_pat := '%' || replace(replace(replace(v_q, '\', '\\'), '%', '\%'), '_', '\_') || '%';
  RETURN COALESCE((
    SELECT jsonb_agg(x.j ORDER BY x.created_at DESC)
      FROM (SELECT u.created_at,
                   jsonb_build_object('id', u.id, 'display_name', p.display_name, 'email', u.email, 'role', p.role,
                                      'is_guest', u.is_anonymous, 'ugc_banned_until', p.ugc_banned_until,
                                      'blocked', COALESCE(p.ugc_banned_until > now(), false),
                                      'created_at', u.created_at) AS j
              FROM public.profiles p
              JOIN auth.users u ON u.id = p.id
             WHERE u.id::text = v_q
                OR p.display_name ILIKE v_pat ESCAPE '\'
                OR u.email ILIKE v_pat ESCAPE '\'
             ORDER BY u.created_at DESC
             LIMIT 25) x), '[]'::jsonb);
END
$fn$;

CREATE FUNCTION public.admin_recent_signups(p_limit integer DEFAULT 20)
  RETURNS jsonb
  LANGUAGE plpgsql
  STABLE
  SECURITY DEFINER
  SET search_path = ''
AS $fn$
BEGIN
  IF NOT public.is_admin() OR public.is_anonymous_session() THEN
    RAISE EXCEPTION 'NOT_ADMIN' USING ERRCODE = '42501';
  END IF;
  RETURN COALESCE((
    SELECT jsonb_agg(x.j ORDER BY x.created_at DESC)
      FROM (SELECT u.created_at,
                   jsonb_build_object('id', u.id, 'display_name', p.display_name, 'email', u.email, 'role', p.role,
                                      'is_guest', u.is_anonymous, 'ugc_banned_until', p.ugc_banned_until,
                                      'blocked', COALESCE(p.ugc_banned_until > now(), false),
                                      'created_at', u.created_at) AS j
              FROM public.profiles p
              JOIN auth.users u ON u.id = p.id
             WHERE NOT u.is_anonymous
             ORDER BY u.created_at DESC
             LIMIT LEAST(GREATEST(COALESCE(p_limit, 20), 1), 100)) x), '[]'::jsonb);
END
$fn$;

-- Author of a reported item per content_type = the same mapping as admin_content_author (20261033 / 20261181) plus
-- Bandabuliya listings (marketplace_listings.owner_id, as AdminScreen's AUTHOR_COL).
CREATE FUNCTION public.admin_user_card(p_user_id uuid)
  RETURNS jsonb
  LANGUAGE plpgsql
  STABLE
  SECURITY DEFINER
  SET search_path = ''
AS $fn$
DECLARE
  v_found    boolean;
  v_email    text;
  v_guest    boolean;
  v_created  timestamptz;
  v_last     timestamptz;
  v_name     text;
  v_role     text;
  v_until    timestamptz;
  v_platform text;
  v_ag_total int;
  v_ag_pend  int;
  v_fi_total int;
  v_fi_pend  int;
BEGIN
  IF NOT public.is_admin() OR public.is_anonymous_session() THEN
    RAISE EXCEPTION 'NOT_ADMIN' USING ERRCODE = '42501';
  END IF;
  SELECT u.email, u.is_anonymous, u.created_at, u.last_sign_in_at, p.display_name, p.role, p.ugc_banned_until, true
    INTO v_email, v_guest, v_created, v_last, v_name, v_role, v_until, v_found
    FROM auth.users u JOIN public.profiles p ON p.id = u.id
   WHERE u.id = p_user_id;
  IF v_found IS NOT TRUE THEN
    RAISE EXCEPTION 'NOT_FOUND' USING ERRCODE = 'P0001';
  END IF;
  SELECT private.admin_ua_platform(s.user_agent) INTO v_platform
    FROM auth.sessions s WHERE s.user_id = p_user_id
   ORDER BY COALESCE(s.updated_at, s.created_at) DESC NULLS LAST LIMIT 1;
  SELECT count(*), count(*) FILTER (WHERE cr.status = 'pending') INTO v_ag_total, v_ag_pend
    FROM public.content_reports cr
   WHERE CASE cr.content_type
           WHEN 'review'   THEN EXISTS (SELECT 1 FROM public.reviews x WHERE x.id = cr.content_id AND x.customer_id = p_user_id)
           WHEN 'question' THEN EXISTS (SELECT 1 FROM public.questions x WHERE x.id = cr.content_id AND x.customer_id = p_user_id)
           WHEN 'answer'   THEN EXISTS (SELECT 1 FROM public.answers x WHERE x.id = cr.content_id AND x.provider_id = p_user_id)
           WHEN 'facility' THEN EXISTS (SELECT 1 FROM public.facilities x WHERE x.id = cr.content_id AND x.provider_id = p_user_id)
           WHEN 'place'    THEN EXISTS (SELECT 1 FROM public.places x WHERE x.id = cr.content_id AND x.submitted_by = p_user_id)
           WHEN 'profile'  THEN cr.content_id = p_user_id
           WHEN 'message'  THEN EXISTS (SELECT 1 FROM public.messages x WHERE x.id = cr.content_id AND x.sender_id = p_user_id)
           WHEN 'vehicle'  THEN EXISTS (SELECT 1 FROM public.vehicles x WHERE x.id = cr.content_id AND x.owner_id = p_user_id)
           WHEN 'listing'  THEN EXISTS (SELECT 1 FROM public.marketplace_listings x WHERE x.id = cr.content_id AND x.owner_id = p_user_id)
           ELSE false
         END;
  SELECT count(*), count(*) FILTER (WHERE cr.status = 'pending') INTO v_fi_total, v_fi_pend
    FROM public.content_reports cr WHERE cr.reporter_id = p_user_id;
  RETURN jsonb_build_object(
    'id', p_user_id, 'display_name', v_name, 'email', v_email, 'role', v_role,
    'is_guest', v_guest, 'ugc_banned_until', v_until,
    'blocked', COALESCE(v_until > now(), false),
    'created_at', v_created, 'last_sign_in_at', v_last,
    'platform', COALESCE(v_platform, 'unknown'),
    'reports_against', jsonb_build_object('total', v_ag_total, 'pending', v_ag_pend),
    'reports_filed', jsonb_build_object('total', v_fi_total, 'pending', v_fi_pend));
END
$fn$;

CREATE FUNCTION public.admin_set_user_role(p_user_id uuid, p_new_role text)
  RETURNS jsonb
  LANGUAGE plpgsql
  SECURITY DEFINER
  SET search_path = ''
AS $fn$
DECLARE
  v_guest boolean;
  v_old   text;
BEGIN
  IF NOT public.is_admin() OR public.is_anonymous_session() THEN
    RAISE EXCEPTION 'NOT_ADMIN' USING ERRCODE = '42501';
  END IF;
  IF p_new_role IS NULL OR p_new_role NOT IN ('customer', 'admin') THEN
    RAISE EXCEPTION 'BAD_ROLE' USING ERRCODE = 'P0001';
  END IF;
  SELECT u.is_anonymous INTO v_guest FROM auth.users u WHERE u.id = p_user_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'NOT_FOUND' USING ERRCODE = 'P0001';
  END IF;
  IF v_guest THEN
    RAISE EXCEPTION 'GUEST_TARGET' USING ERRCODE = 'P0001';
  END IF;
  SELECT p.role INTO v_old FROM public.profiles p WHERE p.id = p_user_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'NOT_FOUND' USING ERRCODE = 'P0001';
  END IF;
  IF v_old IS NULL OR v_old NOT IN ('customer', 'admin') THEN
    RAISE EXCEPTION 'PROVIDER_LOCKED' USING ERRCODE = 'P0001';
  END IF;
  IF v_old = p_new_role THEN
    RETURN jsonb_build_object('role', v_old, 'changed', false);
  END IF;
  IF p_new_role = 'customer' THEN
    IF p_user_id IS NOT DISTINCT FROM auth.uid() THEN
      RAISE EXCEPTION 'SELF_DEMOTE' USING ERRCODE = 'P0001';
    END IF;
    IF private.admin_would_leave_no_admin(p_user_id) THEN
      RAISE EXCEPTION 'LAST_ADMIN' USING ERRCODE = 'P0001';
    END IF;
  END IF;
  UPDATE public.profiles SET role = p_new_role WHERE id = p_user_id;
  INSERT INTO private.admin_audit (actor_id, action, target_kind, target_ref, detail)
  VALUES (auth.uid(), 'set_role', 'user', p_user_id::text, jsonb_build_object('from', v_old, 'to', p_new_role));
  RETURN jsonb_build_object('role', p_new_role, 'changed', true);
END
$fn$;

-- Block = the posting / messaging ban (profiles.ugc_banned_until), same column and same 2999-01-01 "permanent" as the
-- old Reports tab. Every refusal applies to every duration including 'none': a guest (a ban is evaded by the next
-- anonymous sign-in and guests cannot post anyway), an admin, a provider-role row (the trigger would refuse it) and the
-- caller themself are simply not blockable here, so the app never offers it.
CREATE FUNCTION public.admin_set_user_blocked(p_user_id uuid, p_duration text)
  RETURNS jsonb
  LANGUAGE plpgsql
  SECURITY DEFINER
  SET search_path = ''
AS $fn$
DECLARE
  v_guest boolean;
  v_role  text;
  v_until timestamptz;
BEGIN
  IF NOT public.is_admin() OR public.is_anonymous_session() THEN
    RAISE EXCEPTION 'NOT_ADMIN' USING ERRCODE = '42501';
  END IF;
  IF p_duration IS NULL OR p_duration NOT IN ('7d', '30d', 'permanent', 'none') THEN
    RAISE EXCEPTION 'BAD_DURATION' USING ERRCODE = 'P0001';
  END IF;
  IF p_user_id IS NOT DISTINCT FROM auth.uid() THEN
    RAISE EXCEPTION 'SELF' USING ERRCODE = 'P0001';
  END IF;
  SELECT u.is_anonymous INTO v_guest FROM auth.users u WHERE u.id = p_user_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'NOT_FOUND' USING ERRCODE = 'P0001';
  END IF;
  IF v_guest THEN
    RAISE EXCEPTION 'GUEST_TARGET' USING ERRCODE = 'P0001';
  END IF;
  SELECT p.role INTO v_role FROM public.profiles p WHERE p.id = p_user_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'NOT_FOUND' USING ERRCODE = 'P0001';
  END IF;
  IF v_role = 'admin' THEN
    RAISE EXCEPTION 'ADMIN' USING ERRCODE = 'P0001';
  END IF;
  IF v_role IS NULL OR v_role <> 'customer' THEN
    RAISE EXCEPTION 'PROVIDER' USING ERRCODE = 'P0001';
  END IF;
  v_until := CASE p_duration
               WHEN '7d'        THEN now() + interval '7 days'
               WHEN '30d'       THEN now() + interval '30 days'
               WHEN 'permanent' THEN TIMESTAMPTZ '2999-01-01 00:00:00+00'
               ELSE NULL
             END;
  UPDATE public.profiles SET ugc_banned_until = v_until WHERE id = p_user_id;
  INSERT INTO private.admin_audit (actor_id, action, target_kind, target_ref, detail)
  VALUES (auth.uid(), 'set_blocked', 'user', p_user_id::text, jsonb_build_object('duration', p_duration));
  RETURN jsonb_build_object('ugc_banned_until', v_until);
END
$fn$;

DO $$
DECLARE f text;
BEGIN
  FOREACH f IN ARRAY ARRAY['public.admin_audit_recent(integer)', 'public.admin_find_users(text)', 'public.admin_recent_signups(integer)',
                           'public.admin_user_card(uuid)', 'public.admin_set_user_role(uuid,text)', 'public.admin_set_user_blocked(uuid,text)'] LOOP
    EXECUTE format('ALTER FUNCTION %s OWNER TO postgres', f);
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC, anon, service_role', f);
    EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO authenticated', f);
  END LOOP;
END $$;

COMMENT ON FUNCTION public.admin_audit_recent(integer) IS 'Admin only: newest admin_audit rows (limit 1-200, default 50) as a jsonb array. 20261270.';
COMMENT ON FUNCTION public.admin_find_users(text) IS 'Admin only: up to 25 accounts matching a display name, e-mail (full) or exact id; query under 2 characters returns []. 20261270.';
COMMENT ON FUNCTION public.admin_recent_signups(integer) IS 'Admin only: newest non-guest accounts (limit 1-100, default 20) with full e-mail. 20261270.';
COMMENT ON FUNCTION public.admin_user_card(uuid) IS 'Admin only: profile, full e-mail, role, ban, platform word (ios / android / web / unknown, from the latest session user agent), reports_against and reports_filed {total, pending}; NOT_FOUND when absent. 20261270.';
COMMENT ON FUNCTION public.admin_set_user_role(uuid, text) IS 'Admin only: customer <-> admin. Refuses BAD_ROLE, NOT_FOUND, GUEST_TARGET, PROVIDER_LOCKED, SELF_DEMOTE, LAST_ADMIN; audited. 20261270.';
COMMENT ON FUNCTION public.admin_set_user_blocked(uuid, text) IS 'Admin only: 7d / 30d / permanent (2999-01-01) / none on a customer row. Refuses BAD_DURATION, SELF, NOT_FOUND, GUEST_TARGET, ADMIN, PROVIDER; audited. 20261270.';

-- ─── 5. Retention: 12 months, daily 03:47 UTC ───────────────────────────────
INSERT INTO public.data_jobs (key, runner, kind, cron_jobnames, schedule_note, expected_every, sort) VALUES
  ('purge-admin-audit', 'cron_sql', 'retention', ARRAY['purge-admin-audit'], NULL, interval '36 hours', 51)
ON CONFLICT (key) DO NOTHING;

SELECT cron.unschedule('purge-admin-audit') WHERE EXISTS (SELECT 1 FROM cron.job WHERE jobname = 'purge-admin-audit');
SELECT cron.schedule('purge-admin-audit', '47 3 * * *',
  $$ DELETE FROM private.admin_audit WHERE at < now() - interval '12 months' $$);

-- ─── Self-test (inside the transaction; the sentinel raise rolls every change back) ──────
-- Real rows are borrowed (an admin, two customers, a guest) and changed only inside the sub-transaction. Output carries
-- step numbers and codes only.
DO $$
DECLARE
  v_admin  uuid;
  v_c      uuid;
  v_d      uuid;
  v_guest  uuid;
  v_nobody uuid := gen_random_uuid();
  v_claims0 text := current_setting('request.jwt.claims', true);
  cl_admin text;
  cl_adminguest text;
  cl_cust text;
  r        record;
  v_msg    text;
  v_state  text;
  v_ok     boolean;
  v_pass   boolean;
  v_n      int;
BEGIN
  SELECT p.id INTO v_admin FROM public.profiles p JOIN auth.users u ON u.id = p.id
   WHERE p.role = 'admin' AND NOT u.is_anonymous ORDER BY p.id LIMIT 1;
  SELECT p.id INTO v_c FROM public.profiles p JOIN auth.users u ON u.id = p.id
   WHERE p.role = 'customer' AND NOT u.is_anonymous ORDER BY p.id LIMIT 1;
  SELECT p.id INTO v_d FROM public.profiles p JOIN auth.users u ON u.id = p.id
   WHERE p.role = 'customer' AND NOT u.is_anonymous AND p.id IS DISTINCT FROM v_c ORDER BY p.id DESC LIMIT 1;
  SELECT u.id INTO v_guest FROM auth.users u WHERE u.is_anonymous ORDER BY u.id LIMIT 1;
  IF v_admin IS NULL OR v_c IS NULL OR v_d IS NULL THEN
    RAISE EXCEPTION 'S0B_SELFTEST: need one admin and two customer profiles to run the controls with';
  END IF;
  IF v_guest IS NULL THEN RAISE NOTICE 'S0B_SELFTEST: no guest account to borrow, the guest cases are skipped'; END IF;

  cl_admin      := json_build_object('sub', v_admin, 'role', 'authenticated')::text;
  cl_adminguest := json_build_object('sub', v_admin, 'role', 'authenticated', 'is_anonymous', true)::text;
  cl_cust       := json_build_object('sub', v_c, 'role', 'authenticated')::text;

  BEGIN
    FOR r IN
      SELECT * FROM (
        -- Group 1: every admin function x every kind of caller. The admin row is each denial's positive control.
        SELECT 1 AS g, c.o AS o1, f.o AS o2, f.fname || ' / ' || c.cname AS label, c.claims, c.dbrole, f.stmt, c.want
          FROM (VALUES
                  (1, 'audit_recent',  'SELECT public.admin_audit_recent(1)'),
                  (2, 'find_users',    format('SELECT public.admin_find_users(%L)', 'zz')),
                  (3, 'recent_signups','SELECT public.admin_recent_signups(1)'),
                  (4, 'user_card',     format('SELECT public.admin_user_card(%L)', v_d)),
                  (5, 'set_user_role', format('SELECT public.admin_set_user_role(%L, %L)', v_d, 'customer')),
                  (6, 'set_blocked',   format('SELECT public.admin_set_user_blocked(%L, %L)', v_d, 'none'))
               ) f(o, fname, stmt)
          CROSS JOIN (VALUES
                  (1, 'customer',               cl_cust,       'authenticated', 'NOT_ADMIN'),
                  (2, 'admin sub, guest flag',  cl_adminguest, 'authenticated', 'NOT_ADMIN'),
                  (3, 'signed in, no sub',      '',            'authenticated', 'NOT_ADMIN'),
                  (4, 'anon role',              '',            'anon',          'PERM'),
                  (5, 'admin',                  cl_admin,      'authenticated', 'OK')
               ) c(o, cname, claims, dbrole, want)
        UNION ALL
        -- Group 2: the provider lock on public.profiles (as the table owner, so RLS and column grants stay out of the way).
        SELECT 2, s.n, 0, s.label, s.claims, s.dbrole, s.stmt, s.want
          FROM (VALUES
            (10, 'lock: no JWT turns a customer into a provider (system context)', '', 'postgres',
                 format('UPDATE public.profiles SET role = %L WHERE id = %L', 'provider', v_c), 'OK'),
            (11, 'lock: the provider (non-admin JWT) cannot change its own role', cl_cust, 'postgres',
                 format('UPDATE public.profiles SET role = %L WHERE id = %L', 'customer', v_c), 'PROVIDER_LOCKED'),
            (12, 'lock: an admin JWT cannot change a provider role', cl_admin, 'postgres',
                 format('UPDATE public.profiles SET role = %L WHERE id = %L', 'customer', v_c), 'PROVIDER_LOCKED'),
            (13, 'lock: an admin JWT cannot ban a provider', cl_admin, 'postgres',
                 format('UPDATE public.profiles SET ugc_banned_until = now() + interval %L WHERE id = %L', '1 day', v_c), 'PROVIDER_LOCKED'),
            (14, 'lock: a non-admin JWT cannot ban a provider (this lock or the older admin-only guard)', cl_cust, 'postgres',
                 format('UPDATE public.profiles SET ugc_banned_until = now() + interval %L WHERE id = %L', '1 day', v_c),
                 'PROVIDER_LOCKED|ugc_banned_until is admin-only'),
            (15, 'lock: an unchanged role value on a provider row is not a change', cl_admin, 'postgres',
                 format('UPDATE public.profiles SET role = role, ugc_banned_until = ugc_banned_until WHERE id = %L', v_c), 'OK'),
            (16, 'lock: another column on a provider row stays writable', cl_admin, 'postgres',
                 format('UPDATE public.profiles SET display_name = display_name WHERE id = %L', v_c), 'OK'),
            (17, 'lock: no JWT may move a provider to organizer (system context)', '', 'postgres',
                 format('UPDATE public.profiles SET role = %L WHERE id = %L', 'organizer', v_c), 'OK'),
            (18, 'lock: an organizer is locked like any provider', cl_admin, 'postgres',
                 format('UPDATE public.profiles SET role = %L WHERE id = %L', 'customer', v_c), 'PROVIDER_LOCKED'),
            (19, 'lock: admin JWT may ban a customer', cl_admin, 'postgres',
                 format('UPDATE public.profiles SET ugc_banned_until = now() + interval %L WHERE id = %L', '1 day', v_d), 'OK'),
            (20, 'lock: admin JWT may clear a customer ban', cl_admin, 'postgres',
                 format('UPDATE public.profiles SET ugc_banned_until = NULL WHERE id = %L', v_d), 'OK'),
            (21, 'lock: admin JWT may move a customer to a provider role (onboarding path)', cl_admin, 'postgres',
                 format('UPDATE public.profiles SET role = %L WHERE id = %L', 'provider', v_d), 'OK'),
            (22, 'lock: no JWT restores that row to customer', '', 'postgres',
                 format('UPDATE public.profiles SET role = %L WHERE id = %L', 'customer', v_d), 'OK'),
            (23, 'lock: admin JWT may promote a customer by direct update', cl_admin, 'postgres',
                 format('UPDATE public.profiles SET role = %L WHERE id = %L', 'admin', v_d), 'OK'),
            (24, 'lock: admin JWT may demote an admin by direct update', cl_admin, 'postgres',
                 format('UPDATE public.profiles SET role = %L WHERE id = %L', 'customer', v_d), 'OK'),
            -- Group 2b: admin_set_user_role refusals (v_c is an organizer here)
            (30, 'role: self demotion', cl_admin, 'authenticated',
                 format('SELECT public.admin_set_user_role(%L, %L)', v_admin, 'customer'), 'SELF_DEMOTE'),
            (31, 'role: unknown role', cl_admin, 'authenticated',
                 format('SELECT public.admin_set_user_role(%L, %L)', v_d, 'superuser'), 'BAD_ROLE'),
            (32, 'role: provider is not a role this function sets', cl_admin, 'authenticated',
                 format('SELECT public.admin_set_user_role(%L, %L)', v_d, 'provider'), 'BAD_ROLE'),
            (33, 'role: null role', cl_admin, 'authenticated',
                 format('SELECT public.admin_set_user_role(%L, %L)', v_d, NULL), 'BAD_ROLE'),
            (34, 'role: organizer target, promote', cl_admin, 'authenticated',
                 format('SELECT public.admin_set_user_role(%L, %L)', v_c, 'admin'), 'PROVIDER_LOCKED'),
            (35, 'role: organizer target, demote', cl_admin, 'authenticated',
                 format('SELECT public.admin_set_user_role(%L, %L)', v_c, 'customer'), 'PROVIDER_LOCKED'),
            (36, 'role: unknown account', cl_admin, 'authenticated',
                 format('SELECT public.admin_set_user_role(%L, %L)', v_nobody, 'admin'), 'NOT_FOUND'),
            (37, 'role: guest target', cl_admin, 'authenticated',
                 format('SELECT public.admin_set_user_role(%L, %L)', v_guest, 'admin'), CASE WHEN v_guest IS NULL THEN 'SKIP' ELSE 'GUEST_TARGET' END),
            (38, 'role: customer -> admin works', cl_admin, 'authenticated',
                 format('SELECT public.admin_set_user_role(%L, %L)', v_d, 'admin'), 'OK'),
            (39, 'role: ... and the row now reads admin', '', 'postgres',
                 format('SELECT 1 / CASE WHEN (SELECT role FROM public.profiles WHERE id = %L) = %L THEN 1 ELSE 0 END', v_d, 'admin'), 'OK'),
            (40, 'role: admin -> customer works (another admin exists, it is not the caller)', cl_admin, 'authenticated',
                 format('SELECT public.admin_set_user_role(%L, %L)', v_d, 'customer'), 'OK'),
            (41, 'role: ... and the row now reads customer', '', 'postgres',
                 format('SELECT 1 / CASE WHEN (SELECT role FROM public.profiles WHERE id = %L) = %L THEN 1 ELSE 0 END', v_d, 'customer'), 'OK'),
            (42, 'role: repeating a change is a no-op', cl_admin, 'authenticated',
                 format('SELECT public.admin_set_user_role(%L, %L)', v_d, 'customer'), 'OK'),
            (43, 'role: exactly the two real changes were audited, with the caller as actor', '', 'postgres',
                 format('SELECT 1 / CASE WHEN (SELECT count(*) FROM private.admin_audit WHERE action = %L AND target_kind = %L AND target_ref = %L AND actor_id = %L AND at = now()) = 2 THEN 1 ELSE 0 END',
                        'set_role', 'user', v_d::text, v_admin), 'OK'),
            -- Group 2c: admin_set_user_blocked
            (50, 'block: self', cl_admin, 'authenticated',
                 format('SELECT public.admin_set_user_blocked(%L, %L)', v_admin, '7d'), 'SELF'),
            (51, 'block: bad duration', cl_admin, 'authenticated',
                 format('SELECT public.admin_set_user_blocked(%L, %L)', v_d, 'forever'), 'BAD_DURATION'),
            (52, 'block: organizer target', cl_admin, 'authenticated',
                 format('SELECT public.admin_set_user_blocked(%L, %L)', v_c, '7d'), 'PROVIDER'),
            (53, 'block: organizer target, clearing too', cl_admin, 'authenticated',
                 format('SELECT public.admin_set_user_blocked(%L, %L)', v_c, 'none'), 'PROVIDER'),
            (54, 'block: guest target', cl_admin, 'authenticated',
                 format('SELECT public.admin_set_user_blocked(%L, %L)', v_guest, '7d'), CASE WHEN v_guest IS NULL THEN 'SKIP' ELSE 'GUEST_TARGET' END),
            (55, 'block: unknown account', cl_admin, 'authenticated',
                 format('SELECT public.admin_set_user_blocked(%L, %L)', v_nobody, '7d'), 'NOT_FOUND'),
            (56, 'block: no JWT makes a customer an admin (system context)', '', 'postgres',
                 format('UPDATE public.profiles SET role = %L WHERE id = %L', 'admin', v_d), 'OK'),
            (57, 'block: admin target', cl_admin, 'authenticated',
                 format('SELECT public.admin_set_user_blocked(%L, %L)', v_d, '7d'), 'ADMIN'),
            (58, 'block: admin target, clearing too', cl_admin, 'authenticated',
                 format('SELECT public.admin_set_user_blocked(%L, %L)', v_d, 'none'), 'ADMIN'),
            (59, 'block: no JWT restores the customer', '', 'postgres',
                 format('UPDATE public.profiles SET role = %L WHERE id = %L', 'customer', v_d), 'OK'),
            (60, 'block: 7d works', cl_admin, 'authenticated',
                 format('SELECT public.admin_set_user_blocked(%L, %L)', v_d, '7d'), 'OK'),
            (61, 'block: ... and reads now + 7 days', '', 'postgres',
                 format('SELECT 1 / CASE WHEN (SELECT ugc_banned_until FROM public.profiles WHERE id = %L) = now() + interval %L THEN 1 ELSE 0 END', v_d, '7 days'), 'OK'),
            (62, 'block: 30d works', cl_admin, 'authenticated',
                 format('SELECT public.admin_set_user_blocked(%L, %L)', v_d, '30d'), 'OK'),
            (63, 'block: ... and reads now + 30 days', '', 'postgres',
                 format('SELECT 1 / CASE WHEN (SELECT ugc_banned_until FROM public.profiles WHERE id = %L) = now() + interval %L THEN 1 ELSE 0 END', v_d, '30 days'), 'OK'),
            (64, 'block: permanent works', cl_admin, 'authenticated',
                 format('SELECT public.admin_set_user_blocked(%L, %L)', v_d, 'permanent'), 'OK'),
            (65, 'block: ... and reads 2999-01-01', '', 'postgres',
                 format('SELECT 1 / CASE WHEN (SELECT ugc_banned_until FROM public.profiles WHERE id = %L) = TIMESTAMPTZ %L THEN 1 ELSE 0 END', v_d, '2999-01-01 00:00:00+00'), 'OK'),
            (66, 'block: none clears', cl_admin, 'authenticated',
                 format('SELECT public.admin_set_user_blocked(%L, %L)', v_d, 'none'), 'OK'),
            (67, 'block: ... and reads no ban', '', 'postgres',
                 format('SELECT 1 / CASE WHEN (SELECT ugc_banned_until FROM public.profiles WHERE id = %L) IS NULL THEN 1 ELSE 0 END', v_d), 'OK'),
            (68, 'block: five writes audited (one is group 1''s positive control), caller as actor', '', 'postgres',
                 format('SELECT 1 / CASE WHEN (SELECT count(*) FROM private.admin_audit WHERE action = %L AND target_ref = %L AND actor_id = %L AND at = now()) = 5 THEN 1 ELSE 0 END',
                        'set_blocked', v_d::text, v_admin), 'OK'),
            -- Group 2d: reads
            (70, 'card: unknown account', cl_admin, 'authenticated',
                 format('SELECT public.admin_user_card(%L)', v_nobody), 'NOT_FOUND'),
            (71, 'card: shape (full e-mail key, platform word, both report counters)', cl_admin, 'authenticated',
                 format('SELECT 1 / CASE WHEN (public.admin_user_card(%L)) ? %L AND (public.admin_user_card(%L) ->> %L) IN (%L, %L, %L, %L) AND jsonb_typeof(public.admin_user_card(%L) -> %L -> %L) = %L AND jsonb_typeof(public.admin_user_card(%L) -> %L -> %L) = %L THEN 1 ELSE 0 END',
                        v_d, 'email', v_d, 'platform', 'ios', 'android', 'web', 'unknown',
                        v_d, 'reports_against', 'total', 'number', v_d, 'reports_filed', 'total', 'number'), 'OK'),
            (72, 'find: exact id finds the account and carries the e-mail key', cl_admin, 'authenticated',
                 format('SELECT 1 / CASE WHEN jsonb_array_length(public.admin_find_users(%L)) = 1 AND (public.admin_find_users(%L) -> 0) ? %L THEN 1 ELSE 0 END', v_d::text, v_d::text, 'email'), 'OK'),
            (73, 'find: a one-character query returns nothing', cl_admin, 'authenticated',
                 format('SELECT 1 / CASE WHEN public.admin_find_users(%L) = %L::jsonb THEN 1 ELSE 0 END', 'a', '[]'), 'OK'),
            (74, 'recent signups: a jsonb array', cl_admin, 'authenticated',
                 format('SELECT 1 / CASE WHEN jsonb_typeof(public.admin_recent_signups(5)) = %L THEN 1 ELSE 0 END', 'array'), 'OK'),
            (75, 'audit: this transaction''s rows are readable by an admin (positive control)', cl_admin, 'authenticated',
                 'SELECT 1 / CASE WHEN jsonb_array_length(public.admin_audit_recent(200)) >= 1 THEN 1 ELSE 0 END', 'OK'),
            -- Group 2e: the audit scrub (function directly; a real profile delete is not borrowed from live data)
            (80, 'scrub: three borrowed-id rows', '', 'postgres',
                 format('INSERT INTO private.admin_audit (actor_id, action, target_kind, target_ref) VALUES (%L, %L, %L, %L), (%L, %L, %L, %L), (%L, %L, %L, %L)',
                        v_d, 'selftest', 'user', v_d::text,  v_admin, 'selftest', 'user', v_d::text,  v_admin, 'selftest', 'partner', v_d::text), 'OK'),
            (81, 'scrub: run it for the person', '', 'postgres',
                 format('SELECT private.admin_audit_scrub_user(%L)', v_d), 'OK'),
            (82, 'scrub: no row still names the person as actor or as a user target', '', 'postgres',
                 format('SELECT 1 / CASE WHEN NOT EXISTS (SELECT 1 FROM private.admin_audit WHERE action = %L AND (actor_id = %L OR (target_kind = %L AND target_ref = %L))) THEN 1 ELSE 0 END',
                        'selftest', v_d, 'user', v_d::text), 'OK'),
            (83, 'scrub: control, the other actor and the non-user target are untouched', '', 'postgres',
                 format('SELECT 1 / CASE WHEN (SELECT count(*) FROM private.admin_audit WHERE action = %L AND actor_id = %L) = 2 AND (SELECT count(*) FROM private.admin_audit WHERE action = %L AND target_kind = %L AND target_ref = %L) = 1 THEN 1 ELSE 0 END',
                        'selftest', v_admin, 'selftest', 'partner', v_d::text), 'OK'),
            -- Group 2f: the last-admin helper (every other admin demoted by the system, then one added back)
            (90, 'last admin: system demotes every other admin', '', 'postgres',
                 format('UPDATE public.profiles SET role = %L WHERE role = %L AND id <> %L', 'customer', 'admin', v_admin), 'OK'),
            (91, 'last admin: with no other admin the helper says so', '', 'postgres',
                 format('SELECT 1 / CASE WHEN private.admin_would_leave_no_admin(%L) THEN 1 ELSE 0 END', v_admin), 'OK'),
            (92, 'last admin: system adds another admin', '', 'postgres',
                 format('UPDATE public.profiles SET role = %L WHERE id = %L', 'admin', v_d), 'OK'),
            (93, 'last admin: control, with another admin the helper says no', '', 'postgres',
                 format('SELECT 1 / CASE WHEN NOT private.admin_would_leave_no_admin(%L) THEN 1 ELSE 0 END', v_admin), 'OK'),
            -- platform words
            (95, 'platform: iOS app, Android app, browser, empty', '', 'postgres',
                 format('SELECT 1 / CASE WHEN private.admin_ua_platform(%L) = %L AND private.admin_ua_platform(%L) = %L AND private.admin_ua_platform(%L) = %L AND private.admin_ua_platform(NULL) = %L AND private.admin_ua_platform(%L) = %L THEN 1 ELSE 0 END',
                        'ADA/1 CFNetwork/1494 Darwin/23', 'ios', 'okhttp/4.12.0', 'android',
                        'Mozilla/5.0 (X11; Linux x86_64) Chrome/120', 'web', 'unknown', 'curl/8', 'unknown'), 'OK')
          ) s(n, label, claims, dbrole, stmt, want)
      ) q
      WHERE q.want <> 'SKIP'
      ORDER BY q.g, q.o1, q.o2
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
        WHEN r.want = 'OK'   THEN v_ok
        WHEN r.want = 'PERM' THEN NOT v_ok AND v_state = '42501' AND v_msg LIKE 'permission denied%'
        ELSE NOT v_ok AND v_msg = ANY (string_to_array(r.want, '|'))
      END;
      IF NOT v_pass THEN
        RAISE EXCEPTION 'S0B_SELFTEST step g% % (%): got [%] [%], wanted [%]', r.g, r.o1, r.label,
          CASE WHEN v_msg IS NULL THEN 'OK' WHEN v_msg ~ '^[A-Z_]{3,40}$' THEN v_msg ELSE '(withheld)' END, COALESCE(v_state, '-'), r.want;
      END IF;
    END LOOP;

    RAISE EXCEPTION 'S0B_SELFTEST_ROLLBACK';
  EXCEPTION WHEN OTHERS THEN
    IF SQLERRM IS DISTINCT FROM 'S0B_SELFTEST_ROLLBACK' THEN
      IF SQLERRM LIKE 'S0B_SELFTEST%' THEN RAISE; END IF;
      RAISE EXCEPTION 'S0B_SELFTEST failed with sqlstate %, message %', SQLSTATE,
        CASE WHEN SQLERRM ~ '^[A-Z_]{3,40}$' THEN SQLERRM ELSE '(withheld)' END;
    END IF;
  END;
  PERFORM set_config('request.jwt.claims', COALESCE(v_claims0, ''), true);
  EXECUTE 'SET LOCAL ROLE postgres';

  -- the sub-transaction left nothing behind
  IF EXISTS (SELECT 1 FROM private.admin_audit WHERE action IN ('set_role', 'set_blocked', 'selftest')) THEN
    RAISE EXCEPTION 'the self-test did not roll back (audit)';
  END IF;
  SELECT count(*) INTO v_n FROM public.profiles WHERE id IN (v_admin, v_c, v_d) AND role IS DISTINCT FROM
        CASE WHEN id = v_admin THEN 'admin' ELSE 'customer' END;
  IF v_n <> 0 THEN RAISE EXCEPTION 'the self-test did not roll back (profiles)'; END IF;
END $$;

-- ─── Assertions: privileges, policies, triggers, cron, registry, shape (catalog reads; nothing printed is user data) ───
DO $$
DECLARE
  f text;
  v_n int;
  v_names text;
  v_def text;
  v_denied boolean;
  v_ok boolean;
  v_role text;
  v_pre text;
BEGIN
  -- admin_audit: RLS on, the FULL policy set (none), no privilege for any client role (table, columns), a real denial per role
  IF NOT COALESCE((SELECT relrowsecurity FROM pg_class WHERE oid = to_regclass('private.admin_audit')), false) THEN
    RAISE EXCEPTION 'RLS is off on private.admin_audit';
  END IF;
  SELECT count(*), COALESCE(string_agg(policyname, ', ' ORDER BY policyname), 'none') INTO v_n, v_names
    FROM pg_policies WHERE schemaname = 'private' AND tablename = 'admin_audit';
  RAISE NOTICE 'private.admin_audit policies: %', v_names;
  IF v_n <> 0 THEN RAISE EXCEPTION 'private.admin_audit carries policies, expected none'; END IF;
  IF EXISTS (SELECT 1 FROM pg_class c, aclexplode(coalesce(c.relacl, acldefault('r'::"char", c.relowner))) a
              WHERE c.oid = to_regclass('private.admin_audit')
                AND a.grantee IN (0, (SELECT oid FROM pg_roles WHERE rolname = 'anon'), (SELECT oid FROM pg_roles WHERE rolname = 'authenticated'),
                                  (SELECT oid FROM pg_roles WHERE rolname = 'service_role')))
     OR EXISTS (SELECT 1 FROM pg_attribute a, aclexplode(a.attacl) x WHERE a.attrelid = to_regclass('private.admin_audit') AND a.attacl IS NOT NULL
                 AND x.grantee IN (0, (SELECT oid FROM pg_roles WHERE rolname = 'anon'), (SELECT oid FROM pg_roles WHERE rolname = 'authenticated'),
                                   (SELECT oid FROM pg_roles WHERE rolname = 'service_role')))
     OR has_table_privilege('anon', 'private.admin_audit', 'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER')
     OR has_table_privilege('authenticated', 'private.admin_audit', 'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER')
     OR has_table_privilege('service_role', 'private.admin_audit', 'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER') THEN
    RAISE EXCEPTION 'a client role has a privilege on private.admin_audit';
  END IF;
  FOREACH v_role IN ARRAY ARRAY['anon', 'authenticated', 'service_role'] LOOP
    v_denied := false;
    EXECUTE 'SET LOCAL ROLE ' || quote_ident(v_role);
    BEGIN
      PERFORM 1 FROM private.admin_audit LIMIT 1;
    EXCEPTION WHEN insufficient_privilege THEN
      v_denied := true;
    END;
    EXECUTE 'SET LOCAL ROLE postgres';
    IF NOT v_denied THEN RAISE EXCEPTION '% can read private.admin_audit', v_role; END IF;
  END LOOP;
  v_ok := false;
  BEGIN
    PERFORM 1 FROM private.admin_audit LIMIT 1;  -- positive control: the owner still reads it
    v_ok := true;
  EXCEPTION WHEN OTHERS THEN v_ok := false;
  END;
  IF NOT v_ok THEN RAISE EXCEPTION 'the owner cannot read private.admin_audit (the denial checks above prove nothing)'; END IF;

  -- the admin functions: DEFINER, owner postgres, empty search_path, gate first, EXECUTE for authenticated ONLY
  FOREACH f IN ARRAY ARRAY['public.admin_audit_recent(integer)', 'public.admin_find_users(text)', 'public.admin_recent_signups(integer)',
                           'public.admin_user_card(uuid)', 'public.admin_set_user_role(uuid,text)', 'public.admin_set_user_blocked(uuid,text)'] LOOP
    IF NOT COALESCE((SELECT p.prosecdef AND pg_get_userbyid(p.proowner) = 'postgres' AND p.proconfig @> ARRAY['search_path=""'] FROM pg_proc p WHERE p.oid = to_regprocedure(f)), false) THEN
      RAISE EXCEPTION '% is not SECURITY DEFINER / owner postgres / search_path empty', f;
    END IF;
    IF has_function_privilege('anon', to_regprocedure(f), 'EXECUTE') OR NOT has_function_privilege('authenticated', to_regprocedure(f), 'EXECUTE')
       OR has_function_privilege('service_role', to_regprocedure(f), 'EXECUTE')
       OR EXISTS (SELECT 1 FROM pg_proc p, aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) a WHERE p.oid = to_regprocedure(f) AND a.grantee = 0) THEN
      RAISE EXCEPTION '% EXECUTE is wrong (want authenticated only)', f;
    END IF;
    v_def := pg_get_functiondef(to_regprocedure(f));
    v_pre := substring(v_def FROM position('BEGIN' IN v_def) FOR position('  IF NOT public.is_admin() OR public.is_anonymous_session() THEN' || E'\n' || '    RAISE EXCEPTION ''NOT_ADMIN''' IN v_def) - position('BEGIN' IN v_def));
    IF position('  IF NOT public.is_admin() OR public.is_anonymous_session() THEN' || E'\n' || '    RAISE EXCEPTION ''NOT_ADMIN''' IN v_def) = 0
       OR v_pre ~* '(select|update|insert|delete|from)' THEN
      RAISE EXCEPTION '% lost its admin gate (it must be the first statement)', f;
    END IF;
  END LOOP;
  -- private functions: no EXECUTE for any client role or PUBLIC
  FOREACH f IN ARRAY ARRAY['private.guard_provider_profile()', 'private.admin_audit_forget_user()', 'private.admin_audit_scrub_user(uuid)',
                           'private.admin_ua_platform(text)', 'private.admin_would_leave_no_admin(uuid)'] LOOP
    IF to_regprocedure(f) IS NULL THEN RAISE EXCEPTION '% is missing', f; END IF;
    IF has_function_privilege('anon', to_regprocedure(f), 'EXECUTE') OR has_function_privilege('authenticated', to_regprocedure(f), 'EXECUTE')
       OR has_function_privilege('service_role', to_regprocedure(f), 'EXECUTE')
       OR EXISTS (SELECT 1 FROM pg_proc p, aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) a WHERE p.oid = to_regprocedure(f) AND a.grantee <> p.proowner) THEN
      RAISE EXCEPTION '% is callable by a client role', f;
    END IF;
  END LOOP;
  -- positive control for the denials above: the owner can execute the helper
  IF NOT has_function_privilege('postgres', to_regprocedure('private.admin_ua_platform(text)'), 'EXECUTE') THEN
    RAISE EXCEPTION 'the owner cannot execute its own helper';
  END IF;

  -- triggers: shape, enabled, and the BEFORE UPDATE order on profiles (printed: names only)
  IF (SELECT count(*) FROM pg_trigger WHERE tgrelid = 'public.profiles'::regclass AND tgname = 'guard_provider_profile' AND tgenabled <> 'D' AND NOT tgisinternal
        AND pg_get_triggerdef(oid) LIKE '%BEFORE UPDATE OF role, ugc_banned_until ON public.profiles FOR EACH ROW EXECUTE FUNCTION private.guard_provider_profile()%') <> 1 THEN
    RAISE EXCEPTION 'guard_provider_profile is missing or the wrong shape';
  END IF;
  IF (SELECT count(*) FROM pg_trigger WHERE tgrelid = 'public.profiles'::regclass AND tgname = 'admin_audit_forget_user' AND tgenabled <> 'D' AND NOT tgisinternal
        AND pg_get_triggerdef(oid) LIKE '%AFTER DELETE ON public.profiles FOR EACH ROW EXECUTE FUNCTION private.admin_audit_forget_user()%') <> 1 THEN
    RAISE EXCEPTION 'admin_audit_forget_user is missing or the wrong shape';
  END IF;
  SELECT string_agg(tgname, ' > ' ORDER BY tgname) INTO v_names
    FROM pg_trigger WHERE tgrelid = 'public.profiles'::regclass AND NOT tgisinternal AND (tgtype & 2) = 2 AND (tgtype & 16) = 16;
  RAISE NOTICE 'profiles BEFORE UPDATE trigger order: %', v_names;
  v_def := pg_get_functiondef(to_regprocedure('private.guard_provider_profile()'));
  IF position('auth.uid() IS NOT NULL' IN v_def) = 0 OR position('OLD.role NOT IN (''customer'', ''admin'')' IN v_def) = 0
     OR position('RAISE EXCEPTION ''PROVIDER_LOCKED''' IN v_def) = 0 THEN
    RAISE EXCEPTION 'guard_provider_profile lost a code shape';
  END IF;
  v_def := pg_get_functiondef(to_regprocedure('private.admin_audit_forget_user()'));
  IF position('EXCEPTION WHEN OTHERS' IN v_def) = 0 OR position('RAISE LOG' IN v_def) = 0 THEN
    RAISE EXCEPTION 'admin_audit_forget_user can block an account deletion';
  END IF;
  -- the audit table has no foreign key in or out (the slice-6 lesson)
  IF EXISTS (SELECT 1 FROM pg_constraint WHERE contype = 'f' AND (conrelid = to_regclass('private.admin_audit') OR confrelid = to_regclass('private.admin_audit'))) THEN
    RAISE EXCEPTION 'private.admin_audit has a foreign key';
  END IF;
  -- the writers reference the log only through the functions: last-admin wiring is in place
  v_def := pg_get_functiondef(to_regprocedure('public.admin_set_user_role(uuid,text)'));
  IF position('private.admin_would_leave_no_admin' IN v_def) = 0 OR position('''LAST_ADMIN''' IN v_def) = 0
     OR position('''SELF_DEMOTE''' IN v_def) = 0 OR position('''GUEST_TARGET''' IN v_def) = 0 OR position('''PROVIDER_LOCKED''' IN v_def) = 0 THEN
    RAISE EXCEPTION 'admin_set_user_role lost a refusal';
  END IF;

  -- no function in public / private sets the request.jwt settings (the system-context test relies on it)
  SELECT count(*) INTO v_n FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
   WHERE n.nspname IN ('public', 'private') AND p.prosrc ILIKE '%set_config%' AND p.prosrc ILIKE '%request.jwt%';
  IF v_n <> 0 THEN RAISE EXCEPTION 'a function sets request.jwt settings: the provider lock''s system-context test is no longer sound'; END IF;
  IF EXISTS (SELECT 1 FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
              WHERE n.nspname IN ('public', 'private') AND p.prosrc ~* 'set\s+(local\s+)?request\.jwt') THEN
    RAISE EXCEPTION 'a function runs SET request.jwt...';
  END IF;

  -- cron + registry
  IF (SELECT count(*) FROM cron.job WHERE jobname = 'purge-admin-audit' AND active AND schedule = '47 3 * * *'
        AND btrim(command) = 'DELETE FROM private.admin_audit WHERE at < now() - interval ''12 months''') <> 1 THEN
    RAISE EXCEPTION 'the purge-admin-audit cron job is missing or has the wrong schedule / command';
  END IF;
  IF (SELECT count(*) FROM public.data_jobs WHERE cron_jobnames @> ARRAY['purge-admin-audit']) <> 1
     OR NOT EXISTS (SELECT 1 FROM public.data_jobs WHERE key = 'purge-admin-audit' AND runner = 'cron_sql' AND kind = 'retention'
                     AND cron_jobnames = ARRAY['purge-admin-audit'] AND schedule_note IS NULL AND expected_every = interval '36 hours'
                     AND NOT switchable AND NOT paused) THEN
    RAISE EXCEPTION 'the purge-admin-audit data_jobs row is not the intended shape';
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
VALUES ('20261270_admin_users_audit_lock.sql', '8fdb08d9899517e2e5dc31e555450bf240bc8a0adc062df5cfce5e2ee112bb5d')
ON CONFLICT (filename) DO UPDATE
  SET checksum = excluded.checksum, applied_at = now(), applied_by = current_user;
-- ─── ledger:stamp:end ────────────────────────────────────────────────
COMMIT;

RESET ROLE;

NOTIFY pgrst, 'reload schema';

-- ─── Verification after applying (read-only, run alone) ─────────────────────
--   verify_schema QUERY 1: the 20261270_admin_users_audit_lock rows read OK; QUERY 2: purge-admin-audit at 47 3 * * * with the exact delete.
--
-- ─── Rollback ───────────────────────────────────────────────────────────────
--   SELECT cron.unschedule('purge-admin-audit'); DELETE FROM public.data_jobs WHERE key = 'purge-admin-audit';
--   DROP TRIGGER guard_provider_profile ON public.profiles; DROP TRIGGER admin_audit_forget_user ON public.profiles;
--   DROP FUNCTION public.admin_audit_recent(integer), public.admin_find_users(text), public.admin_recent_signups(integer),
--     public.admin_user_card(uuid), public.admin_set_user_role(uuid, text), public.admin_set_user_blocked(uuid, text);
--   DROP FUNCTION private.guard_provider_profile(), private.admin_audit_forget_user(), private.admin_audit_scrub_user(uuid),
--     private.admin_ua_platform(text), private.admin_would_leave_no_admin(uuid);
--   DROP TABLE private.admin_audit;
--   then restore the verify_schema rows and delete the schema_migrations_applied row.
