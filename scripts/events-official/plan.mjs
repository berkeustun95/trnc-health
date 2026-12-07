// Decisions, no I/O: which items are public, how TR/EN twins pair, which venue is which, which items already exist as a
// Gişe Kıbrıs event, and the exact rows to write. The selftest runs this same code on fixtures.

import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { createHash } from 'node:crypto'
import { sourceByKey } from './sources.mjs'
import { fold, findDates, resolveDate, findTime, ymdKey, trncInstant, trncDay, labelVenue, findKnownVenues, summaryOf } from './extract.mjs'
import { endOfDay, isLocalMidnight } from './nicosia.mjs'

// ─── skip bookkeeping ───────────────────────────────────────────────────────
export class Tally {
  constructor() { this.kept = 0; this.skipped = {}; this.details = [] }
  skip(reason, title, url) { this.skipped[reason] = (this.skipped[reason] || 0) + 1; this.details.push({ reason, title, url }) }
}

// ─── public / internal ──────────────────────────────────────────────────────
// Berke 2026-12-07: public events only (exhibitions, concerts, screenings, talks open to the public; NOT juries, student
// workshops, orientation, internal). Allow/deny words are read from the TITLE; a hard-deny word or an explicit
// "open to the public" statement may also come from the supplied text. No allow word = unclear = skipped, never guessed.
const PUBLIC_RE = /sergi|exhibition|konser|concert|gosterim|screening|film|festival|kermes|bazaar|tiyatro|theat(?:re|er)|soylesi|\btalk\b|panel|konferans|conference|recital|imza gunu|book signing|yuruyus|\bwalk\b|karnaval|carnival|senlik/
const HARD_DENY_RE = /\bjuri|\bjury|oryantasyon|orientation|dahili|internal|sadece ogrenci|students only|ogrencilere ozel|savunma|\bdefen[cs]e\b|\btez\b|thesis|sinav|\bexam\b|toplanti|meeting|senato|\bmezun(?:lar)?\b|alumni/
const SOFT_DENY_RE = /atolye|workshop|webinar|web semineri|seminer|seminar|egitim|training|hackathon|yarisma|competition|\bkurs|course|\bders\b|lecture|kariyer|career|ogrenci kulub|student club|laboratuvar|\blab\b|sertifika|certificate|\bposter|end of semester|donem sonu/
const PUBLIC_STATEMENT_RE = /herkese acik|halka acik|tum halka|open to (?:the )?public|open to all|public event|herkes davetli|everyone is welcome/

export function classifyPublic(title, text = '') {
  const t = fold(title), both = fold(`${title} ${text}`)
  if (HARD_DENY_RE.test(both)) return 'internal'
  const stated = PUBLIC_STATEMENT_RE.test(both)
  if (SOFT_DENY_RE.test(t) && !stated) return 'internal'
  return PUBLIC_RE.test(t) || stated ? 'public' : 'unclear'
}

const ONLINE_RE = /^(online|cevrim ici|zoom|teams|google meet|webinar)\b/
export const isOnlineVenue = v => ONLINE_RE.test(fold(v || ''))

// ─── venues: scripts/gisekibris-venues.json, hand-curated, matched by folded name or alias, never fuzzily ──────────
const VENUES_PATH = fileURLToPath(new URL('../gisekibris-venues.json', import.meta.url))
export const loadVenues = () => JSON.parse(readFileSync(VENUES_PATH, 'utf8')).venues

// Girne Belediyesi's own places, named in its posts (hand-curated, the town is part of the entry). Grow by hand.
export const GIRNE_PLACES = [
  { name: 'Girne Belediyesi Yeni Hizmet Binası', town: 'Girne' },
  { name: 'Zeytinlik Kent Evi', town: 'Girne' },
  { name: 'Girne Kale Arkası', town: 'Girne' },
  { name: 'Girne Açık Pazar', town: 'Girne' },
]

