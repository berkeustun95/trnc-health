-- Where does each of the four check-in switches stand, and what stands in the way of turning the draw on? Read-only: settings and catalog, no user rows.
-- Expect: all_four_off true, four parts each 'off' with no start date, admin_refuses_on true, guard_on_table true, guard_matches true.
-- guard_pieces_in true means the 20261351 fix is in, so the table's own lock no longer blocks 'on'; admin_refuses_on is what still does (only a new migration can set it).
WITH parts AS (
  SELECT w.part, COALESCE(s.mode, '(no row)') AS mode, s.live_from
    FROM (VALUES ('draw'), ('questions'), ('photos'), ('hidden')) AS w(part)
    LEFT JOIN public.checkin_part_settings s ON s.part = w.part
), fn AS (
  SELECT n.nspname || '.' || p.proname AS name, md5(p.prosrc) AS body, p.oid, p.prosrc
    FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
   WHERE (n.nspname, p.proname) IN (('public','admin_set_checkin_part'), ('private','draw_on_guard'), ('private','draw_guardian_ready'))
)
SELECT (SELECT bool_and(mode = 'off') FROM parts) AS all_four_off,
       (SELECT json_agg(json_build_object('part', part, 'mode', mode, 'live_from', live_from) ORDER BY part) FROM parts) AS switches,
       COALESCE((SELECT bool_and(body = 'b8a01049ae95f3c6565c04e7ef4b067d') FROM fn WHERE name = 'public.admin_set_checkin_part'), false) AS admin_refuses_on,
       COALESCE((SELECT bool_and(body = '1c03f49dbfe24754a88d9d85dde6753b') FROM fn WHERE name = 'private.draw_on_guard'), false) AS guard_matches,
       EXISTS (SELECT 1 FROM pg_trigger t JOIN fn ON fn.oid = t.tgfoid AND fn.name = 'private.draw_on_guard'
                WHERE t.tgrelid = to_regclass('public.checkin_part_settings') AND t.tgname = 'checkin_draw_on_guard' AND t.tgenabled = 'A') AS guard_on_table,
       (EXISTS (SELECT 1 FROM public.schema_migrations_applied WHERE filename = '20261351_checkin_draw_gaps.sql')
        AND EXISTS (SELECT 1 FROM fn WHERE name = 'private.draw_guardian_ready')) AS guard_pieces_in,
       now() AS read_at;
