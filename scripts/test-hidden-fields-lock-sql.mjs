// supabase/migrations/20261286_hidden_fields_lock.sql on the PGlite harness (PostgreSQL 18; prod is older). By hand:
//   node scripts/test-hidden-fields-lock-sql.mjs        (not wired into package.json, like the other admin *-sql.mjs tests)
//   HIDELOCK_FILE=<mutated copy> node scripts/test-hidden-fields-lock-sql.mjs      (red-first runs; this script also does its own, below)
// Evidence of: the file applies on a Supabase-shaped fixture whose guard / report / messaging / listing / vehicle functions are the REAL
// bodies read out of the repo's migrations (not copies typed here), with 20261270 and 20261272 under it so the REAL admin_moderate_report
// runs; its preflight, its own rolled-back self-test and its assertions included; and from the OUTSIDE: before the file an admin writes the
// hidden columns directly on every table (the hole) and a customer meets the legacy text; after it every API role is refused with
// HIDE_VIA_RPC on all eight tables (the listing's column grant and the author-less answers / messages refuse earlier, shown), while an
// UNCHANGED value, an unrelated column, postgres and service_role still write and admin_moderate_report / admin_set_listing_hidden /
// the report auto-hide still hide and restore; the trigger order before / after on each table; which guard answers first; a second apply
// refuses; the preflight refuses on an INVOKER writer, a missing RPC, an extra DEFINER writer, a BEFORE UPDATE NEW-assigner, a trigger without
// a search_path on the listing table; the verify_schema.sql tokens read true on the applied database and false on the planted variants;
// the file with its guard's RAISE removed is refused by its own self-test (red first).
// NOT evidence of: the live catalog (policies / grants are copies of the repo's, the tables are stubs with the real columns and CHECKs
// that matter, content filters are stubs, pg_cron is a stub), PostgREST, the live columns added since the repo's last DDL (a prod-only
// NOT NULL would abort the in-file self-test's fixture step cleanly, nothing applied), concurrency, or an older Postgres major.
import { fileURLToPath } from 'node:url'
import { freshDb } from './migration-harness.mjs'
import { readFileSync } from 'node:fs'
import { parseAudit, parseCreateTable, checkRefs } from './lib/sql-column-refs.mjs'

const rel = p => fileURLToPath(new URL(p, import.meta.url))
let fail = 0
const t = (name, got, want) => {
  const ok = JSON.stringify(got) === JSON.stringify(want)
  if (!ok) fail++
  console.log(`  ${ok ? '✓' : '✗'} ${name}: ${JSON.stringify(got)}${ok ? '' : `  WANT ${JSON.stringify(want)}`}`)
}

const MIG = n => rel(`../supabase/migrations/${n}`)
// the real body of the LAST definition of a function in a migration file (comments stripped), so the fixture runs what is in the repo
const grab = (file, name) => {
  const s = readFileSync(MIG(file), 'utf8').replace(/--[^\n]*/g, m => ' '.repeat(m.length))
  const re = new RegExp(`create\\s+or\\s+replace\\s+function\\s+(?:public\\.)?${name}\\s*\\(`, 'gi')
  let m, last
  while ((m = re.exec(s))) last = m.index
  if (last === undefined) throw new Error(`function ${name} not found in ${file}`)
  const rest = s.slice(last)
  const tag = rest.match(/\$(\w*)\$/)[0]
  const open = rest.indexOf(tag)
  const close = rest.indexOf(tag, open + tag.length)
  return rest.slice(0, close + tag.length) + ';'
}

const A = '00000000-0000-4000-8000-00000000000a', B = '00000000-0000-4000-8000-00000000000b'
const C = '00000000-0000-4000-8000-00000000000c', D = '00000000-0000-4000-8000-00000000000d'
const G = '00000000-0000-4000-8000-0000000000e0', P = '00000000-0000-4000-8000-0000000000f0'
const R1 = '00000000-0000-4000-8000-0000000000b1', R2 = '00000000-0000-4000-8000-0000000000b2', R3 = '00000000-0000-4000-8000-0000000000b3'
const FAC = '00000000-0000-4000-8000-0000000000f1', REV = '00000000-0000-4000-8000-0000000000a1', Q1 = '00000000-0000-4000-8000-0000000000a2'
const Q2 = '00000000-0000-4000-8000-0000000000a3', ANS = '00000000-0000-4000-8000-0000000000a4', PLC = '00000000-0000-4000-8000-0000000000a5'
const CONV = '00000000-0000-4000-8000-0000000000a6', MSG = '00000000-0000-4000-8000-0000000000a7', VEH = '00000000-0000-4000-8000-0000000000a8'
const LST = '00000000-0000-4000-8000-0000000000a9'

