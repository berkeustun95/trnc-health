-- ═══════════════════════════════════════════════════════════════════════════
-- 20261321 — Yeme-İçme: automatic WhatsApp orders, part A (database only)
-- ═══════════════════════════════════════════════════════════════════════════
--
-- WHAT THIS IS. A signed-in customer taps "Siparişi gönder" and ADA sends the order to the restaurant's WhatsApp from its own number
-- (edge function eatery-order-send, a later slice). This file is the database half: an idempotent order RPC that also queues the send,
-- two private tables for the contact details and the send ledger, a private table for the restaurant's receiving number, the
-- results / button functions the edge functions call, the wake + sweep + purge jobs, and the admin switch. NOTHING here is reachable
-- until an admin switches a restaurant on AND the Data jobs switch 'eatery-order-send' is turned on (it is inserted PAUSED).
-- create_eatery_order is NOT touched (asserted: its function text is identical before and after). Old apps and guests keep today's flow.
--
-- WHO MAY SWITCH IT (owner decision, 2026-12-22): ONLY the owner (the product owner's own account) can switch a restaurant's automatic orders ON or set / change
-- its WhatsApp recipient number. Any real (non-guest) admin can switch it OFF. The owner is NOT a column and NOT in this file: it is the Supabase Vault
-- secret 'ada_owner_user_id' (the owner's auth user id), created once by hand in the dashboard SQL editor, like novest_sync_key. No app role can read or write Vault.
-- ada_is_owner() answers true only when exactly ONE such secret exists, it is a uuid, it equals the caller's auth.uid(), the session is not a guest, and the
-- caller is an admin; anything else (no secret, two secrets, garbage) answers false, never an error. Applying this file does NOT need the secret (switching OFF
-- works without it; switching ON is refused until it is set). The rule holds beyond the RPC: a BEFORE trigger on eatery_partners refuses any change of
-- auto_order_enabled to true that is not the owner's (a plain UPDATE, an INSERT, any DEFINER function), and writes the audit row of EVERY change of it, both ways,
-- automatic switch-off included. Audit = the existing private.admin_audit (actor_id NULL + detail.kind 'system' for the automatic switch-off; masked numbers only).
--
-- THE RECIPIENT NUMBER IS NOT IN THIS FILE OR ANYWHERE IN THE REPO. eatery_partners is readable by anon, so the number lives in its own
-- table that no app role can read; an admin sets it through admin_set_eatery_auto_order (the control screen is a later PR).
--
-- Contents
--   1. eatery_partners.auto_order_enabled boolean NOT NULL DEFAULT false (public on purpose: the app reads it);
--      eatery_orders.request_id uuid + auto_result text (idempotency + the answer given), unique (created_by, request_id).
--   2. eatery_order_recipients (partner_id PK, wa_e164, fail_streak, updated_at, updated_by), eatery_order_contacts (order_id PK:
--      phone, note, delivery, created_at) and eatery_order_sends (one row per automatic order: state, wamid, attempts, times).
--   2b. ada_is_owner() (the owner gate), eatery_auto_order_guard() + the BEFORE INSERT OR UPDATE trigger zz_eatery_partners_auto_order_guard on eatery_partners,
--      the column-level revoke of INSERT / UPDATE (auto_order_enabled) from PUBLIC / anon / authenticated.
--   3. place_eatery_order(...) (the new RPC), eatery_order_fallback(code), my_eatery_orders() (replaced: + send_state, delivered_at,
--      confirmed_at), admin_set_eatery_auto_order(...), admin_eatery_auto_orders() (+ can_switch_on).
--   4. service_role functions for the edge functions: eatery_order_send_claim, eatery_order_send_result, eatery_order_template_refused,
--      eatery_order_confirm. Owner-only helpers: eatery_order_contact_check / eatery_order_text, eatery_order_send_due / _due_ids,
--      eatery_order_send_sweep, eatery_order_admin_alert, eatery_order_send_wake (trigger function).
--   5. AFTER INSERT trigger on eatery_order_sends: wake the function (pg_net, Vault key, body {"send_id": n} only).
--   6. Cron: 'eatery-order-send' every minute (sweep, then one HTTP call per DUE send, none when nothing is due) and
--      'purge-eatery-order-contacts' every 5 minutes (contact rows older than 2 hours). Two data_jobs rows; the first PAUSED.
--
-- WHO CAN READ / WRITE WHAT (plain English)
--   eatery_order_recipients / eatery_order_contacts / eatery_order_sends: RLS on, ZERO policies, no privilege of any kind for PUBLIC,
--     anon or authenticated (table AND column level; guests are authenticated, so they are shut out too). service_role (the edge
--     functions) reads and writes contacts and sends; on recipients it has NO privilege (the number is reached only through the DEFINER claim / result functions). No admin client reads the number back: the admin functions return it MASKED only
--     (country digits and the last two). A customer sees the state of their OWN send only through my_eatery_orders().
--   eatery_partners: unchanged policies (still exactly the ones that exist: select_active, select_preview and the partner-off hide
--     when 20261271 is applied); the table-level SELECT grant for anon and authenticated now also covers auto_order_enabled, a boolean
--     that tells the app whether to try the automatic path. Writes: anon and authenticated have NO write privilege on the table at all (20261115) and
--     none on this column (asserted, with every non-SELECT policy counted = 0); service_role and the admin function below only. Whatever the path, a change
--     to true needs ada_is_owner() (the trigger) and every change is audited.
--   ada_is_owner(), eatery_auto_order_guard(): owner only (no API role). The Vault secret ada_owner_user_id: no grant to anon / authenticated (asserted).
--   place_eatery_order, eatery_order_fallback, my_eatery_orders: authenticated only (guests included, as for create_eatery_order);
--     each touches only the CALLER's own order. A guest can place an order (it is the plain order) but never reaches the automatic path
--     and never causes a contact or send row. anon has no EXECUTE.
--   admin_set_eatery_auto_order, admin_eatery_auto_orders: authenticated only, and each refuses at its first statement with NOT_ADMIN
--     unless the caller is an admin with a real (non-guest) session (the check admin_set_partner_off uses). Inside admin_set_eatery_auto_order: switching
--     OFF is open to such an admin; switching ON (off -> on) and ANY number (set or change, even the same one: no oracle) need the owner, else 'owner_only' (42501).
--     admin_eatery_auto_orders adds can_switch_on (true only for the owner) on every row, never the owner id.
--   eatery_order_send_claim / _result / eatery_order_template_refused / eatery_order_confirm: service_role only.
--   Every other function here: owner only (no API role).
--
-- Refusals of place_eatery_order (RAISE message, SQLSTATE P0001): not_authenticated · invalid_request_id · partner_unavailable ·
--   order_not_supported · eatery_closed · adult_only · order_requires_account · invalid_mode · invalid_items · invalid_expected ·
--   item_unavailable · option_unavailable · mixed_currency · prices_changed (before ANY insert) · rate_limited (the same 5-per-hour cap
--   as create_eatery_order) · code_generation_failed. Everything else answers {auto:false, reason} and still creates the plain order.
--
-- Public logs: no user totals, ids, numbers or names are printed; every RAISE text is a fixed phrase.
-- Apply: supabase-migrate after 20261320 (needs 20261249, 20261270, 20261205/20261210). Adds columns: ends with NOTIFY pgrst.
-- Held undo: 20261322_undo_eatery_auto_orders.sql (never part of a release).
-- ═══════════════════════════════════════════════════════════════════════════

SET ROLE postgres;

BEGIN;

SET LOCAL lock_timeout = '5s';

-- ─── Pre-state ──────────────────────────────────────────────────────────────
DO $$
DECLARE
  v_def text;
BEGIN
  IF to_regclass('public.schema_migrations_applied') IS NULL
     OR NOT EXISTS (SELECT 1 FROM public.schema_migrations_applied WHERE filename = '20261249_eatery_order_hours_gate.sql') THEN
    RAISE EXCEPTION 'REFUSING: 20261249 (the hours gate in create_eatery_order) is not applied. Nothing applied.';
  END IF;
  IF to_regclass('private.admin_audit') IS NULL OR to_regclass('public.data_jobs') IS NULL OR to_regclass('public.data_job_runs') IS NULL
     OR to_regclass('public.eatery_orders') IS NULL OR to_regclass('public.eatery_partners') IS NULL OR to_regclass('public.eatery_order_events') IS NULL
     OR to_regclass('public.notifications') IS NULL OR to_regclass('public.push_log') IS NULL OR to_regclass('public.profiles') IS NULL THEN
    RAISE EXCEPTION 'REFUSING: a table this file needs is missing (admin_audit, data_jobs, eatery_orders / events, notifications, push_log). Nothing applied.';
  END IF;
  IF to_regprocedure('public.is_admin()') IS NULL OR to_regprocedure('public.is_anonymous_session()') IS NULL OR to_regprocedure('public.is_previewer()') IS NULL
     OR to_regprocedure('public.is_order_tester(uuid)') IS NULL OR to_regprocedure('public.eatery_open_at(jsonb,date,timestamptz)') IS NULL
     OR to_regprocedure('public.eatery_order_age_gate(date,date)') IS NULL OR to_regprocedure('public.eatery_order_next_statuses(text,text)') IS NULL
     OR to_regprocedure('public.eatery_order_push_text(text,text,text)') IS NULL OR to_regprocedure('public.create_eatery_order(uuid,jsonb,text,text)') IS NULL
     OR to_regprocedure('public.my_eatery_orders()') IS NULL OR to_regprocedure('auth.uid()') IS NULL THEN
    RAISE EXCEPTION 'REFUSING: a function this file relies on is missing. Nothing applied.';
  END IF;
  IF (SELECT count(*) FROM pg_proc WHERE pronamespace = 'public'::regnamespace AND proname = 'create_eatery_order') IS DISTINCT FROM 1
     OR (SELECT count(*) FROM pg_proc WHERE pronamespace = 'public'::regnamespace AND proname = 'my_eatery_orders') IS DISTINCT FROM 1 THEN
    RAISE EXCEPTION 'REFUSING: create_eatery_order / my_eatery_orders are not exactly one function each. Nothing applied.';
  END IF;
  IF to_regprocedure('net.http_post(text,jsonb,jsonb,jsonb,integer)') IS NULL
     AND NOT EXISTS (SELECT 1 FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
                      WHERE n.nspname = 'net' AND p.proname = 'http_post' AND 'timeout_milliseconds' = ANY (p.proargnames)) THEN
    RAISE EXCEPTION 'REFUSING: net.http_post has no timeout_milliseconds parameter on this pg_net. Nothing applied.';
  END IF;
  IF (SELECT count(*) FROM vault.secrets WHERE name = 'novest_sync_key') IS DISTINCT FROM 1 THEN
    RAISE EXCEPTION 'REFUSING: the Vault key novest_sync_key is not exactly one secret. Nothing applied.';
  END IF;
  IF EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = 'public.push_log'::regclass AND contype = 'c' AND pg_get_constraintdef(oid) LIKE '%kind%') THEN
    RAISE EXCEPTION 'REFUSING: push_log has a CHECK on kind; eatery_order_alert would be refused. Nothing applied.';
  END IF;
  IF to_regclass('public.eatery_order_recipients') IS NOT NULL OR to_regclass('public.eatery_order_contacts') IS NOT NULL
     OR to_regclass('public.eatery_order_sends') IS NOT NULL
     OR to_regprocedure('public.place_eatery_order(uuid,jsonb,text,uuid,jsonb,jsonb)') IS NOT NULL
     OR to_regprocedure('public.ada_is_owner()') IS NOT NULL OR to_regprocedure('public.eatery_auto_order_guard()') IS NOT NULL
     OR EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'eatery_partners' AND column_name = 'auto_order_enabled') THEN
    RAISE EXCEPTION 'REFUSING: this file''s objects already exist. Nothing applied.';
  END IF;
  -- remember create_eatery_order exactly as it is, to prove below that this file did not touch it
  v_def := pg_get_functiondef(to_regprocedure('public.create_eatery_order(uuid,jsonb,text,text)'));
  PERFORM set_config('ada.m1321_create_md5', md5(v_def), true);
END $$;

-- ─── (1) columns ────────────────────────────────────────────────────────────
ALTER TABLE public.eatery_partners ADD COLUMN IF NOT EXISTS auto_order_enabled boolean NOT NULL DEFAULT false;
COMMENT ON COLUMN public.eatery_partners.auto_order_enabled IS
  'Whether the app may try the automatic WhatsApp send for this restaurant. DEFAULT false (switched on only through admin_set_eatery_auto_order, and only with a recipient row). The recipient number is NOT here: eatery_order_recipients. 20261321.';

ALTER TABLE public.eatery_orders ADD COLUMN IF NOT EXISTS request_id uuid;
ALTER TABLE public.eatery_orders ADD COLUMN IF NOT EXISTS auto_result text;
ALTER TABLE public.eatery_orders DROP CONSTRAINT IF EXISTS eatery_orders_auto_result_check;
ALTER TABLE public.eatery_orders ADD CONSTRAINT eatery_orders_auto_result_check
  CHECK (auto_result IS NULL OR auto_result IN ('auto','guest','no_contact','partner_off','no_recipient','global_off','mode_required','contact_invalid','auto_limit','unconfirmed_open'));
ALTER TABLE public.eatery_orders DROP CONSTRAINT IF EXISTS eatery_orders_request_pair_check;
ALTER TABLE public.eatery_orders ADD CONSTRAINT eatery_orders_request_pair_check CHECK ((request_id IS NULL) = (auto_result IS NULL));
CREATE UNIQUE INDEX IF NOT EXISTS eatery_orders_request_uidx ON public.eatery_orders (created_by, request_id) WHERE request_id IS NOT NULL;
COMMENT ON COLUMN public.eatery_orders.request_id IS 'The client request id of a place_eatery_order call (NULL for create_eatery_order): same caller + same id = the first answer again. Unique with created_by. 20261321.';
COMMENT ON COLUMN public.eatery_orders.auto_result IS 'How place_eatery_order decided: auto (a send row exists) or the reason it was a plain order. NULL = made by create_eatery_order. Set exactly when request_id is. 20261321.';

-- ─── (2) the three private tables ───────────────────────────────────────────
CREATE TABLE IF NOT EXISTS public.eatery_order_recipients (
  partner_id  uuid        NOT NULL,
  wa_e164     text        NOT NULL,
  fail_streak int         NOT NULL DEFAULT 0,
  updated_at  timestamptz NOT NULL DEFAULT now(),
  updated_by  uuid,
  CONSTRAINT eatery_order_recipients_pkey PRIMARY KEY (partner_id),
  CONSTRAINT eatery_order_recipients_partner_fkey FOREIGN KEY (partner_id) REFERENCES public.eatery_partners (id) ON DELETE CASCADE,
  CONSTRAINT eatery_order_recipients_wa_check CHECK (wa_e164 ~ '^\+[1-9][0-9]{7,14}$'),
  CONSTRAINT eatery_order_recipients_streak_check CHECK (fail_streak >= 0)
);
COMMENT ON TABLE public.eatery_order_recipients IS
  'The WhatsApp number a restaurant receives automatic orders on. RLS on, ZERO policies, no privilege for PUBLIC / anon / authenticated / service_role: the DEFINER functions only (the owner-run claim / result and the owner-gated admin function); admins see it MASKED. updated_by has no foreign key (an FK to users broke account deletion before). 20261321.';

