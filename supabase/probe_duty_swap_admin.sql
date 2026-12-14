-- Read-only probe: why the admin Duty tab swap did nothing (Berke, 2026-12-14), and whether it pushed.
-- 1. every RLS policy on public.duty_list (repo intent: SELECT only, 20260718_capture_5)
-- 2. whether `authenticated` holds UPDATE on duty_list at the grant level
-- 3. admin_push_sends duty_swap rows since 2026-12-13: when, test or live, outcome, and only
--    whether anyone was reached (boolean), never a recipient count or an admin id.
-- Positive control: 'control' prints whether this role can see admin_push_sends at all, so an
-- empty section 3 is not mistaken for "no send".
SELECT 'policy' AS what, policyname || ' | ' || cmd || ' | ' || permissive || ' | roles ' || roles::text AS detail
  FROM pg_policies WHERE schemaname = 'public' AND tablename = 'duty_list'
UNION ALL
SELECT 'rls', 'enabled ' || relrowsecurity || ' | forced ' || relforcerowsecurity
  FROM pg_class WHERE oid = 'public.duty_list'::regclass
UNION ALL
SELECT 'grant', r || ' UPDATE=' || has_table_privilege(r, 'public.duty_list', 'UPDATE')
  FROM unnest(ARRAY['authenticated', 'anon']) r
UNION ALL
SELECT 'control', 'admin_push_sends visible rows (all time) > 0: ' || (EXISTS (SELECT 1 FROM public.admin_push_sends))::text
UNION ALL
SELECT 'duty_swap send', to_char(s.created_at AT TIME ZONE 'Asia/Famagusta', 'YYYY-MM-DD HH24:MI')
       || ' Famagusta | test ' || s.test || ' | outcome ' || s.outcome
       || ' | reached anyone ' || (coalesce(s.push_ok, 0) > 0 OR coalesce(s.notified, 0) > 0)::text
  FROM public.admin_push_sends s
 WHERE s.kind = 'duty_swap' AND s.created_at >= '2026-12-12 22:00+00';
