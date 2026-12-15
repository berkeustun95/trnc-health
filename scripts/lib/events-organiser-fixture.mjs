// Fixture for scripts/test-events-organiser-sql.mjs (20261290 / 20261291): the events-photos fixture (live events columns, policies and
// ev_guard_write v2, places policies, storage policies) plus the pieces 20261290 reads or replaces. The replaced bodies are cut at run
// time from the repo migration files that last defined them (live-vs-repo: see the migration header). Stubs, stated: pg_cron, pg_net,
// profile/places guards other than the ones named, the Storage API, PostgREST, Vault. Everything here is fabricated; no real ids.
import { readFileSync } from 'node:fs'
import { dir, FIXTURE as BASE, CUST, OTHER, ADMIN, PROV, SOC1, SOC2, P1, PC } from './events-photos-fixture.mjs'

export { dir, CUST, OTHER, ADMIN, PROV, SOC1, SOC2, P1, PC }
export const MIG = '20261290_events_organiser.sql', UNDO = '20261291_undo_events_organiser.sql'
export const UNDO_PHOTOS = '20261268_undo_events_photos_security.sql'
export const U5 = '00000000-0000-4000-8000-000000000006', U6 = '00000000-0000-4000-8000-000000000007', U7 = '00000000-0000-4000-8000-000000000008'
export const MINOR = '00000000-0000-4000-8000-000000000009', NODOB = '00000000-0000-4000-8000-00000000000a', ADULT = '00000000-0000-4000-8000-00000000000b'

// Cut one function definition (from its CREATE line to the closing dollar-quote line) out of a repo migration file.
export const cutFn = (file, head) => {
  const sql = readFileSync(dir(file), 'utf8')
  const a = sql.indexOf(head)
  if (a < 0) throw new Error(`cutFn: ${head} not found in ${file}`)
  const m = /\n(\$function\$|\$fn\$|\$\$);\n/.exec(sql.slice(a))
  if (!m) throw new Error(`cutFn: end of ${head} not found`)
  return sql.slice(a, a + m.index + m[0].length)
}

export const OLD = {
  auto_hide: cutFn('20261183_marketplace_listings.sql', 'CREATE OR REPLACE FUNCTION public.auto_hide_reported_content()'),
  explore: cutFn('20260824_place_moderation.sql', 'CREATE OR REPLACE FUNCTION public.explore_category_counts()'),
  checkin_write: cutFn('20261093_checkins_google_places.sql', 'CREATE OR REPLACE FUNCTION public.checkin_write('),
  check_in: cutFn('20261093_checkins_google_places.sql', 'CREATE OR REPLACE FUNCTION public.check_in('),
  feed: cutFn('20261093_checkins_google_places.sql', 'CREATE OR REPLACE FUNCTION public.get_checkin_feed('),
}

