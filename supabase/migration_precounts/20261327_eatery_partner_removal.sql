-- Companion count of supabase/migrations/20261327_eatery_partner_removal.sql, run read-only by scripts/supabase-migrate.mjs
-- before that file is sent. One statement, one row, integers only. The signature is the migration's, word for word.
WITH m AS (
  SELECT p.id FROM public.eatery_partners p WHERE
-- signature:begin
      p.order_method = 'website' AND p.is_active IS NOT DISTINCT FROM false
      AND (SELECT count(*) FROM public.eatery_menu_items i WHERE i.partner_id = p.id) = 83
-- signature:end
)
SELECT
  (SELECT count(*) FROM m)::int AS matches,
  (SELECT count(*) FROM public.eatery_orders o WHERE o.partner_id IN (SELECT id FROM m))::int AS orders,
  (SELECT count(*) FROM public.contact_events c WHERE c.module = 'eatery' AND c.entity_id IN (SELECT id FROM m))::int AS tap_counters,
  (SELECT count(*) FROM private.admin_audit a WHERE a.target_kind = 'partner' AND a.target_ref IN (SELECT 'eatery:' || id::text FROM m))::int AS admin_audit_rows,
  (SELECT count(*) FROM private.partner_off o WHERE o.kind = 'eatery' AND o.ref IN (SELECT id::text FROM m))::int AS partner_off_rows;
