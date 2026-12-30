-- ═══════════════════════════════════════════════════════════════════════════
-- 20261342 — Check-ins: tickets, the weekly draw, the guardian link
-- ═══════════════════════════════════════════════════════════════════════════
--
-- SHIPS OFF. The draw switch (checkin_part_settings, 20261341) stays 'off': no ticket, no pick, every draw read is empty, every draw write raises PART_OFF.
-- No function can set it to 'on'; that is a later one-line migration.
-- NOTHING IS RECORDED WHILE OFF: the birth-date trigger (under 18 edited to 18+) writes only for accounts the draw is on for (testers, or everyone).
--
-- WHO CAN DO WHAT
--   - Every new table: nobody directly (RLS on, no policy, no grant, service_role included).
--   - Guests and signed-out: get_draw_status (the published prize only), get_draw_rules. Nothing else.
--   - A signed-in account: its own ticket count, eligibility word and pause date; join_draw; its own guardian link (the other side's display name only);
--     get_my_prize: the code goes to the adult winner, or to the CURRENT valid guardian. A child never gets the code from any function, notification or error.
--   - Admin accounts: the admin_ functions. No answer carries an e-mail address, and the week list carries no code.
--   - Tickets are made by private.grant_ticket only; the winner is picked by private.run_weekly_draw only. No client role can run either.
--   - draw_log: append only (a trigger refuses UPDATE, DELETE and TRUNCATE, for the owner too). It holds no user id.
--
-- APPLY ORDER: after 20261341. IT REFUSES unless checkin_write is the 20261341 body (or already this one: safe to run again).
-- UNDO: 20261349_undo_checkin_draw.sql (held).
-- ═══════════════════════════════════════════════════════════════════════════

SET ROLE postgres;

BEGIN;

SET LOCAL lock_timeout = '5s';

DO $pre$
DECLARE
  v_md5 text;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.schema_migrations_applied WHERE filename = '20261341_checkin_parts.sql') THEN
    RAISE EXCEPTION 'REFUSING: 20261341_checkin_parts.sql is not recorded in the ledger. Nothing applied.';
  END IF;
  IF to_regprocedure('private.random_code(integer)') IS NULL OR to_regprocedure('private.push_one(text,text,text,jsonb)') IS NULL
     OR to_regprocedure('private.is_adult_on(date,date)') IS NULL OR to_regprocedure('private.admin_gate()') IS NULL THEN
    RAISE EXCEPTION 'REFUSING: a helper of 20261164 / 20261290 is missing. Nothing applied.';
  END IF;
  SELECT md5(p.prosrc) INTO v_md5 FROM pg_proc p
   WHERE p.oid = to_regprocedure('public.checkin_write(uuid,text,uuid,text,double precision,double precision,double precision,double precision,double precision)');
  IF v_md5 IS NULL OR v_md5 NOT IN ('3553ff42ea4d4ac0e35111b47242b0d1', '5bb42eb38a15f368f2e2966ff5294659') THEN
    RAISE EXCEPTION 'REFUSING: public.checkin_write is not the text this file was written against (live md5 %, expected %). Nothing applied.',
      COALESCE(v_md5, '(function missing)'), '3553ff42ea4d4ac0e35111b47242b0d1';
  END IF;
  PERFORM set_config('ada.m1342_acl', (SELECT p.proowner::regrole::text || ' ' || COALESCE(p.proacl::text, 'default') FROM pg_proc p
    WHERE p.oid = to_regprocedure('public.checkin_write(uuid,text,uuid,text,double precision,double precision,double precision,double precision,double precision)')), true);
END $pre$;

-- ─── 1. Tables ──────────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS public.draw_tickets (
  ticket_no  bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  user_id    uuid NOT NULL REFERENCES public.profiles (id) ON DELETE CASCADE,
  checkin_id uuid NOT NULL REFERENCES public.checkins (id) ON DELETE CASCADE,
  week_start date NOT NULL CHECK (extract(isodow FROM week_start) = 1),
  source     text NOT NULL CHECK (source IN ('checkin','question')),
  slot       smallint NOT NULL,
  is_test    boolean NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT draw_tickets_slot_check CHECK ((source = 'checkin' AND slot = 1) OR (source = 'question' AND slot IN (1, 2))),
  CONSTRAINT draw_tickets_once UNIQUE (checkin_id, source, slot)
);
CREATE INDEX IF NOT EXISTS draw_tickets_week_idx ON public.draw_tickets (week_start, is_test);
CREATE INDEX IF NOT EXISTS draw_tickets_user_idx ON public.draw_tickets (user_id, week_start);

