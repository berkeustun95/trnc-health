-- Onboarding v2 rolling weekly report (read-only). Percentages only: no counts, ids or e-mails (the repo and its
-- Actions logs are public). One row per metric: (metric, value, sample).
-- Window: the 7 complete Asia/Famagusta days before today (today excluded).
--   value   an integer-rounded percentage, or 'n/a' when its denominator is empty
--   sample  'small (<20)' when the denominator is under 20, else 'ok' — a flag, not a count
-- Rows 1-9 are the same definitions as probe_onboarding_v2_week1.sql, over the rolling window:
--   choice_*                     share of the three Start choices (start_choice_signup / _signin / _guest)
--   screen2_tapped_enable        (offer_granted + offer_denied) ÷ resolved
--   screen2_os_allowed           offer_granted ÷ resolved
--   screen2_not_now              offer_later ÷ resolved; resolved = offer_granted + offer_denied + offer_later
--   screen2_left_without_choice  (offer_shown − resolved) ÷ offer_shown
--   reoffer_later_allowed        reoffer_granted ÷ reoffer_shown
--   reoffer_existing_allowed     reoffer_existing_granted ÷ reoffer_existing_shown
-- Row 10, screen2_reach_first_time_guest = offer_shown ÷ start_choice_guest, counted only from first_time_from.
--   The app change that logs start_choice_* on first-time phones only went live 2026-11-23 evening (production OTA cec5a28f); first full day 2026-11-24;
--   before it, returning phones' guest taps are in the denominator and never reach Screen 2. Rows before first_time_from are excluded from both
--   numerator and denominator. Caveats: offer_shown also counts Screen 2 views reached via sign-up and Giriş yap,
--   so the ratio can exceed 100%; and old app bundles still log returning-phone taps until they update.
--   'not live' while first_time_from is not before today; 'n/a' when the guest-tap denominator is empty.
-- Row 11, first_time_window: 'full' (window starts on/after first_time_from), 'partial' (first_time_from falls inside
--   the window, so row 10 covers only its later days), 'not live' (first_time_from is today or later).
-- Rows 12-16 compare the old Screen 2 with Variant B ("s2b"). The s2b bundle tags EVERY onboarding_events row with
--   runtime_version = '<runtime>+s2b' (utils/onboardingEvents.js); older bundles send the plain runtime or NULL.
--   New = runtime_version LIKE '%+s2b'; old = everything else, NULL included. Rows 4-7 above keep counting both bundles.
--   screen2_yes_old     (offer_granted + offer_denied) ÷ resolved, untagged rows only (same window as rows 4-7)
--   screen2_yes_new     the same on '+s2b' rows only
--   screen2_new_share   '+s2b' offer_shown ÷ all offer_shown (how much of Screen 2 traffic is already Variant B)
--   push_token_before_cutover / push_token_after_cutover   MIXED, NOT per screen: the share of signed-up accounts
--     (auth.users.is_anonymous = false, joined to profiles) whose profiles row holds a push token, created in
--     [2026-11-16, cut) / [cut, today). Same definition as push_token_signed_up_* in probe_onboarding_v2_week2.sql.
--     The after-window includes installs still on the old embedded bundle, so a diluted "after" reads low: read it
--     beside screen2_new_share. Their value ends in "(mixed)".
--   cut = the first full Famagusta day after the production OTA carrying the '+s2b' tag. UNKNOWN today, so NULL.
--   Rows 13-16 say 'not live' while cut is NULL or not before today; row 12 needs no cut.
with w as (
  select (date_trunc('day', now() at time zone 'Asia/Famagusta') - interval '7 days') at time zone 'Asia/Famagusta' as t0,
         (date_trunc('day', now() at time zone 'Asia/Famagusta')) at time zone 'Asia/Famagusta'                     as t1,
         -- Set to the first full Famagusta day after the production OTA carrying the first-time-only start_choice logging.
         (date '2026-11-24')::timestamp at time zone 'Asia/Famagusta'                                              as ftf,
         timestamp '2026-11-16 00:00' at time zone 'Asia/Famagusta'                                                as l0,
         -- Set to the first full Famagusta day after the production OTA carrying the '+s2b' tag; NULL until it is live.
         (null::date)::timestamp at time zone 'Asia/Famagusta'                                                      as cut
), e as (
  select o.event, coalesce(o.runtime_version like '%+s2b', false) as tagged, count(*) as n,
         count(*) filter (where o.created_at >= w.ftf) as n_ft
    from public.onboarding_events o, w
   where o.created_at >= w.t0 and o.created_at < w.t1
   group by o.event, coalesce(o.runtime_version like '%+s2b', false)
), c as (
  select coalesce(sum(n) filter (where event = 'start_choice_signup'), 0)       as ch_signup,
         coalesce(sum(n) filter (where event = 'start_choice_signin'), 0)       as ch_signin,
         coalesce(sum(n) filter (where event = 'start_choice_guest'), 0)        as ch_guest,
         coalesce(sum(n) filter (where event = 'offer_shown'), 0)               as o_shown,
         coalesce(sum(n) filter (where event = 'offer_granted'), 0)             as o_granted,
         coalesce(sum(n) filter (where event = 'offer_denied'), 0)              as o_denied,
         coalesce(sum(n) filter (where event = 'offer_later'), 0)               as o_later,
         coalesce(sum(n) filter (where event = 'reoffer_shown'), 0)             as r_shown,
         coalesce(sum(n) filter (where event = 'reoffer_granted'), 0)           as r_granted,
         coalesce(sum(n) filter (where event = 'reoffer_existing_shown'), 0)    as rx_shown,
         coalesce(sum(n) filter (where event = 'reoffer_existing_granted'), 0)  as rx_granted,
         coalesce(sum(n_ft) filter (where event = 'start_choice_guest'), 0)     as ft_guest,
         coalesce(sum(n_ft) filter (where event = 'offer_shown'), 0)            as ft_shown,
         coalesce(sum(n) filter (where event = 'offer_shown'   and not tagged), 0) as old_shown,
         coalesce(sum(n) filter (where event = 'offer_granted' and not tagged), 0) as old_granted,
         coalesce(sum(n) filter (where event = 'offer_denied'  and not tagged), 0) as old_denied,
         coalesce(sum(n) filter (where event = 'offer_later'   and not tagged), 0) as old_later,
         coalesce(sum(n) filter (where event = 'offer_shown'   and tagged), 0)     as new_shown,
         coalesce(sum(n) filter (where event = 'offer_granted' and tagged), 0)     as new_granted,
         coalesce(sum(n) filter (where event = 'offer_denied'  and tagged), 0)     as new_denied,
         coalesce(sum(n) filter (where event = 'offer_later'   and tagged), 0)     as new_later
    from e
), p as (
  select count(*) filter (where u.created_at <  w.cut)                              as b_su,
         count(*) filter (where u.created_at <  w.cut and pr.push_token is not null) as b_tok,
         count(*) filter (where u.created_at >= w.cut)                              as a_su,
         count(*) filter (where u.created_at >= w.cut and pr.push_token is not null) as a_tok
    from public.profiles pr
    join auth.users u on u.id = pr.id, w
   where not u.is_anonymous and u.created_at >= w.l0 and u.created_at < w.t1
), r(ord, metric, num, den, state) as (
  select 1,  'choice_signup',               ch_signup,                       ch_signup + ch_signin + ch_guest, null from c union all
  select 2,  'choice_signin',               ch_signin,                       ch_signup + ch_signin + ch_guest, null from c union all
  select 3,  'choice_guest',                ch_guest,                        ch_signup + ch_signin + ch_guest, null from c union all
  select 4,  'screen2_tapped_enable',       o_granted + o_denied,            o_granted + o_denied + o_later, null from c union all
  select 5,  'screen2_os_allowed',          o_granted,                       o_granted + o_denied + o_later, null from c union all
  select 6,  'screen2_not_now',             o_later,                         o_granted + o_denied + o_later, null from c union all
  select 7,  'screen2_left_without_choice', o_shown - o_granted - o_denied - o_later, o_shown,                 null from c union all
  select 8,  'reoffer_later_allowed',       r_granted,                       r_shown,                          null from c union all
  select 9,  'reoffer_existing_allowed',    rx_granted,                      rx_shown,                         null from c union all
  select 10, 'screen2_reach_first_time_guest', ft_shown,                     ft_guest,
         case when w.ftf >= w.t1 then 'not live' end from c, w union all
  select 11, 'first_time_window',           null,                            null,
         case when w.ftf >= w.t1 then 'not live' when w.ftf <= w.t0 then 'full' else 'partial' end from w union all
  select 12, 'screen2_yes_old',  old_granted + old_denied, old_granted + old_denied + old_later, null from c union all
  select 13, 'screen2_yes_new',  new_granted + new_denied, new_granted + new_denied + new_later,
         case when w.cut is null or w.cut >= w.t1 then 'not live' end from c, w union all
  select 14, 'screen2_new_share', new_shown,               old_shown + new_shown,
         case when w.cut is null or w.cut >= w.t1 then 'not live' end from c, w union all
  select 15, 'push_token_before_cutover', b_tok, b_su,
         case when w.cut is null or w.cut >= w.t1 then 'not live' end from p, w union all
  select 16, 'push_token_after_cutover',  a_tok, a_su,
         case when w.cut is null or w.cut >= w.t1 then 'not live' end from p, w
)
select metric,
       case when state is not null then state
            else coalesce(round(100.0 * num / nullif(den, 0))::int::text || '%'
                      || case when metric like 'push_token_%' then ' (mixed)' else '' end, 'n/a') end as value,
       case when state is not null or den is null then 'n/a'
            when den < 20 then 'small (<20)' else 'ok' end                                  as sample
  from r
 order by ord;