export function makeVenueIndex(venueList) {
  const byFold = new Map(venueList.map(v => [fold(v.venue), v]))
  const holderOf = new Map()
  for (const v of venueList) for (const a of v.aliases ?? []) holderOf.set(fold(a), v)
  const entryFor = name => {
    const f = fold(name)
    return byFold.get(f) ?? holderOf.get(f) ?? null
  }
  // The pin follows the importer's rule: own pin, else the first alias entry that has one.
  const pinOf = e => {
    if (!e) return null
    if (e.latitude != null) return { latitude: e.latitude, longitude: e.longitude }
    for (const a of e.aliases ?? []) {
      const t = byFold.get(fold(a))
      if (t?.latitude != null) return { latitude: t.latitude, longitude: t.longitude }
    }
    return null
  }
  // Two names are the SAME place when they reach the same group: an entry with aliases is grouped with its alias
  // owner (a renamed venue, Lions Garden / LEO Club), everything else with itself.
  const groupOf = name => {
    const e = entryFor(name)
    if (!e) return null
    for (const a of e.aliases ?? []) { const t = byFold.get(fold(a)); if (t) return fold(t.venue) }
    return fold(e.venue)
  }
  return { entryFor, pinOf, groupOf, venueList }
}

// Venue key (DB contract): the part of `location` before the LAST ", ", else the whole text.
export function venueKeyOf(location) {
  const s = String(location ?? '')
  const i = s.lastIndexOf(', ')
  return i > 0 ? s.slice(0, i) : s
}

// "Venue, Town": the town only when the text already carries it, the venue map knows it, or the entry is hand-curated.
export function locationFor(venueText, idx, curatedTown = null) {
  const v = String(venueText).replace(/\s+/g, ' ').trim()
  if (v.includes(', ')) return v
  const e = idx.entryFor(v)
  const town = curatedTown ?? e?.city ?? null
  return town && !fold(v).includes(fold(town)) ? `${v}, ${town}` : v
}

// ─── Gişe duplicates ────────────────────────────────────────────────────────
// Same place (both venue keys reach the same gisekibris-venues.json group) + same TRNC calendar day + similar title.
// Similar = at least 2 informative folded tokens in common AND those make up ≥ 60% of the SHORTER title's tokens;
// a one-word title only matches an identical one-word title. Unresolved venue = not provably a duplicate.
export const TITLE_OVERLAP = 0.6
const STOP = new Set(['ile', 'the', 'and', 'bir', 'bu', 'icin', 'for', 'of', 'at', 'in', 'on', 'live', 'canli', 'konser', 'concert', 'night', 'gecesi', 'show'])
const tokens = t => new Set(fold(t).split(/[^a-z0-9]+/).filter(x => x.length >= 3 && !STOP.has(x)))

export function similarTitles(a, b) {
  const A = tokens(a), B = tokens(b)
  if (!A.size || !B.size) return false
  const common = [...A].filter(x => B.has(x)).length
  if (A.size === 1 || B.size === 1) return A.size === B.size && common === 1
  return common >= 2 && common / Math.min(A.size, B.size) >= TITLE_OVERLAP
}

export function findGiseDuplicate(cand, giseRows, idx) {
  const g = idx.groupOf(venueKeyOf(cand.location))
  if (!g) return null
  const day = trncDay(cand.start)
  return giseRows.find(r => idx.groupOf(r.venueKey) === g && trncDay(r.start) === day && similarTitles(cand.title, r.title)) ?? null
}

// ─── candidates ─────────────────────────────────────────────────────────────
const safeId = id => {
  const s = String(id).replace(/[^A-Za-z0-9._@:-]+/g, '-').replace(/^-+|-+$/g, '')
  return s && s.length <= 120 ? s : createHash('sha1').update(String(id)).digest('hex').slice(0, 24)
}

const CAT_BY_WORD = [[/konser|concert|music|muzik/, 'music'], [/sergi|exhibition|art|sanat|tiyatro|theat|sinema|cinema|film/, 'arts'],
  [/spor|sport/, 'sports'], [/aile|family|cocuk|child/, 'family'], [/nightlife|gece/, 'nightlife']]
