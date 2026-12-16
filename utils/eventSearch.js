// Etkinlikler search + the Ücretsiz predicate (events round 2). Pure and import-light, so scripts/test-event-search.mjs
// can drive it in Node: the caller passes the district slug (eventRegion needs Metro-only imports).
import { searchFold } from './searchFold.js'
import { t, LANGUAGES } from '../constants/i18n.js'
import { REGION_LABEL_KEY } from '../constants/regions.js'

// Free = a recorded price of exactly 0. price_text is never parsed and an empty price is unknown, not free.
// '', false, null and undefined are not free, and a written price_text means a price exists to read.
export const isFreeEvent = e => {
  if (!e || (e.price_text != null && String(e.price_text).trim() !== '')) return false
  const p = e.price_from
  if (typeof p === 'number') return p === 0
  return typeof p === 'string' && p.trim() !== '' && Number(p) === 0
}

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

// The event search's own fold (utils/searchFold.js stays as it is): apostrophes vanish and other punctuation becomes a space, so
// "oğuzhan’la", "geceler, girne" and "geceler - girne" all match; Arabic ة/ه and ى/ي and Persian ک/ك and ی/ي read as the same letters.
const APOSTROPHES = /['\u2018\u2019\u201B\u02BC\u02B9\u0060\u00B4]/g
const SAME_LETTER = { 'ة': 'ه', 'ى': 'ي', 'ک': 'ك', 'ی': 'ي' }
export function foldEventText(input) {
  const base = searchFold(String(input ?? '').replace(APOSTROPHES, ''))
  return base.replace(/[ةىکی]/g, c => SAME_LETTER[c]).replace(/[^\p{L}\p{N}\p{M}\s]/gu, ' ').replace(/\s+/g, ' ').trim()
}

// A query of only punctuation is no search.
export const hasSearch = query => foldEventText(query) !== ''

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
  return foldEventText(parts.filter(Boolean).join(' '))
}

// The folded texts are the slow part: build them once per (events, language) and search the index on every keystroke.
export const indexEvents = (events, regionOf = () => null, lang = null) => events.map(e => ({ e, hay: eventHaystack(e, regionOf(e), lang) }))

// Every word of the query must appear (token-AND, like the server search). Empty query = everything.
export function searchIndex(index, query) {
  const tokens = foldEventText(query).split(' ').filter(Boolean)
  if (!tokens.length) return index.map(x => x.e)
  // In a query of several words a one-letter word ("R&B" -> r b) must be a whole word of the event, or it would match nearly
  // everything. The LAST word is still being typed ("jazz g" on the way to "jazz gecesi"): a one-letter last word matches the
  // start of a word. A single typed letter searches as you type.
  const last = tokens.length - 1
  const found = (hay, tok, i) => {
    if (tok.length !== 1 || tokens.length === 1) return hay.includes(tok)
    return i === last ? ` ${hay}`.includes(` ${tok}`) : ` ${hay} `.includes(` ${tok} `)
  }
  return index.filter(x => tokens.every((tok, i) => found(x.hay, tok, i))).map(x => x.e)
}

export const searchEvents = (events, query, regionOf = () => null, lang = null) => searchIndex(indexEvents(events, regionOf, lang), query)