CREATE TABLE IF NOT EXISTS public.eatery_order_contacts (
  order_id   uuid        NOT NULL,
  phone      text        NOT NULL,
  note       text,
  delivery   jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT eatery_order_contacts_pkey PRIMARY KEY (order_id),
  CONSTRAINT eatery_order_contacts_order_fkey FOREIGN KEY (order_id) REFERENCES public.eatery_orders (id) ON DELETE CASCADE,
  CONSTRAINT eatery_order_contacts_phone_check CHECK (phone ~ '^\+[1-9][0-9]{7,14}$'),
  CONSTRAINT eatery_order_contacts_note_check CHECK (note IS NULL OR char_length(note) BETWEEN 1 AND 200),
  CONSTRAINT eatery_order_contacts_delivery_check CHECK (delivery IS NULL OR jsonb_typeof(delivery) = 'object')
);
CREATE INDEX IF NOT EXISTS eatery_order_contacts_created_at_idx ON public.eatery_order_contacts (created_at);
COMMENT ON TABLE public.eatery_order_contacts IS
  'The customer contact details of ONE automatic order (phone, note, delivery address). RLS on, ZERO policies, no privilege for PUBLIC / anon / authenticated. Written only by place_eatery_order; read by the edge function (service_role); erased on delivery, on failure, on expiry, on fallback, and by cron after 2 hours at the latest. Never part of the 30-day order record. 20261321.';

CREATE TABLE IF NOT EXISTS public.eatery_order_sends (
  id                      bigint      GENERATED ALWAYS AS IDENTITY,
  order_id                uuid        NOT NULL,
  state                   text        NOT NULL DEFAULT 'sending',
  template_name           text,
  wamid                   text,
  wamid_first             text,
  attempts                int         NOT NULL DEFAULT 0,
  error_code              text,
  created_at              timestamptz NOT NULL DEFAULT now(),
  claimed_at              timestamptz,
  accepted_at             timestamptz,
  sent_at                 timestamptz,
  delivered_at            timestamptz,
  read_at                 timestamptz,
  confirmed_at            timestamptz,
  failed_at               timestamptz,
  alerted_undelivered_at  timestamptz,
  alerted_unconfirmed_at  timestamptz,
  alerted_template_at     timestamptz,
  CONSTRAINT eatery_order_sends_pkey PRIMARY KEY (id),
  CONSTRAINT eatery_order_sends_order_key UNIQUE (order_id),
  CONSTRAINT eatery_order_sends_order_fkey FOREIGN KEY (order_id) REFERENCES public.eatery_orders (id) ON DELETE CASCADE,
  CONSTRAINT eatery_order_sends_state_check CHECK (state IN ('sending','accepted','unknown','sent','delivered','read','failed','fallback','expired')),
  CONSTRAINT eatery_order_sends_attempts_check CHECK (attempts BETWEEN 0 AND 2),
  CONSTRAINT eatery_order_sends_error_code_check CHECK (error_code IS NULL OR error_code ~ '^[A-Za-z0-9_.:-]{1,40}$'),
  CONSTRAINT eatery_order_sends_template_check CHECK (template_name IS NULL OR template_name ~ '^[a-z0-9_]{1,64}$'),
  CONSTRAINT eatery_order_sends_wamid_check CHECK ((wamid IS NULL OR wamid ~ '^[A-Za-z0-9._=+/-]{1,200}$') AND (wamid_first IS NULL OR wamid_first ~ '^[A-Za-z0-9._=+/-]{1,200}$'))
);
CREATE UNIQUE INDEX IF NOT EXISTS eatery_order_sends_wamid_uidx ON public.eatery_order_sends (wamid) WHERE wamid IS NOT NULL;
CREATE INDEX IF NOT EXISTS eatery_order_sends_open_idx ON public.eatery_order_sends (created_at) WHERE state IN ('sending','accepted','unknown','sent','delivered','read');
COMMENT ON TABLE public.eatery_order_sends IS
  'One row per AUTOMATIC order: where the WhatsApp message stands (sending, accepted, unknown, sent, delivered, read, failed, fallback, expired), the Meta message id, attempts (max 2), the Meta error code or our own short code, and the alert stamps. No phone, address or note. RLS on, ZERO policies, no privilege for PUBLIC / anon / authenticated; the customer sees only their own state through my_eatery_orders(). 20261321.';

ALTER TABLE public.eatery_order_recipients ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.eatery_order_contacts   ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.eatery_order_sends      ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.eatery_order_recipients, public.eatery_order_contacts, public.eatery_order_sends FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.eatery_order_contacts, public.eatery_order_sends TO service_role;
-- The recipients table (the number) is NOT granted to service_role: Supabase's default privileges would hand it ALL, so it is revoked by name. Anything holding
-- the service key (edge functions, the GitHub production environment) reaches the number only through eatery_order_send_claim / _result (owner-run DEFINER),
-- and only the owner's admin_set_eatery_auto_order (owner check + audit) writes it.
REVOKE ALL ON TABLE public.eatery_order_recipients FROM service_role;
REVOKE ALL ON SEQUENCE public.eatery_order_sends_id_seq FROM PUBLIC, anon, authenticated;

-- ─── (2b) the owner gate: ada_is_owner(), the guard trigger, the column revoke ─
-- ada_is_owner(): true only for the product owner's own account. The owner id lives in ONE Vault secret named ada_owner_user_id (created by hand in the
-- dashboard SQL editor; never in a table a client can reach, never in the repo). FAIL CLOSED: no secret, two secrets, a value that is not a uuid, a vault
-- error, no JWT, a guest session, a non-admin: all false, never an error and never a value in the answer. Owner only: no API role can call it.
CREATE OR REPLACE FUNCTION public.ada_is_owner()
  RETURNS boolean
  LANGUAGE plpgsql
  STABLE
  SECURITY DEFINER
  SET search_path = public, pg_temp
AS $fn$
DECLARE
  v_uid   uuid := auth.uid();
  v_n     int;
  v_val   text;
  v_owner uuid;
BEGIN
  IF v_uid IS NULL THEN
    RETURN false;
  END IF;
  SELECT count(*), min(d.decrypted_secret) INTO v_n, v_val FROM vault.decrypted_secrets d WHERE d.name = 'ada_owner_user_id';
  IF v_n IS DISTINCT FROM 1 THEN
    RETURN false;
  END IF;
  v_owner := btrim(v_val)::uuid;
  RETURN v_owner IS NOT DISTINCT FROM v_uid AND NOT public.is_anonymous_session() AND public.is_admin();
EXCEPTION WHEN OTHERS THEN
  RETURN false;
END
$fn$;

-- eatery_auto_order_guard(): runs on every INSERT and every UPDATE (returns at once when the column is unchanged), whoever the caller and whichever function does it.
-- A change to true needs ada_is_owner(); every change (true or false, a person or the automatic switch-off) writes ONE private.admin_audit row, so the
-- log cannot be bypassed. actor_id NULL + detail.kind 'system' = no signed-in caller (the 3-failures switch-off). Only the MASKED number is ever written.
CREATE OR REPLACE FUNCTION public.eatery_auto_order_guard()
  RETURNS trigger
  LANGUAGE plpgsql
  VOLATILE
  SECURITY DEFINER
  SET search_path = public, pg_temp
AS $fn$
DECLARE
  v_was boolean := CASE WHEN TG_OP = 'INSERT' THEN false ELSE OLD.auto_order_enabled END;
  v_uid uuid := auth.uid();
  v_wa  text;
BEGIN
  IF NEW.auto_order_enabled IS NOT DISTINCT FROM v_was THEN
    RETURN NEW;
  END IF;
  IF NEW.auto_order_enabled AND NOT public.ada_is_owner() THEN
    RAISE EXCEPTION 'owner_only' USING ERRCODE = '42501';
  END IF;
  SELECT r.wa_e164 INTO v_wa FROM public.eatery_order_recipients r WHERE r.partner_id = NEW.id;
  INSERT INTO private.admin_audit (actor_id, action, target_kind, target_ref, detail)
  VALUES (v_uid, CASE WHEN NEW.auto_order_enabled THEN 'eatery_auto_order_on' ELSE 'eatery_auto_order_off' END, 'partner', 'eatery:' || NEW.id::text,
          jsonb_build_object('kind', CASE WHEN v_uid IS NULL THEN 'system' ELSE 'admin' END,
                             'wa_masked', CASE WHEN v_wa IS NULL THEN NULL ELSE left(v_wa, 3) || ' ••• •• ' || right(v_wa, 2) END));
  RETURN NEW;
END
$fn$;

-- Fires on EVERY insert and update (no OF column list), so a future BEFORE UPDATE trigger cannot set the column without passing this guard; the function
-- returns at once when the value is unchanged. Row triggers of one event fire in name order: the 'zz_' prefix makes it fire AFTER any other BEFORE trigger on
-- the table (the verification refuses a BEFORE row trigger whose name sorts after it).
DROP TRIGGER IF EXISTS eatery_partners_auto_order_guard ON public.eatery_partners;
DROP TRIGGER IF EXISTS zz_eatery_partners_auto_order_guard ON public.eatery_partners;
CREATE TRIGGER zz_eatery_partners_auto_order_guard BEFORE INSERT OR UPDATE ON public.eatery_partners
  FOR EACH ROW EXECUTE FUNCTION public.eatery_auto_order_guard();

-- No client may write the switch column even if a table-level grant ever appears (a column-level revoke does not undo a table-level grant: the
-- verification below asserts the effective privilege, and the trigger above still refuses a non-owner change to true).
REVOKE INSERT (auto_order_enabled), UPDATE (auto_order_enabled) ON public.eatery_partners FROM PUBLIC, anon, authenticated;

-- ─── (3a) contact validation helpers (owner only) ───────────────────────────
-- eatery_order_text: one cleaned single-line string or NULL when invalid. Absent / JSON null = '' when optional, NULL when required.
CREATE OR REPLACE FUNCTION public.eatery_order_text(p_j jsonb, p_max int, p_required boolean)
  RETURNS text
  LANGUAGE plpgsql
  IMMUTABLE
  SET search_path = public, pg_temp
AS $fn$
DECLARE
  v_t text;