const SEED = `
CREATE SCHEMA private;
GRANT USAGE ON SCHEMA private TO anon, authenticated, service_role;
CREATE SCHEMA cron;
CREATE TABLE cron.job (jobid serial, jobname text, schedule text, command text, active boolean DEFAULT true);
CREATE FUNCTION cron.schedule(n text, s text, c text) RETURNS bigint LANGUAGE sql AS $$ INSERT INTO cron.job (jobname, schedule, command) VALUES (n, s, c) RETURNING jobid::bigint $$;
CREATE FUNCTION cron.unschedule(n text) RETURNS boolean LANGUAGE sql AS $$ DELETE FROM cron.job WHERE jobname = n RETURNING true $$;
ALTER TABLE auth.users ADD COLUMN email text, ADD COLUMN is_anonymous boolean NOT NULL DEFAULT false,
  ADD COLUMN created_at timestamptz DEFAULT now(), ADD COLUMN last_sign_in_at timestamptz;
CREATE TABLE auth.sessions (id uuid DEFAULT gen_random_uuid(), user_id uuid, user_agent text, created_at timestamptz DEFAULT now(), updated_at timestamptz);
CREATE FUNCTION auth.jwt() RETURNS jsonb LANGUAGE sql STABLE AS $$ SELECT coalesce(nullif(current_setting('request.jwt.claims', true), '')::jsonb, '{}'::jsonb) $$;
GRANT EXECUTE ON FUNCTION auth.jwt() TO anon, authenticated, service_role;
CREATE TABLE public.profiles (id uuid PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE, display_name text, push_token text, avatar_url text,
  role text NOT NULL DEFAULT 'customer' CHECK (role IN ('customer','provider','admin','organizer','estate_agent','home_service_provider')),
  ugc_banned_until timestamptz, date_of_birth date, terms_version text);
CREATE FUNCTION public.get_my_role() RETURNS text LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public' AS $$ SELECT role FROM profiles WHERE id = auth.uid() $$;
CREATE FUNCTION public.is_admin() RETURNS boolean LANGUAGE sql SECURITY DEFINER SET search_path TO 'public' AS $$ select exists (select 1 from public.profiles where id = auth.uid() and role = 'admin') $$;
CREATE FUNCTION public.is_anonymous_session() RETURNS boolean LANGUAGE sql STABLE SET search_path TO '' AS $$ SELECT coalesce((auth.jwt() ->> 'is_anonymous')::boolean, false) $$;
CREATE FUNCTION public.guard_profile_ban_column() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
BEGIN
  IF get_my_role() = 'admin' THEN RETURN NEW; END IF;
  IF NEW.ugc_banned_until IS DISTINCT FROM OLD.ugc_banned_until THEN RAISE EXCEPTION 'ugc_banned_until is admin-only'; END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER guard_profile_ban BEFORE UPDATE ON public.profiles FOR EACH ROW EXECUTE FUNCTION public.guard_profile_ban_column();
CREATE FUNCTION public.noop_trg() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RETURN NEW; END $$;
CREATE TRIGGER check_profile_name_content BEFORE INSERT OR UPDATE ON public.profiles FOR EACH ROW EXECUTE FUNCTION public.noop_trg();
CREATE TRIGGER guard_admin_role_change BEFORE UPDATE OF role ON public.profiles FOR EACH ROW EXECUTE FUNCTION public.noop_trg();
CREATE TRIGGER guard_checkin_notice_columns BEFORE UPDATE ON public.profiles FOR EACH ROW EXECUTE FUNCTION public.noop_trg();
CREATE TRIGGER guard_marketplace_notice_columns BEFORE UPDATE ON public.profiles FOR EACH ROW EXECUTE FUNCTION public.noop_trg();
CREATE TRIGGER profiles_age_confirmed_stamp BEFORE INSERT OR UPDATE OF push_token ON public.profiles FOR EACH ROW EXECUTE FUNCTION public.noop_trg();
CREATE FUNCTION public.contains_blocked_term(p text) RETURNS boolean LANGUAGE sql STABLE AS $$ SELECT false $$;
CREATE FUNCTION public.contains_payment_solicitation(p text) RETURNS boolean LANGUAGE sql STABLE AS $$ SELECT false $$;
CREATE FUNCTION private.is_adult_on(p_dob date, p_today date) RETURNS boolean LANGUAGE sql IMMUTABLE SET search_path TO '' AS $$ SELECT p_dob IS NOT NULL AND p_today IS NOT NULL AND p_dob <= (p_today - interval '18 years')::date $$;
CREATE FUNCTION private.vehicle_poster_refusal() RETURNS text LANGUAGE sql AS $$ SELECT NULL::text $$;
CREATE FUNCTION private.my_open_vehicle_count() RETURNS int LANGUAGE sql AS $$ SELECT 0 $$;
CREATE FUNCTION public.i_am_adult() RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public' AS $$
  SELECT auth.uid() IS NOT NULL AND NOT is_anonymous_session() AND coalesce((SELECT private.is_adult_on(p.date_of_birth, current_date) FROM profiles p WHERE p.id = auth.uid()), false) $$;
${grab('20261190_marketplace_terms.sql', 'i_have_marketplace_terms')}

CREATE TABLE public.content_reports (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), reporter_id uuid NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  content_type text NOT NULL, content_id uuid NOT NULL, reason text NOT NULL, details text, status text NOT NULL DEFAULT 'pending'
  CHECK (status IN ('pending', 'actioned', 'dismissed')), resolved_at timestamptz, resolved_by uuid REFERENCES public.profiles(id),
  created_at timestamptz NOT NULL DEFAULT now(), UNIQUE (reporter_id, content_type, content_id));
CREATE TABLE public.facilities (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), name text NOT NULL, type text NOT NULL, provider_id uuid REFERENCES public.profiles(id),
  status text NOT NULL DEFAULT 'active', verified boolean NOT NULL DEFAULT false, is_public boolean NOT NULL DEFAULT true, membership_tier text, trial_ends_at timestamptz,
  phone text, address text, opening_hours text, description text, languages text[], featured_until timestamptz, featured_requested_at timestamptz, featured_reminded_at timestamptz, service_types text[], hidden_at timestamptz, hidden_reason text,
  sector text NOT NULL DEFAULT 'private', public_facility_type text, tier text, parent_facility_id uuid, name_official text);
CREATE TABLE public.reviews (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), customer_id uuid NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  facility_id uuid NOT NULL REFERENCES public.facilities(id) ON DELETE CASCADE, rating smallint NOT NULL, comment text, created_at timestamptz DEFAULT now(),
  deleted_at timestamptz, hidden_at timestamptz, hidden_reason text);
CREATE TABLE public.questions (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), facility_id uuid NOT NULL REFERENCES public.facilities(id) ON DELETE CASCADE,
  customer_id uuid NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE, body text NOT NULL, created_at timestamptz DEFAULT now(), deleted_at timestamptz, hidden_at timestamptz, hidden_reason text);
CREATE TABLE public.answers (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), question_id uuid NOT NULL REFERENCES public.questions(id) ON DELETE CASCADE,
  provider_id uuid NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE, body text NOT NULL, created_at timestamptz DEFAULT now(), hidden_at timestamptz, hidden_reason text);
CREATE TABLE public.places (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), category text NOT NULL, name text NOT NULL, region text NOT NULL, status text NOT NULL DEFAULT 'pending',
  submitted_by uuid REFERENCES public.profiles(id), provider_id uuid, featured_until timestamptz, featured_requested_at timestamptz, hidden_at timestamptz, hidden_reason text,
  resubmit_count integer NOT NULL DEFAULT 0);
CREATE TABLE public.conversations (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), initiator_id uuid REFERENCES public.profiles(id) ON DELETE SET NULL,
  recipient_id uuid REFERENCES public.profiles(id) ON DELETE SET NULL, created_at timestamptz NOT NULL DEFAULT now(), last_message_at timestamptz);
CREATE TABLE public.messages (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), conversation_id uuid NOT NULL REFERENCES public.conversations(id) ON DELETE CASCADE,
  sender_id uuid REFERENCES public.profiles(id) ON DELETE SET NULL, sender_display_name text NOT NULL, body text NOT NULL CHECK (char_length(body) BETWEEN 1 AND 1000),
  created_at timestamptz NOT NULL DEFAULT now(), deleted_at timestamptz, hidden_at timestamptz, hidden_reason text);
CREATE TABLE public.vehicles (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), intent text NOT NULL, source text NOT NULL DEFAULT 'private', source_site text, source_url text,
  external_id text, content_hash text, dealer_id uuid, owner_id uuid DEFAULT auth.uid() REFERENCES auth.users(id) ON DELETE CASCADE, make text NOT NULL, model text NOT NULL,
  year smallint NOT NULL, km integer NOT NULL, fuel text NOT NULL, gearbox text NOT NULL, body_type text NOT NULL, colour text NOT NULL, steering text NOT NULL, price numeric(12,2),
  currency text NOT NULL, price_per_day numeric(10,2), region text NOT NULL, area text, description text, contact_phone text, whatsapp text, status text NOT NULL DEFAULT 'pending',
  rejection_reason text, published_at timestamptz, expires_at timestamptz, hidden_at timestamptz, hidden_reason text, created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT vehicles_ownership_check CHECK ((source = 'private' AND owner_id IS NOT NULL AND dealer_id IS NULL AND source_site IS NULL AND external_id IS NULL) OR source <> 'private'),
  CONSTRAINT vehicles_status_check CHECK (status IN ('pending', 'active', 'rejected', 'expired', 'removed')));
CREATE TABLE public.marketplace_listings (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), owner_id uuid NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  title text NOT NULL CHECK (char_length(btrim(title)) BETWEEN 5 AND 70), description text NOT NULL CHECK (char_length(btrim(description)) BETWEEN 10 AND 1500), price_tl integer,
  is_free boolean NOT NULL DEFAULT false, category text NOT NULL, condition text NOT NULL, district text NOT NULL, status text NOT NULL DEFAULT 'active', sold_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now(), bumped_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL DEFAULT (now() + interval '30 days'), deleted_at timestamptz, hidden_at timestamptz, hidden_reason text, boosted_until timestamptz,
  CONSTRAINT marketplace_listings_hidden_reason_check CHECK (hidden_reason IS NULL OR hidden_reason IN ('auto_reports', 'admin_removed')));
CREATE TABLE public.notifications (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), user_id uuid NOT NULL, title text NOT NULL, body text NOT NULL);

-- the REAL function bodies, read from the repo's migrations
${grab('20260718_capture_3_functions.sql', 'guard_moderation_columns')}
${grab('20260718_capture_3_functions.sql', 'check_ugc_on_insert')}
${grab('20260718_capture_3_functions.sql', 'check_report_rate_limit')}
${grab('20260928_ugc_soft_delete.sql', 'guard_owner_soft_delete')}
${grab('20260718_facilities_guards.sql', 'facilities_guard_owner_update')}
${grab('20260829_place_resubmit.sql', 'places_guard_update')}
${grab('20260911_facilities_public_health.sql', 'facilities_guard_update')}
${grab('20261029_student_messaging.sql', 'stamp_message_sender')}
${grab('20261164_shared_adult_age.sql', 'may_initiate_by_age')}
${grab('20261029_student_messaging.sql', 'enforce_message_age_rule')}
${grab('20261029_student_messaging.sql', 'guard_message_immutable')}
${grab('20261165_vehicles.sql', 'vehicles_guard')}
${grab('20261183_marketplace_listings.sql', 'admin_set_listing_hidden')}
${grab('20261183_marketplace_listings.sql', 'auto_hide_reported_content')}
${grab('20261190_marketplace_terms.sql', 'marketplace_listing_insert_guard')}
${grab('20261190_marketplace_terms.sql', 'marketplace_listing_update_guard')}
REVOKE ALL ON FUNCTION public.admin_set_listing_hidden(uuid, boolean) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.admin_set_listing_hidden(uuid, boolean) TO authenticated;
CREATE FUNCTION public.noop_ins() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RETURN NEW; END $$;

-- the repo's triggers on the 8 tables (names and events as the migrations record them)
CREATE TRIGGER guard_review_moderation BEFORE UPDATE ON public.reviews FOR EACH ROW EXECUTE FUNCTION public.guard_moderation_columns('review');
CREATE TRIGGER guard_review_soft_delete BEFORE UPDATE ON public.reviews FOR EACH ROW EXECUTE FUNCTION public.guard_owner_soft_delete();
CREATE TRIGGER check_review_content BEFORE INSERT ON public.reviews FOR EACH ROW EXECUTE FUNCTION public.check_ugc_on_insert('comment');
CREATE TRIGGER guard_question_moderation BEFORE UPDATE ON public.questions FOR EACH ROW EXECUTE FUNCTION public.guard_moderation_columns('question');
CREATE TRIGGER guard_question_soft_delete BEFORE UPDATE ON public.questions FOR EACH ROW EXECUTE FUNCTION public.guard_owner_soft_delete();
CREATE TRIGGER check_question_content BEFORE INSERT ON public.questions FOR EACH ROW EXECUTE FUNCTION public.check_ugc_on_insert('body');
CREATE TRIGGER guard_answer_moderation BEFORE UPDATE ON public.answers FOR EACH ROW EXECUTE FUNCTION public.guard_moderation_columns('answer');
CREATE TRIGGER check_answer_content BEFORE INSERT ON public.answers FOR EACH ROW EXECUTE FUNCTION public.check_ugc_on_insert('body');
CREATE TRIGGER guard_facility_moderation BEFORE UPDATE ON public.facilities FOR EACH ROW EXECUTE FUNCTION public.guard_moderation_columns('facility');
CREATE TRIGGER facilities_guard_owner_update BEFORE UPDATE ON public.facilities FOR EACH ROW EXECUTE FUNCTION public.facilities_guard_owner_update();
CREATE TRIGGER facilities_guard_update BEFORE UPDATE ON public.facilities FOR EACH ROW EXECUTE FUNCTION public.facilities_guard_update();
CREATE TRIGGER check_facility_content BEFORE INSERT OR UPDATE ON public.facilities FOR EACH ROW EXECUTE FUNCTION public.noop_trg();
CREATE TRIGGER guard_place_moderation BEFORE UPDATE ON public.places FOR EACH ROW EXECUTE FUNCTION public.guard_moderation_columns('place');
CREATE TRIGGER places_guard_update BEFORE UPDATE ON public.places FOR EACH ROW EXECUTE FUNCTION public.places_guard_update();
CREATE TRIGGER check_place_content BEFORE INSERT OR UPDATE ON public.places FOR EACH ROW EXECUTE FUNCTION public.noop_trg();
CREATE TRIGGER places_guard_official_visit BEFORE INSERT OR UPDATE ON public.places FOR EACH ROW EXECUTE FUNCTION public.noop_trg();
CREATE TRIGGER places_guard_source BEFORE INSERT OR UPDATE ON public.places FOR EACH ROW EXECUTE FUNCTION public.noop_trg();
CREATE TRIGGER msg_10_stamp_sender BEFORE INSERT ON public.messages FOR EACH ROW EXECUTE FUNCTION public.stamp_message_sender();
CREATE TRIGGER msg_20_age_rule BEFORE INSERT ON public.messages FOR EACH ROW EXECUTE FUNCTION public.enforce_message_age_rule();
CREATE TRIGGER msg_30_ugc_screen BEFORE INSERT ON public.messages FOR EACH ROW EXECUTE FUNCTION public.check_ugc_on_insert('body');
CREATE TRIGGER msg_40_immutable BEFORE UPDATE ON public.messages FOR EACH ROW EXECUTE FUNCTION public.guard_message_immutable();
CREATE TRIGGER msg_50_touch_conversation AFTER INSERT ON public.messages FOR EACH ROW EXECUTE FUNCTION public.noop_ins();
CREATE TRIGGER vehicles_guard BEFORE INSERT OR UPDATE ON public.vehicles FOR EACH ROW EXECUTE FUNCTION public.vehicles_guard();
CREATE TRIGGER guard_vehicle_moderation BEFORE UPDATE ON public.vehicles FOR EACH ROW EXECUTE FUNCTION public.guard_moderation_columns('vehicle');
CREATE TRIGGER mkt_10_insert_guard BEFORE INSERT ON public.marketplace_listings FOR EACH ROW EXECUTE FUNCTION public.marketplace_listing_insert_guard();
CREATE TRIGGER mkt_20_ugc_title BEFORE INSERT ON public.marketplace_listings FOR EACH ROW EXECUTE FUNCTION public.check_ugc_on_insert('title');
CREATE TRIGGER mkt_21_ugc_description BEFORE INSERT ON public.marketplace_listings FOR EACH ROW EXECUTE FUNCTION public.check_ugc_on_insert('description');
CREATE TRIGGER mkt_30_update_guard BEFORE UPDATE ON public.marketplace_listings FOR EACH ROW EXECUTE FUNCTION public.marketplace_listing_update_guard();
CREATE TRIGGER auto_hide_on_report AFTER INSERT ON public.content_reports FOR EACH ROW EXECUTE FUNCTION public.auto_hide_reported_content();
CREATE TRIGGER enforce_report_rate_limit BEFORE INSERT ON public.content_reports FOR EACH ROW EXECUTE FUNCTION public.check_report_rate_limit();

CREATE TABLE public.data_jobs (key text PRIMARY KEY, runner text NOT NULL, kind text NOT NULL, cron_jobnames text[] NOT NULL DEFAULT '{}',
  schedule_note text, switchable boolean NOT NULL DEFAULT false, paused boolean NOT NULL DEFAULT false, expected_every interval, sort int NOT NULL DEFAULT 0);
CREATE FUNCTION public.admin_partner_directory() RETURNS jsonb LANGUAGE sql STABLE AS $$
  SELECT '[{"kind":"eatery","ref":"1","name":"Sunset Grill","live":true,"locked":false,"off":false}]'::jsonb $$;
-- a permissive INSERT policy somewhere else: the positive control of the other files' INSERT-policy queries
ALTER TABLE public.questions ENABLE ROW LEVEL SECURITY;
CREATE POLICY ctl_insert ON public.questions FOR INSERT TO authenticated WITH CHECK (true);
INSERT INTO auth.users (id, email, is_anonymous) VALUES
  ('${A}', 'a@example.invalid', false), ('${B}', 'b@example.invalid', false), ('${C}', 'c@example.invalid', false),
  ('${D}', 'd@example.invalid', false), ('${G}', NULL, true), ('${P}', 'p@example.invalid', false),
  ('${R1}', 'r1@example.invalid', false), ('${R2}', 'r2@example.invalid', false), ('${R3}', 'r3@example.invalid', false);
INSERT INTO public.profiles (id, display_name, role, date_of_birth, terms_version) VALUES
  ('${A}', 'Alice Admin', 'admin', NULL, NULL), ('${B}', 'Bob Admin', 'admin', NULL, NULL), ('${C}', 'Cem Customer', 'customer', '1985-05-05', '2026-12-01'),
  ('${D}', 'Deniz Customer', 'customer', '1985-05-05', '2026-12-01'), ('${G}', NULL, 'customer', NULL, NULL), ('${P}', 'Pınar Provider', 'provider', NULL, NULL),
  ('${R1}', 'Rana Reporter', 'customer', NULL, NULL), ('${R2}', 'Ruzgar Reporter', 'customer', NULL, NULL), ('${R3}', 'Reha Reporter', 'customer', NULL, NULL);
INSERT INTO public.facilities (id, name, type, provider_id) VALUES ('${FAC}', 'Real-shaped Clinic', 'clinic', '${P}');
INSERT INTO public.reviews (id, customer_id, facility_id, rating, comment) VALUES ('${REV}', '${C}', '${FAC}', 5, 'A real-shaped review');
INSERT INTO public.questions (id, facility_id, customer_id, body) VALUES ('${Q1}', '${FAC}', '${C}', 'A real-shaped question'), ('${Q2}', '${FAC}', '${C}', 'Another real-shaped question');
INSERT INTO public.answers (id, question_id, provider_id, body) VALUES ('${ANS}', '${Q1}', '${P}', 'A real-shaped answer');
INSERT INTO public.places (id, category, name, region, status, submitted_by) VALUES ('${PLC}', 'museum', 'A real-shaped place', 'nicosia', 'active', '${C}');
INSERT INTO public.conversations (id, initiator_id, recipient_id) VALUES ('${CONV}', '${C}', '${D}');
SELECT set_config('request.jwt.claims', '{"sub":"${C}","role":"authenticated"}', false);
INSERT INTO public.messages (id, conversation_id, sender_id, sender_display_name, body) VALUES ('${MSG}', '${CONV}', '${C}', 'x', 'A real-shaped message');
SELECT set_config('request.jwt.claims', '', false);
INSERT INTO public.vehicles (id, intent, source, owner_id, make, model, year, km, fuel, gearbox, body_type, colour, steering, price, currency, region, contact_phone, status)
  VALUES ('${VEH}', 'sale', 'private', '${C}', 'Ford', 'Fiesta', 2015, 100000, 'petrol', 'manual', 'sedan', 'white', 'right', 1000, 'GBP', 'nicosia', '+10000000001', 'active');
SELECT set_config('request.jwt.claims', '{"sub":"${C}","role":"authenticated"}', false);
INSERT INTO public.marketplace_listings (id, owner_id, title, description, price_tl, is_free, category, condition, district)
  VALUES ('${LST}', '${C}', 'A real-shaped listing', 'A real-shaped listing description', 100, false, 'other', 'used', 'nicosia');
SELECT set_config('request.jwt.claims', '', false);
`