// Structured category words only (iCal CATEGORIES, tribe category slugs). The generic "Events"/"Etkinlikler" say nothing.
const categoryOf = words => {
  for (const w of words) {
    const f = fold(w)
    if (/^(events?|etkinlikler?)$/.test(f)) continue
    for (const [re, c] of CAT_BY_WORD) if (re.test(f)) return c
  }
  return 'other'
}

const priceFromTribe = values => {
  const nums = (values || []).map(v => Number(String(v).replace(',', '.').trim()))
  return nums.length && nums.every(n => Number.isFinite(n) && n === 0) ? 0 : null
}

// Over when its end (else the end of its TRNC day) has passed.
const isPast = (start, end, now) => (end ?? endOfDay({ y: +trncDay(start).slice(0, 4), m: +trncDay(start).slice(5, 7) - 1, d: +trncDay(start).slice(8) })).getTime() < now.getTime()
const atTrncMidnight = isLocalMidnight

function base(source, sourceId, o) {
  const s = sourceByKey[source]
  return { source, sourceId: String(sourceId), externalId: `off-${source}-${safeId(sourceId)}`, organizer: s.tr,
    titleI18n: null, description: null, descriptionI18n: null, category: 'other', priceFrom: null, end: null, dayOnly: false, ...o }
}

// ARUCAD: public only, one candidate per TR/EN pair.
export function arucadCandidates(events, idx, tally, now = new Date()) {
  const groups = new Map()
  for (const e of events) {
    const k = e.lang ? e.pairKey : `solo|${e.id}`
    if (!groups.has(k)) groups.set(k, {})
    const g = groups.get(k)
    if (e.lang && !g[e.lang]) g[e.lang] = e
    else if (!g.solo) g.solo = e
  }
  const out = []
  for (const g of groups.values()) {
    const tr = g.tr ?? null, en = g.en ?? null, main = tr ?? g.solo ?? en
    const titleAll = [tr?.title, en?.title, g.solo?.title].filter(Boolean).join(' ')
    if (isPast(main.start, main.end, now)) { tally.skip('past', main.title, main.url); continue }
    const cls = classifyPublic(titleAll, [tr?.description, en?.description].filter(Boolean).join(' '))
    if (cls !== 'public') { tally.skip(cls === 'internal' ? 'not_public' : 'unclear_public', main.title, main.url); continue }
    if (!main.venue) { tally.skip('no_venue', main.title, main.url); continue }
    if (isOnlineVenue(main.venue)) { tally.skip('online', main.title, main.url); continue }
    const trText = tr ?? g.solo, enText = en
    out.push(base('arucad', main.id, {
      url: main.url, title: main.title,
      titleI18n: tr && en ? { tr: tr.title, en: en.title } : en && !tr ? { en: en.title } : { tr: main.title },
      description: summaryOf((trText ?? en).description),
      descriptionI18n: (() => { const d = {}; const a = summaryOf(trText?.description), b = summaryOf(enText?.description); if (a) d.tr = a; if (b) d.en = b; return Object.keys(d).length ? d : null })(),
      start: main.start, end: main.end, dayOnly: main.allDay,
      location: locationFor(main.venue, idx), category: categoryOf(main.cats), priceFrom: priceFromTribe(main.costValues),
    }))
  }
  return out
}

// Gazimağusa: the municipality's own calendar. Everything it lists is public; a venue is still required.
export function gazimagusaCandidates(events, idx, tally, now = new Date()) {
  const out = []
  for (const e of events) {
    if (isPast(e.start, e.end, now)) { tally.skip('past', e.title, e.url); continue }
    if (!e.venue) { tally.skip('no_venue', e.title, e.url); continue }
    if (isOnlineVenue(e.venue)) { tally.skip('online', e.title, e.url); continue }
    out.push(base('gazimagusa', e.id, {
      url: e.url || 'https://www.gazimagusabelediyesi.org/events/', title: e.title, description: summaryOf(e.description),
      start: e.start, end: e.end, dayOnly: e.dayOnly, location: locationFor(e.venue, idx), category: categoryOf(e.categories),
    }))
  }
  return out
}