BEGIN
  IF p_j IS NULL OR jsonb_typeof(p_j) = 'null' THEN
    RETURN CASE WHEN p_required THEN NULL ELSE '' END;
  END IF;
  IF jsonb_typeof(p_j) IS DISTINCT FROM 'string' THEN
    RETURN NULL;
  END IF;
  v_t := btrim(p_j #>> '{}');
  IF v_t ~ '[[:cntrl:]\u0080-\u009f\u200b\u200e\u200f\u2028\u2029\u202a-\u202e\u2066-\u2069\ufeff]' OR char_length(v_t) > p_max OR (p_required AND v_t = '') THEN
    RETURN NULL;
  END IF;
  RETURN v_t;
END
$fn$;

-- eatery_order_contact_check: the normalised contact object, or NULL when anything is wrong. Never raises.
CREATE OR REPLACE FUNCTION public.eatery_order_contact_check(p_mode text, p_contact jsonb)
  RETURNS jsonb
  LANGUAGE plpgsql
  IMMUTABLE
  SET search_path = public, pg_temp
AS $fn$
DECLARE
  v_phone text; v_note text; v_d jsonb; v_out jsonb;
  v_kind text; v_name text; v_street text; v_building text; v_district text; v_floor text; v_flat text; v_dir text; v_call text;
  v_lat numeric; v_lng numeric;
BEGIN
  IF p_mode IS NULL OR p_mode NOT IN ('pickup','delivery') OR p_contact IS NULL OR jsonb_typeof(p_contact) IS DISTINCT FROM 'object' THEN
    RETURN NULL;
  END IF;
  IF EXISTS (SELECT 1 FROM jsonb_object_keys(p_contact) k WHERE k NOT IN ('phone','note','delivery')) THEN
    RETURN NULL;
  END IF;
  v_phone := public.eatery_order_text(p_contact -> 'phone', 20, true);
  IF v_phone IS NULL OR v_phone !~ '^\+[1-9][0-9]{7,14}$' THEN
    RETURN NULL;
  END IF;
  v_note := public.eatery_order_text(p_contact -> 'note', 200, false);
  IF v_note IS NULL THEN
    RETURN NULL;
  END IF;
  v_d := p_contact -> 'delivery';
  IF p_mode = 'pickup' THEN
    IF v_d IS NOT NULL AND jsonb_typeof(v_d) IS DISTINCT FROM 'null' THEN
      RETURN NULL;
    END IF;
    RETURN jsonb_build_object('phone', v_phone, 'note', NULLIF(v_note, ''), 'delivery', NULL);
  END IF;
  IF jsonb_typeof(v_d) IS DISTINCT FROM 'object'
     OR EXISTS (SELECT 1 FROM jsonb_object_keys(v_d) k WHERE k NOT IN ('kind','name','street','building','district','floor','flat','directions','call_phone','lat','lng')) THEN
    RETURN NULL;
  END IF;
  v_kind := public.eatery_order_text(v_d -> 'kind', 10, false);
  IF v_kind IS NULL OR v_kind NOT IN ('', 'home', 'work', 'other') THEN
    RETURN NULL;
  END IF;
  v_kind := COALESCE(NULLIF(v_kind, ''), 'other');
  v_name     := public.eatery_order_text(v_d -> 'name', 30, v_kind = 'other');
  v_street   := public.eatery_order_text(v_d -> 'street', 100, true);
  v_building := public.eatery_order_text(v_d -> 'building', 100, true);
  v_district := public.eatery_order_text(v_d -> 'district', 100, true);
  v_floor    := public.eatery_order_text(v_d -> 'floor', 10, false);
  v_flat     := public.eatery_order_text(v_d -> 'flat', 10, false);
  v_dir      := public.eatery_order_text(v_d -> 'directions', 140, false);
  v_call     := public.eatery_order_text(v_d -> 'call_phone', 20, false);
  IF v_name IS NULL OR v_street IS NULL OR v_building IS NULL OR v_district IS NULL OR v_floor IS NULL OR v_flat IS NULL OR v_dir IS NULL OR v_call IS NULL THEN
    RETURN NULL;
  END IF;
  IF v_call <> '' AND v_call !~ '^\+[1-9][0-9]{7,14}$' THEN
    RETURN NULL;
  END IF;
  IF (v_d -> 'lat' IS NULL OR jsonb_typeof(v_d -> 'lat') = 'null') IS DISTINCT FROM (v_d -> 'lng' IS NULL OR jsonb_typeof(v_d -> 'lng') = 'null') THEN
    RETURN NULL;
  END IF;
  IF v_d -> 'lat' IS NOT NULL AND jsonb_typeof(v_d -> 'lat') <> 'null' THEN
    IF jsonb_typeof(v_d -> 'lat') IS DISTINCT FROM 'number' OR jsonb_typeof(v_d -> 'lng') IS DISTINCT FROM 'number' THEN
      RETURN NULL;
    END IF;
    v_lat := (v_d ->> 'lat')::numeric;
    v_lng := (v_d ->> 'lng')::numeric;
    IF v_lat NOT BETWEEN -90 AND 90 OR v_lng NOT BETWEEN -180 AND 180 THEN
      RETURN NULL;
    END IF;
    v_lat := round(v_lat, 6);
    v_lng := round(v_lng, 6);
  END IF;
  v_out := jsonb_build_object('kind', v_kind, 'name', NULLIF(v_name, ''), 'street', v_street, 'building', v_building, 'district', v_district,
                              'floor', NULLIF(v_floor, ''), 'flat', NULLIF(v_flat, ''), 'directions', NULLIF(v_dir, ''), 'call_phone', NULLIF(v_call, ''),
                              'lat', v_lat, 'lng', v_lng);
  RETURN jsonb_build_object('phone', v_phone, 'note', NULLIF(v_note, ''), 'delivery', v_out);
END
$fn$;

-- ─── (3b) place_eatery_order ────────────────────────────────────────────────
-- The checks and their ORDER are create_eatery_order's (20261249): not_authenticated, partner, order_method, hours, adult_only,
-- order_requires_account, mode, items, lines, currency. New: request id (first), the replay answer, p_expected shape, the price check
-- BEFORE any insert, and the automatic decision after the rate cap.
CREATE OR REPLACE FUNCTION public.place_eatery_order(p_partner uuid, p_items jsonb, p_mode text, p_request_id uuid, p_expected jsonb, p_contact jsonb DEFAULT NULL)
  RETURNS jsonb
  LANGUAGE plpgsql
  VOLATILE
  SECURITY DEFINER
  SET search_path = public, pg_temp
AS $fn$
DECLARE
  c_alpha constant text := '23456789ABCDEFGHJKLMNPQRSTUVWXYZ';
  v_uid     uuid := auth.uid();
  v_partner record;
  v_found   int;
  v_lines   jsonb;
  v_total   numeric;
  v_ncur    int;
  v_cur     text;
  v_user_n  int;
  v_part_n  int;
  v_guest   boolean := public.is_anonymous_session();
  v_dob     date;
  v_gate    text;
  v_code    text;
  v_b       bytea;
  v_bits    bigint;
  v_i       int;
  v_try     int := 0;
  v_expires timestamptz;
  v_done    boolean := false;
  v_test    boolean;
  v_bad     int;
  v_prev    record;
  v_oid     uuid;
  v_result  text;
  v_contact jsonb;
  v_send_id bigint;
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION USING ERRCODE = 'P0001', MESSAGE = 'not_authenticated';
  END IF;
  IF p_request_id IS NULL THEN
    RAISE EXCEPTION USING ERRCODE = 'P0001', MESSAGE = 'invalid_request_id';
  END IF;

  -- One caller at a time (the same key create_eatery_order uses for its cap), so a repeated request id cannot race itself.
  PERFORM pg_advisory_xact_lock(hashtext('eatery_orders:user:' || v_uid::text));

  -- Same caller + same request id = the first answer again, whatever has changed since (hours, cap, prices).
  SELECT o.code, o.lines, o.total, o.currency, o.expires_at, o.auto_result, s.state AS send_state INTO v_prev
    FROM public.eatery_orders o LEFT JOIN public.eatery_order_sends s ON s.order_id = o.id
   WHERE o.created_by = v_uid AND o.request_id = p_request_id;
  IF FOUND THEN
    RETURN jsonb_build_object('code', v_prev.code, 'lines', v_prev.lines, 'total', v_prev.total, 'currency', v_prev.currency, 'expires_at', v_prev.expires_at,
                              'auto', v_prev.auto_result = 'auto', 'reason', CASE WHEN v_prev.auto_result = 'auto' THEN NULL ELSE v_prev.auto_result END,
                              'send_state', v_prev.send_state, 'replay', true);
  END IF;

  v_test := public.is_previewer() OR public.is_order_tester(v_uid);

  SELECT p.id, p.is_active, p.order_requires_account, p.adult_only, p.order_method, p.opening_hours, p.closed_on, p.auto_order_enabled INTO v_partner
    FROM public.eatery_partners p WHERE p.id = p_partner;
  IF NOT FOUND OR NOT (v_partner.is_active OR public.is_previewer()) THEN
    RAISE EXCEPTION USING ERRCODE = 'P0001', MESSAGE = 'partner_unavailable';
  END IF;

  IF v_partner.order_method IS DISTINCT FROM 'whatsapp' THEN
    RAISE EXCEPTION USING ERRCODE = 'P0001', MESSAGE = 'order_not_supported';
  END IF;

  IF public.eatery_open_at(v_partner.opening_hours, v_partner.closed_on, now()) IS NOT DISTINCT FROM false THEN
    RAISE EXCEPTION USING ERRCODE = 'P0001', MESSAGE = 'eatery_closed';
  END IF;

  IF v_partner.adult_only THEN
    IF v_guest THEN
      RAISE EXCEPTION USING ERRCODE = 'P0001', MESSAGE = 'adult_only', DETAIL = 'guest';
    END IF;
    SELECT pr.date_of_birth INTO v_dob FROM public.profiles pr WHERE pr.id = v_uid;
    v_gate := public.eatery_order_age_gate(v_dob, (now() AT TIME ZONE 'Europe/Nicosia')::date);
    IF v_gate IS NOT NULL THEN
      RAISE EXCEPTION USING ERRCODE = 'P0001', MESSAGE = 'adult_only', DETAIL = v_gate;
    END IF;
  END IF;

  IF v_partner.order_requires_account AND public.is_anonymous_session() THEN
    RAISE EXCEPTION USING ERRCODE = 'P0001', MESSAGE = 'order_requires_account';
  END IF;

  IF p_mode IS NOT NULL AND p_mode NOT IN ('pickup','delivery') THEN
    RAISE EXCEPTION USING ERRCODE = 'P0001', MESSAGE = 'invalid_mode';
  END IF;

  IF p_items IS NULL OR jsonb_typeof(p_items) IS DISTINCT FROM 'array' OR jsonb_array_length(p_items) NOT BETWEEN 1 AND 30 THEN
    RAISE EXCEPTION USING ERRCODE = 'P0001', MESSAGE = 'invalid_items';
  END IF;
  IF EXISTS (
       SELECT 1 FROM jsonb_array_elements(p_items) e
        WHERE jsonb_typeof(e) IS DISTINCT FROM 'object'
           OR jsonb_typeof(e -> 'item_id') IS DISTINCT FROM 'number'
           OR jsonb_typeof(e -> 'qty') IS DISTINCT FROM 'number'
           OR (e ->> 'item_id') !~ '^[0-9]{1,15}$'
           OR CASE WHEN (e ->> 'qty') ~ '^[0-9]{1,2}$' THEN (e ->> 'qty')::int NOT BETWEEN 1 AND 99 ELSE true END)
  THEN
    RAISE EXCEPTION USING ERRCODE = 'P0001', MESSAGE = 'invalid_items';
  END IF;
  IF EXISTS (
       SELECT 1 FROM jsonb_array_elements(p_items) e
        WHERE e ? 'opts'
          AND CASE WHEN jsonb_typeof(e -> 'opts') IS DISTINCT FROM 'array' THEN true
                   WHEN jsonb_array_length(e -> 'opts') NOT BETWEEN 1 AND 20 THEN true
                   WHEN EXISTS (SELECT 1 FROM jsonb_array_elements(e -> 'opts') o
                                 WHERE jsonb_typeof(o) IS DISTINCT FROM 'object'
                                    OR jsonb_typeof(o -> 'id') IS DISTINCT FROM 'number'
                                    OR jsonb_typeof(o -> 'qty') IS DISTINCT FROM 'number'
                                    OR (o ->> 'id') !~ '^[0-9]{1,15}$'
                                    OR CASE WHEN (o ->> 'qty') ~ '^[0-9]{1,2}$' THEN (o ->> 'qty')::int NOT BETWEEN 1 AND 10 ELSE true END)
                        THEN true
                   ELSE (SELECT count(DISTINCT (o ->> 'id')::bigint) FROM jsonb_array_elements(e -> 'opts') o) IS DISTINCT FROM jsonb_array_length(e -> 'opts')
              END)
  THEN
    RAISE EXCEPTION USING ERRCODE = 'P0001', MESSAGE = 'invalid_items';
  END IF;
  IF (SELECT count(DISTINCT (e ->> 'item_id')::bigint::text || ':' ||
                COALESCE((SELECT string_agg((o ->> 'id')::bigint::text || 'x' || (o ->> 'qty')::int::text, ',' ORDER BY (o ->> 'id')::bigint)
                            FROM jsonb_array_elements(CASE WHEN e ? 'opts' THEN e -> 'opts' ELSE '[]'::jsonb END) o), ''))
        FROM jsonb_array_elements(p_items) e) IS DISTINCT FROM jsonb_array_length(p_items) THEN
    RAISE EXCEPTION USING ERRCODE = 'P0001', MESSAGE = 'invalid_items';
  END IF;

  -- The basket the person SAW: {total, lines:[{item_id, qty, unit_price}], currency?}. Shape first, so no cast can raise.
  IF p_expected IS NULL OR jsonb_typeof(p_expected) IS DISTINCT FROM 'object'
     OR jsonb_typeof(p_expected -> 'total') IS DISTINCT FROM 'number' OR (p_expected ->> 'total') !~ '^[0-9]{1,8}(\.[0-9]{1,2})?$'
     OR jsonb_typeof(p_expected -> 'lines') IS DISTINCT FROM 'array' OR jsonb_array_length(p_expected -> 'lines') NOT BETWEEN 1 AND 30
     OR (p_expected ? 'currency' AND jsonb_typeof(p_expected -> 'currency') IS DISTINCT FROM 'string') THEN
    RAISE EXCEPTION USING ERRCODE = 'P0001', MESSAGE = 'invalid_expected';
  END IF;
  IF EXISTS (
       SELECT 1 FROM jsonb_array_elements(p_expected -> 'lines') e
        WHERE jsonb_typeof(e) IS DISTINCT FROM 'object'
           OR jsonb_typeof(e -> 'item_id') IS DISTINCT FROM 'number' OR (e ->> 'item_id') !~ '^[0-9]{1,15}$'
           OR jsonb_typeof(e -> 'qty') IS DISTINCT FROM 'number' OR (e ->> 'qty') !~ '^[0-9]{1,2}$'
           OR jsonb_typeof(e -> 'unit_price') IS DISTINCT FROM 'number' OR (e ->> 'unit_price') !~ '^[0-9]{1,8}(\.[0-9]{1,2})?$')
  THEN
    RAISE EXCEPTION USING ERRCODE = 'P0001', MESSAGE = 'invalid_expected';
  END IF;

  SELECT count(*),
         jsonb_agg(z.line ORDER BY z.ord),
         sum(z.qty * z.unit),
         count(DISTINCT z.currency),
         min(z.currency)
    INTO v_found, v_lines, v_total, v_ncur, v_cur
    FROM (SELECT x.ord, x.qty, m.currency, m.price + ox.extra AS unit,
                 CASE WHEN x.opts IS NULL
                      THEN jsonb_build_object('item_id', m.id, 'name', m.name, 'qty', x.qty, 'unit_price', m.price)
                      ELSE jsonb_build_object('item_id', m.id, 'name', m.name, 'qty', x.qty, 'unit_price', m.price + ox.extra,
                                              'base_price', m.price, 'options', ox.opts, 'detail', ox.detail)
                 END AS line
            FROM (SELECT (e ->> 'item_id')::bigint AS item_id, (e ->> 'qty')::int AS qty, e -> 'opts' AS opts, t.ord
                    FROM jsonb_array_elements(p_items) WITH ORDINALITY AS t(e, ord)) x
            JOIN public.eatery_menu_items m
              ON m.id = x.item_id AND m.partner_id = p_partner AND m.is_available AND m.price IS NOT NULL
           CROSS JOIN LATERAL (
                 SELECT COALESCE(sum(CASE WHEN io.kind = 'extra' THEN io.price * r.qty END), 0) AS extra,
                        jsonb_agg(jsonb_build_object('option_id', io.id, 'kind', io.kind, 'name', io.message_tr, 'qty', r.qty, 'price', io.price)
                                  ORDER BY (io.kind = 'extra'), io.sort_order, io.id) AS opts,
                        string_agg(CASE WHEN io.kind = 'remove' THEN io.message_tr
                                        WHEN r.qty = 1 THEN '+ekstra ' || io.message_tr
                                        ELSE '+' || r.qty::text || ' ekstra ' || io.message_tr END,
                                   ', ' ORDER BY (io.kind = 'extra'), io.sort_order, io.id) AS detail
                   FROM (SELECT (o ->> 'id')::bigint AS id, (o ->> 'qty')::int AS qty FROM jsonb_array_elements(x.opts) o) r
                   JOIN public.eatery_item_options io
                     ON io.id = r.id AND io.item_id = m.id AND io.is_available AND (io.kind = 'remove' OR io.price IS NOT NULL)) ox) z;
  IF v_found IS DISTINCT FROM jsonb_array_length(p_items) THEN
    RAISE EXCEPTION USING ERRCODE = 'P0001', MESSAGE = 'item_unavailable';
  END IF;
  SELECT count(*) INTO v_bad
    FROM (SELECT (e ->> 'item_id')::bigint AS item_id, (o ->> 'id')::bigint AS id
            FROM jsonb_array_elements(p_items) e CROSS JOIN LATERAL jsonb_array_elements(e -> 'opts') o) r
    LEFT JOIN public.eatery_item_options io
      ON io.id = r.id AND io.item_id = r.item_id AND io.is_available AND (io.kind = 'remove' OR io.price IS NOT NULL)
   WHERE io.id IS NULL;
  IF v_bad > 0 THEN
    RAISE EXCEPTION USING ERRCODE = 'P0001', MESSAGE = 'option_unavailable';
  END IF;
  SELECT count(*) INTO v_bad
    FROM (SELECT (o ->> 'id')::bigint AS id, (o ->> 'qty')::int AS qty
            FROM jsonb_array_elements(p_items) e CROSS JOIN LATERAL jsonb_array_elements(e -> 'opts') o) r
    JOIN public.eatery_item_options io ON io.id = r.id
   WHERE r.qty > io.max_qty OR (io.kind = 'remove' AND r.qty <> 1);
  IF v_bad > 0 THEN
    RAISE EXCEPTION USING ERRCODE = 'P0001', MESSAGE = 'invalid_items';
  END IF;
  IF v_ncur IS DISTINCT FROM 1 THEN
    RAISE EXCEPTION USING ERRCODE = 'P0001', MESSAGE = 'mixed_currency';
  END IF;
  v_total := round(v_total, 2);
  IF v_total > 99999999.99 THEN
    RAISE EXCEPTION USING ERRCODE = 'P0001', MESSAGE = 'invalid_items';
  END IF;

  -- Price check, BEFORE any insert and before the cap is counted: the basket the person saw must be the basket the database prices.
  IF round((p_expected ->> 'total')::numeric, 2) IS DISTINCT FROM v_total
     OR (p_expected ? 'currency' AND (p_expected ->> 'currency') IS DISTINCT FROM v_cur)
     OR jsonb_array_length(p_expected -> 'lines') IS DISTINCT FROM jsonb_array_length(v_lines)
     OR EXISTS (
          SELECT 1
            FROM jsonb_array_elements(v_lines) WITH ORDINALITY a(l, i)
            JOIN jsonb_array_elements(p_expected -> 'lines') WITH ORDINALITY b(l, i) USING (i)
           WHERE (a.l ->> 'item_id')::bigint IS DISTINCT FROM (b.l ->> 'item_id')::bigint
              OR (a.l ->> 'qty')::int IS DISTINCT FROM (b.l ->> 'qty')::int
              OR (a.l ->> 'unit_price')::numeric IS DISTINCT FROM (b.l ->> 'unit_price')::numeric) THEN
    RAISE EXCEPTION USING ERRCODE = 'P0001', MESSAGE = 'prices_changed';
  END IF;

  -- Rate limits: the SAME 5-per-hour cap as create_eatery_order, under the same two locks (user first, then partner).
  PERFORM pg_advisory_xact_lock(hashtext('eatery_orders:user:' || v_uid::text));
  PERFORM pg_advisory_xact_lock(hashtext('eatery_orders:partner:' || p_partner::text));
  SELECT count(*) INTO v_user_n FROM public.eatery_orders WHERE created_by = v_uid AND created_at > now() - interval '1 hour';
  IF v_user_n >= 5 THEN
    RAISE EXCEPTION USING ERRCODE = 'P0001', MESSAGE = 'rate_limited', DETAIL = 'user';
  END IF;
  SELECT count(*) INTO v_part_n FROM public.eatery_orders WHERE partner_id = p_partner AND created_as_guest AND NOT is_test AND created_at > now() - interval '1 hour';
  IF v_guest AND v_part_n >= 60 THEN
    RAISE EXCEPTION USING ERRCODE = 'P0001', MESSAGE = 'rate_limited', DETAIL = 'partner';
  END IF;

  -- The automatic decision. The first failing condition names the reason; the order is made either way.
  IF v_guest THEN
    v_result := 'guest';
  ELSIF p_contact IS NULL THEN
    v_result := 'no_contact';
  ELSIF NOT COALESCE(v_partner.auto_order_enabled, false) THEN
    v_result := 'partner_off';
  ELSIF NOT EXISTS (SELECT 1 FROM public.eatery_order_recipients r WHERE r.partner_id = p_partner) THEN
    v_result := 'no_recipient';
  ELSIF NOT EXISTS (SELECT 1 FROM public.data_jobs d WHERE d.key = 'eatery-order-send' AND NOT d.paused) THEN
    v_result := 'global_off';
  ELSIF p_mode IS NULL THEN
    v_result := 'mode_required';
  ELSE
    v_contact := public.eatery_order_contact_check(p_mode, p_contact);
    IF v_contact IS NULL THEN
      v_result := 'contact_invalid';
    ELSIF (SELECT count(*) FROM public.eatery_orders o WHERE o.created_by = v_uid AND o.auto_result = 'auto' AND o.created_at > now() - interval '1 hour') >= 3 THEN
      v_result := 'auto_limit';
    ELSIF EXISTS (SELECT 1 FROM public.eatery_orders o JOIN public.eatery_order_sends s ON s.order_id = o.id
                   WHERE o.created_by = v_uid AND o.status = 'sent' AND o.created_at > now() - interval '30 minutes'
                     AND s.confirmed_at IS NULL AND s.state IN ('sending','accepted','unknown','sent','delivered','read')) THEN
      v_result := 'unconfirmed_open';
    ELSE
      v_result := 'auto';
    END IF;
  END IF;

  WHILE NOT v_done AND v_try < 5 LOOP
    v_try := v_try + 1;
    v_b := decode(replace(gen_random_uuid()::text, '-', ''), 'hex');
    v_bits := ((((get_byte(v_b, 0)::bigint * 256 + get_byte(v_b, 1)) * 256 + get_byte(v_b, 2)) * 256 + get_byte(v_b, 3)) * 256 + get_byte(v_b, 10));
    v_code := '';
    FOR v_i IN 0..7 LOOP
      v_code := v_code || substr(c_alpha, ((v_bits >> (5 * (7 - v_i))) & 31)::int + 1, 1);
    END LOOP;
    BEGIN
      INSERT INTO public.eatery_orders (code, partner_id, lines, total, currency, created_by, client_id, created_as_guest, is_test, fulfilment, request_id, auto_result)
      VALUES (v_code, p_partner, v_lines, v_total, v_cur, v_uid, NULL, v_guest, v_test, p_mode, p_request_id, v_result)
      RETURNING id, expires_at INTO v_oid, v_expires;
      v_done := true;
    EXCEPTION WHEN unique_violation THEN
      v_done := false;
    END;
  END LOOP;
  IF NOT v_done THEN
    RAISE EXCEPTION USING ERRCODE = 'P0001', MESSAGE = 'code_generation_failed';
  END IF;

  IF v_result = 'auto' THEN
    INSERT INTO public.eatery_order_contacts (order_id, phone, note, delivery)
    VALUES (v_oid, v_contact ->> 'phone', v_contact ->> 'note', CASE WHEN jsonb_typeof(v_contact -> 'delivery') = 'object' THEN v_contact -> 'delivery' END);
    INSERT INTO public.eatery_order_sends (order_id) VALUES (v_oid) RETURNING id INTO v_send_id;
  END IF;

  RETURN jsonb_build_object('code', v_code, 'lines', v_lines, 'total', v_total, 'currency', v_cur, 'expires_at', v_expires,
                            'auto', v_result = 'auto', 'reason', CASE WHEN v_result = 'auto' THEN NULL ELSE v_result END,
                            'send_state', CASE WHEN v_result = 'auto' THEN 'sending' END, 'replay', false);
END;
$fn$;

-- ─── (3c) eatery_order_fallback ─────────────────────────────────────────────
CREATE OR REPLACE FUNCTION public.eatery_order_fallback(p_code text)
  RETURNS jsonb
  LANGUAGE plpgsql
  VOLATILE
  SECURITY DEFINER
  SET search_path = public, pg_temp
AS $fn$
DECLARE
  v_uid uuid := auth.uid();
  v_c   text;
  v_sid bigint;
  v_st  text;
  v_cl  timestamptz;
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION USING ERRCODE = 'P0001', MESSAGE = 'not_authenticated';
  END IF;
  IF p_code IS NULL OR length(p_code) > 40 THEN
    RETURN jsonb_build_object('status', 'not_found');
  END IF;
  v_c := upper(regexp_replace(p_code, '[-\s]', '', 'g'));
  IF v_c !~ '^[23456789ABCDEFGHJKLMNPQRSTUVWXYZ]{8}$' THEN
    RETURN jsonb_build_object('status', 'not_found');
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.eatery_orders o WHERE o.code = v_c AND o.created_by = v_uid) THEN
    RETURN jsonb_build_object('status', 'not_found');
  END IF;
  SELECT s.id, s.state, s.claimed_at INTO v_sid, v_st, v_cl
    FROM public.eatery_order_sends s JOIN public.eatery_orders o ON o.id = s.order_id
   WHERE o.code = v_c AND o.created_by = v_uid FOR UPDATE OF s;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('status', 'not_automatic');
  END IF;
  IF v_st IN ('failed', 'fallback', 'expired') THEN
    RETURN jsonb_build_object('status', 'fallback', 'changed', false, 'send_state', v_st);
  END IF;
  -- Not before Meta may have taken it: accepted / sent / delivered / read, or an attempt in flight right now (an 'unknown' send keeps its state while the resend claim sets claimed_at, so it counts too).
  IF v_st IN ('accepted', 'sent', 'delivered', 'read') OR (v_st IN ('sending', 'unknown') AND v_cl IS NOT NULL AND v_cl > now() - interval '30 seconds') THEN
    RETURN jsonb_build_object('status', 'too_late', 'send_state', v_st);
  END IF;
  UPDATE public.eatery_order_sends SET state = 'fallback', error_code = COALESCE(error_code, 'customer_fallback') WHERE id = v_sid;
  DELETE FROM public.eatery_order_contacts WHERE order_id = (SELECT order_id FROM public.eatery_order_sends WHERE id = v_sid);
  RETURN jsonb_build_object('status', 'fallback', 'changed', true, 'send_state', 'fallback');
