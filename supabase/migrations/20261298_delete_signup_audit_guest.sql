-- ═══════════════════════════════════════════════════════════════════════════
-- 20261298 — delete the one guest the 2026-12-16 sign-up audit created on the emulator
-- ═══════════════════════════════════════════════════════════════════════════
--
-- The audit tapped "Misafir olarak devam et" in ADA Preview on the Android emulator, which created a guest in
-- production (Preview shares the production database). Guests have no delete option in the app. Berke (2026-12-16):
-- delete that guest, nothing else.
--
-- WHAT IT DELETES: the guest matching this signature: anonymous, no email, created 14:03:15–14:03:35 UTC on
-- 2026-12-16, a customer profile, no push token. The audit's screenshots put the tap between 14:03:20 and 14:03:27;
-- read-only probe run 49821438747 (sealed, vault) found exactly one guest in this window, and the same single guest
-- count in the three minutes around it. The file refuses unless exactly one row matches and no other guest shares the
-- window, so a different set deletes nothing.
-- WHY NO ID HERE: the workflow prints this file to Actions logs, which are public. Messages carry no counts.
-- Signed-up accounts cannot be reached: the match and the DELETE require is_anonymous, and the file asserts
-- the signed-up count is unchanged.
-- Cascades: the guest's profiles row and anything hanging off it (as in 20261200).
--
-- Apply: supabase-migrate. Irreversible.
-- ═══════════════════════════════════════════════════════════════════════════

SET ROLE postgres;

BEGIN;

SET LOCAL lock_timeout = '5s';

DO $$
DECLARE
  v_ids      uuid[];
  v_deleted  int;
  v_accounts bigint;
  v_guests   bigint;
BEGIN
  SELECT array_agg(u.id)
    INTO v_ids
    FROM auth.users u
    JOIN public.profiles p ON p.id = u.id
   WHERE u.is_anonymous AND u.email IS NULL AND u.deleted_at IS NULL
     AND u.created_at >= '2026-12-16 14:03:15+00' AND u.created_at < '2026-12-16 14:03:35+00'
     AND p.role = 'customer' AND p.push_token IS NULL;

  IF coalesce(array_length(v_ids, 1), 0) IS DISTINCT FROM 1 THEN
    RAISE EXCEPTION 'the guests matching the signature are not exactly the one the probe found. Nothing deleted.';
  END IF;

  -- Any other guest from the same window, whatever its profile looks like, makes the match ambiguous.
  IF EXISTS (SELECT 1 FROM auth.users u
              WHERE u.is_anonymous AND u.id <> ALL(v_ids)
                AND u.created_at >= '2026-12-16 14:03:15+00' AND u.created_at < '2026-12-16 14:03:35+00') THEN
    RAISE EXCEPTION 'another guest was created in the same window. Nothing deleted.';
  END IF;

  SELECT count(*) FILTER (WHERE NOT is_anonymous), count(*) FILTER (WHERE is_anonymous)
    INTO v_accounts, v_guests FROM auth.users;

  DELETE FROM auth.users WHERE id = ANY(v_ids) AND is_anonymous;
  GET DIAGNOSTICS v_deleted = ROW_COUNT;

  IF v_deleted IS DISTINCT FROM 1 THEN
    RAISE EXCEPTION 'the delete did not remove exactly the one guest. Rolling back.';
  END IF;
  IF (SELECT count(*) FROM auth.users WHERE NOT is_anonymous) IS DISTINCT FROM v_accounts THEN
    RAISE EXCEPTION 'the signed-up count changed. Rolling back.';
  END IF;
  IF (SELECT count(*) FROM auth.users WHERE is_anonymous) IS DISTINCT FROM v_guests - 1 THEN
    RAISE EXCEPTION 'the guest count did not fall by exactly one. Rolling back.';
  END IF;
  IF EXISTS (SELECT 1 FROM public.profiles WHERE id = ANY(v_ids))
     OR EXISTS (SELECT 1 FROM public.notifications WHERE user_id = ANY(v_ids)) THEN
    RAISE EXCEPTION 'dependent rows survived the delete. Rolling back.';
  END IF;
END $$;

COMMIT;

RESET ROLE;
