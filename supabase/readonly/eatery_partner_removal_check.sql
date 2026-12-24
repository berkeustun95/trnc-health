-- Read-only, public tables only. Run BEFORE and AFTER 20261327 (eatery partner removal) and compare.
-- The removed partner is described by what it was (website ordering), never by name:
--   before: 1 website partner with its menu; after: 0 partners, 0 items, 0 tap counters on those three lines.
--   "tap counters matching no partner" must be the SAME before and after (its counters were deleted, not left behind).
--   Every other partner line (name, on/off, item count) must be identical before and after.
WITH items AS (
  SELECT partner_id, count(*) AS n FROM public.eatery_menu_items GROUP BY partner_id
), website AS (
  SELECT id FROM public.eatery_partners WHERE order_method = 'website'
)
SELECT 1 AS ord, 'control: role bypasses RLS (false = a 0 may be RLS)' AS what,
       (SELECT rolbypassrls FROM pg_catalog.pg_roles WHERE rolname = current_user)::text AS partner, NULL::boolean AS is_active, NULL::bigint AS n
UNION ALL SELECT 2, 'website partners', NULL, NULL, (SELECT count(*) FROM website)
UNION ALL SELECT 3, 'menu items of website partners', NULL, NULL,
       (SELECT count(*) FROM public.eatery_menu_items WHERE partner_id IN (SELECT id FROM website))
UNION ALL SELECT 4, 'tap counters of website partners', NULL, NULL,
       (SELECT count(*) FROM public.contact_events WHERE module = 'eatery' AND entity_id IN (SELECT id FROM website))
UNION ALL SELECT 5, 'eatery tap counters matching no partner', NULL, NULL,
       (SELECT count(*) FROM public.contact_events c
         WHERE c.module = 'eatery' AND NOT EXISTS (SELECT 1 FROM public.eatery_partners p WHERE p.id = c.entity_id))
UNION ALL SELECT 6, 'partner: menu items', p.name, p.is_active, coalesce(i.n, 0)
  FROM public.eatery_partners p LEFT JOIN items i ON i.partner_id = p.id
ORDER BY ord, partner;
