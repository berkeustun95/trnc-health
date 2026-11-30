-- Onboarding v2 week-2 report (read-only; Berke 2026-11-30). Percentages and ratios only: no counts, ids or e-mails
-- (the repo and its Actions logs are public). One row per metric: (metric, value, sample).
-- Week 2 = the Asia/Famagusta days 2026-11-23 .. 2026-11-29. Test devices and Preview send nothing since production
-- OTA cec5a28f (live 2026-11-23 evening), so 23 Nov may still hold a few test-phone rows; from 24 Nov it is clean.
--   value   an integer-rounded percentage (or a ratio for spike rows), 'n/a' when its denominator is empty
--   sample  size of the denominator as a band, never the number: 'none' (0), 'small' (<20), 'medium' (20-99),
--           'large' (100+)
-- Rows (same definitions as probe_onboarding_v2_week1.sql / readonly/onboarding_v2_weekly.sql, over week 2):
--   choice_*                       share of the three Start choices (start_choice_signup / _signin / _guest)
--   screen2_tapped_enable          "Bildirimleri aç" yes-rate: (offer_granted + offer_denied) ÷ resolved
--   screen2_os_allowed             offer_granted ÷ resolved; resolved = offer_granted + offer_denied + offer_later
--   screen2_not_now                offer_later ÷ resolved
--   screen2_left_without_choice    (offer_shown − resolved) ÷ offer_shown
--   screen2_reach_first_time_guest offer_shown ÷ start_choice_guest, 24 Nov onward only (first full day of first-time-only
--                                  start_choice logging); offer_shown also counts Screen 2 reached via sign-up / Giriş yap,
--                                  so it can exceed 100%
--   push_token_signed_up_since_launch  signed-up accounts (auth.users.is_anonymous = false) created 2026-11-16 .. 2026-11-29
--                                  whose profiles row holds a push token (onboarding_push_baseline.sql's definition)
--   push_token_signed_up_control   the same for the 30 days before launch (2026-10-16 .. 2026-11-15), re-read now:
--                                  the 72% baseline as it stands today (tokens cleared since then lower it)
--   spike:<event>                  week 2 ÷ week 1 (2026-11-16 .. 2026-11-22), then the busiest week-2 day ÷ the week-2
--                                  daily average; 'SPIKE' when either is 3x / 4x or more and week 2 has 20+ rows
--                                  (onboarding_events_weekly.sql's thresholds; its "prior 4 weeks" average still holds
--                                  only one week of data, so it would read ~4x too high this week)
with w as (
  select timestamp '2026-11-16 00:00' at time zone 'Asia/Famagusta' as l0,   -- launch / week 1 start
         timestamp '2026-11-23 00:00' at time zone 'Asia/Famagusta' as t0,   -- week 2 start
         timestamp '2026-11-24 00:00' at time zone 'Asia/Famagusta' as ftf,  -- first-time-only guest taps
         timestamp '2026-11-30 00:00' at time zone 'Asia/Famagusta' as t1,   -- week 2 end (exclusive)
         timestamp '2026-10-16 00:00' at time zone 'Asia/Famagusta' as b0    -- control start
), e as (
  select o.event,
         count(*) filter (where o.created_at >= w.t0)  as n,
         count(*) filter (where o.created_at >= w.ftf) as n_ft,
         count(*) filter (where o.created_at <  w.t0)  as n_w1
    from public.onboarding_events o, w
   where o.created_at >= w.l0 and o.created_at < w.t1
   group by o.event
), c as (
  select coalesce(sum(n) filter (where event = 'start_choice_signup'), 0)   as ch_signup,
         coalesce(sum(n) filter (where event = 'start_choice_signin'), 0)   as ch_signin,
         coalesce(sum(n) filter (where event = 'start_choice_guest'), 0)    as ch_guest,
         coalesce(sum(n) filter (where event = 'offer_shown'), 0)           as o_shown,
         coalesce(sum(n) filter (where event = 'offer_granted'), 0)         as o_granted,
         coalesce(sum(n) filter (where event = 'offer_denied'), 0)          as o_denied,
         coalesce(sum(n) filter (where event = 'offer_later'), 0)           as o_later,
         coalesce(sum(n_ft) filter (where event = 'start_choice_guest'), 0) as ft_guest,
         coalesce(sum(n_ft) filter (where event = 'offer_shown'), 0)        as ft_shown
    from e
), p as (
  select count(*) filter (where u.created_at >= w.l0 and not u.is_anonymous)                               as su,
         count(*) filter (where u.created_at >= w.l0 and not u.is_anonymous and pr.push_token is not null) as su_tok,
         count(*) filter (where u.created_at <  w.l0 and not u.is_anonymous)                               as bu,
         count(*) filter (where u.created_at <  w.l0 and not u.is_anonymous and pr.push_token is not null) as bu_tok
    from public.profiles pr
    join auth.users u on u.id = pr.id, w
   where u.created_at >= w.b0 and u.created_at < w.t1
), r(ord, metric, num, den) as (
  select 1, 'choice_signup',                     ch_signup,                     ch_signup + ch_signin + ch_guest from c union all
  select 2, 'choice_signin',                     ch_signin,                     ch_signup + ch_signin + ch_guest from c union all
  select 3, 'choice_guest',                      ch_guest,                      ch_signup + ch_signin + ch_guest from c union all
  select 4, 'screen2_tapped_enable',             o_granted + o_denied,          o_granted + o_denied + o_later   from c union all
  select 5, 'screen2_os_allowed',                o_granted,                     o_granted + o_denied + o_later   from c union all
  select 6, 'screen2_not_now',                   o_later,                       o_granted + o_denied + o_later   from c union all
  select 7, 'screen2_left_without_choice',       o_shown - o_granted - o_denied - o_later, o_shown               from c union all
  select 8, 'screen2_reach_first_time_guest',    ft_shown,                      ft_guest                         from c union all
  select 9, 'push_token_signed_up_since_launch', su_tok,                        su                               from p union all
  select 10,'push_token_signed_up_control',      bu_tok,                        bu                               from p
), daily as (
  select o.event, (o.created_at at time zone 'Asia/Famagusta')::date as day, count(*) as n
    from public.onboarding_events o, w
   where o.created_at >= w.t0 and o.created_at < w.t1
   group by 1, 2
), spike as (
  select e.event, e.n, e.n_w1, coalesce(max(d.n), 0) as peak
    from e left join daily d on d.event = e.event
   group by e.event, e.n, e.n_w1
)
select metric,
       coalesce(round(100.0 * num / nullif(den, 0))::int::text || '%', 'n/a') as value,
       case when den = 0 then 'none' when den < 20 then 'small' when den < 100 then 'medium' else 'large' end as sample
  from r
union all
select 'spike:' || event,
       case when n_w1 = 0 then case when n = 0 then '-' else 'new' end
            else to_char(round(n::numeric / n_w1, 1), 'FM9990.0') || 'x' end
       || ' / peak ' ||
       case when n = 0 then '-' else to_char(round(peak / (n / 7.0), 1), 'FM9990.0') || 'x' end
       || case when n >= 20 and ((n_w1 > 0 and n::numeric / n_w1 >= 3) or peak / (n / 7.0) >= 4) then ' SPIKE' else ' ok' end,
       case when n = 0 then 'none' when n < 20 then 'small' when n < 100 then 'medium' else 'large' end
  from spike
 order by 1;
