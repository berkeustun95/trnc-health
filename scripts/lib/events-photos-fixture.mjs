// Shared by scripts/test-events-photos-security-sql.mjs and scripts/test-events-photos-undo-sql.mjs: the PGlite fixture seeded from the
// LIVE definitions (scripts/fixtures/events-photos-live-defs.json, probe run 47907971083, 2026-12-07) and the ids both scripts use.
import { fileURLToPath } from 'node:url'
import { readFileSync } from 'node:fs'

export const dir = f => fileURLToPath(new URL(`../../supabase/migrations/${f}`, import.meta.url))
export const LIVE = JSON.parse(readFileSync(fileURLToPath(new URL('../fixtures/events-photos-live-defs.json', import.meta.url)), 'utf8'))
export const SOC1 = '20261260_event_share_daily.sql', SOC2 = '20261261_event_going.sql'
export const P1 = '20261264_events_photos_security.sql', PC = '20261266_place_photo_changes.sql', P2 = '20261265_place_photos_admin_insert.sql'
export const UNDO = '20261268_undo_events_photos_security.sql'
export const CUST = '00000000-0000-4000-8000-000000000001', OTHER = '00000000-0000-4000-8000-000000000002',
      ADMIN = '00000000-0000-4000-8000-000000000004', PROV = '00000000-0000-4000-8000-000000000005'
export const E_APP = '11111111-1111-4111-8111-111111111111', E_CX = '22222222-2222-4222-8222-222222222222',
      E_PEND = '33333333-3333-4333-8333-333333333333', E_ADM = '44444444-4444-4444-8444-444444444444',
      E_ARCHIVED = '55555555-5555-4555-8555-555555555555'
export const PLACE = '66666666-6666-4666-8666-666666666666'
export const PATH = `${CUST}/1700000000000/0.jpg`
export const URL_OF = p => `https://x.invalid/storage/v1/object/public/place-photos/${p}`

