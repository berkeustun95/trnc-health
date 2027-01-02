-- ═══════════════════════════════════════════════════════════════════════════
-- 20261351 — Weekly draw: two gaps closed, and a lock on turning it on
-- ═══════════════════════════════════════════════════════════════════════════
--
-- CHANGES NOTHING ABOUT WHO WINS. The draw switch is not touched: this file never turns it on.
--   1. A winner under 18 whose guardian is gone: get_my_prize tells the teen (guardian_ready = false) and the admin week list says so
--      (winner.guardian_missing). The code, its 14 days and the pick are unchanged.
--   2. With the draw off (or a person taken off the testers list) an existing guardian link is still listed, so either side can see and end it.
--      Creating, claiming and confirming stay refused while off.
--   3. A trigger refuses mode 'on' for the draw unless 1 and 2 are really in the live functions.
--   4. Some German, French and Persian push texts now use the same words as the screens.
--
-- WHO CAN DO WHAT (nothing opens to anyone new)
--   - get_my_prize: signed-in accounts, their own rows only. The new column is filled only for the teen's own row and is a yes/no:
--     no name, no code, no reason. A teen still never gets the code.
--   - get_my_guardian_links: the caller's own links only, the other side's display name only, as before. Guests and signed-out: nothing.
--   - admin_list_prize_weeks: admins only. One new yes/no; no guardian identity, no e-mail, no code.
--   - private.draw_guardian_ready and private.draw_on_guard: no client role.
--
-- APPLY ORDER: after 20261342 (it may go in the same run, in name order). IT REFUSES unless every function it replaces is the 20261342 body
--   (or already this one: safe to run again).
-- THE DRAW CAN ONLY BE TURNED ON BY A MIGRATION NUMBERED AFTER THIS ONE (scripts/check-draw-on-order.mjs).
-- NO UNDO FILE, on purpose: every change here only reports more or refuses more, and putting the old bodies back would reopen both gaps.
--   To remove the whole draw, the held 20261349 still works; it leaves draw_guardian_ready, draw_on_guard and the trigger (they then only
--   refuse 'on'). If 20261342 is applied again after that undo, these changes must come back in a NEW numbered file: the workflow does not
--   run a recorded file twice.
-- ═══════════════════════════════════════════════════════════════════════════

SET ROLE postgres;

BEGIN;

SET LOCAL lock_timeout = '5s';

DO $pre$
DECLARE
  r     record;
  v_md5 text;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.schema_migrations_applied WHERE filename = '20261342_checkin_draw.sql') THEN
    RAISE EXCEPTION 'REFUSING: 20261342_checkin_draw.sql is not recorded in the ledger. Nothing applied.';
  END IF;
  FOR r IN SELECT * FROM (VALUES
      ('public.draw_notify(uuid,text,text)', '1d5bf6d86ee11ad30058cb8f1c60df5c', 'a84c65e0fc73084d1f14b73a5d23b2b8'),
      ('private.draw_my_prize(uuid,text,timestamptz)', 'ffa0710827e6c0117263e19943e3f848', '5f1e5557f033f059c4ba7f73df71a2d3'),
      ('public.get_my_prize(text)', '7f1a35e4a3dc04b47f9c7f5a985068db', '7f1a35e4a3dc04b47f9c7f5a985068db'),
      ('public.admin_list_prize_weeks()', '54e80f87703093c0237bfe75f8bfa58b', '37da7c87cd20f2fb60161c3202ccf3c3'),
      ('private.guardian_mine(uuid,timestamptz)', '3321ead5f36c7902c301ce2f66622a49', 'ab01f9c772e089381e780883e648f56b')) AS v(sig, before, after) LOOP
    SELECT md5(p.prosrc) INTO v_md5 FROM pg_proc p WHERE p.oid = to_regprocedure(r.sig);
    IF v_md5 IS NULL OR v_md5 NOT IN (r.before, r.after) THEN
      RAISE EXCEPTION 'REFUSING: % is not the text this file was written against (live md5 %, expected % or %). Nothing applied.',
        r.sig, COALESCE(v_md5, '(function missing)'), r.before, r.after;
    END IF;
    PERFORM set_config('ada.m1351_' || md5(r.sig), (SELECT p.proowner::regrole::text || ' ' || COALESCE(p.proacl::text, 'default') FROM pg_proc p WHERE p.oid = to_regprocedure(r.sig)), true);
  END LOOP;
  -- the two new ones: absent, or already this file's
  FOR r IN SELECT * FROM (VALUES
      ('private.draw_guardian_ready(uuid,timestamptz)', 'c813e07eef40bca115ded5004ef1a212'),
      ('private.draw_on_guard()', '1c03f49dbfe24754a88d9d85dde6753b')) AS v(sig, after) LOOP
    SELECT md5(p.prosrc) INTO v_md5 FROM pg_proc p WHERE p.oid = to_regprocedure(r.sig);
    IF v_md5 IS NOT NULL AND v_md5 IS DISTINCT FROM r.after THEN
      RAISE EXCEPTION 'REFUSING: % already exists with another body (live md5 %, expected %). Nothing applied.', r.sig, v_md5, r.after;
    END IF;
  END LOOP;
  PERFORM set_config('ada.m1351_mode', COALESCE((SELECT s.mode FROM public.checkin_part_settings s WHERE s.part = 'draw'), '(no row)'), true);
