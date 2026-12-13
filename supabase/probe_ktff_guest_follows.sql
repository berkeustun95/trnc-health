-- Canlı Skor follow needs an account (Berke, 2026-12-13): how much guest follow data migration 20261285 will delete. READ-ONLY, one SELECT, sealed.
-- Counts only: no user id, no e-mail, no token, no team or match. A guest = auth.users.is_anonymous IS TRUE.
-- guest_rows_*: guest rows in each of the four tables 20261285 clears; guest_users_with_follow = distinct guest users with a team or
-- match follow; guest_users_any_row = distinct guest users with a row in any of the four. ktff_follow_sends is not read: it is the
-- send ledger and 20261285 leaves it alone.
-- READ THIS FIRST: every count below means something ONLY when role_bypasses_rls is true or role_is_superuser is true. count(*) never
-- returns NULL, and a role that RLS filters (these tables have RLS on and no policy for it) reads 0 rows, indistinguishable from "no
-- guest rows". If both role controls are false, discard the whole result.
-- Further controls: control_*_rows_visible are the total rows the role sees in each table (a table that is really empty also prints 0,
-- so they prove nothing alone: they are read beside the role controls); control_auth_users_visible and control_guest_users_exist
-- say auth.users is readable and has at least one guest.
-- Run (from main, only after Berke's go to merge this probe):  gh workflow run supabase-readonly -f file=supabase/probe_ktff_guest_follows.sql
-- Open: node scripts/readonly-results.mjs <run-id>
WITH g AS (SELECT id FROM auth.users WHERE is_anonymous IS TRUE)
SELECT json_build_object(
  'role_bypasses_rls',                  (SELECT rolbypassrls FROM pg_roles WHERE rolname = current_user),
  'role_is_superuser',                  (SELECT rolsuper FROM pg_roles WHERE rolname = current_user),
  'control_team_follows_rows_visible',  (SELECT count(*) FROM public.ktff_team_follows),
  'control_match_follows_rows_visible', (SELECT count(*) FROM public.ktff_match_follows),
  'control_settings_rows_visible',      (SELECT count(*) FROM public.ktff_follow_settings),
  'control_no_token_rows_visible',      (SELECT count(*) FROM public.ktff_follow_no_token),
  'control_auth_users_visible',         EXISTS (SELECT 1 FROM auth.users),
  'control_guest_users_exist',          EXISTS (SELECT 1 FROM g),
  'guest_rows_team_follows',            (SELECT count(*) FROM public.ktff_team_follows t WHERE t.user_id IN (SELECT id FROM g)),
  'guest_rows_match_follows',           (SELECT count(*) FROM public.ktff_match_follows t WHERE t.user_id IN (SELECT id FROM g)),
  'guest_rows_settings',                (SELECT count(*) FROM public.ktff_follow_settings t WHERE t.user_id IN (SELECT id FROM g)),
  'guest_rows_no_token',                (SELECT count(*) FROM public.ktff_follow_no_token t WHERE t.user_id IN (SELECT id FROM g)),
  'guest_users_with_follow',            (SELECT count(*) FROM (SELECT user_id FROM public.ktff_team_follows UNION SELECT user_id FROM public.ktff_match_follows) f WHERE f.user_id IN (SELECT id FROM g)),
  'guest_users_any_row',                (SELECT count(*) FROM (SELECT user_id FROM public.ktff_team_follows UNION SELECT user_id FROM public.ktff_match_follows
                                                                UNION SELECT user_id FROM public.ktff_follow_settings UNION SELECT user_id FROM public.ktff_follow_no_token) f WHERE f.user_id IN (SELECT id FROM g))
) AS result;