const FUTURE_RE = /(?:ecek|acak|iyor|uyor)(?![a-z])|tarih\s*:|\byer\s*:|ziyarete acik/
const EVENT_KW = /sergi|konser|festival|yuruyus|senlik|tiyatro|gosteri|yaris|maraton|soylesi|panel|kermes|acilis|etkinlik|etkinlig|carnival|karnaval|bayram|panayir/

// Girne: the news feed carries events as posts. Keep one only with a clear FUTURE date (one date, or one range) AND a
// clear venue (a "Yer:" line, a gisekibris venue name, or a Girne place from GIRNE_PLACES); everything else is skipped.
export function girneCandidates(posts, idx, tally, now = new Date()) {
  const names = [
    ...GIRNE_PLACES,
    ...idx.venueList.filter(v => fold(v.venue) !== 'girne belediyesi').map(v => ({ name: v.venue, town: v.city })),
  ]
  const out = []
  for (const p of posts) {
    const lead = p.body.startsWith(p.title) ? p.body.slice(p.title.length).trim() : p.body
    const text = `${p.title}\n${lead.slice(0, 900)}`
    if (!EVENT_KW.test(fold(p.title + ' ' + lead.slice(0, 400)))) { tally.skip('no_event_keyword', p.title, p.url); continue }
    // An announcement looks forward ("-ecek/-acak", "-iyor", "Tarih:", "Yer:", "ziyarete açık"); a report of something that
    // already happened does not, and its dates are not dates of an event to come.
    if (!FUTURE_RE.test(fold(`${p.title} ${lead.slice(0, 500)}`))) { tally.skip('not_an_announcement', p.title, p.url); continue }
    const days = new Map()
    for (const d of findDates(text)) { const r = resolveDate(d, p.published); if (r) days.set(ymdKey(r), r) }
    if (!days.size) { tally.skip('no_date', p.title, p.url); continue }
    const sorted = [...days.values()].sort((a, b) => ymdKey(a).localeCompare(ymdKey(b)))
    const isRange = sorted.length === 2 && /[–—-]/.test(text.match(/\d{1,2}[^\n]{0,20}[–—-]\s*\d{1,2}\s+\p{L}+/u)?.[0] ?? '')
    if (sorted.length > 1 && !isRange) { tally.skip('ambiguous_date', p.title, p.url); continue }
    const first = sorted[0], last = sorted[sorted.length - 1]
    if (endOfDay(last) < now) { tally.skip('past', p.title, p.url); continue }
    const labelled = labelVenue(`${p.title}\n${lead}`)
    const known = findKnownVenues(text, names)
    const distinct = [...new Map(known.map(k => [fold(k.name), k])).values()]
    let venue = null, town = null
    if (labelled) { venue = labelled; const k = idx.entryFor(labelled); town = k?.city ?? null }
    else if (distinct.length === 1) { venue = distinct[0].name; town = distinct[0].town ?? null }
    else if (distinct.length > 1) { tally.skip('ambiguous_venue', p.title, p.url); continue }
    if (!venue) { tally.skip('no_venue', p.title, p.url); continue }
    const time = findTime(text)
    out.push(base('girne', p.id, {
      url: p.url, title: p.title, description: summaryOf(lead),
      start: trncInstant(first, time), end: isRange ? endOfDay(last) : null, dayOnly: !time,
      location: locationFor(venue, idx, town),
    }))
  }
  return out
}

// EUL: the feed lists posts; the real date and venue come from the post TEXT. Posts that are only a poster image have
// neither (the date lives in the picture), so they are skipped as 'no_text_in_page', never read off a file name.
export function eulPrefilter(item, now = new Date()) {
  if (item.published && now.getTime() - item.published.getTime() > 90 * 86400e3) return 'stale_feed_item'
  const c = classifyPublic(item.title)
  return c === 'public' ? null : c === 'internal' ? 'not_public' : 'unclear_public'
}

