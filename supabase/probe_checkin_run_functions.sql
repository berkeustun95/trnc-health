-- The seven existing functions that 20261341-20261345 replace: is each live body the one those files expect? Read-only, catalog only.
-- Expect 7 checked, 7 matching, every overloads = 1. Anything else: do not start the apply run.
WITH want(sig, expected) AS (VALUES
  ('public.checkin_write(uuid,text,uuid,text,double precision,double precision,double precision,double precision,double precision)', '5d4ae51ca6b607b5f25d91a2e079316c'),
  ('public.auto_hide_reported_content()', '0086880ee1dd279cc27ed29275904e37'),
  ('public.admin_moderate_report(uuid,text,text)', 'd16c15b95b0fb0ec8e81162e8309d2a3'),
  ('public.admin_content_author(text,uuid)', 'a6035824be3d55b9491b72c6b1dd1d83'),
  ('public.check_in(uuid,double precision,double precision,double precision)', '9e09e0286611d1c1c51c76c57c97ed90'),
  ('public.get_checkin_feed(uuid,timestamptz,uuid,integer,text)', 'a1528b1666f2981645170bcaeb2c94fd'),
  ('public.explore_category_counts()', '4c6c7b5fbe17326d27718561d381bb4c')
), live AS (
  SELECT w.sig, w.expected, md5(p.prosrc) AS live_md5,
         (SELECT count(*) FROM pg_proc o JOIN pg_namespace n ON n.oid = o.pronamespace
           WHERE n.nspname = 'public' AND o.proname = split_part(split_part(w.sig, '(', 1), '.', 2)) AS overloads
    FROM want w LEFT JOIN pg_proc p ON p.oid = to_regprocedure(w.sig)
)
SELECT count(*) AS functions_checked,
       count(*) FILTER (WHERE live_md5 IS NOT DISTINCT FROM expected) AS functions_matching,
       json_agg(json_build_object('function', split_part(sig, '(', 1), 'matches', live_md5 IS NOT DISTINCT FROM expected,
                                  'live', COALESCE(live_md5, '(missing)'), 'expected', expected, 'overloads', overloads) ORDER BY sig) AS detail,
       now() AS read_at
  FROM live;
