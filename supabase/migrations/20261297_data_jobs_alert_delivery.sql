-- ═══════════════════════════════════════════════════════════════════════════
-- 20261297 — Data jobs alerts reach the phone: a second address, no silent swallow, quiet hours
-- ═══════════════════════════════════════════════════════════════════════════
--
-- WHY
--   The "Data jobs" watchdog (cron :14 / :44) pushes only to profiles with role = 'admin' that hold a push token. On 2026-12-15 none
--   did: the failure was stored as "alerted", no push was requested, and nothing ever retried, so a red job was never announced.
--
-- WHAT THIS FILE DOES, IN PLAIN ENGLISH
--   1. A new table, public.data_jobs_alert_recipients: accounts that get the Data jobs push IN ADDITION to the admins. It is filled once,
--      here, from public.live_score_editors (the one marked account). No trigger and no link back: a later editor never becomes a recipient.
--      Nothing about that account changes (role, live_score_editors, anything else).
--   2. A new column, public.data_jobs_alert_state.undelivered: "the job is failing and no push has been requested for it yet". While it
--      is true, alerted_at is NULL. alerted_at now means "when the last push about this failure was requested". Existing rows are
--      backfilled ONCE: a failing row with no push_log row (kind data_jobs_alert, a request id, sent_at = alerted_at) is marked
--      undelivered and alerted_at cleared, so a failure swallowed before this file goes out at the first allowed tick.
--   3. data_jobs_watchdog(timestamptz) is replaced (the 20261253 body, nothing else moved, except):
--      - QUIET HOURS: from 22:30 up to but not including 08:00 Asia/Famagusta it returns 0 as its first act: no state read or written, no
--        row, no push. 22:30 is quiet, 08:00 is not. Whatever happened overnight is told at the first tick from 08:00 (compared with what
--        the phones were last told), and a failure that began and ended inside the night is never told.
--      - AN ADDRESS: some admin with a non-blank token, or some recipient whose CURRENT role is customer with a non-blank token.
--        WITH one: a failing job that is new or undelivered is announced ("<key>: failed / stale / off") and marked delivered; a recovery
--        goes out straight away (outside quiet hours); the repeat rules below apply to a job that stays red; an undelivered failure that
--        ended before any address existed is dropped silently.
--        ONE PUSH PER JOB PER 24 HOURS (new here, and a DELIBERATE change of the admin behaviour of 20261253, where a different reason was
--        pushed at once): after a job has been announced, while it stays red it gets at most one line per 24 hours. At the first tick
--        whose time is more than 24 hours after alerted_at (or when alerted_at is empty) the job gets exactly ONE line: "<key>: changed" when
--        the named reasons now differ from what the phones were last told (both known), otherwise "<key>: still <word>"; never both.
--        alerted_at becomes that tick and last_checks the current reasons (or the last known ones when the run names none). Before that tick the job is HELD: no line, alerted_at untouched,
--        and last_checks stays at what the phones were last told (also when it is empty), the same hold as the no-address wait. So a
--        change is told at the next due tick, a change that went back is told as "still", and repeated changes cannot postpone the repeat.
--        Not held, still straight away: the first announcement, an undelivered failure's delivery, "recovered" (outside quiet hours), and
--        a NEW failure after a recovery or after a resume (the job had gone quiet, so it is a new alert and can come inside 24 hours of
--        the earlier push), except that when no tick with a phone address saw the job while it was paused, a new failure after the resume
--        still counts as announced and its line waits for the 24 h tick. The admin text carries the named reasons on a "changed" or "still" line exactly as it does today.
--        WITHOUT one: a NEW failure writes today's single line (each admin's notifications row and a push_log row with a NULL request id),
--        is marked undelivered and nothing more is written while it stays that way; a failure that ended meanwhile is dropped; a job
--        already announced WAITS (a change, a 24 h repeat, a recovery write no line and leave last_attention, last_checks and alerted_at
--        as they were), so the next tick WITH an address compares against what the phones were last told. Pause, resume and the Monday
--        09:00 still-paused lines keep their old rules in both cases.
--      - THE EVERYDAY TEXT: a second list of lines, "<key>: <state>" only (failed, stale, off, changed, still <word>, recovered, paused,
--        resumed, still paused). Never check details, partner names, dates or pause notes. Same title "Data jobs", same 300-character cap
--        and "…+N" rule, counted for its own lines.
--      - THE SEND: after the admin loop (unchanged: notifications row, push with data screen admin / tab datajobs, push_log row; a blank
--        token now counts as no token), each recipient whose profile role is customer AT SEND TIME and whose token is non-blank and not one
--        an admin push in this run already used gets ONE push with title, body and sound and NO data key, one push_log row (kind
--        data_jobs_alert, with its request id) and NO notifications row. One phone, one push: no token is pushed twice in a run, neither between the admin push and the
--      everyday push nor among the recipients themselves. Two ADMIN accounts signed in on one phone still get two pushes, as today.
--   4. THE ADDRESS CANNOT CHANGE UNDER THE RUN: right after the advisory lock (so never in quiet hours) the watchdog takes FOR SHARE on the
--      profiles rows of every admin and every recipient, in id order, before it decides whether an address exists. Without it each statement
--      has its own snapshot: the only phone could sign out (utils/signOut.js sets push_token NULL) between the address test and the send, and
--      the job would be saved as delivered with no push requested, the very bug this file ends. With it a sign-out, or a role change of
--      one of those rows, waits until the run commits. Deadlocks: the lock is one ascending-id statement on a superset of the rows
--      admin_would_leave_no_admin (20261270) locks FOR UPDATE in the same order; client writers (token writes, sign-out) touch one row;
--      delete_own_account removes notifications, reviews, then the profile, then auth.users, and the watchdog needs nothing it holds
--      once its rows are locked. admin_set_user_role (20261270) locks its TARGET row first and only then the admins by id, so a demotion
--      in the same milliseconds as a tick can deadlock with the watchdog: Postgres aborts one side. If it aborts the watchdog, the whole
--      tick rolls back and the next tick, 30 minutes later, retries from the same state, so no alert is lost. Not covered: a customer who becomes admin after the lock is not an address for this run.
--      The test proves the lock itself (rows locked inside the call, not in quiet hours, an unrelated customer not locked, the order in the body);
--      the two-connection race is NOT reproduced (PGlite has one connection).
--
-- WHO CAN READ / WRITE WHAT (no policy, no new grant)
--   data_jobs_alert_recipients: RLS ON, ZERO policies, every privilege revoked from PUBLIC, anon, authenticated AND service_role: only the
--     owner (postgres) and functions that run as the owner can touch it, exactly like data_jobs_alert_state. A signed-in person, a guest
--     included, cannot read who is a recipient, add or remove one. The foreign key to auth.users cascades, so deleting the account
--     (delete_own_account) removes the row.
--   data_jobs_alert_state.undelivered: inherits that table's lock (RLS on, zero policies, nothing for anon / authenticated / service_role).
--   data_jobs_watchdog(): unchanged posture: SECURITY DEFINER, owned by postgres, search_path public, EXECUTE for the owner only (REVOKE
--     repeated below). It still writes exactly one kind of notifications row (type admin_alert, to admins) so the 1066_notification_type
--     writer count does NOT change; the everyday account never gets a notifications row, only a push.
--   Customers, providers and guests are never notified, except the one marked account, and only while its role is customer.
--   The pushed text for that account is the line list only: job keys and words, never a partner name, check detail, date or pause note.
--
-- WHAT THE PREFLIGHT REFUSES ON (nothing applied; each message names the reason only, never an id or a count)
--   20261253_daily_health_item_names.sql not recorded in schema_migrations_applied; the watchdog missing; its live body not equal to the
--   20261253 body (embedded verbatim in the preflight as a dollar-quoted constant); not SECURITY DEFINER / not owned by postgres / search_path other than
--   public; any role or PUBLIC able to EXECUTE it; a table this file reads missing; public.live_score_editors not holding exactly one row;
--   that account's profile missing or its role not customer. It snapshots the watchdog's ACL, the definitions of dovec_health_watchdog,
--   marketplace_photo_review_reminder and notify_admins (all overloads) and the live_score_editors rows, and compares them at the end.
--   A second apply refuses (the body is no longer the 20261253 body).
--
-- KNOWN LIMITS
--   "Delivered" means a push was REQUESTED (net.http_post returned a request id), not that Expo accepted it or the phone received it.
--   A dead or stale token is not detected: the push is requested, the failure is marked delivered, and nobody is told it went nowhere.
--   The backfill treats a row as delivered only when a data_jobs_alert push_log row with a request id has sent_at exactly equal to
--   alerted_at (both are the transaction's now() for a cron tick); a failure announced by a hand call with another p_now is re-sent once.
--   A recipient whose role changes away from customer stops receiving it with no notice; an admin who is also a recipient is one admin.
--   The one-time backfill can mark as undelivered a job that WAS pushed earlier but whose latest 24 h repeat found no phone (that repeat
--   left no push_log row with a request id at alerted_at). If that job recovers before the first tick that has an address, its "recovered"
--   line is not sent. This happens once only, at apply.
--
-- Public logs: no ids, e-mail addresses, tokens or user totals appear in this file or in any message it can raise.
-- Apply: supabase-migrate (dry first). ADD COLUMN, so it ends with NOTIFY pgrst after COMMIT.
-- Rollback: at the end of the file (put back the 20261253 body from the preflight constant, drop the column, drop the table, remove this
-- file's ledger row, reload PostgREST).
-- ═══════════════════════════════════════════════════════════════════════════

SET ROLE postgres;

BEGIN;

SET LOCAL lock_timeout = '5s';

-- ─── 0. Preflight: refuse on any surprise, snapshot what must not move ──────
DO $$
DECLARE
  v_oid   oid := to_regprocedure('public.data_jobs_watchdog(timestamptz)');
  v_acl   text;
  v_n     int;
  v_marked uuid;
  v_old   constant text := $old$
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
$old$;
BEGIN
  IF to_regclass('public.schema_migrations_applied') IS NULL OR to_regclass('public.live_score_editors') IS NULL
     OR to_regclass('public.profiles') IS NULL OR to_regclass('public.push_log') IS NULL OR to_regclass('public.notifications') IS NULL
     OR to_regclass('public.data_jobs_alert_state') IS NULL THEN
    RAISE EXCEPTION 'REFUSING: a table this file needs is missing. Nothing applied.';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.schema_migrations_applied WHERE filename = '20261253_daily_health_item_names.sql') THEN
    RAISE EXCEPTION 'REFUSING: 20261253_daily_health_item_names.sql is not recorded as applied. Nothing applied.';
  END IF;
  IF v_oid IS NULL THEN
    RAISE EXCEPTION 'REFUSING: public.data_jobs_watchdog(timestamptz) is missing. Nothing applied.';
  END IF;
  IF NOT COALESCE((SELECT p.prosrc = v_old FROM pg_proc p WHERE p.oid = v_oid), false) THEN
    RAISE EXCEPTION 'REFUSING: the live data_jobs_watchdog() body is not the 20261253 body (changed or drifted). Nothing applied.';
  END IF;
  IF NOT COALESCE((SELECT p.prosecdef AND pg_get_userbyid(p.proowner) = 'postgres' AND p.proconfig IS NOT DISTINCT FROM ARRAY['search_path=public']
                     FROM pg_proc p WHERE p.oid = v_oid), false) THEN
    RAISE EXCEPTION 'REFUSING: data_jobs_watchdog() is not a postgres-owned SECURITY DEFINER function with search_path public. Nothing applied.';
  END IF;
  IF EXISTS (SELECT 1 FROM pg_proc p, aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) a WHERE p.oid = v_oid AND a.grantee <> p.proowner) THEN
    RAISE EXCEPTION 'REFUSING: a role other than the owner (or PUBLIC) can EXECUTE data_jobs_watchdog(). Nothing applied.';
  END IF;
  SELECT count(*) INTO v_n FROM public.live_score_editors;
  IF v_n IS DISTINCT FROM 1 THEN
    RAISE EXCEPTION 'REFUSING: public.live_score_editors must hold exactly one marked account. Nothing applied.';
  END IF;
  SELECT user_id INTO v_marked FROM public.live_score_editors;
  IF (SELECT p.role FROM public.profiles p WHERE p.id = v_marked) IS DISTINCT FROM 'customer' THEN
    RAISE EXCEPTION 'REFUSING: the marked account is not an everyday (customer) account. Nothing applied.';
  END IF;

  SELECT COALESCE(string_agg(CASE WHEN a.grantee = 0 THEN 'PUBLIC' ELSE pg_get_userbyid(a.grantee) END || ':' || a.privilege_type || CASE WHEN a.is_grantable THEN '+grant' ELSE '' END,
                             ', ' ORDER BY CASE WHEN a.grantee = 0 THEN 'PUBLIC' ELSE pg_get_userbyid(a.grantee) END, a.privilege_type), 'none')
    INTO v_acl
    FROM pg_proc p, aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) a WHERE p.oid = v_oid;
  PERFORM set_config('dja.acl', v_acl, true);
  PERFORM set_config('dja.fn', (SELECT md5(coalesce(string_agg(pg_get_functiondef(p.oid), E'\n' ORDER BY p.oid::regprocedure::text), 'none'))
                                 FROM pg_proc p WHERE p.pronamespace = 'public'::regnamespace
                                  AND p.proname IN ('dovec_health_watchdog', 'marketplace_photo_review_reminder', 'notify_admins')), true);
  PERFORM set_config('dja.lse', (SELECT md5(coalesce(string_agg(e.user_id::text || '|' || e.added_at::text, ',' ORDER BY e.user_id), '')) FROM public.live_score_editors e), true);
  RAISE NOTICE 'preflight clean; the watchdog ACL before: %', v_acl;
