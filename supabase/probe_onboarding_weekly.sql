-- Onboarding weekly report (read-only; Berke 2026-12-21). Percentages, ratios and sample bands only: no counts, ids or
-- e-mails (the repo and its Actions logs are public); the only words are the verdict of the Android direct test. One row per
-- metric: (metric, value, sample).
-- REUSABLE: "week" is the last complete Monday-Sunday Asia/Famagusta week before today, so this file is run again every
-- week without a new PR. Row 0 prints the window it used; read it first. The 90-day purge (20261203) starts eating the
-- since-launch rows on 2027-02-14 and the pre-cut week on 2027-02-21. 20261315 keeps the four direct_* names for 180 days
-- (the Android test needs time to reach its answers); every other event, reoffer_direct_* and event_ask_* included, still
-- goes after 90 days, so the ask_yes rows of the other asks cover at most the last 90 days.
-- Definitions as probe_onboarding_s2b_week2.sql (#785) and probe_onboarding_drop_dec.sql (#788).
--   pre-cut   2026-11-23 .. 2026-11-29 (the old design's last full week)
--   cut       2026-12-01 (Variant B, production OTA 0b165c8c, 00:05)
--   combined  2026-12-02 .. the end of the week (cut day left out)
-- New = runtime_version LIKE '%+s2b'; old = the rest, NULL included.
--   sample  size of the denominator as a band, never the number: 'none' (0), 'small' (<20), 'medium' (20-99), 'large' (100+)
-- Rows (the rows below the spike rows, ord 81 and 82, are the push asks of 20261314):
--   window                      the week and the combined window
--   choice_*_week / _all        share of the three Start choices
--   screen2_yes_*               (offer_granted + offer_denied) ÷ resolved; resolved = granted + denied + later
--   screen2_os_allowed_*        offer_granted ÷ resolved
--     _new_week, _new_all, _old_week, _old_all; _old_precut = all rows of the pre-cut week
--   screen2_new_share_*         '+s2b' offer_shown ÷ all offer_shown
--   screen2_yes_*|<platform>, screen2_os_allowed_*|<platform>, screen2_left_*|<platform>
--                               the same per platform (android / ios), for the scopes above plus _since_launch = every row
--                               since onboarding v2, 2026-11-16 .. the end of the week, both designs and the cut day in.
--                               left = offer_shown with no answer ÷ offer_shown (floored at 0). The table has no OS version.
--                               Android rows hold Android 12 and older (no system prompt: ADA's own two buttons) and, until
--                               the app version that sends direct_* is out, also Android 13+. From that version on, Android
--                               13+ logs direct_* and not offer_*, so these Android rows are no longer a like-for-like
--                               series with the weeks before it: read them with the runtime mix rows.
--   push_token_control          signed-up accounts created 2026-10-16 .. 2026-11-15 that hold a push token, re-read now
--   push_token_before_cutover   the same, created 2026-11-16 .. 2026-11-30
--   push_token_since_cutover    the same, created since 2026-12-01 (cut day included; mixed bundles, younger accounts)
--   push_token_week             the same, created in the week
--   activity:<signal>:<monday>  that Mon-Sun week's rows ÷ the pre-cut week's; sample = band of that week's rows
--                               signals: onboarding (all events), start_shown, taps (contact_events), guests / signups
--                               (auth.users created, anonymous / not)
--   guest_taps_per_new_guest:*  start_choice_guest ÷ new anonymous accounts, per Mon-Sun week and combined; sample = the
--                               SMALLER of the two bands (few taps over many guests is still a small sample)
--   start_shown_per_tap:*       start_shown ÷ contact taps, per week: falls if onboarding events are being lost; same rule
--   mix:<runtime>|<platform>    share of the week's onboarding rows; last day seen since 2 Dec; sample = rows since 2 Dec
--   spike:<event>               week ÷ previous week, ÷ pre-cut week, busiest day ÷ the week's daily average; 'SPIKE' when a
--                               ratio is 3x / the peak 4x or more and the week has 20+ rows
--   ask_yes:<ask>:<scope>|<platform>
--                               yes-rate of each notification ask = the phone's permission was GRANTED ÷ answered, as a percent
--                               like the rows above; sample = band of the answered. scope: week, all (2 Dec .. end of the week),
--                               since_launch (16 Nov .. end of the week). Platforms android and ios; direct and reoffer_direct
--                               exist for android only. A shown row without an answer is in no denominator. Per ask:
--                                 offer             offer_granted ÷ (offer_granted + offer_denied + offer_later)
--                                 direct            direct_granted ÷ (direct_granted + direct_denied + direct_dismissed), android only
--                                 reoffer           reoffer_granted ÷ (reoffer_granted + reoffer_declined)
--                                 reoffer_existing  reoffer_existing_granted ÷ (reoffer_existing_granted + reoffer_existing_declined)
--                                 reoffer_direct    reoffer_direct_granted ÷ (reoffer_direct_granted + reoffer_direct_declined), android only
--                                 event_ask         event_ask_granted ÷ (event_ask_granted + event_ask_denied + event_ask_later)
--                               A direct question interrupted by killing the app is counted when Screen 2 next opens, by what the
--                               phone says then (normally dismissed), so it joins the denominator of that later day, not the day it was asked.
--   Android direct test         one verdict word from ALL Android direct answers (granted + denied + dismissed) since launch, up
--                               to the end of the last complete week (today's week and every ios row are never in it):
--                               under 50 answers -> 'collecting'; granted ÷ answers >= 50% -> 'KEEP'; <= 40% -> 'STOP';
--                               otherwise 'in between, keep collecting'. Compared unrounded with integer arithmetic
--                               (granted * 100 against 50 / 40 * answers), so 49.6% is not KEEP. sample = band of the answers.
--                               Always printed, also with zero rows.
with d as (
  select date '2026-10-16' as b0, date '2026-11-16' as l0, date '2026-11-23' as p0, date '2026-11-30' as p1,
         date '2026-12-01' as cut, date '2026-12-02' as a0,
         date_trunc('week', now() at time zone 'Asia/Famagusta')::date - 7 as w0,
         date_trunc('week', now() at time zone 'Asia/Famagusta')::date     as w1
), oe as (
  select o.event, o.platform, coalesce(o.runtime_version, 'none') as rt,
         coalesce(o.runtime_version like '%+s2b', false) as tagged,
         (o.created_at at time zone 'Asia/Famagusta')::date as day
    from public.onboarding_events o, d
   where o.created_at >= (d.l0::timestamp at time zone 'Asia/Famagusta')
     and o.created_at <  (d.w1::timestamp at time zone 'Asia/Famagusta')
), au as (
  select u.is_anonymous as anon, (u.created_at at time zone 'Asia/Famagusta')::date as day, pr.push_token is not null as tok,
         pr.id is not null as has_profile
    from auth.users u left join public.profiles pr on pr.id = u.id, d
   where u.created_at >= (d.b0::timestamp at time zone 'Asia/Famagusta')
     and u.created_at <  (d.w1::timestamp at time zone 'Asia/Famagusta')
), band(lo, label) as (
  values (0, 'none'), (1, 'small'), (20, 'medium'), (100, 'large')
), scope(s, lo, hi, tag) as (
  select 'week',       w0, w1, null::boolean from d union all
  select 'all',        a0, w1, null          from d union all
  select 'new_week',   w0, w1, true          from d union all
  select 'new_all',    a0, w1, true          from d union all
  select 'old_week',   w0, w1, false         from d union all
  select 'old_all',    a0, w1, false         from d union all
  select 'old_precut', p0, p1, null          from d
), c as (
  select scope.s, scope.tag,
         count(*) filter (where event = 'start_choice_signup')                              as su,
         count(*) filter (where event = 'start_choice_signin')                              as si,
         count(*) filter (where event = 'start_choice_guest')                               as gu,
         count(*) filter (where event = 'offer_shown')                                      as shown,
         count(*) filter (where event = 'offer_shown' and tagged)                           as shown_new,
         count(*) filter (where event = 'offer_granted')                                    as gr,
         count(*) filter (where event in ('offer_granted', 'offer_denied'))                 as yes,
         count(*) filter (where event in ('offer_granted', 'offer_denied', 'offer_later'))  as res
    from scope left join oe on oe.day >= scope.lo and oe.day < scope.hi and (scope.tag is null or oe.tagged = scope.tag)
   group by scope.s, scope.tag
), pl as (
  select sc.s, f.platform,
         count(*) filter (where event = 'offer_shown')                                      as shown,
         count(*) filter (where event = 'offer_granted')                                    as gr,
         count(*) filter (where event in ('offer_granted', 'offer_denied'))                 as yes,
         count(*) filter (where event in ('offer_granted', 'offer_denied', 'offer_later'))  as res
    from (select s, lo, hi, tag from scope where s like 'new%' or s like 'old%'
          union all select 'since_launch', l0, w1, null from d) sc
    cross join (values ('android'), ('ios')) f(platform)
    left join oe on oe.platform = f.platform and oe.day >= sc.lo and oe.day < sc.hi and (sc.tag is null or oe.tagged = sc.tag)
   group by sc.s, f.platform
), pt(ord, metric, num, den) as (
  select x.ord, x.metric, count(au.day) filter (where au.tok), count(au.day)
    from d cross join lateral (values (40, 'push_token_control', d.b0, d.l0), (41, 'push_token_before_cutover', d.l0, d.cut),
                                      (42, 'push_token_since_cutover', d.cut, d.w1), (43, 'push_token_week', d.w0, d.w1)
                              ) x(ord, metric, lo, hi)
    left join au on not au.anon and au.has_profile and au.day >= x.lo and au.day < x.hi
   group by x.ord, x.metric
), pct(ord, metric, num, den) as (
  select 10, 'choice_signup_' || s, su, su + si + gu from c where s in ('week', 'all') union all
  select 11, 'choice_signin_' || s, si, su + si + gu from c where s in ('week', 'all') union all
  select 12, 'choice_guest_'  || s, gu, su + si + gu from c where s in ('week', 'all') union all
  select 20, 'screen2_yes_' || s, yes, res from c where s like 'new%' or s like 'old%' union all
  select 21, 'screen2_os_allowed_' || s, gr, res from c where s like 'new%' or s like 'old%' union all
  select 31, 'screen2_yes_' || s || '|' || platform, yes, res from pl union all
  select 32, 'screen2_os_allowed_' || s || '|' || platform, gr, res from pl union all
  select 33, 'screen2_left_' || s || '|' || platform, greatest(shown - res, 0), shown from pl union all
  select 30, 'screen2_new_share_' || s, shown_new, shown from c where s in ('week', 'all') union all
  select ord, metric, num, den from pt
), sig(src, day) as (
  select 'onboarding', day from oe union all
  select event, day from oe where event in ('start_shown', 'start_choice_guest') union all
  select case when anon then 'guests' else 'signups' end, au.day from au, d where au.day >= d.p0 union all
  select 'taps', (t.created_at at time zone 'Asia/Famagusta')::date from public.contact_events t, d
   where t.created_at >= (d.p0::timestamp at time zone 'Asia/Famagusta')
     and t.created_at <  (d.w1::timestamp at time zone 'Asia/Famagusta')
), per(label, lo, hi) as (
  select to_char(g, 'YYYY-MM-DD'), g::date, g::date + 7 from d, generate_series(d.p0::timestamp, d.w0::timestamp, interval '7 days') g
  union all select 'combined', a0, w1 from d
), n as (
  select s.src, per.label, count(sig.day) as n
    from (values ('onboarding'), ('start_shown'), ('start_choice_guest'), ('guests'), ('signups'), ('taps')) s(src)
    cross join per left join sig on sig.src = s.src and sig.day >= per.lo and sig.day < per.hi
   group by s.src, per.label
), mix as (
  select oe.rt, oe.platform, count(*) filter (where oe.day >= d.w0) as wk, count(*) as since, max(oe.day) as last_day
    from oe, d where oe.day >= d.a0 group by oe.rt, oe.platform
), daily as (
  select event, day, count(*) as n from oe group by event, day
), spike as (
  select dl.event,
         coalesce(sum(n) filter (where day >= d.w0), 0)                    as wk,
         coalesce(sum(n) filter (where day >= d.w0 - 7 and day < d.w0), 0) as prev,
         coalesce(sum(n) filter (where day >= d.p0 and day < d.p1), 0)     as pre,
         coalesce(max(n) filter (where day >= d.w0), 0)                    as peak
    from daily dl, d group by dl.event
), ak(ask, yes_ev, den_ev, android_only) as (
  values ('offer',            'offer_granted',            array['offer_granted', 'offer_denied', 'offer_later'], false),
         ('direct',           'direct_granted',           array['direct_granted', 'direct_denied', 'direct_dismissed'], true),
         ('reoffer',          'reoffer_granted',          array['reoffer_granted', 'reoffer_declined'], false),
         ('reoffer_existing', 'reoffer_existing_granted', array['reoffer_existing_granted', 'reoffer_existing_declined'], false),
         ('reoffer_direct',   'reoffer_direct_granted',   array['reoffer_direct_granted', 'reoffer_direct_declined'], true),
         ('event_ask',        'event_ask_granted',        array['event_ask_granted', 'event_ask_denied', 'event_ask_later'], false)
), ks(s, lo, hi) as (
  select 'week', w0, w1 from d union all select 'all', a0, w1 from d union all select 'since_launch', l0, w1 from d
), ay as (
  select ak.ask || ':' || ks.s || '|' || f.platform as metric,
         count(*) filter (where oe.event = ak.yes_ev) as num, count(oe.event) as den
    from ak cross join ks cross join (values ('android'), ('ios')) f(platform)
    left join oe on oe.platform = f.platform and oe.day >= ks.lo and oe.day < ks.hi and oe.event = any (ak.den_ev)
   where not ak.android_only or f.platform = 'android'
   group by ak.ask, ak.yes_ev, ks.s, f.platform
), dv as (
  select count(*) filter (where event in ('direct_granted', 'direct_denied', 'direct_dismissed')) as ans,
         count(*) filter (where event = 'direct_granted') as gr
    from oe where platform = 'android'
)
select metric, value, sample from (
  select 0 as ord, 'window' as metric,
         'week ' || w0 || ' .. ' || (w1 - 1) || ' / combined ' || a0 || ' .. ' || (w1 - 1) as value, '-' as sample from d
  union all
  select ord, metric, coalesce(round(100.0 * num / nullif(den, 0))::int::text || '%', 'n/a'),
         (select label from band where lo <= den order by lo desc limit 1)
    from pct
  union all
  select 50, 'activity:' || n.src || ':' || n.label,
         coalesce(to_char(round(n.n::numeric / nullif(b.n, 0), 1), 'FM9990.0') || 'x', 'n/a'),
         (select label from band where lo <= n.n order by lo desc limit 1)
    from n join n b on b.src = n.src and b.label = '2026-11-23'
   where n.src <> 'start_choice_guest' and n.label not in ('combined', '2026-11-23')
  union all
  select l.ord, l.name || ':' || a.label, coalesce(to_char(round(a.n::numeric / nullif(b.n, 0), 2), 'FM9990.00'), 'n/a'),
         (select label from band where lo <= least(a.n, b.n) order by lo desc limit 1)
    from (values (60, 'guest_taps_per_new_guest', 'start_choice_guest', 'guests'),
                 (61, 'start_shown_per_tap', 'start_shown', 'taps')) l(ord, name, x, y)
    join n a on a.src = l.x join n b on b.src = l.y and b.label = a.label
  union all
  select 70, 'mix:' || rt || '|' || platform,
         coalesce(round(100.0 * wk / nullif(sum(wk) over (), 0))::int::text || '%', 'n/a') || ' / last ' || last_day,
         (select label from band where lo <= since order by lo desc limit 1)
    from mix
  union all
  select 80, 'spike:' || event,
         'vs prev ' || coalesce(to_char(round(wk / nullif(prev, 0), 1), 'FM9990.0') || 'x', case when wk = 0 then '-' else 'new' end)
         || ' / vs pre ' || coalesce(to_char(round(wk / nullif(pre, 0), 1), 'FM9990.0') || 'x', case when wk = 0 then '-' else 'new' end)
         || ' / peak ' || coalesce(to_char(round(peak / nullif(wk / 7.0, 0), 1), 'FM9990.0') || 'x', '-')
         || case when wk >= 20 and (coalesce(wk / nullif(prev, 0) >= 3, false) or coalesce(wk / nullif(pre, 0) >= 3, false)
                                    or peak / (wk / 7.0) >= 4) then ' SPIKE' else ' ok' end,
         (select label from band where lo <= wk order by lo desc limit 1)
    from spike
  union all
  select 81, 'ask_yes:' || metric, coalesce(round(100.0 * num / nullif(den, 0))::int::text || '%', 'n/a'),
         (select label from band where lo <= den order by lo desc limit 1)
    from ay
  union all
  select 82, 'Android direct test',
         case when ans < 50 then 'collecting'
              when gr * 100 >= 50 * ans then 'KEEP'
              when gr * 100 <= 40 * ans then 'STOP'
              else 'in between, keep collecting' end,
         (select label from band where lo <= ans order by lo desc limit 1)
    from dv
) x
 order by ord, metric;
