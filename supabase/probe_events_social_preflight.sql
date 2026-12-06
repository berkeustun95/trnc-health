-- Events social (share / Gidiyorum / map) preflight, 2026-12-06. READ-ONLY, one SELECT, sealed.
-- Reads catalog definitions and EVENT counts only: no user rows, no user ids, no user totals.
-- Answers, before migrations 20261260-20261262 are written:
--   p1  events column types / nullability (id uuid? start_date nullable? last_seen_at present?)
--   p2  the FULL policy set on events, and ev_guard_write as live
--   p3  delete_own_account as live (does it delete auth.users, so ON DELETE CASCADE fires?)
--   p4  pg_cron jobs: name, schedule, active (weekend-digest state; a free slot for event-reminders)
--   p5  upcoming approved Gişe Kıbrıs events: total, without coordinates, starting 00:00-04:59 Asia/Famagusta,
--       with a NULL start_date, and stale against the newest last_seen_at (the off-sale rule)
--   p6  is_anonymous_session() as live
-- Controls: p1 must list events.id; p2 must contain "read approved events".
SELECT json_build_object(
  'p1_events_columns', (
    SELECT json_agg(json_build_object('col', column_name, 'type', data_type, 'nullable', is_nullable, 'default', column_default)
                    ORDER BY column_name)
      FROM information_schema.columns
     WHERE table_schema = 'public' AND table_name = 'events'
       AND column_name IN ('id','start_date','end_date','last_seen_at','status','source','external_id',
                           'latitude','longitude','images','ticket_url','location','created_at')),
  'p2_events_policies', (
    SELECT json_agg(json_build_object('name', policyname, 'cmd', cmd, 'permissive', permissive,
                                      'roles', roles::text, 'qual', qual, 'with_check', with_check) ORDER BY policyname)
      FROM pg_policies WHERE schemaname = 'public' AND tablename = 'events'),
  'p2_events_rls', (SELECT relrowsecurity FROM pg_class WHERE oid = to_regclass('public.events')),
  'p2_ev_guard_write', (SELECT pg_get_functiondef(to_regprocedure('public.ev_guard_write()'))),
  'p3_delete_own_account', (SELECT pg_get_functiondef(to_regprocedure('public.delete_own_account()'))),
  'p4_cron_jobs', (SELECT json_agg(json_build_object('job', jobname, 'schedule', schedule, 'active', active) ORDER BY jobname)
                     FROM cron.job),
  'p5_gisekibris_upcoming', (
    SELECT json_build_object(
             'upcoming_approved', count(*),
             'no_coords', count(*) FILTER (WHERE latitude IS NULL OR longitude IS NULL),
             'start_00_to_0459_local', count(*) FILTER (WHERE extract(hour FROM start_date AT TIME ZONE 'Asia/Famagusta') < 5),
             'stale_vs_newest_seen_20h', count(*) FILTER (WHERE last_seen_at < (SELECT max(last_seen_at) FROM public.events WHERE source = 'gisekibris') - interval '20 hours'),
             'last_seen_null', count(*) FILTER (WHERE last_seen_at IS NULL))
      FROM public.events
     WHERE source = 'gisekibris' AND status = 'approved' AND start_date >= now()),
  'p5_start_date_null_any', (SELECT count(*) FROM public.events WHERE start_date IS NULL),
  'p5_newest_seen', (SELECT max(last_seen_at) FROM public.events WHERE source = 'gisekibris'),
  'p6_is_anonymous_session', (SELECT pg_get_functiondef(to_regprocedure('public.is_anonymous_session()')))
) AS report;