// the repo's policies on the 8 tables (the UPDATE ones the hide write meets, verbatim in shape), the reports table, and the listing / vehicle column grants
const POLICIES = `
ALTER TABLE public.profiles ENABLE ROW LEVEL SECURITY;
CREATE POLICY "admin read all" ON public.profiles FOR SELECT TO public USING (is_admin());
CREATE POLICY "owner read" ON public.profiles FOR SELECT TO public USING ((auth.uid() = id));
CREATE POLICY "admin update all" ON public.profiles FOR UPDATE TO public USING (is_admin()) WITH CHECK (is_admin());
CREATE POLICY "owner update" ON public.profiles FOR UPDATE TO public USING ((auth.uid() = id)) WITH CHECK (((auth.uid() = id) AND (role = get_my_role())));

ALTER TABLE public.content_reports ENABLE ROW LEVEL SECURITY;
CREATE POLICY "reports_insert_own" ON public.content_reports FOR INSERT TO public WITH CHECK (((reporter_id = auth.uid()) AND (status = 'pending'::text) AND (resolved_at IS NULL) AND (resolved_by IS NULL)));
CREATE POLICY "reports_admin_read" ON public.content_reports FOR SELECT TO public USING (is_admin());
CREATE POLICY "reports_admin_update" ON public.content_reports FOR UPDATE TO public USING (is_admin());

ALTER TABLE public.reviews ENABLE ROW LEVEL SECURITY;
CREATE POLICY rv_read ON public.reviews FOR SELECT TO public USING (true);
CREATE POLICY "no_anon_update_reviews" ON public.reviews AS RESTRICTIVE FOR UPDATE TO authenticated USING ((NOT is_anonymous_session())) WITH CHECK ((NOT is_anonymous_session()));
CREATE POLICY "admin update reviews" ON public.reviews FOR UPDATE TO authenticated USING (get_my_role() = 'admin') WITH CHECK (get_my_role() = 'admin');
CREATE POLICY "owner soft delete reviews" ON public.reviews FOR UPDATE TO authenticated USING (customer_id = auth.uid()) WITH CHECK (customer_id = auth.uid());
ALTER TABLE public.questions ENABLE ROW LEVEL SECURITY;
CREATE POLICY q_read ON public.questions FOR SELECT TO public USING (true);
CREATE POLICY "no_anon_update_questions" ON public.questions AS RESTRICTIVE FOR UPDATE TO authenticated USING ((NOT is_anonymous_session())) WITH CHECK ((NOT is_anonymous_session()));
CREATE POLICY "admin update questions" ON public.questions FOR UPDATE TO authenticated USING (get_my_role() = 'admin') WITH CHECK (get_my_role() = 'admin');
CREATE POLICY "owner soft delete questions" ON public.questions FOR UPDATE TO authenticated USING (customer_id = auth.uid()) WITH CHECK (customer_id = auth.uid());
ALTER TABLE public.answers ENABLE ROW LEVEL SECURITY;
CREATE POLICY a_read ON public.answers FOR SELECT TO public USING (true);
CREATE POLICY "no_anon_update_answers" ON public.answers AS RESTRICTIVE FOR UPDATE TO authenticated USING ((NOT is_anonymous_session())) WITH CHECK ((NOT is_anonymous_session()));
CREATE POLICY "admin update answers" ON public.answers FOR UPDATE TO authenticated USING (get_my_role() = 'admin') WITH CHECK (get_my_role() = 'admin');
ALTER TABLE public.facilities ENABLE ROW LEVEL SECURITY;
CREATE POLICY f_read ON public.facilities FOR SELECT TO public USING (true);
CREATE POLICY "admin all facilities" ON public.facilities FOR ALL TO public USING (is_admin()) WITH CHECK (is_admin());
CREATE POLICY "Provider can update own facility" ON public.facilities FOR UPDATE TO public USING ((provider_id = auth.uid())) WITH CHECK ((provider_id = auth.uid()));
CREATE POLICY "no_anon_update_facilities" ON public.facilities AS RESTRICTIVE FOR UPDATE TO authenticated USING ((NOT is_anonymous_session())) WITH CHECK ((NOT is_anonymous_session()));
ALTER TABLE public.places ENABLE ROW LEVEL SECURITY;
CREATE POLICY p_read ON public.places FOR SELECT TO public USING (true);
CREATE POLICY places_update ON public.places FOR UPDATE TO public USING (submitted_by = auth.uid() OR provider_id = auth.uid() OR is_admin());
CREATE POLICY no_anon_update_places ON public.places AS RESTRICTIVE FOR UPDATE TO authenticated USING (NOT is_anonymous_session());
ALTER TABLE public.messages ENABLE ROW LEVEL SECURITY;
CREATE POLICY m_read ON public.messages FOR SELECT TO public USING (true);
CREATE POLICY "messages admin hide reported" ON public.messages FOR UPDATE TO authenticated
  USING (is_admin() AND EXISTS (SELECT 1 FROM content_reports cr WHERE cr.content_type = 'message' AND cr.content_id = messages.id)) WITH CHECK (is_admin());
CREATE POLICY no_anon_update_messages ON public.messages AS RESTRICTIVE FOR UPDATE TO authenticated USING (NOT is_anonymous_session());
ALTER TABLE public.vehicles ENABLE ROW LEVEL SECURITY;
CREATE POLICY v_read ON public.vehicles FOR SELECT TO public USING (true);
CREATE POLICY vehicles_update_own ON public.vehicles FOR UPDATE TO authenticated
  USING (owner_id = (SELECT auth.uid()) AND NOT (SELECT public.is_anonymous_session()) AND source = 'private') WITH CHECK (owner_id = (SELECT auth.uid()) AND NOT (SELECT public.is_anonymous_session()) AND source = 'private');
CREATE POLICY vehicles_update_admin ON public.vehicles FOR UPDATE TO authenticated USING ((SELECT public.is_admin())) WITH CHECK ((SELECT public.is_admin()));
-- vehicles: column grants (20261165): UPDATE names hidden_at / hidden_reason for admins
REVOKE UPDATE ON public.vehicles FROM anon, authenticated;
GRANT UPDATE (intent, make, model, year, km, fuel, gearbox, body_type, colour, steering, price, currency, price_per_day, region, area, description, contact_phone, whatsapp, status, rejection_reason, hidden_at, hidden_reason) ON public.vehicles TO authenticated;
ALTER TABLE public.marketplace_listings ENABLE ROW LEVEL SECURITY;
CREATE POLICY l_read ON public.marketplace_listings FOR SELECT TO authenticated USING (true);
CREATE POLICY "marketplace listings owner update" ON public.marketplace_listings FOR UPDATE TO authenticated USING (owner_id = auth.uid() AND deleted_at IS NULL) WITH CHECK (owner_id = auth.uid() AND deleted_at IS NULL);
CREATE POLICY no_anon_update_marketplace_listings ON public.marketplace_listings AS RESTRICTIVE FOR UPDATE TO authenticated USING (NOT is_anonymous_session()) WITH CHECK (NOT is_anonymous_session());
-- listings: no client write on the server-owned columns (20261183 / 20261190): the hidden columns have NO client UPDATE grant
REVOKE ALL ON public.marketplace_listings FROM anon, authenticated;
GRANT SELECT ON public.marketplace_listings TO authenticated;
GRANT UPDATE (title, description, price_tl, is_free, category, condition, district, status) ON public.marketplace_listings TO authenticated;
`