END $pre$;

-- ─── 1. A winner whose guardian is gone ─────────────────────────────────────
-- Is there a guardian who can see this teen's prize right now? The second half is testers mode: a guardian outside the testers list sees
-- nothing while the teen does. When the draw is off for both, nobody sees anything and that is not this case.
CREATE OR REPLACE FUNCTION private.draw_guardian_ready(p_child uuid, p_now timestamptz)
  RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO ''
AS $fn$
  SELECT g.id IS NOT NULL
         AND NOT (private.part_mode(g.id, 'draw') = 'off' AND private.part_mode(p_child, 'draw') <> 'off')
    FROM (SELECT private.draw_valid_guardian(p_child, p_now) AS id) AS g
$fn$;

-- one more last column: the return type changes, so drop and create
DROP FUNCTION public.get_my_prize(text);
DROP FUNCTION private.draw_my_prize(uuid,text,timestamptz);

-- role: 'winner' (adult, with the code), 'child' (no code), 'guardian' (with the code, only while valid). guardian_ready: for 'child' only.
CREATE OR REPLACE FUNCTION private.draw_my_prize(p_uid uuid, p_lang text, p_now timestamptz)
  RETURNS TABLE(week_id uuid, role text, prize text, partner_name text, award_on date, code text, expires_at timestamptz, state text, seen boolean, guardian_ready boolean)
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO ''
AS $fn$
  SELECT w.id, r.role,
         COALESCE(NULLIF(btrim(w.prize_i18n ->> COALESCE(p_lang, (SELECT p.preferred_language FROM public.profiles p WHERE p.id = p_uid))), ''), w.prize_i18n ->> 'English'),
         w.partner_name, w.award_on,
         CASE WHEN r.role IN ('winner','guardian') THEN d.code END,
         d.expires_at,
         CASE WHEN d.used_at IS NOT NULL THEN 'used' WHEN d.expires_at <= p_now THEN 'expired' ELSE 'active' END,
         CASE WHEN r.role = 'guardian' THEN d.guardian_seen_at ELSE d.seen_at END IS NOT NULL,
         CASE WHEN r.role = 'child' THEN private.draw_guardian_ready(d.user_id, p_now) END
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
  RETURNS TABLE(week_id uuid, role text, prize text, partner_name text, award_on date, code text, expires_at timestamptz, state text, seen boolean, guardian_ready boolean)
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO ''
AS $fn$ SELECT * FROM private.draw_my_prize(private.draw_caller(), p_lang, now()) $fn$;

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
          -- the code is waiting and no guardian of this winner can see it
          'guardian_missing', d.needs_guardian AND d.cancelled_at IS NULL AND d.used_at IS NULL AND d.expires_at > now()
                              AND NOT private.draw_guardian_ready(d.user_id, now()),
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

-- ─── 2. A link stays visible while the draw is off ──────────────────────────
-- kind: 'guardian' (mine), 'teen' (I guard): always. 'waiting', 'code', 'claimed' (an invite in progress): only while the draw is on for me.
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
  ) AS x(kind, link_id, other_name, code, expires_at, since)
  WHERE p_uid IS NOT NULL AND (x.kind IN ('guardian','teen') OR private.part_mode(p_uid, 'draw') <> 'off')
$fn$;

-- ─── 3. The lock on turning the draw on ─────────────────────────────────────
-- Read from the live catalog, by the pieces of code that matter and not by checksum, so a later rewrite that keeps them passes.
-- ENABLE ALWAYS: it also fires under session_replication_role = replica.
CREATE OR REPLACE FUNCTION private.draw_on_guard()
  RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path TO ''
AS $fn$
DECLARE
  v_missing text[] := ARRAY[]::text[];
  v_sig     text;
