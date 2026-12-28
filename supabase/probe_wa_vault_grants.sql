-- WhatsApp orders pre-apply probe for 20261321 (read-only). Mirrors the file's own refusal checks so its apply is not wasted:
-- the Vault schema / views / functions must be closed to anon, authenticated and PUBLIC; the pre-flight facts it relies on.
-- Reads catalogs and settings only: no user rows, no counts of users, no secret values (secret names are counted, never read).
select json_build_object(
  'vault_schema_exists', to_regnamespace('vault') is not null,
  'vault_views_exist', to_regclass('vault.decrypted_secrets') is not null and to_regclass('vault.secrets') is not null,
  'vault_usage_anon', has_schema_privilege('anon', 'vault', 'USAGE'),
  'vault_usage_authenticated', has_schema_privilege('authenticated', 'vault', 'USAGE'),
  'vault_usage_public', exists (select 1 from pg_namespace n, aclexplode(coalesce(n.nspacl, acldefault('n', n.nspowner))) a
                                where n.oid = to_regnamespace('vault') and a.grantee = 0 and a.privilege_type = 'USAGE'),
  'vault_views_app_role_privilege',
     has_table_privilege('anon', 'vault.decrypted_secrets', 'SELECT,INSERT,UPDATE,DELETE')
     or has_table_privilege('authenticated', 'vault.decrypted_secrets', 'SELECT,INSERT,UPDATE,DELETE')
     or has_table_privilege('anon', 'vault.secrets', 'SELECT,INSERT,UPDATE,DELETE')
     or has_table_privilege('authenticated', 'vault.secrets', 'SELECT,INSERT,UPDATE,DELETE')
     or has_any_column_privilege('anon', 'vault.decrypted_secrets', 'SELECT') or has_any_column_privilege('authenticated', 'vault.decrypted_secrets', 'SELECT')
     or has_any_column_privilege('anon', 'vault.secrets', 'SELECT,INSERT,UPDATE') or has_any_column_privilege('authenticated', 'vault.secrets', 'SELECT,INSERT,UPDATE'),
  'vault_functions_open_to_app_roles_or_public', (
     select coalesce(json_agg(p.oid::regprocedure::text order by 1), '[]'::json) from pg_proc p
     where p.pronamespace = to_regnamespace('vault')
       and (has_function_privilege('anon', p.oid, 'EXECUTE') or has_function_privilege('authenticated', p.oid, 'EXECUTE')
            or exists (select 1 from aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) a where a.grantee = 0 and a.privilege_type = 'EXECUTE'))),
  'vault_functions_total', (select count(*) from pg_proc where pronamespace = to_regnamespace('vault')),
  'positive_control_postgres_usage_vault', has_schema_privilege('postgres', 'vault', 'USAGE'),
  'novest_sync_key_secrets', (select count(*) from vault.secrets where name = 'novest_sync_key'),
  'owner_secret_already_present', exists (select 1 from vault.secrets where name = 'ada_owner_user_id'),
  'pg_net_has_timeout_param', exists (select 1 from pg_proc p join pg_namespace n on n.oid = p.pronamespace
                                     where n.nspname = 'net' and p.proname = 'http_post' and 'timeout_milliseconds' = any (p.proargnames)),
  'push_log_kind_check', exists (select 1 from pg_constraint where conrelid = 'public.push_log'::regclass and contype = 'c'
                                 and pg_get_constraintdef(oid) like '%kind%'),
  'objects_1321_already_exist', to_regclass('public.eatery_order_sends') is not null or to_regprocedure('public.ada_is_owner()') is not null
) as probe_wa_vault_grants;
