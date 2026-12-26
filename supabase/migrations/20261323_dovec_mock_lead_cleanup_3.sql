-- ═══════════════════════════════════════════════════════════════════════════
-- 20261323 — Döveç: remove admin mock enquiries before go-live (round 3; the sent TEST-1 stays)
-- ═══════════════════════════════════════════════════════════════════════════
--
-- Same idea as 20261233 / 20261237 (both applied; their ledger refuses a rerun), but the rules changed: the one is_test
-- row (external_id TEST-1) was SENT to Döveç on 2026-11-27 and STAYS, untouched. Only admin mock enquiries made during
-- the Preview tries go. Apply after Berke's last Preview try, right before go-live (runbook step 6); not before.
--
-- Data only. No table, column, policy, grant, trigger or function is created or changed. No profile is written.
--
-- WHY NO IDS OR NUMBERS: supabase-migrate prints this file to a PUBLIC Actions log. Rows are chosen by predicate
-- (status / is_test / owner role) and every message is fixed text; nothing here names a user, an id, an email or a count.
--
-- What goes: every row with status 'mock' that is not the test row (the dovec-lead function settles an enquiry as 'mock'
-- when the live send is switched off: no attempt, no HTTP status, no sent_at).
-- What stays: the test row (is_test AND status 'sent'), exactly as it is: status, sent_at and pii_wiped_at are captured
-- before the delete and compared after (IS NOT DISTINCT FROM); a change aborts and rolls back.
--
-- The precondition aborts the whole file (nothing deleted, "stop and ask Berke") unless EVERY row in the table is one of:
--   (a) the test row: is_test AND status = 'sent' (kept, untouched); or
--   (b) an unsent admin mock: NOT is_test AND status = 'mock' AND sent_at IS NULL AND attempts = 0 AND
--       last_http_status IS NULL AND next_attempt_at IS NULL AND user_id belongs to a profile whose role is 'admin'.
-- A non-test row with user_id NULL (a deleted user, wiped by the AFTER DELETE trigger) is NOT proven admin: abort.
-- An unsent test row (mock / pending / retry), a sent, retrying, rejected or failed customer enquiry: abort.
-- Zero mock rows is a valid clean state (a no-op). Zero test rows passes too (nothing to keep).
--
-- TRIGGERS on dovec_leads, read from supabase/migrations (20261229 .. 20261246, grep of CREATE TRIGGER): dovec_leads_rate_limit
-- (BEFORE INSERT, 20261229) and dovec_leads_stamp_status (BEFORE INSERT OR UPDATE OF status, 20261241). Neither fires on
-- DELETE, so the DELETE has no side effect. 20261240 only replaces the limit function's body; 20261242, 20261243, 20261244,
-- 20261245 and 20261246 create no trigger on this table (the forget trigger dovec_leads_forget_user is on profiles, fires
-- when a profile is deleted, not when a lead is). No rule, no cascade.
-- FOREIGN KEYS: none references dovec_leads (grep of supabase/ for "REFERENCES ... dovec_leads": no match; dovec_leads has only
-- an outgoing FK, to dovec_projects), so the DELETE cannot cascade or be blocked.
-- The migration runs as postgres (table owner), which bypasses RLS and needs no service_role DELETE grant; none is added.
--
-- Not touched: dovec_lead_external_seq (the next enquiry carries on from where it is), profiles, dovec_settings (published),
-- or anything else.
--
-- WHO CAN READ / WRITE WHAT: unchanged. dovec_leads keeps RLS on with zero policies and no privilege for any app role;
-- this file only deletes rows as the owner. No policy or grant is added, changed or removed.
--
-- NO verify_schema OBJECT: it creates nothing (no table, column, function, trigger, grant, default), so there is nothing for
-- verify_schema.sql to register; 20261233 and 20261237 (same shape) have no token either.
--
-- Also on main and unapplied when this was written: 20261246 (sync restart). The two touch different things (a cron job vs.
-- dovec_leads rows), so neither file's own checks depend on the other. But every apply ends with verify_schema QUERY 1 over the
-- whole schema, and its dovec-sync row stays red ("apply 20261246") until 20261246 is applied, so a run of this file alone would
-- end red. Apply them in ONE run, name order: -f files="20261246_dovec_sync_restart.sql 20261323_dovec_mock_lead_cleanup_3.sql".
--
-- Re-runnable: after it applies, a second run is refused by the ledger; forced, it deletes nothing new. Not reversible for
-- the deleted rows (they were unsent admin mocks by proof).

SET ROLE postgres;

BEGIN;

SET LOCAL lock_timeout = '5s';

-- Writers block until COMMIT (reads still work), so no send can land between the check and the DELETE; lock_timeout bounds the wait.
LOCK TABLE public.dovec_leads IN SHARE ROW EXCLUSIVE MODE;

DO $$
DECLARE
  v_had_test  boolean;
  v_status    text;
  v_sent_at   timestamptz;
  v_wiped_at  timestamptz;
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

  SELECT true, l.status, l.sent_at, l.pii_wiped_at INTO v_had_test, v_status, v_sent_at, v_wiped_at
    FROM public.dovec_leads l WHERE l.is_test;
  v_had_test := COALESCE(v_had_test, false);

  DELETE FROM public.dovec_leads WHERE status = 'mock' AND NOT is_test;

  IF EXISTS (SELECT 1 FROM public.dovec_leads WHERE status = 'mock' AND NOT is_test) THEN
    RAISE EXCEPTION 'a non-test mock enquiry is still in dovec_leads after the delete';
  END IF;

  IF v_had_test THEN
    IF NOT EXISTS (SELECT 1 FROM public.dovec_leads l
                    WHERE l.is_test AND l.status IS NOT DISTINCT FROM v_status
                      AND l.sent_at IS NOT DISTINCT FROM v_sent_at
                      AND l.pii_wiped_at IS NOT DISTINCT FROM v_wiped_at) THEN
      RAISE EXCEPTION 'the sent test enquiry changed or disappeared: nothing applied';
    END IF;
  ELSIF EXISTS (SELECT 1 FROM public.dovec_leads WHERE is_test) THEN
    RAISE EXCEPTION 'a test enquiry appeared during the delete: nothing applied';
  END IF;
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
VALUES ('20261323_dovec_mock_lead_cleanup_3.sql', '146483c5d2c3a86b263bb79341572596a13fcb66da8f790cc0109677e3b17d33')
ON CONFLICT (filename) DO UPDATE
  SET checksum = excluded.checksum, applied_at = now(), applied_by = current_user;
-- ─── ledger:stamp:end ────────────────────────────────────────────────
COMMIT;

RESET ROLE;