END $$;

-- ─── 1. The recipients table ────────────────────────────────────────────────
CREATE TABLE public.data_jobs_alert_recipients (
  user_id  uuid        NOT NULL,
  added_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT data_jobs_alert_recipients_pkey PRIMARY KEY (user_id),
  CONSTRAINT data_jobs_alert_recipients_user_id_fkey FOREIGN KEY (user_id) REFERENCES auth.users (id) ON DELETE CASCADE
);
ALTER TABLE public.data_jobs_alert_recipients ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.data_jobs_alert_recipients FROM PUBLIC, anon, authenticated, service_role;
COMMENT ON TABLE public.data_jobs_alert_recipients IS
  '20261297. Accounts that get the Data jobs push besides the admins (everyday text only, no data key, no notifications row), and only while profiles.role is customer. Filled once from live_score_editors, no link back. RLS on, zero policies, no grant: owner and owner-run functions only.';
INSERT INTO public.data_jobs_alert_recipients (user_id) SELECT user_id FROM public.live_score_editors;

-- ─── 2. The undelivered flag, and the one-time backfill ─────────────────────
ALTER TABLE public.data_jobs_alert_state ADD COLUMN undelivered boolean NOT NULL DEFAULT false;
COMMENT ON COLUMN public.data_jobs_alert_state.undelivered IS
  '20261297. The job is failing and no push has been requested for it yet. While true, alerted_at is NULL. alerted_at means: when the last push about this failure was requested.';
