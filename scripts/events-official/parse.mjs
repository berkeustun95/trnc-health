// Source-structure parsers: iCal, The Events Calendar JSON, the CIU Drupal listing, the EUL feed + page, the Girne REST list.
// Pure (no I/O). Each throws ParserBreak when the structure it expects is missing from a body the site answered 200 for:
// that is a broken parser, not "no events", and the run goes red. An empty-but-valid answer returns [].

import { decodeEntities, htmlToText, oneLine } from '../duyurular/lib/text.mjs'
import { parseFeed, looksLikeFeed } from '../duyurular/lib/rss.mjs'
import { validDate } from '../duyurular/lib/text.mjs'
import { wallToInstant } from './nicosia.mjs'

export class ParserBreak extends Error {
  constructor(source, why) { super(`${source}: ${why}`); this.name = 'ParserBreak'; this.source = source; this.why = why }
}

// ─── Gazimağusa: iCal from the Events Manager plugin ────────────────────────
const unescIcs = s => String(s ?? '').replace(/\\n/gi, '\n').replace(/\\([,;\\])/g, '$1')

function icsDate(value, params) {
  const v = String(value).trim()
  let m = v.match(/^(\d{4})(\d{2})(\d{2})$/)
  if (m) { const d = validDate(+m[1], +m[2] - 1, +m[3]); return d ? { date: wallToInstant(d), dayOnly: true } : null }
  m = v.match(/^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})(Z?)$/)
  if (!m) return null
  const d = validDate(+m[1], +m[2] - 1, +m[3])
  if (!d) return null
  if (m[7] === 'Z') return { date: new Date(Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4], +m[5], +m[6])), dayOnly: false }
  // TZID Europe/Istanbul or none (floating): the wall clock is what the editor typed in Cyprus, so it is read as
  // Europe/Nicosia (Istanbul's fixed +03:00 would put a winter 20:00 an hour early).
  return { date: wallToInstant(d, +m[4], +m[5], +m[6]), dayOnly: false }
}

export function parseIcs(body) {
  const text = String(body)
  if (!/^\s*BEGIN:VCALENDAR/i.test(text) || !/END:VCALENDAR\s*$/i.test(text.trim())) throw new ParserBreak('gazimagusa', 'not an iCalendar')
  const unfolded = text.replace(/\r?\n[ \t]/g, '')
  const blocks = unfolded.match(/BEGIN:VEVENT[\s\S]*?END:VEVENT/gi) || []
  const events = []
  let malformed = 0
  for (const b of blocks) {
    const props = {}
    for (const line of b.split(/\r?\n/)) {
      const m = line.match(/^([A-Z-]+)((?:;[^:]*)?):(.*)$/)
      if (m && !(m[1] in props)) props[m[1]] = { params: m[2], value: m[3] }
    }
    const start = props.DTSTART && icsDate(props.DTSTART.value, props.DTSTART.params)
    const end = props.DTEND && icsDate(props.DTEND.value, props.DTEND.params)
    const title = oneLine(unescIcs(props.SUMMARY?.value))
    const uid = oneLine(props.UID?.value)
    if (!uid || !title || !start) { malformed++; continue }
    events.push({
      id: uid, title, start: start.date, end: end?.date ?? null, dayOnly: start.dayOnly,
      venue: oneLine(unescIcs(props.LOCATION?.value)) || null,
      url: oneLine(props.URL?.value) || null,
      description: htmlToText(unescIcs(props.DESCRIPTION?.value)),
      categories: oneLine(unescIcs(props.CATEGORIES?.value)).split(',').map(x => x.trim()).filter(Boolean),
    })
  }
  if (blocks.length && malformed === blocks.length) throw new ParserBreak('gazimagusa', 'every VEVENT lacks UID/SUMMARY/DTSTART')
  return { events, malformed }
}

// ─── ARUCAD: The Events Calendar REST (tribe/events/v1) ─────────────────────
const wall = s => {
  const m = String(s ?? '').match(/^(\d{4})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2}):(\d{2})$/)
  if (!m) return null
  const d = validDate(+m[1], +m[2] - 1, +m[3])
  return d ? wallToInstant(d, +m[4], +m[5], +m[6]) : null
}

export function parseTribe(json) {
  if (!json || !Array.isArray(json.events)) throw new ParserBreak('arucad', 'response has no events array')
  const events = []
  let malformed = 0
  for (const e of json.events) {
    const start = wall(e?.start_date), end = wall(e?.end_date)
    if (!e || !e.id || !e.title || !e.url || !start) { malformed++; continue }
    if (e.status && e.status !== 'publish') continue
    const cats = (e.categories || []).map(c => String(c.slug || '').toLowerCase())
    events.push({
      id: String(e.id), title: oneLine(decodeEntities(e.title)), url: String(e.url),
      start, end: end && end > start ? end : null, allDay: e.all_day === true,
      description: htmlToText(e.description || ''), venue: oneLine(decodeEntities(e.venue?.venue || '')) || null,
      cats, lang: cats.includes('events') ? 'en' : cats.includes('etkinlikler') ? 'tr' : null,
      // Used ONLY to pair the TR and EN twins of one event; never stored.
      pairKey: `${e.start_date}|${e.end_date}|${String(e.image?.url || '').split('/').pop()}`,
      costValues: Array.isArray(e.cost_details?.values) ? e.cost_details.values : [],
    })
  }
  if (json.events.length && malformed === json.events.length) throw new ParserBreak('arucad', 'every event lacks id/title/url/start_date')
  return { events, malformed }
}