const FILE = process.env.HIDELOCK_FILE || rel('../supabase/migrations/20261286_hidden_fields_lock.sql')

const mkdb = async () => {
  const db = await freshDb(SEED)
  const notices = []
  const run = async (path, sqlOverride) => {
    const sql = (sqlOverride ?? readFileSync(path, 'utf8')).replace(/^NOTIFY pgrst.*$/m, '')
    notices.length = 0
    try { await db.exec(sql, { onNotice: n => notices.push(n.message) }); return { ok: true, msg: null, notices: [...notices] } }
    catch (e) { return { ok: false, msg: String(e.message || e).split('\n')[0], notices: [...notices] } }
  }
  for (const f of ['20261270_admin_users_audit_lock.sql', '20261272_admin_search_moderation.sql']) {
    const r = await run(MIG(f))
    if (!r.ok) { console.log(`prerequisite ${f} refused: ${r.msg}`); process.exit(1) }
  }
  await db.exec(POLICIES)
  const q = async (sql) => { await db.query("SELECT set_config('request.jwt.claims', '', false)"); return (await db.query(sql)).rows }
  const sys = async (sql, claims = '') => {
    await db.exec('RESET ROLE;')
    await db.query("SELECT set_config('request.jwt.claims', $1, false)", [claims])
    try { return await db.exec(sql) } finally { await db.query("SELECT set_config('request.jwt.claims', '', false)") }
  }
  const as = async (role, claims, sql) => {
    await db.exec('RESET ROLE;')
    await db.query("SELECT set_config('request.jwt.claims', $1, false)", [claims ? JSON.stringify(claims) : ''])
    await db.exec(`SET ROLE ${role};`)
    try { const r = await db.query(sql); return { ok: true, n: r.rows.length || (r.affectedRows ?? 0), rows: r.rows } }
    catch (e) { return { ok: false, msg: String(e.message || e).split('\n')[0], code: e.code } }
    finally { await db.exec('RESET ROLE;'); await db.query("SELECT set_config('request.jwt.claims', '', false)") }
  }
  return { db, run, q, sys, as }
}

const jwt = (uid, more = {}) => ({ sub: uid, role: 'authenticated', ...more })
const TBLS = ['reviews', 'questions', 'answers', 'messages', 'facilities', 'places', 'vehicles', 'marketplace_listings']
const TRIGS = tb => `SELECT string_agg(tgname, ' > ' ORDER BY tgname COLLATE "C") o, count(*)::int n FROM pg_trigger WHERE tgrelid = 'public.${tb}'::regclass AND NOT tgisinternal AND (tgtype & 2) = 2 AND (tgtype & 16) = 16`
// per table: the row, an unrelated column, the realistic author, what the author meets, whether the author may UPDATE at all, and the legacy text a non-admin met before
const SPEC = [
  { tb: 'reviews', id: REV, ucol: 'comment', au: C, ar: 'HIDE_VIA_RPC', legacy: 'hidden_at / hidden_reason are admin-only', authorUpdates: true },
  { tb: 'questions', id: Q1, ucol: 'body', au: C, ar: 'HIDE_VIA_RPC', legacy: 'hidden_at / hidden_reason are admin-only', authorUpdates: true },
  { tb: 'answers', id: ANS, ucol: 'body', au: P, ar: 'ROWS:0', legacy: null, authorUpdates: false },
  { tb: 'messages', id: MSG, ucol: 'deleted_at', au: C, ar: 'ROWS:0', legacy: null, authorUpdates: false },
  { tb: 'facilities', id: FAC, ucol: 'name', au: P, ar: 'HIDE_VIA_RPC', legacy: 'hidden_at / hidden_reason are admin-only', authorUpdates: true },
  { tb: 'places', id: PLC, ucol: 'name', au: C, ar: 'HIDE_VIA_RPC', legacy: 'hidden_at / hidden_reason are admin-only', authorUpdates: true },
  { tb: 'vehicles', id: VEH, ucol: 'description', au: C, ar: 'HIDE_VIA_RPC', legacy: 'hidden_at / hidden_reason are admin-only', authorUpdates: true },
  { tb: 'marketplace_listings', id: LST, ucol: 'title', au: C, ar: 'PERM', legacy: 'permission denied for table marketplace_listings', authorUpdates: true },
]
const hide = (tb, id, why = 'admin_removed') => `UPDATE public.${tb} SET hidden_at = now(), hidden_reason = '${why}' WHERE id = '${id}'`
const unhide = (tb, id) => `UPDATE public.${tb} SET hidden_at = NULL, hidden_reason = NULL WHERE id = '${id}'`
const whole = (tb, id, ucol) => `UPDATE public.${tb} SET hidden_at = hidden_at, hidden_reason = hidden_reason, ${ucol} = ${ucol} WHERE id = '${id}'`

