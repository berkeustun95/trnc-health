// Bugün ADA'da — the resolver ladder. Six ranks, first match wins, never returns null.
//
// Extension-explicit imports so plain Node can exercise this without Metro.
import AsyncStorage from '@react-native-async-storage/async-storage'
import { supabase } from '../lib/supabase.js'
import { LANG_CODES, dateLocale } from '../constants/i18n.js'
import { assembleStripSlides } from './stripSlides.js'
import { maybeListedFilter, isEventOver, isRunningFromEarlierDay, startsSoon } from './eventVisibility.js'
import { STRIP_SOON_HOURS, STRIP_NEW_PLACE_DAYS, STRIP_LAST_KIND_KEY } from '../constants/homeStrip.js'
import { readableTitle } from './readableTitle.js'

// ─── THE LADDER — THE LEFT CARD ONLY ────────────────────────────────────────
//
//   1  a pinned item for today          home_strip_pin, pin_date = today
//   2  an event starting within 6h      the "leave now" case
//   3  an event later today             still actionable, less urgent
//   3b a first-party notice            home_strip_pin kind='notice', standing + windowed
//   4  a place added in the last 7 days  real content — see the caveat on readNewPlace
//   5  a sponsored promo                labelled, gated, never displacing a real item
//   6  the events module's generic card  <- terminal, and it is NOT a rank that can fail
//
// ⚠ THIS RESOLVER NO LONGER DECIDES WHETHER THE SECTION IS EMPTY. It decides what the LEFT
//   card shows. The right card is the duty pharmacy, rendered unconditionally by
//   LiveStrip, never resolved and never outranked — so "Bugün ADA'da" is non-empty by
//   construction rather than by a fallback surviving.
//
// ⚠ WHERE THE PROMO LANDS. Below every real item — events AND the recently-added place —
//   and above only the generic filler card. So a promo can never displace content, only the
//   placeholder. It used to outrank an Oli tip, which WAS a real destination; it does not
//   any more. The other rules are unchanged: labelled
//   "Sponsorlu", never twice running, and never shown to a guest, a null-DOB profile or
//   anyone under PROMO_MIN_AGE.
//
// ⚠ THE PLACE RANK IS BACK, RESTORED 2026-09-09, AND SO IS ITS CAVEAT. It was dropped when
//   the left card became "today's event" with a generic fallback — but without it the card
//   shows a stock photograph on every day with no event, which is most days. A place added
//   this week is real content and real discovery; the generic card is neither. The
//   created_at caveat below comes back with the rank, in full, because it is the reason the
//   rank is approximate rather than a note about its history.
//
// ⚠ THE OLI TIP IS STILL GONE, AND STAYS GONE. It contained a duty-pharmacy entry typed as
//   a tip — see constants/homeStrip.js. That is not a rank that can be restored.
//
// ─── EVERY RANK IS STILL INDIVIDUALLY FALLIBLE ──────────────────────────────
//
// Each source runs inside its own try/catch and a throw drops THAT RANK ONLY:
//   • home_strip_pin EXISTS IN PRODUCTION. ⚠ This line used to say it did not — that the
//     DDL was "written and deliberately unapplied, so ranks 1 and 4 answer 42P01 on every
//     call". 20261007 was applied at some point and the comment was never corrected.
//     Measured 2026-09-21: PostgREST returns 200 with an empty array, not PGRST205/404
//     the way a genuinely absent table does. The try/catch below is therefore a guard
//     against RLS and the network, not against a missing table.
//   • Offline, every network rank fails.
//   • RLS: a guest cannot read `events` at all ("read approved events" is TO
//     authenticated), so ranks 2 and 3 are structurally empty for them. A correct empty.
// All of those land on rank 5, which reads nothing and cannot fail.
//
// ─── WHAT THIS RETURNS ──────────────────────────────────────────────────────
//
//   { kind, id, title, subtitle, icon, imageUrl, image, sponsored, action }
//
// `imageUrl` is a remote URI; `image` is a bundled require() for the generic card. Strings
// are RESOLVED here except the generic card's, which are i18n keys — see LiveStrip.