export function eulCandidate(item, pageText, idx, tally, now = new Date()) {
  const text = String(pageText || '')
  if (text.replace(/\s+/g, '').length < 12) { tally.skip('no_text_in_page', item.title, item.url); return null }
  if (classifyPublic(item.title, text) !== 'public') { tally.skip('not_public', item.title, item.url); return null }
  const days = new Map()
  for (const d of findDates(text)) { const r = resolveDate(d, item.published ?? now); if (r) days.set(ymdKey(r), r) }
  if (!days.size) { tally.skip('no_date', item.title, item.url); return null }
  if (days.size > 1) { tally.skip('ambiguous_date', item.title, item.url); return null }
  const day = [...days.values()][0]
  if (endOfDay(day) < now) { tally.skip('past', item.title, item.url); return null }
  const venue = labelVenue(text) ?? (() => { const h = findKnownVenues(text, idx.venueList.map(v => ({ name: v.venue, town: v.city }))); return h.length === 1 ? h[0].name : null })()
  if (!venue) { tally.skip('no_venue', item.title, item.url); return null }
  const time = findTime(text)
  const slug = item.url.replace(/\/+$/, '').split('/').pop()
  return base('eul', slug, { url: item.url, title: item.title, description: summaryOf(text), start: trncInstant(day, time), dayOnly: !time, location: locationFor(venue, idx) })
}

// CIU: public only; the listing's wall-clock date must agree with the "Tarih/Date" line of the same card, else unclear.
export function ciuCandidates(events, idx, tally, now = new Date()) {
  const out = []
  for (const e of events) {
    if (isPast(e.start, null, now)) { tally.skip('past', e.title, e.url); continue }
    const cls = classifyPublic(e.title)
    if (cls !== 'public') { tally.skip(cls === 'internal' ? 'not_public' : 'unclear_public', e.title, e.url); continue }
    if (e.utcAgrees === false) { tally.skip('time_conflict', e.title, e.url); continue }
    const td = e.dateText ? findDates(e.dateText).map(d => resolveDate(d, e.start)).filter(Boolean) : []
    if (td.length === 1 && ymdKey(td[0]) !== trncDay(e.start)) { tally.skip('date_conflict', e.title, e.url); continue }
    if (!e.venue) { tally.skip('no_venue', e.title, e.url); continue }
    if (isOnlineVenue(e.venue)) { tally.skip('online', e.title, e.url); continue }
    out.push(base('ciu', e.id, { url: e.url, title: e.title, start: e.start, dayOnly: atTrncMidnight(e.start), location: locationFor(e.venue, idx) }))
  }
  return out
}

// ─── rows ───────────────────────────────────────────────────────────────────
// Columns the importer owns on an existing row (status and images are NEVER in an update).
export const MUTABLE = ['title', 'description', 'description_i18n', 'location', 'latitude', 'longitude', 'organizer_name', 'category',
  'start_date', 'end_date', 'ticket_url', 'price_from']

export function eventRow(c, idx) {
  const pin = idx.pinOf(idx.entryFor(venueKeyOf(c.location)))
  return {
    external_id: c.externalId, source: 'official', title: c.title, description: c.description,
    description_i18n: c.descriptionI18n, location: c.location,
    latitude: pin?.latitude ?? null, longitude: pin?.longitude ?? null,
    organizer_name: c.organizer, category: c.category,
    start_date: c.start.toISOString(), end_date: c.end ? c.end.toISOString() : null,
    ticket_url: null, price_from: c.priceFrom,
  }
}

// A stored source URL must be https and on one of its source's own hosts; else the candidate is skipped (never stored).
export function screenCandidates(cands, key, tally) {
  const hosts = sourceByKey[key].hosts
  return cands.filter(c => {
    let u = null
    try { u = new URL(c.url) } catch { /* unparseable */ }
    if (!u || u.protocol !== 'https:') { tally.skip('non_https_url', c.title, c.url); return false }
    if (!hosts.includes(u.hostname.toLowerCase())) { tally.skip('off_host_url', c.title, c.url); return false }
    return true
  })
}

export const sourceRow = c => ({ source: c.source, external_id: c.sourceId, url: c.url, title_i18n: c.titleI18n })

