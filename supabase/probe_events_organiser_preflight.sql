-- Events organiser 20261290 pre-apply probe (read-only, catalog only; the result is SEALED). Reads catalog definitions only: no user rows, no counts of data,
-- no ids. For each body 20261290 replaces, md5(prosrc) beside the md5 the migration pins, so a "repo only" pin is confirmed (or refused) BEFORE
-- the apply. ev_guard_write is pinned on md5(pg_get_functiondef) (the convention of probe run 48287988251).
select json_build_object(
  'bodies', (
    select json_agg(json_build_object('fn', f.sig, 'exists', p.oid is not null, 'md5', case when p.oid is not null then md5(p.prosrc) end,
                                      'pinned', f.pin, 'match', case when p.oid is not null then md5(p.prosrc) = f.pin end) order by f.sig)
    from (values
      ('public.event_public_card(uuid)', '13d62867a40c2305170c4489409c15ab'),
      ('public.event_going_count(uuid)', 'a8e36815e1faa887fe98b7957812287c'),
      ('public.event_going_counts(uuid[])', '589c516f8b74d8afb150c72756c0437f'),
      ('public.my_event_plans()', '85e5d2ae60bd27f8a7924270e7cdda10'),
      ('public.explore_category_counts()', '4458ac075496704d09906ff9f5914df1'),
      ('public.check_in(uuid,double precision,double precision,double precision)', '525ab1bf5421dcf5aeb2ab2e3408c3a0'),
      ('public.checkin_write(uuid,text,uuid,text,double precision,double precision,double precision,double precision,double precision)', '5d4ae51ca6b607b5f25d91a2e079316c'),
      ('public.get_checkin_feed(uuid,timestamptz,uuid,integer,text)', '1afbbfba3f7b0ed477b8c6d00f66a0a5'),
      ('public.auto_hide_reported_content()', '3c9cf19cbf51d97048202bd90bcbe3fe')
    ) as f(sig, pin) left join pg_proc p on p.oid = to_regprocedure(f.sig)),
  'ev_guard_write_def_md5', (select md5(pg_get_functiondef(to_regprocedure('public.ev_guard_write()')))),
  'ev_guard_write_expected', 'd6d3cb25c4c0cc4d62892d1260ba5641',
  'events_columns', (select count(*) from pg_attribute where attrelid = to_regclass('public.events') and attnum > 0 and not attisdropped),
  'events_policies', (select string_agg(policyname, ', ' order by policyname collate "C") from pg_policies where schemaname = 'public' and tablename = 'events'),
  'triggers', (select json_agg(json_build_object('table', t.tgrelid::regclass::text, 'name', t.tgname, 'enabled', t.tgenabled::text, 'def', pg_get_triggerdef(t.oid))
                               order by t.tgrelid::regclass::text, t.tgname collate "C")
                 from pg_trigger t where not t.tgisinternal and t.tgrelid in (to_regclass('public.events'), to_regclass('public.places'),
                   to_regclass('public.profiles'), to_regclass('public.content_reports'), to_regclass('public.event_going'), to_regclass('auth.users'))),
  'policies', (select json_agg(json_build_object('table', schemaname || '.' || tablename, 'name', policyname, 'cmd', cmd, 'permissive', permissive,
                                                 'roles', roles::text) order by schemaname, tablename, policyname collate "C")
                 from pg_policies where (schemaname = 'public' and tablename in ('events', 'places', 'event_going', 'content_reports'))
                    or (schemaname = 'storage' and tablename = 'objects')),
  'definer_functions_reading_events_or_places', (select json_agg(json_build_object('fn', p.oid::regprocedure::text,
                                                 'anon', has_function_privilege('anon', p.oid, 'EXECUTE'),
                                                 'authenticated', has_function_privilege('authenticated', p.oid, 'EXECUTE')) order by p.oid::regprocedure::text)
                 from pg_proc p join pg_namespace n on n.oid = p.pronamespace
                where n.nspname in ('public', 'private') and p.prokind = 'f' and p.prosecdef
                  and p.prosrc ~* '\m(from|join)\s+(public\.)?(events|places)\M'),
  'storage_objects_has_metadata', (select exists (select 1 from pg_attribute where attrelid = to_regclass('storage.objects') and attname = 'metadata' and not attisdropped)),
  'content_reports_check', (select pg_get_constraintdef(oid) from pg_constraint where conname = 'content_reports_content_type_check'),
  'notifications_check', (select pg_get_constraintdef(oid) from pg_constraint where conname = 'notifications_type_check')
) as organiser_preflight;