// ════════ main run ════════
const { db, run, q, sys, as } = await mkdb()
console.log('--- COLUMNS: every column the file names exists live (schema_drift_audit.sql is the live-column reference) ---')
// 20261286's first production apply died on reviews.appointment_id (dropped by 20261004) while this harness's stand-in still had it.
const AUDIT = parseAudit(readFileSync(rel('../supabase/schema_drift_audit.sql'), 'utf8'))
const DDL = { 'private.admin_audit': parseCreateTable(readFileSync(MIG('20261270_admin_users_audit_lock.sql'), 'utf8'), 'private.admin_audit') }
const NAMED = ['reviews', 'questions', 'answers', 'messages', 'facilities', 'places', 'vehicles', 'marketplace_listings', 'profiles', 'conversations', 'content_reports', 'notifications', 'private.admin_audit']
const colCheck = (sql, quiet) => {
  const r = checkRefs(sql, AUDIT, DDL, TBLS)
  const by = {}
  for (const c of r.checked) (by[c.tbl] ??= []).push(c)
  if (!quiet) {
    for (const [tb, cs] of Object.entries(by)) console.log(`  ${tb} [${r.source[tb]}]: ${cs.map(c => `${c.col}=${c.status}`).join(' ')}`)
    const sys = r.skipped.filter(x => /^(pg_|information_schema\.)/.test(x))
    console.log(`  skipped, system catalogs (not a user table): ${sys.join(', ') || '-'}`)
    for (const x of r.skipped.filter(y => !sys.includes(y))) console.log(`  skipped: ${x} is not in the audit nor given a repo DDL here (Supabase-managed; the file's 20261280 / 20261281 / 20261284 siblings insert the same id, email, is_anonymous)`)
  }
  return { r, by, missing: r.checked.filter(c => c.status !== 'OK').map(c => `${c.tbl}.${c.col}`) }
}
const live = colCheck(readFileSync(FILE, 'utf8'))
t('every column the file names (INSERT lists, UPDATE SET, WHERE / SELECT reads, step columns) exists live: MISSING', live.missing, [])
t('every INSERT supplies each NOT NULL column that has no default (audit)', live.r.nnMissing, [])
t('positive control: the parse found columns on every table the self-test touches', NAMED.map(n => [n, (live.by[n] || []).length > 0]), NAMED.map(n => [n, true]))
t('positive control: it read 40 or more (table, column) INSERT references', live.r.checked.filter(c => c.kinds.includes('insert')).length >= 40, true)
{
  // controls on fixed snippets (independent of the file under test): the checker must notice what it is for
  const x = colCheck(`INSERT INTO public.reviews (id, customer_id, facility_id, appointment_id, rating, comment) VALUES (v_rev, uC, v_fac, NULL, 5, 'x');`, true)
  t('red-first: the dropped column reviews.appointment_id in an INSERT is reported', x.missing, ['reviews.appointment_id'])
  const y = colCheck(`INSERT INTO public.reviews (id, customer_id, facility_id, comment) VALUES (v_rev, uC, v_fac, 'x');`, true)
  t('red-first: an INSERT without a NOT NULL, no-default column (reviews.rating) is reported', y.r.nnMissing.map(m => `${m.tbl}:${m.cols}`), ['reviews:rating'])
  const z = colCheck(`UPDATE public.reviews SET comment = 'x', appointment_id = NULL WHERE id = v_rev AND appointment_id IS NULL`, true)
  t('red-first: a missing column in an UPDATE SET and in a WHERE is reported', [...new Set(z.missing)], ['reviews.appointment_id'])
}
const hiddenOf = async (tb, id) => (await q(`SELECT hidden_at IS NOT NULL h FROM public.${tb} WHERE id = '${id}'`))[0].h

console.log('--- STAND-INS: each stub table has no column the live database lacks, and is not looser than live on a NOT NULL column without a default ---')
const STUBS = ['reviews', 'questions', 'answers', 'messages', 'facilities', 'places', 'vehicles', 'marketplace_listings', 'conversations', 'content_reports', 'notifications', 'profiles']
for (const tb of STUBS) {
  const cols = (await q(`SELECT a.attname n, a.attnotnull nn, EXISTS (SELECT 1 FROM pg_attrdef d WHERE d.adrelid = a.attrelid AND d.adnum = a.attnum) d
    FROM pg_attribute a WHERE a.attrelid = 'public.${tb}'::regclass AND a.attnum > 0 AND NOT a.attisdropped`))
  const live = AUDIT.get(tb)
  const extra = cols.filter(c => !live.has(c.n)).map(c => c.n)
  const looser = [...live].filter(([c, v]) => v.nn && !v.hasDefault && !cols.some(s => s.n === c && s.nn && !s.d)).map(([c]) => c)
  t(`stand-in ${tb}: columns the live database lacks / live NOT NULL-no-default columns the stand-in does not enforce`, [extra, looser], [[], []])
}

console.log('--- BEFORE the file: the hole, and which guard answers first today ---')
const before = {}
for (const s of SPEC) before[s.tb] = (await q(TRIGS(s.tb)))[0]
for (const s of SPEC) console.log(`  BEFORE UPDATE triggers on ${s.tb} before: ${before[s.tb].n}: ${before[s.tb].o}`)
await sys(`INSERT INTO public.content_reports (reporter_id, content_type, content_id, reason) VALUES ('${A}', 'message', '${MSG}', 'other')`)
for (const s of SPEC.filter(x => x.tb !== 'marketplace_listings')) {
  const h = await as('authenticated', jwt(A), hide(s.tb, s.id))
  t(`before: an authenticated ADMIN hides ${s.tb} by a direct write (the hole)`, [h.ok, await hiddenOf(s.tb, s.id)], [true, true])
  await sys(unhide(s.tb, s.id), JSON.stringify(jwt(A)))
}
for (const s of SPEC.filter(x => x.legacy && x.authorUpdates)) {
  const h = await as('authenticated', jwt(s.au), hide(s.tb, s.id))
  t(`before: the author is refused on ${s.tb} by the legacy text only`, [h.ok, h.msg], [false, s.legacy])
}
await sys(`DELETE FROM public.content_reports`)

console.log('--- APPLY the file ---')
const res = await run(FILE)
console.log('--- notices printed by the file (preflight, self-test steps, assertions) ---')
for (const n of res.notices) console.log('  ' + n)
console.log('---')
t('the file applies (preflight, self-test and assertions inside it included)', [res.ok, res.msg], [true, null])
if (!res.ok) { console.log('FAIL (file refused)'); process.exit(1) }
const after = {}
for (const s of SPEC) after[s.tb] = (await q(TRIGS(s.tb)))[0]
for (const s of SPEC) {
  console.log(`  BEFORE UPDATE triggers on ${s.tb} after: ${after[s.tb].n}: ${after[s.tb].o}`)
  t(`${s.tb}: trigger count +1 and a_hidden_via_rpc_${s.tb} fires first, the rest in their old order`,
    [after[s.tb].n, after[s.tb].o], [before[s.tb].n + 1, `a_hidden_via_rpc_${s.tb} > ${before[s.tb].o}`])
}
t('the in-file self-test left no fabricated rows', [
  (await q(`SELECT count(*)::int n FROM auth.users WHERE email LIKE 'selftest-hidelock-%'`))[0].n,
  (await q(`SELECT count(*)::int n FROM public.facilities WHERE name LIKE 'Zz hidelock%'`))[0].n,
  (await q(`SELECT count(*)::int n FROM public.marketplace_listings WHERE title LIKE 'Zz hidelock%'`))[0].n,
  (await q(`SELECT count(*)::int n FROM private.admin_audit`))[0].n,
  (await q(`SELECT count(*)::int n FROM public.content_reports`))[0].n], [0, 0, 0, 0, 0])
t('the ledger row is in', (await q(`SELECT count(*)::int n FROM public.schema_migrations_applied WHERE filename = '20261286_hidden_fields_lock.sql'`))[0].n, 1)

console.log('--- AFTER: from the OUTSIDE, per table ---')
const R = async (label, role, claims, sql, want) => {
  const r = await as(role, claims, sql)
  const got = r.ok ? `ROWS:${r.n}` : r.msg
  t(label, got, want)
  return r
}
await sys(`INSERT INTO public.content_reports (reporter_id, content_type, content_id, reason) VALUES ('${A}', 'message', '${MSG}', 'other')`)
for (const s of SPEC) {
  const priv = s.tb !== 'marketplace_listings'
  const adminWant = priv ? 'HIDE_VIA_RPC' : 'PERM'
  const x = await as('authenticated', jwt(A), hide(s.tb, s.id))
  t(`${s.tb}: REFUSED: an authenticated admin hides it directly (${adminWant}, SQLSTATE ${priv ? 'P0001' : '42501'})`, [x.ok, x.msg, x.code], [false, adminWant === 'PERM' ? 'permission denied for table marketplace_listings' : 'HIDE_VIA_RPC', priv ? 'P0001' : '42501'])
  t(`${s.tb}: ... the row did not change`, await hiddenOf(s.tb, s.id), false)
  await R(`${s.tb}: REFUSED: the author / owner hides it directly (${s.ar})`, 'authenticated', jwt(s.au), hide(s.tb, s.id), s.ar === 'PERM' ? 'permission denied for table marketplace_listings' : s.ar)
  t(`${s.tb}: ... the row did not change`, await hiddenOf(s.tb, s.id), false)
  await R(`${s.tb}: REFUSED: an admin changes only the reason`, 'authenticated', jwt(A), `UPDATE public.${s.tb} SET hidden_reason = 'auto_reports' WHERE id = '${s.id}'`, adminWant === 'PERM' ? 'permission denied for table marketplace_listings' : 'HIDE_VIA_RPC')
  await R(`${s.tb}: GUEST: no change`, 'authenticated', jwt(G, { is_anonymous: true }), hide(s.tb, s.id), priv ? 'ROWS:0' : 'permission denied for table marketplace_listings')
  await R(`${s.tb}: ANON: 0 rows under RLS, or no UPDATE privilege at all (vehicles, listings)`, 'anon', null, hide(s.tb, s.id), priv && s.tb !== 'vehicles' ? 'ROWS:0' : `permission denied for table ${s.tb}`)
  t(`${s.tb}: ... the row did not change`, await hiddenOf(s.tb, s.id), false)
  if (priv && s.tb !== 'messages') await R(`${s.tb}: CONTROL: an admin writes both columns UNCHANGED`, 'authenticated', jwt(A), whole(s.tb, s.id, s.ucol), 'ROWS:1')
  if (priv && s.tb === 'messages') await R(`${s.tb}: CONTROL: an admin (with a report on the message) writes both columns UNCHANGED`, 'authenticated', jwt(A), whole(s.tb, s.id, s.ucol), 'ROWS:1')
  if (s.authorUpdates && priv) await R(`${s.tb}: CONTROL: the author / owner writes both columns UNCHANGED`, 'authenticated', jwt(s.au), whole(s.tb, s.id, s.ucol), 'ROWS:1')
  if (s.authorUpdates) await R(`${s.tb}: CONTROL: the author / owner writes an unrelated column only`, 'authenticated', jwt(s.au), `UPDATE public.${s.tb} SET ${s.ucol} = ${s.ucol} WHERE id = '${s.id}'`, 'ROWS:1')
  if (!priv) {
    await R(`${s.tb}: RPC: admin_set_listing_hidden hides`, 'authenticated', jwt(A), `SELECT public.admin_set_listing_hidden('${s.id}', true)`, 'ROWS:1')
  } else {
    await R(`${s.tb}: CONTROL: postgres with the admin JWT (what a DEFINER RPC is) hides`, 'postgres', jwt(A), hide(s.tb, s.id), 'ROWS:1')
  }
  t(`${s.tb}: ... the row reads hidden`, await hiddenOf(s.tb, s.id), true)
  await R(`${s.tb}: REFUSED: an admin unhides it directly`, 'authenticated', jwt(A), unhide(s.tb, s.id), adminWant === 'PERM' ? 'permission denied for table marketplace_listings' : 'HIDE_VIA_RPC')
  t(`${s.tb}: ... still hidden`, await hiddenOf(s.tb, s.id), true)
  await R(`${s.tb}: REFUSED: the author / owner unhides it directly`, 'authenticated', jwt(s.au), unhide(s.tb, s.id), s.ar === 'PERM' ? 'permission denied for table marketplace_listings' : s.ar)
  t(`${s.tb}: ... still hidden`, await hiddenOf(s.tb, s.id), true)
  if (priv) {
    await R(`${s.tb}: service_role with the admin JWT unhides (not an API session for this guard)`, 'service_role', jwt(A), unhide(s.tb, s.id), 'ROWS:1')
  } else {
    await R(`${s.tb}: RPC: admin_set_listing_hidden restores`, 'authenticated', jwt(A), `SELECT public.admin_set_listing_hidden('${s.id}', false)`, 'ROWS:1')
  }
  t(`${s.tb}: ... the row reads visible again`, await hiddenOf(s.tb, s.id), false)
}
await sys(`DELETE FROM public.content_reports`)

