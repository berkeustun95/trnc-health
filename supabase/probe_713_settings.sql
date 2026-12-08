-- #713 undo-baseline probe (read-only, catalog only; result is SEALED, opened only on Berke's Mac into the vault).
-- Reads database SETTINGS, no user rows, no counts of user data, no ids or emails. Closes the "BASELINE HONESTY" gap in
-- 20261268_undo_events_photos_security.sql: what the 7 Dec probe did not record, read now, before 20261264 runs.
-- S1 events: table ACL, any PUBLIC (grantee 0) entry, and every column that carries its own ACL.
-- S2 every non-internal trigger on public.places, with its full definition and enabled state.
-- S3 storage.buckets settings for event-images, place-photos, place-submissions, photo-quarantine (absent = not in the list).
-- S4 proacl (and existence) of every function the undo replaces, drops, or whose policies it restores.
-- C  control: ev_guard_write md5 (expected 7174f9e43571794634ff3553f336d18b while 20261264 is not applied).
select json_build_object(
  's1_events_relacl', (select relacl::text from pg_class where oid = to_regclass('public.events')),
  's1_events_public_grants', (
    select coalesce(json_agg(x.privilege_type order by x.privilege_type), '[]'::json)
    from pg_class c cross join lateral aclexplode(c.relacl) x
    where c.oid = to_regclass('public.events') and x.grantee = 0),
  's1_events_column_acls', (
    select coalesce(json_agg(json_build_object('col', a.attname, 'attacl', a.attacl::text) order by a.attnum), '[]'::json)
    from pg_attribute a
    where a.attrelid = to_regclass('public.events') and a.attnum > 0 and not a.attisdropped and a.attacl is not null),
  's2_places_triggers', (
    select coalesce(json_agg(json_build_object('name', t.tgname, 'enabled', t.tgenabled, 'def', pg_get_triggerdef(t.oid))
                             order by t.tgname collate "C"), '[]'::json)
    from pg_trigger t where t.tgrelid = to_regclass('public.places') and not t.tgisinternal),
  's3_buckets', (
    select coalesce(json_agg(json_build_object('id', b.id, 'public', b.public, 'file_size_limit', b.file_size_limit,
                                               'allowed_mime_types', b.allowed_mime_types) order by b.id), '[]'::json)
    from storage.buckets b
    where b.id in ('event-images', 'place-photos', 'place-submissions', 'photo-quarantine')),
  's4_function_acls', (
    select json_agg(json_build_object('fn', f.sig, 'exists', p.oid is not null, 'secdef', p.prosecdef, 'proacl', p.proacl::text)
                    order by f.sig)
    from unnest(array[
      'public.ev_guard_write()',
      'public.admin_event_organizers(uuid[])',
      'public.places_guard_private_photos()',
      'public.places_guard_photo_lock()',
      'public.request_place_photo_change(uuid,text[],text[])',
      'public.approve_place_photo_change(uuid)',
      'public.reject_place_photo_change(uuid)',
      'public.is_admin()',
      'public.is_anonymous_session()'
    ]) as f(sig)
    left join pg_proc p on p.oid = to_regprocedure(f.sig)),
  'c_ev_guard_write_md5', (select md5(pg_get_functiondef(to_regprocedure('public.ev_guard_write()'))))
) as probe_713_settings;
