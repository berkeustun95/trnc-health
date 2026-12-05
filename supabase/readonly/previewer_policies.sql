-- Read-only: every RLS policy that uses is_previewer() (the 1120 reuse contract counts them).
-- Expected after 20261255: 9 rows = 8 SELECT policies + one INSERT, the restrictive ce_cars_live_only on contact_events
-- (negated: Preview taps are excluded in the database; Berke answer 7, 2026-12-03). Before it is applied: 8 rows.
SELECT schemaname, tablename, policyname, cmd, roles::text AS roles, (with_check IS NOT NULL) AS has_with_check,
       (coalesce(qual,'') LIKE '%is_active%') AS mentions_is_active,
       (coalesce(qual,'') LIKE '%''staged''%') AS mentions_staged
FROM pg_policies
WHERE coalesce(qual,'') LIKE '%is_previewer()%' OR coalesce(with_check,'') LIKE '%is_previewer()%'
ORDER BY 1, 2, 3;