console.log('--- which guard answers FIRST for the author, before (the legacy text, from the BEFORE section) and after ---')
for (const s of SPEC.filter(x => x.legacy && x.authorUpdates)) {
  const h = await as('authenticated', jwt(s.au), hide(s.tb, s.id))
  console.log(`  ${s.tb}: author now meets ${h.msg} (before: ${s.legacy})`)
}

console.log('--- the three server paths and the report auto-hide, from the outside ---')
const types = [['review', 'reviews', REV], ['question', 'questions', Q1], ['answer', 'answers', ANS], ['facility', 'facilities', FAC], ['place', 'places', PLC], ['message', 'messages', MSG], ['vehicle', 'vehicles', VEH]]
for (const [ct, tb, id] of types) {
  await sys(`INSERT INTO public.content_reports (reporter_id, content_type, content_id, reason) VALUES ('${A}', '${ct}', '${id}', 'other')`)
  const rid = (await q(`SELECT id FROM public.content_reports WHERE content_type = '${ct}' AND content_id = '${id}' AND reporter_id = '${A}'`))[0].id
  await R(`${ct}: admin_moderate_report(hide)`, 'authenticated', jwt(A), `SELECT public.admin_moderate_report('${rid}', 'hide', NULL)`, 'ROWS:1')
  t(`${ct}: ... hidden by an admin`, (await q(`SELECT hidden_reason r FROM public.${tb} WHERE id = '${id}'`))[0].r, 'admin_removed')
  await sys(`INSERT INTO public.content_reports (reporter_id, content_type, content_id, reason) VALUES ('${D}', '${ct}', '${id}', 'other')`)
  const rid2 = (await q(`SELECT id FROM public.content_reports WHERE content_type = '${ct}' AND content_id = '${id}' AND reporter_id = '${D}'`))[0].id
  await R(`${ct}: admin_moderate_report(restore)`, 'authenticated', jwt(A), `SELECT public.admin_moderate_report('${rid2}', 'restore', NULL)`, 'ROWS:1')
  t(`${ct}: ... visible again`, await hiddenOf(tb, id), false)
}
// the listing: ONE report hides it, then both RPCs and the two audit rows
await sys(`INSERT INTO public.content_reports (reporter_id, content_type, content_id, reason) VALUES ('${D}', 'listing', '${LST}', 'other')`)
t('listing: ONE report hides it (auto-hide, reason auto_reports)', (await q(`SELECT hidden_reason r FROM public.marketplace_listings WHERE id = '${LST}'`))[0].r, 'auto_reports')
const lrid = (await q(`SELECT id FROM public.content_reports WHERE content_type = 'listing' AND content_id = '${LST}'`))[0].id
const auditBefore = (await q(`SELECT count(*)::int n FROM private.admin_audit WHERE action IN ('listing_hide', 'listing_restore')`))[0].n
const cnt = (a, d) => q(`SELECT count(*)::int n FROM private.admin_audit WHERE action = '${a}' AND target_kind = 'listing' AND target_ref = '${LST}' AND detail = '${d}'::jsonb AND actor_id = '${A}'`).then(r => r[0].n)
const hide0 = await cnt('listing_hide', '{"hidden": true}'), rest0 = await cnt('listing_restore', '{"hidden": false}')
await R('listing: admin_moderate_report(restore)', 'authenticated', jwt(A), `SELECT public.admin_moderate_report('${lrid}', 'restore', NULL)`, 'ROWS:1')
t('listing: ... visible; TWO audit rows (moderate_report and listing_restore) for that decision',
  [await hiddenOf('marketplace_listings', LST),
   (await q(`SELECT count(*)::int n FROM private.admin_audit WHERE action = 'moderate_report' AND target_ref = '${lrid}'`))[0].n,
   (await cnt('listing_restore', '{"hidden": false}')) - rest0],
  [false, 1, 1])
await R('listing: admin_set_listing_hidden(hide)', 'authenticated', jwt(A), `SELECT public.admin_set_listing_hidden('${LST}', true)`, 'ROWS:1')
await R('listing: admin_set_listing_hidden(hide) again keeps the first hidden_at (coalesce)', 'authenticated', jwt(A), `SELECT public.admin_set_listing_hidden('${LST}', true)`, 'ROWS:1')
t('listing: audit rows listing_hide x2 for the two hide calls (actor, target, {"hidden": true})', [(await cnt('listing_hide', '{"hidden": true}')) - hide0], [2])
await R('listing: a customer calls admin_set_listing_hidden', 'authenticated', jwt(C), `SELECT public.admin_set_listing_hidden('${LST}', false)`, 'ADMIN_ONLY')
await R('listing: anon cannot execute it', 'anon', null, `SELECT public.admin_set_listing_hidden('${LST}', false)`, 'permission denied for function admin_set_listing_hidden')
await R('listing: NO_SUCH_LISTING for a miss', 'authenticated', jwt(A), `SELECT public.admin_set_listing_hidden('${Q2}', true)`, 'NO_SUCH_LISTING')
t('listing: ... and the miss wrote no audit row', (await q(`SELECT count(*)::int n FROM private.admin_audit WHERE target_ref = '${Q2}'`))[0].n, 0)
await R('listing: admin_set_listing_hidden(restore)', 'authenticated', jwt(A), `SELECT public.admin_set_listing_hidden('${LST}', false)`, 'ROWS:1')
t('listing: ... visible, the reason cleared', (await q(`SELECT hidden_at IS NULL a, hidden_reason IS NULL r FROM public.marketplace_listings WHERE id = '${LST}'`))[0], { a: true, r: true })
t('the audit table gained exactly the listing rows of this section', (await q(`SELECT count(*)::int n FROM private.admin_audit WHERE action IN ('listing_hide', 'listing_restore')`))[0].n - auditBefore, 4)
// auto-hide of a non-listing type: 3 distinct reporters
for (const [u, n] of [[R1, 1], [R2, 2]]) {
  await R(`auto-hide: reporter ${n} reports the second question`, 'authenticated', jwt(u), `INSERT INTO public.content_reports (reporter_id, content_type, content_id, reason) VALUES ('${u}', 'question', '${Q2}', 'other')`, 'ROWS:1')
}
t('auto-hide: two reporters leave it visible', await hiddenOf('questions', Q2), false)
await R('auto-hide: the third reporter', 'authenticated', jwt(R3), `INSERT INTO public.content_reports (reporter_id, content_type, content_id, reason) VALUES ('${R3}', 'question', '${Q2}', 'other')`, 'ROWS:1')
t('auto-hide: the third hides it as auto_reports (the DEFINER trigger passes the new guard and the old one)', (await q(`SELECT hidden_reason r FROM public.questions WHERE id = '${Q2}'`))[0].r, 'auto_reports')
t('auto-hide: the old direct non-admin 3-report write is closed too: a customer cannot hide a question that has 3 reports', (await as('authenticated', jwt(C), hide('questions', Q1, 'auto_reports'))).msg, 'HIDE_VIA_RPC')

