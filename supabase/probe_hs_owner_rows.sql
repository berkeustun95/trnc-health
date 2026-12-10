-- READ-ONLY probe: do home-services rows with an owner (self-registered, before the door closed) still exist,
-- and could their owners make them public? One SELECT, one json result, BOOLEANS ONLY: no counts, ids, names,
-- phone numbers or timestamps of user rows. Results are sealed (Actions logs are public); open with
-- `node scripts/readonly-results.mjs <run-id>`.
--
-- Background: hs_guard_owner_update() stops a non-admin owner changing owner_id, verified, rejection_reason and
-- status, but not is_partner. hs_select_public shows rows with status = 'active' AND is_partner. So the owner of an
-- ACTIVE, NON-PARTNER row could flip it public. Self-registration closed with 20261012_home_services_partner_only.sql
-- (hs_insert_self WITH CHECK (false)); every owner row therefore predates that migration.
--
-- Keys (all true/false):
--   reader_bypasses_rls                 the probe role skips RLS. If false, every other key may read false for a row it
--                                       cannot see: read nothing into a false then.
--   owner_rows_exist                    any row with an owner_id
--   owner_active_rows_exist             owner row with status = 'active'
--   owner_active_nonpartner_exist       owner row, active, is_partner = false: the exposure set (owner could flip it public)
--   owner_active_partner_exist          owner row, active, is_partner = true: already public by design
--   owner_active_nonpartner_not_hidden  exposure set rows that also have hidden_at IS NULL (null when the column does
--                                       not exist: the repo schema has no hidden_at on home_services)
--   owner_still_provider_role           an exposure-set row whose owner's profile role is still 'home_service_provider'
--   created_at_column_exists            home_services.created_at exists (information_schema)
--   block_migration_in_ledger           schema_migrations_applied has the row for the migration that closed signup
--   block_ledger_row_is_backfill        that ledger row was written by 20261057_ledger_reconcile (applied_by like 'backfill%')
--   owner_active_nonpartner_created_before_block_ledger_row   exposure set row created before the ledger row's time
--   owner_rows_created_after_block_ledger_row   owner row created at or after the ledger row's time
-- The ledger row of 20261012 may be a backfill: its time is an UPPER BOUND of the real block, so "before" does not
-- prove pre-block; "after" = false is the meaningful reading (expected false: a sanity check, not a control).
-- reader_bypasses_rls is the only control: it says whether a false elsewhere can be read as "no such row".
-- When the dating cannot be done, the two dating keys are replaced by "undatable_reason" in plain words.
with
cols as (select column_name from information_schema.columns
         where table_schema = 'public' and table_name = 'home_services'),
blk as (select applied_at from public.schema_migrations_applied
        where filename = '20261012_home_services_partner_only.sql'),
blk_by as (select applied_by from public.schema_migrations_applied
           where filename = '20261012_home_services_partner_only.sql'),
flags as (select
  exists (select 1 from cols where column_name = 'created_at') as has_created,
  exists (select 1 from cols where column_name = 'hidden_at')  as has_hidden,
  exists (select 1 from blk)                                    as has_block),
owners as (select hs.*, to_jsonb(hs) as j from public.home_services hs where hs.owner_id is not null),
expo as (select * from owners where status = 'active' and is_partner = false)
select (jsonb_build_object(
  'reader_bypasses_rls', (select rolbypassrls from pg_catalog.pg_roles where rolname = current_user),
  'owner_rows_exist', exists (select 1 from owners),
  'owner_active_rows_exist', exists (select 1 from owners where status = 'active'),
  'owner_active_nonpartner_exist', exists (select 1 from expo),
  'owner_active_partner_exist', exists (select 1 from owners where status = 'active' and is_partner = true),
  'owner_active_nonpartner_not_hidden', case when (select has_hidden from flags)
      then exists (select 1 from expo where j->>'hidden_at' is null)
      else null end,
  'owner_still_provider_role', exists (select 1 from expo e join public.profiles p on p.id = e.owner_id
      where p.role = 'home_service_provider'),
  'created_at_column_exists', (select has_created from flags),
  'block_migration_in_ledger', (select has_block from flags),
  'block_ledger_row_is_backfill', exists (select 1 from blk_by where applied_by like 'backfill%')
) || case
  when (select has_created and has_block from flags) then jsonb_build_object(
    'owner_active_nonpartner_created_before_block_ledger_row',
      exists (select 1 from expo where (j->>'created_at')::timestamptz < (select applied_at from blk)),
    'owner_rows_created_after_block_ledger_row',
      exists (select 1 from owners where (j->>'created_at')::timestamptz >= (select applied_at from blk)))
  else jsonb_build_object('undatable_reason',
    'created_at column or the ledger row of the migration that closed self-registration is missing')
  end)::json as hs_owner_rows;
