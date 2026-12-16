// Etkinlikler search + the Ücretsiz predicate (events round 2). Pure and import-light, so scripts/test-event-search.mjs
// can drive it in Node: the caller passes the district slug (eventRegion needs Metro-only imports).
import { searchFold } from './searchFold.js'
import { t, LANGUAGES } from '../constants/i18n.js'
import { REGION_LABEL_KEY } from '../constants/regions.js'

// Free = a recorded price of exactly 0. price_text is never parsed and an empty price is unknown, not free.
export const isFreeEvent = e => e?.price_from != null && Number(e.price_from) === 0

// Names people type for each district beyond its label (the regionFromText TOWN keys).
const TOWN_ALIASES = {
  nicosia: ['Lefkoşa', 'Nicosia', 'Lefkosia'],
  kyrenia: ['Girne', 'Kyrenia', 'Keryneia'],
  famagusta: ['Gazimağusa', 'Mağusa', 'Famagusta', 'Ammochostos'],
  morphou: ['Güzelyurt', 'Morphou', 'Morfou'],
  iskele: ['İskele', 'Trikomo'],
  lefke: ['Lefke', 'Lefka'],
  karpaz: ['Karpaz', 'Rizokarpaso'],
}

const CATEGORY_KEY = {
  music: 'catMusic', nightlife: 'catNightlife', sports: 'catSports', arts: 'catArts', family: 'catFamily', other: 'catOther',
  concert: 'catMusic', festival: 'catMusic',
}

const inAllLanguages = key => LANGUAGES.map(l => t(key, l.key))

// One folded haystack per event: what the card shows, the description, the translated description in the reader's own
// language (Turkish reads tr, everything else en: description_i18n only has those two; the detail screen does not show it
// yet, so a hit on the other language would find text the reader never sees), and the category and district named in
// every language, so "kyrenia" and "Girne" and "كيرينيا" all find the same night.
export function eventHaystack(e, region, lang) {
  const parts = [e.title, e.organizer_name, e.location, e.description, e.description_i18n?.[lang === 'Turkish' ? 'tr' : 'en']]
  parts.push(...inAllLanguages(CATEGORY_KEY[e.category] || 'catOther'))
  if (region) {
    if (REGION_LABEL_KEY[region]) parts.push(...inAllLanguages(REGION_LABEL_KEY[region]))
    parts.push(...(TOWN_ALIASES[region] || []))
  }
  return searchFold(parts.filter(Boolean).join(' '))
}

// Every word of the query must appear (token-AND, like the server search). Empty query = everything.
export function searchEvents(events, query, regionOf = () => null, lang = null) {
  const tokens = searchFold(query).split(' ').filter(Boolean)
  if (!tokens.length) return events
  return events.filter(e => {
    const hay = eventHaystack(e, regionOf(e), lang)
    return tokens.every(tok => hay.includes(tok))
  })
}
