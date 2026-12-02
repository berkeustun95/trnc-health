-- ═══════════════════════════════════════════════════════════════════════════
-- 20261253 — daily-health: the "Data jobs" push names the eatery PARTNER (PR 1, migration half)
-- ═══════════════════════════════════════════════════════════════════════════
--
-- WHAT IT DOES, IN PLAIN ENGLISH
-- Today the admin push says "daily-health: failed · ADA: Eatery: menu check overdue" and you must open the logs to learn WHICH
-- partner. After this file (and the check scripts that send the partner, PR 2) it can say "daily-health: failed · ADA: Eatery:
-- Bidda Badadez menu 32 days old". RED / GREEN IS NOT TOUCHED: a job is still failed exactly when its run row says failed. Until a
-- check script sends a partner nothing changes in any push: an item without a partner prints its generic label exactly as before.
--
--   data_job_check_spec()                the closed vocabulary gets one more flag per code, "item" (true on exactly six eatery codes:
--                                        eatery_menu_old, eatery_site_down, eatery_site_read, eatery_id_gone, eatery_no_id,
--                                        eatery_no_reader) and "at": true on eatery_menu_old. Same generated literal between the
--                                        markers health-codes:begin / health-codes:end; scripts/check-health-codes-sql.mjs (pre-push)
--                                        keeps it equal to scripts/lib/health-verdict.mjs.
--   data_job_checks_valid(jsonb)         the 20261250 body plus one optional key, item: a slug of 1..64 characters from a-z, 0-9 and
--                                        "-", allowed only on a code whose spec says item. Anything else is false; it still never raises.
--   data_job_check_labels.label_item     new nullable text column: the NAMED wording ("Eatery: {item} menu {days} days old"), set on
--                                        the same six codes, 1..40 characters, no line break, must contain {item}. The generic
--                                        `label` column is unchanged and stays the fallback.
--   data_job_checks_text(jsonb, now, max) the 20261250 body, plus: when an item carries a slug AND its code has a named label, the
--                                        partner's display name is read with exactly "SELECT name FROM eatery_partners WHERE slug =
--                                        item AND is_active". No row, or an inactive partner, prints the generic label. The name goes
--                                        through data_job_item_name() (below). {days} = whole UTC days from
--                                        the item's `at` date to the UTC date of p_now; a named label that needs {days} but has no
--                                        valid, non-future `at` falls back to the generic label. Grouping, de-duplication, the length
--                                        cut and "any error gives NULL" are unchanged.
--   data_job_item_name(text)             NEW. The name sanitizer, because the same text is copied into a PUBLIC GitHub issue and a
--                                        partner name is typed by a partner. First 200 characters only; letters and digits of every
--                                        script (Turkish, accents, combining marks, emoji) are kept, plus space & ' , - ; every other
--                                        ASCII character (@ # : / . [ ] ( ) ! ` * _ ~ < > | \ { } ^ = ; $ % " + ?, controls) becomes a
--                                        space, so no @mention, #123 / GH-123 issue link (a "-" before a digit becomes a space), URL,
--                                        www. link, e-mail, markdown or HTML survives; invisible and direction-changing characters
--                                        (zero-width, bidi, line / paragraph separators, no-break and other odd spaces, variation
--                                        selectors, fullwidth lookalikes, private use, tag characters) become spaces too. Runs of
--                                        spaces collapse to one, both ends are trimmed, nothing left gives NULL (the generic label),
--                                        more than 30 characters keeps 29, trailing spaces removed, then the ellipsis. Integer
--                                        code-point comparisons only (no locale-dependent classes). Its twin is cleanItemName() in
--                                        scripts/lib/health-item-name.mjs; scripts/test-health-item-name-parity.mjs keeps them equal.
--   data_jobs_watchdog(timestamptz)      the 20261250 body VERBATIM with one edit: the signature that decides the "changed" line is
--                                        now code:kind, or code:kind:item when the item carries a partner (sorted, same collation). A
--                                        different partner on the same code is a different finding. Known and accepted cost: one
--                                        extra "changed" push on the first day after the checks start sending partners.
--
-- WHEN A PARTNER IS NAMED (the visibility guard)
--   The database cannot know which app code the live production OTA carries, so it does not try. The `item` in the checks payload is
--   the visibility signal: the daily-health script sends it only for a partner it has proven visible in production (that is the
--   script's job, not this file's). The database then re-checks the one thing it can see, is_active, at render time. It cannot see
--   the app's gates. An active partner whose app gate is not yet live therefore prints the generic label, because the payload has no item.
--
-- WHO CAN READ / WRITE WHAT (no new policy, no new grant)
--   data_job_check_labels: RLS ON, ZERO policies, every privilege revoked from PUBLIC, anon, authenticated AND service_role: only the
--     owner and functions that run as the owner touch it, exactly as before; the new column inherits that. It holds fixed words.
--   data_job_check_spec(), data_job_checks_valid(): EXECUTE for service_role only (a table CHECK needs it), as before.
--   data_job_item_name(): NEW, EXECUTE for the OWNER ONLY (every other role and PUBLIC revoked), INVOKER, search_path public, touches
--     no table: it is a pure text function. Nothing in the app or any client role can call it; only data_job_checks_text() does.
--   data_job_checks_text(): EXECUTE for the OWNER ONLY, as before. It is INVOKER; the watchdog (SECURITY DEFINER, owner) calls it, so
--     the partner read below runs as the owner. It reads ONE column (a partner's display name) of an ACTIVE partner only, which anon
--     can already read in the app; an inactive partner's name is never read into the text. It writes nothing.
--   record_data_job_run(), data_jobs_watchdog(): unchanged posture (service_role only / owner only). No new notification writer.
--   Customers, providers and guests are never notified; only profiles.role = 'admin' get the push, as before.
--
-- Public logs: this file and its preview print no user totals, ids, secrets or server addresses; a partner display name is public
-- content and appears only in the fixture preview.
-- Apply: supabase-migrate. ADD COLUMN, so it ends with NOTIFY pgrst after COMMIT.
-- ═══════════════════════════════════════════════════════════════════════════

SET ROLE postgres;

BEGIN;

SET LOCAL lock_timeout = '5s';

-- ─── 0. Pre-flight ──────────────────────────────────────────────────────────
DO $$
BEGIN
  IF to_regclass('public.data_job_check_labels') IS NULL OR to_regprocedure('public.data_job_checks_text(jsonb,timestamptz,integer)') IS NULL
     OR to_regprocedure('public.data_jobs_watchdog(timestamptz)') IS NULL OR to_regprocedure('public.data_job_checks_valid(jsonb)') IS NULL THEN
    RAISE EXCEPTION 'REFUSING: 20261250 (daily-health checks) is not applied. Nothing applied.';
  END IF;
  IF to_regclass('public.eatery_partners') IS NULL
     OR (SELECT count(*) FROM pg_attribute a WHERE a.attrelid = to_regclass('public.eatery_partners') AND a.attname IN ('slug', 'name', 'is_active') AND NOT a.attisdropped) <> 3 THEN
    RAISE EXCEPTION 'REFUSING: public.eatery_partners (slug, name, is_active) is missing. Nothing applied.';
  END IF;
END $$;

-- ─── 1. The closed vocabulary (generated from scripts/lib/health-verdict.mjs) ─
CREATE OR REPLACE FUNCTION public.data_job_check_spec()
 RETURNS jsonb
 LANGUAGE sql
 IMMUTABLE
 SET search_path TO 'public'
AS $function$
  SELECT
  -- health-codes:begin
  '{"checks": ["hotels","novest_health","novest_photos","novest_text","duty_push","duty_send_once","notify","cars_health","cars_photo_meta","duyurular_health","duyurular_staleness","eatery_menu","eatery_partner_ids","feeds_freshness","watchdog","setup"],
   "codes": {
    "hotels_list_old": {"kinds":["ada"],"n":false,"at":false,"old":false,"item":false},
    "novest_sync_stale": {"kinds":["ada"],"n":false,"at":false,"old":false,"item":false},
    "novest_photos_missing": {"kinds":["ada"],"n":false,"at":false,"old":false,"item":false},
    "novest_photo_policy": {"kinds":["ada"],"n":false,"at":false,"old":false,"item":false},
    "novest_contact_text": {"kinds":["ada"],"n":false,"at":false,"old":false,"item":false},
    "duty_push_stale": {"kinds":["ada"],"n":false,"at":false,"old":false,"item":false},
    "duty_send_once": {"kinds":["ada"],"n":false,"at":false,"old":true,"item":false},
    "notify_below": {"kinds":["ada"],"n":false,"at":false,"old":true,"item":false},
    "cars_queue_old": {"kinds":["ada"],"n":false,"at":false,"old":false,"item":false},
    "cars_expiry_cron": {"kinds":["ada"],"n":false,"at":false,"old":false,"item":false},
    "cars_cleanup_late": {"kinds":["ada"],"n":false,"at":false,"old":false,"item":false},
    "cars_photo_meta": {"kinds":["ada"],"n":false,"at":false,"old":false,"item":false},
    "duyurular_fetch_gap": {"kinds":["ada"],"n":false,"at":false,"old":false,"item":false},
    "duyurular_many_down": {"kinds":["outside","ada"],"n":true,"at":false,"old":false,"item":false},
    "duyurular_cert": {"kinds":["outside"],"n":false,"at":false,"old":false,"item":false},
    "duyurular_no_new": {"kinds":["ada"],"n":false,"at":true,"old":false,"item":false},
    "duyurular_no_new_fetch_ok": {"kinds":["ada"],"n":false,"at":true,"old":false,"item":false},
    "duyurular_banner": {"kinds":["ada"],"n":false,"at":false,"old":false,"item":false},
    "duyurular_fetch_red": {"kinds":["ada"],"n":false,"at":false,"old":false,"item":false},
    "duyurular_fetch_red_streak": {"kinds":["ada"],"n":false,"at":false,"old":true,"item":false},
    "duyurular_runs_unreadable": {"kinds":["outside","ada"],"n":false,"at":false,"old":false,"item":false},
    "duy_visible_low": {"kinds":["ada"],"n":false,"at":false,"old":false,"item":false},
    "duy_newest_old": {"kinds":["ada"],"n":false,"at":false,"old":false,"item":false},
    "duy_anon_mismatch": {"kinds":["ada"],"n":false,"at":false,"old":false,"item":false},
    "eatery_menu_old": {"kinds":["ada"],"n":false,"at":true,"old":false,"item":true},
    "eatery_site_down": {"kinds":["outside"],"n":false,"at":false,"old":false,"item":true},
    "eatery_site_read": {"kinds":["ada"],"n":false,"at":false,"old":false,"item":true},
    "eatery_id_gone": {"kinds":["ada"],"n":false,"at":false,"old":false,"item":true},
    "eatery_no_id": {"kinds":["ada"],"n":false,"at":false,"old":false,"item":true},
    "eatery_no_reader": {"kinds":["ada"],"n":false,"at":false,"old":false,"item":true},
    "eatery_db_read": {"kinds":["ada"],"n":false,"at":false,"old":false,"item":false},
    "feed_stale_gise": {"kinds":["ada"],"n":false,"at":false,"old":false,"item":false},
    "feed_stale_duyurular": {"kinds":["ada"],"n":false,"at":false,"old":false,"item":false},
    "feed_stale_novest": {"kinds":["ada"],"n":false,"at":false,"old":false,"item":false},
    "feed_stale_daily_health": {"kinds":["ada"],"n":false,"at":false,"old":false,"item":false},
    "feed_unreadable": {"kinds":["outside","ada"],"n":false,"at":false,"old":false,"item":false},
    "watchdog_late": {"kinds":["ada"],"n":false,"at":false,"old":false,"item":false},
    "health_setup_failed": {"kinds":["ada"],"n":false,"at":false,"old":false,"item":false},
    "unlisted_check": {"kinds":["ada"],"n":false,"at":false,"old":false,"item":false},
    "hotels_could_not_run": {"kinds":["ada"],"n":false,"at":false,"old":false,"item":false},
    "novest_health_could_not_run": {"kinds":["ada"],"n":false,"at":false,"old":false,"item":false},
    "novest_photos_could_not_run": {"kinds":["ada"],"n":false,"at":false,"old":false,"item":false},
    "novest_text_could_not_run": {"kinds":["ada"],"n":false,"at":false,"old":false,"item":false},
    "duty_push_could_not_run": {"kinds":["ada"],"n":false,"at":false,"old":false,"item":false},
    "duty_send_once_could_not_run": {"kinds":["ada"],"n":false,"at":false,"old":false,"item":false},
    "notify_could_not_run": {"kinds":["ada"],"n":false,"at":false,"old":false,"item":false},
    "cars_health_could_not_run": {"kinds":["ada"],"n":false,"at":false,"old":false,"item":false},
    "cars_photo_meta_could_not_run": {"kinds":["ada"],"n":false,"at":false,"old":false,"item":false},
    "duyurular_health_could_not_run": {"kinds":["ada"],"n":false,"at":false,"old":false,"item":false},
    "duyurular_staleness_could_not_run": {"kinds":["ada"],"n":false,"at":false,"old":false,"item":false},
    "eatery_menu_could_not_run": {"kinds":["ada"],"n":false,"at":false,"old":false,"item":false},
    "eatery_partner_ids_could_not_run": {"kinds":["ada"],"n":false,"at":false,"old":false,"item":false},
    "feeds_freshness_could_not_run": {"kinds":["ada"],"n":false,"at":false,"old":false,"item":false},
    "watchdog_could_not_run": {"kinds":["ada"],"n":false,"at":false,"old":false,"item":false}
   }}'::jsonb
  -- health-codes:end
$function$;

-- ─── 2. The validator: the 20261250 body plus the optional item key ─────────
CREATE OR REPLACE FUNCTION public.data_job_checks_valid(p jsonb)
 RETURNS boolean
 LANGUAGE plpgsql
 IMMUTABLE
 SET search_path TO 'public'
AS $function$
DECLARE
  v_spec jsonb := public.data_job_check_spec();
  e      jsonb;
  v_c    jsonb;
  v_k    text;
  v_s    text;
  v_y    int;
  v_m    int;
  v_d    int;
  v_max  int;
  v_num  numeric;
BEGIN
  IF p IS NULL OR jsonb_typeof(p) IS DISTINCT FROM 'array' THEN RETURN false; END IF;
  IF jsonb_array_length(p) < 1 OR jsonb_array_length(p) > 50 THEN RETURN false; END IF;
  FOR e IN SELECT x FROM jsonb_array_elements(p) x LOOP
    IF jsonb_typeof(e) IS DISTINCT FROM 'object' THEN RETURN false; END IF;
    IF EXISTS (SELECT 1 FROM jsonb_object_keys(e) k
                WHERE k NOT IN ('check', 'code', 'kind', 'n', 'at', 'since', 'old_from', 'clears_on', 'item')) THEN RETURN false; END IF;
    -- check: required, a known key (or 'setup')
    IF NOT jsonb_exists(e, 'check') OR jsonb_typeof(e->'check') IS DISTINCT FROM 'string'
       OR NOT jsonb_exists(v_spec->'checks', e->>'check') THEN RETURN false; END IF;
    -- code: a known code; kind: one that code allows
    IF jsonb_typeof(e->'code') IS DISTINCT FROM 'string' THEN RETURN false; END IF;
    v_c := v_spec->'codes'->(e->>'code');
    IF v_c IS NULL OR jsonb_typeof(v_c) IS DISTINCT FROM 'object' THEN RETURN false; END IF;
    IF jsonb_typeof(e->'kind') IS DISTINCT FROM 'string' OR NOT jsonb_exists(v_c->'kinds', e->>'kind') THEN RETURN false; END IF;
    -- n: an integer 1..999, only on codes that carry one (and then required)
    IF (v_c->>'n')::boolean THEN
      IF jsonb_typeof(e->'n') IS DISTINCT FROM 'number' THEN RETURN false; END IF;
      v_num := (e->>'n')::numeric;
      IF v_num <> trunc(v_num) OR v_num < 1 OR v_num > 999 THEN RETURN false; END IF;
    ELSIF jsonb_exists(e, 'n') THEN RETURN false;
    END IF;
    -- at: optional, only where the label has {at}
    IF NOT (v_c->>'at')::boolean AND jsonb_exists(e, 'at') THEN RETURN false; END IF;
    -- item: a partner slug, optional, only on codes whose spec says item (20261253)
    IF jsonb_exists(e, 'item') THEN
      IF NOT coalesce((v_c->>'item')::boolean, false) OR jsonb_typeof(e->'item') IS DISTINCT FROM 'string'
         OR (e->>'item') !~ '^[a-z0-9-]{1,64}$' THEN RETURN false; END IF;
    END IF;
    -- since: required for outside, forbidden otherwise
    IF e->>'kind' = 'outside' THEN
      IF NOT jsonb_exists(e, 'since') THEN RETURN false; END IF;
    ELSIF jsonb_exists(e, 'since') THEN RETURN false;
    END IF;
    -- old_from + clears_on: only where allowed, both or neither
    IF (v_c->>'old')::boolean THEN
      IF jsonb_exists(e, 'old_from') IS DISTINCT FROM jsonb_exists(e, 'clears_on') THEN RETURN false; END IF;
    ELSIF jsonb_exists(e, 'old_from') OR jsonb_exists(e, 'clears_on') THEN RETURN false;
    END IF;
    -- every date key present: a string YYYY-MM-DD that is a real calendar date (regex + arithmetic, no cast, so no DateStyle)
    FOREACH v_k IN ARRAY ARRAY['at', 'since', 'old_from', 'clears_on'] LOOP
      IF jsonb_exists(e, v_k) THEN
        IF jsonb_typeof(e->v_k) IS DISTINCT FROM 'string' THEN RETURN false; END IF;
        v_s := e->>v_k;
        IF v_k = 'clears_on' AND v_s = 'by_hand' THEN CONTINUE; END IF;
        IF v_s !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$' THEN RETURN false; END IF;
        v_y := substr(v_s, 1, 4)::int;
        v_m := substr(v_s, 6, 2)::int;
        v_d := substr(v_s, 9, 2)::int;
        IF v_y < 1 OR v_m < 1 OR v_m > 12 OR v_d < 1 THEN RETURN false; END IF;
        v_max := CASE v_m WHEN 2 THEN 28 + (CASE WHEN (v_y % 4 = 0 AND v_y % 100 <> 0) OR v_y % 400 = 0 THEN 1 ELSE 0 END)
                          WHEN 4 THEN 30 WHEN 6 THEN 30 WHEN 9 THEN 30 WHEN 11 THEN 30 ELSE 31 END;
        IF v_d > v_max THEN RETURN false; END IF;
      END IF;
    END LOOP;
  END LOOP;
  RETURN true;
EXCEPTION WHEN OTHERS THEN
  RETURN false;
END;
$function$;

REVOKE ALL ON FUNCTION public.data_job_check_spec() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.data_job_checks_valid(jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.data_job_check_spec() TO service_role;
GRANT EXECUTE ON FUNCTION public.data_job_checks_valid(jsonb) TO service_role;

-- ─── 3. The named wording ───────────────────────────────────────────────────
ALTER TABLE public.data_job_check_labels ADD COLUMN IF NOT EXISTS label_item text;
ALTER TABLE public.data_job_check_labels DROP CONSTRAINT IF EXISTS data_job_check_labels_label_item_check;
ALTER TABLE public.data_job_check_labels ADD CONSTRAINT data_job_check_labels_label_item_check
  CHECK (label_item IS NULL OR (char_length(label_item) BETWEEN 1 AND 40 AND label_item !~ '[\r\n]' AND position('{item}' IN label_item) > 0));
COMMENT ON COLUMN public.data_job_check_labels.label_item IS
  'The NAMED wording of a code that carries a partner slug ({item} = the partner display name, {days} = days since the item''s at date). NULL = the code is never named. Verbatim from scripts/lib/health-verdict.mjs labelItem. 20261253.';

UPDATE public.data_job_check_labels l SET label_item = v.label_item
  FROM (VALUES
    ('eatery_menu_old', 'Eatery: {item} menu {days} days old'),
    ('eatery_site_down', 'Eatery: {item} site unreadable'),
    ('eatery_site_read', 'Eatery: {item} site read broken'),
    ('eatery_id_gone', 'Eatery: {item} cart id gone'),
    ('eatery_no_id', 'Eatery: {item} item has no id'),
    ('eatery_no_reader', 'Eatery: {item} has no site reader')
  ) AS v(code, label_item)
 WHERE l.code = v.code;

-- ─── 3b. The name sanitizer (the SQL twin of scripts/lib/health-item-name.mjs cleanItemName) ──
-- Input = a partner's raw display name; output = text that is safe to print in a push that daily-health ALSO copies into a public
-- GitHub issue: no mentions, issue refs, links, markdown, HTML, no invisible or bidi characters. Integer code-point comparisons only
-- (no [[:alpha:]] / \p{L}: those depend on the database's LC_CTYPE). NULL, or nothing left after cleaning, gives NULL (= generic label).
CREATE OR REPLACE FUNCTION public.data_job_item_name(p_raw text)
 RETURNS text
 LANGUAGE plpgsql
 IMMUTABLE
 SET search_path TO 'public'
AS $function$
DECLARE
  v_in   text;
  v_n    int;
  v_i    int;
  v_c    int;
  v_nx   int;
  v_ch   text;
  v_sp   boolean;
  v_out  text := '';
  v_last boolean := true;
BEGIN
  IF p_raw IS NULL THEN RETURN NULL; END IF;
  v_in := left(p_raw, 200);
  v_n := char_length(v_in);
  FOR v_i IN 1 .. v_n LOOP
    v_ch := substr(v_in, v_i, 1);
    v_c := ascii(v_ch);
    IF v_c < 128 THEN
      IF (v_c BETWEEN 65 AND 90) OR (v_c BETWEEN 97 AND 122) OR (v_c BETWEEN 48 AND 57) OR v_c IN (32, 38, 39, 44) THEN
        v_sp := false;
      ELSIF v_c = 45 THEN
        v_nx := CASE WHEN v_i < v_n THEN ascii(substr(v_in, v_i + 1, 1)) ELSE 0 END;
        v_sp := (v_nx BETWEEN 48 AND 57);
      ELSE
        v_sp := true;
      END IF;
      IF v_c = 32 THEN v_sp := true; END IF;
    ELSE
      v_sp := (v_c BETWEEN 128 AND 160) OR v_c IN (173, 847, 1564, 12288, 12644, 65279)
           OR (v_c BETWEEN 4447 AND 4448) OR (v_c BETWEEN 6068 AND 6069) OR (v_c BETWEEN 6155 AND 6159)
           OR (v_c BETWEEN 8192 AND 8207) OR (v_c BETWEEN 8232 AND 8239) OR (v_c BETWEEN 8287 AND 8303)
           OR (v_c BETWEEN 65024 AND 65039) OR (v_c BETWEEN 65104 AND 65135) OR (v_c BETWEEN 65280 AND 65535)
           OR (v_c BETWEEN 57344 AND 63743) OR (v_c BETWEEN 119155 AND 119162)
           OR (v_c BETWEEN 917504 AND 921599) OR (v_c BETWEEN 983040 AND 1114111);
    END IF;
    IF v_sp THEN
      IF NOT v_last THEN v_out := v_out || ' '; v_last := true; END IF;
    ELSE
      v_out := v_out || v_ch;
      v_last := false;
    END IF;
  END LOOP;
  v_out := rtrim(v_out, ' ');
  IF v_out = '' THEN RETURN NULL; END IF;
  IF char_length(v_out) > 30 THEN
    v_out := rtrim(left(v_out, 29), ' ') || '…';
  END IF;
  RETURN v_out;
EXCEPTION WHEN OTHERS THEN
  RETURN NULL;
END;
$function$;

REVOKE ALL ON FUNCTION public.data_job_item_name(text) FROM PUBLIC, anon, authenticated, service_role;

-- ─── 4. The renderer: the 20261250 body plus the named label ────────────────
CREATE OR REPLACE FUNCTION public.data_job_checks_text(p_checks jsonb, p_now timestamptz, p_max int DEFAULT NULL)
 RETURNS text
 LANGUAGE plpgsql
 STABLE
 SET search_path TO 'public'
AS $function$
DECLARE
  g        int;
  it       jsonb;
  v_label  text;
  v_li     text;
  v_name   text;
  v_days   int;
  v_t      text;
  v_s      text;
  v_d      int;
  v_today  date;
  v_seen   text[];
  v_pieces text[] := ARRAY[]::text[];
  v_total  int;
  v_full   text;
  v_cand   text;
  k        int;
BEGIN
  IF p_checks IS NULL OR jsonb_typeof(p_checks) IS DISTINCT FROM 'array' OR jsonb_array_length(p_checks) = 0 THEN
    RETURN NULL;
  END IF;
  v_today := (p_now AT TIME ZONE 'UTC')::date;
  FOR g IN 0 .. 1 LOOP
    v_seen := ARRAY[]::text[];
    FOR it IN SELECT a.x FROM jsonb_array_elements(p_checks) WITH ORDINALITY AS a(x, o)
               WHERE jsonb_typeof(a.x) = 'object' AND ((a.x->>'kind' = 'outside') = (g = 0)) ORDER BY a.o LOOP
      v_label := coalesce((SELECT l.label FROM public.data_job_check_labels l WHERE l.code = it->>'code'), 'Unlisted check');
      -- a named partner (20261253): only when the item carries a slug, the code has a named label and the partner is ACTIVE
      v_name := NULL;
      IF jsonb_typeof(it->'item') = 'string' THEN
        SELECT l.label_item INTO v_li FROM public.data_job_check_labels l WHERE l.code = it->>'code';
        IF v_li IS NOT NULL THEN
          SELECT p.name INTO v_name FROM public.eatery_partners p WHERE p.slug = it->>'item' AND p.is_active;
          v_name := public.data_job_item_name(v_name);
          IF v_name IS NOT NULL AND position('{days}' IN v_li) > 0 THEN
            v_days := NULL;
            IF jsonb_typeof(it->'at') = 'string' AND (it->>'at') ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$' THEN
              BEGIN
                v_days := v_today - make_date(substr(it->>'at', 1, 4)::int, substr(it->>'at', 6, 2)::int, substr(it->>'at', 9, 2)::int);
              EXCEPTION WHEN OTHERS THEN
                v_days := NULL;
              END;
            END IF;
            IF v_days IS NULL OR v_days < 0 THEN
              v_name := NULL;
            ELSE
              v_li := replace(v_li, '{days}', v_days::text);
            END IF;
          END IF;
          IF v_name IS NOT NULL THEN v_label := v_li; END IF;
        END IF;
      END IF;
      IF jsonb_typeof(it->'at') = 'string' THEN
        v_s := it->>'at';
        v_label := replace(v_label, '{at}', substr(v_s, 9, 2) || '.' || substr(v_s, 6, 2));
      ELSE
        v_label := replace(v_label, ' since {at}', '');
      END IF;
      v_label := replace(v_label, '{n}', coalesce(it->>'n', ''));
      IF v_name IS NOT NULL THEN v_label := replace(v_label, '{item}', v_name); END IF;
      IF g = 0 THEN
        v_s := it->>'since';
        v_d := v_today - make_date(substr(v_s, 1, 4)::int, substr(v_s, 6, 2)::int, substr(v_s, 9, 2)::int);
        IF v_d >= 3 THEN
          v_t := v_label || ', ' || v_d || ' days, needs action';
        ELSE
          v_t := v_label || ', since ' || substr(v_s, 9, 2) || '.' || substr(v_s, 6, 2);
        END IF;
      ELSIF jsonb_exists(it, 'old_from') THEN
        v_t := v_label || ', old event ' || substr(it->>'old_from', 9, 2) || '.' || substr(it->>'old_from', 6, 2) || ', '
               || CASE WHEN it->>'clears_on' = 'by_hand' THEN 'clears by hand'
                       ELSE 'clears ' || substr(it->>'clears_on', 9, 2) || '.' || substr(it->>'clears_on', 6, 2) END;
      ELSE
        v_t := v_label;
      END IF;
      IF v_t = ANY (v_seen) THEN CONTINUE; END IF;
      v_pieces := v_pieces || (CASE WHEN cardinality(v_seen) = 0 THEN CASE WHEN g = 0 THEN 'outside: ' ELSE 'ADA: ' END ELSE '' END || v_t);
      v_seen := v_seen || v_t;
    END LOOP;
  END LOOP;
  v_total := cardinality(v_pieces);
  IF v_total = 0 THEN RETURN NULL; END IF;
  v_full := array_to_string(v_pieces, ' · ');
  IF p_max IS NULL OR char_length(v_full) <= p_max THEN RETURN v_full; END IF;
  FOR k IN REVERSE v_total - 1 .. 0 LOOP
    v_cand := CASE WHEN k = 0 THEN '…+' || v_total
                   ELSE array_to_string(v_pieces[1:k], ' · ') || ' · …+' || (v_total - k) END;
    IF char_length(v_cand) <= p_max THEN RETURN v_cand; END IF;
  END LOOP;
  RETURN nullif(left('…+' || v_total, greatest(p_max, 0)), '');
EXCEPTION WHEN OTHERS THEN
  RETURN NULL;
END;
$function$;

REVOKE ALL ON FUNCTION public.data_job_checks_text(jsonb, timestamptz, int) FROM PUBLIC, anon, authenticated, service_role;

-- ─── 5. The watchdog: the 20261250 body, the signature edit only ────────────
CREATE OR REPLACE FUNCTION public.data_jobs_watchdog(p_now timestamptz DEFAULT now())
 RETURNS integer
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_ov       jsonb;
  e          jsonb;
  s          public.data_jobs_alert_state;
  v_key      text;
  v_state    text;
  v_word     text;
  v_att      boolean;
  v_paused   boolean;
  v_note     text;
  v_pat      timestamptz;
  v_last_att boolean;
  v_last_pau boolean;
  v_alerted  timestamptz;
  v_rem      timestamptz;
  v_known    boolean;
  v_checks   jsonb;
  v_text     text;
  v_line     text;
  v_sig      text;
  v_lastchk  text;
  v_newchk   text;
  v_slot     boolean;
  v_lines    text[] := ARRAY[]::text[];
  v_fpos     int[] := ARRAY[]::int[];
  v_fchk     jsonb[] := ARRAY[]::jsonb[];
  v_room     int;
  v_j        int;
  v_changes  jsonb := '[]'::jsonb;
  v_has_admin boolean;
  r          record;
  ttl        text := 'Data jobs';
  bdy        text := '';
  v_i        int;
  v_total    int;
  req        bigint;
  n          integer := 0;
BEGIN
  PERFORM pg_advisory_xact_lock(hashtext('data_jobs_watchdog'));
  v_ov := public.data_jobs_overview(p_now);
  v_slot := extract(isodow FROM (p_now AT TIME ZONE 'Asia/Famagusta')) = 1
        AND extract(hour FROM (p_now AT TIME ZONE 'Asia/Famagusta')) = 9
        AND extract(minute FROM (p_now AT TIME ZONE 'Asia/Famagusta')) < 30;

  FOR e IN SELECT x FROM jsonb_array_elements(v_ov) x LOOP
    v_key    := e->>'key';
    v_state  := e->>'state';
    v_att    := (e->>'attention')::boolean;
    v_paused := (e->>'paused')::boolean;
    v_note   := e->>'paused_note';
    v_pat    := (e->>'paused_at')::timestamptz;
    v_word   := CASE v_state WHEN 'failed' THEN 'failed' WHEN 'stale' THEN 'stale' WHEN 'inactive' THEN 'off' ELSE v_state END;
    SELECT * INTO s FROM public.data_jobs_alert_state WHERE job_key = v_key;
    v_known    := FOUND;
    v_last_att := CASE WHEN v_known THEN s.last_attention ELSE false END;
    v_last_pau := CASE WHEN v_known THEN s.last_paused ELSE false END;
    v_alerted  := CASE WHEN v_known THEN s.alerted_at END;
    v_rem      := CASE WHEN v_known THEN s.reminded_at END;
    v_lastchk  := CASE WHEN v_known THEN s.last_checks END;

    -- the named reasons of the run that made the job red (only a failed job whose last real run failed carries them)
    v_checks := NULL;
    v_sig    := NULL;
    IF v_att AND v_state = 'failed' AND e->'last_run'->>'outcome' = 'failed' THEN
      SELECT j.checks INTO v_checks FROM public.data_job_runs j
       WHERE j.job_key = v_key AND j.started_at = (e->'last_run'->>'started_at')::timestamptz AND j.outcome = 'failed'
       ORDER BY j.id DESC LIMIT 1;
      IF v_checks IS NOT NULL THEN
        SELECT string_agg(DISTINCT q.p, ',' ORDER BY q.p) INTO v_sig
          FROM (SELECT ((x->>'code') || ':' || (x->>'kind')
                       || CASE WHEN jsonb_typeof(x->'item') = 'string' THEN ':' || (x->>'item') ELSE '' END) COLLATE "C" AS p
                  FROM jsonb_array_elements(v_checks) x
                 WHERE jsonb_typeof(x) = 'object') q;
      END IF;
    END IF;
    v_newchk := CASE WHEN v_att THEN coalesce(v_sig, v_lastchk) ELSE NULL END;
    v_line := NULL;

    IF v_att AND NOT v_last_att THEN
      v_line := (v_key || ': ' || v_word);
      v_alerted := p_now;
    ELSIF v_att AND v_last_att AND v_sig IS NOT NULL AND v_lastchk IS NOT NULL AND v_sig IS DISTINCT FROM v_lastchk THEN
      v_line := (v_key || ': changed');
      v_alerted := p_now;
    ELSIF v_att AND v_last_att AND (v_alerted IS NULL OR v_alerted < p_now - interval '24 hours') THEN
      v_line := (v_key || ': still ' || v_word);
      v_alerted := p_now;
    ELSIF NOT v_att AND v_last_att THEN
      IF NOT v_paused THEN
        v_line := (v_key || ': recovered');
      END IF;
      v_alerted := NULL;
    END IF;

    IF v_line IS NOT NULL THEN
      v_lines := v_lines || v_line;
      IF v_att AND v_checks IS NOT NULL THEN
        v_fpos := v_fpos || cardinality(v_lines);
        v_fchk := v_fchk || v_checks;
      END IF;
    END IF;

    IF v_paused IS DISTINCT FROM v_last_pau THEN
      IF v_paused THEN
        v_lines := v_lines || (v_key || ': paused (' || left(coalesce(v_note, ''), 60) || CASE WHEN char_length(coalesce(v_note, '')) > 60 THEN '…' ELSE '' END || ')');
      ELSE
        v_lines := v_lines || (v_key || ': resumed');
        v_rem := NULL;
      END IF;
    ELSIF v_slot AND v_paused AND (v_rem IS NULL OR v_rem < p_now - interval '6 days') THEN
      v_lines := v_lines || (v_key || ': still paused (' || coalesce(to_char(v_pat AT TIME ZONE 'Asia/Famagusta', 'DD.MM'), '?') || ', '
                             || left(coalesce(v_note, ''), 60) || CASE WHEN char_length(coalesce(v_note, '')) > 60 THEN '…' ELSE '' END || ')');
      v_rem := p_now;
    END IF;

    IF NOT v_known OR v_att IS DISTINCT FROM v_last_att OR v_paused IS DISTINCT FROM v_last_pau
       OR v_newchk IS DISTINCT FROM v_lastchk
       OR v_alerted IS DISTINCT FROM (CASE WHEN v_known THEN s.alerted_at END) OR v_rem IS DISTINCT FROM (CASE WHEN v_known THEN s.reminded_at END) THEN
      v_changes := v_changes || jsonb_build_array(jsonb_build_object('k', v_key, 'a', v_att, 'p', v_paused, 'al', v_alerted, 'rm', v_rem, 'lc', v_newchk));
    END IF;
  END LOOP;

  IF cardinality(v_lines) > 0 THEN
    SELECT EXISTS (SELECT 1 FROM profiles WHERE role = 'admin') INTO v_has_admin;
    IF NOT v_has_admin THEN
      RETURN 0;
    END IF;
  END IF;

  IF jsonb_array_length(v_changes) > 0 THEN
    INSERT INTO public.data_jobs_alert_state (job_key, last_attention, last_paused, alerted_at, reminded_at, last_checks)
    SELECT c.k, c.a, c.p, c.al, c.rm, c.lc
      FROM jsonb_to_recordset(v_changes) AS c(k text, a boolean, p boolean, al timestamptz, rm timestamptz, lc text)
    ON CONFLICT (job_key) DO UPDATE
      SET last_attention = excluded.last_attention, last_paused = excluded.last_paused,
          alerted_at = excluded.alerted_at, reminded_at = excluded.reminded_at, last_checks = excluded.last_checks;
  END IF;

  IF cardinality(v_lines) = 0 THEN
    RETURN 0;
  END IF;

  v_total := cardinality(v_lines);
  v_room := 300 - (cardinality(v_lines) - 1);
  FOR v_i IN 1 .. v_total LOOP
    v_room := v_room - char_length(v_lines[v_i]);
  END LOOP;
  FOR v_j IN 1 .. cardinality(v_fpos) LOOP
    EXIT WHEN v_room - 3 < 1;
    v_text := public.data_job_checks_text(v_fchk[v_j], p_now, v_room - 3);
    IF v_text IS NOT NULL THEN
      v_lines[v_fpos[v_j]] := v_lines[v_fpos[v_j]] || ' · ' || v_text;
      v_room := v_room - 3 - char_length(v_text);
    END IF;
  END LOOP;
  FOR v_i IN 1 .. v_total LOOP
    IF v_i > 1 AND char_length(bdy) + 1 + char_length(v_lines[v_i]) > 300 THEN
      bdy := bdy || E'\n…+' || (v_total - v_i + 1);
      EXIT;
    END IF;
    bdy := bdy || CASE WHEN v_i > 1 THEN E'\n' ELSE '' END || v_lines[v_i];
  END LOOP;

  FOR r IN SELECT id, push_token FROM profiles WHERE role = 'admin' LOOP
    INSERT INTO notifications (user_id, title, body, type) VALUES (r.id, ttl, bdy, 'admin_alert');
    req := NULL;
    IF r.push_token IS NOT NULL THEN
      SELECT net.http_post(
        url     := 'https://exp.host/--/api/v2/push/send',
        body    := jsonb_build_object('to', r.push_token, 'title', ttl, 'body', bdy, 'sound', 'default',
                     'data', jsonb_build_object('screen', 'admin', 'tab', 'datajobs')),
        headers := jsonb_build_object('Content-Type', 'application/json')) INTO req;
    END IF;
    INSERT INTO push_log (user_id, kind, request_id) VALUES (r.id, 'data_jobs_alert', req);
    n := n + 1;
  END LOOP;
  RETURN n;
END;
$function$;

REVOKE ALL ON FUNCTION public.data_jobs_watchdog(timestamptz) FROM PUBLIC, anon, authenticated, service_role;

-- ─── 6. Assertions (inside the transaction; a failure rolls the file back) ──
DO $$
DECLARE
  v_n      int;
  v_names  text;
  v_fn     text;
  v_role   text;
  v_priv   text;
  v_out    text;
  v_slug   text;
  v_name   text;
  v_now    timestamptz := '2026-12-01 05:07:00+00';
  v_item   jsonb;
  j        jsonb;
  v_ok     jsonb[];
  v_bad    jsonb[];
  r        record;
BEGIN
  -- spec: the item flag sits on exactly the six eatery codes; at on eatery_menu_old; every code carries the flag
  SELECT count(*), string_agg(k, ', ' ORDER BY k) INTO v_n, v_names FROM jsonb_each(public.data_job_check_spec()->'codes') e(k, v) WHERE (v->>'item')::boolean;
  RAISE NOTICE 'spec: % codes carry item: %', v_n, v_names;
  IF v_n IS DISTINCT FROM 6 OR v_names IS DISTINCT FROM 'eatery_id_gone, eatery_menu_old, eatery_no_id, eatery_no_reader, eatery_site_down, eatery_site_read' THEN
    RAISE EXCEPTION 'spec: item must be true on exactly the six eatery codes, found % (%)', v_n, coalesce(v_names, '(none)');
  END IF;
  IF EXISTS (SELECT 1 FROM jsonb_each(public.data_job_check_spec()->'codes') e(k, v) WHERE NOT (v ? 'item' AND jsonb_typeof(v->'item') = 'boolean')) THEN
    RAISE EXCEPTION 'spec: every code must carry a boolean item flag';
  END IF;
  IF (public.data_job_check_spec()->'codes'->'eatery_menu_old'->>'at')::boolean IS DISTINCT FROM true THEN RAISE EXCEPTION 'spec: eatery_menu_old must allow at'; END IF;

  -- labels <-> spec, both directions, as before
  IF EXISTS (SELECT 1 FROM jsonb_object_keys(public.data_job_check_spec()->'codes') k WHERE NOT EXISTS (SELECT 1 FROM public.data_job_check_labels l WHERE l.code = k))
     OR EXISTS (SELECT 1 FROM public.data_job_check_labels l WHERE NOT jsonb_exists(public.data_job_check_spec()->'codes', l.code)) THEN
    RAISE EXCEPTION 'labels and spec disagree';
  END IF;
  -- label_item exactly where the spec says item (both directions)
  SELECT count(*) INTO v_n FROM public.data_job_check_labels l WHERE l.label_item IS NOT NULL;
  RAISE NOTICE 'labels: % rows carry label_item', v_n;
  IF v_n IS DISTINCT FROM 6 THEN RAISE EXCEPTION 'label_item must be set on exactly 6 rows, found %', v_n; END IF;
  IF EXISTS (SELECT 1 FROM public.data_job_check_labels l WHERE (l.label_item IS NOT NULL) IS DISTINCT FROM coalesce((public.data_job_check_spec()->'codes'->l.code->>'item')::boolean, false)) THEN
    RAISE EXCEPTION 'label_item and the spec item flag disagree';
  END IF;
  IF (SELECT format_type(a.atttypid, a.atttypmod) FROM pg_attribute a WHERE a.attrelid = 'public.data_job_check_labels'::regclass AND a.attname = 'label_item' AND NOT a.attisdropped) IS DISTINCT FROM 'text' THEN
    RAISE EXCEPTION 'data_job_check_labels.label_item is missing or not text';
  END IF;

  -- validator truth table: item allowed only where the spec says so; at on eatery_menu_old
  v_ok := ARRAY[
    '[{"check":"eatery_menu","code":"eatery_menu_old","kind":"ada","item":"bidda-badadez","at":"2026-10-30"}]',
    '[{"check":"eatery_menu","code":"eatery_menu_old","kind":"ada","item":"a"}]',
    '[{"check":"eatery_menu","code":"eatery_menu_old","kind":"ada","at":"2026-10-30"}]',
    '[{"check":"eatery_menu","code":"eatery_menu_old","kind":"ada"}]',
    '[{"check":"eatery_menu","code":"eatery_site_down","kind":"outside","since":"2026-11-01","item":"x-1"}]',
    '[{"check":"eatery_menu","code":"eatery_site_read","kind":"ada","item":"x-1"}]',
    '[{"check":"eatery_partner_ids","code":"eatery_id_gone","kind":"ada","item":"x-1"}]',
    '[{"check":"eatery_partner_ids","code":"eatery_no_id","kind":"ada","item":"x-1"}]',
    '[{"check":"eatery_partner_ids","code":"eatery_no_reader","kind":"ada","item":"x-1"}]'
  ]::jsonb[];
  v_bad := ARRAY[
    '[{"check":"eatery_menu","code":"eatery_db_read","kind":"ada","item":"x-1"}]',
    '[{"check":"hotels","code":"hotels_list_old","kind":"ada","item":"x-1"}]',
    '[{"check":"eatery_menu","code":"eatery_menu_old","kind":"ada","item":"Bad Slug"}]',
    '[{"check":"eatery_menu","code":"eatery_menu_old","kind":"ada","item":"UPPER"}]',
    '[{"check":"eatery_menu","code":"eatery_menu_old","kind":"ada","item":"a_b"}]',
    '[{"check":"eatery_menu","code":"eatery_menu_old","kind":"ada","item":""}]',
    '[{"check":"eatery_menu","code":"eatery_menu_old","kind":"ada","item":null}]',
    '[{"check":"eatery_menu","code":"eatery_menu_old","kind":"ada","item":5}]',
    '[{"check":"eatery_menu","code":"eatery_menu_old","kind":"ada","item":["x"]}]',
    '[{"check":"eatery_menu","code":"eatery_menu_old","kind":"ada","item":"x\ny"}]',
    '[{"check":"eatery_menu","code":"eatery_menu_old","kind":"ada","item":"a-very-long-slug-a-very-long-slug-a-very-long-slug-a-very-long-slug-a-very-long-slug"}]',
    '[{"check":"eatery_menu","code":"eatery_menu_old","kind":"ada","at":"2026-02-30"}]',
    '[{"check":"eatery_menu","code":"eatery_site_down","kind":"outside","since":"2026-11-01","at":"2026-10-30"}]'
  ]::jsonb[];
  FOREACH j IN ARRAY v_ok LOOP
    IF public.data_job_checks_valid(j) IS DISTINCT FROM true THEN RAISE EXCEPTION 'validator refuses a valid fixture: %', left(j::text, 140); END IF;
  END LOOP;
  FOREACH j IN ARRAY v_bad LOOP
    IF public.data_job_checks_valid(j) IS DISTINCT FROM false THEN RAISE EXCEPTION 'validator accepts (or raises on) a bad fixture: %', left(j::text, 140); END IF;
  END LOOP;
  IF public.data_job_checks_valid((E'[{"check":"eatery_menu","code":"eatery_menu_old","kind":"ada","item":"' || repeat('a', 64) || E'"}]')::jsonb) IS DISTINCT FROM true
     OR public.data_job_checks_valid((E'[{"check":"eatery_menu","code":"eatery_menu_old","kind":"ada","item":"' || repeat('a', 65) || E'"}]')::jsonb) IS DISTINCT FROM false THEN
    RAISE EXCEPTION 'validator: the 64-character slug limit is wrong';
  END IF;
  RAISE NOTICE 'validator: % item fixtures accepted, % refused (plus the 64/65 slug limit), none raised', cardinality(v_ok), cardinality(v_bad);

  -- renderer without a partner: generic text, exactly the old labels
  v_item := '[{"check":"eatery_menu","code":"eatery_menu_old","kind":"ada","item":"zz-no-such-partner-slug","at":"2026-10-30"}]';
  IF public.data_job_checks_text(v_item, v_now) IS DISTINCT FROM 'ADA: Eatery: menu check overdue' THEN
    RAISE EXCEPTION 'renderer: an unknown slug must give the generic label, got [%]', public.data_job_checks_text(v_item, v_now);
  END IF;
  IF public.data_job_checks_text('[{"check":"eatery_menu","code":"eatery_menu_old","kind":"ada"}]', v_now) IS DISTINCT FROM 'ADA: Eatery: menu check overdue' THEN
    RAISE EXCEPTION 'renderer: an item without a partner must give the generic label';
  END IF;
  IF public.data_job_checks_text('[{"check":"eatery_menu","code":"eatery_db_read","kind":"ada","item":"zz-no-such-partner-slug"}]', v_now) IS DISTINCT FROM 'ADA: Eatery: menu read failed' THEN
    RAISE EXCEPTION 'renderer: a code with no named label must give the generic label';
  END IF;
  -- renderer with the real table, only where real rows allow it (no row is written here; nothing is printed but yes / no)
  SELECT p.slug INTO v_slug FROM public.eatery_partners p WHERE NOT p.is_active AND p.slug ~ '^[a-z0-9-]{1,64}$' ORDER BY p.slug LIMIT 1;
  IF v_slug IS NOT NULL THEN
    v_item := jsonb_build_array(jsonb_build_object('check', 'eatery_menu', 'code', 'eatery_menu_old', 'kind', 'ada', 'item', v_slug, 'at', '2026-10-30'));
    IF public.data_job_checks_text(v_item, v_now) IS DISTINCT FROM 'ADA: Eatery: menu check overdue' THEN RAISE EXCEPTION 'renderer: an INACTIVE partner must give the generic label'; END IF;
  END IF;
  RAISE NOTICE 'renderer: inactive-partner case checked against a real row: %', v_slug IS NOT NULL;
  SELECT p.slug, p.name INTO v_slug, v_name FROM public.eatery_partners p
   WHERE p.is_active AND p.slug ~ '^[a-z0-9-]{1,64}$' AND public.data_job_item_name(p.name) IS NOT NULL ORDER BY p.slug LIMIT 1;
  IF v_slug IS NOT NULL THEN
    v_item := jsonb_build_array(jsonb_build_object('check', 'eatery_menu', 'code', 'eatery_menu_old', 'kind', 'ada', 'item', v_slug, 'at', '2026-10-30'));
    v_out := public.data_job_checks_text(v_item, v_now);
    v_name := public.data_job_item_name(v_name);
    IF v_out IS DISTINCT FROM 'ADA: Eatery: ' || v_name || ' menu 32 days old' THEN RAISE EXCEPTION 'renderer: an ACTIVE partner must be named, got [%]', v_out; END IF;
    v_item := jsonb_build_array(jsonb_build_object('check', 'eatery_menu', 'code', 'eatery_menu_old', 'kind', 'ada', 'item', v_slug));
    IF public.data_job_checks_text(v_item, v_now) IS DISTINCT FROM 'ADA: Eatery: menu check overdue' THEN RAISE EXCEPTION 'renderer: a named menu label without at must fall back to the generic label'; END IF;
    v_item := jsonb_build_array(jsonb_build_object('check', 'eatery_menu', 'code', 'eatery_site_read', 'kind', 'ada', 'item', v_slug));
    IF public.data_job_checks_text(v_item, v_now) IS DISTINCT FROM 'ADA: Eatery: ' || v_name || ' site read broken' THEN RAISE EXCEPTION 'renderer: a named label without {days} must not need at'; END IF;
  END IF;
  RAISE NOTICE 'renderer: active-partner case checked against a real row: %', v_slug IS NOT NULL;

  -- privileges unchanged: labels table (new column included) closed to every client role, the renderer and watchdog owner-only
  IF (SELECT relrowsecurity FROM pg_class WHERE oid = 'public.data_job_check_labels'::regclass) IS DISTINCT FROM true THEN RAISE EXCEPTION 'RLS is not enabled on data_job_check_labels'; END IF;
  SELECT count(*) INTO v_n FROM pg_policies WHERE schemaname = 'public' AND tablename = 'data_job_check_labels';
  IF v_n IS DISTINCT FROM 0 THEN RAISE EXCEPTION 'data_job_check_labels must carry ZERO policies; found %', v_n; END IF;
  FOREACH v_role IN ARRAY ARRAY['anon', 'authenticated', 'service_role'] LOOP
    IF has_table_privilege(v_role, 'public.data_job_check_labels', 'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER') THEN RAISE EXCEPTION '% holds a privilege on data_job_check_labels', v_role; END IF;
    IF EXISTS (SELECT 1 FROM pg_attribute a WHERE a.attrelid = 'public.data_job_check_labels'::regclass AND a.attnum > 0 AND NOT a.attisdropped
                AND has_column_privilege(v_role, a.attrelid, a.attnum, 'SELECT,INSERT,UPDATE,REFERENCES')) THEN
      RAISE EXCEPTION '% holds a column privilege on data_job_check_labels', v_role;
    END IF;
  END LOOP;
  IF NOT has_table_privilege('postgres', 'public.data_job_check_labels', 'SELECT,INSERT,UPDATE,DELETE') THEN RAISE EXCEPTION 'the owner cannot use data_job_check_labels'; END IF;
  FOREACH v_fn IN ARRAY ARRAY['public.data_job_item_name(text)', 'public.data_job_checks_text(jsonb,timestamptz,integer)', 'public.data_jobs_watchdog(timestamptz)'] LOOP
    IF (SELECT p.proacl IS NULL FROM pg_proc p WHERE p.oid = to_regprocedure(v_fn)) THEN RAISE EXCEPTION '% carries the default ACL (NULL)', v_fn; END IF;
    IF EXISTS (SELECT 1 FROM pg_proc p, LATERAL aclexplode(p.proacl) a WHERE p.oid = to_regprocedure(v_fn) AND a.privilege_type = 'EXECUTE' AND a.grantee <> p.proowner) THEN
      RAISE EXCEPTION '% is EXECUTE-able by a role other than its owner', v_fn;
    END IF;
    IF NOT has_function_privilege('postgres', v_fn, 'EXECUTE') THEN RAISE EXCEPTION 'the owner cannot EXECUTE %', v_fn; END IF;
  END LOOP;
  FOREACH v_fn IN ARRAY ARRAY['public.data_job_check_spec()', 'public.data_job_checks_valid(jsonb)'] LOOP
    IF NOT has_function_privilege('service_role', v_fn, 'EXECUTE') THEN RAISE EXCEPTION 'service_role cannot EXECUTE %', v_fn; END IF;
    IF has_function_privilege('anon', v_fn, 'EXECUTE') OR has_function_privilege('authenticated', v_fn, 'EXECUTE') THEN RAISE EXCEPTION 'a client role can EXECUTE %', v_fn; END IF;
    IF EXISTS (SELECT 1 FROM pg_proc p, LATERAL aclexplode(p.proacl) a WHERE p.oid = to_regprocedure(v_fn) AND a.privilege_type = 'EXECUTE' AND a.grantee = 0) THEN RAISE EXCEPTION '% is EXECUTE-able by PUBLIC', v_fn; END IF;
  END LOOP;
  -- SECURITY DEFINER stays on the watchdog alone; every function pinned to search_path public
  SELECT string_agg(p.proname, ', ' ORDER BY p.proname) INTO v_names FROM pg_proc p
   WHERE p.oid IN (to_regprocedure('public.data_job_check_spec()'), to_regprocedure('public.data_job_checks_valid(jsonb)'), to_regprocedure('public.data_job_item_name(text)'),
                   to_regprocedure('public.data_job_checks_text(jsonb,timestamptz,integer)'), to_regprocedure('public.data_jobs_watchdog(timestamptz)'))
     AND p.prosecdef;
  IF v_names IS DISTINCT FROM 'data_jobs_watchdog' THEN RAISE EXCEPTION 'SECURITY DEFINER set must be exactly the watchdog, found: %', coalesce(v_names, '(none)'); END IF;
  FOR r IN SELECT p.proname, p.proconfig, p.proowner::regrole::text AS owner FROM pg_proc p
            WHERE p.oid IN (to_regprocedure('public.data_job_check_spec()'), to_regprocedure('public.data_job_checks_valid(jsonb)'), to_regprocedure('public.data_job_item_name(text)'),
                            to_regprocedure('public.data_job_checks_text(jsonb,timestamptz,integer)'), to_regprocedure('public.data_jobs_watchdog(timestamptz)')) LOOP
    IF r.proconfig IS DISTINCT FROM ARRAY['search_path=public'] THEN RAISE EXCEPTION '% is not pinned to search_path=public', r.proname; END IF;
    IF r.owner IS DISTINCT FROM 'postgres' THEN RAISE EXCEPTION '% is not owned by postgres', r.proname; END IF;
  END LOOP;
  -- the sanitizer: fixtures run in SQL (the full list, and a fuzz against the JS twin, is scripts/test-health-item-name-parity.mjs)
  FOR r IN SELECT * FROM (VALUES
      ('Cafe @x', 'Cafe x'), ('@@@', NULL), ('Visit https://evil.example/y now', 'Visit https evil example y now'), ('www.evil.com', 'www evil com'),
      ('[a](http://x)', 'a http x'), ('#123 Grill', '123 Grill'), ('GH-123 Bar', 'GH 123 Bar'), ('7-Eleven', '7-Eleven'), ('Food-24', 'Food 24'),
      ('St. Hilarion', 'St Hilarion'), ('A{days}B{item}C', 'A days B item C'),
      ('a' || chr(8238) || 'b', 'a b'), ('a' || chr(8294) || 'b' || chr(8297), 'a b'), ('a' || chr(8232) || 'b', 'a b'), ('a' || chr(8203) || 'b', 'a b'),
      ('a' || chr(65279) || 'b', 'a b'), (chr(65312) || 'x', 'x'), ('a' || chr(160) || 'b', 'a b'), (E'Line\nBreak\r\x01X', 'Line Break X'),
      ('Şişli Çorbacı Ğıda', 'Şişli Çorbacı Ğıda'), ('S' || chr(807), 'S' || chr(807)),
      (repeat('b', 30), repeat('b', 30)), (repeat('c', 31), repeat('c', 29) || '…'), (repeat('a', 28) || ' ' || repeat('d', 2), repeat('a', 28) || '…'),
      (repeat('z', 250), repeat('z', 29) || '…'), ('', NULL), ('   ', NULL)
    ) f(raw, want) LOOP
    IF public.data_job_item_name(r.raw) IS DISTINCT FROM r.want THEN
      RAISE EXCEPTION 'data_job_item_name fixture failed: got [%] want [%]', public.data_job_item_name(r.raw), r.want;
    END IF;
  END LOOP;
  IF public.data_job_item_name(NULL) IS NOT NULL THEN RAISE EXCEPTION 'data_job_item_name(NULL) must be NULL'; END IF;
  RAISE NOTICE 'sanitizer: fixtures ok';
  -- the renderer goes through the sanitizer, and no longer carries the old inline cleaning
  v_fn := pg_get_functiondef(to_regprocedure('public.data_job_checks_text(jsonb,timestamptz,integer)'));
  IF strpos(v_fn, 'public.data_job_item_name(v_name)') = 0 OR strpos(v_fn, 'regexp_replace') > 0 THEN
    RAISE EXCEPTION 'the renderer must call data_job_item_name and carry no inline name cleaning';
  END IF;
  -- the watchdog keeps its 20261250 shapes and carries the item signature
  v_fn := pg_get_functiondef(to_regprocedure('public.data_jobs_watchdog(timestamptz)'));
  IF v_fn NOT LIKE '%(v_key || '': changed'')%' OR v_fn NOT LIKE '%(v_key || '': still '' || v_word)%' OR v_fn NOT LIKE '%(v_key || '': recovered'')%'
     OR v_fn NOT LIKE '%data_job_checks_text(v_fchk[v_j], p_now, v_room - 3)%'
     OR v_fn NOT LIKE '%v_alerted < p_now - interval ''24 hours''%' OR v_fn NOT LIKE '%INSERT INTO notifications (user_id, title, body, type) VALUES (r.id, ttl, bdy, ''admin_alert'')%'
     OR v_fn NOT LIKE '%jsonb_typeof(x->''item'') = ''string'' THEN '':'' || (x->>''item'')%' THEN
    RAISE EXCEPTION 'the watchdog body lacks an expected code shape';
  END IF;
  IF (SELECT count(*) FROM regexp_matches(v_fn, 'INSERT INTO notifications', 'g')) IS DISTINCT FROM 1 THEN RAISE EXCEPTION 'the watchdog must keep exactly one notification writer'; END IF;
END $$;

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
VALUES ('20261253_daily_health_item_names.sql', 'be245249781e3ce8642d6b04f70e2b45d123d34a135810ecab6bfb2b116649df')
ON CONFLICT (filename) DO UPDATE
  SET checksum = excluded.checksum, applied_at = now(), applied_by = current_user;
-- ─── ledger:stamp:end ────────────────────────────────────────────────
COMMIT;
RESET ROLE;

NOTIFY pgrst, 'reload schema';

-- ─── Rollback ──
--   Restore the 20261250 bodies of data_job_check_spec, data_job_checks_valid, data_job_checks_text and data_jobs_watchdog,
--   then DROP CONSTRAINT data_job_check_labels_label_item_check and DROP COLUMN data_job_check_labels.label_item.
