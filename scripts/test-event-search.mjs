// Events round 2: search folding/aliases/token-AND, the Ücretsiz predicate, venue key, official text. Node, no deps.
import assert from 'node:assert/strict'
import { searchEvents, isFreeEvent, eventHaystack } from '../utils/eventSearch.js'
import { isDateOnlyOfficial } from '../utils/eventVisibility.js'
import { eventVenueKey, officialText, sourceDisplayName, sourceUrl } from '../utils/eventFind.js'

const ev = (o) => ({ id: o.title, category: 'music', ...o })
const kosk = ev({ title: 'Jazz Gecesi', organizer_name: 'Pera Köşk', location: 'Pera Köşk, Girne' })
const salamis = ev({ title: 'Tiyatro', organizer_name: 'Salamis Antik Tiyatro', location: 'Salamis Antik Tiyatro, Gazimağusa', category: 'arts',
  description_i18n: { tr: 'Açık hava gösterisi', en: 'Open air show' } })
const all = [kosk, salamis]
const region = e => (e === kosk ? 'kyrenia' : 'famagusta')
const find = q => searchEvents(all, q, region).map(e => e.title)

// folding: diacritics, ı/İ, case
assert.deepEqual(find('kosk'), ['Jazz Gecesi'])
assert.deepEqual(find('KÖŞK'), ['Jazz Gecesi'])
assert.deepEqual(find('acik hava'), ['Tiyatro'])
assert.deepEqual(find('AÇIK'), ['Tiyatro'])
// town aliases and labels in other languages, via the region slug
assert.deepEqual(find('kyrenia'), ['Jazz Gecesi'])
assert.deepEqual(find('keryneia'), ['Jazz Gecesi'])
assert.deepEqual(find('famagusta'), ['Tiyatro'])
assert.deepEqual(find('ammochostos'), ['Tiyatro'])
assert.deepEqual(find('كيرينيا'), ['Jazz Gecesi'])
// category in another language
assert.deepEqual(find('musique'), ['Jazz Gecesi'])
// token-AND
assert.deepEqual(find('jazz girne'), ['Jazz Gecesi'])
assert.deepEqual(find('jazz famagusta'), [])
// empty query = everything; no match = nothing (positive control above)
assert.equal(searchEvents(all, '   ', region).length, 2)
assert.deepEqual(find('zzzz'), [])
// region absent -> no alias match
assert.deepEqual(searchEvents(all, 'kyrenia', () => null).map(e => e.title), [])
assert.ok(eventHaystack(kosk, 'kyrenia').includes('girne'))

// free predicate: only a recorded 0
assert.equal(isFreeEvent({ price_from: 0 }), true)
assert.equal(isFreeEvent({ price_from: '0' }), true)
assert.equal(isFreeEvent({ price_from: null }), false)
assert.equal(isFreeEvent({}), false)
assert.equal(isFreeEvent({ price_from: 150 }), false)
assert.equal(isFreeEvent({ price_from: null, price_text: 'Ücretsiz' }), false)

// venue key
assert.equal(eventVenueKey({ source: 'gisekibris', organizer_name: 'Chamada Club', location: 'Chamada Club, Girne' }), 'Chamada Club')
assert.equal(eventVenueKey({ source: 'manual', organizer_name: 'Promoter', location: 'Kaya Palazzo, Girne' }), 'Kaya Palazzo')
assert.equal(eventVenueKey({ source: 'manual', location: 'Hall, Annex, Lefkoşa' }), 'Hall, Annex')
assert.equal(eventVenueKey({ location: 'Just a hall' }), 'Just a hall')

// official text: tr / en / fallback
const offRow = { source: 'official', title: 'Stored', description: 'D', description_i18n: { tr: 'tr-d', en: 'en-d' } }
const srcs = [{ title_i18n: { tr: 'tr-t', en: 'en-t' } }]
assert.deepEqual(officialText(off, 'Turkish', srcs), { title: 'tr-t', description: 'tr-d' })
assert.deepEqual(officialText(off, 'German', srcs), { title: 'en-t', description: 'en-d' })
assert.deepEqual(officialText(off, 'German', []), { title: 'Stored', description: 'en-d' })
assert.deepEqual(officialText({ source: 'gisekibris', title: 'G', description: 'x' }, 'Turkish', srcs), { title: 'G', description: 'x' })
assert.equal(sourceDisplayName('eul', 'Turkish'), 'Lefke Avrupa Üniversitesi')
assert.equal(sourceDisplayName('eul', 'French'), 'European University of Lefke')
assert.equal(sourceDisplayName('nope', 'Turkish'), null)
assert.equal(sourceUrl({ url: 'http://x' }), null)
assert.equal(sourceUrl({ url: 'https://x.y' }), 'https://x.y')

// date-only official rows (00:00 Cyprus, no end) show no time; Gişe/manual rows and real times keep theirs
const offRow = o => ({ source: 'official', ...o })
assert.equal(isDateOnlyOfficial(offRow({ start_date: '2026-12-20T00:00:00+02:00' })), true)
assert.equal(isDateOnlyOfficial(offRow({ start_date: '2026-07-20T00:00:00+03:00' })), true)
assert.equal(isDateOnlyOfficial(offRow({ start_date: '2026-07-19T21:00:00Z' })), true)
assert.equal(isDateOnlyOfficial(offRow({ start_date: '2026-07-20T00:00:00Z' })), false) // 03:00 Cyprus
assert.equal(isDateOnlyOfficial(offRow({ start_date: '2026-12-20T00:30:00+02:00' })), false)
assert.equal(isDateOnlyOfficial(offRow({ start_date: '2026-12-20T00:00:00+02:00', end_date: '2026-12-20T02:00:00+02:00' })), false)
assert.equal(isDateOnlyOfficial({ source: 'gisekibris', start_date: '2026-12-20T00:00:00+02:00' }), false)
assert.equal(isDateOnlyOfficial({ start_date: '2026-12-20T00:00:00+02:00' }), false)
assert.equal(isDateOnlyOfficial(null), false)
console.log('event search: OK')
