-- ═══════════════════════════════════════════════════════════════════════════
-- 20261326 — Döveç: remove the admin mock enquiry from Berke's v16 check (round 4; the sent TEST-1 stays)
-- ═══════════════════════════════════════════════════════════════════════════
--
-- WHY: Berke sends one more admin enquiry through Preview to check dovec-lead v16, and asked for that check enquiry to be
-- deleted again, keeping TEST-1. 20261323 (round 3) is applied and its ledger row refuses a rerun, so this is a new file
-- with the same rules. Apply only AFTER that check enquiry has been sent (a run before it is a no-op that uses the file up).
--
-- Data only. No table, column, policy, grant, trigger or function is created or changed. No profile is written.
--
-- WHY NO IDS OR NUMBERS: supabase-migrate prints this file to a PUBLIC Actions log. Rows are chosen by predicate
-- (status / is_test / owner role) and every message is fixed text; nothing here names a user, an id, an email or a count.
-- The one output line says only "removed: yes" or "removed: no".
--
-- What goes: every row with status 'mock' that is not the test row (the dovec-lead function settles an enquiry as 'mock'
-- when the live send is switched off: no attempt, no HTTP status, no sent_at). One, several or none.
-- What stays: the test row (is_test AND status 'sent'), exactly as it is, contact included: the whole row is captured
-- before the delete and compared after (IS NOT DISTINCT FROM); any change aborts and rolls back.
--
-- The precondition aborts the whole file (nothing deleted, "stop and ask Berke") unless EVERY row in the table is one of:
--   (a) the test row: is_test AND status = 'sent' (kept, untouched); or
--   (b) an unsent admin mock: NOT is_test AND status = 'mock' AND sent_at IS NULL AND attempts = 0 AND
--       last_http_status IS NULL AND next_attempt_at IS NULL AND user_id belongs to a profile whose role is 'admin'.
-- A non-test row with user_id NULL (a deleted user, wiped by the AFTER DELETE trigger) is NOT proven admin: abort.
-- An unsent test row (mock / pending / retry), a sent, retrying, rejected or failed customer enquiry: abort.
-- So once a customer has enquired, this file can only abort: apply it before customers can reach the form.
-- Zero mock rows is a valid clean state (a no-op). Zero test rows passes too (nothing to keep).
--
-- TRIGGERS / FOREIGN KEYS on dovec_leads (as established for 20261323 from supabase/migrations): the only triggers are
-- BEFORE INSERT (rate limit, 20261229) and BEFORE INSERT OR UPDATE OF status (stamp, 20261241); neither fires on DELETE,
-- and no foreign key references the table, so the DELETE cascades nothing.
-- The migration runs as postgres (table owner), which bypasses RLS and needs no service_role DELETE grant; none is added.
--
-- Not touched: dovec_lead_external_seq (the next enquiry carries on from where it is), profiles, dovec_settings, or
-- anything else.
--
-- WHO CAN READ / WRITE WHAT: unchanged. dovec_leads keeps RLS on with zero policies and no privilege for any app role;
-- this file only deletes rows as the owner. No policy or grant is added, changed or removed.
--
-- NO verify_schema OBJECT: it creates nothing, so there is nothing for verify_schema.sql to register (as 20261323).
--
-- Re-runnable: after it applies, a second run is refused by the ledger; forced, it deletes only rows matching (b). Not
-- reversible for the deleted rows (they are unsent admin mocks by proof).

SET ROLE postgres;

BEGIN;

SET LOCAL lock_timeout = '5s';

-- Writers block until COMMIT (reads still work), so no send can land between the check and the DELETE; lock_timeout bounds the wait.
LOCK TABLE public.dovec_leads IN SHARE ROW EXCLUSIVE MODE;

DO $$
DECLARE
  v_had_test  boolean;
  v_before    jsonb;
  v_removed   boolean;
BEGIN
  IF to_regclass('public.dovec_leads') IS NULL THEN
    RAISE EXCEPTION '20261229 is not applied: apply it before this file';
  END IF;

  IF EXISTS (
    SELECT 1 FROM public.dovec_leads l
     WHERE NOT (
           (l.is_test AND l.status = 'sent')
        OR (NOT l.is_test
            AND l.status = 'mock'
            AND l.sent_at IS NULL AND l.attempts = 0 AND l.last_http_status IS NULL AND l.next_attempt_at IS NULL
            AND EXISTS (SELECT 1 FROM public.profiles p WHERE p.id = l.user_id AND p.role = 'admin'))
     )
  ) THEN
    RAISE EXCEPTION 'dovec_leads holds a row that is neither the sent test row nor an unsent admin mock row: stop and ask Berke';
  END IF;

  SELECT true, to_jsonb(l) INTO v_had_test, v_before FROM public.dovec_leads l WHERE l.is_test;
  v_had_test := COALESCE(v_had_test, false);

  DELETE FROM public.dovec_leads WHERE status = 'mock' AND NOT is_test;
  v_removed := FOUND;

  IF EXISTS (SELECT 1 FROM public.dovec_leads WHERE status = 'mock' AND NOT is_test) THEN
    RAISE EXCEPTION 'a non-test mock enquiry is still in dovec_leads after the delete';
  END IF;

  IF v_had_test THEN
    IF NOT EXISTS (SELECT 1 FROM public.dovec_leads l
                    WHERE l.is_test AND to_jsonb(l) IS NOT DISTINCT FROM v_before) THEN
      RAISE EXCEPTION 'the sent test enquiry changed or disappeared: nothing applied';
    END IF;
  ELSIF EXISTS (SELECT 1 FROM public.dovec_leads WHERE is_test) THEN
    RAISE EXCEPTION 'a test enquiry appeared during the delete: nothing applied';
  END IF;

  RAISE NOTICE 'removed: %', CASE WHEN v_removed THEN 'yes' ELSE 'no' END;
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
VALUES ('20261326_dovec_mock_lead_cleanup_4.sql', '8af19010466dbf4a738f1d90332e360f36016284adb7ea80497b06a6b3160b99')
ON CONFLICT (filename) DO UPDATE
  SET checksum = excluded.checksum, applied_at = now(), applied_by = current_user;
-- ─── ledger:stamp:end ────────────────────────────────────────────────
COMMIT;

RESET ROLE;