// ─── CIU: Drupal listing (views-row cards) ──────────────────────────────────
// Per card: the title link, the Drupal event date (<time datetime> = UTC as the CMS stores it, plus the wall-clock the
// editor typed, which is also in the atc_date_start var), and the "Tarih/Saat/Yer/Düzenleyen" block inside the
// add-to-calendar description. The site's zone is Asia/Nicosia (EET +02:00 in winter, EEST +03:00 in summer), the same
// Cyprus time as Europe/Nicosia, so the Drupal UTC value IS the real instant: "10:00" shown on 31 Dec = 08:00Z (checked
// 2026-12-08). The wall clock is read as Europe/Nicosia and cross-checked against the datetime attribute (utcAgrees);
// a card where the two disagree is skipped by the planner, never guessed.
export function parseCiuList(html, base = 'https://ciu.edu.tr') {
  const page = String(html).replace(/<!--[\s\S]*?-->/g, '')
  const rows = page.split(/class="[^"]*\bviews-row\b[^"]*"/).slice(1)
  if (!rows.length) throw new ParserBreak('ciu', 'no views-row cards in the listing')
  const events = []
  let unreadable = 0
  for (const r of rows) {
    const a = r.match(/<a href="([^"]+)"[^>]*hreflang="[a-z-]+"[^>]*>([^<]*)<\/a>/)
    const when = (r.match(/atc_date_start">(\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2})</) || [])[1]
    const desc = (r.match(/atc_description">([\s\S]*?)<\/var>/) || [])[1]
    if (!a || !when) { unreadable++; continue }
    const stamp = (r.match(/<time[^>]*\bdatetime="([^"]+)"/) || [])[1]
    const utc = stamp ? new Date(stamp) : null
    const start0 = wall(when)
    const info = htmlToText(desc || '').replace(/[ \t]+/g, ' ')
    const flat = info.replace(/\s*\n\s*/g, ' ')
    const field = (labels, stops) => {
      const m = flat.match(new RegExp(`(?:${labels})\\s*:\\s*(.*?)(?=\\s+(?:${stops})\\s*:|\\s+Detaylı bilgi|\\s+For more information|$)`, 'i'))
      return m ? oneLine(m[1]) : null
    }
    const STOPS = 'Tarih|Date|Saat|Time|Yer|Venue|Düzenleyen|Organized By|Konuşmacılar|Speakers?|Son Başvuru Tarihi|Detaylı bilgi'
    let url
    try { url = new URL(a[1], base).href } catch { unreadable++; continue }
    events.push({
      id: url.replace(/^https?:\/\/[^/]+\/(?:tr\/)?etkinlikler\//, '').replace(/[?#].*$/, ''),
      title: oneLine(decodeEntities(a[2])), url, start: start0, utcAgrees: !utc || Number.isNaN(utc.getTime()) || !start0 ? true : utc.getTime() === start0.getTime(), dateText: field('Tarih|Date', STOPS),
      venue: field('Yer|Venue', STOPS), organizer: field('Düzenleyen|Organized By', STOPS), speakers: field('Konuşmacılar|Speakers?', STOPS),
    })
  }
  const parsed = events.filter(e => e.start)
  // Every card unreadable, or fewer than half readable: the page layout changed under us.
  if (!parsed.length || parsed.length * 2 < rows.length) throw new ParserBreak('ciu', `${rows.length - parsed.length} of ${rows.length} cards unreadable`)
  return { events: parsed, unreadable: rows.length - parsed.length }
}

// ─── EUL: category feed + page ───────────────────────────────────────────────
export function parseEulFeed(body, base) {
  if (!looksLikeFeed(body)) throw new ParserBreak('eul', 'not an RSS/Atom feed')
  const items = parseFeed(body, base)
  if (!items.length) throw new ParserBreak('eul', 'feed has no items (the category cannot be empty)')
  return items
}

// The post body. Posts here are usually one poster image; the text, when there is any, is what we can read.
export function parseEulPage(html) {
  const m = String(html).match(/<article[\s\S]*?<\/article>/i)
  if (!m) throw new ParserBreak('eul', 'event page has no <article>')
  return htmlToText(m[0].replace(/<h1[\s\S]*?<\/h1>/i, '').replace(/<header[\s\S]*?<\/header>/i, ''))
}

// ─── Girne: WP REST posts ────────────────────────────────────────────────────
export function parseGirneRest(json) {
  if (!Array.isArray(json)) throw new ParserBreak('girne', 'REST response is not an array')
  const posts = []
  let bad = 0
  for (const p of json) {
    const title = oneLine(htmlToText(p?.title?.rendered || ''))
    const body = htmlToText((p?.content?.rendered || '').replace(/<style[\s\S]*?<\/style>/gi, ''))
    const published = p?.date_gmt ? new Date(p.date_gmt + 'Z') : null
    if (!p?.id || !p.link || !title || !published || Number.isNaN(published.getTime())) { bad++; continue }
    posts.push({ id: String(p.id), url: String(p.link), title, body, published })
  }
  if (json.length && bad === json.length) throw new ParserBreak('girne', 'every post lacks id/link/title/date_gmt')
  return { posts, bad }
}
