-- Read-only. Store-update popup shows since 2026-11-21 (app_update_events, 20261051): aggregate counts per
-- platform x tier x runtime_version only. The table holds no identifiers; nothing per row is read.
-- Sealed result (vault only). Controls: the total, and whether this role bypasses RLS (false + zero rows may be RLS).
SELECT 'shown' AS item, platform, tier, coalesce(runtime_version, '-') AS runtime_version, count(*)::text AS shows
  FROM public.app_update_events
 WHERE created_at >= '2026-11-21'
 GROUP BY platform, tier, runtime_version
UNION ALL
SELECT 'control: total since 2026-11-21', '-', '-', '-',
       (SELECT count(*) FROM public.app_update_events WHERE created_at >= '2026-11-21')::text
UNION ALL
SELECT 'control: role bypasses RLS', '-', '-', '-',
       (SELECT rolbypassrls FROM pg_catalog.pg_roles WHERE rolname = current_user)::text
 ORDER BY 1, 2, 3, 4;