UPDATE public.data_jobs_alert_state s
   SET undelivered = true, alerted_at = NULL
 WHERE s.last_attention
   AND NOT EXISTS (SELECT 1 FROM public.push_log l
                    WHERE l.kind = 'data_jobs_alert' AND l.request_id IS NOT NULL AND l.sent_at = s.alerted_at);

-- ─── 3. The watchdog: the 20261253 body with the edits described above ──────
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
  v_has_addr boolean;
  v_u        boolean;
  v_nu       boolean;
  v_att_s    boolean;
  v_lines2   text[] := ARRAY[]::text[];
  v_used     text[] := ARRAY[]::text[];
  bdy2       text := '';
  v_total2   int;
  r          record;
  ttl        text := 'Data jobs';
  bdy        text := '';
  v_i        int;
  v_total    int;
  req        bigint;
  n          integer := 0;
BEGIN
  IF (p_now AT TIME ZONE 'Asia/Famagusta')::time >= time '22:30' OR (p_now AT TIME ZONE 'Asia/Famagusta')::time < time '08:00' THEN
    RETURN 0;
  END IF;
  PERFORM pg_advisory_xact_lock(hashtext('data_jobs_watchdog'));
  -- WHY: each statement gets a new snapshot, so a sign-out between the address test and the send could empty the only token; the share lock makes it wait for this run's commit
  PERFORM 1 FROM profiles WHERE role = 'admin' OR id IN (SELECT user_id FROM public.data_jobs_alert_recipients) ORDER BY id FOR SHARE;
  v_ov := public.data_jobs_overview(p_now);
  v_slot := extract(isodow FROM (p_now AT TIME ZONE 'Asia/Famagusta')) = 1
        AND extract(hour FROM (p_now AT TIME ZONE 'Asia/Famagusta')) = 9
        AND extract(minute FROM (p_now AT TIME ZONE 'Asia/Famagusta')) < 30;
  v_has_addr := EXISTS (SELECT 1 FROM profiles WHERE role = 'admin' AND nullif(btrim(push_token), '') IS NOT NULL)
             OR EXISTS (SELECT 1 FROM public.data_jobs_alert_recipients x JOIN profiles p ON p.id = x.user_id
                         WHERE p.role = 'customer' AND nullif(btrim(p.push_token), '') IS NOT NULL);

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
    v_u        := CASE WHEN v_known THEN s.undelivered ELSE false END;
    v_nu       := v_u;
    v_att_s    := v_att;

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

    IF v_has_addr THEN
      IF v_att AND (NOT v_last_att OR v_u) THEN
        v_line := (v_key || ': ' || v_word);
        v_alerted := p_now;
        v_nu := false;
      ELSIF v_att AND v_last_att AND (v_alerted IS NULL OR v_alerted < p_now - interval '24 hours') THEN
        IF v_sig IS NOT NULL AND v_lastchk IS NOT NULL AND v_sig IS DISTINCT FROM v_lastchk THEN
          v_line := (v_key || ': changed');
        ELSE
          v_line := (v_key || ': still ' || v_word);
        END IF;
        v_alerted := p_now;
      ELSIF v_att AND v_last_att THEN
        v_newchk := v_lastchk;
      ELSIF NOT v_att AND v_last_att THEN
        IF v_u THEN
          v_nu := false;
        ELSIF NOT v_paused THEN
          v_line := (v_key || ': recovered');
        END IF;
        v_alerted := NULL;
      ELSIF NOT v_att AND v_u THEN
        v_nu := false;
        v_alerted := NULL;
      END IF;
    ELSIF v_att AND NOT v_last_att THEN
      v_line := (v_key || ': ' || v_word);
      v_alerted := NULL;
      v_nu := true;
    ELSIF v_att AND v_u THEN
      NULL;
    ELSIF NOT v_att AND v_u THEN
      v_nu := false;
    ELSIF v_last_att THEN
      v_att_s := v_last_att;
      v_newchk := v_lastchk;
    END IF;

    IF v_line IS NOT NULL THEN
      v_lines := v_lines || v_line;
      v_lines2 := v_lines2 || v_line;
      IF v_att AND v_checks IS NOT NULL THEN
        v_fpos := v_fpos || cardinality(v_lines);
        v_fchk := v_fchk || v_checks;
      END IF;
    END IF;

    IF v_paused IS DISTINCT FROM v_last_pau THEN
      IF v_paused THEN
        v_lines := v_lines || (v_key || ': paused (' || left(coalesce(v_note, ''), 60) || CASE WHEN char_length(coalesce(v_note, '')) > 60 THEN '…' ELSE '' END || ')');
        v_lines2 := v_lines2 || (v_key || ': paused');
      ELSE
        v_lines := v_lines || (v_key || ': resumed');
        v_lines2 := v_lines2 || (v_key || ': resumed');
        v_rem := NULL;
      END IF;
    ELSIF v_slot AND v_paused AND (v_rem IS NULL OR v_rem < p_now - interval '6 days') THEN
      v_lines := v_lines || (v_key || ': still paused (' || coalesce(to_char(v_pat AT TIME ZONE 'Asia/Famagusta', 'DD.MM'), '?') || ', '
                             || left(coalesce(v_note, ''), 60) || CASE WHEN char_length(coalesce(v_note, '')) > 60 THEN '…' ELSE '' END || ')');
      v_lines2 := v_lines2 || (v_key || ': still paused');
      v_rem := p_now;
    END IF;

    IF NOT v_known OR v_att_s IS DISTINCT FROM v_last_att OR v_paused IS DISTINCT FROM v_last_pau
       OR v_newchk IS DISTINCT FROM v_lastchk OR v_nu IS DISTINCT FROM v_u
       OR v_alerted IS DISTINCT FROM (CASE WHEN v_known THEN s.alerted_at END) OR v_rem IS DISTINCT FROM (CASE WHEN v_known THEN s.reminded_at END) THEN
      v_changes := v_changes || jsonb_build_array(jsonb_build_object('k', v_key, 'a', v_att_s, 'p', v_paused, 'al', v_alerted, 'rm', v_rem, 'lc', v_newchk, 'u', v_nu));
    END IF;
  END LOOP;

  IF cardinality(v_lines) > 0 THEN
    SELECT EXISTS (SELECT 1 FROM profiles WHERE role = 'admin') INTO v_has_admin;
    IF NOT v_has_admin AND NOT v_has_addr THEN
      RETURN 0;
    END IF;
  END IF;

  IF jsonb_array_length(v_changes) > 0 THEN
    INSERT INTO public.data_jobs_alert_state (job_key, last_attention, last_paused, alerted_at, reminded_at, last_checks, undelivered)
    SELECT c.k, c.a, c.p, c.al, c.rm, c.lc, c.u
      FROM jsonb_to_recordset(v_changes) AS c(k text, a boolean, p boolean, al timestamptz, rm timestamptz, lc text, u boolean)
    ON CONFLICT (job_key) DO UPDATE
      SET last_attention = excluded.last_attention, last_paused = excluded.last_paused,
          alerted_at = excluded.alerted_at, reminded_at = excluded.reminded_at, last_checks = excluded.last_checks,
          undelivered = excluded.undelivered;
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

  v_total2 := cardinality(v_lines2);
  FOR v_i IN 1 .. v_total2 LOOP
    IF v_i > 1 AND char_length(bdy2) + 1 + char_length(v_lines2[v_i]) > 300 THEN
      bdy2 := bdy2 || E'\n…+' || (v_total2 - v_i + 1);
      EXIT;
    END IF;
    bdy2 := bdy2 || CASE WHEN v_i > 1 THEN E'\n' ELSE '' END || v_lines2[v_i];
  END LOOP;

  FOR r IN SELECT id, push_token FROM profiles WHERE role = 'admin' LOOP
    INSERT INTO notifications (user_id, title, body, type) VALUES (r.id, ttl, bdy, 'admin_alert');
    req := NULL;
    IF nullif(btrim(r.push_token), '') IS NOT NULL THEN
      SELECT net.http_post(
        url     := 'https://exp.host/--/api/v2/push/send',
        body    := jsonb_build_object('to', r.push_token, 'title', ttl, 'body', bdy, 'sound', 'default',
                     'data', jsonb_build_object('screen', 'admin', 'tab', 'datajobs')),
        headers := jsonb_build_object('Content-Type', 'application/json')) INTO req;
      v_used := v_used || btrim(r.push_token);
    END IF;
    INSERT INTO push_log (user_id, kind, request_id) VALUES (r.id, 'data_jobs_alert', req);
    n := n + 1;
  END LOOP;

  FOR r IN SELECT x.user_id AS id, btrim(p.push_token) AS push_token
             FROM public.data_jobs_alert_recipients x JOIN profiles p ON p.id = x.user_id
            WHERE p.role = 'customer' AND nullif(btrim(p.push_token), '') IS NOT NULL
            ORDER BY x.user_id LOOP
    CONTINUE WHEN r.push_token = ANY (v_used);
    v_used := v_used || r.push_token;
    SELECT net.http_post(
      url     := 'https://exp.host/--/api/v2/push/send',
      body    := jsonb_build_object('to', r.push_token, 'title', ttl, 'body', bdy2, 'sound', 'default'),
      headers := jsonb_build_object('Content-Type', 'application/json')) INTO req;
    INSERT INTO push_log (user_id, kind, request_id) VALUES (r.id, 'data_jobs_alert', req);
    n := n + 1;
  END LOOP;
  RETURN n;