const isoDay = d => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`

// name_i18n[lang] with an English fall-through. Same shape ExploreScreen uses; duplicated
// rather than imported because ExploreScreen is a 1500-line screen module and this file is
// imported by a plain-Node validator.
function i18nText(obj, lang) {
  if (!obj) return ''
  if (typeof obj !== 'object') return String(obj)
  const code = LANG_CODES[lang] ?? lang
  const v = obj[code] ?? obj.en ?? Object.values(obj)[0]
  return v != null ? String(v) : ''
}

const firstImage = v => (Array.isArray(v) ? v.find(Boolean) : v) || null

// ─── RANK 1 + 5 — home_strip_pin ────────────────────────────────────────────
// One table, two jobs, and they are told apart by pin_date rather than by kind:
// a row pinned to TODAY overrides the ladder (a PAID one — a promo, or any pin naming a sponsor — only for a
// promo-eligible user, pinVisible()), and a promo with no pin_date sits in the standing rank-5 pool. A promo can therefore be
// bought as either without a second table.
//
// This fetches EVERY active in-window row and does no date filtering of its own: both
// callers filter, differently, and one fetch serves both ranks. It used to take a
// `todayIso` parameter it never read, which implied the today-filter lived in here.
async function readPins() {
  const { data, error } = await supabase
    .from('home_strip_pin')
    .select('id, kind, target_id, link_url, sponsor_name, title_i18n, subtitle_i18n, image_url, pin_date, starts_at, ends_at, route')
    .eq('is_active', true)
  if (error) throw error
  const now = Date.now()
  // Flight window is enforced here as well as in the policy. The policy is the boundary;
  // this keeps an expired promo out of the pool even if a future policy edit loosens.
  return (data || []).filter(r =>
    (!r.starts_at || new Date(r.starts_at).getTime() <= now) &&
    (!r.ends_at   || new Date(r.ends_at).getTime()   >= now))
}

// A pin for today overrides the ladder, but a PAID pin (hydrated as sponsored: true — today the promo kind) keeps
// the same 18+ gate as every other paid promo: guests, no-DOB and under-18 accounts skip it and the ladder goes on.
// Editorial pins (event, place, notice) stay visible to everyone. Fail closed: only promosEligible === true opens it.
// (Security review 2026-10-20: the today loops returned a sponsored pin before the promosEligible check.)
export const pinVisible = (item, promosEligible) => item.sponsored !== true || promosEligible === true

async function hydratePin(pin, lang) {
  if (pin.kind === 'promo') {
    return {
      kind: 'promo', id: pin.id,
      title: i18nText(pin.title_i18n, lang),
      subtitle: i18nText(pin.subtitle_i18n, lang),
      icon: 'megaphone-outline',
      imageUrl: pin.image_url || null,
      sponsored: true,
      action: { type: 'link', url: pin.link_url },
    }
  }
  if (pin.kind === 'event') {
    const { data } = await supabase.from('events')
      .select('id, title, images, source_image_url, start_date')
      .eq('id', pin.target_id).eq('status', 'approved').maybeSingle()
    // maybeSingle() returns {data:null, error:null} on zero rows — it does NOT throw — so
    // a pin whose event was unapproved or deleted lands here rather than aborting the
    // ladder. Returning null drops this rank and the ladder continues.
    if (!data) return null
    return {
      kind: 'event', id: data.id,
      title: i18nText(pin.title_i18n, lang) || readableTitle(data.title),
      subtitle: i18nText(pin.subtitle_i18n, lang) || eventWhen(data.start_date, lang),
      icon: 'calendar-outline',
      imageUrl: pin.image_url || firstImage(data.images) || data.source_image_url || null,
      // A pin that names a sponsor is paid, whatever it points at: labelled, and gated by pinVisible().
      sponsored: !!pin.sponsor_name,
      action: { type: 'events', id: data.id },
    }
  }
  // ─── NOTICE — first-party, never labelled, routes IN-APP ────────────────
  // sponsored:false is not a policy decision made here; it is the only value this branch
  // CAN return, because 20261043's shape_check forbids a notice from carrying a
  // sponsor_name at all. The database is the guarantee; this line just agrees with it.
  if (pin.kind === 'notice') {
    if (!pin.route) return null
    // ─── THE COPY IS A KEY, NOT A STRING FROM THE ROW ─────────────────────
    // Same shape as the generic card (`generic: true` + `titleKey`), and for a reason
    // the generic card did not have: scripts/check-tile-labels.mjs measures t(key) out
    // of constants/i18n.js and CANNOT see a jsonb column. A DB-authored title would be
    // unmeasured copy in an 83pt box at 320dp — the tightest text box in the app.
    // 20261043 makes it unrepresentable (`title_i18n IS NULL` on the notice arm), so
    // this is not a preference the client is expressing; it is the only readable state.
    return {
      kind: 'notice', id: pin.id,
      generic: true,
      titleKey: 'stripNoticeTitle',
      icon: 'sparkles-outline',
      imageUrl: pin.image_url || null,
      sponsored: false,
      action: { type: 'route', route: pin.route },
    }
  }
  if (pin.kind === 'place') {
    const { data } = await supabase.from('places')
      .select('id, name, name_i18n, cover_image_url, photos, region')
      .eq('id', pin.target_id).eq('status', 'active').maybeSingle()
    if (!data) return null
    return {
      kind: 'place', id: data.id,
      title: i18nText(pin.title_i18n, lang) || i18nText(data.name_i18n, lang) || data.name || '',
      subtitle: i18nText(pin.subtitle_i18n, lang),
      icon: 'location-outline',
      imageUrl: pin.image_url || data.cover_image_url || firstImage(data.photos) || null,
      sponsored: !!pin.sponsor_name,
      action: { type: 'place', id: data.id },
    }
  }
  return null
}

// Time-of-day only. The card already says "today" by being on this strip, so repeating the
// date spends the subtitle line on something the user knows.
function eventWhen(startDate, lang) {
  if (!startDate) return ''
  const d = new Date(startDate)
  if (Number.isNaN(d.getTime())) return ''
  try {
    // h23 in every language: ar and el default to 12-hour ("08:05 م"). Not hour12:false, which some engines render as 24:05.
    return d.toLocaleTimeString(dateLocale(lang), { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' })
  } catch {
    // A locale Hermes' Intl does not carry must not cost the card its subtitle.
    return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`
  }
}