END;
$fn$;

-- ─── (3d) my_eatery_orders: the 20261193 body + send_state, delivered_at, confirmed_at ──
CREATE OR REPLACE FUNCTION public.my_eatery_orders()
  RETURNS jsonb
  LANGUAGE plpgsql
  STABLE
  SECURITY DEFINER
  SET search_path = public, pg_temp
AS $fn$
DECLARE
  v_uid uuid := auth.uid();
  v_res jsonb;
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION USING ERRCODE = 'P0001', MESSAGE = 'not_authenticated';
  END IF;
  SELECT COALESCE(jsonb_agg(x.j ORDER BY x.created_at DESC, x.code), '[]'::jsonb) INTO v_res
    FROM (SELECT o.created_at, o.code,
                 jsonb_build_object(
                   'code',           o.code,
                   'partner_id',     o.partner_id,
                   'partner_name',   p.name,
                   'total',          o.total,
                   'currency',       o.currency,
                   'created_at',     o.created_at,
                   'fulfilment',     o.fulfilment,
                   'order_status',   o.status,
                   'status_at',      o.status_at,
                   'cancel_reason',  o.cancel_reason,
                   'is_test',        o.is_test,
                   'status_enabled', p.order_status_enabled,
                   'status_open',    (now() < o.created_at + interval '12 hours' AND o.status NOT IN ('on_the_way','ready','cancelled')),
                   'notify_set',     (o.notify_token IS NOT NULL),
                   'send_state',     s.state,
                   'delivered_at',   s.delivered_at,
                   'confirmed_at',   s.confirmed_at) AS j
            FROM public.eatery_orders o
            JOIN public.eatery_partners p ON p.id = o.partner_id
            LEFT JOIN public.eatery_order_sends s ON s.order_id = o.id
           WHERE o.created_by = v_uid AND o.created_at > now() - interval '24 hours'
           ORDER BY o.created_at DESC, o.code
           LIMIT 20) x;
  RETURN v_res;
END;
$fn$;

-- ─── (3e) the admin switch ──────────────────────────────────────────────────
CREATE OR REPLACE FUNCTION public.admin_set_eatery_auto_order(p_partner uuid, p_enabled boolean, p_wa text DEFAULT NULL)
  RETURNS jsonb
  LANGUAGE plpgsql
  VOLATILE
  SECURITY DEFINER
  SET search_path = public, pg_temp
AS $fn$
DECLARE
  v_wa     text;
  v_old    text;
  v_was_on boolean;
  v_masked text;
BEGIN
  IF NOT public.is_admin() OR public.is_anonymous_session() THEN
    RAISE EXCEPTION 'NOT_ADMIN' USING ERRCODE = '42501';
  END IF;
  IF p_partner IS NULL OR p_enabled IS NULL THEN
    RAISE EXCEPTION 'BAD_ARGS' USING ERRCODE = 'P0001';
  END IF;
  SELECT p.auto_order_enabled INTO v_was_on FROM public.eatery_partners p WHERE p.id = p_partner FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'NOT_FOUND' USING ERRCODE = 'P0001';
  END IF;
  -- Owner only: any number (set or change, even the same one, so a non-owner learns nothing about the stored one) and the switch going on.
  -- Switching OFF needs only the admin check above. The trigger on eatery_partners repeats the switch rule for every other path.
  IF (p_wa IS NOT NULL OR (p_enabled AND NOT COALESCE(v_was_on, false))) AND NOT public.ada_is_owner() THEN
    RAISE EXCEPTION 'owner_only' USING ERRCODE = '42501';
  END IF;
  IF p_wa IS NOT NULL THEN
    v_wa := regexp_replace(p_wa, '[\s().-]', '', 'g');
    IF v_wa !~ '^\+[1-9][0-9]{7,14}$' THEN
      RAISE EXCEPTION 'BAD_NUMBER' USING ERRCODE = 'P0001';
    END IF;
  END IF;
  SELECT r.wa_e164 INTO v_old FROM public.eatery_order_recipients r WHERE r.partner_id = p_partner FOR UPDATE;
  IF p_enabled AND v_old IS NULL AND v_wa IS NULL THEN
    RAISE EXCEPTION 'NO_RECIPIENT' USING ERRCODE = 'P0001';
  END IF;
  IF v_wa IS NOT NULL THEN
    INSERT INTO public.eatery_order_recipients AS r (partner_id, wa_e164, fail_streak, updated_at, updated_by)
    VALUES (p_partner, v_wa, 0, now(), auth.uid())
    ON CONFLICT (partner_id) DO UPDATE
      SET wa_e164 = excluded.wa_e164,
          fail_streak = CASE WHEN r.wa_e164 IS DISTINCT FROM excluded.wa_e164 THEN 0 ELSE r.fail_streak END,
          updated_at = now(), updated_by = auth.uid();
    IF v_old IS DISTINCT FROM v_wa THEN
      INSERT INTO private.admin_audit (actor_id, action, target_kind, target_ref, detail)
      VALUES (auth.uid(), CASE WHEN v_old IS NULL THEN 'eatery_auto_order_number_set' ELSE 'eatery_auto_order_number_changed' END, 'partner', 'eatery:' || p_partner::text,
              jsonb_build_object('kind', 'admin',
                                 'from_masked', CASE WHEN v_old IS NULL THEN NULL ELSE left(v_old, 3) || ' ••• •• ' || right(v_old, 2) END,
                                 'wa_masked', left(v_wa, 3) || ' ••• •• ' || right(v_wa, 2)));
    END IF;
  END IF;
  IF p_enabled AND NOT COALESCE(v_was_on, false) THEN
    UPDATE public.eatery_order_recipients SET fail_streak = 0, updated_at = now(), updated_by = auth.uid() WHERE partner_id = p_partner;
  END IF;
  UPDATE public.eatery_partners SET auto_order_enabled = p_enabled WHERE id = p_partner;
  SELECT CASE WHEN r.wa_e164 IS NULL THEN NULL ELSE left(r.wa_e164, 3) || ' ••• •• ' || right(r.wa_e164, 2) END INTO v_masked
    FROM public.eatery_order_recipients r WHERE r.partner_id = p_partner;
  RETURN jsonb_build_object('partner_id', p_partner, 'enabled', p_enabled, 'wa_masked', v_masked);
END;
$fn$;

CREATE OR REPLACE FUNCTION public.admin_eatery_auto_orders()
  RETURNS jsonb
  LANGUAGE plpgsql
  STABLE
  SECURITY DEFINER
  SET search_path = public, pg_temp
