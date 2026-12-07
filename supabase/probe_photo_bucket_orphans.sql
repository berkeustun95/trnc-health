-- Public photo buckets: are there objects no published row points at? 2026-12-07. READ-ONLY, one SELECT, sealed.
-- Yes/no flags only: no counts, no object names, no user rows, no user ids.
-- Answers, before pending Explore place photos move to a private bucket: is there anything ALREADY public in
-- event-images / place-photos that no approved/cancelled event or active place references (a pending or rejected
-- submission whose row was deleted, or a failed photo-first upload)? If yes, a dry-by-default cleanup moves it.
-- Control: o_can_read_objects must be true (else every flag below is a false "no").
SELECT json_build_object(
  'o_can_read_objects', (SELECT EXISTS (SELECT 1 FROM storage.objects WHERE bucket_id IN ('event-images', 'place-photos'))),
  'o_event_images_unreferenced', (SELECT EXISTS (
     SELECT 1 FROM storage.objects o
      WHERE o.bucket_id = 'event-images'
        AND NOT EXISTS (SELECT 1 FROM public.events e
                         WHERE array_to_string(e.images, ' ') LIKE '%/event-images/' || o.name || '%'
                            OR e.source_image_url LIKE '%/event-images/' || o.name || '%'))),
  'o_place_photos_unreferenced', (SELECT EXISTS (
     SELECT 1 FROM storage.objects o
      WHERE o.bucket_id = 'place-photos'
        AND NOT EXISTS (SELECT 1 FROM public.places p
                         WHERE array_to_string(p.photos, ' ') LIKE '%/place-photos/' || o.name || '%'
                            OR p.cover_image_url LIKE '%/place-photos/' || o.name || '%'))),
  'o_place_photos_unreferenced_by_active', (SELECT EXISTS (
     SELECT 1 FROM storage.objects o
      WHERE o.bucket_id = 'place-photos'
        AND NOT EXISTS (SELECT 1 FROM public.places p
                         WHERE p.status = 'active'
                           AND (array_to_string(p.photos, ' ') LIKE '%/place-photos/' || o.name || '%'
                                OR p.cover_image_url LIKE '%/place-photos/' || o.name || '%')))),
  'o_place_photos_unreferenced_uid_folder', (SELECT EXISTS (
     SELECT 1 FROM storage.objects o
      WHERE o.bucket_id = 'place-photos'
        AND (storage.foldername(o.name))[1] ~ '^[0-9a-f]{8}-[0-9a-f]{4}-'
        AND NOT EXISTS (SELECT 1 FROM public.places p
                         WHERE p.status = 'active'
                           AND (array_to_string(p.photos, ' ') LIKE '%/place-photos/' || o.name || '%'
                                OR p.cover_image_url LIKE '%/place-photos/' || o.name || '%')))),
  'o_event_images_uid_folder_any', (SELECT EXISTS (
     SELECT 1 FROM storage.objects o
      WHERE o.bucket_id = 'event-images' AND (storage.foldername(o.name))[2] ~ '^[0-9a-f]{8}-[0-9a-f]{4}-')),
  'o_top_folders', (SELECT json_agg(DISTINCT o.bucket_id || ':' || CASE WHEN (storage.foldername(o.name))[1] ~ '^[0-9a-f]{8}-' THEN '<uuid>' ELSE coalesce((storage.foldername(o.name))[1], '<root>') END)
                      FROM storage.objects o WHERE o.bucket_id IN ('event-images', 'place-photos'))
) AS report;