// ─── RANKS 2 + 3 — events ───────────────────────────────────────────────────
// One query serves both: everything ON NOW or starting before end of local day, ordered
// ascending. "On now" uses the same rule as Etkinlikler (utils/eventVisibility.js): until
// end_date, or 06:00 Cyprus the morning after for events with no end. The
// SPLIT between "within 6 hours" and "later today" is then a comparison on the first row,
// not a second round trip.
//
// ⚠ MIDNIGHT CAPS THE SIX-HOUR WINDOW, AND THAT IS A DECISION RATHER THAN AN OVERSIGHT.
//   The upper bound is end of LOCAL DAY, so at 22:00 the window is two hours, not six, and
//   a 01:00 event tomorrow does not surface. Rank 2 could reach across midnight instead —
//   but the strip is titled "Bugün ADA'da" and a card promising something for TODAY that
//   happens tomorrow is worse than a card about a place. If this is ever revisited, the
//   change is to the strip's PROMISE first and the window second; do not quietly extend
//   the bound and leave the heading saying today.
async function readEventsToday(now, lang) {
  const endOfDay = new Date(now); endOfDay.setHours(23, 59, 59, 999)
  // The server filter is exact (scripts/test-event-visibility.mjs proves it matches isEventOver);
  // the client check and limit 10 are a backstop for clock skew between phone and server.
  const { data, error } = await supabase
    .from('events')
    .select('id, title, images, source_image_url, start_date, end_date')
    .eq('status', 'approved')
    .or(maybeListedFilter(now))
    .lte('start_date', endOfDay.toISOString())
    .order('start_date', { ascending: true })
    .limit(10)
  if (error) throw error
  const e = (Array.isArray(data) ? data : []).find(row => !isEventOver(row, now))
  if (!e) return null
  return {
    kind: 'event', id: e.id,
    title: readableTitle(e.title) || '',
    subtitle: eventWhen(e.start_date, lang),
    icon: 'calendar-outline',
    imageUrl: firstImage(e.images) || e.source_image_url || null,
    sponsored: false,
    action: { type: 'events', id: e.id },
    startsAt: new Date(e.start_date).getTime(),
    // Running since an earlier day: the banner chip says "Devam ediyor · <end>" (Widgets.js).
    ongoingUntil: isRunningFromEarlierDay(e, now) ? e.end_date : null,
  }
}