AS $fn$
DECLARE
  v_can boolean;
BEGIN
  IF NOT public.is_admin() OR public.is_anonymous_session() THEN
    RAISE EXCEPTION 'NOT_ADMIN' USING ERRCODE = '42501';
  END IF;
  v_can := public.ada_is_owner();
  RETURN COALESCE((
    SELECT jsonb_agg(jsonb_build_object('partner_id', p.id, 'name', p.name, 'is_active', p.is_active, 'order_method', p.order_method,
                                        'enabled', p.auto_order_enabled, 'has_recipient', r.partner_id IS NOT NULL,
                                        'wa_masked', CASE WHEN r.wa_e164 IS NULL THEN NULL ELSE left(r.wa_e164, 3) || ' ••• •• ' || right(r.wa_e164, 2) END,
                                        'fail_streak', COALESCE(r.fail_streak, 0), 'can_switch_on', v_can)
                     ORDER BY p.name, p.id)
      FROM public.eatery_partners p LEFT JOIN public.eatery_order_recipients r ON r.partner_id = p.id), '[]'::jsonb);
END;
$fn$;

-- ─── (4a) the one admin-alert writer (owner only) ───────────────────────────
-- Text is a fixed phrase + an order code and a restaurant name; never a phone, address or note. One in-app row and one push per admin.
CREATE OR REPLACE FUNCTION public.eatery_order_admin_alert(p_body text)
  RETURNS integer
  LANGUAGE plpgsql
  VOLATILE
  SECURITY DEFINER
  SET search_path = public, pg_temp
AS $fn$
DECLARE
  r   record;
  req bigint;
  n   integer := 0;
  ttl constant text := 'WhatsApp orders';
BEGIN
  FOR r IN SELECT id, push_token FROM public.profiles WHERE role = 'admin' LOOP
    INSERT INTO public.notifications (user_id, title, body, type) VALUES (r.id, ttl, left(p_body, 300), 'admin_alert');
    req := NULL;
    BEGIN
      IF r.push_token IS NOT NULL THEN
        SELECT net.http_post(
          url     := 'https://exp.host/--/api/v2/push/send',
          body    := jsonb_build_object('to', r.push_token, 'title', ttl, 'body', left(p_body, 300), 'sound', 'default',
                       'data', jsonb_build_object('screen', 'admin')),
          headers := jsonb_build_object('Content-Type', 'application/json')) INTO req;
      END IF;
    EXCEPTION WHEN OTHERS THEN
      req := NULL;
    END;
    BEGIN
      INSERT INTO public.push_log (user_id, kind, request_id) VALUES (r.id, 'eatery_order_alert', req);
    EXCEPTION WHEN OTHERS THEN
      NULL;
    END;
    n := n + 1;
  END LOOP;
  RETURN n;
END;
$fn$;

-- ─── (4b) the sweep, the due check (owner only) ─────────────────────────────
-- Due for an HTTP call: the global switch is on, the send is inside its 15-minute life, under 2 attempts, and either never claimed
-- (the wake was lost: older than 20 s) or claimed more than 90 s ago and still sending / unknown.
CREATE OR REPLACE FUNCTION public.eatery_order_send_due_ids()
  RETURNS SETOF bigint
  LANGUAGE sql
  STABLE
  SECURITY DEFINER
  SET search_path = public, pg_temp
AS $fn$
  SELECT s.id
    FROM public.eatery_order_sends s
   WHERE EXISTS (SELECT 1 FROM public.data_jobs d WHERE d.key = 'eatery-order-send' AND NOT d.paused)
     AND s.attempts < 2
     AND s.created_at > now() - interval '15 minutes'
     AND ((s.state = 'sending' AND s.attempts = 0 AND s.created_at < now() - interval '20 seconds')
       OR (s.state IN ('sending', 'unknown') AND s.attempts >= 1 AND s.claimed_at < now() - interval '90 seconds'))
   ORDER BY s.id
   LIMIT 20
$fn$;

CREATE OR REPLACE FUNCTION public.eatery_order_send_due()
  RETURNS boolean
  LANGUAGE sql
  STABLE
  SECURITY DEFINER
  SET search_path = public, pg_temp
AS $fn$
  SELECT EXISTS (SELECT 1 FROM public.eatery_order_send_due_ids())
$fn$;

CREATE OR REPLACE FUNCTION public.eatery_order_send_sweep()
  RETURNS integer
  LANGUAGE plpgsql
  VOLATILE
  SECURITY DEFINER
  SET search_path = public, pg_temp
AS $fn$
DECLARE
  r record;
  n integer := 0;
BEGIN
  -- 1. Past the 15-minute life and never delivered: expired, contact erased.
  FOR r IN SELECT s.id, s.order_id FROM public.eatery_order_sends s
            WHERE s.state IN ('sending', 'accepted', 'unknown', 'sent') AND s.created_at < now() - interval '15 minutes'
            ORDER BY s.id FOR UPDATE OF s SKIP LOCKED LOOP
    UPDATE public.eatery_order_sends SET state = 'expired', error_code = COALESCE(error_code, 'ttl'), failed_at = now() WHERE id = r.id;
    DELETE FROM public.eatery_order_contacts WHERE order_id = r.order_id;
    n := n + 1;
  END LOOP;
  -- 2. Five minutes and not delivered: tell the admins once.
  FOR r IN SELECT s.id, o.code, p.name FROM public.eatery_order_sends s
             JOIN public.eatery_orders o ON o.id = s.order_id JOIN public.eatery_partners p ON p.id = o.partner_id
            WHERE s.state IN ('sending', 'accepted', 'unknown', 'sent') AND s.created_at < now() - interval '5 minutes' AND s.alerted_undelivered_at IS NULL
            ORDER BY s.id FOR UPDATE OF s SKIP LOCKED LOOP
    UPDATE public.eatery_order_sends SET alerted_undelivered_at = now() WHERE id = r.id;
    PERFORM public.eatery_order_admin_alert('Not delivered after 5 min: ' || r.code || ' · ' || r.name);
    n := n + 1;
  END LOOP;
  -- 3. Delivered, ten minutes, nobody confirmed: tell the admins once.
  FOR r IN SELECT s.id, o.code, p.name FROM public.eatery_order_sends s
             JOIN public.eatery_orders o ON o.id = s.order_id JOIN public.eatery_partners p ON p.id = o.partner_id
            WHERE s.state IN ('delivered', 'read') AND s.confirmed_at IS NULL AND o.status = 'sent'
              AND s.created_at < now() - interval '10 minutes' AND s.alerted_unconfirmed_at IS NULL
            ORDER BY s.id FOR UPDATE OF s SKIP LOCKED LOOP
    UPDATE public.eatery_order_sends SET alerted_unconfirmed_at = now() WHERE id = r.id;
    PERFORM public.eatery_order_admin_alert('Not confirmed after 10 min: ' || r.code || ' · ' || r.name);
    n := n + 1;
  END LOOP;
  RETURN n;
END;
$fn$;

-- ─── (4c) the wake (trigger function, owner only) ───────────────────────────
-- Never allowed to fail the order: a lost wake is picked up by the 1-minute sweep.
CREATE OR REPLACE FUNCTION public.eatery_order_send_wake()
  RETURNS trigger
  LANGUAGE plpgsql
  SECURITY DEFINER
  SET search_path = public, pg_temp
AS $fn$
BEGIN
  BEGIN
    PERFORM net.http_post(
      url     := 'https://jeihxnwqytnxtytgkzgf.supabase.co/functions/v1/eatery-order-send',
      headers := jsonb_build_object('Content-Type', 'application/json', 'Authorization', 'Bearer ' ||
                   (SELECT decrypted_secret FROM vault.decrypted_secrets WHERE name = 'novest_sync_key')),
      body    := jsonb_build_object('send_id', NEW.id),
      timeout_milliseconds := 60000);
  EXCEPTION WHEN OTHERS THEN
    NULL;
  END;
  RETURN NEW;
END;
$fn$;

DROP TRIGGER IF EXISTS eatery_order_sends_wake ON public.eatery_order_sends;
CREATE TRIGGER eatery_order_sends_wake AFTER INSERT ON public.eatery_order_sends
  FOR EACH ROW EXECUTE FUNCTION public.eatery_order_send_wake();

-- ─── (4d) for the edge functions (service_role only) ────────────────────────
-- Claim one send: compare-and-swap on attempts, so the wake and the sweep can never both send the same attempt.
-- Returns everything the function needs (the number it sends to included); NULL when nothing is claimable.
CREATE OR REPLACE FUNCTION public.eatery_order_send_claim(p_send_id bigint)
  RETURNS jsonb
  LANGUAGE plpgsql
  VOLATILE
  SECURITY DEFINER
  SET search_path = public, pg_temp
AS $fn$
DECLARE
  v_s  public.eatery_order_sends%ROWTYPE;
  v_o  public.eatery_orders%ROWTYPE;
  v_c  public.eatery_order_contacts%ROWTYPE;
  v_to text;
  v_nm text;
BEGIN
  IF p_send_id IS NULL THEN
    RETURN NULL;
  END IF;
  UPDATE public.eatery_order_sends s SET attempts = s.attempts + 1, claimed_at = now()
   WHERE s.id = p_send_id
     AND EXISTS (SELECT 1 FROM public.data_jobs d WHERE d.key = 'eatery-order-send' AND NOT d.paused)
     AND s.attempts < 2
     AND s.created_at > now() - interval '15 minutes'
     AND ((s.state = 'sending' AND s.attempts = 0)
       OR (s.state IN ('sending', 'unknown') AND s.attempts >= 1 AND s.claimed_at < now() - interval '90 seconds'))
  RETURNING s.* INTO v_s;
  IF NOT FOUND THEN
    RETURN NULL;
  END IF;
  SELECT * INTO v_o FROM public.eatery_orders WHERE id = v_s.order_id;
  SELECT * INTO v_c FROM public.eatery_order_contacts WHERE order_id = v_s.order_id;
  SELECT r.wa_e164 INTO v_to FROM public.eatery_order_recipients r WHERE r.partner_id = v_o.partner_id;
  SELECT p.name INTO v_nm FROM public.eatery_partners p WHERE p.id = v_o.partner_id;
  IF v_c.order_id IS NULL OR v_to IS NULL THEN
    UPDATE public.eatery_order_sends SET state = 'failed', error_code = CASE WHEN v_c.order_id IS NULL THEN 'no_contact' ELSE 'no_recipient' END, failed_at = now()
     WHERE id = v_s.id;
    DELETE FROM public.eatery_order_contacts WHERE order_id = v_s.order_id;
    RETURN NULL;
  END IF;
  RETURN jsonb_build_object('send_id', v_s.id, 'attempt', v_s.attempts, 'order_code', v_o.code, 'lines', v_o.lines, 'total', v_o.total,
                            'currency', v_o.currency, 'fulfilment', v_o.fulfilment, 'is_test', v_o.is_test, 'partner_name', v_nm,
                            'to', v_to, 'phone', v_c.phone, 'note', v_c.note, 'delivery', v_c.delivery, 'created_at', v_s.created_at);
END;
$fn$;

-- Record what the function or the webhook learned. Forward only (sending < unknown < accepted < sent < delivered < read); failed from
-- any live state before delivery; a terminal state (failed, fallback, expired) never moves. delivered / read erase the contact row and
-- reset the restaurant's failure streak. A recipient-side failure (p_recipient_side) counts toward the streak; the third switches the
-- restaurant's automatic orders off and tells the admins once. Returns {state, changed, auto_off}; never a number, name or address.
CREATE OR REPLACE FUNCTION public.eatery_order_send_result(p_send_id bigint, p_state text, p_error_code text DEFAULT NULL, p_recipient_side boolean DEFAULT false,
                                                           p_wamid text DEFAULT NULL, p_template text DEFAULT NULL)
  RETURNS jsonb
  LANGUAGE plpgsql
  VOLATILE
  SECURITY DEFINER
  SET search_path = public, pg_temp
AS $fn$
DECLARE
  v_s       public.eatery_order_sends%ROWTYPE;
  v_o       public.eatery_orders%ROWTYPE;
  v_cur     int;
  v_new     int;
  v_err     text := NULLIF(p_error_code, '');
  v_streak  int;
  v_off     boolean := false;
  v_name    text;
  v_changed boolean := false;
BEGIN
  IF p_state IS NULL OR p_state NOT IN ('accepted', 'unknown', 'sent', 'delivered', 'read', 'failed') THEN
    RAISE EXCEPTION USING ERRCODE = 'P0001', MESSAGE = 'invalid_state';
  END IF;
  IF v_err IS NOT NULL AND v_err !~ '^[A-Za-z0-9_.:-]{1,40}$' THEN
    v_err := 'bad_code';
  END IF;
  IF p_wamid IS NOT NULL AND p_wamid !~ '^[A-Za-z0-9._=+/-]{1,200}$' THEN
    RAISE EXCEPTION USING ERRCODE = 'P0001', MESSAGE = 'invalid_wamid';
  END IF;
  IF p_template IS NOT NULL AND p_template !~ '^[a-z0-9_]{1,64}$' THEN
    RAISE EXCEPTION USING ERRCODE = 'P0001', MESSAGE = 'invalid_template';
  END IF;
  SELECT * INTO v_s FROM public.eatery_order_sends WHERE id = p_send_id FOR UPDATE;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('state', NULL, 'changed', false, 'auto_off', false, 'status', 'not_found');
  END IF;
  SELECT * INTO v_o FROM public.eatery_orders WHERE id = v_s.order_id;

  IF p_wamid IS NOT NULL AND v_s.wamid IS DISTINCT FROM p_wamid THEN
    UPDATE public.eatery_order_sends
       SET wamid_first = COALESCE(wamid_first, p_wamid), wamid = p_wamid
     WHERE id = v_s.id;
  END IF;
  IF p_template IS NOT NULL AND v_s.template_name IS NULL THEN
    UPDATE public.eatery_order_sends SET template_name = p_template WHERE id = v_s.id;
  END IF;

  IF v_s.state IN ('failed', 'fallback', 'expired') THEN
    IF v_s.state = 'fallback' AND p_state IN ('accepted', 'sent', 'delivered', 'read') AND v_s.error_code IS DISTINCT FROM 'late_after_fallback' THEN
      UPDATE public.eatery_order_sends SET error_code = 'late_after_fallback' WHERE id = v_s.id;
    END IF;
    RETURN jsonb_build_object('state', v_s.state, 'changed', false, 'auto_off', false);
  END IF;

  v_cur := CASE v_s.state WHEN 'sending' THEN 0 WHEN 'unknown' THEN 1 WHEN 'accepted' THEN 2 WHEN 'sent' THEN 3 WHEN 'delivered' THEN 4 ELSE 5 END;

  IF p_state = 'failed' THEN
    IF v_cur >= 4 THEN
      RETURN jsonb_build_object('state', v_s.state, 'changed', false, 'auto_off', false);
    END IF;
    UPDATE public.eatery_order_sends SET state = 'failed', error_code = COALESCE(v_err, error_code, 'failed'), failed_at = now() WHERE id = v_s.id;
    DELETE FROM public.eatery_order_contacts WHERE order_id = v_s.order_id;
    IF p_recipient_side THEN
      UPDATE public.eatery_order_recipients SET fail_streak = fail_streak + 1, updated_at = now()
       WHERE partner_id = v_o.partner_id RETURNING fail_streak INTO v_streak;
      IF v_streak >= 3 THEN
        UPDATE public.eatery_partners SET auto_order_enabled = false WHERE id = v_o.partner_id AND auto_order_enabled RETURNING name INTO v_name;
        IF FOUND THEN
          v_off := true;
          PERFORM public.eatery_order_admin_alert('Automatic orders switched off after 3 failed deliveries in a row: ' || v_name);
        END IF;
      END IF;
    END IF;
    RETURN jsonb_build_object('state', 'failed', 'changed', true, 'auto_off', v_off);
  END IF;

  v_new := CASE p_state WHEN 'unknown' THEN 1 WHEN 'accepted' THEN 2 WHEN 'sent' THEN 3 WHEN 'delivered' THEN 4 ELSE 5 END;
  IF v_new > v_cur THEN
    UPDATE public.eatery_order_sends
       SET state = p_state,
           error_code = CASE WHEN p_state = 'unknown' THEN COALESCE(v_err, error_code) ELSE error_code END,
           accepted_at  = CASE WHEN v_new >= 2 THEN COALESCE(accepted_at, now()) ELSE accepted_at END,
           sent_at      = CASE WHEN v_new >= 3 THEN COALESCE(sent_at, now()) ELSE sent_at END,
           delivered_at = CASE WHEN v_new >= 4 THEN COALESCE(delivered_at, now()) ELSE delivered_at END,
           read_at      = CASE WHEN v_new >= 5 THEN COALESCE(read_at, now()) ELSE read_at END
     WHERE id = v_s.id;
    v_changed := true;
    IF v_new >= 4 THEN
      DELETE FROM public.eatery_order_contacts WHERE order_id = v_s.order_id;
      UPDATE public.eatery_order_recipients SET fail_streak = 0, updated_at = now() WHERE partner_id = v_o.partner_id AND fail_streak <> 0;
    END IF;
  END IF;
  RETURN jsonb_build_object('state', CASE WHEN v_changed THEN p_state ELSE v_s.state END, 'changed', v_changed, 'auto_off', false);