END;
$function$;

REVOKE ALL ON FUNCTION public.data_jobs_watchdog(timestamptz) FROM PUBLIC, anon, authenticated, service_role;

-- ─── 4. Assertions (structural only; inside the transaction, a failure rolls the file back) ─
DO $$
DECLARE
  v_oid   oid := to_regprocedure('public.data_jobs_watchdog(timestamptz)');
  v_tbl   regclass := to_regclass('public.data_jobs_alert_recipients');
  v_st    regclass := to_regclass('public.data_jobs_alert_state');
  v_fn    text;
  v_n     int;
  v_names text;
  v_role  text;
  v_priv  constant text := 'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER';
  v_acl   text;
BEGIN
  -- the table: shape, owner, RLS, no policy, no privilege for anyone but the owner (and the owner CAN read it)
  SELECT string_agg(a.attname || ':' || format_type(a.atttypid, a.atttypmod) || ':' || a.attnotnull::text, ',' ORDER BY a.attnum) INTO v_names
    FROM pg_attribute a WHERE a.attrelid = v_tbl AND a.attnum > 0 AND NOT a.attisdropped;
  IF v_names IS DISTINCT FROM 'user_id:uuid:true,added_at:timestamp with time zone:true' THEN
    RAISE EXCEPTION 'recipients table has the wrong columns: %', coalesce(v_names, '(none)');
  END IF;
  IF (SELECT pg_get_expr(d.adbin, d.adrelid) FROM pg_attrdef d JOIN pg_attribute a ON a.attrelid = d.adrelid AND a.attnum = d.adnum WHERE a.attrelid = v_tbl AND a.attname = 'added_at') IS DISTINCT FROM 'now()' THEN
    RAISE EXCEPTION 'recipients.added_at must default to now()';
  END IF;
  SELECT count(*), string_agg(contype::text || ':' || pg_get_constraintdef(oid), ' | ' ORDER BY contype) INTO v_n, v_names FROM pg_constraint WHERE conrelid = v_tbl AND contype IN ('p', 'f', 'u', 'c', 'x');
  IF v_n IS DISTINCT FROM 2 OR v_names IS DISTINCT FROM 'f:FOREIGN KEY (user_id) REFERENCES auth.users(id) ON DELETE CASCADE | p:PRIMARY KEY (user_id)' THEN
    RAISE EXCEPTION 'recipients constraints are not the primary key plus the cascading foreign key: %', coalesce(v_names, '(none)');
  END IF;
  IF pg_get_userbyid((SELECT relowner FROM pg_class WHERE oid = v_tbl)) IS DISTINCT FROM 'postgres' THEN RAISE EXCEPTION 'recipients table is not owned by postgres'; END IF;
  IF (SELECT relrowsecurity FROM pg_class WHERE oid = v_tbl) IS DISTINCT FROM true THEN RAISE EXCEPTION 'RLS is not enabled on the recipients table'; END IF;
  SELECT count(*), string_agg(policyname, ', ') INTO v_n, v_names FROM pg_policies WHERE schemaname = 'public' AND tablename = 'data_jobs_alert_recipients';
  IF v_n IS DISTINCT FROM 0 THEN RAISE EXCEPTION 'the recipients table must carry ZERO policies; found %: %', v_n, v_names; END IF;
  IF (SELECT count(*) FROM pg_policies WHERE schemaname = 'public' AND tablename = 'data_jobs_alert_state') IS DISTINCT FROM 0
     OR (SELECT relrowsecurity FROM pg_class WHERE oid = v_st) IS DISTINCT FROM true THEN
    RAISE EXCEPTION 'data_jobs_alert_state must keep RLS on and zero policies';
  END IF;
  FOREACH v_role IN ARRAY ARRAY['anon', 'authenticated', 'service_role'] LOOP
    IF has_table_privilege(v_role, v_tbl, v_priv) THEN RAISE EXCEPTION '% holds a table privilege on the recipients table', v_role; END IF;
    IF EXISTS (SELECT 1 FROM pg_attribute a WHERE a.attrelid = v_tbl AND a.attnum > 0 AND NOT a.attisdropped AND has_column_privilege(v_role, a.attrelid, a.attnum, 'SELECT,INSERT,UPDATE,REFERENCES')) THEN
      RAISE EXCEPTION '% holds a column privilege on the recipients table', v_role;
    END IF;
    IF has_column_privilege(v_role, v_st, 'undelivered', 'SELECT,INSERT,UPDATE,REFERENCES') THEN RAISE EXCEPTION '% holds a privilege on the undelivered column', v_role; END IF;
  END LOOP;
  IF EXISTS (SELECT 1 FROM pg_class c, aclexplode(coalesce(c.relacl, acldefault('r', c.relowner))) a WHERE c.oid = v_tbl AND a.grantee = 0) THEN
    RAISE EXCEPTION 'PUBLIC holds a privilege on the recipients table';
  END IF;
  IF NOT has_table_privilege('postgres', v_tbl, 'SELECT,INSERT,UPDATE,DELETE') THEN RAISE EXCEPTION 'the owner cannot use the recipients table'; END IF;
  PERFORM 1 FROM public.data_jobs_alert_recipients LIMIT 1;

  -- the rows: exactly the one marked account, still an everyday account, the editors table untouched
  IF (SELECT count(*) FROM public.data_jobs_alert_recipients) IS DISTINCT FROM 1
     OR EXISTS (SELECT 1 FROM public.data_jobs_alert_recipients r FULL JOIN public.live_score_editors e ON e.user_id = r.user_id WHERE r.user_id IS NULL OR e.user_id IS NULL) THEN
    RAISE EXCEPTION 'recipients must hold exactly the one marked account';
  END IF;
  IF (SELECT p.role FROM public.profiles p JOIN public.live_score_editors e ON e.user_id = p.id) IS DISTINCT FROM 'customer' THEN
    RAISE EXCEPTION 'the marked account is no longer an everyday account';
  END IF;
  IF (SELECT md5(coalesce(string_agg(e.user_id::text || '|' || e.added_at::text, ',' ORDER BY e.user_id), '')) FROM public.live_score_editors e) IS DISTINCT FROM current_setting('dja.lse') THEN
    RAISE EXCEPTION 'live_score_editors changed';
  END IF;

  -- the column
  IF NOT EXISTS (SELECT 1 FROM pg_attribute a JOIN pg_attrdef d ON d.adrelid = a.attrelid AND d.adnum = a.attnum
                  WHERE a.attrelid = v_st AND a.attname = 'undelivered' AND NOT a.attisdropped AND format_type(a.atttypid, a.atttypmod) = 'boolean'
                    AND a.attnotnull AND pg_get_expr(d.adbin, d.adrelid) = 'false') THEN
    RAISE EXCEPTION 'undelivered must be boolean NOT NULL DEFAULT false';
  END IF;
  IF col_description(v_st, (SELECT attnum FROM pg_attribute WHERE attrelid = v_st AND attname = 'undelivered')) IS NULL THEN RAISE EXCEPTION 'undelivered has no comment'; END IF;
  IF EXISTS (SELECT 1 FROM public.data_jobs_alert_state WHERE undelivered AND alerted_at IS NOT NULL) THEN
    RAISE EXCEPTION 'an undelivered row must carry no alerted_at';
  END IF;

  -- the watchdog: same flags, owner, config and ACL as before; the shapes the verify_schema tokens anchor on
  IF NOT COALESCE((SELECT p.prosecdef AND pg_get_userbyid(p.proowner) = 'postgres' AND p.proconfig IS NOT DISTINCT FROM ARRAY['search_path=public'] FROM pg_proc p WHERE p.oid = v_oid), false) THEN
    RAISE EXCEPTION 'the watchdog lost SECURITY DEFINER, its owner or its search_path';
  END IF;
  SELECT COALESCE(string_agg(CASE WHEN a.grantee = 0 THEN 'PUBLIC' ELSE pg_get_userbyid(a.grantee) END || ':' || a.privilege_type || CASE WHEN a.is_grantable THEN '+grant' ELSE '' END,
                             ', ' ORDER BY CASE WHEN a.grantee = 0 THEN 'PUBLIC' ELSE pg_get_userbyid(a.grantee) END, a.privilege_type), 'none')
    INTO v_acl FROM pg_proc p, aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) a WHERE p.oid = v_oid;
  IF v_acl IS DISTINCT FROM current_setting('dja.acl') THEN RAISE EXCEPTION 'the watchdog ACL changed: was %, is %', current_setting('dja.acl'), v_acl; END IF;
  IF EXISTS (SELECT 1 FROM pg_proc p, aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) a WHERE p.oid = v_oid AND a.grantee <> p.proowner) THEN
    RAISE EXCEPTION 'someone other than the owner can EXECUTE the watchdog';
  END IF;
  v_fn := pg_get_functiondef(v_oid);
  IF strpos(v_fn, 'FOR r IN SELECT id, push_token FROM profiles WHERE role = ''admin'' LOOP') = 0
     OR strpos(v_fn, 'INSERT INTO notifications (user_id, title, body, type) VALUES (r.id, ttl, bdy, ''admin_alert'')') = 0
     OR strpos(v_fn, 'jsonb_build_object(''screen'', ''admin'', ''tab'', ''datajobs'')') = 0
     OR strpos(v_fn, 'v_alerted < p_now - interval ''24 hours''') = 0
     OR strpos(v_fn, 'isodow FROM (p_now AT TIME ZONE ''Asia/Famagusta'')) = 1') = 0
     OR strpos(v_fn, '(v_key || '': changed'')') = 0
     OR strpos(v_fn, 'ELSIF v_att AND v_last_att THEN') = 0
     OR strpos(v_fn, E'ELSIF v_att AND v_last_att THEN\n        v_newchk := v_lastchk;\n      ELSIF NOT v_att AND v_last_att THEN') = 0
     OR strpos(v_fn, 'v_alerted < p_now - interval ''24 hours''') > strpos(v_fn, '(v_key || '': changed'')')
     OR strpos(v_fn, '(v_key || '': changed'')') > strpos(v_fn, '(v_key || '': still '' || v_word)')
     OR strpos(v_fn, '(v_key || '': still '' || v_word)') > strpos(v_fn, 'ELSIF v_att AND v_last_att THEN')
     OR strpos(v_fn, 'data_job_checks_text(v_fchk[v_j], p_now, v_room - 3)') = 0
     OR strpos(v_fn, 'last_checks = excluded.last_checks') = 0
     OR strpos(v_fn, 'COLLATE "C"') = 0 THEN
    RAISE EXCEPTION 'the watchdog lost a code shape the verify_schema tokens read';
  END IF;
  IF (SELECT count(*) FROM regexp_matches(v_fn, 'INSERT INTO notifications', 'g')) IS DISTINCT FROM 1 THEN RAISE EXCEPTION 'the watchdog must keep exactly one notifications writer'; END IF;
  IF (SELECT count(*) FROM regexp_matches(v_fn, '''data''', 'g')) IS DISTINCT FROM 1 THEN RAISE EXCEPTION 'only the admin push may carry a data key'; END IF;
  IF strpos(v_fn, 'public.data_jobs_alert_recipients') = 0 OR strpos(v_fn, 'p.role = ''customer''') = 0 OR strpos(v_fn, 'ANY (v_used)') = 0
     OR strpos(v_fn, '''22:30''') = 0 OR strpos(v_fn, '''08:00''') = 0 THEN
    RAISE EXCEPTION 'the watchdog is missing the recipient, role, token or quiet-hours shape';
  END IF;
  IF strpos(v_fn, 'ORDER BY id FOR SHARE;') = 0
     OR strpos(v_fn, '''22:30''') > strpos(v_fn, 'pg_advisory_xact_lock(hashtext(''data_jobs_watchdog''))')
     OR strpos(v_fn, 'pg_advisory_xact_lock(hashtext(''data_jobs_watchdog''))') > strpos(v_fn, 'ORDER BY id FOR SHARE;')
     OR strpos(v_fn, 'ORDER BY id FOR SHARE;') > strpos(v_fn, 'v_has_addr :=') THEN
    RAISE EXCEPTION 'the watchdog must lock the admin and recipient profile rows after the quiet-hours return and the advisory lock, before the address test';
  END IF;

  -- the three functions this file must not touch (all overloads), compared with the preflight snapshot
  IF (SELECT md5(coalesce(string_agg(pg_get_functiondef(p.oid), E'\n' ORDER BY p.oid::regprocedure::text), 'none')) FROM pg_proc p
       WHERE p.pronamespace = 'public'::regnamespace AND p.proname IN ('dovec_health_watchdog', 'marketplace_photo_review_reminder', 'notify_admins')) IS DISTINCT FROM current_setting('dja.fn') THEN
    RAISE EXCEPTION 'dovec_health_watchdog, marketplace_photo_review_reminder or notify_admins changed';
  END IF;
  RAISE NOTICE 'assertions clean';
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
VALUES ('20261297_data_jobs_alert_delivery.sql', '1641adbf46498831cb1a430191493d3a1ea78242ca5dc08bf645ffa5a291e2ce')
ON CONFLICT (filename) DO UPDATE
  SET checksum = excluded.checksum, applied_at = now(), applied_by = current_user;
-- ─── ledger:stamp:end ────────────────────────────────────────────────
COMMIT;
RESET ROLE;

NOTIFY pgrst, 'reload schema';

-- ─── Rollback ──
--   Run it in ONE transaction, through a NEW migration file (repo practice; never by hand, never from the dashboard).
--   Put the 20261253 body back (CREATE OR REPLACE public.data_jobs_watchdog(timestamptz) with the text of the v_old constant in the
--   preflight above, the same flags, then REVOKE ALL ON FUNCTION ... FROM PUBLIC, anon, authenticated, service_role), then:
--   ALTER TABLE public.data_jobs_alert_state DROP COLUMN undelivered;
--   DROP TABLE public.data_jobs_alert_recipients;
--   DELETE FROM public.schema_migrations_applied WHERE filename = '20261297_data_jobs_alert_delivery.sql';
--   NOTIFY pgrst, 'reload schema';
--   The DELETE lets this file be applied again; the NOTIFY (after COMMIT) makes PostgREST forget the column.
--   After it, a failure with no address is swallowed again (stored as alerted, nothing retried) and there are no quiet hours.
