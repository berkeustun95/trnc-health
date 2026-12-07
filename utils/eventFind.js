// Events round 2 helpers (venue key, official sources). Pure.

// Venue key = organizer_name for Gişe Kıbrıs rows (the venue, byte-exact), else the part of location before the last ", ".
// Same rule as the importer scripts and event_venue_places.venue.
export function eventVenueKey(e) {
  if (!e) return ''
  if (e.source === 'gisekibris') return e.organizer_name || ''
  const loc = e.location || ''
  const i = loc.lastIndexOf(', ')
  return i === -1 ? loc : loc.slice(0, i)
}

// Institution display names: Turkish UI gets the Turkish name, every other language the English one.
const SOURCE_NAMES = {
  gazimagusa: { tr: 'Gazimağusa Belediyesi', en: 'Famagusta Municipality' },
  girne: { tr: 'Girne Belediyesi', en: 'Kyrenia Municipality' },
  arucad: { tr: 'ARUCAD', en: 'ARUCAD' },
  eul: { tr: 'Lefke Avrupa Üniversitesi', en: 'European University of Lefke' },
  ciu: { tr: 'Uluslararası Kıbrıs Üniversitesi', en: 'Cyprus International University' },
}
export const sourceDisplayName = (source, lang) => {
  const n = SOURCE_NAMES[source]
  return n ? (lang === 'Turkish' ? n.tr : n.en) : null
}

// Only https links are offered as a source link.
export const sourceUrl = s => (typeof s?.url === 'string' && s.url.startsWith('https://') ? s.url : null)

// Official rows: the title in each language lives on the event's source row (events has no title_i18n column), the
// description on events.description_i18n. Turkish reads tr, everything else en, then the stored text.
export function officialText(e, lang, sources) {
  if (e?.source !== 'official') return { title: e?.title, description: e?.description }
  const k = lang === 'Turkish' ? 'tr' : 'en'
  const pick = o => o?.[k] || o?.en || o?.tr
  const own = (sources || []).find(x => x.title_i18n)
  return { title: pick(own?.title_i18n) || e.title, description: pick(e.description_i18n) || e.description }
}