BEGIN
  IF NEW.part IS DISTINCT FROM 'draw' OR NEW.mode IS DISTINCT FROM 'on' THEN RETURN NEW; END IF;
  IF NOT EXISTS (SELECT 1 FROM public.schema_migrations_applied WHERE filename = '20261351_checkin_draw_gaps.sql') THEN
    v_missing := v_missing || 'the ledger row of 20261351_checkin_draw_gaps.sql'::text;
  END IF;
  IF to_regprocedure('private.draw_guardian_ready(uuid,timestamptz)') IS NULL THEN
    v_missing := v_missing || 'private.draw_guardian_ready'::text;
  END IF;
  IF (pg_get_function_result(to_regprocedure('public.get_my_prize(text)')) LIKE '%guardian_ready boolean%') IS DISTINCT FROM true THEN
    v_missing := v_missing || 'guardian_ready in the answer of public.get_my_prize'::text;
  END IF;
  -- comments are cut out first: a call that was only commented out does not count
  FOREACH v_sig IN ARRAY ARRAY['private.draw_my_prize(uuid,text,timestamptz)', 'public.admin_list_prize_weeks()'] LOOP
    IF (SELECT position('private.draw_guardian_ready(' IN regexp_replace(p.prosrc, '--[^\n]*', '', 'g')) > 0
          FROM pg_proc p WHERE p.oid = to_regprocedure(v_sig)) IS DISTINCT FROM true THEN
      v_missing := v_missing || ('the guardian check inside ' || v_sig);
    END IF;
  END LOOP;
  IF (SELECT position('x.kind IN (''guardian'',''teen'') OR' IN regexp_replace(p.prosrc, '--[^\n]*', '', 'g')) > 0
        FROM pg_proc p WHERE p.oid = to_regprocedure('private.guardian_mine(uuid,timestamptz)')) IS DISTINCT FROM true THEN
    v_missing := v_missing || 'links shown while the draw is off (private.guardian_mine)'::text;
  END IF;
  IF cardinality(v_missing) > 0 THEN
    RAISE EXCEPTION 'DRAW_ON_BLOCKED: the draw cannot be turned on, missing: %', array_to_string(v_missing, '; ');
  END IF;
  RETURN NEW;
END;
$fn$;

CREATE OR REPLACE TRIGGER checkin_draw_on_guard BEFORE INSERT OR UPDATE ON public.checkin_part_settings
  FOR EACH ROW EXECUTE FUNCTION private.draw_on_guard();
ALTER TABLE public.checkin_part_settings ENABLE ALWAYS TRIGGER checkin_draw_on_guard;

