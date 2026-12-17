-- Events organiser 20261290 after-apply probe (read-only; the result is SEALED). Answers check 2 of the apply report with
-- yes/no values only: no user rows, no ids, no counts of people. Safe before the apply too: every read of a table 20261290
-- creates sits behind to_regclass + query_to_xml, so a missing table reads null instead of failing the query.
select json_build_object(
  'ledger_20261290', (select exists (select 1 from public.schema_migrations_applied where filename = '20261290_events_organiser.sql')),
  'settings_table', to_regclass('public.event_admin_settings') is not null,
  'testers_table', to_regclass('public.event_testers') is not null,
  'write_mode', case when to_regclass('public.event_admin_settings') is not null then
      (xpath('/row/v/text()', query_to_xml('select write_mode as v from public.event_admin_settings where id', false, true, '')))[1]::text end,
  'nightlife_gate', case when to_regclass('public.event_admin_settings') is not null then
      (xpath('/row/v/text()', query_to_xml('select nightlife_gate as v from public.event_admin_settings where id', false, true, '')))[1]::text end,
  'approvals_open', case when to_regclass('public.event_admin_settings') is not null then
      (xpath('/row/v/text()', query_to_xml('select approvals_open::text as v from public.event_admin_settings where id', false, true, '')))[1]::text end,
  'settings_rows_is_one', case when to_regclass('public.event_admin_settings') is not null then
      (xpath('/row/v/text()', query_to_xml('select (count(*) = 1)::text as v from public.event_admin_settings', false, true, '')))[1]::text end,
  'approvals_lock_check', (select pg_get_constraintdef(oid) from pg_constraint
                            where conname = 'event_admin_settings_approvals_locked' and conrelid = to_regclass('public.event_admin_settings')),
  'tester_list_empty', case when to_regclass('public.event_testers') is not null then
      (xpath('/row/v/text()', query_to_xml('select (not exists (select 1 from public.event_testers))::text as v', false, true, '')))[1]::text end
) as organiser_settings;
