-- Is the old duty_schedule table empty, and what in the database still uses it? Decides whether the admin tool
-- "Set duty schedule" and the app's read of this table can go. Read-only: yes / no answers and object names, no counts, no rows.
select json_build_object(
  'duty_schedule_exists', to_regclass('public.duty_schedule') is not null,
  'duty_schedule_has_rows', exists (select 1 from public.duty_schedule),
  'positive_control_duty_list_has_rows', exists (select 1 from public.duty_list),
  'role_bypasses_rls', (select rolbypassrls or rolsuper from pg_roles where rolname = current_user),
  'functions_naming_it', (select coalesce(json_agg(p.oid::regprocedure::text order by 1), '[]'::json) from pg_proc p
                           where p.pronamespace = 'public'::regnamespace and p.prosrc ~ '\mduty_schedule\M'),
  'views_naming_it', (select coalesce(json_agg(viewname order by viewname), '[]'::json) from pg_views
                       where schemaname = 'public' and definition ~ '\mduty_schedule\M')
) as probe_duty_schedule_empty;
