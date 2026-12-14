-- Onboarding Screen 2 Variant B ("s2b"), second week (read-only; Berke 2026-12-14). Percentages and ratios only: no counts,
-- ids or e-mails (the repo and its Actions logs are public). One row per metric: (metric, value, sample).
-- Same definitions as probe_onboarding_s2b_week1.sql (#701). All Asia/Famagusta days. Cut = 2026-12-01 (production OTA
-- 0b165c8c @ edcae65e, 00:05).
--   week 2    2026-12-07 .. 2026-12-13 (7 days)        combined  2026-12-02 .. 2026-12-13 (12 days; the cut day left out)
--   week 1    2026-12-02 .. 2026-12-06 (5 days; spike baseline only)
--   pre-cut   2026-11-23 .. 2026-11-29 (7 days, nothing tagged yet: the old design's last full week)
-- New = runtime_version LIKE '%+s2b' (every row from the s2b bundle, 1.4.4 embedded included); old = the rest, NULL included.
--   value   an integer-rounded percentage (a ratio for spike rows), 'n/a' when its denominator is empty
--   sample  size of the denominator as a band, never the number: 'none' (0), 'small' (<20), 'medium' (20-99), 'large' (100+)
-- Rows (suffix _w2 = week 2, _all = combined):
--   choice_*                        share of the three Start choices
--   screen2_yes_*                   "Bildirimleri aç" yes-rate: (offer_granted + offer_denied) ÷ resolved
--   screen2_os_allowed_*            offer_granted ÷ resolved; resolved = offer_granted + offer_denied + offer_later
--     _new_*           '+s2b' rows
--     _old_*           untagged rows in the same window (phones still on an old bundle: a skewed group)
--     _old_precut      all rows, pre-cut week
--   screen2_new_share_*             '+s2b' offer_shown ÷ all offer_shown
--   push_token_control              signed-up accounts (auth.users.is_anonymous = false, joined to profiles) created
--                                   2026-10-16 .. 2026-11-15 (before onboarding v2) whose profiles row holds a push token,
--                                   re-read now: the ~69% baseline as it stands today
--   push_token_before_cutover       the same, created 2026-11-16 .. 2026-11-30
--   push_token_since_cutover        the same, created 2026-12-01 .. 2026-12-13 (cut day included)
--   push_token_w2                   the same, created in week 2
--     after-cut rows end in "(mixed)": they include installs still on an old bundle, and the accounts are younger
--   spike:<event>                   week-2 daily average ÷ week-1 daily average, ÷ pre-cut daily average, then the busiest
--                                   week-2 day ÷ the week-2 daily average; 'SPIKE' when a ratio is 3x / the peak 4x or more
--                                   and week 2 has 20+ rows (onboarding_events_weekly.sql's thresholds)
with w as (
  select timestamp '2026-10-16 00:00' at time zone 'Asia/Famagusta' as b0,   -- control start
         timestamp '2026-11-16 00:00' at time zone 'Asia/Famagusta' as l0,   -- v2 launch
         timestamp '2026-11-23 00:00' at time zone 'Asia/Famagusta' as p0,   -- pre-cut week start
         timestamp '2026-11-30 00:00' at time zone 'Asia/Famagusta' as p1,   -- pre-cut week end (exclusive)
         timestamp '2026-12-01 00:00' at time zone 'Asia/Famagusta' as cut,  -- Variant B go-live day
         timestamp '2026-12-02 00:00' at time zone 'Asia/Famagusta' as a0,   -- week 1 / combined start
         timestamp '2026-12-07 00:00' at time zone 'Asia/Famagusta' as a1,   -- week 2 start
         timestamp '2026-12-14 00:00' at time zone 'Asia/Famagusta' as a2    -- week 2 / combined end (exclusive)
), t as (
  select o.event, o.created_at, coalesce(o.runtime_version like '%+s2b', false) as tagged
    from public.onboarding_events o, w
   where (o.created_at >= w.p0 and o.created_at < w.p1) or (o.created_at >= w.a0 and o.created_at < w.a2)
), e as (
  select t.event,
         count(*) filter (where t.created_at >= w.a1 and t.tagged)     as w2_new,
         count(*) filter (where t.created_at >= w.a1 and not t.tagged) as w2_old,
         count(*) filter (where t.created_at >= w.a1)                  as w2,
         count(*) filter (where t.created_at >= w.a0 and t.tagged)     as al_new,
         count(*) filter (where t.created_at >= w.a0 and not t.tagged) as al_old,
         count(*) filter (where t.created_at >= w.a0)                  as al,
         count(*) filter (where t.created_at >= w.a0 and t.created_at < w.a1) as w1,
         count(*) filter (where t.created_at <  w.p1)                  as pre
    from t, w
   group by t.event
), c as (
  select coalesce(sum(w2)     filter (where event = 'start_choice_signup'), 0) as w2_signup,
         coalesce(sum(w2)     filter (where event = 'start_choice_signin'), 0) as w2_signin,
         coalesce(sum(w2)     filter (where event = 'start_choice_guest'), 0)  as w2_guest,
         coalesce(sum(al)     filter (where event = 'start_choice_signup'), 0) as al_signup,
         coalesce(sum(al)     filter (where event = 'start_choice_signin'), 0) as al_signin,
         coalesce(sum(al)     filter (where event = 'start_choice_guest'), 0)  as al_guest,
         coalesce(sum(w2_new) filter (where event = 'offer_shown'), 0)   as w2n_shown,
         coalesce(sum(w2_new) filter (where event = 'offer_granted'), 0) as w2n_gr,
         coalesce(sum(w2_new) filter (where event = 'offer_denied'), 0)  as w2n_de,
         coalesce(sum(w2_new) filter (where event = 'offer_later'), 0)   as w2n_la,
         coalesce(sum(w2_old) filter (where event = 'offer_shown'), 0)   as w2o_shown,
         coalesce(sum(w2_old) filter (where event = 'offer_granted'), 0) as w2o_gr,
         coalesce(sum(w2_old) filter (where event = 'offer_denied'), 0)  as w2o_de,
         coalesce(sum(w2_old) filter (where event = 'offer_later'), 0)   as w2o_la,
         coalesce(sum(al_new) filter (where event = 'offer_shown'), 0)   as aln_shown,
         coalesce(sum(al_new) filter (where event = 'offer_granted'), 0) as aln_gr,
         coalesce(sum(al_new) filter (where event = 'offer_denied'), 0)  as aln_de,
         coalesce(sum(al_new) filter (where event = 'offer_later'), 0)   as aln_la,
         coalesce(sum(al_old) filter (where event = 'offer_shown'), 0)   as alo_shown,
         coalesce(sum(al_old) filter (where event = 'offer_granted'), 0) as alo_gr,
         coalesce(sum(al_old) filter (where event = 'offer_denied'), 0)  as alo_de,
         coalesce(sum(al_old) filter (where event = 'offer_later'), 0)   as alo_la,
         coalesce(sum(pre)    filter (where event = 'offer_granted'), 0) as pre_gr,
         coalesce(sum(pre)    filter (where event = 'offer_denied'), 0)  as pre_de,
         coalesce(sum(pre)    filter (where event = 'offer_later'), 0)   as pre_la
    from e
), p as (
  select count(*) filter (where u.created_at <  w.l0)                                                         as co,
         count(*) filter (where u.created_at <  w.l0 and pr.push_token is not null)                           as co_tok,
         count(*) filter (where u.created_at >= w.l0 and u.created_at < w.cut)                                as be,
         count(*) filter (where u.created_at >= w.l0 and u.created_at < w.cut and pr.push_token is not null)  as be_tok,
         count(*) filter (where u.created_at >= w.cut)                                                        as sc,
         count(*) filter (where u.created_at >= w.cut and pr.push_token is not null)                          as sc_tok,
         count(*) filter (where u.created_at >= w.a1)                                                         as wk,
         count(*) filter (where u.created_at >= w.a1 and pr.push_token is not null)                           as wk_tok
    from public.profiles pr
    join auth.users u on u.id = pr.id, w
   where not u.is_anonymous and u.created_at >= w.b0 and u.created_at < w.a2
), r(ord, metric, num, den) as (
  select 1,  'choice_signup_w2',               w2_signup,       w2_signup + w2_signin + w2_guest from c union all
  select 2,  'choice_signin_w2',               w2_signin,       w2_signup + w2_signin + w2_guest from c union all
  select 3,  'choice_guest_w2',                w2_guest,        w2_signup + w2_signin + w2_guest from c union all
  select 4,  'choice_signup_all',              al_signup,       al_signup + al_signin + al_guest from c union all
  select 5,  'choice_signin_all',              al_signin,       al_signup + al_signin + al_guest from c union all
  select 6,  'choice_guest_all',               al_guest,        al_signup + al_signin + al_guest from c union all
  select 7,  'screen2_yes_new_w2',             w2n_gr + w2n_de, w2n_gr + w2n_de + w2n_la         from c union all
  select 8,  'screen2_os_allowed_new_w2',      w2n_gr,          w2n_gr + w2n_de + w2n_la         from c union all
  select 9,  'screen2_yes_old_w2',             w2o_gr + w2o_de, w2o_gr + w2o_de + w2o_la         from c union all
  select 10, 'screen2_os_allowed_old_w2',      w2o_gr,          w2o_gr + w2o_de + w2o_la         from c union all
  select 11, 'screen2_yes_new_all',            aln_gr + aln_de, aln_gr + aln_de + aln_la         from c union all
  select 12, 'screen2_os_allowed_new_all',     aln_gr,          aln_gr + aln_de + aln_la         from c union all
  select 13, 'screen2_yes_old_all',            alo_gr + alo_de, alo_gr + alo_de + alo_la         from c union all
  select 14, 'screen2_os_allowed_old_all',     alo_gr,          alo_gr + alo_de + alo_la         from c union all
  select 15, 'screen2_yes_old_precut',         pre_gr + pre_de, pre_gr + pre_de + pre_la         from c union all
  select 16, 'screen2_os_allowed_old_precut',  pre_gr,          pre_gr + pre_de + pre_la         from c union all
  select 17, 'screen2_new_share_w2',           w2n_shown,       w2n_shown + w2o_shown            from c union all
  select 18, 'screen2_new_share_all',          aln_shown,       aln_shown + alo_shown            from c union all
  select 19, 'push_token_control',             co_tok,          co                               from p union all
  select 20, 'push_token_before_cutover',      be_tok,          be                               from p union all
  select 21, 'push_token_since_cutover',       sc_tok,          sc                               from p union all
  select 22, 'push_token_w2',                  wk_tok,          wk                               from p
), daily as (
  select t.event, (t.created_at at time zone 'Asia/Famagusta')::date as day, count(*) as n
    from t, w
   where t.created_at >= w.a1
   group by 1, 2
), spike as (
  select e.event, e.w2, e.w1, e.pre, coalesce(max(d.n), 0) as peak
    from e left join daily d on d.event = e.event
   group by e.event, e.w2, e.w1, e.pre
), band(lo, label) as (
  values (0, 'none'), (1, 'small'), (20, 'medium'), (100, 'large')
)
select metric, value, sample from (
  select ord, metric,
         coalesce(round(100.0 * num / nullif(den, 0))::int::text || '%'
                  || case when metric in ('push_token_since_cutover', 'push_token_w2') then ' (mixed)' else '' end,
                  'n/a') as value,
         (select label from band where lo <= den order by lo desc limit 1) as sample
    from r
  union all
  select 100, 'spike:' || event,
         'vs wk1 ' || case when w1 = 0 then case when w2 = 0 then '-' else 'new' end
                           else to_char(round((w2 / 7.0) / (w1 / 5.0), 1), 'FM9990.0') || 'x' end
         || ' / vs pre ' || case when pre = 0 then case when w2 = 0 then '-' else 'new' end
                                 else to_char(round((w2 / 7.0) / (pre / 7.0), 1), 'FM9990.0') || 'x' end
         || ' / peak ' || case when w2 = 0 then '-' else to_char(round(peak / (w2 / 7.0), 1), 'FM9990.0') || 'x' end
         || case when w2 >= 20 and ((w1 > 0 and (w2 / 7.0) / (w1 / 5.0) >= 3)
                                    or (pre > 0 and (w2 / 7.0) / (pre / 7.0) >= 3)
                                    or peak / (w2 / 7.0) >= 4)
                 then ' SPIKE' else ' ok' end,
         (select label from band where lo <= w2 order by lo desc limit 1)
    from spike
) x
 order by ord, metric;