console.log('--- the backup: doors re-opened, the trigger bites on its own ---')
await sys(`GRANT UPDATE (hidden_at, hidden_reason) ON public.marketplace_listings TO authenticated`)
await R('listing with the column grant re-opened: the owner hides directly: HIDE_VIA_RPC (the trigger, not the privilege check)', 'authenticated', jwt(C), hide('marketplace_listings', LST), 'HIDE_VIA_RPC')
await R('... and the owner writes both columns UNCHANGED', 'authenticated', jwt(C), whole('marketplace_listings', LST, 'title'), 'ROWS:1')
await sys(`REVOKE UPDATE (hidden_at, hidden_reason) ON public.marketplace_listings FROM authenticated`)
await sys(`GRANT SELECT (id, hidden_at, hidden_reason), UPDATE (hidden_at, hidden_reason) ON public.reviews TO anon; CREATE POLICY harness_anon_door ON public.reviews FOR ALL TO anon USING (true) WITH CHECK (true)`)
await R('reviews with an anon door: anon hides: HIDE_VIA_RPC (the anon arm)', 'anon', null, hide('reviews', REV), 'HIDE_VIA_RPC')
await R('... and anon writes both columns UNCHANGED', 'anon', null, `UPDATE public.reviews SET hidden_at = hidden_at, hidden_reason = hidden_reason WHERE id = '${REV}'`, 'ROWS:1')
await sys(`DROP POLICY harness_anon_door ON public.reviews`)
await sys(`REVOKE ALL (id, hidden_at, hidden_reason) ON public.reviews FROM anon; REVOKE UPDATE (hidden_at, hidden_reason) ON public.reviews FROM anon`)
t('a guest with the no-anon policy removed is refused by the trigger (a guest IS the authenticated role)', await (async () => {
  await sys(`DROP POLICY no_anon_update_reviews ON public.reviews`)
  const r = await as('authenticated', jwt(G, { is_anonymous: true }), `UPDATE public.reviews SET hidden_at = now(), hidden_reason = 'admin_removed' WHERE id = '${REV}'`)
  await sys(`CREATE POLICY "no_anon_update_reviews" ON public.reviews AS RESTRICTIVE FOR UPDATE TO authenticated USING ((NOT is_anonymous_session())) WITH CHECK ((NOT is_anonymous_session()))`)
  return r.ok ? `ROWS:${r.n}` : r.msg
})(), 'ROWS:0')

console.log('--- a second apply refuses ---')
const again = await run(FILE)
await db.exec('ROLLBACK; RESET ROLE;')
t('a second apply refuses and changes nothing', [again.ok, /REFUSING/.test(again.msg || '')], [false, true])

console.log('--- verify_schema.sql tokens, read from that file ---')
const vs = readFileSync(rel('../supabase/verify_schema.sql'), 'utf8')
const slice = (a, b) => { const i = vs.indexOf(a), j = vs.indexOf(b); return i < 0 || j < 0 ? '' : vs.slice(i + a.length, j) }
const T1 = slice('-- 1286-T1-BEGIN', '-- 1286-T1-END'), T2 = slice('-- 1286-T2-BEGIN', '-- 1286-T2-END')
const T3 = slice('-- 1286-T3-BEGIN', '-- 1286-T3-END'), T4 = slice('-- 1286-T4-BEGIN', '-- 1286-T4-END')
t('the token texts were found in verify_schema.sql', [T1.length > 300, T2.length > 300, T3.length > 300, T4.length > 300], [true, true, true, true])
const tok = async (pred) => (await q(`SELECT ${pred} AS ok`))[0].ok
const migText = readFileSync(FILE, 'utf8')
const W = migText.match(/v_w constant text := '(.*)';\n/)[1]
t('the writer regex in token 3 is the text of the preflight constant', [T3.includes(W), vs.includes(W)], [true, true])
t('token 1 (the guard function) reads true on the applied database', await tok(T1), true)
t('token 2 (the 8 triggers, shape and first place) reads true on the applied database', await tok(T2), true)
t('token 3 (the writer set) reads true on the applied database', await tok(T3), true)
t('token 4 (admin_set_listing_hidden shapes) reads true on the applied database', await tok(T4), true)
const label3 = (await q(`SELECT 'x' || COALESCE((SELECT string_agg(n.nspname || '.' || p.proname || CASE WHEN p.prosecdef THEN ' [DEFINER]' ELSE ' [INVOKER]' END, ', ' ORDER BY n.nspname || '.' || p.proname)
  FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace WHERE p.prokind IN ('f','p') AND n.nspname NOT LIKE 'pg\\_%' AND n.nspname <> 'information_schema'
  AND p.prolang IN (SELECT l.oid FROM pg_language l WHERE l.lanname IN ('plpgsql','sql')) AND p.prosrc ILIKE '%hidden\\_%' AND p.prosrc ~* '${W}'), 'none') AS l`))[0].l
console.log('  writer set printed by the label:', label3.slice(1))
t('the writer set, derived on the applied database, is the six the preflight expects', label3.slice(1),
  'public.admin_moderate_report [DEFINER], public.admin_set_listing_hidden [DEFINER], public.auto_hide_reported_content [DEFINER], public.check_ugc_on_insert [DEFINER], public.marketplace_listing_insert_guard [DEFINER], public.vehicles_guard [INVOKER]')

// the writer regex, run on bodies that must and must not match (the same text as the preflight / token constant)
const rx = async (label, body, want) => {
  await sys(`CREATE FUNCTION public.rx_probe() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$ ${body} $$`)
  t(label, await tok(T3), want)
  await sys(`DROP FUNCTION public.rx_probe()`)
}
console.log('--- NEGATIVE controls on the tokens (each on the applied database, undone after) ---')
await rx('a DEFINER function that updates hidden_at is a FOURTH-extra writer: token 3 false', `BEGIN UPDATE public.reviews SET hidden_at = NULL WHERE id = NEW.id; RETURN NEW; END`, false)
await rx('the tuple form is caught (token 3 false)', `BEGIN UPDATE public.places SET (hidden_at, hidden_reason) = (NULL, NULL); RETURN NEW; END`, false)
await rx('ON CONFLICT DO UPDATE SET hidden_reason is caught (token 3 false)', `BEGIN INSERT INTO public.reviews (id) VALUES (NEW.id) ON CONFLICT (id) DO UPDATE SET hidden_reason = NULL; RETURN NEW; END`, false)
await rx('a dynamic EXECUTE naming hidden_at is caught (token 3 false)', `BEGIN EXECUTE 'update public.vehicles set hidden_at = null'; RETURN NEW; END`, false)
await rx('NEW.hidden_at := x is caught (token 3 false)', `BEGIN NEW.hidden_at := NULL; RETURN NEW; END`, false)
await rx('NEW.hidden_reason = x as a statement is caught (token 3 false)', `BEGIN NEW.hidden_reason = NULL; RETURN NEW; END`, false)
await rx('an = assignment right after THEN is caught (token 3 false)', `BEGIN IF true THEN NEW.hidden_at = NULL; END IF; RETURN NEW; END`, false)
await rx('NEGATIVE: UPDATE ... SET status = x WHERE hidden_at = ... is not a writer (token 3 true)', `BEGIN UPDATE public.reviews SET deleted_at = now() WHERE hidden_at = NULL; RETURN NEW; END`, true)
await rx('NEGATIVE: UPDATE vehicles ... WHERE v.hidden_at IS NULL is not a writer (token 3 true)', `BEGIN UPDATE public.vehicles v SET status = 'x' WHERE v.hidden_at IS NULL; RETURN NEW; END`, true)
await rx('NEGATIVE: IS DISTINCT FROM is not a writer (token 3 true)', `BEGIN IF NEW.hidden_at IS DISTINCT FROM OLD.hidden_at THEN RAISE EXCEPTION 'x'; END IF; RETURN NEW; END`, true)
await rx('NEGATIVE: AND NEW.hidden_reason = x inside a condition is not a writer (token 3 true)', `BEGIN IF true AND NEW.hidden_reason = 'a' THEN RETURN NEW; END IF; RETURN NEW; END`, true)
await rx('NEGATIVE: an UPDATE of another table naming hidden_at in its WHERE is not a writer (token 3 true)', `BEGIN UPDATE public.notifications SET title = 'x' WHERE user_id IN (SELECT id FROM public.reviews WHERE hidden_at IS NULL); RETURN NEW; END`, true)
await sys(`CREATE FUNCTION public.invoker_writer(p_id uuid) RETURNS void LANGUAGE plpgsql AS $$ BEGIN UPDATE public.reviews r SET hidden_at = NULL WHERE r.id = p_id; END $$`)
t('NEGATIVE: a SECURITY INVOKER (aliased UPDATE) writer makes token 3 read false', await tok(T3), false)
await sys(`DROP FUNCTION public.invoker_writer(uuid)`)
t('POSITIVE again: with the planted functions gone token 3 reads true', await tok(T3), true)
{
  const orig = await q(`SELECT pg_get_functiondef('public.vehicles_guard()'::regprocedure) d`)
  const bad = grab('20261165_vehicles.sql', 'vehicles_guard').replace(/\n  ELSE\n/, '\n  ELSE\n    NEW.hidden_at := NULL;\n')
  await sys(bad)
  t('NEGATIVE: vehicles_guard with an extra NEW.hidden_at := NULL in the owner branch makes token 3 read false', await tok(T3), false)
  await sys(orig[0].d)
  t('POSITIVE again: the real vehicles_guard restored, token 3 reads true', await tok(T3), true)
}
await sys(`CREATE TRIGGER zz_assign BEFORE UPDATE ON public.answers FOR EACH ROW EXECUTE FUNCTION public.check_ugc_on_insert('body')`)
t('NEGATIVE: a BEFORE UPDATE trigger running a NEW-assigning function makes token 3 read false', await tok(T3), false)
await sys(`DROP TRIGGER zz_assign ON public.answers`)
await sys(`CREATE OR REPLACE FUNCTION private.guard_hidden_via_rpc() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$ BEGIN RETURN NEW; END $$`)
t('NEGATIVE: the guard re-created as SECURITY DEFINER without its rule makes token 1 read false', await tok(T1), false)
await sys(`ALTER TABLE public.vehicles DISABLE TRIGGER a_hidden_via_rpc_vehicles`)
t('NEGATIVE: one trigger disabled makes token 2 read false', await tok(T2), false)
await sys(`ALTER TABLE public.vehicles ENABLE TRIGGER a_hidden_via_rpc_vehicles`)
t('POSITIVE again: re-enabled, token 2 reads true', await tok(T2), true)
await sys(`ALTER TRIGGER a_hidden_via_rpc_vehicles ON public.vehicles RENAME TO zz_hidden_via_rpc_vehicles`)
t('NEGATIVE: the trigger renamed so it no longer fires first (and by name) makes token 2 read false', await tok(T2), false)
await sys(`ALTER TRIGGER zz_hidden_via_rpc_vehicles ON public.vehicles RENAME TO a_hidden_via_rpc_vehicles`)
await sys(`DROP TRIGGER a_hidden_via_rpc_places ON public.places`)
t('NEGATIVE: one trigger dropped makes token 2 read false', await tok(T2), false)
await sys(`CREATE TRIGGER a_hidden_via_rpc_places BEFORE UPDATE OF hidden_at, hidden_reason ON public.places FOR EACH ROW EXECUTE FUNCTION private.guard_hidden_via_rpc()`)
await sys(`CREATE OR REPLACE FUNCTION public.admin_set_listing_hidden(p_listing_id uuid, p_hidden boolean) RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$ BEGIN UPDATE public.marketplace_listings SET hidden_at = NULL WHERE id = p_listing_id; END $$`)
t('NEGATIVE: admin_set_listing_hidden without its audit row makes token 4 read false', await tok(T4), false)

