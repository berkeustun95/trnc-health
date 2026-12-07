-- Onboarding Screen 2 Variant B ("s2b"), first week (read-only; Berke 2026-12-07). Percentages and ratios only: no counts,
-- ids or e-mails (the repo and its Actions logs are public). One row per metric: (metric, value, sample).
-- All Asia/Famagusta days. Cut = 2026-12-01 (production OTA 0b165c8c @ edcae65e, 00:05); the cut day itself is left out.
--   new week  2026-12-02 .. 2026-12-06 (5 days)      pre-cut week  2026-11-23 .. 2026-11-29 (7 days, nothing tagged yet)
-- New = runtime_version LIKE '%+s2b' (every row from the s2b bundle, 1.4.4 embedded included); old = the rest, NULL included.
--   value   an integer-rounded percentage (a ratio for spike rows), 'n/a' when its denominator is empty
--   sample  size of the denominator as a band, never the number: 'none' (0), 'small' (<20), 'medium' (20-99), 'large' (100+)
-- Rows:
--   choice_*                        share of the three Start choices, new week
--   screen2_yes_*                   "Bildirimleri aç" yes-rate: (offer_granted + offer_denied) ÷ resolved
--   screen2_os_allowed_*            offer_granted ÷ resolved; resolved = offer_granted + offer_denied + offer_later
--     _new             '+s2b' rows, new week
--     _old_concurrent  untagged rows, new week (phones still on an old bundle: a skewed, usually small group)
--     _old_precut      all rows, pre-cut week (the old design's last full week)
--   screen2_new_share               '+s2b' offer_shown ÷ all offer_shown, new week
--   push_token_before_cutover       signed-up accounts (auth.users.is_anonymous = false, joined to profiles) created
--                                   2026-11-16 .. 2026-11-30 whose profiles row holds a push token
--   push_token_after_cutover        the same, created in the new week. "(mixed)": includes installs still on an old bundle,
--                                   and these accounts are younger (less time to allow notifications later)
--   push_token_control              the same, created 2026-10-16 .. 2026-11-15 (before onboarding v2), re-read now:
--                                   the ~69% baseline as it stands today
--   spike:<event>                   new-week daily average ÷ pre-cut-week daily average, then the busiest new-week day ÷
--                                   the new-week daily average; 'SPIKE' when either is 3x / 4x or more and the new week has
--                                   20+ rows (onboarding_events_weekly.sql's thresholds)
with w as (
  select timestamp '2026-10-16 00:00' at time zone 'Asia/Famagusta' as b0,   -- control start
         timestamp '2026-11-16 00:00' at time zone 'Asia/Famagusta' as l0,   -- v2 launch
         timestamp '2026-11-23 00:00' at time zone 'Asia/Famagusta' as p0,   -- pre-cut week start
         timestamp '2026-11-30 00:00' at time zone 'Asia/Famagusta' as p1,   -- pre-cut week end (exclusive)
         timestamp '2026-12-01 00:00' at time zone 'Asia/Famagusta' as cut,  -- Variant B go-live day
         timestamp '2026-12-02 00:00' at time zone 'Asia/Famagusta' as n0,   -- new week start
         timestamp '2026-12-07 00:00' at time zone 'Asia/Famagusta' as n1    -- new week end (exclusive)
), e as (
  select o.event,
         count(*) filter (where o.created_at >= w.n0 and coalesce(o.runtime_version like '%+s2b', false))     as n_new,
         count(*) filter (where o.created_at >= w.n0 and not coalesce(o.runtime_version like '%+s2b', false)) as n_old,
         count(*) filter (where o.created_at >= w.n0)                                                     as n,
         count(*) filter (where o.created_at <  w.p1)                                                     as n_pre
    from public.onboarding_events o, w
   where (o.created_at >= w.p0 and o.created_at < w.p1) or (o.created_at >= w.n0 and o.created_at < w.n1)
   group by o.event
), c as (
  select coalesce(sum(n) filter (where event = 'start_choice_signup'), 0)       as ch_signup,
         coalesce(sum(n) filter (where event = 'start_choice_signin'), 0)       as ch_signin,
         coalesce(sum(n) filter (where event = 'start_choice_guest'), 0)        as ch_guest,
         coalesce(sum(n_new) filter (where event = 'offer_shown'), 0)           as new_shown,
         coalesce(sum(n_new) filter (where event = 'offer_granted'), 0)         as new_granted,
         coalesce(sum(n_new) filter (where event = 'offer_denied'), 0)          as new_denied,
         coalesce(sum(n_new) filter (where event = 'offer_later'), 0)           as new_later,
         coalesce(sum(n_old) filter (where event = 'offer_shown'), 0)           as old_shown,
         coalesce(sum(n_old) filter (where event = 'offer_granted'), 0)         as old_granted,
         coalesce(sum(n_old) filter (where event = 'offer_denied'), 0)          as old_denied,
         coalesce(sum(n_old) filter (where event = 'offer_later'), 0)           as old_later,
         coalesce(sum(n_pre) filter (where event = 'offer_granted'), 0)         as pre_granted,
         coalesce(sum(n_pre) filter (where event = 'offer_denied'), 0)          as pre_denied,
         coalesce(sum(n_pre) filter (where event = 'offer_later'), 0)           as pre_later
    from e
), p as (
  select count(*) filter (where u.created_at >= w.l0 and u.created_at < w.cut)                               as be,
         count(*) filter (where u.created_at >= w.l0 and u.created_at < w.cut and pr.push_token is not null) as be_tok,
         count(*) filter (where u.created_at >= w.n0)                                                        as af,
         count(*) filter (where u.created_at >= w.n0 and pr.push_token is not null)                          as af_tok,
         count(*) filter (where u.created_at <  w.l0)                                                        as co,
         count(*) filter (where u.created_at <  w.l0 and pr.push_token is not null)                          as co_tok
    from public.profiles pr
    join auth.users u on u.id = pr.id, w
   where not u.is_anonymous
     and ((u.created_at >= w.b0 and u.created_at < w.cut) or (u.created_at >= w.n0 and u.created_at < w.n1))
), r(ord, metric, num, den) as (
  select 1,  'choice_signup',                     ch_signup,                 ch_signup + ch_signin + ch_guest         from c union all
  select 2,  'choice_signin',                     ch_signin,                 ch_signup + ch_signin + ch_guest         from c union all
  select 3,  'choice_guest',                      ch_guest,                  ch_signup + ch_signin + ch_guest         from c union all
  select 4,  'screen2_yes_new',                   new_granted + new_denied,  new_granted + new_denied + new_later     from c union all
  select 5,  'screen2_os_allowed_new',            new_granted,               new_granted + new_denied + new_later     from c union all
  select 6,  'screen2_yes_old_concurrent',        old_granted + old_denied,  old_granted + old_denied + old_later     from c union all
  select 7,  'screen2_os_allowed_old_concurrent', old_granted,               old_granted + old_denied + old_later     from c union all
  select 8,  'screen2_yes_old_precut',            pre_granted + pre_denied,  pre_granted + pre_denied + pre_later     from c union all
  select 9,  'screen2_os_allowed_old_precut',     pre_granted,               pre_granted + pre_denied + pre_later     from c union all
  select 10, 'screen2_new_share',                 new_shown,                 new_shown + old_shown                    from c union all
  select 11, 'push_token_before_cutover',         be_tok,                    be                                       from p union all
  select 12, 'push_token_after_cutover',          af_tok,                    af                                       from p union all
  select 13, 'push_token_control',                co_tok,                    co                                       from p
), daily as (
  select o.event, (o.created_at at time zone 'Asia/Famagusta')::date as day, count(*) as n
    from public.onboarding_events o, w
   where o.created_at >= w.n0 and o.created_at < w.n1
   group by 1, 2
), spike as (
  select e.event, e.n, e.n_pre, coalesce(max(d.n), 0) as peak
    from e left join daily d on d.event = e.event
   group by e.event, e.n, e.n_pre
), band(lo, label) as (
  values (0, 'none'), (1, 'small'), (20, 'medium'), (100, 'large')
)
select metric, value, sample from (
  select ord, metric,
         coalesce(round(100.0 * num / nullif(den, 0))::int::text || '%'
                  || case when metric = 'push_token_after_cutover' then ' (mixed)' else '' end, 'n/a') as value,
         (select label from band where lo <= den order by lo desc limit 1) as sample
    from r
  union all
  select 100, 'spike:' || event,
         case when n_pre = 0 then case when n = 0 then '-' else 'new' end
              else to_char(round((n / 5.0) / (n_pre / 7.0), 1), 'FM9990.0') || 'x' end
         || ' / peak ' ||
         case when n = 0 then '-' else to_char(round(peak / (n / 5.0), 1), 'FM9990.0') || 'x' end
         || case when n >= 20 and ((n_pre > 0 and (n / 5.0) / (n_pre / 7.0) >= 3) or peak / (n / 5.0) >= 4)
                 then ' SPIKE' else ' ok' end,
         (select label from band where lo <= n order by lo desc limit 1)
    from spike
) x
 order by ord, metric;
