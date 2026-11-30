-- Onboarding Screen 2 Variant B ("s2b") before / after (read-only). Percentages and sample bands only: no counts, ids or
-- e-mails (the repo and its Actions logs are public). One row per metric: (metric, value, sample).
-- Placed in supabase/readonly/ (not supabase/probe_*.sql) because it ships on the Variant B branch beside app code:
-- a probe_*.sql file would make that PR look like a probe PR. Run:
--   gh workflow run supabase-readonly -f file=supabase/readonly/onboarding_s2b_before_after.sql --ref <branch>
-- All Asia/Famagusta days: launch (l0); cut = 2026-12-01, the Variant B go-live (production OTA 0b165c8c @ edcae65e,
-- 2026-12-01 00:05); end_ = exclusive end of the reading window, the start of today (today excluded). A NULL cut or end_
-- makes every row print 'set cut'.
-- The s2b bundle tags EVERY onboarding_events row with runtime_version = '<runtime>+s2b'; new = LIKE '%+s2b', old = the
-- rest, NULL included.
--   sample  size of the denominator as a band, never the number: 'none' (0), 'small' (<20), 'medium' (20-99), 'large' (100+)
--   screen2_yes_old / screen2_yes_new   (offer_granted + offer_denied) ÷ resolved, untagged / '+s2b' rows, events in [cut, end_)
--                                       resolved = offer_granted + offer_denied + offer_later
--   screen2_new_share                   '+s2b' offer_shown ÷ all offer_shown, events in [cut, end_)
--   push_token_before_cutover / _after_cutover   MIXED, NOT per screen: signed-up accounts (auth.users.is_anonymous = false,
--       joined to profiles) with a push token, created in [l0, cut) / [cut, end_). The after-window includes installs still
--       on the old embedded bundle, so it is diluted: read it beside screen2_new_share. Values end in "(mixed)".
with w as (
  select timestamp '2026-11-16 00:00' at time zone 'Asia/Famagusta' as l0,
         (date '2026-12-01')::timestamp at time zone 'Asia/Famagusta' as cut,
         date_trunc('day', now() at time zone 'Asia/Famagusta') at time zone 'Asia/Famagusta' as end_
), e as (
  select coalesce(o.runtime_version like '%+s2b', false) as tagged, o.event, count(*) as n
    from public.onboarding_events o, w
   where o.created_at >= w.cut and o.created_at < w.end_
   group by 1, 2
), c as (
  select coalesce(sum(n) filter (where event = 'offer_shown'   and not tagged), 0) as old_shown,
         coalesce(sum(n) filter (where event = 'offer_granted' and not tagged), 0) as old_granted,
         coalesce(sum(n) filter (where event = 'offer_denied'  and not tagged), 0) as old_denied,
         coalesce(sum(n) filter (where event = 'offer_later'   and not tagged), 0) as old_later,
         coalesce(sum(n) filter (where event = 'offer_shown'   and tagged), 0)     as new_shown,
         coalesce(sum(n) filter (where event = 'offer_granted' and tagged), 0)     as new_granted,
         coalesce(sum(n) filter (where event = 'offer_denied'  and tagged), 0)     as new_denied,
         coalesce(sum(n) filter (where event = 'offer_later'   and tagged), 0)     as new_later
    from e
), p as (
  select count(*) filter (where u.created_at <  w.cut)                               as b_su,
         count(*) filter (where u.created_at <  w.cut and pr.push_token is not null) as b_tok,
         count(*) filter (where u.created_at >= w.cut)                               as a_su,
         count(*) filter (where u.created_at >= w.cut and pr.push_token is not null) as a_tok
    from public.profiles pr
    join auth.users u on u.id = pr.id, w
   where not u.is_anonymous and u.created_at >= w.l0 and u.created_at < w.end_
), r(ord, metric, num, den) as (
  select 1, 'screen2_yes_old',            old_granted + old_denied, old_granted + old_denied + old_later from c union all
  select 2, 'screen2_yes_new',            new_granted + new_denied, new_granted + new_denied + new_later from c union all
  select 3, 'screen2_new_share',          new_shown,                old_shown + new_shown                from c union all
  select 4, 'push_token_before_cutover',  b_tok,                    b_su                                 from p union all
  select 5, 'push_token_after_cutover',   a_tok,                    a_su                                 from p
)
select metric,
       case when w.cut is null or w.end_ is null then 'set cut'
            else coalesce(round(100.0 * num / nullif(den, 0))::int::text
                          || case when metric like 'push_token_%' then ' (mixed)' else '' end, 'n/a') end as value,
       case when w.cut is null or w.end_ is null then 'n/a'
            when den = 0 then 'none' when den < 20 then 'small' when den < 100 then 'medium' else 'large' end as sample
  from r, w
 order by ord;
