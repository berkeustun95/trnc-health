-- Events + photo-bucket security gaps, 2026-12-07. READ-ONLY, one SELECT, sealed.
-- Reads catalog definitions and yes/no flags only: no counts of users or rows, no user rows, no user ids.
-- Confirms against the LIVE catalogs the five gaps found from migration files (preflight section F):
--   g1  can a signed-in non-guest INSERT events (grants, full policy set, guard triggers as live)?
--   g2  does an owner's content edit on an APPROVED event keep it approved (trigger bodies as live)?
--   g3  can the owner set source / external_id (same trigger bodies + column INSERT/UPDATE privileges)?
--   g4  is organizer_id readable (column privileges for anon/authenticated, views, functions, realtime)?
--   g5  are event-images / place-photos public, who can write them, and do non-approved rows point into them?
-- Controls: e_policies must contain "read approved events"; s_policies must contain "place_photos_public";
--           e_columns must list organizer_id; c_has_select_anon_title must be true if anon reads events at all.
SELECT json_build_object(
  'pg_version', (SELECT version()),
  'e_columns', (
    SELECT json_agg(json_build_object('col', column_name, 'type', data_type, 'nullable', is_nullable, 'default', column_default)
                    ORDER BY ordinal_position)
      FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'events'),
  'e_rls', (SELECT json_build_object('enabled', relrowsecurity, 'forced', relforcerowsecurity)
              FROM pg_class WHERE oid = to_regclass('public.events')),
  'e_policy_count', (SELECT count(*) FROM pg_policies WHERE schemaname = 'public' AND tablename = 'events'),
  'e_policies', (
    SELECT json_agg(json_build_object('name', policyname, 'cmd', cmd, 'permissive', permissive,
                                      'roles', roles::text, 'qual', qual, 'with_check', with_check) ORDER BY policyname)
      FROM pg_policies WHERE schemaname = 'public' AND tablename = 'events'),
  'e_trigger_count', (SELECT count(*) FROM pg_trigger WHERE tgrelid = to_regclass('public.events') AND NOT tgisinternal),
  'e_triggers', (
    SELECT json_agg(json_build_object('name', t.tgname, 'enabled', t.tgenabled, 'def', pg_get_triggerdef(t.oid),
                                      'fn', p.oid::regprocedure::text, 'secdef', p.prosecdef,
                                      'body', pg_get_functiondef(p.oid)) ORDER BY t.tgname)
      FROM pg_trigger t JOIN pg_proc p ON p.oid = t.tgfoid
     WHERE t.tgrelid = to_regclass('public.events') AND NOT t.tgisinternal),
  'e_table_grants', (
    SELECT json_agg(json_build_object('grantee', grantee, 'priv', privilege_type) ORDER BY grantee, privilege_type)
      FROM information_schema.role_table_grants
     WHERE table_schema = 'public' AND table_name = 'events' AND grantee IN ('anon', 'authenticated', 'PUBLIC')),
  'e_column_grants', (
    SELECT json_agg(json_build_object('grantee', grantee, 'col', column_name, 'priv', privilege_type) ORDER BY grantee, column_name, privilege_type)
      FROM information_schema.column_privileges
     WHERE table_schema = 'public' AND table_name = 'events' AND grantee IN ('anon', 'authenticated', 'PUBLIC')
       AND column_name IN ('organizer_id', 'source', 'external_id', 'status', 'title')),
  'c_effective', (
    SELECT json_object_agg(r || '.' || c || '.' || v, has_column_privilege(r, 'public.events', c, v))
      FROM unnest(ARRAY['anon', 'authenticated']) r,
           unnest(ARRAY['organizer_id', 'source', 'external_id', 'title']) c,
           unnest(ARRAY['SELECT', 'INSERT', 'UPDATE']) v),
  'c_table_effective', (
    SELECT json_object_agg(r || '.' || v, has_table_privilege(r, 'public.events', v))
      FROM unnest(ARRAY['anon', 'authenticated']) r, unnest(ARRAY['SELECT', 'INSERT', 'UPDATE', 'DELETE']) v),
  'e_dependent_views', (
    SELECT json_agg(DISTINCT jsonb_build_object('view', v.oid::regclass::text, 'kind', v.relkind, 'options', v.reloptions::text,
                                      'mentions_organizer_id', pg_get_viewdef(v.oid) ILIKE '%organizer_id%',
                                      'anon_select', has_table_privilege('anon', v.oid, 'SELECT'),
                                      'auth_select', has_table_privilege('authenticated', v.oid, 'SELECT')))
      FROM pg_depend d JOIN pg_rewrite rw ON rw.oid = d.objid JOIN pg_class v ON v.oid = rw.ev_class
     WHERE d.refobjid = to_regclass('public.events') AND v.oid IS DISTINCT FROM to_regclass('public.events')),
  'e_functions_touching_events', (
    SELECT json_agg(json_build_object('fn', p.oid::regprocedure::text, 'secdef', p.prosecdef,
                                      'returns', pg_get_function_result(p.oid),
                                      'mentions_organizer_id', p.prosrc ILIKE '%organizer_id%',
                                      'anon_exec', has_function_privilege('anon', p.oid, 'EXECUTE'),
                                      'auth_exec', has_function_privilege('authenticated', p.oid, 'EXECUTE')) ORDER BY p.oid::regprocedure::text)
      FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
     WHERE n.nspname IN ('public', 'private') AND p.prokind = 'f'
       AND (p.prosrc ~* '\mevents\M' OR pg_get_function_result(p.oid) ILIKE '%events%')),
  'f_event_public_card', (SELECT pg_get_functiondef(p.oid) FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
                           WHERE n.nspname = 'public' AND p.proname = 'event_public_card' LIMIT 1),
  'f_is_admin', (SELECT pg_get_functiondef(to_regprocedure('public.is_admin()'))),
  'f_contains_blocked_term_exists', (SELECT to_regprocedure('public.contains_blocked_term(text)') IS NOT NULL),
  'e_realtime', (SELECT json_agg(json_build_object('pub', pubname, 'cols', attnames::text)) FROM pg_publication_tables
                  WHERE schemaname = 'public' AND tablename = 'events'),
  's_buckets', (
    SELECT json_agg(json_build_object('id', id, 'public', public, 'size_limit', file_size_limit, 'mime', allowed_mime_types) ORDER BY id)
      FROM storage.buckets),
  's_policy_count', (SELECT count(*) FROM pg_policies WHERE schemaname = 'storage' AND tablename = 'objects'),
  's_policies_photo_buckets', (
    SELECT json_agg(json_build_object('name', policyname, 'cmd', cmd, 'permissive', permissive, 'roles', roles::text,
                                      'qual', qual, 'with_check', with_check) ORDER BY policyname)
      FROM pg_policies WHERE schemaname = 'storage' AND tablename = 'objects'
       AND (coalesce(qual, '') || coalesce(with_check, '')) ~ '(event-images|place-photos|event-sub|place-sub)'),
  's_policies_bucket_unscoped', (
    SELECT json_agg(json_build_object('name', policyname, 'cmd', cmd, 'permissive', permissive, 'roles', roles::text,
                                      'qual', qual, 'with_check', with_check) ORDER BY policyname)
      FROM pg_policies WHERE schemaname = 'storage' AND tablename = 'objects'
       AND (coalesce(qual, '') || coalesce(with_check, '')) NOT ILIKE '%bucket_id%'),
  'p_columns', (
    SELECT json_agg(json_build_object('col', column_name, 'type', data_type) ORDER BY ordinal_position)
      FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'places'
       AND column_name IN ('id','status','photos','cover_image_url','submitted_by','rejection_reason')),
  'p_policies', (
    SELECT json_agg(json_build_object('name', policyname, 'cmd', cmd, 'permissive', permissive, 'roles', roles::text,
                                      'qual', qual, 'with_check', with_check) ORDER BY policyname)
      FROM pg_policies WHERE schemaname = 'public' AND tablename = 'places'),
  'p_triggers', (
    SELECT json_agg(json_build_object('name', t.tgname, 'def', pg_get_triggerdef(t.oid), 'fn', t.tgfoid::regprocedure::text) ORDER BY t.tgname)
      FROM pg_trigger t WHERE t.tgrelid = to_regclass('public.places') AND NOT t.tgisinternal),
  'flags', json_build_object(
    'nonapproved_event_with_event_images', (SELECT EXISTS (SELECT 1 FROM public.events
        WHERE status IS DISTINCT FROM 'approved' AND array_to_string(images, ' ') LIKE '%/event-images/%')),
    'approved_event_with_organizer_id', (SELECT EXISTS (SELECT 1 FROM public.events WHERE status = 'approved' AND organizer_id IS NOT NULL)),
    'any_event_with_organizer_id', (SELECT EXISTS (SELECT 1 FROM public.events WHERE organizer_id IS NOT NULL)),
    'any_profile_role_organizer', (SELECT EXISTS (SELECT 1 FROM public.profiles WHERE role = 'organizer')),
    'nonactive_place_with_place_photos', (SELECT EXISTS (SELECT 1 FROM public.places
        WHERE status IS DISTINCT FROM 'active' AND array_to_string(photos, ' ') LIKE '%/place-photos/%')),
    'place_photo_url_shared_nonactive_active', (SELECT EXISTS (
        SELECT 1 FROM public.places a JOIN public.places b ON a.id <> b.id
         WHERE a.status IS DISTINCT FROM 'active' AND b.status = 'active' AND a.photos && b.photos)),
    'event_statuses_present', (SELECT json_agg(DISTINCT status) FROM public.events),
    'place_statuses_present', (SELECT json_agg(DISTINCT status) FROM public.places))
) AS report;