END;
$fn$;

-- Meta refused the template (not approved, paused, wrong category...): the order goes back to the customer's own WhatsApp.
-- Not the restaurant's fault, so the failure streak is untouched. One admin alert per template per hour.
CREATE OR REPLACE FUNCTION public.eatery_order_template_refused(p_send_id bigint, p_reason text, p_template text DEFAULT NULL)
  RETURNS jsonb
  LANGUAGE plpgsql
  VOLATILE
  SECURITY DEFINER
  SET search_path = public, pg_temp
AS $fn$
DECLARE
  v_s    public.eatery_order_sends%ROWTYPE;
  v_tpl  text;
  v_why  text := COALESCE(NULLIF(p_reason, ''), 'template_not_approved');
  v_alert boolean := false;
BEGIN
  IF v_why !~ '^[A-Za-z0-9_.:-]{1,40}$' THEN
    v_why := 'template_not_approved';
  END IF;
  IF p_template IS NOT NULL AND p_template !~ '^[a-z0-9_]{1,64}$' THEN
    RAISE EXCEPTION USING ERRCODE = 'P0001', MESSAGE = 'invalid_template';
  END IF;
  SELECT * INTO v_s FROM public.eatery_order_sends WHERE id = p_send_id FOR UPDATE;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('state', NULL, 'changed', false, 'alerted', false, 'status', 'not_found');
  END IF;
  IF v_s.state NOT IN ('sending', 'unknown') THEN
    RETURN jsonb_build_object('state', v_s.state, 'changed', false, 'alerted', false);
  END IF;
  v_tpl := COALESCE(v_s.template_name, p_template);
  UPDATE public.eatery_order_sends
     SET state = 'fallback', error_code = v_why, template_name = COALESCE(template_name, p_template)
   WHERE id = v_s.id;
  DELETE FROM public.eatery_order_contacts WHERE order_id = v_s.order_id;
  IF NOT EXISTS (SELECT 1 FROM public.eatery_order_sends x
                  WHERE x.template_name IS NOT DISTINCT FROM v_tpl AND x.alerted_template_at > now() - interval '1 hour') THEN
    UPDATE public.eatery_order_sends SET alerted_template_at = now() WHERE id = v_s.id;
    PERFORM public.eatery_order_admin_alert('WhatsApp template refused (' || COALESCE(v_tpl, 'unknown') || '): ' || v_why);
    v_alert := true;
  END IF;
  RETURN jsonb_build_object('state', 'fallback', 'changed', true, 'alerted', v_alert);
END;
$fn$;

-- The restaurant tapped "Siparişi aldık" in WhatsApp. The webhook gives the send id (the button payload) or the wamid it replied to,
-- plus the sender's WhatsApp id. Only the restaurant's own recipient number counts (digits compared); anything else is 'ignored'
-- and says nothing about why. A valid tap stamps confirmed_at, counts as delivery, and moves the order to 'received' the way
-- eatery_order_set_status would (same transition table, same event log, same customer push text), where that is allowed.
CREATE OR REPLACE FUNCTION public.eatery_order_confirm(p_send_id bigint DEFAULT NULL, p_wamid text DEFAULT NULL, p_sender text DEFAULT NULL)
  RETURNS jsonb
  LANGUAGE plpgsql
  VOLATILE
  SECURITY DEFINER
  SET search_path = public, pg_temp
AS $fn$
DECLARE
  v_s     public.eatery_order_sends%ROWTYPE;
  v_o     public.eatery_orders%ROWTYPE;
  v_wa    text;
  v_en    boolean;
  v_pname text;
  v_moved boolean := false;
  v_tok   text;
  v_lang  text;
  v_plang text;
  v_title text;
  v_text  text;
  v_req   bigint;
BEGIN
  IF (p_send_id IS NULL) = (p_wamid IS NULL) OR p_sender IS NULL OR length(p_sender) > 30 OR regexp_replace(p_sender, '\D', '', 'g') = '' THEN
    RETURN jsonb_build_object('status', 'ignored');
  END IF;
  IF p_wamid IS NOT NULL AND p_wamid !~ '^[A-Za-z0-9._=+/-]{1,200}$' THEN
    RETURN jsonb_build_object('status', 'ignored');
  END IF;
  SELECT * INTO v_s FROM public.eatery_order_sends
   WHERE (p_send_id IS NOT NULL AND id = p_send_id) OR (p_wamid IS NOT NULL AND (wamid = p_wamid OR wamid_first = p_wamid))
   ORDER BY id LIMIT 1 FOR UPDATE;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('status', 'ignored');
  END IF;
  SELECT * INTO v_o FROM public.eatery_orders WHERE id = v_s.order_id FOR UPDATE;
  SELECT r.wa_e164 INTO v_wa FROM public.eatery_order_recipients r WHERE r.partner_id = v_o.partner_id;
  IF v_wa IS NULL OR regexp_replace(v_wa, '\D', '', 'g') IS DISTINCT FROM regexp_replace(p_sender, '\D', '', 'g') OR v_s.state = 'failed' THEN
    RETURN jsonb_build_object('status', 'ignored');
  END IF;

  IF v_s.state IN ('sending', 'unknown', 'accepted', 'sent') THEN
    PERFORM public.eatery_order_send_result(v_s.id, 'delivered', NULL, false, NULL, NULL);
  END IF;
  UPDATE public.eatery_order_sends SET confirmed_at = COALESCE(confirmed_at, now()) WHERE id = v_s.id;

  SELECT p.order_status_enabled, p.name INTO v_en, v_pname FROM public.eatery_partners p WHERE p.id = v_o.partner_id;
  IF v_o.status = 'sent' AND 'received' = ANY (public.eatery_order_next_statuses(v_o.status, v_o.fulfilment))
     AND now() < v_o.created_at + interval '12 hours' AND (v_o.is_test OR COALESCE(v_en, false)) THEN
    UPDATE public.eatery_orders SET status = 'received', status_at = now() WHERE id = v_o.id;
    INSERT INTO public.eatery_order_events (order_id, status, cancel_reason, device_id) VALUES (v_o.id, 'received', NULL, NULL);
    v_moved := true;
    v_tok := v_o.notify_token;
    v_lang := v_o.notify_lang;
    IF v_tok IS NULL AND NOT v_o.created_as_guest THEN
      BEGIN
        SELECT NULLIF(btrim(pr.push_token), ''), pr.preferred_language INTO v_tok, v_plang FROM public.profiles pr WHERE pr.id = v_o.created_by;
        v_lang := COALESCE(v_plang, 'English');
      EXCEPTION WHEN OTHERS THEN
        v_tok := NULL;
      END;
    END IF;
    v_req := NULL;
    IF v_tok IS NOT NULL THEN
      BEGIN
        v_title := CASE WHEN v_o.is_test THEN 'TEST ' || U&'\00B7' || ' ' || v_pname ELSE v_pname END;
        v_text  := public.eatery_order_push_text(COALESCE(v_lang, 'English'), 'received', NULL);
        v_req := net.http_post(
          url     := 'https://exp.host/--/api/v2/push/send',
          body    := jsonb_build_object('to', v_tok, 'title', v_title, 'body', v_text, 'sound', 'default',
                                        'data', jsonb_build_object('screen', 'eatery_order', 'code', v_o.code)),
          headers := jsonb_build_object('Content-Type', 'application/json'));
      EXCEPTION WHEN OTHERS THEN
        v_req := NULL;
      END;
    END IF;
    BEGIN
      INSERT INTO public.push_log (user_id, kind, request_id) VALUES (v_o.created_by, 'order_status', v_req);
    EXCEPTION WHEN OTHERS THEN
      NULL;
    END;
  END IF;
  RETURN jsonb_build_object('status', 'ok', 'confirmed', true, 'order_moved', v_moved);
END;
$fn$;

-- ─── owners, EXECUTE (derived below), comments ──────────────────────────────
DO $$
DECLARE
  f text;
BEGIN
  FOREACH f IN ARRAY ARRAY[
    'public.eatery_order_text(jsonb,integer,boolean)', 'public.eatery_order_contact_check(text,jsonb)',
    'public.place_eatery_order(uuid,jsonb,text,uuid,jsonb,jsonb)', 'public.eatery_order_fallback(text)', 'public.my_eatery_orders()',
    'public.admin_set_eatery_auto_order(uuid,boolean,text)', 'public.admin_eatery_auto_orders()',
    'public.ada_is_owner()', 'public.eatery_auto_order_guard()',
    'public.eatery_order_admin_alert(text)', 'public.eatery_order_send_due_ids()', 'public.eatery_order_send_due()', 'public.eatery_order_send_sweep()',
    'public.eatery_order_send_wake()',
    'public.eatery_order_send_claim(bigint)', 'public.eatery_order_send_result(bigint,text,text,boolean,text,text)',
    'public.eatery_order_template_refused(bigint,text,text)', 'public.eatery_order_confirm(bigint,text,text)'] LOOP
    EXECUTE format('ALTER FUNCTION %s OWNER TO postgres', f);
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC, anon, authenticated, service_role', f);
  END LOOP;
  FOREACH f IN ARRAY ARRAY['public.place_eatery_order(uuid,jsonb,text,uuid,jsonb,jsonb)', 'public.eatery_order_fallback(text)', 'public.my_eatery_orders()',
                           'public.admin_set_eatery_auto_order(uuid,boolean,text)', 'public.admin_eatery_auto_orders()'] LOOP
    EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO authenticated', f);
  END LOOP;
  FOREACH f IN ARRAY ARRAY['public.eatery_order_send_claim(bigint)', 'public.eatery_order_send_result(bigint,text,text,boolean,text,text)',
                           'public.eatery_order_template_refused(bigint,text,text)', 'public.eatery_order_confirm(bigint,text,text)'] LOOP
    EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO service_role', f);
  END LOOP;
END $$;

COMMENT ON FUNCTION public.place_eatery_order(uuid, jsonb, text, uuid, jsonb, jsonb) IS
  'The order RPC of the automatic WhatsApp path. Same checks and order as create_eatery_order (20261249) plus: a required request id (same caller + same id = the first answer, replay true), p_expected = the basket the person saw {total, lines[item_id, qty, unit_price], currency?} checked BEFORE any insert (prices_changed), the same 5-per-hour cap. Always creates the plain order; ALSO writes a private contact row and a send row only when the caller is not a guest, the restaurant switch is on with a recipient row, the Data jobs switch eatery-order-send is on, p_mode and p_contact are valid, fewer than 3 automatic orders in the last hour and no unconfirmed one still open. Otherwise answers auto false + reason. Authenticated only (guests included, as for create_eatery_order). 20261321.';
COMMENT ON FUNCTION public.eatery_order_fallback(text) IS
  'The caller''s OWN automatic order goes back to the customer''s WhatsApp: only while the send is sending or unknown (and not mid-attempt in the last 30 seconds); marks fallback and erases the contact row. accepted / sent / delivered / read answer too_late with the live state; failed / expired / fallback answer fallback, changed false. Authenticated only. 20261321.';
COMMENT ON FUNCTION public.my_eatery_orders() IS
  'The caller''s OWN eatery orders (created_by = auth.uid()) of the last 24 hours, newest first, max 20: code, partner_id, partner_name, total, currency, created_at, fulfilment, order_status, status_at, cancel_reason, is_test, status_enabled, status_open, notify_set, send_state (NULL for a plain order), delivered_at, confirmed_at. Never counts a view, never returns the push token. authenticated only (guests included). 20261193; send keys 20261321.';
COMMENT ON FUNCTION public.admin_set_eatery_auto_order(uuid, boolean, text) IS
  'Admin only (NOT_ADMIN 42501 unless an admin with a real session): switch a restaurant''s automatic orders on or off and/or set its receiving number (E.164 after stripping spaces and punctuation; BAD_NUMBER). OFF: any such admin. ON (off to on) and any number (set or change): the owner only, else owner_only 42501 (ada_is_owner()). Enabling needs a recipient row (NO_RECIPIENT). A changed number or a switch-on resets the failure streak. Audited in private.admin_audit (on / off by the trigger, number set / changed here) with the MASKED number only. Returns {partner_id, enabled, wa_masked}; never the full number. 20261321.';
COMMENT ON FUNCTION public.admin_eatery_auto_orders() IS
  'Admin only: per restaurant {partner_id, name, is_active, order_method, enabled, has_recipient, wa_masked, fail_streak, can_switch_on}. The number is masked; no client ever reads it. can_switch_on = ada_is_owner() for the caller (the same on every row; never the owner id). 20261321.';
COMMENT ON FUNCTION public.ada_is_owner() IS
  'Owner only (no API role). True only when exactly one Vault secret ada_owner_user_id exists, parses as a uuid and equals auth.uid(), the session is not a guest and the caller is an admin; every other case (no secret, two, garbage, an error) is false. 20261321.';