export const EXTRA = `
CREATE SCHEMA IF NOT EXISTS private;
-- live storage.objects carries metadata jsonb (the eTag Storage computes) and version; the harness has no Storage, so a trigger gives every inserted
-- object an eTag the way Storage would (a test that needs none or a multipart one sets metadata explicitly afterwards)
ALTER TABLE storage.objects ADD COLUMN metadata jsonb, ADD COLUMN version text;
CREATE FUNCTION storage.fixture_etag() RETURNS trigger LANGUAGE plpgsql AS $f$
BEGIN
  IF NEW.metadata IS NULL THEN NEW.metadata := jsonb_build_object('eTag', '"' || md5(random()::text || clock_timestamp()::text) || '"'); END IF;
  RETURN NEW;
END $f$;
CREATE TRIGGER fixture_etag BEFORE INSERT ON storage.objects FOR EACH ROW EXECUTE FUNCTION storage.fixture_etag();
ALTER TABLE auth.users ADD COLUMN email text;
ALTER TABLE public.profiles
  ADD COLUMN date_of_birth date, ADD COLUMN display_name text, ADD COLUMN push_token text, ADD COLUMN preferred_language text,
  ADD COLUMN ugc_banned_until timestamptz, ADD COLUMN checkins_notice_at timestamptz, ADD COLUMN checkins_public boolean, ADD COLUMN avatar_url text;
CREATE POLICY profiles_admin_all ON public.profiles FOR SELECT TO authenticated USING (public.is_admin());
CREATE FUNCTION private.is_adult_on(p_dob date, p_today date) RETURNS boolean LANGUAGE sql IMMUTABLE AS $f$
  SELECT coalesce((p_dob + interval '18 years')::date <= p_today, false) $f$;
${cutFn('20261183_marketplace_listings.sql', 'CREATE OR REPLACE FUNCTION public.i_am_adult()').replace('$function$;', '$function$;')}
CREATE FUNCTION public.contains_blocked_term(p text) RETURNS boolean LANGUAGE sql IMMUTABLE AS $f$ SELECT p ILIKE '%blockedword%' $f$;
ALTER TABLE public.places ADD COLUMN category text NOT NULL DEFAULT 'cafe', ADD COLUMN region text NOT NULL DEFAULT 'kyrenia',
  ADD COLUMN latitude double precision, ADD COLUMN longitude double precision, ADD COLUMN phone text, ADD COLUMN name_i18n jsonb,
  ADD COLUMN updated_at timestamptz DEFAULT now(), ADD COLUMN last_seen_at timestamptz DEFAULT now();
ALTER TABLE public.places ADD CONSTRAINT places_status_check CHECK (status IN ('pending','active','rejected','staged'));
-- the live events SELECT is column-granted (20261264): the fixture mirrors it for the 24 columns the apps read
REVOKE SELECT ON public.events FROM anon, authenticated;
GRANT SELECT (id, organizer_name, title, description, images, start_date, end_date, location, location_url, status, rejection_reason,
  created_at, category, ticket_url, latitude, longitude, price_from, price_text, source, external_id, updated_at, source_image_url, description_i18n, last_seen_at) ON public.events TO anon, authenticated;
-- live: events.organizer_id REFERENCES profiles(id) ON DELETE CASCADE (nullable); the events-photos fixture builds the table without FKs
ALTER TABLE public.events ADD CONSTRAINT events_organizer_id_fkey FOREIGN KEY (organizer_id) REFERENCES public.profiles(id) ON DELETE CASCADE;
-- live: profiles.id REFERENCES auth.users(id) ON DELETE CASCADE (account deletion runs on it; the 20261290 self-test deletes a fabricated account)
ALTER TABLE public.profiles DROP CONSTRAINT profiles_id_fkey, ADD CONSTRAINT profiles_id_fkey FOREIGN KEY (id) REFERENCES auth.users(id) ON DELETE CASCADE;
UPDATE public.profiles SET display_name = 'Admin' WHERE id = '${ADMIN}';
INSERT INTO auth.users (id, is_anonymous) VALUES ('${U5}', false), ('${U6}', false), ('${U7}', false), ('${MINOR}', false), ('${NODOB}', false), ('${ADULT}', false);
UPDATE auth.users SET email = 'five@fixture.invalid' WHERE id = '${U5}';
INSERT INTO public.profiles (id, role, display_name, date_of_birth, preferred_language) VALUES
  ('${U5}', 'customer', 'Five', (now() - interval '30 years')::date, 'Turkish'), ('${U6}', 'customer', 'Six', (now() - interval '30 years')::date, 'German'),
  ('${U7}', 'customer', 'Seven', (now() - interval '30 years')::date, 'Klingon'),
  ('${MINOR}', 'customer', 'Minor', (now() - interval '16 years')::date, 'English'),
  ('${NODOB}', 'customer', 'NoDob', NULL, 'English'),
  ('${ADULT}', 'customer', 'Adult', (now() - interval '30 years')::date, 'English');

CREATE TABLE public.notifications (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), user_id uuid NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  title text NOT NULL, body text NOT NULL, type text NOT NULL, is_read boolean NOT NULL DEFAULT false, created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT notifications_type_check CHECK (type IN ('message', 'review', 'admin_alert', 'marketplace', 'weekend')));
ALTER TABLE public.notifications ENABLE ROW LEVEL SECURITY;
CREATE TABLE public.push_log (id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY, user_id uuid REFERENCES public.profiles(id) ON DELETE CASCADE,
  kind text NOT NULL, request_id bigint, sent_at timestamptz NOT NULL DEFAULT now());
ALTER TABLE public.push_log ENABLE ROW LEVEL SECURITY;

CREATE TABLE public.content_reports (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), reporter_id uuid NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  content_type text NOT NULL, content_id uuid NOT NULL, reason text NOT NULL, details text,
  status text NOT NULL DEFAULT 'pending', resolved_at timestamptz, resolved_by uuid REFERENCES public.profiles(id), created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (reporter_id, content_type, content_id),
  CONSTRAINT content_reports_status_check CHECK (status IN ('pending', 'actioned', 'dismissed')),
  CONSTRAINT content_reports_reason_check CHECK (reason IN ('offensive', 'harassment', 'spam', 'false_info', 'prohibited_item', 'other')));
ALTER TABLE public.content_reports
  ADD CONSTRAINT content_reports_content_type_check CHECK (content_type = ANY (ARRAY['answer'::text, 'facility'::text, 'listing'::text, 'message'::text,
    'place'::text, 'profile'::text, 'question'::text, 'review'::text, 'vehicle'::text]));
ALTER TABLE public.content_reports ENABLE ROW LEVEL SECURITY;
CREATE POLICY content_reports_insert_own ON public.content_reports FOR INSERT TO authenticated WITH CHECK (reporter_id = auth.uid());
${OLD.auto_hide}
CREATE TRIGGER auto_hide_on_report AFTER INSERT ON public.content_reports FOR EACH ROW EXECUTE FUNCTION public.auto_hide_reported_content();

CREATE TABLE public.data_jobs (key text PRIMARY KEY, runner text NOT NULL, kind text NOT NULL, cron_jobnames text[] NOT NULL DEFAULT '{}', schedule_note text,
  switchable boolean NOT NULL DEFAULT false, paused boolean NOT NULL DEFAULT false, paused_note text, paused_by uuid, paused_at timestamptz,
  expected_every interval, sort int NOT NULL DEFAULT 0, records_expected_from timestamptz,
  CONSTRAINT data_jobs_runner_check CHECK (runner IN ('github', 'cron_http', 'cron_sql')),
  CONSTRAINT data_jobs_kind_check CHECK (kind IN ('feed', 'push', 'maintenance', 'retention', 'expiry', 'reminder', 'health')),
  CONSTRAINT data_jobs_paused_switchable_check CHECK (NOT paused OR switchable),
  CONSTRAINT data_jobs_no_switch_retention_check CHECK (NOT switchable OR kind NOT IN ('retention', 'expiry')));
ALTER TABLE public.data_jobs ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.data_jobs FROM PUBLIC, anon, authenticated;
CREATE FUNCTION public.data_job_paused(p_job text) RETURNS boolean LANGUAGE sql STABLE SET search_path = public AS $f$
  SELECT coalesce((SELECT paused FROM public.data_jobs WHERE key = p_job), false) $f$;
REVOKE ALL ON FUNCTION public.data_job_paused(text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.data_job_paused(text) TO service_role;

CREATE SCHEMA cron;
CREATE TABLE cron.job (jobid bigserial PRIMARY KEY, jobname text UNIQUE, schedule text, command text, username text DEFAULT 'postgres', active boolean NOT NULL DEFAULT true);
CREATE FUNCTION cron.schedule(jn text, sch text, cmd text) RETURNS bigint LANGUAGE sql AS $f$
  INSERT INTO cron.job (jobname, schedule, command) VALUES (jn, sch, cmd) RETURNING jobid $f$;
CREATE FUNCTION cron.unschedule(jn text) RETURNS boolean LANGUAGE sql AS $f$ DELETE FROM cron.job WHERE jobname = jn RETURNING true $f$;
CREATE SCHEMA net;
CREATE TABLE net.calls (id bigserial PRIMARY KEY, url text, body jsonb);
CREATE FUNCTION net.http_post(url text, body jsonb DEFAULT '{}', headers jsonb DEFAULT '{}') RETURNS bigint LANGUAGE sql AS $f$
  INSERT INTO net.calls (url, body) VALUES (url, body) RETURNING id $f$;

-- the replaced bodies of the checkins family and the tile count, exactly as the repo's last definition has them
CREATE TABLE public.blocks (blocker_id uuid, blocked_id uuid);
CREATE TABLE public.google_place_pins (google_place_id text PRIMARY KEY, latitude double precision, longitude double precision);
CREATE TABLE public.checkins (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), user_id uuid NOT NULL, place_id uuid, google_place_id text,
  checked_in_on date NOT NULL, display_name_snapshot text, created_at timestamptz NOT NULL DEFAULT now());
CREATE UNIQUE INDEX checkins_one_a_day ON public.checkins (user_id, checked_in_on, coalesce(place_id::text, google_place_id));
CREATE FUNCTION public.metres_between(a double precision, b double precision, c double precision, d double precision) RETURNS double precision
  LANGUAGE sql IMMUTABLE AS $f$ SELECT sqrt(power((a - c) * 111000, 2) + power((b - d) * 111000, 2)) $f$;
CREATE FUNCTION public.checkin_guard_person(u uuid) RETURNS public.profiles LANGUAGE sql AS $f$ SELECT * FROM public.profiles WHERE id = u $f$;
${OLD.checkin_write}
${OLD.check_in}
${OLD.feed}
${OLD.explore}
`
export const FIXTURE = BASE + EXTRA
