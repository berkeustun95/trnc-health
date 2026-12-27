-- ═══════════════════════════════════════════════════════════════════════════
-- 20261327: remove one never-launched eatery partner (data only)
-- ═══════════════════════════════════════════════════════════════════════════
--
-- A partner that was set up for website ordering and never switched on is removed for good. NOT REVERSIBLE: there is no
-- undo file, and the rows are gone once this commits.
--
-- Data only. No table, column, policy, grant, trigger or function is created or changed. No profile is written.
--
-- WHY NO NAME, SLUG, ID OR NUMBER: supabase-migrate prints this file to a PUBLIC Actions log. The partner is chosen by
-- what it is (the signature below) and every message is fixed text.
--
-- precount: required
-- Before this file is sent, the engine runs the companion count in supabase/migration_precounts/ (same file name), read
-- only, and stops unless it matches exactly one partner with no order. The file checks both again itself.
--
-- THE SIGNATURE: website ordering, switched off, and exactly 83 menu items. Anything but exactly one match aborts, zero
-- included.
--
-- What goes: that partner's tap counters (public.contact_events, module 'eatery'), its row in private.partner_off if it
-- has one, and the partner itself. The partner delete cascades by foreign key to its menu items (and through them their
-- options), photos, orders (none: an order aborts this file first; their events would follow), private.eatery_partner_pins
-- and private.eatery_partner_devices.
-- What stays: every private.admin_audit row (the record of what an admin did), every other partner and its menu, every
-- other tap counter and switch row, the shared columns, and the images in storage (pruned separately, after this).
--
-- FOREIGN KEYS AND TRIGGERS, read from the catalog of the real migration chain by scripts/test-eatery-partner-removal-sql.mjs:
-- the cascades above are every foreign key that reaches these rows. public.contact_events has no foreign key to a partner,
-- which is why it is deleted here by hand. No trigger on the deleted tables fires on DELETE. Two private PIN logs
-- (eatery_pin_attempts, eatery_pin_resets) carry a partner id with no foreign key: they are records of what was done, like
-- admin_audit, and are not touched.
--
-- CONCURRENCY: the tables are locked against writes (reads carry on) before anything is counted, so no order, menu item,
-- tap or switch row can appear between a check and the delete. lock_timeout bounds the wait.
--
-- WHO CAN READ / WRITE WHAT: unchanged. RLS stays on everywhere with the same policies and grants; this file only deletes
-- rows as the owner.
--
-- NO verify_schema OBJECT: it creates nothing.
--
-- Re-runnable: once its own ledger row exists it does nothing.

SET ROLE postgres;

BEGIN;

SET LOCAL lock_timeout = '5s';

LOCK TABLE public.eatery_partners, public.eatery_menu_items, public.eatery_orders, public.contact_events, private.partner_off
  IN SHARE ROW EXCLUSIVE MODE;

DO $$
DECLARE
  v_ids       uuid[];
  v_id        uuid;
  v_audit     bigint;
  v_partners  text;
  v_items     text;
  v_taps      bigint;
  v_switches  text;