// ════════ preflight refusals, each on a fresh database ════════
console.log('--- preflight refusals (each on its own fresh database; the refusal text, nothing applied) ---')
const refuses = async (label, mutate, want) => {
  const x = await mkdb()
  await mutate(x)
  const r = await x.run(FILE)
  await x.db.exec('ROLLBACK; RESET ROLE;').catch(() => {})
  const left = (await x.q(`SELECT count(*)::int n FROM pg_trigger WHERE tgname LIKE 'a\\_hidden\\_via\\_rpc\\_%'`))[0].n
  t(label, [r.ok, (r.msg || '').startsWith(want), left], [false, true, 0])
}
await refuses('a SECURITY INVOKER function that updates the column refuses the apply',
  x => x.sys(`CREATE FUNCTION public.invoker_writer(p_id uuid) RETURNS void LANGUAGE plpgsql AS $$ BEGIN UPDATE public.reviews SET hidden_at = NULL WHERE id = p_id; END $$`),
  'REFUSING: a function that updates hidden_at / hidden_reason is not SECURITY DEFINER')
await refuses('a DEFINER function OWNED BY AUTHENTICATED that updates the column refuses the apply',
  async x => { await x.sys(`CREATE FUNCTION public.client_writer(p_id uuid) RETURNS void LANGUAGE plpgsql SECURITY DEFINER AS $$ BEGIN UPDATE public.reviews SET hidden_at = NULL WHERE id = p_id; END $$; ALTER FUNCTION public.client_writer(uuid) OWNER TO authenticated`) },
  'REFUSING: a function that updates hidden_at / hidden_reason is not SECURITY DEFINER')
await refuses('a SECURITY INVOKER function other than vehicles_guard that assigns NEW.hidden_at refuses the apply',
  x => x.sys(`CREATE FUNCTION public.invoker_assign() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN NEW.hidden_at := NULL; RETURN NEW; END $$`),
  'REFUSING: a SECURITY INVOKER function other than vehicles_guard assigns')
await refuses('admin_set_listing_hidden missing refuses the apply', x => x.sys(`DROP FUNCTION public.admin_set_listing_hidden(uuid, boolean)`), 'REFUSING: admin_moderate_report / admin_set_listing_hidden / auto_hide_reported_content is missing')
await refuses('auto_hide_reported_content with its trigger gone refuses the apply', x => x.sys(`DROP TRIGGER auto_hide_on_report ON public.content_reports`), 'REFUSING: no enabled trigger on content_reports runs auto_hide_reported_content()')
await refuses('a table without hidden_reason refuses the apply', x => x.sys(`ALTER TABLE public.answers DROP COLUMN hidden_reason`), 'REFUSING: public.answers lacks hidden_at / hidden_reason / id')
await refuses('a BEFORE UPDATE trigger running a NEW-assigning function refuses the apply', x => x.sys(`CREATE TRIGGER zz_assign BEFORE UPDATE ON public.answers FOR EACH ROW EXECUTE FUNCTION public.check_ugc_on_insert('body')`), 'REFUSING: a BEFORE UPDATE trigger runs a function that assigns NEW.hidden_at')
await refuses('an UPDATE trigger on marketplace_listings without a search_path of its own refuses the apply',
  x => x.sys(`CREATE FUNCTION public.no_path_trg() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RETURN NEW; END $$; CREATE TRIGGER mkt_90_no_path BEFORE UPDATE ON public.marketplace_listings FOR EACH ROW EXECUTE FUNCTION public.no_path_trg()`),
  'REFUSING: an UPDATE trigger on marketplace_listings has no search_path of its own')
await refuses('vehicles_guard assigning hidden_at outside its INSERT branch refuses the apply',
  x => x.sys(`CREATE OR REPLACE FUNCTION public.vehicles_guard() RETURNS trigger LANGUAGE plpgsql SET search_path = public AS $$ BEGIN IF TG_OP = 'UPDATE' THEN NEW.hidden_at := NULL; END IF; RETURN NEW; END $$`),
  'REFUSING: vehicles_guard no longer assigns hidden_at / hidden_reason exactly once each, only inside its INSERT branch')
const VG = grab('20261165_vehicles.sql', 'vehicles_guard')
const VG_BAD = VG.replace(/\n  ELSE\n/, '\n  ELSE\n    NEW.hidden_at := NULL;\n')
if (VG_BAD === VG) throw new Error('red-first variant of vehicles_guard did not change')
await refuses('vehicles_guard with a second NEW.hidden_at := NULL in the owner UPDATE branch refuses the apply (the first, INSERT-branch one is still there)',
  x => x.sys(VG_BAD), 'REFUSING: vehicles_guard no longer assigns hidden_at / hidden_reason exactly once each')
const DW = `CREATE FUNCTION public.definer_writer(p_id uuid) RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$ BEGIN UPDATE public.reviews SET hidden_at = NULL WHERE id = p_id; END $$`
await refuses('a SEVENTH postgres-owned DEFINER writer refuses the apply (the writer set must be exactly the six)', x => x.sys(DW), 'REFUSING: the functions that write hidden_at / hidden_reason are not exactly the six')
{
  const x = await mkdb()
  await x.sys(DW)
  const r = await x.run(FILE)
  t('the refusal prints the found function names', [r.ok, /found: public\.admin_moderate_report, public\.admin_set_listing_hidden, public\.auto_hide_reported_content, public\.check_ugc_on_insert, public\.definer_writer, public\.marketplace_listing_insert_guard, public\.vehicles_guard\)/.test(r.msg || '')], [false, true])
  await x.db.exec('ROLLBACK; RESET ROLE;').catch(() => {})
}
{
  const x = await mkdb()
  const r = await x.run(FILE)
  t('POSITIVE CONTROL: with exactly the six writers the file applies', r.ok, true)
  await x.db.exec('ROLLBACK; RESET ROLE;').catch(() => {})
}

// ════════ red first: the file with its own guard broken is refused by its own self-test ════════
console.log('--- red first: the file with a broken guard (each on a fresh database) ---')
const red = async (label, from, to, wantMsg) => {
  const text = readFileSync(FILE, 'utf8')
  if (!text.includes(from)) throw new Error(`red-first anchor not found: ${from}`)
  const mutated = text.replace(from, to)
  if (mutated === text) throw new Error('red-first mutation did not change the file')
  const x = await mkdb()
  const r = await x.run(null, mutated)
  await x.db.exec('ROLLBACK; RESET ROLE;').catch(() => {})
  const left = (await x.q(`SELECT count(*)::int n FROM pg_trigger WHERE tgname LIKE 'a\\_hidden\\_via\\_rpc\\_%'`))[0].n
  console.log(`  refusal text: ${r.msg}`)
  t(label, [r.ok, (r.msg || '').includes(wantMsg), left], [false, true, 0])
}
await red('the guard created WITHOUT its RAISE: the self-test refuses it and nothing is applied',
  `RAISE EXCEPTION 'HIDE_VIA_RPC' USING ERRCODE = 'P0001';\n  END IF;\n  RETURN NEW;`, `NULL;\n  END IF;\n  RETURN NEW;`, 'HIDELOCK_SELFTEST step')
await red('the guard testing only authenticated (anon left out): the anon backup step refuses it',
  `current_user IN ('authenticated', 'anon')\n     AND (NEW.hidden_at`, `current_user IN ('authenticated')\n     AND (NEW.hidden_at`, 'HIDELOCK_SELFTEST step')
await red('the guard comparing only hidden_at (a reason-only change passes): the self-test refuses it',
  ` OR NEW.hidden_reason IS DISTINCT FROM OLD.hidden_reason) THEN\n    RAISE EXCEPTION 'HIDE_VIA_RPC'`, `) THEN\n    RAISE EXCEPTION 'HIDE_VIA_RPC'`, 'HIDELOCK_SELFTEST step')
await red('the trigger on vehicles missing: the self-test refuses it',
  `CREATE TRIGGER a_hidden_via_rpc_vehicles BEFORE UPDATE OF hidden_at, hidden_reason ON public.vehicles\n  FOR EACH ROW EXECUTE FUNCTION private.guard_hidden_via_rpc();`, '', 'HIDELOCK_SELFTEST step')
await red('a trigger that fires after the legacy guards (named zz_...): the legacy text answers first and the self-test refuses it',
  `CREATE TRIGGER a_hidden_via_rpc_questions`, `CREATE TRIGGER zz_hidden_via_rpc_questions`, 'HIDELOCK_SELFTEST step')
await red('admin_set_listing_hidden without its audit row: the self-test refuses it',
  `INSERT INTO private.admin_audit (actor_id, action, target_kind, target_ref, detail)\n  VALUES (auth.uid(), CASE WHEN p_hidden THEN 'listing_hide' ELSE 'listing_restore' END, 'listing', p_listing_id::text,\n          pg_catalog.jsonb_build_object('hidden', p_hidden));`, `NULL;`, 'HIDELOCK_SELFTEST')

console.log(fail ? `FAIL (${fail})` : 'ALL PASS')
process.exit(fail ? 1 : 0)