COMMENT ON FUNCTION public.eatery_auto_order_guard() IS
  'Owner only (trigger function on eatery_partners, BEFORE INSERT OR UPDATE OF auto_order_enabled). A change to true needs ada_is_owner() (owner_only 42501); every change writes one private.admin_audit row (actor NULL + kind system when there is no signed-in caller), masked number only. 20261321.';
COMMENT ON FUNCTION public.eatery_order_send_claim(bigint) IS
  'service_role only. Claims one send (attempts + 1 where it is claimable: sending and never claimed, or sending / unknown and claimed over 90 seconds ago; under 2 attempts; inside 15 minutes; switch on) and returns what the edge function needs, the recipient number included. NULL when nothing is claimable. A missing contact or recipient row fails the send (no_contact / no_recipient). 20261321.';
COMMENT ON FUNCTION public.eatery_order_send_result(bigint, text, text, boolean, text, text) IS
  'service_role only. Records accepted / unknown / sent / delivered / read / failed for one send, forward only; stores the Meta message id and template name; delivered or read erases the contact row and resets the streak; a recipient-side failure counts toward 3 in a row, which switches the restaurant''s automatic orders off and alerts the admins once. Never returns a number. 20261321.';
COMMENT ON FUNCTION public.eatery_order_template_refused(bigint, text, text) IS
  'service_role only. Meta refused the template: the send becomes fallback, the contact row is erased, the failure streak is untouched, one admin alert per template per hour. 20261321.';
COMMENT ON FUNCTION public.eatery_order_confirm(bigint, text, text) IS
  'service_role only. The restaurant tapped the confirm button: by send id or wamid, plus the sender''s WhatsApp id, which must equal the restaurant''s recipient number (digits) or the answer is ignored. Stamps confirmed_at, counts as delivery, moves the order to received (same transition table, event log and customer push text as eatery_order_set_status) where the restaurant takes part in order status. 20261321.';
COMMENT ON FUNCTION public.eatery_order_admin_alert(text) IS
  'Owner only. The one admin-alert writer of this feature: one in-app row (type admin_alert) and one push per admin; the text is a fixed phrase plus an order code and a restaurant name. 20261321.';
COMMENT ON FUNCTION public.eatery_order_send_sweep() IS
  'Owner only (the cron job). Expires sends older than 15 minutes that were never delivered (erasing the contact), and alerts the admins once at 5 minutes undelivered and once at 10 minutes unconfirmed (order code + restaurant name only). 20261321.';
COMMENT ON FUNCTION public.eatery_order_send_due_ids() IS
  'Owner only. The sends due for an HTTP call now (none while the Data jobs switch is paused): never claimed and older than 20 seconds, or claimed over 90 seconds ago and still sending / unknown, under 2 attempts, inside 15 minutes. 20261321.';
COMMENT ON FUNCTION public.eatery_order_send_due() IS 'Owner only. Whether eatery_order_send_due_ids() has any row; the cron job makes no HTTP call when false. 20261321.';
COMMENT ON FUNCTION public.eatery_order_send_wake() IS 'Owner only (trigger function). After a send row is inserted: one pg_net call to eatery-order-send with the Vault key and the body {"send_id": n} only. Never fails the order. 20261321.';
COMMENT ON FUNCTION public.eatery_order_contact_check(text, jsonb) IS 'Owner only. The normalised contact (phone E.164, note up to 200, delivery fields bounded, single line, no control characters) or NULL. 20261321.';
COMMENT ON FUNCTION public.eatery_order_text(jsonb, integer, boolean) IS 'Owner only. One cleaned single-line string within the length, or NULL when invalid. 20261321.';

-- ─── (5) cron + registry ────────────────────────────────────────────────────
-- Every cron.schedule in supabase/migrations/ and supabase/functions/*/*.sql was read for the minutes:
--   'eatery-order-send' runs every minute (the live-scores polls do too); the sweep is in-database, the HTTP call happens only for a DUE send.
--   'purge-eatery-order-contacts' runs at minutes 3,8,13,...,58: no minute divisible by 5, so it clashes with neither */5 job
--   (event-review-alerts, marketplace-photo-review-reminder) nor */10 / */15; it shares a minute only with duty-push-receipts (13, 43) and
--   ktff-follow-receipts (28, 58), which touch other tables.
SELECT cron.unschedule('eatery-order-send') WHERE EXISTS (SELECT 1 FROM cron.job WHERE jobname = 'eatery-order-send');
SELECT cron.schedule('eatery-order-send', '* * * * *', $job$
  SELECT public.eatery_order_send_sweep();
  SELECT net.http_post(
    url     := 'https://jeihxnwqytnxtytgkzgf.supabase.co/functions/v1/eatery-order-send',
    headers := jsonb_build_object('Content-Type', 'application/json', 'Authorization', 'Bearer ' ||
                 (SELECT decrypted_secret FROM vault.decrypted_secrets WHERE name = 'novest_sync_key')),
    body    := jsonb_build_object('send_id', d.id),
    timeout_milliseconds := 60000)
    FROM public.eatery_order_send_due_ids() d(id)
   WHERE public.eatery_order_send_due();
$job$);

SELECT cron.unschedule('purge-eatery-order-contacts') WHERE EXISTS (SELECT 1 FROM cron.job WHERE jobname = 'purge-eatery-order-contacts');
SELECT cron.schedule('purge-eatery-order-contacts', '3-58/5 * * * *', $job$
  DELETE FROM public.eatery_order_contacts WHERE created_at < now() - interval '2 hours';
$job$);

INSERT INTO public.data_jobs (key, runner, kind, cron_jobnames, schedule_note, switchable, expected_every, sort, paused, paused_note, paused_at) VALUES
  ('eatery-order-send', 'cron_http', 'push', ARRAY['eatery-order-send'], NULL, true, NULL, 67, true, 'Automatic WhatsApp orders: off until the first restaurant is switched on', now()),
  ('purge-eatery-order-contacts', 'cron_sql', 'retention', ARRAY['purge-eatery-order-contacts'], NULL, false, interval '30 minutes', 68, false, NULL, NULL)
ON CONFLICT (key) DO NOTHING;

-- ═══ VERIFICATION — inside the transaction ══════════════════════════════════
DO $$
DECLARE
  t       text;
  v_n     int;
  v_names text;
  v_cmd   text;
  v_f     record;
  v_want  text;