BEGIN
  IF EXISTS (SELECT 1 FROM public.schema_migrations_applied WHERE filename = '20261327_eatery_partner_removal.sql') THEN
    RETURN;
  END IF;

  v_ids := ARRAY(
    SELECT p.id FROM public.eatery_partners p WHERE
-- signature:begin
      p.order_method = 'website' AND p.is_active IS NOT DISTINCT FROM false
      AND (SELECT count(*) FROM public.eatery_menu_items i WHERE i.partner_id = p.id) = 83
-- signature:end
  );
  IF cardinality(v_ids) IS DISTINCT FROM 1 THEN
    RAISE EXCEPTION 'eatery partner removal: the signature does not match exactly one partner. Nothing applied; stop and ask Berke.';
  END IF;
  v_id := v_ids[1];

  PERFORM 1 FROM public.eatery_partners WHERE id = v_id FOR UPDATE;
  IF EXISTS (SELECT 1 FROM public.eatery_orders WHERE partner_id = v_id) THEN
    RAISE EXCEPTION 'eatery partner removal: the partner has an order. Nothing applied; stop and ask Berke.';
  END IF;

  -- Everything that must not move, captured before.
  SELECT count(*) INTO v_audit FROM private.admin_audit WHERE target_kind = 'partner' AND target_ref = 'eatery:' || v_id::text;
  SELECT md5(coalesce(string_agg(to_jsonb(p)::text, ',' ORDER BY p.id), '')) INTO v_partners
    FROM public.eatery_partners p WHERE p.id <> v_id;
  SELECT md5(coalesce(string_agg(s.partner_id::text || ':' || s.n::text, ',' ORDER BY s.partner_id), '')) INTO v_items
    FROM (SELECT partner_id, count(*) AS n FROM public.eatery_menu_items WHERE partner_id <> v_id GROUP BY partner_id) s;
  SELECT count(*) INTO v_taps FROM public.contact_events WHERE NOT (module = 'eatery' AND entity_id = v_id);
  SELECT md5(coalesce(string_agg(to_jsonb(o)::text, ',' ORDER BY o.kind, o.ref), '')) INTO v_switches
    FROM private.partner_off o WHERE NOT (o.kind = 'eatery' AND o.ref = v_id::text);

  BEGIN
    DELETE FROM public.contact_events WHERE module = 'eatery' AND entity_id = v_id;
    DELETE FROM private.partner_off WHERE kind = 'eatery' AND ref = v_id::text;
    DELETE FROM public.eatery_partners WHERE id = v_id;
  EXCEPTION WHEN OTHERS THEN
    -- A native error message or DETAIL can carry ids, and the engine prints it to a public log.
    RAISE EXCEPTION 'eatery partner removal: the delete failed (SQLSTATE %). Nothing applied.', SQLSTATE;
  END;

  IF EXISTS (SELECT 1 FROM public.eatery_partners WHERE id = v_id)
     OR EXISTS (SELECT 1 FROM public.eatery_menu_items WHERE partner_id = v_id)
     OR EXISTS (SELECT 1 FROM public.contact_events WHERE module = 'eatery' AND entity_id = v_id)
     OR EXISTS (SELECT 1 FROM private.partner_off WHERE kind = 'eatery' AND ref = v_id::text) THEN
    RAISE EXCEPTION 'eatery partner removal: something of the partner is left. Nothing applied.';
  END IF;
  IF v_audit IS DISTINCT FROM
     (SELECT count(*) FROM private.admin_audit WHERE target_kind = 'partner' AND target_ref = 'eatery:' || v_id::text) THEN
    RAISE EXCEPTION 'eatery partner removal: admin_audit changed. Nothing applied.';
  END IF;
  IF v_partners IS DISTINCT FROM
     (SELECT md5(coalesce(string_agg(to_jsonb(p)::text, ',' ORDER BY p.id), '')) FROM public.eatery_partners p WHERE p.id <> v_id)
     OR v_items IS DISTINCT FROM
     (SELECT md5(coalesce(string_agg(s.partner_id::text || ':' || s.n::text, ',' ORDER BY s.partner_id), ''))
        FROM (SELECT partner_id, count(*) AS n FROM public.eatery_menu_items WHERE partner_id <> v_id GROUP BY partner_id) s)
     OR v_taps IS DISTINCT FROM
     (SELECT count(*) FROM public.contact_events WHERE NOT (module = 'eatery' AND entity_id = v_id))
     OR v_switches IS DISTINCT FROM
     (SELECT md5(coalesce(string_agg(to_jsonb(o)::text, ',' ORDER BY o.kind, o.ref), ''))
        FROM private.partner_off o WHERE NOT (o.kind = 'eatery' AND o.ref = v_id::text)) THEN
    RAISE EXCEPTION 'eatery partner removal: something belonging to someone else changed. Nothing applied.';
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
VALUES ('20261327_eatery_partner_removal.sql', '0906b06a229ec6ea0083465e3039c9ff86c3b66dd4e9638e0d3dcf648de26687')
ON CONFLICT (filename) DO UPDATE
  SET checksum = excluded.checksum, applied_at = now(), applied_by = current_user;
-- ─── ledger:stamp:end ────────────────────────────────────────────────
COMMIT;

RESET ROLE;