export const pol = (table, p) => {
  const roles = p.roles.replace(/[{}]/g, '')
  return `CREATE POLICY "${p.name}" ON ${table} AS ${p.permissive} FOR ${p.cmd} TO ${roles}` +
    (p.qual ? ` USING (${p.qual})` : '') + (p.with_check ? ` WITH CHECK (${p.with_check})` : '') + ';'
}
export const colDef = c => {
  const type = c.type === 'ARRAY' ? 'text[]' : c.type
  return `${c.col} ${type}${c.nullable === 'NO' ? ' NOT NULL' : ''}${c.default ? ` DEFAULT ${c.default}` : ''}${c.col === 'id' ? ' PRIMARY KEY' : ''}`
}
export const FIXTURE = `
ALTER TABLE auth.users ADD COLUMN is_anonymous boolean NOT NULL DEFAULT false;
CREATE TABLE public.profiles (id uuid PRIMARY KEY REFERENCES auth.users(id), role text NOT NULL DEFAULT 'customer', full_name text, phone text);
ALTER TABLE public.profiles ENABLE ROW LEVEL SECURITY;
CREATE POLICY profiles_self ON public.profiles FOR SELECT TO authenticated USING (id = auth.uid());
CREATE FUNCTION public.is_admin() RETURNS boolean LANGUAGE sql SECURITY DEFINER SET search_path TO 'public' AS $f$
  select exists (select 1 from public.profiles where id = auth.uid() and role = 'admin');
$f$;
CREATE FUNCTION auth.jwt() RETURNS jsonb LANGUAGE sql STABLE AS $f$ select nullif(current_setting('request.jwt.claims', true), '')::jsonb $f$;
GRANT EXECUTE ON FUNCTION auth.jwt() TO anon, authenticated, service_role;
CREATE FUNCTION public.is_anonymous_session() RETURNS boolean LANGUAGE sql STABLE SECURITY INVOKER SET search_path = '' AS $f$
  SELECT coalesce((auth.jwt() ->> 'is_anonymous')::boolean, false) $f$;
REVOKE ALL ON FUNCTION public.is_anonymous_session() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.is_anonymous_session() TO authenticated;
INSERT INTO auth.users (id, is_anonymous) VALUES ('${CUST}',false),('${OTHER}',false),('${ADMIN}',false),('${PROV}',false);
INSERT INTO public.profiles (id, role, full_name, phone) VALUES ('${CUST}','customer','Cust Person','+90 500 000 0001'),('${OTHER}','customer','Other',NULL),('${ADMIN}','admin','Admin',NULL),('${PROV}','customer','Prov',NULL);

CREATE TABLE public.events (${LIVE.e_columns.map(colDef).join(', ')});
ALTER TABLE public.events ENABLE ROW LEVEL SECURITY;
${LIVE.e_policies.map(p => pol('public.events', p)).join('\n')}
${LIVE.ev_guard_write_body.trim()};
CREATE TRIGGER ev_guard_write BEFORE INSERT OR UPDATE ON public.events FOR EACH ROW EXECUTE FUNCTION ev_guard_write();

CREATE TABLE public.places (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), name text, cover_image_url text, photos text[],
  submitted_by uuid, provider_id uuid, status text NOT NULL DEFAULT 'pending', rejection_reason text, hidden_at timestamptz);
ALTER TABLE public.places ENABLE ROW LEVEL SECURITY;
CREATE FUNCTION public.is_previewer() RETURNS boolean LANGUAGE sql AS $f$ select false $f$;
${LIVE.p_policies.map(p => pol('public.places', p)).join('\n')}
-- stand-in for the live places_guard_update (20260825/20260829; its own behaviour is not under test here): the file under test asserts it still exists
CREATE FUNCTION public.places_guard_update() RETURNS trigger LANGUAGE plpgsql AS $f$ BEGIN RETURN NEW; END $f$;
CREATE TRIGGER places_guard_update BEFORE UPDATE ON public.places FOR EACH ROW EXECUTE FUNCTION public.places_guard_update();

CREATE SCHEMA storage;
CREATE TABLE storage.buckets (id text PRIMARY KEY, name text NOT NULL, public boolean DEFAULT false, file_size_limit bigint, allowed_mime_types text[]);
CREATE TABLE storage.objects (id uuid DEFAULT gen_random_uuid() PRIMARY KEY, bucket_id text REFERENCES storage.buckets(id), name text,
  owner uuid, created_at timestamptz DEFAULT now(), UNIQUE (bucket_id, name));
CREATE FUNCTION storage.foldername(name text) RETURNS text[] LANGUAGE plpgsql AS $f$
DECLARE _parts text[]; BEGIN _parts := string_to_array(name, '/'); RETURN _parts[1:array_length(_parts, 1) - 1]; END $f$;
GRANT USAGE ON SCHEMA storage TO anon, authenticated, service_role;
GRANT ALL ON ALL TABLES IN SCHEMA storage TO anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION storage.foldername(text) TO anon, authenticated, service_role;
ALTER TABLE storage.objects ENABLE ROW LEVEL SECURITY;
INSERT INTO storage.buckets (id, name, public) VALUES ('event-images','event-images',true),('place-photos','place-photos',true);
${LIVE.s_policies.map(p => pol('storage.objects', p)).join('\n')}
-- production's marketplace-photos bucket and its two policies, as 20261183 creates them (stubs: the table and i_am_adult only exist so the policy bodies resolve).
-- Its id CONTAINS 'place-photos': a substring match on the bucket id counts these two policies (the 2026-12-09 apply failure).
CREATE TABLE public.marketplace_photos (storage_path text);
CREATE FUNCTION public.i_am_adult() RETURNS boolean LANGUAGE sql AS $f$ select true $f$;
INSERT INTO storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
VALUES ('marketplace-photos', 'marketplace-photos', false, 10485760, ARRAY['image/jpeg', 'image/png', 'image/webp']);
CREATE POLICY "marketplace photos upload own pending" ON storage.objects
  FOR INSERT TO authenticated
  WITH CHECK (bucket_id = 'marketplace-photos'
              AND NOT public.is_anonymous_session()
              AND (storage.foldername(name))[1] = 'pending'
              AND (storage.foldername(name))[2] = (auth.uid())::text
              AND public.i_am_adult());
CREATE POLICY "marketplace photos read via row" ON storage.objects
  FOR SELECT TO authenticated
  USING (bucket_id = 'marketplace-photos'
         AND EXISTS (SELECT 1 FROM public.marketplace_photos p WHERE p.storage_path = objects.name));
-- one more policy on another bucket, so "every permissive policy is bucket-scoped" is a real scan
CREATE POLICY "other bucket read" ON storage.objects FOR SELECT TO public USING (bucket_id = 'ad-images');
INSERT INTO public.places (id, name, status, submitted_by) VALUES ('${PLACE}', 'fixture place', 'active', '${CUST}');
`
