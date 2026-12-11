-- ═══════════════════════════════════════════════════════════════════════════
-- 20261277 — One-off cleanup: the five QA test reports (and their five test messages) from the admin-video tests
-- ═══════════════════════════════════════════════════════════════════════════
--
-- WHY (Berke, 2026-12-10). The admin-video tests filed five content reports by script, straight into the table, without calling
-- notify_admins. daily-health's notify check ("content report -> admins") then saw reports with no matching admin notification and
-- went red. Berke approved deleting ONLY those five reports and the five test messages they point at. Nothing else.
--
-- WHAT IT DELETES
--   1. public.content_reports rows: content_type = 'message', details = 'QA test report for the admin video', pointing at one of
--      the five test messages.
--   2. public.messages rows whose body is EXACTLY one of the five QA test sentences (listed in the DO block below).
--   The reports go first, then the messages. Nothing else is touched.
--
-- HOW IT KNOWS IT HAS THE RIGHT ROWS (no id, e-mail or hash is in this file; the two QA accounts are identified by shape)
--   All five messages have the same sender and sit in the same conversation. Every report's reporter is the OTHER participant of
--   that conversation. Both accounts have role 'customer' and are not anonymous. All five messages and all five reports were
--   created on 2026-12-10 (UTC). Every report is already resolved (status is not 'pending'). If any of that is false, the file
--   raises and the whole transaction rolls back with nothing deleted.
--
-- FOREIGN KEYS, TRIGGERS AND RULES ON THE DELETE (read from the migration files, and re-checked live inside the transaction)
--   * Nothing references public.messages or public.content_reports by foreign key. content_reports.content_id has no FK (by
--     design, 20260712), and notifications / admin_audit carry no FK to either table. So no cascade or SET NULL can fire, and
--     notifications and admin_audit rows are left exactly as they are. The block asserts this from pg_constraint.
--   * messages.conversation_id -> conversations is ON DELETE CASCADE in the other direction (deleting a conversation deletes its
--     messages); deleting messages never touches the conversation. The conversation stays.
--   * The only triggers on messages are BEFORE/AFTER INSERT (stamp sender, age rule, screening, touch conversation) and BEFORE
--     UPDATE (MESSAGE_IMMUTABLE). On content_reports they are AFTER/BEFORE INSERT (auto-hide, rate limit). There is no DELETE
--     trigger and no rule on either table, so MESSAGE_IMMUTABLE (an UPDATE guard) does not fire. The block asserts this live.
--   * RLS: nobody has DELETE on either table, but this file runs as the migration role (SET ROLE postgres), which is the table
--     owner / bypasses RLS. No policy, grant or trigger is changed. Both tables are locked for the few milliseconds of the
--     transaction so the before/after row counts cannot be disturbed by a concurrent write.
--
-- SAFETY
--   * Re-run: a second run finds no such messages and raises "nothing to delete" (and the ledger refuses a recorded file anyway).
--   * Public logs: no id, no total and no table size is printed. Messages name only the check that failed.
--   * Apply: dry first, then -f apply=true after Berke's go (production-db approval).
-- ═══════════════════════════════════════════════════════════════════════════

SET ROLE postgres;

BEGIN;

SET LOCAL lock_timeout = '5s';

DO $$
DECLARE
  c_bodies constant text[] := ARRAY[
    'QA test 1 (admin video, please keep)',
    'QA test 2 (admin video, please remove)',
    'QA test 3 (admin video, remove + block demo)',
    'QA test 4 (admin video, confirm demo, keep)',
    'QA test 5 (admin video, race fix, keep)'
  ];
  c_details constant text := 'QA test report for the admin video';
  v_msg_ids   uuid[];
  v_n_msgs    integer;
  v_n_distinct_bodies integer;
  v_senders   integer;
  v_convs     integer;
  v_sender    uuid;
  v_conv      uuid;
  v_other     uuid;
  v_init      uuid;
  v_recip     uuid;
  v_n_reports integer;
  v_reports_all integer;
  v_bad       integer;
  v_msgs_before bigint;
  v_reps_before bigint;
  v_msgs_after  bigint;
  v_reps_after  bigint;
  v_del_reps  integer;
  v_del_msgs  integer;