// ─── RANK 3a (REDESIGN only, `upcoming`) — the next event after today ──────────
// The redesign's Home banner is an EVENT banner with a date chip, not the "Bugün ADA'da"
// strip, so the midnight cap above does not bind it (Berke, 2026-10-01: "if none tonight, the
// next upcoming one with its date chip; the generic card only if there are truly no upcoming
// events"). The legacy LiveStrip never passes `upcoming`, so its ladder is unchanged.
async function readNextEvent(now, lang) {
  const endOfDay = new Date(now); endOfDay.setHours(23, 59, 59, 999)
  const { data, error } = await supabase
    .from('events')
    .select('id, title, images, source_image_url, start_date')
    .eq('status', 'approved')
    .gt('start_date', endOfDay.toISOString())
    .order('start_date', { ascending: true })
    .limit(1)
  if (error) throw error
  const e = (data || [])[0]
  if (!e) return null
  return {
    kind: 'event', id: e.id,
    title: readableTitle(e.title) || '',
    subtitle: eventWhen(e.start_date, lang),
    icon: 'calendar-outline',
    imageUrl: firstImage(e.images) || e.source_image_url || null,
    sponsored: false,
    action: { type: 'events', id: e.id },
    startsAt: new Date(e.start_date).getTime(),
  }
}

// ─── RANK 4 — a place added in the last 7 days ──────────────────────────────
//
// ⚠ created_at IS A SUBMISSION TIMESTAMP, NOT A PUBLICATION ONE, AND THE TWO CAN BE WEEKS
//   APART. `places` rows arrive through ExploreSubmitScreen at status 'pending' and become
//   visible only when an admin approves them; the column records when the row was WRITTEN,
//   and nothing in the table records when it was approved. So a place submitted on the 1st
//   and approved on the 20th is invisible to this rank forever — it was never "new" during
//   any window in which it was also visible — while the whole 42-row Explore seed shares
//   one created_at from the import and would surface as "new" together on the day it lands.
//
//   This is the denominator mistake CLAUDE.md records for check-notify-health: a column
//   that is a fact about SUBMISSION read as a fact about PUBLICATION. It is accepted rather
//   than fixed, because the honest fix is an `approved_at` column and that is a schema
//   change this section has never scoped. The cost of being wrong is small and symmetric —
//   a miss costs a fall-through to the promo or the generic card, and a false positive
//   costs a card about a real, visible, active place. THAT is why it is tolerable, not the
//   fact that it is unlikely.
//
//   If a real "recently published" signal is ever wanted, add `published_at` and read it
//   here. Do not widen the window to compensate; a wider window on the wrong column is more
//   wrong, not less.
async function readNewPlace(now, lang) {
  const since = new Date(now.getTime() - STRIP_NEW_PLACE_DAYS * 24 * 60 * 60 * 1000)
  const { data, error } = await supabase
    .from('places')
    .select('id, name, name_i18n, cover_image_url, photos, created_at')
    .eq('status', 'active')
    .gte('created_at', since.toISOString())
    .order('created_at', { ascending: false })
    .limit(1)
  if (error) throw error
  const p = (data || [])[0]
  if (!p) return null
  return {
    kind: 'place', id: p.id,
    title: i18nText(p.name_i18n, lang) || p.name || '',
    subtitle: '',
    icon: 'location-outline',
    imageUrl: p.cover_image_url || firstImage(p.photos) || null,
    sponsored: false,
    action: { type: 'place', id: p.id },
  }
}

// ─── RANK 5 — the generic events card, and it is terminal ───────────────────
//
// Not a "fallback" in the sense of something that might also fail: it reads no table, has
// no session and its image is a bundled require(). It carries KEYS rather than resolved
// strings because its copy is ours, unlike an event title which is a database row.
export function genericEventsItem() {
  return {
    kind: 'event', id: 'generic', generic: true,
    titleKey: 'stripEventsTitle', subtitleKey: 'stripEventsSub',
    icon: 'calendar-outline',
    imageUrl: null,
    sponsored: false,
    action: { type: 'events' },
  }
}

