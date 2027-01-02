-- Onboarding events: was the 7-13 Dec drop a quiet week, or did a version stop sending? (read-only; Berke 2026-12-14)
-- Percentages, ratios, dates and sample bands only: no counts, ids or e-mails (the repo and its Actions logs are public).
-- One row per metric: (metric, value, sample). All Asia/Famagusta days.
--   pre  2026-11-23 .. 2026-11-29 (7 days, the baseline)   cut  2026-12-01 (Variant B OTA day)
--   wk1  2026-12-02 .. 2026-12-06 (5 days)                 wk2  2026-12-07 .. 2026-12-13 (7 days)
-- onboarding_events has no update-id column: runtime_version (+ the '+s2b' bundle tag) and platform are the finest split.
-- No table records app opens or screen views. Activity signals that do NOT go through onboarding_events:
--   guests   auth.users created with is_anonymous = true (Misafir / Hemen başla creates the guest server-side)
--   signups  auth.users created with is_anonymous = false
--   taps     contact_events (contact taps across modules; no version, no platform)
--   popups   app_update_events (store-update popup shown; the ONLY activity with runtime + platform, and only for
--            installs below app_versions.latest_version, so the latest runtime never appears there)
--   sample  size of the denominator as a band, never the number: 'none' (0), 'small' (<20), 'medium' (20-99), 'large' (100+)
-- Rows:
--   latest:<platform>           app_versions.latest_version now (which runtimes can show a popup)
--   src:<signal>                daily average in cut / wk1 / wk2 ÷ the pre daily average; sample = wk2 band
--                               signals: onboarding (all events), start_shown, choice_guest, choice_signup, guests, signups,
--                               taps, popups
--   link:<a>_per_<b>            a ÷ b in pre / wk1 / wk2 (a ratio of two daily signals). If onboarding events were being
--                               lost, these fall while the account signals hold. sample = band of b in wk2
--   day:<date>                  each day 1-13 Dec ÷ the pre daily average: onb · start · guests · signups · taps;
--                               sample = band of that day's onboarding rows
--   mix:<runtime>|<platform>    share of each window's onboarding rows (pre / cut / wk1 / wk2) and the last day seen;
--                               runtime 'none' = NULL. sample = band of the group's rows 1-13 Dec
--   silent:<runtime>|<platform> runtimes active in popups 1-13 Dec: days with popups but no onboarding row from that runtime
--                               ('+s2b' stripped) and platform, out of the days with popups; last onboarding day.
--                               A popup comes from existing users, onboarding from new installs: silence on an old runtime
--                               is expected once the stores ship a newer one. sample = band of popup rows 1-13 Dec
with w as (
  select date '2026-11-23' as p0, date '2026-11-30' as p1, date '2026-12-01' as cut,
         date '2026-12-02' as a0, date '2026-12-07' as a1, date '2026-12-14' as a2
), b as (
  select (w.p0::timestamp at time zone 'Asia/Famagusta') as lo, (w.a2::timestamp at time zone 'Asia/Famagusta') as hi from w
), oe as (
  select o.event, o.platform, coalesce(o.runtime_version, 'none') as rt,
         (o.created_at at time zone 'Asia/Famagusta')::date as day
    from public.onboarding_events o, b
   where o.created_at >= b.lo and o.created_at < b.hi
), raw(src, day) as (
  select 'onboarding', day from oe union all
  select 'start_shown', day from oe where event = 'start_shown' union all
  select 'choice_guest', day from oe where event = 'start_choice_guest' union all
  select 'choice_signup', day from oe where event = 'start_choice_signup' union all
  select case when u.is_anonymous then 'guests' else 'signups' end, (u.created_at at time zone 'Asia/Famagusta')::date
    from auth.users u, b where u.created_at >= b.lo and u.created_at < b.hi union all
  select 'taps', (c.created_at at time zone 'Asia/Famagusta')::date
    from public.contact_events c, b where c.created_at >= b.lo and c.created_at < b.hi union all
  select 'popups', (a.created_at at time zone 'Asia/Famagusta')::date
    from public.app_update_events a, b where a.created_at >= b.lo and a.created_at < b.hi
), tagged as (
  select r.src, r.day,
         case when r.day < w.p1 then 'pre' when r.day = w.cut then 'cut' when r.day >= w.a1 then 'wk2'
              when r.day >= w.a0 then 'wk1' end as win
    from raw r, w
   where r.day >= w.p0 and r.day < w.a2 and r.day <> w.p1     -- 30 Nov is in neither window
), sw as (
  select s.src,
         count(*) filter (where win = 'pre') / 7.0 as pre,
         count(*) filter (where win = 'cut') / 1.0 as cut,
         count(*) filter (where win = 'wk1') / 5.0 as wk1,
         count(*) filter (where win = 'wk2') / 7.0 as wk2,
         count(*) filter (where win = 'wk2')       as wk2_n
    from (values ('onboarding'), ('start_shown'), ('choice_guest'), ('choice_signup'),
                 ('guests'), ('signups'), ('taps'), ('popups')) s(src)
    left join tagged t on t.src = s.src
   group by s.src
), band(lo, label) as (
  values (0, 'none'), (1, 'small'), (20, 'medium'), (100, 'large')
), dd as (
  select d::date as day from w, generate_series(w.cut, w.a2 - 1, interval '1 day') d
), dcount as (
  select dd.day, s.src, count(t.src) as n
    from dd cross join (values ('onboarding'), ('start_shown'), ('guests'), ('signups'), ('taps')) s(src)
    left join tagged t on t.day = dd.day and t.src = s.src
   group by dd.day, s.src
), mix as (
  select oe.rt, oe.platform,
         count(*) filter (where oe.day <  w.p1)                       as n_pre,
         count(*) filter (where oe.day =  w.cut)                      as n_cut,
         count(*) filter (where oe.day >= w.a0 and oe.day < w.a1)     as n_wk1,
         count(*) filter (where oe.day >= w.a1)                       as n_wk2,
         count(*) filter (where oe.day >= w.cut)                      as n_dec,
         max(oe.day)                                                  as last_day
    from oe, w
   where oe.day <> w.p1
   group by oe.rt, oe.platform
), mixtot as (
  select sum(n_pre) as t_pre, sum(n_cut) as t_cut, sum(n_wk1) as t_wk1, sum(n_wk2) as t_wk2 from mix
), pop as (
  select coalesce(a.runtime_version, 'none') as rt, a.platform, (a.created_at at time zone 'Asia/Famagusta')::date as day,
         count(*) as n
    from public.app_update_events a, w
   where a.created_at >= (w.cut::timestamp at time zone 'Asia/Famagusta')
     and a.created_at <  (w.a2::timestamp at time zone 'Asia/Famagusta')
   group by 1, 2, 3
), oday as (
  select distinct replace(rt, '+s2b', '') as rt, platform, day from oe, w where oe.day >= w.cut
), silent as (
  select pop.rt, pop.platform,
         count(*) filter (where od.day is null) as silent_days,
         count(*)                               as active_days,
         sum(pop.n)                             as pop_n,
         (select max(o2.day) from oday o2 where o2.rt = pop.rt and o2.platform = pop.platform) as last_onb
    from pop left join oday od on od.rt = pop.rt and od.platform = pop.platform and od.day = pop.day
   group by pop.rt, pop.platform
)
select metric, value, sample from (
  select 1 as ord, 'latest:' || av.platform as metric, av.latest_version::text as value, '-' as sample
    from public.app_versions av
  union all
  select 2, 'src:' || src,
         'cut ' || case when pre = 0 then case when cut = 0 then '-' else 'new' end
                        else to_char(round(cut / pre, 1), 'FM9990.0') || 'x' end
         || ' / wk1 ' || case when pre = 0 then case when wk1 = 0 then '-' else 'new' end
                             else to_char(round(wk1 / pre, 1), 'FM9990.0') || 'x' end
         || ' / wk2 ' || case when pre = 0 then case when wk2 = 0 then '-' else 'new' end
                             else to_char(round(wk2 / pre, 1), 'FM9990.0') || 'x' end,
         (select label from band where lo <= wk2_n order by lo desc limit 1)
    from sw
  union all
  select 3, 'link:' || a.src || '_per_' || bb.src,
         'pre ' || coalesce(to_char(round(a.pre / nullif(bb.pre, 0), 2), 'FM9990.00'), 'n/a')
         || ' / wk1 ' || coalesce(to_char(round(a.wk1 / nullif(bb.wk1, 0), 2), 'FM9990.00'), 'n/a')
         || ' / wk2 ' || coalesce(to_char(round(a.wk2 / nullif(bb.wk2, 0), 2), 'FM9990.00'), 'n/a'),
         (select label from band where lo <= bb.wk2_n order by lo desc limit 1)
    from (values ('choice_guest', 'guests'), ('choice_signup', 'signups'), ('start_shown', 'taps'),
                 ('guests', 'taps')) l(x, y)
    join sw a  on a.src = l.x
    join sw bb on bb.src = l.y
  union all
  select 4, 'day:' || to_char(dc.day, 'YYYY-MM-DD'),
         string_agg(case dc.src when 'onboarding' then 'onb' when 'start_shown' then 'start' else dc.src end || ' '
                    || case when sw.pre = 0 then case when dc.n = 0 then '-' else 'new' end
                            else to_char(round(dc.n / sw.pre, 1), 'FM9990.0') || 'x' end,
                    ' · ' order by array_position(array['onboarding','start_shown','guests','signups','taps'], dc.src)),
         (select label from band where lo <= max(dc.n) filter (where dc.src = 'onboarding') order by lo desc limit 1)
    from dcount dc join sw on sw.src = dc.src
   group by dc.day
  union all
  select 5, 'mix:' || m.rt || '|' || m.platform,
         'pre ' || coalesce(round(100.0 * m.n_pre / nullif(t.t_pre, 0))::int::text || '%', 'n/a')
         || ' / cut ' || coalesce(round(100.0 * m.n_cut / nullif(t.t_cut, 0))::int::text || '%', 'n/a')
         || ' / wk1 ' || coalesce(round(100.0 * m.n_wk1 / nullif(t.t_wk1, 0))::int::text || '%', 'n/a')
         || ' / wk2 ' || coalesce(round(100.0 * m.n_wk2 / nullif(t.t_wk2, 0))::int::text || '%', 'n/a')
         || ' / last ' || to_char(m.last_day, 'YYYY-MM-DD'),
         (select label from band where lo <= m.n_dec order by lo desc limit 1)
    from mix m, mixtot t
  union all
  select 6, 'silent:' || s.rt || '|' || s.platform,
         s.silent_days || '/' || s.active_days || ' active days silent / last onboarding '
         || coalesce(to_char(s.last_onb, 'YYYY-MM-DD'), 'none since 1 Dec'),
         (select label from band where lo <= s.pop_n order by lo desc limit 1)
    from silent s
) x
 order by ord, metric;
