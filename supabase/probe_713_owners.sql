-- #713 pre-apply probe (read-only; result is SEALED, opened only on Berke's Mac into the vault; no ids, no emails).
-- Q1: how many accounts can use the new photo-change flow at all = signed-in, non-admin, non-guest accounts that are the
--     submitter or the claimed provider of an ACTIVE Keşfet place (who request_place_photo_change in 20261266 accepts).
-- Q2: does any NON-ADMIN account own an APPROVED event (organizer_id set)? 20261264 sends such an owner's edit back to
--     review; PLAN-v1 says nobody can hit that today. Expected: 0. Split by upcoming / past, plus the organiser-role count.
select json_build_object(
  'q1_live_place_owner_accounts', (
    select count(distinct u.uid) from (
      select submitted_by as uid from public.places where status = 'active' and submitted_by is not null
      union
      select provider_id from public.places where status = 'active' and provider_id is not null
    ) u
    join public.profiles p on p.id = u.uid
    join auth.users au on au.id = u.uid
    where p.role is distinct from 'admin' and not coalesce(au.is_anonymous, false)),
  'q2_approved_events_non_admin_owner', (
    select count(*) from public.events e join public.profiles p on p.id = e.organizer_id
    where e.status = 'approved' and p.role is distinct from 'admin'),
  'q2_of_which_upcoming', (
    select count(*) from public.events e join public.profiles p on p.id = e.organizer_id
    where e.status = 'approved' and p.role is distinct from 'admin'
      and coalesce(e.end_date, e.start_date) >= now()),
  'q2_distinct_non_admin_owner_accounts', (
    select count(distinct e.organizer_id) from public.events e join public.profiles p on p.id = e.organizer_id
    where e.status = 'approved' and p.role is distinct from 'admin'),
  'q2_events_with_organizer_but_no_profile', (
    select count(*) from public.events e
    where e.status = 'approved' and e.organizer_id is not null
      and not exists (select 1 from public.profiles p where p.id = e.organizer_id)),
  'control_approved_events_any_owner', (select count(*) from public.events where status = 'approved'),
  'control_approved_events_admin_owner', (
    select count(*) from public.events e join public.profiles p on p.id = e.organizer_id
    where e.status = 'approved' and p.role = 'admin'),
  'organizer_role_accounts', (select count(*) from public.profiles where role = 'organizer'),
  'events_status_values', (select json_agg(distinct status) from public.events)
) as probe_713_owners;