// ─── THE RESOLVER ───────────────────────────────────────────────────────────
//
// `promosEligible` is computed by the CALLER from promosAllowed() in constants/homeStrip.js
// — the policy lives there, this file only obeys it. A resolver that read `profile` would
// be the place the guest/DOB/age rule silently drifts from the place it is documented.
// `dismissedIds` is a Set of home_strip_pin ids the user has dismissed on THIS DEVICE.
// Dismissal removes the row from the ladder rather than blanking the slot: rank 3b simply
// does not match, and the ladder continues to rank 4 and then to the terminal rank 6,
// which reads nothing and cannot fail. So a dismissed notice can never leave an empty
// card — that property comes from the ladder's existing shape, not from new code.
// `upcoming` = the redesign Home banner, which has its own ladder (resolveRedesignBanner).
// The legacy LiveStrip never passes it, so the ladder below is unchanged for production.
export async function resolveStripItem({ lang, promosEligible = false, now = new Date(), dismissedIds = null, upcoming = false }) {
  if (upcoming) return resolveRedesignBanner({ lang, promosEligible, now, dismissedIds })
  const isDismissed = id => !!dismissedIds && dismissedIds.has(String(id))
  const todayIso = isoDay(now)
  let pins = null

  // ── RANK 1 ── a pin for today, any kind.
  try {
    pins = await readPins()
    const todays = pins.filter(p => p.pin_date === todayIso && !isDismissed(p.id))
    for (const p of todays) {
      const item = await hydratePin(p, lang)
      if (item && pinVisible(item, promosEligible)) return item
    }
  } catch { /* table absent, offline, or RLS — fall through */ }

  // ── RANKS 2 + 3 ── events. One fetch, two ranks.
  try {
    const e = await readEventsToday(now, lang)
    if (e) {
      // Not "starting soon" once it has started (startsSoon) — a running event is on the strip now.
      const withinSoon = startsSoon({ start_date: e.startsAt }, now, STRIP_SOON_HOURS)
      const { startsAt, ...item } = e
      return { ...item, soon: withinSoon }
    }
  } catch { /* fall through */ }

  // ── RANK 3b ── a first-party notice. BELOW the event ranks on purpose: an event
  // starting in six hours is time-critical and an announcement is not, so the notice
  // waits rather than displacing it. Above the place rank because a notice is an
  // editorial act with an end date, where rank 4 is an approximation (see the created_at
  // caveat on readNewPlace).
  //
  // Standing + windowed, never day-pinned: readPins() already drops anything outside
  // starts_at/ends_at, so a notice expires by itself and there is no row to remember to
  // remove. pin_date is left NULL — 28 day-rows for a four-week run would be 28 chances
  // to get one of them wrong.
  try {
    if (!pins) pins = await readPins()
    const notices = pins.filter(p => p.kind === 'notice' && !p.pin_date && !isDismissed(p.id))
    for (const n of notices) {
      const item = await hydratePin(n, lang)
      if (item) return item
    }
  } catch { /* fall through */ }

  // ── RANK 4 ── a place added recently. Real content, so it outranks the promo.
  try {
    const p = await readNewPlace(now, lang)
    if (p) return p
  } catch { /* fall through */ }

  // ── RANK 5 ── a sponsored promo. Two gates, and both are hard.
  //
  // ⚠ THE ELIGIBILITY CHECK COMES FIRST AND SHORT-CIRCUITS THE READ. An ineligible user's
  //   device never asks for promo rows at all, rather than fetching them and declining to
  //   draw one. The cheapest way to be sure a thing is not shown is for it never to arrive.
  if (promosEligible) {
    try {
      let lastKind = null
      try { lastKind = await AsyncStorage.getItem(STRIP_LAST_KIND_KEY) } catch { /* absent is fine */ }
      if (lastKind !== 'promo') {
        if (!pins) pins = await readPins()
        const pool = pins.filter(p => p.kind === 'promo' && !p.pin_date && !isDismissed(p.id))
        for (const p of pool) {
          const item = await hydratePin(p, lang)
          if (item) return item
        }
      }
    } catch { /* fall through */ }
  }

  // ── RANK 6 ── the generic events card. No await, no failure mode.
  return genericEventsItem()
}