CREATE TABLE IF NOT EXISTS public.draw_ticket_misses (
  id         bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  checkin_id uuid NOT NULL,
  error_code text NOT NULL,
  at         timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.draw_entrants (
  user_id       uuid PRIMARY KEY REFERENCES public.profiles (id) ON DELETE CASCADE,
  rules_version text NOT NULL,
  joined_at     timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.draw_cooldowns (
  user_id uuid NOT NULL REFERENCES public.profiles (id) ON DELETE CASCADE,
  is_test boolean NOT NULL,
  until   date NOT NULL,
  PRIMARY KEY (user_id, is_test)
);

CREATE TABLE IF NOT EXISTS public.draw_age_flags (
  user_id          uuid PRIMARY KEY REFERENCES public.profiles (id) ON DELETE CASCADE,
  flagged_at       timestamptz,
  removed_minor_at timestamptz,
  cleared_at       timestamptz,
  cleared_by       uuid
);

CREATE TABLE IF NOT EXISTS public.draw_weeks (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  week_start    date NOT NULL CHECK (extract(isodow FROM week_start) = 1),
  is_test       boolean NOT NULL,
  prize_i18n    jsonb NOT NULL,
  partner_name  text,
  award_on      date NOT NULL,
  published_at  timestamptz,
  outcome       text CHECK (outcome IN ('drawn','no_tickets','cancelled')),
  cancel_reason text,
  fault_code    text,
  fault_at      timestamptz,
  updated_by    uuid,
  updated_at    timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT draw_weeks_once UNIQUE (week_start, is_test),
  CONSTRAINT draw_weeks_award_check CHECK (award_on > week_start + 6),
  CONSTRAINT draw_weeks_prize_check CHECK (
    jsonb_typeof(prize_i18n) = 'object'
    AND prize_i18n - ARRAY['English','Turkish','Arabic','Russian','Greek','French','Spanish','German','Persian'] = '{}'::jsonb
    AND COALESCE(btrim(prize_i18n ->> 'Turkish'), '') <> ''
    AND COALESCE(btrim(prize_i18n ->> 'English'), '') <> '')
);

CREATE TABLE IF NOT EXISTS public.draw_log (
  id                bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  week_start        date NOT NULL,
  is_test           boolean NOT NULL,
  tickets_in_draw   integer NOT NULL CHECK (tickets_in_draw >= 0),
  winning_ticket_no bigint,
  drawn_at          timestamptz NOT NULL,
  random_value      bigint,
  tickets_digest    text NOT NULL,
  CONSTRAINT draw_log_once UNIQUE (week_start, is_test)
);

CREATE TABLE IF NOT EXISTS public.draw_wins (
  week_id          uuid PRIMARY KEY REFERENCES public.draw_weeks (id) ON DELETE CASCADE,
  user_id          uuid NOT NULL REFERENCES public.profiles (id) ON DELETE CASCADE,
  needs_guardian   boolean NOT NULL,
  code             text UNIQUE,
  expires_at       timestamptz NOT NULL,
  seen_at          timestamptz,
  guardian_seen_at timestamptz,
  used_at          timestamptz,
  used_by          uuid,
  cancelled_at     timestamptz
);

CREATE TABLE IF NOT EXISTS public.guardian_invites (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  code            text NOT NULL CHECK (code ~ '^[0-9]{6}$'),
  child_id        uuid NOT NULL REFERENCES public.profiles (id) ON DELETE CASCADE,
  created_at      timestamptz NOT NULL,
  expires_at      timestamptz NOT NULL,
  claimed_by      uuid REFERENCES public.profiles (id) ON DELETE CASCADE,
  claimed_at      timestamptz,
  consent_version text,
  ended_at        timestamptz
);
CREATE UNIQUE INDEX IF NOT EXISTS guardian_invites_live_code  ON public.guardian_invites (code)     WHERE ended_at IS NULL;
CREATE UNIQUE INDEX IF NOT EXISTS guardian_invites_live_child ON public.guardian_invites (child_id) WHERE ended_at IS NULL;

CREATE TABLE IF NOT EXISTS public.guardian_links (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  child_id        uuid NOT NULL REFERENCES public.profiles (id) ON DELETE CASCADE,
  guardian_id     uuid NOT NULL REFERENCES public.profiles (id) ON DELETE CASCADE,
  consent_version text NOT NULL,
  accepted_at     timestamptz NOT NULL,
  ended_at        timestamptz,
  CONSTRAINT guardian_links_two_people CHECK (child_id <> guardian_id)
);
CREATE UNIQUE INDEX IF NOT EXISTS guardian_links_one_active ON public.guardian_links (child_id) WHERE ended_at IS NULL;
CREATE INDEX IF NOT EXISTS guardian_links_guardian_idx ON public.guardian_links (guardian_id);

-- No foreign key on purpose: deleting an account must not reset the count that protects everyone. Purged after a day.
CREATE TABLE IF NOT EXISTS public.guardian_attempts (
  id      bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  user_id uuid NOT NULL,
  at      timestamptz NOT NULL
);
CREATE INDEX IF NOT EXISTS guardian_attempts_at_idx ON public.guardian_attempts (at);
CREATE INDEX IF NOT EXISTS guardian_attempts_user_idx ON public.guardian_attempts (user_id, at);

CREATE TABLE IF NOT EXISTS public.guardian_pause (
  only_row     boolean PRIMARY KEY DEFAULT true CHECK (only_row),
  paused_until timestamptz
);
INSERT INTO public.guardian_pause (only_row) VALUES (true) ON CONFLICT DO NOTHING;

DO $lock$
DECLARE
  t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['draw_tickets','draw_ticket_misses','draw_entrants','draw_cooldowns','draw_age_flags','draw_weeks','draw_log',
                           'draw_wins','guardian_invites','guardian_links','guardian_attempts','guardian_pause'] LOOP
    EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('REVOKE ALL ON TABLE public.%I FROM PUBLIC, anon, authenticated, service_role', t);
  END LOOP;
  FOREACH t IN ARRAY ARRAY['draw_tickets','draw_ticket_misses','draw_log','guardian_attempts'] LOOP
    EXECUTE format('REVOKE ALL ON SEQUENCE %s FROM PUBLIC, anon, authenticated, service_role',
                   pg_get_serial_sequence('public.' || t, CASE WHEN t = 'draw_tickets' THEN 'ticket_no' ELSE 'id' END));
  END LOOP;
END $lock$;

CREATE OR REPLACE FUNCTION private.draw_log_append_only()
  RETURNS trigger LANGUAGE plpgsql SET search_path TO ''
AS $fn$ BEGIN RAISE EXCEPTION 'draw_log is append only'; END $fn$;
DROP TRIGGER IF EXISTS draw_log_no_change ON public.draw_log;
CREATE TRIGGER draw_log_no_change BEFORE UPDATE OR DELETE ON public.draw_log FOR EACH ROW EXECUTE FUNCTION private.draw_log_append_only();
DROP TRIGGER IF EXISTS draw_log_no_truncate ON public.draw_log;
CREATE TRIGGER draw_log_no_truncate BEFORE TRUNCATE ON public.draw_log FOR EACH STATEMENT EXECUTE FUNCTION private.draw_log_append_only();

-- ─── 2. Notifications: three types, one writer ──────────────────────────────
-- drift:extend-check notifications_type_check draw_win, guardian_request, guardian_ended
DO $$
DECLARE v_def text; v_vals text[]; v_new text;
BEGIN
  FOREACH v_new IN ARRAY ARRAY['draw_win','guardian_request','guardian_ended'] LOOP
    SELECT pg_get_constraintdef(oid) INTO v_def FROM pg_constraint WHERE conname = 'notifications_type_check' AND conrelid = 'public.notifications'::regclass;
    SELECT array_agg(m[1] ORDER BY n) INTO v_vals FROM regexp_matches(v_def, '''([a-z_]+)''::text', 'g') WITH ORDINALITY AS r(m, n);
    IF NOT v_new = ANY (v_vals) THEN
      EXECUTE format('ALTER TABLE public.notifications DROP CONSTRAINT notifications_type_check, '
                     'ADD CONSTRAINT notifications_type_check CHECK (type IN (%s))',
                     (SELECT string_agg(quote_literal(v), ', ' ORDER BY n) FROM unnest(v_vals || v_new) WITH ORDINALITY AS u(v, n)));
    END IF;
  END LOOP;
END $$;

-- The only writer of this file. No prize name, no code and no person's name is ever in the text. An app that does not know the type shows the title and
-- body in its list; a tap does nothing (utils/notificationRoute.js, utils/pushRoute.js).
CREATE OR REPLACE FUNCTION public.draw_notify(p_uid uuid, p_kind text, p_admin_text text DEFAULT NULL)
  RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path TO ''
AS $fn$
DECLARE
  r      record;
  v_ttl  text;
  v_body text;
  v_type text;
  req    bigint;
BEGIN
  SELECT p.push_token, p.preferred_language INTO r FROM public.profiles p WHERE p.id = p_uid;
  IF NOT FOUND THEN RETURN; END IF;
  IF p_kind = 'admin' THEN
    v_ttl := 'Weekly draw'; v_body := left(p_admin_text, 300); v_type := 'admin_alert';
  ELSE
    v_type := CASE WHEN p_kind LIKE 'win%' THEN 'draw_win' ELSE p_kind END;
    SELECT x.ttl, x.body INTO v_ttl, v_body
      FROM (VALUES
        ('win_adult','English','You won!','You won the weekly draw. Open ADA to see your prize code.'),
        ('win_adult','Turkish','Kazandın!','Haftalık çekilişi kazandın. Ödül kodunu görmek için ADA''yı aç.'),
        ('win_adult','Arabic','لقد فزت!','فزت في السحب الأسبوعي. افتح ADA لرؤية رمز جائزتك.'),
        ('win_adult','Russian','Вы выиграли!','Вы выиграли еженедельный розыгрыш. Откройте ADA, чтобы увидеть код приза.'),
        ('win_adult','Greek','Κερδίσατε!','Κερδίσατε την εβδομαδιαία κλήρωση. Ανοίξτε το ADA για να δείτε τον κωδικό του δώρου.'),
        ('win_adult','French','Vous avez gagné !','Vous avez gagné le tirage hebdomadaire. Ouvrez ADA pour voir votre code du lot.'),
        ('win_adult','Spanish','¡Has ganado!','Has ganado el sorteo semanal. Abre ADA para ver tu código de premio.'),
        ('win_adult','German','Gewonnen!','Du hast die wöchentliche Verlosung gewonnen. Öffne ADA, um deinen Gewinncode zu sehen.'),
        ('win_adult','Persian','برنده شدید!','شما برنده قرعه‌کشی هفتگی شدید. برای دیدن کد جایزه ADA را باز کنید.'),
        ('win_child','English','You won!','You won the weekly draw. Your guardian has the prize code.'),
        ('win_child','Turkish','Kazandın!','Haftalık çekilişi kazandın. Ödül kodu velinde.'),
        ('win_child','Arabic','لقد فزت!','فزت في السحب الأسبوعي. رمز الجائزة لدى ولي أمرك.'),
        ('win_child','Russian','Ты выиграл(а)!','Ты выиграл(а) еженедельный розыгрыш. Код приза у твоего опекуна.'),
        ('win_child','Greek','Κέρδισες!','Κέρδισες την εβδομαδιαία κλήρωση. Τον κωδικό του δώρου τον έχει ο κηδεμόνας σου.'),
        ('win_child','French','Tu as gagné !','Tu as gagné le tirage hebdomadaire. C''est ton tuteur qui a le code du lot.'),
        ('win_child','Spanish','¡Has ganado!','Has ganado el sorteo semanal. Tu tutor tiene el código del premio.'),
        ('win_child','German','Gewonnen!','Du hast die wöchentliche Verlosung gewonnen. Den Gewinncode hat deine Aufsichtsperson.'),
        ('win_child','Persian','برنده شدی!','تو برنده قرعه‌کشی هفتگی شدی. کد جایزه پیش سرپرست توست.'),
        ('win_guardian','English','A prize to collect','The teen you are guardian of won the weekly draw. Open ADA to see the prize code.'),
        ('win_guardian','Turkish','Teslim alınacak bir ödül var','Velisi olduğun genç haftalık çekilişi kazandı. Ödül kodunu görmek için ADA''yı aç.'),
        ('win_guardian','Arabic','جائزة بانتظار الاستلام','المراهق الذي أنت ولي أمره فاز في السحب الأسبوعي. افتح ADA لرؤية رمز الجائزة.'),
        ('win_guardian','Russian','Нужно получить приз','Подросток под вашей опекой выиграл еженедельный розыгрыш. Откройте ADA, чтобы увидеть код приза.'),
        ('win_guardian','Greek','Ένα δώρο προς παραλαβή','Ο έφηβος του οποίου είστε κηδεμόνας κέρδισε την κλήρωση. Ανοίξτε το ADA για τον κωδικό.'),
        ('win_guardian','French','Un lot à retirer','L''adolescent dont vous êtes le tuteur a gagné le tirage. Ouvrez ADA pour voir le code.'),
        ('win_guardian','Spanish','Hay un premio que recoger','El adolescente del que eres tutor ha ganado el sorteo. Abre ADA para ver el código.'),
        ('win_guardian','German','Ein Gewinn zum Abholen','Der Jugendliche, den du beaufsichtigst, hat gewonnen. Öffne ADA, um den Gewinncode zu sehen.'),
        ('win_guardian','Persian','جایزه‌ای برای دریافت','نوجوانی که سرپرست او هستید برنده قرعه‌کشی شد. برای دیدن کد جایزه ADA را باز کنید.'),
        ('guardian_request','English','Guardian request','Someone wants to be your guardian. Open ADA to say yes or no.'),
        ('guardian_request','Turkish','Veli isteği','Biri velin olmak istiyor. Evet ya da hayır demek için ADA''yı aç.'),
        ('guardian_request','Arabic','طلب ولاية','شخص ما يريد أن يكون ولي أمرك. افتح ADA للموافقة أو الرفض.'),
        ('guardian_request','Russian','Запрос опекуна','Кто-то хочет стать твоим опекуном. Открой ADA, чтобы ответить.'),
        ('guardian_request','Greek','Αίτημα κηδεμόνα','Κάποιος θέλει να γίνει κηδεμόνας σου. Άνοιξε το ADA για να απαντήσεις.'),
        ('guardian_request','French','Demande de tuteur','Quelqu''un veut être ton tuteur. Ouvre ADA pour dire oui ou non.'),
        ('guardian_request','Spanish','Solicitud de tutor','Alguien quiere ser tu tutor. Abre ADA para decir sí o no.'),
        ('guardian_request','German','Anfrage zur Aufsicht','Jemand möchte deine Aufsichtsperson sein. Öffne ADA und sag Ja oder Nein.'),
        ('guardian_request','Persian','درخواست سرپرستی','یک نفر می‌خواهد سرپرست تو باشد. برای پاسخ، ADA را باز کن.'),
        ('guardian_ended','English','Guardian link ended','Your guardian link has ended.'),
        ('guardian_ended','Turkish','Veli bağlantısı bitti','Veli bağlantın sona erdi.'),
        ('guardian_ended','Arabic','انتهى ربط الولاية','انتهى الارتباط بين ولي الأمر والمراهق.'),
        ('guardian_ended','Russian','Привязка опекуна отменена','Привязка «подросток — опекун» отменена.'),
        ('guardian_ended','Greek','Η σύνδεση κηδεμόνα έληξε','Η σύνδεση κηδεμόνα έχει λήξει.'),
        ('guardian_ended','French','Lien de tutelle terminé','Le lien de tutelle a pris fin.'),
        ('guardian_ended','Spanish','Vínculo de tutor finalizado','Tu vínculo de tutor ha terminado.'),
        ('guardian_ended','German','Aufsichtsverknüpfung beendet','Deine Aufsichtsverknüpfung wurde beendet.'),
        ('guardian_ended','Persian','پیوند سرپرستی پایان یافت','پیوند سرپرستی شما پایان یافت.')
      ) AS x(kind, lang, ttl, body)
     WHERE x.kind = p_kind AND x.lang IN (COALESCE(r.preferred_language, 'English'), 'English')
     ORDER BY (x.lang = 'English') LIMIT 1;
  END IF;
  IF v_ttl IS NULL OR v_body IS NULL THEN RETURN; END IF;
  INSERT INTO public.notifications (user_id, title, body, type) VALUES (p_uid, v_ttl, v_body, v_type);
  BEGIN   -- a push fault never undoes the notice or the draw
    req := private.push_one(r.push_token, v_ttl, v_body,
                            jsonb_build_object('screen', CASE WHEN p_kind = 'admin' THEN 'admin' ELSE 'draw' END));
    INSERT INTO public.push_log (user_id, kind, request_id) VALUES (p_uid, v_type, req);
  EXCEPTION WHEN OTHERS THEN
    NULL;
  END;
END;
$fn$;

CREATE OR REPLACE FUNCTION private.draw_tell_admins(p_text text)
  RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path TO ''
AS $fn$
DECLARE r record;
BEGIN
  FOR r IN SELECT id FROM public.profiles WHERE role = 'admin' LOOP
    PERFORM public.draw_notify(r.id, 'admin', p_text);
  END LOOP;
END;
$fn$;

-- ─── 3. Constants and who may take part ─────────────────────────────────────
-- rules_version / consent_version: the app's rules and consent texts carry the same strings. Change them together with the text.
CREATE OR REPLACE FUNCTION private.draw_limits()
  RETURNS jsonb LANGUAGE sql IMMUTABLE SET search_path TO ''
AS $fn$
  SELECT jsonb_build_object(
    'bonus_tickets', 2, 'tickets_per_day', 10, 'code_days', 14, 'cooldown_weeks', 4, 'max_teens', 3, 'invite_hours', 24,
    'rules_version', '2026-12-30', 'consent_version', '2026-12-30',
    'codes_per_day', 5, 'wrong_per_hour', 5, 'wrong_per_day', 10, 'wrong_all_per_hour', 100, 'family_window_minutes', 10)
$fn$;

-- A live customer account: not a guest, not staff or a provider, not banned, not age-ineligible. A missing role is not a customer.
CREATE OR REPLACE FUNCTION private.draw_account_open(p_uid uuid, p_now timestamptz)
  RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO ''
AS $fn$
  SELECT EXISTS (SELECT 1 FROM public.profiles p JOIN auth.users u ON u.id = p.id
                  WHERE p.id = p_uid AND u.is_anonymous IS NOT TRUE
                    AND p.role IS NOT DISTINCT FROM 'customer'
                    AND p.age_ineligible IS NOT TRUE
                    AND (p.ugc_banned_until IS NULL OR p.ugc_banned_until <= p_now))
$fn$;

CREATE OR REPLACE FUNCTION private.draw_age_flagged(p_uid uuid)
  RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO ''
AS $fn$
  SELECT EXISTS (SELECT 1 FROM public.draw_age_flags f WHERE f.user_id = p_uid AND f.flagged_at IS NOT NULL AND f.cleared_at IS NULL)
$fn$;

-- 18+ by the stored birth date today in Cyprus AND no open age flag.
CREATE OR REPLACE FUNCTION private.draw_self_adult(p_uid uuid, p_now timestamptz)
  RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO ''
AS $fn$
  SELECT COALESCE((SELECT private.is_adult_on(p.date_of_birth, private.cyprus_day(p_now)) FROM public.profiles p WHERE p.id = p_uid), false)
     AND NOT private.draw_age_flagged(p_uid)
$fn$;

-- The linked adult, only while that adult still qualifies.
CREATE OR REPLACE FUNCTION private.draw_valid_guardian(p_child uuid, p_now timestamptz)
  RETURNS uuid LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO ''
AS $fn$
  SELECT l.guardian_id FROM public.guardian_links l
   WHERE l.child_id = p_child AND l.ended_at IS NULL
     AND private.draw_account_open(l.guardian_id, p_now) AND private.draw_self_adult(l.guardian_id, p_now)
$fn$;

CREATE OR REPLACE FUNCTION private.draw_eligibility(p_uid uuid, p_is_test boolean, p_now timestamptz)
  RETURNS text LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO ''
AS $fn$
  SELECT CASE
    WHEN NOT private.draw_account_open(p_uid, p_now) THEN 'not_open'
    WHEN NOT EXISTS (SELECT 1 FROM public.draw_entrants e WHERE e.user_id = p_uid AND e.rules_version = private.draw_limits() ->> 'rules_version') THEN 'not_joined'
    WHEN EXISTS (SELECT 1 FROM public.draw_cooldowns c WHERE c.user_id = p_uid AND c.is_test = p_is_test AND c.until > private.cyprus_day(p_now)) THEN 'won_recently'
    WHEN private.draw_self_adult(p_uid, p_now) THEN 'ok_self'
    WHEN private.draw_valid_guardian(p_uid, p_now) IS NOT NULL THEN 'ok_guardian'
    WHEN private.draw_age_flagged(p_uid) THEN 'age_check'
    WHEN (SELECT p.date_of_birth FROM public.profiles p WHERE p.id = p_uid) IS NULL THEN 'needs_birthdate_or_guardian'
    ELSE 'needs_guardian'
  END
$fn$;

-- The winner or member, their guardian, and the guardian's linked teens (active links).
CREATE OR REPLACE FUNCTION private.draw_family(p_uid uuid)
  RETURNS SETOF uuid LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO ''
AS $fn$
  WITH g AS (
    SELECT p_uid AS id
    UNION SELECT l.guardian_id FROM public.guardian_links l WHERE l.child_id = p_uid AND l.ended_at IS NULL)
  SELECT g.id FROM g
  UNION SELECT l.child_id FROM public.guardian_links l JOIN g ON g.id = l.guardian_id WHERE l.ended_at IS NULL
$fn$;

-- ─── 4. Tickets ─────────────────────────────────────────────────────────────
-- The only code that creates tickets. Returns how many it made; gives nothing, silently, when a rule says no.
-- Lock order: the week (shared here, exclusive for the pick), then the person (so parallel calls cannot pass the daily cap).
CREATE OR REPLACE FUNCTION private.grant_ticket(p_checkin_id uuid, p_source text, p_now timestamptz DEFAULT now())
  RETURNS integer LANGUAGE plpgsql SECURITY DEFINER SET search_path TO ''
AS $fn$
DECLARE
  c      record;
  v_mode text;
  v_test boolean;
  v_week date;
  v_n    integer := 0;
BEGIN
  IF p_source IS NULL OR p_source NOT IN ('checkin','question') THEN
    RAISE EXCEPTION 'BAD_SOURCE';
  END IF;
  SELECT k.user_id, k.place_id, k.checked_in_on INTO c FROM public.checkins k WHERE k.id = p_checkin_id;
  IF NOT FOUND OR c.place_id IS NULL THEN RETURN 0; END IF;   -- Google places earn nothing
  v_mode := private.part_mode(c.user_id, 'draw');
  IF v_mode = 'off' THEN RETURN 0; END IF;
  v_test := v_mode = 'test';
  v_week := private.cyprus_week_start(c.checked_in_on);
  IF NOT v_test AND NOT EXISTS (SELECT 1 FROM public.checkin_part_settings s
                                 WHERE s.part = 'draw' AND s.live_from IS NOT NULL AND v_week >= s.live_from) THEN
    RETURN 0;
  END IF;

  PERFORM pg_advisory_xact_lock_shared(hashtext('ada.draw_week'), hashtext(v_week::text || v_test::text));
  IF NOT EXISTS (SELECT 1 FROM public.draw_weeks w
                  WHERE w.week_start = v_week AND w.is_test = v_test AND w.published_at IS NOT NULL AND w.outcome IS NULL) THEN
    RETURN 0;
  END IF;
  IF private.draw_eligibility(c.user_id, v_test, p_now) NOT IN ('ok_self','ok_guardian') THEN RETURN 0; END IF;

  PERFORM pg_advisory_xact_lock(hashtext('ada.draw_user'), hashtext(c.user_id::text));
  IF p_source = 'checkin' THEN
    IF (SELECT count(*) FROM public.draw_tickets t JOIN public.checkins k ON k.id = t.checkin_id
         WHERE t.user_id = c.user_id AND t.source = 'checkin' AND t.is_test = v_test AND k.checked_in_on = c.checked_in_on)
       >= (private.draw_limits() ->> 'tickets_per_day')::int THEN
      RETURN 0;
    END IF;
    INSERT INTO public.draw_tickets (user_id, checkin_id, week_start, source, slot, is_test)
    VALUES (c.user_id, p_checkin_id, v_week, 'checkin', 1, v_test)
    ON CONFLICT (checkin_id, source, slot) DO NOTHING;
  ELSE
    -- No check-in ticket, no bonus: otherwise the daily cap leaks.
    IF NOT EXISTS (SELECT 1 FROM public.draw_tickets t WHERE t.checkin_id = p_checkin_id AND t.source = 'checkin' AND t.is_test = v_test) THEN
      RETURN 0;
    END IF;
    INSERT INTO public.draw_tickets (user_id, checkin_id, week_start, source, slot, is_test)
    SELECT c.user_id, p_checkin_id, v_week, 'question', s::smallint, v_test
      FROM generate_series(1, (private.draw_limits() ->> 'bonus_tickets')::int) AS s
    ON CONFLICT (checkin_id, source, slot) DO NOTHING;
  END IF;
  GET DIAGNOSTICS v_n = ROW_COUNT;
  RETURN v_n;
END;
$fn$;

-- ─── 5. checkin_write: the 20261341 body with one call after a real insert ──
CREATE OR REPLACE FUNCTION public.checkin_write(
  p_user_id uuid, p_display_name text, p_place_id uuid, p_google_place_id text,
  p_place_lat double precision, p_place_lng double precision,
  p_lat double precision, p_lng double precision, p_accuracy double precision)
 RETURNS TABLE(checkin_id uuid, created_at timestamptz, already boolean)
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_day  date := private.cyprus_day(now());
  v_prev record;
  v_id   uuid;
  v_err  text;
BEGIN
  -- BETWEEN rejects NaN and ±Infinity (NaN sorts above every number in Postgres).
  IF p_lat IS NULL OR p_lng IS NULL OR p_lat NOT BETWEEN -90 AND 90 OR p_lng NOT BETWEEN -180 AND 180 THEN
    RAISE EXCEPTION 'BAD_FIX';
  END IF;
  IF p_accuracy IS NULL OR NOT (p_accuracy > 0 AND p_accuracy <= 50) THEN
    RAISE EXCEPTION 'LOW_ACCURACY';
  END IF;
  IF metres_between(p_lat, p_lng, p_place_lat, p_place_lng) > 150 THEN
    RAISE EXCEPTION 'TOO_FAR';
  END IF;

  -- Already here today: not an error, and not subject to the cap or the travel check.
  SELECT c.id, c.created_at INTO v_prev FROM checkins c
   WHERE c.user_id = p_user_id AND c.checked_in_on = v_day
     AND c.place_id IS NOT DISTINCT FROM p_place_id
     AND c.google_place_id IS NOT DISTINCT FROM p_google_place_id;
  IF FOUND THEN
    UPDATE checkins c SET verified_at = now() WHERE c.id = v_prev.id;
    RETURN QUERY SELECT v_prev.id, v_prev.created_at, true;
    RETURN;
  END IF;

  IF (SELECT count(*) FROM checkins c WHERE c.user_id = p_user_id AND c.checked_in_on = v_day) >= 30 THEN
    RAISE EXCEPTION 'DAILY_LIMIT';
  END IF;

  -- Impossible travel, from the PREVIOUS check-in's PLACE (no device coordinates are stored).
  -- LEFT JOINs: the previous one may be a Google place, whose position is its pin if one is
  -- still cached (none for a pharmacy or after the purge → that comparison is skipped, never
  -- the next-older row). The 1 km floor: two places near one spot never refuse each other.
  SELECT c.created_at, coalesce(pl.latitude, gp.latitude) AS latitude, coalesce(pl.longitude, gp.longitude) AS longitude
    INTO v_prev
    FROM checkins c
    LEFT JOIN places pl ON pl.id = c.place_id
    LEFT JOIN google_place_pins gp ON gp.google_place_id = c.google_place_id
   WHERE c.user_id = p_user_id
   ORDER BY c.created_at DESC
   LIMIT 1;
  IF FOUND AND v_prev.latitude IS NOT NULL AND v_prev.longitude IS NOT NULL THEN
    DECLARE
      v_d double precision := metres_between(v_prev.latitude, v_prev.longitude, p_place_lat, p_place_lng);
      v_s double precision := greatest(extract(epoch FROM now() - v_prev.created_at), 1);
    BEGIN
      IF v_d > 1000 AND v_d / v_s > 150 / 3.6 THEN
        RAISE EXCEPTION 'TOO_FAST';
      END IF;
    END;
  END IF;

  INSERT INTO checkins (user_id, place_id, google_place_id, checked_in_on, display_name_snapshot, verified_at)
  VALUES (p_user_id, p_place_id, p_google_place_id, v_day, p_display_name, now())
  ON CONFLICT DO NOTHING
  RETURNING id INTO v_id;

  IF v_id IS NULL THEN   -- lost a same-day race to a concurrent call: report the winner
    RETURN QUERY UPDATE checkins c SET verified_at = now()
      WHERE c.user_id = p_user_id AND c.checked_in_on = v_day
        AND c.place_id IS NOT DISTINCT FROM p_place_id
        AND c.google_place_id IS NOT DISTINCT FROM p_google_place_id
      RETURNING c.id, c.created_at, true;
    RETURN;
  END IF;

  -- One ticket call, after a real insert only. A fault in the draw never breaks a check-in: it is noted and the check-in goes on.
  BEGIN
    PERFORM private.grant_ticket(v_id, 'checkin');
  EXCEPTION WHEN OTHERS THEN
    v_err := SQLSTATE;
    BEGIN
      INSERT INTO public.draw_ticket_misses (checkin_id, error_code) VALUES (v_id, v_err);
    EXCEPTION WHEN OTHERS THEN
      NULL;
    END;
  END;

  RETURN QUERY SELECT c.id, c.created_at, false FROM checkins c WHERE c.id = v_id;
END;
$function$;

REVOKE ALL ON FUNCTION public.checkin_write(uuid, text, uuid, text, double precision, double precision, double precision, double precision, double precision)
  FROM PUBLIC, anon, authenticated, service_role;

-- ─── 6. The pick ────────────────────────────────────────────────────────────
-- 48 random bits -> position 0..n-1, or NULL = throw the value away (above the largest multiple of n). Pure.
CREATE OR REPLACE FUNCTION private.draw_index(p_random48 bigint, p_n bigint)
  RETURNS bigint LANGUAGE sql IMMUTABLE SET search_path TO ''
AS $fn$
  SELECT CASE
    WHEN p_n IS NULL OR p_n < 1 OR p_random48 IS NULL OR p_random48 < 0 OR p_random48 >= 281474976710656 THEN NULL
    WHEN p_random48 >= (281474976710656 / p_n) * p_n THEN NULL
    ELSE p_random48 % p_n
  END
$fn$;

-- The first 12 hex digits of a version 4 uuid are all random.
CREATE OR REPLACE FUNCTION private.random48()
  RETURNS bigint LANGUAGE sql VOLATILE SET search_path TO ''
AS $fn$ SELECT ('x' || substr(replace(gen_random_uuid()::text, '-', ''), 1, 12))::bit(48)::bigint $fn$;

CREATE OR REPLACE FUNCTION private.run_weekly_draw(p_week date, p_is_test boolean, p_now timestamptz)
  RETURNS text LANGUAGE plpgsql SECURITY DEFINER SET search_path TO ''
AS $fn$
DECLARE
  s        record;
  w        record;
  v_nos    bigint[];
  v_n      integer;
  v_r      bigint;
  v_idx    bigint;
  v_no     bigint;
  v_user   uuid;
  v_needs  boolean;
  v_guard  uuid;
  v_until  date;
BEGIN
  IF p_week IS NULL OR p_is_test IS NULL OR p_now IS NULL THEN RETURN 'no_prize'; END IF;
  PERFORM pg_advisory_xact_lock(hashtext('ada.draw_week'), hashtext(p_week::text || p_is_test::text));
  IF EXISTS (SELECT 1 FROM public.draw_log l WHERE l.week_start = p_week AND l.is_test = p_is_test) THEN RETURN 'already'; END IF;

  SELECT x.mode, x.live_from INTO s FROM public.checkin_part_settings x WHERE x.part = 'draw';
  IF p_is_test THEN
    IF s.mode IS DISTINCT FROM 'testers' THEN RETURN 'waiting'; END IF;
  ELSE
    IF s.mode IS DISTINCT FROM 'on' OR s.live_from IS NULL OR p_week < s.live_from THEN RETURN 'waiting'; END IF;
    -- Monday 10:00 on the Cyprus clock, or later. The test draw skips this condition and nothing else.
    IF (p_now AT TIME ZONE 'Asia/Famagusta') < (p_week + 7) + time '10:00' THEN RETURN 'not_over'; END IF;
  END IF;

  SELECT x.id, x.outcome, x.published_at INTO w FROM public.draw_weeks x WHERE x.week_start = p_week AND x.is_test = p_is_test FOR UPDATE;
  IF NOT FOUND OR w.published_at IS NULL OR w.outcome IS NOT NULL THEN RETURN 'no_prize'; END IF;

  -- Lock every ticket of the week first, so none can vanish between counting and picking.
  PERFORM 1 FROM public.draw_tickets t WHERE t.week_start = p_week AND t.is_test = p_is_test ORDER BY t.ticket_no FOR UPDATE;
  WITH owners AS (
    SELECT DISTINCT t.user_id FROM public.draw_tickets t WHERE t.week_start = p_week AND t.is_test = p_is_test
  ), fit AS (
    SELECT o.user_id FROM owners o WHERE private.draw_eligibility(o.user_id, p_is_test, p_now) IN ('ok_self','ok_guardian')
  )
  SELECT array_agg(t.ticket_no ORDER BY t.ticket_no) INTO v_nos
    FROM public.draw_tickets t JOIN fit ON fit.user_id = t.user_id
   WHERE t.week_start = p_week AND t.is_test = p_is_test;
  v_n := COALESCE(cardinality(v_nos), 0);

  IF v_n = 0 THEN
    INSERT INTO public.draw_log (week_start, is_test, tickets_in_draw, drawn_at, tickets_digest)
    VALUES (p_week, p_is_test, 0, p_now, encode(sha256(convert_to('', 'UTF8')), 'hex'));
    UPDATE public.draw_weeks SET outcome = 'no_tickets', fault_code = NULL, fault_at = NULL WHERE id = w.id;
    PERFORM private.draw_tell_admins(CASE WHEN p_is_test THEN 'Test draw' ELSE 'Draw' END || ' for the week of ' || p_week || ': no tickets, no winner.');
    RETURN 'no_tickets';
  END IF;

  LOOP
    v_r := private.random48();
    v_idx := private.draw_index(v_r, v_n);
    EXIT WHEN v_idx IS NOT NULL;
  END LOOP;
  v_no := v_nos[v_idx + 1];
  SELECT t.user_id INTO v_user FROM public.draw_tickets t WHERE t.ticket_no = v_no;
  v_needs := NOT private.draw_self_adult(v_user, p_now);
  v_guard := private.draw_valid_guardian(v_user, p_now);

  INSERT INTO public.draw_log (week_start, is_test, tickets_in_draw, winning_ticket_no, drawn_at, random_value, tickets_digest)
  VALUES (p_week, p_is_test, v_n, v_no, p_now, v_r, encode(sha256(convert_to(array_to_string(v_nos, ','), 'UTF8')), 'hex'));
  LOOP
    BEGIN
      INSERT INTO public.draw_wins (week_id, user_id, needs_guardian, code, expires_at)
      VALUES (w.id, v_user, v_needs, private.random_code(8), p_now + make_interval(days => (private.draw_limits() ->> 'code_days')::int));
      EXIT;
    EXCEPTION WHEN unique_violation THEN
      IF EXISTS (SELECT 1 FROM public.draw_wins x WHERE x.week_id = w.id) THEN RAISE; END IF;
    END;
  END LOOP;
  UPDATE public.draw_weeks SET outcome = 'drawn', fault_code = NULL, fault_at = NULL WHERE id = w.id;

  v_until := private.cyprus_day(p_now) + 7 * (private.draw_limits() ->> 'cooldown_weeks')::int;
  INSERT INTO public.draw_cooldowns AS d (user_id, is_test, until)
  SELECT f, p_is_test, v_until FROM private.draw_family(v_user) AS f
  ON CONFLICT (user_id, is_test) DO UPDATE SET until = greatest(d.until, excluded.until);

  IF v_needs THEN
    PERFORM public.draw_notify(v_user, 'win_child');
    IF v_guard IS NOT NULL THEN PERFORM public.draw_notify(v_guard, 'win_guardian'); END IF;
  ELSE
    PERFORM public.draw_notify(v_user, 'win_adult');
  END IF;
  PERFORM private.draw_tell_admins(CASE WHEN p_is_test THEN 'Test draw' ELSE 'Draw' END || ' for the week of ' || p_week || ': a winner was picked.');
  RETURN 'drawn';
END;
$fn$;

-- The hourly job: every published, undrawn real week that is over, oldest first. One failing week does not block the next.
CREATE OR REPLACE FUNCTION private.draw_job(p_now timestamptz)
  RETURNS integer LANGUAGE plpgsql SECURITY DEFINER SET search_path TO ''
AS $fn$
DECLARE
  r      record;
  v_done integer := 0;
  v_res  text;
BEGIN
  IF public.data_job_paused('weekly-draw') THEN RETURN 0; END IF;
  IF NOT EXISTS (SELECT 1 FROM public.checkin_part_settings s WHERE s.part = 'draw' AND s.mode = 'on') THEN RETURN 0; END IF;
  FOR r IN SELECT w.week_start, w.fault_code FROM public.draw_weeks w
            WHERE NOT w.is_test AND w.published_at IS NOT NULL AND w.outcome IS NULL
              AND w.week_start < private.cyprus_week_start(private.cyprus_day(p_now))
            ORDER BY w.week_start LOOP
    BEGIN
      v_res := private.run_weekly_draw(r.week_start, false, p_now);
      IF v_res IN ('drawn','no_tickets') THEN v_done := v_done + 1; END IF;
    EXCEPTION WHEN OTHERS THEN
      UPDATE public.draw_weeks SET fault_code = SQLSTATE, fault_at = p_now WHERE week_start = r.week_start AND NOT is_test;
      IF r.fault_code IS NULL THEN
        BEGIN
          PERFORM private.draw_tell_admins('Draw for the week of ' || r.week_start || ' failed. It will be tried again every hour.');
        EXCEPTION WHEN OTHERS THEN NULL;
        END;
      END IF;
    END;
  END LOOP;
  RETURN v_done;
END;
$fn$;

CREATE OR REPLACE FUNCTION private.draw_cleanup(p_now timestamptz)
  RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path TO ''
AS $fn$
DECLARE
  v_today date := private.cyprus_day(p_now);
BEGIN
  -- A teen who turned 18: the link ends, tickets stay. Not while a prize that only the guardian can collect is still open.
  UPDATE public.guardian_links l SET ended_at = p_now
   WHERE l.ended_at IS NULL AND private.draw_self_adult(l.child_id, p_now)
     AND NOT EXISTS (SELECT 1 FROM public.draw_wins d WHERE d.user_id = l.child_id AND d.needs_guardian
                      AND d.used_at IS NULL AND d.code IS NOT NULL AND d.expires_at > p_now);
  DELETE FROM public.guardian_links WHERE ended_at < p_now - interval '30 days';
  DELETE FROM public.guardian_attempts WHERE at < p_now - interval '24 hours';
  DELETE FROM public.guardian_invites WHERE created_at < p_now - interval '48 hours';
  UPDATE public.draw_wins SET code = NULL
   WHERE code IS NOT NULL AND (used_at < p_now - interval '30 days' OR expires_at < p_now - interval '30 days');
  DELETE FROM public.draw_tickets WHERE week_start + 6 < v_today - 90;
  DELETE FROM public.draw_ticket_misses WHERE at < p_now - interval '90 days';
  DELETE FROM public.draw_cooldowns WHERE until <= v_today;
END;
$fn$;

-- ─── 7. The birth-date note ─────────────────────────────────────────────────
-- A flag and a time, never the dates. removed_minor_at remembers that an under-18 date was taken off, so under-18 -> empty -> 18+ ends in the same flag.
-- Only while the draw is on for that account: with 'testers' for listed testers, with 'on' for everyone. Birth-date changes made while it is off
-- are deliberately not recorded. A fault here never blocks or fails a profile save (a warning with the function name and SQLSTATE only).
-- Ageing without an edit is not a flag.
CREATE OR REPLACE FUNCTION private.draw_note_birthdate()
  RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path TO ''
AS $fn$
DECLARE
  v_today     date;
  v_was_minor boolean;
BEGIN
  BEGIN
    IF private.part_mode(NEW.id, 'draw') = 'off' THEN RETURN NULL; END IF;
    v_today := private.cyprus_day(now());
    v_was_minor := OLD.date_of_birth IS NOT NULL AND NOT private.is_adult_on(OLD.date_of_birth, v_today);
    IF v_was_minor AND NEW.date_of_birth IS NULL THEN
      INSERT INTO public.draw_age_flags (user_id, removed_minor_at) VALUES (NEW.id, now())
      ON CONFLICT (user_id) DO UPDATE SET removed_minor_at = excluded.removed_minor_at;
    ELSIF private.is_adult_on(NEW.date_of_birth, v_today)
          AND (v_was_minor OR (OLD.date_of_birth IS NULL AND EXISTS (
                 SELECT 1 FROM public.draw_age_flags f WHERE f.user_id = NEW.id AND f.removed_minor_at IS NOT NULL))) THEN
      INSERT INTO public.draw_age_flags (user_id, flagged_at) VALUES (NEW.id, now())
      ON CONFLICT (user_id) DO UPDATE SET flagged_at = excluded.flagged_at, cleared_at = NULL, cleared_by = NULL;
    END IF;
  EXCEPTION WHEN OTHERS THEN
    RAISE WARNING 'private.draw_note_birthdate: SQLSTATE %', SQLSTATE;
  END;
  RETURN NULL;
END;
$fn$;
DROP TRIGGER IF EXISTS draw_note_birthdate ON public.profiles;
CREATE TRIGGER draw_note_birthdate AFTER UPDATE OF date_of_birth ON public.profiles
  FOR EACH ROW WHEN (OLD.date_of_birth IS DISTINCT FROM NEW.date_of_birth) EXECUTE FUNCTION private.draw_note_birthdate();

-- A link that disappears with a deleted account tells the other side, like any removal. Never blocks the deletion.
CREATE OR REPLACE FUNCTION private.draw_link_deleted()
  RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path TO ''
AS $fn$
BEGIN
  BEGIN
    IF NOT EXISTS (SELECT 1 FROM public.profiles p WHERE p.id = OLD.child_id) THEN
      PERFORM public.draw_notify(OLD.guardian_id, 'guardian_ended');
    ELSIF NOT EXISTS (SELECT 1 FROM public.profiles p WHERE p.id = OLD.guardian_id) THEN
      PERFORM public.draw_notify(OLD.child_id, 'guardian_ended');
    END IF;
  EXCEPTION WHEN OTHERS THEN
    NULL;
  END;
  RETURN NULL;
END;
$fn$;
DROP TRIGGER IF EXISTS draw_link_deleted ON public.guardian_links;
CREATE TRIGGER draw_link_deleted AFTER DELETE ON public.guardian_links
  FOR EACH ROW WHEN (OLD.ended_at IS NULL) EXECUTE FUNCTION private.draw_link_deleted();

-- ─── 8. What a person reads ─────────────────────────────────────────────────
-- The signed-in, non-guest caller, or NULL.
CREATE OR REPLACE FUNCTION private.draw_caller()
  RETURNS uuid LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO ''
AS $fn$ SELECT CASE WHEN public.is_anonymous_session() THEN NULL ELSE auth.uid() END $fn$;

CREATE OR REPLACE FUNCTION private.draw_status(p_uid uuid, p_member uuid, p_lang text, p_now timestamptz)
  RETURNS TABLE(week_start date, prize text, partner_name text, award_on date, tickets integer, eligibility text, paused_until date)
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO ''
AS $fn$
  SELECT w.week_start,
         COALESCE(NULLIF(btrim(w.prize_i18n ->> COALESCE(p_lang, (SELECT p.preferred_language FROM public.profiles p WHERE p.id = p_member))), ''), w.prize_i18n ->> 'English'),
         w.partner_name, w.award_on,
         CASE WHEN p_member IS NOT NULL THEN
           (SELECT count(*)::int FROM public.draw_tickets t WHERE t.user_id = p_member AND t.week_start = w.week_start AND t.is_test = w.is_test) END,
         CASE WHEN p_member IS NOT NULL THEN private.draw_eligibility(p_member, w.is_test, p_now) END,
         (SELECT c.until FROM public.draw_cooldowns c WHERE c.user_id = p_member AND c.is_test = w.is_test AND c.until > private.cyprus_day(p_now))
    FROM public.draw_weeks w
    JOIN public.checkin_part_settings s ON s.part = 'draw'
   WHERE private.part_mode(p_uid, 'draw') <> 'off'
     AND w.week_start = private.cyprus_week_start(private.cyprus_day(p_now))
     AND w.is_test = (private.part_mode(p_uid, 'draw') = 'test')
     AND (w.is_test OR (s.live_from IS NOT NULL AND w.week_start >= s.live_from))
     AND w.published_at IS NOT NULL AND w.outcome IS DISTINCT FROM 'cancelled'
$fn$;

CREATE OR REPLACE FUNCTION public.get_draw_status(p_lang text DEFAULT NULL)
  RETURNS TABLE(week_start date, prize text, partner_name text, award_on date, tickets integer, eligibility text, paused_until date)
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO ''
AS $fn$ SELECT * FROM private.draw_status(auth.uid(), private.draw_caller(), p_lang, now()) $fn$;

CREATE OR REPLACE FUNCTION public.get_draw_rules()
  RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO ''
AS $fn$
  SELECT CASE WHEN private.part_mode(auth.uid(), 'draw') <> 'off' THEN
    private.draw_limits() - ARRAY['codes_per_day','wrong_per_hour','wrong_per_day','wrong_all_per_hour','family_window_minutes'] END
$fn$;

-- role: 'winner' (adult, with the code), 'child' (no code), 'guardian' (with the code, only while valid).
CREATE OR REPLACE FUNCTION private.draw_my_prize(p_uid uuid, p_lang text, p_now timestamptz)
  RETURNS TABLE(week_id uuid, role text, prize text, partner_name text, award_on date, code text, expires_at timestamptz, state text, seen boolean)
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO ''
AS $fn$
  SELECT w.id, r.role,
         COALESCE(NULLIF(btrim(w.prize_i18n ->> COALESCE(p_lang, (SELECT p.preferred_language FROM public.profiles p WHERE p.id = p_uid))), ''), w.prize_i18n ->> 'English'),
         w.partner_name, w.award_on,
         CASE WHEN r.role IN ('winner','guardian') THEN d.code END,
         d.expires_at,
         CASE WHEN d.used_at IS NOT NULL THEN 'used' WHEN d.expires_at <= p_now THEN 'expired' ELSE 'active' END,
         CASE WHEN r.role = 'guardian' THEN d.guardian_seen_at ELSE d.seen_at END IS NOT NULL
    FROM public.draw_wins d
    JOIN public.draw_weeks w ON w.id = d.week_id
    CROSS JOIN LATERAL (SELECT CASE
        WHEN d.user_id = p_uid AND NOT d.needs_guardian THEN 'winner'
        WHEN d.user_id = p_uid THEN 'child'
        WHEN d.needs_guardian AND private.draw_valid_guardian(d.user_id, p_now) = p_uid THEN 'guardian'
      END AS role) r
   WHERE p_uid IS NOT NULL AND private.part_mode(p_uid, 'draw') <> 'off'
     AND w.is_test = (private.part_mode(p_uid, 'draw') = 'test')
     AND d.code IS NOT NULL AND r.role IS NOT NULL
   ORDER BY w.week_start DESC
$fn$;

CREATE OR REPLACE FUNCTION public.get_my_prize(p_lang text DEFAULT NULL)
  RETURNS TABLE(week_id uuid, role text, prize text, partner_name text, award_on date, code text, expires_at timestamptz, state text, seen boolean)
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO ''
AS $fn$ SELECT * FROM private.draw_my_prize(private.draw_caller(), p_lang, now()) $fn$;

CREATE OR REPLACE FUNCTION public.mark_draw_prize_seen(p_week_id uuid)
  RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path TO ''
AS $fn$
DECLARE
  v_uid  uuid := private.draw_caller();
  v_role text;
BEGIN
  IF v_uid IS NULL THEN RAISE EXCEPTION 'AUTH_REQUIRED'; END IF;
  IF private.part_mode(v_uid, 'draw') = 'off' THEN RAISE EXCEPTION 'PART_OFF'; END IF;
  SELECT m.role INTO v_role FROM private.draw_my_prize(v_uid, NULL, now()) m WHERE m.week_id = p_week_id;
  IF v_role IS NULL THEN RAISE EXCEPTION 'NOT_FOUND'; END IF;
  UPDATE public.draw_wins d
     SET seen_at = CASE WHEN v_role <> 'guardian' THEN COALESCE(d.seen_at, now()) ELSE d.seen_at END,
         guardian_seen_at = CASE WHEN v_role = 'guardian' THEN COALESCE(d.guardian_seen_at, now()) ELSE d.guardian_seen_at END
   WHERE d.week_id = p_week_id;
END;
$fn$;

CREATE OR REPLACE FUNCTION public.join_draw(p_version text)
  RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path TO ''
AS $fn$
DECLARE
  v_uid uuid := private.draw_caller();
BEGIN
  IF v_uid IS NULL THEN RAISE EXCEPTION 'AUTH_REQUIRED'; END IF;
  IF private.part_mode(v_uid, 'draw') = 'off' THEN RAISE EXCEPTION 'PART_OFF'; END IF;
  IF EXISTS (SELECT 1 FROM public.profiles p WHERE p.id = v_uid AND p.ugc_banned_until > now()) THEN RAISE EXCEPTION 'BANNED'; END IF;
  IF NOT private.draw_account_open(v_uid, now()) THEN RAISE EXCEPTION 'NOT_OPEN'; END IF;
  IF p_version IS DISTINCT FROM private.draw_limits() ->> 'rules_version' THEN RAISE EXCEPTION 'OLD_RULES'; END IF;
  INSERT INTO public.draw_entrants (user_id, rules_version) VALUES (v_uid, p_version)
  ON CONFLICT (user_id) DO UPDATE SET rules_version = excluded.rules_version, joined_at = now()
   WHERE draw_entrants.rules_version IS DISTINCT FROM excluded.rules_version;
END;
$fn$;

-- ─── 9. The guardian link ───────────────────────────────────────────────────
-- Gates every write that starts or extends a link.
CREATE OR REPLACE FUNCTION private.guardian_gate(p_uid uuid, p_now timestamptz)
  RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path TO ''
AS $fn$
BEGIN
  IF p_uid IS NULL THEN RAISE EXCEPTION 'AUTH_REQUIRED'; END IF;
  IF private.part_mode(p_uid, 'draw') = 'off' THEN RAISE EXCEPTION 'PART_OFF'; END IF;
  IF EXISTS (SELECT 1 FROM public.profiles p WHERE p.id = p_uid AND p.ugc_banned_until > p_now) THEN RAISE EXCEPTION 'BANNED'; END IF;
  IF NOT private.draw_account_open(p_uid, p_now) THEN RAISE EXCEPTION 'NOT_OPEN'; END IF;
END;
$fn$;

-- The adult's own checks. They run before any code is looked at, so they say nothing about a code.
CREATE OR REPLACE FUNCTION private.guardian_adult_problem(p_uid uuid, p_now timestamptz)
  RETURNS text LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO ''
AS $fn$
  SELECT CASE
    WHEN p.date_of_birth IS NULL THEN 'BIRTHDATE_NEEDED'
    WHEN NOT private.is_adult_on(p.date_of_birth, private.cyprus_day(p_now)) THEN 'ADULT_ONLY'
    WHEN private.draw_age_flagged(p_uid) THEN 'AGE_CHECK'
    WHEN (SELECT count(DISTINCT l.child_id) FROM public.guardian_links l
           WHERE l.guardian_id = p_uid AND (l.ended_at IS NULL OR l.ended_at > p_now - interval '30 days'))
         >= (private.draw_limits() ->> 'max_teens')::int THEN 'CHILD_LIMIT'
  END
  FROM public.profiles p WHERE p.id = p_uid
$fn$;

CREATE OR REPLACE FUNCTION private.guardian_create_code(p_uid uuid, p_now timestamptz)
  RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path TO ''
AS $fn$
DECLARE
  v_code text;
  v_n    bigint;
  v_exp  timestamptz := p_now + make_interval(hours => (private.draw_limits() ->> 'invite_hours')::int);
BEGIN
  PERFORM private.guardian_gate(p_uid, p_now);
  IF private.draw_self_adult(p_uid, p_now) THEN RAISE EXCEPTION 'NOT_NEEDED'; END IF;
  IF private.draw_valid_guardian(p_uid, p_now) IS NOT NULL THEN RAISE EXCEPTION 'ALREADY_LINKED'; END IF;
  PERFORM pg_advisory_xact_lock(hashtext('ada.guardian_child'), hashtext(p_uid::text));
  IF (SELECT count(*) FROM public.guardian_invites i WHERE i.child_id = p_uid AND i.created_at > p_now - interval '24 hours')
     >= (private.draw_limits() ->> 'codes_per_day')::int THEN
    RAISE EXCEPTION 'TOO_MANY';
  END IF;
  UPDATE public.guardian_invites SET ended_at = p_now WHERE child_id = p_uid AND ended_at IS NULL;
  UPDATE public.guardian_invites SET ended_at = p_now WHERE ended_at IS NULL AND expires_at <= p_now;
  LOOP
    v_n := NULL;
    WHILE v_n IS NULL LOOP v_n := private.draw_index(private.random48(), 1000000); END LOOP;
    v_code := lpad(v_n::text, 6, '0');
    BEGIN
      INSERT INTO public.guardian_invites (code, child_id, created_at, expires_at) VALUES (v_code, p_uid, p_now, v_exp);
      EXIT;
    EXCEPTION WHEN unique_violation THEN
      NULL;   -- the code is live for someone else: draw another
    END;
  END LOOP;
  RETURN jsonb_build_object('ok', true, 'code', v_code, 'expires_at', v_exp);
END;
$fn$;

-- TOO_MANY and INVALID are RESULTS, not errors, so a wrong attempt stays counted. Wrong, expired, used, claimed and own all answer the same bytes.
CREATE OR REPLACE FUNCTION private.guardian_claim(p_uid uuid, p_code text, p_consent text, p_now timestamptz)
  RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path TO ''
AS $fn$
DECLARE
  l       jsonb := private.draw_limits();
  v_bad   text;
  v_i     record;
  v_until timestamptz;
BEGIN
  PERFORM private.guardian_gate(p_uid, p_now);
  v_bad := private.guardian_adult_problem(p_uid, p_now);
  IF v_bad IS NOT NULL THEN RAISE EXCEPTION '%', v_bad; END IF;
  IF p_consent IS DISTINCT FROM l ->> 'consent_version' THEN RAISE EXCEPTION 'CONSENT_NEEDED'; END IF;

  PERFORM pg_advisory_xact_lock(hashtext('ada.guardian_adult'), hashtext(p_uid::text));
  SELECT g.paused_until INTO v_until FROM public.guardian_pause g WHERE g.only_row;
  IF v_until > p_now
     OR (SELECT count(*) FROM public.guardian_attempts a WHERE a.user_id = p_uid AND a.at > p_now - interval '1 hour') >= (l ->> 'wrong_per_hour')::int
     OR (SELECT count(*) FROM public.guardian_attempts a WHERE a.user_id = p_uid AND a.at > p_now - interval '24 hours') >= (l ->> 'wrong_per_day')::int THEN
    RETURN jsonb_build_object('ok', false, 'code', 'TOO_MANY');
  END IF;

  SELECT i.id, i.child_id INTO v_i FROM public.guardian_invites i
   WHERE i.code = btrim(p_code) AND i.ended_at IS NULL AND i.claimed_by IS NULL AND i.expires_at > p_now AND i.child_id <> p_uid
     AND private.draw_account_open(i.child_id, p_now) AND NOT private.draw_self_adult(i.child_id, p_now)
     AND private.draw_valid_guardian(i.child_id, p_now) IS NULL
   FOR UPDATE;
  IF NOT FOUND THEN
    INSERT INTO public.guardian_attempts (user_id, at) VALUES (p_uid, p_now);
    IF (SELECT count(*) FROM public.guardian_attempts a WHERE a.at > p_now - interval '1 hour') >= (l ->> 'wrong_all_per_hour')::int THEN
      -- The row update is the once-per-pause lock.
      UPDATE public.guardian_pause SET paused_until = p_now + interval '1 hour'
       WHERE only_row AND (paused_until IS NULL OR paused_until <= p_now);
      IF FOUND THEN
        PERFORM private.draw_tell_admins('Guardian code entry is paused for one hour: too many wrong codes.');
      END IF;
    END IF;
    RETURN jsonb_build_object('ok', false, 'code', 'INVALID');
  END IF;

  UPDATE public.guardian_invites SET claimed_by = p_uid, claimed_at = p_now, consent_version = p_consent WHERE id = v_i.id;
  PERFORM public.draw_notify(v_i.child_id, 'guardian_request');
  RETURN jsonb_build_object('ok', true, 'child_initial',
    (SELECT left(COALESCE(NULLIF(btrim(p.display_name), ''), btrim(p.full_name), ''), 1) FROM public.profiles p WHERE p.id = v_i.child_id));
END;
$fn$;

CREATE OR REPLACE FUNCTION private.guardian_confirm(p_uid uuid, p_yes boolean, p_now timestamptz)
  RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path TO ''
AS $fn$
DECLARE
  v_i record;
BEGIN
  IF p_uid IS NULL THEN RAISE EXCEPTION 'AUTH_REQUIRED'; END IF;
  IF private.part_mode(p_uid, 'draw') = 'off' THEN RAISE EXCEPTION 'PART_OFF'; END IF;
  SELECT i.id, i.claimed_by, i.expires_at, i.consent_version INTO v_i FROM public.guardian_invites i
   WHERE i.child_id = p_uid AND i.ended_at IS NULL AND i.claimed_by IS NOT NULL FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'NOTHING_WAITING'; END IF;
  IF p_yes IS NOT TRUE THEN   -- saying no is always allowed; it cancels the code too
    UPDATE public.guardian_invites SET ended_at = p_now WHERE id = v_i.id;
    RETURN jsonb_build_object('ok', true, 'linked', false);
  END IF;
  IF v_i.expires_at <= p_now THEN RAISE EXCEPTION 'EXPIRED'; END IF;
  PERFORM private.guardian_gate(p_uid, p_now);
  IF private.draw_self_adult(p_uid, p_now) THEN RAISE EXCEPTION 'NOT_NEEDED'; END IF;
  IF private.draw_valid_guardian(p_uid, p_now) IS NOT NULL THEN RAISE EXCEPTION 'ALREADY_LINKED'; END IF;

  -- The adult again. One answer for every reason: the teen is not told why.
  PERFORM pg_advisory_xact_lock(hashtext('ada.guardian_adult'), hashtext(v_i.claimed_by::text));
  IF NOT private.draw_account_open(v_i.claimed_by, p_now) OR NOT private.draw_self_adult(v_i.claimed_by, p_now)
     OR (SELECT count(DISTINCT l.child_id) FROM public.guardian_links l
          WHERE l.guardian_id = v_i.claimed_by AND l.child_id <> p_uid
            AND (l.ended_at IS NULL OR l.ended_at > p_now - interval '30 days')) >= (private.draw_limits() ->> 'max_teens')::int THEN
    RAISE EXCEPTION 'GUARDIAN_NOT_ELIGIBLE';
  END IF;

  -- A link whose adult no longer qualifies is replaced.
  UPDATE public.guardian_links SET ended_at = p_now WHERE child_id = p_uid AND ended_at IS NULL;
  INSERT INTO public.guardian_links (child_id, guardian_id, consent_version, accepted_at)
  VALUES (p_uid, v_i.claimed_by, v_i.consent_version, p_now);
  UPDATE public.guardian_invites SET ended_at = p_now WHERE id = v_i.id;

  -- A pause anywhere in the new family covers all of it, so linking and unlinking cannot lift it.
  INSERT INTO public.draw_cooldowns AS d (user_id, is_test, until)
  SELECT f.id, m.is_test, m.until
    FROM private.draw_family(p_uid) AS f(id)
    CROSS JOIN (SELECT c.is_test, max(c.until) AS until FROM public.draw_cooldowns c
                 WHERE c.user_id IN (SELECT x FROM private.draw_family(p_uid) AS x) AND c.until > private.cyprus_day(p_now)
                 GROUP BY c.is_test) m
  ON CONFLICT (user_id, is_test) DO UPDATE SET until = greatest(d.until, excluded.until);
  RETURN jsonb_build_object('ok', true, 'linked', true);
END;
$fn$;

-- p_link NULL: the teen removes their guardian. A guardian passes the link id. Works with the draw off too: withdrawing consent is never blocked.
CREATE OR REPLACE FUNCTION private.guardian_end(p_uid uuid, p_link uuid, p_now timestamptz)
  RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path TO ''
AS $fn$
DECLARE
  v record;
BEGIN
  IF p_uid IS NULL THEN RAISE EXCEPTION 'AUTH_REQUIRED'; END IF;
  UPDATE public.guardian_links l SET ended_at = p_now
   WHERE l.ended_at IS NULL
     AND ((l.child_id = p_uid AND (p_link IS NULL OR l.id = p_link)) OR (l.guardian_id = p_uid AND l.id = p_link))
  RETURNING l.child_id, l.guardian_id INTO v;
  IF NOT FOUND THEN RAISE EXCEPTION 'NOT_LINKED'; END IF;
  PERFORM public.draw_notify(CASE WHEN v.child_id = p_uid THEN v.guardian_id ELSE v.child_id END, 'guardian_ended');
END;
$fn$;

-- kind: 'guardian' (mine), 'teen' (I guard), 'waiting' (answer this claim), 'code' (my unclaimed code), 'claimed' (waiting for the teen; first letter only).
CREATE OR REPLACE FUNCTION private.guardian_mine(p_uid uuid, p_now timestamptz)
  RETURNS TABLE(kind text, link_id uuid, other_name text, code text, expires_at timestamptz, since timestamptz)
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO ''
AS $fn$
  WITH n AS (SELECT p.id, COALESCE(NULLIF(btrim(p.display_name), ''), split_part(btrim(p.full_name), ' ', 1), '') AS name FROM public.profiles p)
  SELECT x.* FROM (
    SELECT 'guardian'::text, l.id, n.name, NULL::text, NULL::timestamptz, l.accepted_at
      FROM public.guardian_links l JOIN n ON n.id = l.guardian_id WHERE l.child_id = p_uid AND l.ended_at IS NULL
    UNION ALL
    SELECT 'teen', l.id, n.name, NULL, NULL, l.accepted_at
      FROM public.guardian_links l JOIN n ON n.id = l.child_id WHERE l.guardian_id = p_uid AND l.ended_at IS NULL
    UNION ALL
    SELECT CASE WHEN i.claimed_by IS NULL THEN 'code' ELSE 'waiting' END, NULL, n.name,
           CASE WHEN i.claimed_by IS NULL THEN i.code END, i.expires_at, i.created_at
      FROM public.guardian_invites i LEFT JOIN n ON n.id = i.claimed_by
     WHERE i.child_id = p_uid AND i.ended_at IS NULL AND i.expires_at > p_now
    UNION ALL
    SELECT 'claimed', NULL, left(n.name, 1), NULL, i.expires_at, i.claimed_at
      FROM public.guardian_invites i JOIN n ON n.id = i.child_id
     WHERE i.claimed_by = p_uid AND i.ended_at IS NULL AND i.expires_at > p_now
  ) AS x
  WHERE p_uid IS NOT NULL AND private.part_mode(p_uid, 'draw') <> 'off'
$fn$;

CREATE OR REPLACE FUNCTION public.create_guardian_code()
  RETURNS jsonb LANGUAGE sql SECURITY DEFINER SET search_path TO ''
AS $fn$ SELECT private.guardian_create_code(private.draw_caller(), now()) $fn$;

CREATE OR REPLACE FUNCTION public.claim_guardian_code(p_code text, p_consent_version text)
  RETURNS jsonb LANGUAGE sql SECURITY DEFINER SET search_path TO ''
AS $fn$ SELECT private.guardian_claim(private.draw_caller(), p_code, p_consent_version, now()) $fn$;

CREATE OR REPLACE FUNCTION public.confirm_guardian(p_yes boolean)
  RETURNS jsonb LANGUAGE sql SECURITY DEFINER SET search_path TO ''
AS $fn$ SELECT private.guardian_confirm(private.draw_caller(), p_yes, now()) $fn$;

CREATE OR REPLACE FUNCTION public.end_guardian_link(p_link uuid DEFAULT NULL)
  RETURNS void LANGUAGE sql SECURITY DEFINER SET search_path TO ''
AS $fn$ SELECT private.guardian_end(private.draw_caller(), p_link, now()) $fn$;

CREATE OR REPLACE FUNCTION public.get_my_guardian_links()
  RETURNS TABLE(kind text, link_id uuid, other_name text, code text, expires_at timestamptz, since timestamptz)
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO ''
AS $fn$ SELECT * FROM private.guardian_mine(private.draw_caller(), now()) $fn$;

-- ─── 10. Admin ──────────────────────────────────────────────────────────────
CREATE OR REPLACE FUNCTION private.draw_save_week(p_admin uuid, p_week date, p_is_test boolean, p_prize jsonb, p_partner text, p_award_on date, p_now timestamptz)
  RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path TO ''
AS $fn$
DECLARE
  w    record;
  v_id uuid;
BEGIN
  IF p_week IS NULL OR p_is_test IS NULL OR extract(isodow FROM p_week) <> 1 THEN RAISE EXCEPTION 'BAD_WEEK'; END IF;
  IF p_award_on IS NULL OR p_award_on <= p_week + 6 THEN RAISE EXCEPTION 'BAD_DATE'; END IF;
  PERFORM pg_advisory_xact_lock(hashtext('ada.draw_week'), hashtext(p_week::text || p_is_test::text));
  IF NOT p_is_test AND private.cyprus_day(p_now) >= p_week THEN RAISE EXCEPTION 'WEEK_STARTED'; END IF;
  SELECT x.outcome INTO w FROM public.draw_weeks x WHERE x.week_start = p_week AND x.is_test = p_is_test;
  IF w.outcome IS NOT NULL THEN RAISE EXCEPTION 'LOCKED'; END IF;
  BEGIN
    INSERT INTO public.draw_weeks (week_start, is_test, prize_i18n, partner_name, award_on, updated_by, updated_at)
    VALUES (p_week, p_is_test, p_prize, NULLIF(btrim(p_partner), ''), p_award_on, p_admin, p_now)
    ON CONFLICT (week_start, is_test) DO UPDATE SET prize_i18n = excluded.prize_i18n, partner_name = excluded.partner_name,
      award_on = excluded.award_on, updated_by = excluded.updated_by, updated_at = excluded.updated_at
    RETURNING id INTO v_id;
  EXCEPTION WHEN check_violation OR not_null_violation THEN
    RAISE EXCEPTION 'BAD_PRIZE';
  END;
  RETURN v_id;
END;
$fn$;

CREATE OR REPLACE FUNCTION private.draw_publish_week(p_admin uuid, p_week date, p_is_test boolean, p_now timestamptz)
  RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path TO ''
AS $fn$
DECLARE
  w record;
BEGIN
  PERFORM pg_advisory_xact_lock(hashtext('ada.draw_week'), hashtext(p_week::text || p_is_test::text));
  SELECT x.id, x.outcome INTO w FROM public.draw_weeks x WHERE x.week_start = p_week AND x.is_test = p_is_test FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'NOT_FOUND'; END IF;
  IF w.outcome IS NOT NULL THEN RAISE EXCEPTION 'LOCKED'; END IF;
  -- From Monday 00:00 in Cyprus a real week can only be cancelled: early check-ins would have earned nothing.
  IF NOT p_is_test AND private.cyprus_day(p_now) >= p_week THEN RAISE EXCEPTION 'WEEK_STARTED'; END IF;
  UPDATE public.draw_weeks SET published_at = COALESCE(published_at, p_now), updated_by = p_admin, updated_at = p_now WHERE id = w.id;
END;
$fn$;

CREATE OR REPLACE FUNCTION public.admin_save_prize_week(p_week date, p_is_test boolean, p_prize jsonb, p_partner text, p_award_on date)
  RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path TO ''
AS $fn$
BEGIN
  RETURN private.draw_save_week(private.admin_gate(), p_week, p_is_test, p_prize, p_partner, p_award_on, now());
END;
$fn$;

CREATE OR REPLACE FUNCTION public.admin_publish_prize_week(p_week date, p_is_test boolean)
  RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path TO ''
AS $fn$
BEGIN
  PERFORM private.draw_publish_week(private.admin_gate(), p_week, p_is_test, now());
END;
$fn$;

CREATE OR REPLACE FUNCTION public.admin_cancel_prize_week(p_week date, p_is_test boolean, p_reason text)
  RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path TO ''
AS $fn$
DECLARE
  v_admin uuid := private.admin_gate();
  w       record;
BEGIN
  IF COALESCE(btrim(p_reason), '') = '' THEN RAISE EXCEPTION 'REASON_NEEDED'; END IF;
  PERFORM pg_advisory_xact_lock(hashtext('ada.draw_week'), hashtext(p_week::text || p_is_test::text));
  SELECT x.id, x.outcome INTO w FROM public.draw_weeks x WHERE x.week_start = p_week AND x.is_test = p_is_test FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'NOT_FOUND'; END IF;
  IF w.outcome IS NOT NULL THEN RAISE EXCEPTION 'LOCKED'; END IF;
  UPDATE public.draw_weeks SET outcome = 'cancelled', cancel_reason = left(btrim(p_reason), 500), updated_by = v_admin, updated_at = now() WHERE id = w.id;
END;
$fn$;

CREATE OR REPLACE FUNCTION public.admin_list_prize_weeks()
  RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO ''
AS $fn$
BEGIN
  PERFORM private.admin_gate();
  RETURN (SELECT COALESCE(jsonb_agg(jsonb_build_object(
      'week_start', w.week_start, 'is_test', w.is_test, 'prize', w.prize_i18n, 'partner_name', w.partner_name, 'award_on', w.award_on,
      'published_at', w.published_at, 'outcome', w.outcome, 'cancel_reason', w.cancel_reason, 'fault_code', w.fault_code,
      'waiting', w.published_at IS NOT NULL AND w.outcome IS NULL AND w.week_start + 7 <= private.cyprus_day(now()),
      'tickets', (SELECT count(*) FROM public.draw_tickets t WHERE t.week_start = w.week_start AND t.is_test = w.is_test),
      'tickets_in_draw', (SELECT g.tickets_in_draw FROM public.draw_log g WHERE g.week_start = w.week_start AND g.is_test = w.is_test),
      'winner_left', w.outcome IS NOT DISTINCT FROM 'drawn' AND d.week_id IS NULL,
      'winner', CASE WHEN d.week_id IS NOT NULL THEN jsonb_build_object(
          'name', COALESCE(p.full_name, p.display_name),
          'needs_guardian', d.needs_guardian,
          'has_guardian', private.draw_valid_guardian(d.user_id, now()) IS NOT NULL,
          'banned', COALESCE(p.ugc_banned_until > now(), false),
          -- check-ins of the family at the same place within a few minutes, in that week: look before handing over
          'family_warning', EXISTS (
             SELECT 1 FROM public.checkins a JOIN public.checkins b
               ON b.place_id = a.place_id AND b.user_id <> a.user_id
              AND b.created_at BETWEEN a.created_at - make_interval(mins => (private.draw_limits() ->> 'family_window_minutes')::int)
                                   AND a.created_at + make_interval(mins => (private.draw_limits() ->> 'family_window_minutes')::int)
              WHERE a.user_id = d.user_id AND a.checked_in_on BETWEEN w.week_start AND w.week_start + 6
                AND b.user_id IN (SELECT f FROM private.draw_family(d.user_id) AS f)),
          'code_state', CASE WHEN d.cancelled_at IS NOT NULL THEN 'cancelled' WHEN d.used_at IS NOT NULL THEN 'used'
                             WHEN d.expires_at <= now() THEN 'expired' ELSE 'active' END,
          'expires_at', d.expires_at, 'used_at', d.used_at) END
    ) ORDER BY w.week_start DESC, w.is_test), '[]'::jsonb)
    FROM public.draw_weeks w
    LEFT JOIN public.draw_wins d ON d.week_id = w.id
    LEFT JOIN public.profiles p ON p.id = d.user_id);
END;
$fn$;

CREATE OR REPLACE FUNCTION private.draw_mark_used(p_admin uuid, p_code text, p_now timestamptz)
  RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path TO ''
AS $fn$
DECLARE
  d record;
BEGIN
  SELECT x.week_id, x.used_at, x.expires_at INTO d FROM public.draw_wins x WHERE x.code = upper(btrim(p_code)) FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'NOT_FOUND'; END IF;
  IF d.used_at IS NOT NULL THEN RAISE EXCEPTION 'ALREADY_USED'; END IF;
  IF d.expires_at <= p_now THEN RAISE EXCEPTION 'EXPIRED'; END IF;
  UPDATE public.draw_wins SET used_at = p_now, used_by = p_admin WHERE week_id = d.week_id;
END;
$fn$;

CREATE OR REPLACE FUNCTION public.admin_mark_prize_used(p_code text)
  RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path TO ''
AS $fn$
BEGIN
  PERFORM private.draw_mark_used(private.admin_gate(), p_code, now());
END;
$fn$;

CREATE OR REPLACE FUNCTION public.admin_cancel_prize_code(p_week date, p_is_test boolean)
  RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path TO ''
AS $fn$
DECLARE
  d record;
BEGIN
  PERFORM private.admin_gate();
  SELECT x.week_id, x.used_at, p.ugc_banned_until INTO d
    FROM public.draw_wins x JOIN public.draw_weeks w ON w.id = x.week_id JOIN public.profiles p ON p.id = x.user_id
   WHERE w.week_start = p_week AND w.is_test = p_is_test AND x.cancelled_at IS NULL FOR UPDATE OF x;
  IF NOT FOUND THEN RAISE EXCEPTION 'NOT_FOUND'; END IF;
  IF d.used_at IS NOT NULL THEN RAISE EXCEPTION 'ALREADY_USED'; END IF;
  IF (d.ugc_banned_until > now()) IS NOT TRUE THEN RAISE EXCEPTION 'NOT_BANNED'; END IF;
  UPDATE public.draw_wins SET code = NULL, cancelled_at = now() WHERE week_id = d.week_id;
END;
$fn$;

CREATE OR REPLACE FUNCTION public.admin_run_test_draw(p_week date)
  RETURNS text LANGUAGE plpgsql SECURITY DEFINER SET search_path TO ''
AS $fn$
BEGIN
  PERFORM private.admin_gate();
  IF NOT EXISTS (SELECT 1 FROM public.checkin_part_settings s WHERE s.part = 'draw' AND s.mode = 'testers') THEN
    RAISE EXCEPTION 'NOT_TESTING';
  END IF;
  RETURN private.run_weekly_draw(p_week, true, now());
END;
$fn$;

CREATE OR REPLACE FUNCTION public.admin_list_draw_flags()
  RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO ''
AS $fn$
BEGIN
  PERFORM private.admin_gate();
  RETURN (SELECT COALESCE(jsonb_agg(jsonb_build_object('user_id', f.user_id, 'name', COALESCE(p.full_name, p.display_name), 'flagged_at', f.flagged_at)
                                    ORDER BY f.flagged_at), '[]'::jsonb)
            FROM public.draw_age_flags f LEFT JOIN public.profiles p ON p.id = f.user_id
           WHERE f.flagged_at IS NOT NULL AND f.cleared_at IS NULL);
END;
$fn$;

CREATE OR REPLACE FUNCTION public.admin_clear_draw_flag(p_user_id uuid)
  RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path TO ''
AS $fn$
DECLARE
  v_admin uuid := private.admin_gate();
BEGIN
  UPDATE public.draw_age_flags SET cleared_at = now(), cleared_by = v_admin, removed_minor_at = NULL
   WHERE user_id = p_user_id AND flagged_at IS NOT NULL AND cleared_at IS NULL;
  IF NOT FOUND THEN RAISE EXCEPTION 'NOT_FOUND'; END IF;
END;
$fn$;

CREATE OR REPLACE FUNCTION public.admin_list_draw_misses()
  RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO ''
AS $fn$
BEGIN
  PERFORM private.admin_gate();
  RETURN (SELECT COALESCE(jsonb_agg(jsonb_build_object('checkin_id', m.checkin_id, 'error_code', m.error_code, 'at', m.at) ORDER BY m.at DESC), '[]'::jsonb)
            FROM (SELECT * FROM public.draw_ticket_misses ORDER BY at DESC LIMIT 200) m);
END;
$fn$;

-- ─── 11. Grants: everything closed, then only what a client calls ───────────
DO $grants$
DECLARE
  r record;
BEGIN
  FOR r IN SELECT * FROM (VALUES 
      ('private.draw_log_append_only()', ''),
      ('public.draw_notify(uuid,text,text)', ''),
      ('private.draw_tell_admins(text)', ''),
      ('private.draw_limits()', ''),
      ('private.draw_account_open(uuid,timestamptz)', ''),
      ('private.draw_age_flagged(uuid)', ''),
      ('private.draw_self_adult(uuid,timestamptz)', ''),
      ('private.draw_valid_guardian(uuid,timestamptz)', ''),
      ('private.draw_eligibility(uuid,boolean,timestamptz)', ''),
      ('private.draw_family(uuid)', ''),
      ('private.grant_ticket(uuid,text,timestamptz)', ''),
      ('private.draw_index(bigint,bigint)', ''),
      ('private.random48()', ''),
      ('private.run_weekly_draw(date,boolean,timestamptz)', ''),
      ('private.draw_job(timestamptz)', ''),
      ('private.draw_cleanup(timestamptz)', ''),
      ('private.draw_note_birthdate()', ''),
      ('private.draw_link_deleted()', ''),
      ('private.draw_caller()', ''),
      ('private.draw_status(uuid,uuid,text,timestamptz)', ''),
      ('private.draw_my_prize(uuid,text,timestamptz)', ''),
      ('private.guardian_gate(uuid,timestamptz)', ''),
      ('private.guardian_adult_problem(uuid,timestamptz)', ''),
      ('private.guardian_create_code(uuid,timestamptz)', ''),
      ('private.guardian_claim(uuid,text,text,timestamptz)', ''),
      ('private.guardian_confirm(uuid,boolean,timestamptz)', ''),
      ('private.guardian_end(uuid,uuid,timestamptz)', ''),
      ('private.guardian_mine(uuid,timestamptz)', ''),
      ('private.draw_save_week(uuid,date,boolean,jsonb,text,date,timestamptz)', ''),
      ('private.draw_publish_week(uuid,date,boolean,timestamptz)', ''),
      ('private.draw_mark_used(uuid,text,timestamptz)', ''),
      ('public.get_draw_status(text)', 'anon, authenticated'),
      ('public.get_draw_rules()', 'anon, authenticated'),
      ('public.get_my_prize(text)', 'authenticated'),
      ('public.mark_draw_prize_seen(uuid)', 'authenticated'),
      ('public.join_draw(text)', 'authenticated'),
      ('public.create_guardian_code()', 'authenticated'),
      ('public.claim_guardian_code(text,text)', 'authenticated'),
      ('public.confirm_guardian(boolean)', 'authenticated'),
      ('public.end_guardian_link(uuid)', 'authenticated'),
      ('public.get_my_guardian_links()', 'authenticated'),
      ('public.admin_save_prize_week(date,boolean,jsonb,text,date)', 'authenticated'),
      ('public.admin_publish_prize_week(date,boolean)', 'authenticated'),
      ('public.admin_cancel_prize_week(date,boolean,text)', 'authenticated'),
      ('public.admin_list_prize_weeks()', 'authenticated'),
      ('public.admin_mark_prize_used(text)', 'authenticated'),
      ('public.admin_cancel_prize_code(date,boolean)', 'authenticated'),
      ('public.admin_run_test_draw(date)', 'authenticated'),
      ('public.admin_list_draw_flags()', 'authenticated'),
      ('public.admin_clear_draw_flag(uuid)', 'authenticated'),
      ('public.admin_list_draw_misses()', 'authenticated')) AS v(sig, grantees) LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC, anon, authenticated, service_role', r.sig);
    IF r.grantees <> '' THEN EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO %s', r.sig, r.grantees); END IF;
  END LOOP;
END $grants$;

-- ─── 12. Jobs ───────────────────────────────────────────────────────────────
INSERT INTO public.data_jobs (key, runner, kind, cron_jobnames, schedule_note, switchable, expected_every, sort) VALUES
  ('weekly-draw',  'cron_sql', 'maintenance', ARRAY['weekly-draw'],  NULL, false, interval '3 hours', 70),
  ('draw-cleanup', 'cron_sql', 'retention',   ARRAY['draw-cleanup'], NULL, false, interval '36 hours', 71)
ON CONFLICT (key) DO NOTHING;

SELECT cron.unschedule('weekly-draw')  WHERE EXISTS (SELECT 1 FROM cron.job WHERE jobname = 'weekly-draw');
SELECT cron.unschedule('draw-cleanup') WHERE EXISTS (SELECT 1 FROM cron.job WHERE jobname = 'draw-cleanup');
SELECT cron.schedule('weekly-draw',  '34 * * * *', 'SELECT private.draw_job(now());');
SELECT cron.schedule('draw-cleanup', '50 1 * * *', 'SELECT private.draw_cleanup(now());');

-- verification:begin
DO $chk$
DECLARE
  r     record;
  v_t   text;
  v_got text;
BEGIN
  FOREACH v_t IN ARRAY ARRAY['public.draw_tickets','public.draw_ticket_misses','public.draw_entrants','public.draw_cooldowns','public.draw_age_flags',
                             'public.draw_weeks','public.draw_log','public.draw_wins','public.guardian_invites','public.guardian_links',
                             'public.guardian_attempts','public.guardian_pause'] LOOP
    IF (SELECT relrowsecurity FROM pg_class WHERE oid = to_regclass(v_t)) IS DISTINCT FROM true THEN
      RAISE EXCEPTION '1342: RLS is not on for %', v_t;
    END IF;
    IF EXISTS (SELECT 1 FROM pg_policy WHERE polrelid = to_regclass(v_t)) THEN
      RAISE EXCEPTION '1342: % has a policy, it must have none', v_t;
    END IF;
    IF EXISTS (SELECT 1 FROM unnest(ARRAY['anon','authenticated','service_role']) AS g(role)
                WHERE has_table_privilege(g.role, v_t, 'SELECT, INSERT, UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER')) THEN
      RAISE EXCEPTION '1342: a client role holds a privilege on %', v_t;
    END IF;
  END LOOP;

  FOR r IN SELECT * FROM (VALUES 
      ('private.draw_log_append_only()', ''),
      ('public.draw_notify(uuid,text,text)', ''),
      ('private.draw_tell_admins(text)', ''),
      ('private.draw_limits()', ''),
      ('private.draw_account_open(uuid,timestamptz)', ''),
      ('private.draw_age_flagged(uuid)', ''),
      ('private.draw_self_adult(uuid,timestamptz)', ''),
      ('private.draw_valid_guardian(uuid,timestamptz)', ''),
      ('private.draw_eligibility(uuid,boolean,timestamptz)', ''),
      ('private.draw_family(uuid)', ''),
      ('private.grant_ticket(uuid,text,timestamptz)', ''),
      ('private.draw_index(bigint,bigint)', ''),
      ('private.random48()', ''),
      ('private.run_weekly_draw(date,boolean,timestamptz)', ''),
      ('private.draw_job(timestamptz)', ''),
      ('private.draw_cleanup(timestamptz)', ''),
      ('private.draw_note_birthdate()', ''),
      ('private.draw_link_deleted()', ''),
      ('private.draw_caller()', ''),
      ('private.draw_status(uuid,uuid,text,timestamptz)', ''),
      ('private.draw_my_prize(uuid,text,timestamptz)', ''),
      ('private.guardian_gate(uuid,timestamptz)', ''),
      ('private.guardian_adult_problem(uuid,timestamptz)', ''),
      ('private.guardian_create_code(uuid,timestamptz)', ''),
      ('private.guardian_claim(uuid,text,text,timestamptz)', ''),
      ('private.guardian_confirm(uuid,boolean,timestamptz)', ''),
      ('private.guardian_end(uuid,uuid,timestamptz)', ''),
      ('private.guardian_mine(uuid,timestamptz)', ''),
      ('private.draw_save_week(uuid,date,boolean,jsonb,text,date,timestamptz)', ''),
      ('private.draw_publish_week(uuid,date,boolean,timestamptz)', ''),
      ('private.draw_mark_used(uuid,text,timestamptz)', ''),
      ('public.get_draw_status(text)', 'anon, authenticated'),
      ('public.get_draw_rules()', 'anon, authenticated'),
      ('public.get_my_prize(text)', 'authenticated'),
      ('public.mark_draw_prize_seen(uuid)', 'authenticated'),
      ('public.join_draw(text)', 'authenticated'),
      ('public.create_guardian_code()', 'authenticated'),
      ('public.claim_guardian_code(text,text)', 'authenticated'),
      ('public.confirm_guardian(boolean)', 'authenticated'),
      ('public.end_guardian_link(uuid)', 'authenticated'),
      ('public.get_my_guardian_links()', 'authenticated'),
      ('public.admin_save_prize_week(date,boolean,jsonb,text,date)', 'authenticated'),
      ('public.admin_publish_prize_week(date,boolean)', 'authenticated'),
      ('public.admin_cancel_prize_week(date,boolean,text)', 'authenticated'),
      ('public.admin_list_prize_weeks()', 'authenticated'),
      ('public.admin_mark_prize_used(text)', 'authenticated'),
      ('public.admin_cancel_prize_code(date,boolean)', 'authenticated'),
      ('public.admin_run_test_draw(date)', 'authenticated'),
      ('public.admin_list_draw_flags()', 'authenticated'),
      ('public.admin_clear_draw_flag(uuid)', 'authenticated'),
      ('public.admin_list_draw_misses()', 'authenticated')) AS v(sig, grantees)
  LOOP
    IF to_regprocedure(r.sig) IS NULL THEN RAISE EXCEPTION '1342: % is missing', r.sig; END IF;
    SELECT COALESCE(string_agg(DISTINCT CASE WHEN a.grantee = 0 THEN 'PUBLIC' ELSE g.rolname::text END, ', ' ORDER BY CASE WHEN a.grantee = 0 THEN 'PUBLIC' ELSE g.rolname::text END), '')
      INTO v_got
      FROM pg_proc p CROSS JOIN LATERAL aclexplode(COALESCE(p.proacl, acldefault('f', p.proowner))) a LEFT JOIN pg_roles g ON g.oid = a.grantee
     WHERE p.oid = to_regprocedure(r.sig) AND a.privilege_type = 'EXECUTE' AND a.grantee <> p.proowner;
    IF v_got IS DISTINCT FROM r.grantees THEN
      RAISE EXCEPTION '1342: EXECUTE on % is "%", expected "%"', r.sig, v_got, r.grantees;
    END IF;
    IF r.grantees <> '' AND (SELECT p.prosecdef AND p.proconfig IS NOT NULL FROM pg_proc p WHERE p.oid = to_regprocedure(r.sig)) IS DISTINCT FROM true THEN
      RAISE EXCEPTION '1342: % is not SECURITY DEFINER with a pinned search_path', r.sig;
    END IF;
  END LOOP;

  IF (SELECT md5(p.prosrc) FROM pg_proc p WHERE p.oid = to_regprocedure('public.checkin_write(uuid,text,uuid,text,double precision,double precision,double precision,double precision,double precision)'))
     IS DISTINCT FROM '5bb42eb38a15f368f2e2966ff5294659' THEN
    RAISE EXCEPTION '1342: checkin_write is not the body of this file';
  END IF;
  IF (SELECT p.proowner::regrole::text || ' ' || COALESCE(p.proacl::text, 'default') FROM pg_proc p
       WHERE p.oid = to_regprocedure('public.checkin_write(uuid,text,uuid,text,double precision,double precision,double precision,double precision,double precision)'))
     IS DISTINCT FROM current_setting('ada.m1342_acl', true) THEN
    RAISE EXCEPTION '1342: the owner or the grants of checkin_write changed';
  END IF;
  IF (SELECT count(*) FROM pg_trigger WHERE NOT tgisinternal AND tgenabled = 'O'
        AND tgname IN ('draw_log_no_change','draw_log_no_truncate','draw_note_birthdate','draw_link_deleted')) IS DISTINCT FROM 4 THEN
    RAISE EXCEPTION '1342: expected 4 triggers';
  END IF;
  IF (SELECT count(*) FROM cron.job WHERE jobname IN ('weekly-draw','draw-cleanup')) IS DISTINCT FROM 2
     OR (SELECT count(*) FROM public.data_jobs WHERE key IN ('weekly-draw','draw-cleanup')) IS DISTINCT FROM 2 THEN
    RAISE EXCEPTION '1342: expected 2 cron jobs and 2 data_jobs rows';
  END IF;
END $chk$;
-- verification:end

-- ─── ledger:stamp:begin ──────────────────────────────────────────────
-- Machine-generated by scripts/migration-ledger.mjs --stamp. Do not hand-edit.
-- The checksum is of THIS FILE WITH THIS BLOCK STRIPPED, which is what lets the file
-- carry its own stamp. Everything between the markers is excluded from the checksum
-- but still runs — so it may contain NOTHING but this INSERT. See the note in the
-- generator: anything else here would execute on paste while leaving no trace in the
-- hash, and the ledger would be attesting a file it never actually verified.
--
-- This is also the LAST statement inside BEGIN/COMMIT: if a paste is truncated before
-- it, COMMIT is never reached and nothing applies.
INSERT INTO public.schema_migrations_applied (filename, checksum)
VALUES ('20261342_checkin_draw.sql', '7e7af3c9639f1a2532955afa2560d3746ced4ab9c0da0e415b50adc3d2981e41')
ON CONFLICT (filename) DO UPDATE
  SET checksum = excluded.checksum, applied_at = now(), applied_by = current_user;
-- ─── ledger:stamp:end ────────────────────────────────────────────────
COMMIT;

RESET ROLE;

NOTIFY pgrst, 'reload schema';