// Venues of kept candidates that carry no coordinates: names only, sorted, distinct.
export function unmatchedVenues(cands, idx) {
  return [...new Set(cands.filter(c => !idx.pinOf(idx.entryFor(venueKeyOf(c.location)))).map(c => venueKeyOf(c.location)))].sort((a, b) => a.localeCompare(b, 'tr'))
}

export const sameValue = (f, a, b) => {
  if (f === 'start_date' || f === 'end_date') return a == null || b == null ? a == null && b == null : new Date(a).getTime() === new Date(b).getTime()
  if (f === 'latitude' || f === 'longitude' || f === 'price_from') return a == null || b == null ? a == null && b == null : Number(a) === Number(b)
  return JSON.stringify(a ?? null) === JSON.stringify(b ?? null)
}

// ─── the import plan: pure, so the selftest can drive it ─────────────────────
// existing  = the `events` rows with source='official' (id, external_id, status, + MUTABLE columns)
// gise      = approved Gişe rows [{ id, title, venueKey, start }]
// existingSources = the event_sources rows [{ event_id, source, external_id, url, title_i18n }]
export function planImport({ cands, existing, gise, existingSources = [], live, idx }) {
  // `existing` = every events row whose external_id starts with 'off-', ANY source. Only source='official' with
  // organizer_id NULL is ours; anything else sharing an off- id is foreign (a squatted id): never updated, promoted or withdrawn.
  const isOurs = r => r.source === 'official' && r.organizer_id == null
  const foreignRows = existing.filter(r => !isOurs(r))
  const foreignExt = new Set(foreignRows.map(r => r.external_id))
  existing = existing.filter(isOurs)
  const byExt = new Map(existing.map(r => [r.external_id, r]))
  const inserts = [], updates = [], withdraw = [], attach = [], sources = [], promote = []
  let unchanged = 0, leftRejected = 0, duplicates = 0, foreign = 0
  const seen = new Set()
  for (const c of cands) {
    seen.add(c.externalId)
    if (foreignExt.has(c.externalId)) { foreign++; continue }
    const dup = findGiseDuplicate(c, gise, idx)
    const prev = byExt.get(c.externalId)
    if (dup) {
      duplicates++
      attach.push({ source: sourceRow(c), eventId: dup.id })
      if (prev && prev.status !== 'rejected') withdraw.push({ id: prev.id, externalId: prev.external_id, giseId: dup.id })
      continue
    }
    if (prev?.status === 'rejected') { leftRejected++; continue }
    const row = eventRow(c, idx)
    sources.push({ source: sourceRow(c), externalId: c.externalId })
    if (!prev) { inserts.push({ ...row, status: live ? 'approved' : 'draft' }); continue }
    const diff = MUTABLE.filter(f => !sameValue(f, prev[f], row[f]))
    if (diff.length) updates.push({ id: prev.id, row, diff }); else unchanged++
    if (live && prev.status === 'draft') promote.push(prev.id)
  }
  // An earlier row of ours the sources no longer list can still turn out to be a Gişe duplicate: withdraw it too.
  for (const prev of existing) {
    if (seen.has(prev.external_id) || prev.status === 'rejected') continue
    const dup = findGiseDuplicate({ title: prev.title, location: prev.location ?? '', start: new Date(prev.start_date) }, gise, idx)
    if (dup) withdraw.push({ id: prev.id, externalId: prev.external_id, giseId: dup.id })
  }
  // Move the withdrawn rows' event_sources to the Gişe row.
  for (const w of withdraw) {
    for (const s of existingSources.filter(x => x.event_id === w.id)) {
      attach.push({ source: { source: s.source, external_id: s.external_id, url: s.url, title_i18n: s.title_i18n ?? null }, eventId: w.giseId })
    }
  }
  const dedupe = new Map(attach.map(a => [`${a.source.source}|${a.source.external_id}`, a]))
  return { inserts, updates, unchanged, leftRejected, duplicates, foreign, foreignRows: foreignRows.length, withdraw, attach: [...dedupe.values()], sources, promote }
}