// This ladder is slide 1 (the "lead") of the Home strip slider. Slides 2..n are the eatery partners,
// assembled by utils/stripSlides.js — they never enter this ladder.
// ─── THE REDESIGN HOME BANNER — its own ladder (Berke, 2026-10-01) ──────────
//
//   0  a pin for TODAY, any kind        home_strip_pin, pin_date = today — the manual override; a paid pin only if promosEligible
//   1  a sponsored promo                (DB promos only; eatery partners are their own slides, utils/stripSlides.js) the SAME two hard gates as rank 5 above: promosEligible
//                                       (never a guest, a null DOB or anyone under PROMO_MIN_AGE)
//                                       and never twice running (STRIP_LAST_KIND_KEY)
//   2  tonight's event, else the NEXT upcoming event (startsAt kept for the day/time chip)
//   3  a first-party notice (dormant), then a place added in the last 7 days
//   4  the generic events card — terminal, reads nothing
//
// Every rank catches its own failure and falls through, exactly as the legacy ladder does.
// DEV_TEST_PROMO: Expo Go only (__DEV__), for testing rank 1 while no promo row is live. Set it
// LOCALLY and never commit it non-null — a real test row in home_strip_pin would also reach
// production's LiveStrip. Release builds (ADA Preview, the store app) never read it.
const DEV_TEST_PROMO = null
// e.g. { kind: 'promo', id: 'dev-test', title_i18n: { tr: 'Test sponsor', en: 'Test sponsor' },
//        subtitle_i18n: null, image_url: null, link_url: 'https://getadaapp.com', pin_date: null }
async function resolveRedesignBanner({ lang, promosEligible, now, dismissedIds }) {
  const isDismissed = id => !!dismissedIds && dismissedIds.has(String(id))
  const todayIso = isoDay(now)
  let pins = null
  try {
    pins = await readPins()
    for (const p of pins.filter(p => p.pin_date === todayIso && !isDismissed(p.id))) {
      const item = await hydratePin(p, lang)
      if (item && pinVisible(item, promosEligible)) return item
    }
  } catch { /* fall through */ }
  if (promosEligible) {
    let lastKind = null
    try { lastKind = await AsyncStorage.getItem(STRIP_LAST_KIND_KEY) } catch { /* absent is fine */ }
    if (lastKind !== 'promo') {
      try {
        if (!pins) pins = await readPins()
        const dev = typeof __DEV__ !== 'undefined' && __DEV__ && DEV_TEST_PROMO ? [DEV_TEST_PROMO] : []
        const pool = [...dev, ...pins.filter(p => p.kind === 'promo' && !p.pin_date && !isDismissed(p.id))]
        for (const p of pool) {
          const item = await hydratePin(p, lang)
          if (item) return item
        }
      } catch { /* fall through */ }
    }
  }
  try {
    const e = (await readEventsToday(now, lang)) || (await readNextEvent(now, lang))
    if (e) return { ...e, soon: startsSoon({ start_date: e.startsAt }, now, STRIP_SOON_HOURS) }
  } catch { /* fall through */ }
  try {
    if (!pins) pins = await readPins()
    for (const n of pins.filter(p => p.kind === 'notice' && !p.pin_date && !isDismissed(p.id))) {
      const item = await hydratePin(n, lang)
      if (item) return item
    }
  } catch { /* fall through */ }
  try {
    const p = await readNewPlace(now, lang)
    if (p) return p
  } catch { /* fall through */ }
  return genericEventsItem()
}

// The slider: slide 1 = the ladder above, slides 2..n = eatery partners (pure part: utils/stripSlides.js).
// `partners` are loadEateryPartners rows, `gates` = EATERY_GATES, `rotation` the stored integer.
export async function resolveStripSlides({ lang, promosEligible = false, now = new Date(), dismissedIds = null, partners = [], gates = {}, rotation = 0 }) {
  const lead = await resolveRedesignBanner({ lang, promosEligible, now, dismissedIds })
  return assembleStripSlides({ lead, partners, promosEligible, gates, rotation, lang, now })
}

// Called by the card once it has actually rendered something, so "what was shown last" is
// a record of what the USER SAW rather than of what the resolver returned — those differ
// if a mount is abandoned mid-flight, and the promo rule is about what appeared on screen.
export async function rememberStripKind(kind) {
  try { await AsyncStorage.setItem(STRIP_LAST_KIND_KEY, kind) } catch { /* device-local nicety */ }
}
