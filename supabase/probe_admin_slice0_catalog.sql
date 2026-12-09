-- READ-ONLY catalog probe for admin redesign slice 0: confirms the live catalogs before the slice-0 shapes freeze.
-- One SELECT, one json result. Catalog tables and function definitions only: no user rows, no counts of users or
-- rows, no ids, e-mails or tokens, and cron.job.command is used in WHERE only, never selected.
-- Results are sealed (Actions logs are public); open with `node scripts/readonly-results.mjs <run-id>`.
-- Sections: s1 constraints, s2/s2b triggers, s3 policies, s4/s4b functions, s5 columns, s6/s6b privileges,
-- s7 jwt-claim setters, s8 definer fns on partner tables, s9 profile role/ban writers, s10 cron, s11 name collisions.
with
partner_tables(t) as (values
  ('eatery_partners'),('dealers'),('towing_companies'),('driving_schools'),('hotels'),
  ('estate_agencies'),('dovec_projects'),('properties'),('vehicles'),('eatery_menu_items'),
  ('eatery_photos'),('eatery_item_options'),('eatery_orders'),('driving_school_branches'),
  ('property_images'),('vehicle_images'),('vehicle_sources'),('dovec_settings'),
  ('partner_booking_requests'),('home_services')),
fns as (
  select p.oid, n.nspname, p.proname, p.prosecdef, p.prosrc,
         p.proname || '(' || pg_get_function_identity_arguments(p.oid) || ')' as sig
  from pg_proc p join pg_namespace n on n.oid = p.pronamespace
  where n.nspname in ('public','private')),
s4_targets(sig) as (values
  ('public.search_content(text,double precision,double precision)'),
  ('public.guard_profile_ban_column()'),('public.hs_guard_owner_update()'),
  ('public.dovec_projects_visible()'),('public.is_previewer()')),
s4b_targets(sig) as (values
  ('public.is_admin()'),('public.get_my_role()'),('public.is_anonymous_session()'),
  ('public.handle_new_user()'),('public.delete_own_account()'),
  ('public.admin_set_listing_hidden(uuid,boolean)'),('public.admin_rental_set_live(uuid,boolean)'),
  ('public.admin_data_jobs()'),('public.data_jobs_overview(timestamp with time zone)'),
  ('public.insert_notification(uuid,text,text)'))