BEGIN
  IF to_regclass('public.messages') IS NULL OR to_regclass('public.content_reports') IS NULL
     OR to_regclass('public.conversations') IS NULL OR to_regclass('public.profiles') IS NULL
     OR to_regclass('auth.users') IS NULL THEN
    RAISE EXCEPTION 'REFUSING: messages / content_reports / conversations / profiles / auth.users missing. Nothing deleted.';
  END IF;

  LOCK TABLE public.messages, public.content_reports IN SHARE ROW EXCLUSIVE MODE;

  -- ── The delete must be unable to cascade, and no delete trigger or rule may exist ────────────────────────────────────
  IF EXISTS (SELECT 1 FROM pg_constraint
              WHERE contype = 'f'
                AND confrelid IN ('public.messages'::regclass, 'public.content_reports'::regclass)) THEN
    RAISE EXCEPTION 'REFUSING: a foreign key now references messages or content_reports; review the delete. Nothing deleted.';
  END IF;
  IF EXISTS (SELECT 1 FROM pg_trigger
              WHERE tgrelid IN ('public.messages'::regclass, 'public.content_reports'::regclass)
                AND NOT tgisinternal
                AND (tgtype & 8) <> 0) THEN
    RAISE EXCEPTION 'REFUSING: a DELETE trigger exists on messages or content_reports. Nothing deleted.';
  END IF;
  IF EXISTS (SELECT 1 FROM pg_rewrite
              WHERE ev_class IN ('public.messages'::regclass, 'public.content_reports'::regclass)
                AND ev_type = '4') THEN   -- pg_rewrite.ev_type: 1 SELECT, 2 UPDATE, 3 INSERT, 4 DELETE
    RAISE EXCEPTION 'REFUSING: a DELETE rule exists on messages or content_reports. Nothing deleted.';
  END IF;

  -- ── Find the messages ────────────────────────────────────────────────────────────────────────────────────────────────
  SELECT array_agg(m.id), count(*), count(DISTINCT m.body), count(DISTINCT m.sender_id), count(DISTINCT m.conversation_id)
    INTO v_msg_ids, v_n_msgs, v_n_distinct_bodies, v_senders, v_convs
    FROM public.messages m
   WHERE m.body = ANY (c_bodies);

  IF v_n_msgs = 0 THEN
    RAISE EXCEPTION 'Nothing to delete: none of the five QA test messages exist (already cleaned up?). Nothing changed.';
  END IF;
  IF v_n_msgs IS DISTINCT FROM 5 OR v_n_distinct_bodies IS DISTINCT FROM 5 THEN
    RAISE EXCEPTION 'REFUSING: expected exactly one message per QA sentence (5 in all), found a different shape. Nothing deleted.';
  END IF;
  IF v_senders IS DISTINCT FROM 1 OR v_convs IS DISTINCT FROM 1 THEN
    RAISE EXCEPTION 'REFUSING: the five messages do not share one sender and one conversation. Nothing deleted.';
  END IF;

  SELECT m.sender_id, m.conversation_id INTO v_sender, v_conv FROM public.messages m WHERE m.id = v_msg_ids[1];
  IF v_sender IS NULL THEN
    RAISE EXCEPTION 'REFUSING: the messages have no sender. Nothing deleted.';
  END IF;

  IF EXISTS (SELECT 1 FROM public.messages m
              WHERE m.id = ANY (v_msg_ids)
                AND (m.created_at AT TIME ZONE 'UTC')::date IS DISTINCT FROM DATE '2026-12-10') THEN
    RAISE EXCEPTION 'REFUSING: a test message was not created on 2026-12-10 (UTC). Nothing deleted.';
  END IF;

  -- ── The conversation and the two accounts ────────────────────────────────────────────────────────────────────────────
  SELECT c.initiator_id, c.recipient_id INTO v_init, v_recip FROM public.conversations c WHERE c.id = v_conv;
  IF v_init IS NULL OR v_recip IS NULL THEN
    RAISE EXCEPTION 'REFUSING: the conversation is missing or has lost a participant. Nothing deleted.';
  END IF;
  IF v_sender IS DISTINCT FROM v_init AND v_sender IS DISTINCT FROM v_recip THEN
    RAISE EXCEPTION 'REFUSING: the sender is not a participant of the conversation. Nothing deleted.';
  END IF;
  IF v_init IS NOT DISTINCT FROM v_recip THEN
    RAISE EXCEPTION 'REFUSING: the conversation has the same account on both sides. Nothing deleted.';
  END IF;
  v_other := CASE WHEN v_sender IS NOT DISTINCT FROM v_init THEN v_recip ELSE v_init END;

  IF (SELECT count(*) FROM public.profiles p WHERE p.id IN (v_init, v_recip) AND p.role IS NOT DISTINCT FROM 'customer') IS DISTINCT FROM 2 THEN
    RAISE EXCEPTION 'REFUSING: both accounts must have role customer. Nothing deleted.';
  END IF;
  IF (SELECT count(*) FROM auth.users u WHERE u.id IN (v_init, v_recip) AND u.is_anonymous IS NOT DISTINCT FROM false) IS DISTINCT FROM 2 THEN
    RAISE EXCEPTION 'REFUSING: both accounts must be non-anonymous. Nothing deleted.';
  END IF;

  -- ── The reports ──────────────────────────────────────────────────────────────────────────────────────────────────────
  SELECT count(*) INTO v_reports_all
    FROM public.content_reports r
   WHERE r.content_type = 'message' AND r.content_id = ANY (v_msg_ids);

  SELECT count(*) INTO v_n_reports
    FROM public.content_reports r
   WHERE r.content_type = 'message' AND r.content_id = ANY (v_msg_ids)
     AND r.details IS NOT DISTINCT FROM c_details;

  IF v_reports_all IS DISTINCT FROM 5 OR v_n_reports IS DISTINCT FROM 5 THEN
    RAISE EXCEPTION 'REFUSING: expected exactly five reports on the five messages, all with the QA test details. Nothing deleted.';
  END IF;
  IF (SELECT count(DISTINCT r.content_id) FROM public.content_reports r
       WHERE r.content_type = 'message' AND r.content_id = ANY (v_msg_ids)) IS DISTINCT FROM 5 THEN
    RAISE EXCEPTION 'REFUSING: the five reports do not cover the five messages one each. Nothing deleted.';
  END IF;

  SELECT count(*) INTO v_bad
    FROM public.content_reports r
   WHERE r.content_type = 'message' AND r.content_id = ANY (v_msg_ids)
     AND ( r.reporter_id IS DISTINCT FROM v_other
        OR r.status IS NOT DISTINCT FROM 'pending'
        OR (r.created_at AT TIME ZONE 'UTC')::date IS DISTINCT FROM DATE '2026-12-10' );
  IF v_bad IS DISTINCT FROM 0 THEN
    RAISE EXCEPTION 'REFUSING: a report has the wrong reporter, is still pending, or was not created on 2026-12-10 (UTC). Nothing deleted.';
  END IF;

  -- ── Delete ───────────────────────────────────────────────────────────────────────────────────────────────────────────
  SELECT count(*) INTO v_msgs_before FROM public.messages;
  SELECT count(*) INTO v_reps_before FROM public.content_reports;

  DELETE FROM public.content_reports r
   WHERE r.content_type = 'message' AND r.content_id = ANY (v_msg_ids)
     AND r.details IS NOT DISTINCT FROM c_details;
  GET DIAGNOSTICS v_del_reps = ROW_COUNT;

  DELETE FROM public.messages m WHERE m.id = ANY (v_msg_ids) AND m.body = ANY (c_bodies);
  GET DIAGNOSTICS v_del_msgs = ROW_COUNT;

  SELECT count(*) INTO v_msgs_after FROM public.messages;
  SELECT count(*) INTO v_reps_after FROM public.content_reports;

  IF v_del_reps IS DISTINCT FROM 5 OR v_del_msgs IS DISTINCT FROM 5 THEN
    RAISE EXCEPTION 'ROLLBACK: deleted a different number of reports or messages than the 5 and 5 expected.';
  END IF;
  IF v_reps_after IS DISTINCT FROM v_reps_before - 5 OR v_msgs_after IS DISTINCT FROM v_msgs_before - 5 THEN
    RAISE EXCEPTION 'ROLLBACK: the table counts moved by something other than the 5 and 5 deleted rows.';
  END IF;
  IF EXISTS (SELECT 1 FROM public.messages m WHERE m.body = ANY (c_bodies) OR m.id = ANY (v_msg_ids))
     OR EXISTS (SELECT 1 FROM public.content_reports r WHERE r.content_type = 'message' AND r.content_id = ANY (v_msg_ids)) THEN
    RAISE EXCEPTION 'ROLLBACK: a QA test row is still present after the delete.';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.conversations c WHERE c.id = v_conv)
     OR (SELECT count(*) FROM public.profiles p WHERE p.id IN (v_init, v_recip)) IS DISTINCT FROM 2 THEN
    RAISE EXCEPTION 'ROLLBACK: the conversation or one of the two accounts went missing.';
  END IF;

  RAISE NOTICE 'QA test cleanup: 5 reports and 5 messages deleted; nothing else changed.';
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
VALUES ('20261277_qa_test_reports_cleanup.sql', 'a724f26b70113f9719c2c21c5ba3be84b05afcc3d6f0b33c5322068c7626a1b5')
ON CONFLICT (filename) DO UPDATE
  SET checksum = excluded.checksum, applied_at = now(), applied_by = current_user;
-- ─── ledger:stamp:end ────────────────────────────────────────────────
COMMIT;

RESET ROLE;

-- ─── After applying (Berke / Code, read-only) ────────────────────────────────
--   Re-run daily-health: the notify check ("content report -> admins") should read green. No verify_schema row: this file
--   creates no object and changes no grant, policy, default or function.