BEGIN
  -- create_eatery_order and the old my_eatery_orders keys: untouched / only extended
  IF md5(pg_get_functiondef(to_regprocedure('public.create_eatery_order(uuid,jsonb,text,text)'))) IS DISTINCT FROM current_setting('ada.m1321_create_md5', true) THEN
    RAISE EXCEPTION 'create_eatery_order changed during this file. Rolled back.';
  END IF;
  IF (SELECT count(*) FROM pg_proc WHERE pronamespace = 'public'::regnamespace AND proname = 'create_eatery_order') IS DISTINCT FROM 1
     OR (SELECT count(*) FROM pg_proc WHERE pronamespace = 'public'::regnamespace AND proname IN ('place_eatery_order', 'eatery_order_fallback', 'my_eatery_orders',
          'admin_set_eatery_auto_order', 'admin_eatery_auto_orders', 'eatery_order_send_claim', 'eatery_order_send_result', 'eatery_order_template_refused',
          'eatery_order_confirm', 'eatery_order_admin_alert', 'eatery_order_send_due', 'eatery_order_send_due_ids', 'eatery_order_send_sweep',
          'eatery_order_send_wake', 'eatery_order_contact_check', 'eatery_order_text', 'ada_is_owner', 'eatery_auto_order_guard')) IS DISTINCT FROM 18 THEN
    RAISE EXCEPTION 'one overload per function expected (18 here + create_eatery_order). Rolled back.';
  END IF;

  -- the three tables: RLS on, ZERO policies (printed), no client privilege at table or column level, service_role full (NONE on recipients), no PUBLIC
  FOREACH t IN ARRAY ARRAY['eatery_order_recipients', 'eatery_order_contacts', 'eatery_order_sends'] LOOP
    IF NOT (SELECT c.relrowsecurity FROM pg_class c WHERE c.oid = to_regclass('public.' || t)) THEN
      RAISE EXCEPTION 'RLS is off on %. Rolled back.', t;
    END IF;
    SELECT count(*) INTO v_n FROM pg_policies WHERE schemaname = 'public' AND tablename = t;
    RAISE NOTICE 'policies on %: % (names: %)', t, v_n, COALESCE((SELECT string_agg(policyname, ',') FROM pg_policies WHERE schemaname = 'public' AND tablename = t), 'none');
    IF v_n <> 0 THEN
      RAISE EXCEPTION '% must have ZERO policies. Rolled back.', t;
    END IF;
    IF has_table_privilege('anon', 'public.' || t, 'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER')
       OR has_table_privilege('authenticated', 'public.' || t, 'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER')
       OR has_any_column_privilege('anon', 'public.' || t, 'SELECT,INSERT,UPDATE,REFERENCES')
       OR has_any_column_privilege('authenticated', 'public.' || t, 'SELECT,INSERT,UPDATE,REFERENCES')
       OR EXISTS (SELECT 1 FROM pg_class c, aclexplode(c.relacl) a WHERE c.oid = to_regclass('public.' || t) AND a.grantee = 0) THEN
      RAISE EXCEPTION '% is reachable by an app role or PUBLIC. Rolled back.', t;
    END IF;
    IF t = 'eatery_order_recipients' THEN
      IF has_table_privilege('service_role', 'public.' || t, 'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER')
         OR has_any_column_privilege('service_role', 'public.' || t, 'SELECT,INSERT,UPDATE,REFERENCES')
         OR EXISTS (SELECT 1 FROM pg_class c, aclexplode(c.relacl) a WHERE c.oid = to_regclass('public.' || t) AND a.grantee = (SELECT r.oid FROM pg_roles r WHERE r.rolname = 'service_role')) THEN
        RAISE EXCEPTION 'service_role has a privilege on % (the number must change only through the owner gate). Rolled back.', t;
      END IF;
    ELSIF NOT has_table_privilege('service_role', 'public.' || t, 'SELECT,INSERT,UPDATE,DELETE') THEN
      RAISE EXCEPTION 'service_role cannot use %. Rolled back.', t;
    END IF;
  END LOOP;
  IF has_sequence_privilege('anon', 'public.eatery_order_sends_id_seq', 'USAGE,SELECT,UPDATE') OR has_sequence_privilege('authenticated', 'public.eatery_order_sends_id_seq', 'USAGE,SELECT,UPDATE') THEN
    RAISE EXCEPTION 'the send id sequence is reachable by an app role. Rolled back.';
  END IF;

  -- foreign keys: none to users or profiles (account deletion cannot be blocked or cascaded by these), cascade only to eatery tables
  SELECT string_agg((SELECT relname FROM pg_class WHERE oid = conrelid) || '->' || (SELECT relname FROM pg_class WHERE oid = confrelid) || ':' || confdeltype::text, ', '
                    ORDER BY (SELECT relname FROM pg_class WHERE oid = conrelid)) INTO v_names
    FROM pg_constraint WHERE contype = 'f' AND conrelid IN ('public.eatery_order_recipients'::regclass, 'public.eatery_order_contacts'::regclass, 'public.eatery_order_sends'::regclass);
  RAISE NOTICE 'foreign keys of the new tables: %', v_names;
  IF v_names IS DISTINCT FROM 'eatery_order_contacts->eatery_orders:c, eatery_order_recipients->eatery_partners:c, eatery_order_sends->eatery_orders:c' THEN
    RAISE EXCEPTION 'foreign keys of the new tables are not exactly the three cascades to eatery_orders / eatery_partners. Rolled back.';
  END IF;

  -- functions: DEFINER, owner postgres, search_path public, pg_temp; EXECUTE derived and printed
  SELECT count(*) INTO v_n FROM pg_proc p
   WHERE p.pronamespace = 'public'::regnamespace AND p.proname IN ('place_eatery_order', 'eatery_order_fallback', 'my_eatery_orders', 'admin_set_eatery_auto_order', 'admin_eatery_auto_orders',
          'eatery_order_send_claim', 'eatery_order_send_result', 'eatery_order_template_refused', 'eatery_order_confirm', 'eatery_order_admin_alert', 'eatery_order_send_due',
          'eatery_order_send_due_ids', 'eatery_order_send_sweep', 'eatery_order_send_wake', 'ada_is_owner', 'eatery_auto_order_guard')
     AND p.prosecdef AND pg_get_userbyid(p.proowner) = 'postgres' AND p.proconfig @> ARRAY['search_path=public, pg_temp'];
  IF v_n IS DISTINCT FROM 16 THEN
    RAISE EXCEPTION 'the 16 DEFINER functions must be owned by postgres with search_path public, pg_temp (found %). Rolled back.', v_n;
  END IF;
  IF EXISTS (SELECT 1 FROM pg_proc p WHERE p.pronamespace = 'public'::regnamespace AND p.proname IN ('eatery_order_contact_check', 'eatery_order_text')
                AND (p.prosecdef OR NOT (p.proconfig @> ARRAY['search_path=public, pg_temp']))) THEN
    RAISE EXCEPTION 'the two pure helpers must be INVOKER with search_path public, pg_temp. Rolled back.';
  END IF;
  FOR v_f IN SELECT p.proname, p.oid,
                    COALESCE((SELECT string_agg(DISTINCT CASE WHEN a.grantee = 0 THEN 'PUBLIC' ELSE g.rolname END, ',' ORDER BY CASE WHEN a.grantee = 0 THEN 'PUBLIC' ELSE g.rolname END)
                                FROM aclexplode(p.proacl) a LEFT JOIN pg_roles g ON g.oid = a.grantee
                               WHERE a.privilege_type = 'EXECUTE' AND a.grantee <> p.proowner), '') AS g
               FROM pg_proc p
              WHERE p.pronamespace = 'public'::regnamespace AND p.proname IN ('place_eatery_order', 'eatery_order_fallback', 'my_eatery_orders', 'admin_set_eatery_auto_order', 'admin_eatery_auto_orders',
                    'eatery_order_send_claim', 'eatery_order_send_result', 'eatery_order_template_refused', 'eatery_order_confirm', 'eatery_order_admin_alert', 'eatery_order_send_due',
                    'eatery_order_send_due_ids', 'eatery_order_send_sweep', 'eatery_order_send_wake', 'eatery_order_contact_check', 'eatery_order_text',
                    'ada_is_owner', 'eatery_auto_order_guard')
              ORDER BY p.proname LOOP
    RAISE NOTICE 'EXECUTE on %: [%]', v_f.proname, v_f.g;
    v_want := CASE WHEN v_f.proname IN ('place_eatery_order', 'eatery_order_fallback', 'my_eatery_orders', 'admin_set_eatery_auto_order', 'admin_eatery_auto_orders') THEN 'authenticated'
                   WHEN v_f.proname IN ('eatery_order_send_claim', 'eatery_order_send_result', 'eatery_order_template_refused', 'eatery_order_confirm') THEN 'service_role'
                   ELSE '' END;
    IF v_f.g IS DISTINCT FROM v_want THEN
      RAISE EXCEPTION 'EXECUTE list of % is [%], not the intended one. Rolled back.', v_f.proname, v_f.g;
    END IF;
  END LOOP;
  IF has_function_privilege('anon', 'public.place_eatery_order(uuid,jsonb,text,uuid,jsonb,jsonb)', 'EXECUTE')
     OR has_function_privilege('anon', 'public.my_eatery_orders()', 'EXECUTE') OR has_function_privilege('anon', 'public.eatery_order_fallback(text)', 'EXECUTE')
     OR has_function_privilege('anon', 'public.admin_set_eatery_auto_order(uuid,boolean,text)', 'EXECUTE')
     OR has_function_privilege('authenticated', 'public.eatery_order_send_result(bigint,text,text,boolean,text,text)', 'EXECUTE')
     OR has_function_privilege('authenticated', 'public.eatery_order_confirm(bigint,text,text)', 'EXECUTE')
     OR NOT has_function_privilege('authenticated', 'public.place_eatery_order(uuid,jsonb,text,uuid,jsonb,jsonb)', 'EXECUTE')
     OR NOT has_function_privilege('service_role', 'public.eatery_order_send_result(bigint,text,text,boolean,text,text)', 'EXECUTE') THEN
    RAISE EXCEPTION 'EXECUTE spot-check failed. Rolled back.';
  END IF;

  -- the writer of notifications: exactly one function of this file
  SELECT count(*) INTO v_n FROM pg_proc p
   WHERE p.pronamespace = 'public'::regnamespace AND p.proname LIKE 'eatery\_order\_%' AND p.prosrc ~* 'insert\s+into\s+(public\.)?notifications\M';
  IF v_n IS DISTINCT FROM 1 OR (SELECT prosrc FROM pg_proc WHERE oid = to_regprocedure('public.eatery_order_admin_alert(text)')) NOT LIKE '%INSERT INTO public.notifications (user_id, title, body, type) VALUES%' THEN
    RAISE EXCEPTION 'exactly one function of this file may insert into notifications, with the 4-column shape. Rolled back.';
  END IF;

  -- columns, defaults, constraints
  IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'eatery_partners' AND column_name = 'auto_order_enabled'
                  AND is_nullable = 'NO' AND data_type = 'boolean' AND column_default = 'false') THEN
    RAISE EXCEPTION 'eatery_partners.auto_order_enabled must be boolean NOT NULL DEFAULT false. Rolled back.';
  END IF;
  IF EXISTS (SELECT 1 FROM public.eatery_partners WHERE auto_order_enabled) THEN
    RAISE EXCEPTION 'a restaurant is switched on right after the column was added. Rolled back.';
  END IF;
  IF (SELECT count(*) FROM pg_constraint WHERE conrelid = 'public.eatery_order_recipients'::regclass AND conname = 'eatery_order_recipients_wa_check'
        AND position('^\+[1-9][0-9]{7,14}$' IN pg_get_constraintdef(oid)) > 0) IS DISTINCT FROM 1 THEN
    RAISE EXCEPTION 'the recipient number CHECK is missing. Rolled back.';
  END IF;
  IF EXISTS (SELECT 1 FROM public.eatery_order_recipients) OR EXISTS (SELECT 1 FROM public.eatery_order_contacts) OR EXISTS (SELECT 1 FROM public.eatery_order_sends) THEN
    RAISE EXCEPTION 'a new table is not empty right after creation. Rolled back.';
  END IF;

  -- eatery_partners policies are untouched by this file (count + names printed)
  SELECT string_agg(policyname, ',' ORDER BY policyname) INTO v_names FROM pg_policies WHERE schemaname = 'public' AND tablename = 'eatery_partners';
  RAISE NOTICE 'eatery_partners policies (unchanged): %', v_names;

  -- the wake trigger, its body and the cron jobs
  IF (SELECT count(*) FROM pg_trigger WHERE tgrelid = 'public.eatery_order_sends'::regclass AND tgname = 'eatery_order_sends_wake' AND NOT tgisinternal
        AND pg_get_triggerdef(oid) LIKE '%AFTER INSERT ON public.eatery_order_sends FOR EACH ROW EXECUTE FUNCTION %eatery_order_send_wake()%') IS DISTINCT FROM 1 THEN
    RAISE EXCEPTION 'the wake trigger is not the AFTER INSERT row trigger. Rolled back.';
  END IF;
  SELECT prosrc INTO v_cmd FROM pg_proc WHERE oid = to_regprocedure('public.eatery_order_send_wake()');
  IF v_cmd NOT LIKE '%/functions/v1/eatery-order-send%' OR v_cmd NOT LIKE '%vault.decrypted_secrets WHERE name = ''novest_sync_key''%'
     OR v_cmd NOT LIKE '%body    := jsonb_build_object(''send_id'', NEW.id)%' OR v_cmd LIKE '%eyJ%' OR v_cmd LIKE '%sb_secret%' THEN
    RAISE EXCEPTION 'the wake function is not the Vault-keyed call with the send id only. Rolled back.';
  END IF;
  SELECT command INTO v_cmd FROM cron.job WHERE jobname = 'eatery-order-send';
  IF (SELECT count(*) FROM cron.job WHERE jobname = 'eatery-order-send' AND schedule = '* * * * *' AND active) IS DISTINCT FROM 1
     OR v_cmd NOT LIKE '%public.eatery_order_send_sweep()%' OR v_cmd NOT LIKE '%FROM public.eatery_order_send_due_ids() d(id)%' OR v_cmd NOT LIKE '%WHERE public.eatery_order_send_due()%'
     OR v_cmd NOT LIKE '%/functions/v1/eatery-order-send%' OR v_cmd NOT LIKE '%vault.decrypted_secrets%' OR v_cmd LIKE '%eyJ%' OR v_cmd LIKE '%sb_secret%' THEN
    RAISE EXCEPTION 'the eatery-order-send cron job is not the swept, gated, Vault-keyed call. Rolled back.';
  END IF;
  IF (SELECT count(*) FROM cron.job WHERE jobname = 'purge-eatery-order-contacts' AND schedule = '3-58/5 * * * *' AND active
        AND command LIKE '%DELETE FROM public.eatery_order_contacts WHERE created_at < now() - interval ''2 hours''%') IS DISTINCT FROM 1 THEN
    RAISE EXCEPTION 'the purge cron job is not the 2-hour delete every 5 minutes. Rolled back.';
  END IF;
  SELECT count(*) INTO v_n FROM cron.job j WHERE (SELECT count(*) FROM public.data_jobs d WHERE j.jobname = ANY (d.cron_jobnames)) IS DISTINCT FROM 1;
  IF v_n IS DISTINCT FROM 0 THEN
    RAISE EXCEPTION '% cron job(s) lack exactly one data_jobs row. Rolled back.', v_n;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.data_jobs WHERE key = 'eatery-order-send' AND runner = 'cron_http' AND kind = 'push' AND switchable AND paused AND cron_jobnames = ARRAY['eatery-order-send'])
     OR NOT EXISTS (SELECT 1 FROM public.data_jobs WHERE key = 'purge-eatery-order-contacts' AND runner = 'cron_sql' AND kind = 'retention' AND NOT switchable AND NOT paused
                     AND cron_jobnames = ARRAY['purge-eatery-order-contacts']) THEN
    RAISE EXCEPTION 'the two data_jobs rows are not of the intended shape (eatery-order-send PAUSED). Rolled back.';
  END IF;

  -- the owner gate: nobody but the DEFINER code can reach the Vault secret or write the switch column; the whole policy set of eatery_partners is read
  IF to_regclass('vault.decrypted_secrets') IS NULL OR to_regclass('vault.secrets') IS NULL THEN
    RAISE EXCEPTION 'the Vault views are missing. Rolled back.';
  END IF;
  IF has_table_privilege('anon', 'vault.decrypted_secrets', 'SELECT,INSERT,UPDATE,DELETE') OR has_table_privilege('authenticated', 'vault.decrypted_secrets', 'SELECT,INSERT,UPDATE,DELETE')
     OR has_table_privilege('anon', 'vault.secrets', 'SELECT,INSERT,UPDATE,DELETE') OR has_table_privilege('authenticated', 'vault.secrets', 'SELECT,INSERT,UPDATE,DELETE')
     OR has_any_column_privilege('anon', 'vault.decrypted_secrets', 'SELECT') OR has_any_column_privilege('authenticated', 'vault.decrypted_secrets', 'SELECT')
     OR has_any_column_privilege('anon', 'vault.secrets', 'SELECT,INSERT,UPDATE') OR has_any_column_privilege('authenticated', 'vault.secrets', 'SELECT,INSERT,UPDATE') THEN
    RAISE EXCEPTION 'an app role has a privilege on the Vault (the owner secret would be reachable). Rolled back.';
  END IF;
  -- the Vault SCHEMA and FUNCTIONS too (create_secret / update_secret would overwrite the owner secret): by catalog, so nothing errors on absence
  IF to_regnamespace('vault') IS NOT NULL THEN
    IF has_schema_privilege('anon', 'vault', 'USAGE') OR has_schema_privilege('authenticated', 'vault', 'USAGE')
       OR EXISTS (SELECT 1 FROM pg_namespace n, aclexplode(COALESCE(n.nspacl, acldefault('n', n.nspowner))) a WHERE n.oid = to_regnamespace('vault') AND a.grantee = 0 AND a.privilege_type = 'USAGE') THEN
      RAISE EXCEPTION 'an app role (or PUBLIC) has USAGE on schema vault. Rolled back.';
    END IF;
    SELECT count(*), string_agg(p.oid::regprocedure::text, ', ') INTO v_n, v_names FROM pg_proc p
     WHERE p.pronamespace = to_regnamespace('vault')
       AND (has_function_privilege('anon', p.oid, 'EXECUTE') OR has_function_privilege('authenticated', p.oid, 'EXECUTE')
            OR EXISTS (SELECT 1 FROM aclexplode(COALESCE(p.proacl, acldefault('f', p.proowner))) a WHERE a.grantee = 0 AND a.privilege_type = 'EXECUTE'));
    RAISE NOTICE 'vault functions executable by anon / authenticated / PUBLIC: % (%)', v_n, COALESCE(v_names, 'none');
    IF v_n IS DISTINCT FROM 0 THEN
      RAISE EXCEPTION 'an app role (or PUBLIC) can EXECUTE a function in schema vault. Rolled back.';
    END IF;
  END IF;
  IF has_column_privilege('anon', 'public.eatery_partners', 'auto_order_enabled', 'INSERT,UPDATE') OR has_column_privilege('authenticated', 'public.eatery_partners', 'auto_order_enabled', 'INSERT,UPDATE')
     OR has_table_privilege('anon', 'public.eatery_partners', 'INSERT,UPDATE,DELETE,TRUNCATE') OR has_table_privilege('authenticated', 'public.eatery_partners', 'INSERT,UPDATE,DELETE,TRUNCATE')
     OR NOT has_column_privilege('authenticated', 'public.eatery_partners', 'auto_order_enabled', 'SELECT') OR NOT has_column_privilege('anon', 'public.eatery_partners', 'auto_order_enabled', 'SELECT') THEN
    RAISE EXCEPTION 'eatery_partners.auto_order_enabled is writable by an app role (or no longer readable). Rolled back.';
  END IF;
  SELECT count(*), string_agg(policyname || ':' || cmd, ',' ORDER BY policyname) INTO v_n, v_names FROM pg_policies WHERE schemaname = 'public' AND tablename = 'eatery_partners' AND cmd IS DISTINCT FROM 'SELECT';
  RAISE NOTICE 'eatery_partners policies that are not SELECT: % (%)', v_n, COALESCE(v_names, 'none');
  IF v_n IS DISTINCT FROM 0 THEN
    RAISE EXCEPTION 'eatery_partners has a non-SELECT policy; a client could reach auto_order_enabled through it. Rolled back.';
  END IF;
  IF (SELECT count(*) FROM pg_trigger WHERE tgrelid = 'public.eatery_partners'::regclass AND tgname = 'zz_eatery_partners_auto_order_guard' AND NOT tgisinternal AND tgenabled = 'O'
        AND pg_get_triggerdef(oid) LIKE '%BEFORE INSERT OR UPDATE ON public.eatery_partners FOR EACH ROW EXECUTE FUNCTION %eatery_auto_order_guard()%') IS DISTINCT FROM 1 THEN
    RAISE EXCEPTION 'the auto_order_enabled guard trigger is not the enabled BEFORE INSERT OR UPDATE (no column list) row trigger. Rolled back.';
  END IF;
  SELECT count(*), string_agg(tgname, ', ') INTO v_n, v_names FROM pg_trigger
   WHERE tgrelid = 'public.eatery_partners'::regclass AND NOT tgisinternal AND (tgtype & 2) = 2 AND (tgtype & 1) = 1 AND tgname COLLATE "C" > 'zz_eatery_partners_auto_order_guard';
  RAISE NOTICE 'BEFORE row triggers on eatery_partners that fire after the guard: % (%)', v_n, COALESCE(v_names, 'none');
  IF v_n IS DISTINCT FROM 0 THEN
    RAISE EXCEPTION 'a BEFORE row trigger on eatery_partners fires after the owner guard. Rolled back.';
  END IF;
  SELECT prosrc INTO v_cmd FROM pg_proc WHERE oid = to_regprocedure('public.ada_is_owner()');
  IF v_cmd NOT LIKE '%name = ''ada_owner_user_id''%' OR v_cmd !~ 'IF v_uid IS NULL THEN\s+RETURN false;' OR v_cmd !~ 'IF v_n IS DISTINCT FROM 1 THEN\s+RETURN false;'
     OR v_cmd NOT LIKE '%NOT public.is_anonymous_session() AND public.is_admin()%' OR v_cmd !~ 'EXCEPTION WHEN OTHERS THEN\s+RETURN false;' OR v_cmd LIKE '%RAISE%' THEN
    RAISE EXCEPTION 'ada_is_owner() is not the fail-closed one-secret / guest / admin check. Rolled back.';
  END IF;
  IF (SELECT count(*) FROM vault.decrypted_secrets WHERE name = 'ada_owner_user_id') IS DISTINCT FROM 1 THEN
    RAISE NOTICE 'owner not set: switching ON is refused until it is';
  END IF;

  RAISE NOTICE 'automatic WhatsApp orders: schema, grants, trigger, cron and registry in place; the global switch is PAUSED and no restaurant is on';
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
VALUES ('20261321_eatery_auto_orders.sql', '91ce60126f5cc5fcd8f073ec4b34c9be80ff13606723315c0942e30217cb875f')
ON CONFLICT (filename) DO UPDATE
  SET checksum = excluded.checksum, applied_at = now(), applied_by = current_user;
-- ─── ledger:stamp:end ────────────────────────────────────────────────
COMMIT;
RESET ROLE;
NOTIFY pgrst, 'reload schema';