select json_build_object(
  's1_constraints', (select coalesce(json_agg(json_build_object('table', c.conrelid::regclass::text, 'name', c.conname,
        'def', pg_get_constraintdef(c.oid)) order by c.conrelid::regclass::text, c.conname), '[]'::json)
      from pg_constraint c
      where (c.conrelid = to_regclass('public.profiles') and c.conname = 'profiles_role_check')
         or (c.conrelid = to_regclass('public.content_reports') and c.contype = 'c'
             and (pg_get_constraintdef(c.oid) ilike '%content_type%' or pg_get_constraintdef(c.oid) ilike '%status%'))),
  's2_profiles_triggers', (select coalesce(json_agg(json_build_object('name', g.tgname, 'enabled', g.tgenabled::text,
        'def', pg_get_triggerdef(g.oid)) order by g.tgname), '[]'::json)
      from pg_trigger g where g.tgrelid = to_regclass('public.profiles') and not g.tgisinternal),
  's2b_eatery_orders_triggers', (select coalesce(json_agg(g.tgname order by g.tgname), '[]'::json)
      from pg_trigger g where g.tgrelid = to_regclass('public.eatery_orders') and not g.tgisinternal),
  's3_policies', (select coalesce(json_agg(json_build_object('table', pp.tablename, 'name', pp.policyname,
        'permissive', pp.permissive, 'roles', pp.roles::text, 'cmd', pp.cmd, 'qual', pp.qual, 'with_check', pp.with_check)
        order by pp.tablename, pp.policyname), '[]'::json)
      from pg_policies pp where pp.schemaname = 'public' and pp.tablename in (
        'profiles','content_reports','eatery_partners','eatery_menu_items','eatery_photos','eatery_item_options',
        'eatery_orders','dealers','vehicles','vehicle_images','vehicle_sources','towing_companies','driving_schools',
        'driving_school_branches','properties','property_images','estate_agencies','dovec_projects','dovec_settings',
        'hotels','partner_booking_requests','home_services','marketplace_listings','messages','reviews','questions',
        'answers','facilities','places')),
  's4_functions', (select coalesce(json_agg(json_build_object('target', t.sig, 'exists', to_regprocedure(t.sig) is not null,
        'secdef', (select p.prosecdef from pg_proc p where p.oid = to_regprocedure(t.sig)),
        'def', case when to_regprocedure(t.sig) is not null then pg_get_functiondef(to_regprocedure(t.sig)) end,
        'same_name_signatures', (select coalesce(json_agg(f.nspname || '.' || f.sig), '[]'::json) from fns f
            where f.proname = split_part(split_part(t.sig, '.', 2), '(', 1))
        ) order by t.sig), '[]'::json) from s4_targets t),
  's4b_functions', (select coalesce(json_agg(json_build_object('target', t.sig, 'exists', to_regprocedure(t.sig) is not null,
        'secdef', (select p.prosecdef from pg_proc p where p.oid = to_regprocedure(t.sig)),
        'md5_def', case when to_regprocedure(t.sig) is not null then md5(pg_get_functiondef(to_regprocedure(t.sig))) end,
        'proacl', (select p.proacl::text from pg_proc p where p.oid = to_regprocedure(t.sig)),
        'same_name_signatures', (select coalesce(json_agg(f.nspname || '.' || f.sig), '[]'::json) from fns f
            where f.proname = split_part(split_part(t.sig, '.', 2), '(', 1))
        ) order by t.sig), '[]'::json) from s4b_targets t),
  's5_columns', (select coalesce(json_agg(json_build_object('table', c.table_schema || '.' || c.table_name,
        'column', c.column_name, 'type', c.data_type, 'nullable', c.is_nullable)
        order by c.table_schema, c.table_name, c.ordinal_position), '[]'::json)
      from information_schema.columns c
      where (c.table_schema = 'auth' and c.table_name in ('sessions','users'))
         or (c.table_schema = 'public' and c.table_name = 'content_reports')
         or (c.table_schema = 'public' and c.table_name in ('eatery_partners','dealers','towing_companies','driving_schools',
               'hotels','estate_agencies','dovec_projects','properties')
             and c.column_name in ('id','name','title','agency_id','dealer_id','is_active','status','listed',
               'is_rental_company','is_demo','source'))),
  's6_privileges', json_build_object(
      'postgres_select_auth_sessions', has_table_privilege('postgres', to_regclass('auth.sessions'), 'SELECT'),
      'postgres_select_auth_users', has_table_privilege('postgres', to_regclass('auth.users'), 'SELECT'),
      'home_services_is_partner_column_exists', exists (select 1 from pg_attribute a
          where a.attrelid = to_regclass('public.home_services') and a.attname = 'is_partner' and not a.attisdropped),
      'authenticated_update_home_services_is_partner', case when exists (select 1 from pg_attribute a
          where a.attrelid = to_regclass('public.home_services') and a.attname = 'is_partner' and not a.attisdropped)
          then has_column_privilege('authenticated', to_regclass('public.home_services'), 'is_partner', 'UPDATE') end,
      'profiles_owner', (select pg_get_userbyid(c.relowner) from pg_class c where c.oid = to_regclass('public.profiles')),
      'schema_private_exists', exists (select 1 from pg_namespace where nspname = 'private'),
      'schema_private_nspacl', (select n.nspacl::text from pg_namespace n where n.nspname = 'private')),
  's6b_default_acl', (select coalesce(json_agg(json_build_object('role', pg_get_userbyid(d.defaclrole),
        'schema', (select nspname from pg_namespace where oid = d.defaclnamespace),
        'objtype', d.defaclobjtype::text, 'acl', d.defaclacl::text)
        order by pg_get_userbyid(d.defaclrole), d.defaclobjtype::text), '[]'::json) from pg_default_acl d),
  's7_jwt_claim_setters', (select coalesce(json_agg(f.nspname || '.' || f.sig order by f.nspname, f.sig), '[]'::json)
      from fns f where f.prosrc ilike '%set_config%' and f.prosrc ilike '%request.jwt%'),
  's8_definer_on_partner_tables', (select coalesce(json_agg(json_build_object('function', f.nspname || '.' || f.sig,
        'anon_execute', has_function_privilege('anon', f.oid, 'EXECUTE'),
        'authenticated_execute', has_function_privilege('authenticated', f.oid, 'EXECUTE'),
        'tables', (select json_agg(pt.t order by pt.t) from partner_tables pt where f.prosrc ~* ('\m' || pt.t || '\M')))
        order by f.sig), '[]'::json)
      from fns f where f.nspname = 'public' and f.prosecdef
        and exists (select 1 from partner_tables pt where f.prosrc ~* ('\m' || pt.t || '\M'))),
  's9_profile_role_or_ban_writers', (select coalesce(json_agg(f.nspname || '.' || f.sig order by f.nspname, f.sig), '[]'::json)
      from fns f where f.prosrc ~* 'upd[a]te\s+(public\.)?profiles\M'
        and f.prosrc ~* '(\mrole|ugc_banned_until)\s*='),
  's10_cron_on_partner_tables', (select coalesce(json_agg(json_build_object('job', j.jobname, 'active', j.active)
        order by j.jobname), '[]'::json)
      from cron.job j where exists (select 1 from partner_tables pt where j.command ~* ('\m' || pt.t || '\M'))),
  's11_name_collisions', json_build_object(
      'private_admin_audit', to_regclass('private.admin_audit') is not null,
      'private_partner_off', to_regclass('private.partner_off') is not null,
      'functions', (select coalesce(json_agg(f.nspname || '.' || f.sig order by f.nspname, f.sig), '[]'::json)
          from fns f where f.proname in ('admin_find_users','admin_recent_signups','admin_user_card','admin_set_user_role',
            'admin_set_user_blocked','admin_audit_recent','admin_partner_directory','admin_partner_listings',
            'admin_set_partner_off','admin_undo_partner_off','partner_switches','admin_global_search',
            'admin_moderate_report','guard_provider_profile')))
) as admin_slice0_catalog;