-- ─── 4. Push texts (German, French, Persian; the rest is 20261342's) ────────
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
        ('win_child','French','Tu as gagné !','Tu as gagné le tirage hebdomadaire. C''est ton responsable légal qui a le code du lot.'),
        ('win_child','Spanish','¡Has ganado!','Has ganado el sorteo semanal. Tu tutor tiene el código del premio.'),
        ('win_child','German','Gewonnen!','Du hast die wöchentliche Verlosung gewonnen. Den Gewinncode hat deine erziehungsberechtigte Person.'),
        ('win_child','Persian','برنده شدی!','تو برنده قرعه‌کشی هفتگی شدی. کد جایزه پیش ولی توست.'),
        ('win_guardian','English','A prize to collect','The teen you are guardian of won the weekly draw. Open ADA to see the prize code.'),
        ('win_guardian','Turkish','Teslim alınacak bir ödül var','Velisi olduğun genç haftalık çekilişi kazandı. Ödül kodunu görmek için ADA''yı aç.'),
        ('win_guardian','Arabic','جائزة بانتظار الاستلام','المراهق الذي أنت ولي أمره فاز في السحب الأسبوعي. افتح ADA لرؤية رمز الجائزة.'),
        ('win_guardian','Russian','Нужно получить приз','Подросток под вашей опекой выиграл еженедельный розыгрыш. Откройте ADA, чтобы увидеть код приза.'),
        ('win_guardian','Greek','Ένα δώρο προς παραλαβή','Ο έφηβος του οποίου είστε κηδεμόνας κέρδισε την κλήρωση. Ανοίξτε το ADA για τον κωδικό.'),
        ('win_guardian','French','Un lot à retirer','L''adolescent dont vous êtes le responsable légal a gagné le tirage. Ouvrez ADA pour voir le code.'),
        ('win_guardian','Spanish','Hay un premio que recoger','El adolescente del que eres tutor ha ganado el sorteo. Abre ADA para ver el código.'),
        ('win_guardian','German','Ein Gewinn zum Abholen','Das mit dir verknüpfte Konto hat gewonnen. Öffne ADA, um den Gewinncode zu sehen.'),
        ('win_guardian','Persian','جایزه‌ای برای دریافت','نوجوانی که ولی او هستید برنده قرعه‌کشی شد. برای دیدن کد جایزه ADA را باز کنید.'),
        ('guardian_request','English','Guardian request','Someone wants to be your guardian. Open ADA to say yes or no.'),
        ('guardian_request','Turkish','Veli isteği','Biri velin olmak istiyor. Evet ya da hayır demek için ADA''yı aç.'),
        ('guardian_request','Arabic','طلب ولاية','شخص ما يريد أن يكون ولي أمرك. افتح ADA للموافقة أو الرفض.'),
        ('guardian_request','Russian','Запрос опекуна','Кто-то хочет стать твоим опекуном. Открой ADA, чтобы ответить.'),
        ('guardian_request','Greek','Αίτημα κηδεμόνα','Κάποιος θέλει να γίνει κηδεμόνας σου. Άνοιξε το ADA για να απαντήσεις.'),
        ('guardian_request','French','Demande de responsable légal','Quelqu''un veut être ton responsable légal. Ouvre ADA pour dire oui ou non.'),
        ('guardian_request','Spanish','Solicitud de tutor','Alguien quiere ser tu tutor. Abre ADA para decir sí o no.'),
        ('guardian_request','German','Anfrage: Erziehungsberechtigung','Jemand möchte als erziehungsberechtigt mit dir verknüpft werden. Öffne ADA und sag Ja oder Nein.'),
        ('guardian_request','Persian','درخواست ولی','یک نفر می‌خواهد ولی تو باشد. برای پاسخ، ADA را باز کن.'),
        ('guardian_ended','English','Guardian link ended','Your guardian link has ended.'),
        ('guardian_ended','Turkish','Veli bağlantısı bitti','Veli bağlantın sona erdi.'),
        ('guardian_ended','Arabic','انتهى ربط الولاية','انتهى الارتباط بين ولي الأمر والمراهق.'),
        ('guardian_ended','Russian','Привязка опекуна отменена','Привязка «подросток — опекун» отменена.'),
        ('guardian_ended','Greek','Η σύνδεση κηδεμόνα έληξε','Η σύνδεση κηδεμόνα έχει λήξει.'),
        ('guardian_ended','French','Lien avec le responsable légal terminé','Le lien avec le responsable légal a pris fin.'),
        ('guardian_ended','Spanish','Vínculo de tutor finalizado','Tu vínculo de tutor ha terminado.'),
        ('guardian_ended','German','Verknüpfung beendet','Deine Verknüpfung (Erziehungsberechtigte) wurde beendet.'),
        ('guardian_ended','Persian','پیوند ولی پایان یافت','پیوند ولی شما پایان یافت.')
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

-- ─── Grants: as before, and nothing for the two new functions ───────────────
DO $grants$
DECLARE
  r record;
BEGIN
  FOR r IN SELECT * FROM (VALUES
      ('private.draw_guardian_ready(uuid,timestamptz)', ''),
      ('private.draw_on_guard()', ''),
      ('public.draw_notify(uuid,text,text)', ''),
      ('private.draw_my_prize(uuid,text,timestamptz)', ''),
      ('private.guardian_mine(uuid,timestamptz)', ''),
      ('public.get_my_prize(text)', 'authenticated'),
      ('public.admin_list_prize_weeks()', 'authenticated')) AS v(sig, grantees) LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC, anon, authenticated, service_role', r.sig);
    IF r.grantees <> '' THEN EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO %s', r.sig, r.grantees); END IF;
  END LOOP;
END $grants$;

-- verification:begin
DO $chk$
DECLARE
  r     record;
  v_got text;
BEGIN
  FOR r IN SELECT * FROM (VALUES
      ('private.draw_guardian_ready(uuid,timestamptz)', ''),
      ('private.draw_on_guard()', ''),
      ('public.draw_notify(uuid,text,text)', ''),
      ('private.draw_my_prize(uuid,text,timestamptz)', ''),
      ('private.guardian_mine(uuid,timestamptz)', ''),
      ('public.get_my_prize(text)', 'authenticated'),
      ('public.admin_list_prize_weeks()', 'authenticated')) AS v(sig, grantees) LOOP
    IF to_regprocedure(r.sig) IS NULL THEN RAISE EXCEPTION '1351: % is missing', r.sig; END IF;
    SELECT COALESCE(string_agg(DISTINCT CASE WHEN a.grantee = 0 THEN 'PUBLIC' ELSE g.rolname::text END, ', ' ORDER BY CASE WHEN a.grantee = 0 THEN 'PUBLIC' ELSE g.rolname::text END), '')
      INTO v_got
      FROM pg_proc p CROSS JOIN LATERAL aclexplode(COALESCE(p.proacl, acldefault('f', p.proowner))) a LEFT JOIN pg_roles g ON g.oid = a.grantee
     WHERE p.oid = to_regprocedure(r.sig) AND a.privilege_type = 'EXECUTE' AND a.grantee <> p.proowner;
    IF v_got IS DISTINCT FROM r.grantees THEN
      RAISE EXCEPTION '1351: EXECUTE on % is "%", expected "%"', r.sig, v_got, r.grantees;
    END IF;
    IF (SELECT p.prosecdef AND p.proconfig IS NOT NULL FROM pg_proc p WHERE p.oid = to_regprocedure(r.sig)) IS DISTINCT FROM true THEN
      RAISE EXCEPTION '1351: % is not SECURITY DEFINER with a pinned search_path', r.sig;
    END IF;
  END LOOP;

  FOR r IN SELECT * FROM (VALUES
      ('public.draw_notify(uuid,text,text)', 'a84c65e0fc73084d1f14b73a5d23b2b8'),
      ('private.draw_my_prize(uuid,text,timestamptz)', '5f1e5557f033f059c4ba7f73df71a2d3'),
      ('public.get_my_prize(text)', '7f1a35e4a3dc04b47f9c7f5a985068db'),
      ('public.admin_list_prize_weeks()', '37da7c87cd20f2fb60161c3202ccf3c3'),
      ('private.guardian_mine(uuid,timestamptz)', 'ab01f9c772e089381e780883e648f56b'),
      ('private.draw_guardian_ready(uuid,timestamptz)', 'c813e07eef40bca115ded5004ef1a212'),
      ('private.draw_on_guard()', '1c03f49dbfe24754a88d9d85dde6753b')) AS v(sig, after) LOOP
    IF (SELECT md5(p.prosrc) FROM pg_proc p WHERE p.oid = to_regprocedure(r.sig)) IS DISTINCT FROM r.after THEN
      RAISE EXCEPTION '1351: % is not the body of this file', r.sig;
    END IF;
  END LOOP;
  FOR r IN SELECT * FROM (VALUES
      ('public.draw_notify(uuid,text,text)'),
      ('private.draw_my_prize(uuid,text,timestamptz)'),
      ('public.get_my_prize(text)'),
      ('public.admin_list_prize_weeks()'),
      ('private.guardian_mine(uuid,timestamptz)')) AS v(sig) LOOP
    IF (SELECT p.proowner::regrole::text || ' ' || COALESCE(p.proacl::text, 'default') FROM pg_proc p WHERE p.oid = to_regprocedure(r.sig)) IS DISTINCT FROM current_setting('ada.m1351_' || md5(r.sig), true) THEN
      RAISE EXCEPTION '1351: the owner or the grants of % changed', r.sig;
    END IF;
  END LOOP;

  IF (pg_get_function_result(to_regprocedure('public.get_my_prize(text)')) LIKE '%, seen boolean, guardian_ready boolean)') IS DISTINCT FROM true THEN
    RAISE EXCEPTION '1351: get_my_prize does not end with guardian_ready';
  END IF;
  IF (SELECT t.tgenabled FROM pg_trigger t WHERE t.tgrelid = to_regclass('public.checkin_part_settings') AND t.tgname = 'checkin_draw_on_guard'
        AND t.tgfoid = to_regprocedure('private.draw_on_guard()')) IS DISTINCT FROM 'A' THEN
    RAISE EXCEPTION '1351: the trigger checkin_draw_on_guard is not there or not ENABLE ALWAYS';
  END IF;
  IF COALESCE((SELECT s.mode FROM public.checkin_part_settings s WHERE s.part = 'draw'), '(no row)') IS DISTINCT FROM current_setting('ada.m1351_mode', true) THEN
    RAISE EXCEPTION '1351: the draw switch changed';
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
VALUES ('20261351_checkin_draw_gaps.sql', '0fe9b6e3894f2d077221e14dad3fb18a1bf4d62390bd05b151268f835a1eee5e')
ON CONFLICT (filename) DO UPDATE
  SET checksum = excluded.checksum, applied_at = now(), applied_by = current_user;
-- ─── ledger:stamp:end ────────────────────────────────────────────────
COMMIT;

RESET ROLE;

NOTIFY pgrst, 'reload schema';
