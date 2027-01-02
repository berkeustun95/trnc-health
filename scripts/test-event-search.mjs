// Events round 2 (1A): search folding/aliases/token-AND and the Ücretsiz predicate. Node, no deps.
import assert from 'node:assert/strict'
import { searchEvents, isFreeEvent, eventHaystack, foldEventText, hasSearch } from '../utils/eventSearch.js'
import { eventInDate } from '../utils/eventVisibility.js'

const ev = (o) => ({ id: o.title, category: 'music', ...o })
const kosk = ev({ title: 'Jazz Gecesi', organizer_name: 'Pera Köşk', location: 'Pera Köşk, Girne' })
const salamis = ev({ title: 'Tiyatro', organizer_name: 'Salamis Antik Tiyatro', location: 'Salamis Antik Tiyatro, Gazimağusa', category: 'arts',
  description_i18n: { tr: 'Açık hava gösterisi', en: 'Open air show' } })
const all = [kosk, salamis]
const region = e => (e === kosk ? 'kyrenia' : 'famagusta')
const find = q => searchEvents(all, q, region, 'Turkish').map(e => e.title)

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

// free predicate: only a recorded 0; unknown is never free
assert.equal(isFreeEvent({ price_from: 0 }), true)
assert.equal(isFreeEvent({ price_from: '0' }), true)
assert.equal(isFreeEvent({ price_from: null }), false)
assert.equal(isFreeEvent({}), false)
assert.equal(isFreeEvent({ price_from: 150 }), false)
assert.equal(isFreeEvent({ price_from: null, price_text: 'Ücretsiz' }), false)
assert.equal(isFreeEvent({ price_from: 0, price_text: '150 TL' }), false)       // a written price: not free
assert.equal(isFreeEvent({ price_from: 0, price_text: '   ' }), true)           // blank text is no text
assert.equal(isFreeEvent({ price_from: 0, price_text: null }), true)
assert.equal(isFreeEvent({ price_from: '' }), false)
assert.equal(isFreeEvent({ price_from: false }), false)
assert.equal(isFreeEvent({ price_from: undefined }), false)
assert.equal(isFreeEvent({ price_from: ' ' }), false)
assert.equal(isFreeEvent({ price_from: '0.00' }), true)
assert.equal(isFreeEvent({ price_from: 0.0 }), true)
assert.equal(isFreeEvent({ price_from: 'abc' }), false)
assert.equal(isFreeEvent(null), false)

// translated description: the reader's own language only (Turkish reads tr, everything else en)
const tr = ev({ title: 'Gece', description: 'Plain text', description_i18n: { tr: 'Sahilde canlı müzik', en: 'Live music on the beach' } })
const bare = ev({ title: 'Bare', description: 'Only stored text' })              // no translations (key absent)
const nul = ev({ title: 'Nul', description: 'Null case', description_i18n: null })
const set = [tr, bare, nul]
const f = (q, lang) => searchEvents(set, q, () => null, lang).map(e => e.title)
assert.deepEqual(f('sahilde', 'Turkish'), ['Gece'])        // hit only in the translated text
assert.deepEqual(f('beach', 'English'), ['Gece'])
assert.deepEqual(f('beach', 'German'), ['Gece'])           // other languages read en
assert.deepEqual(f('beach', 'Turkish'), [])                // en text is not searched for a Turkish reader
assert.deepEqual(f('sahilde', 'English'), [])              // tr text is not searched for an English reader
assert.deepEqual(f('stored', 'Turkish'), ['Bare'])         // the shown description always counts
assert.deepEqual(f('null case', 'English'), ['Nul'])       // description_i18n null: no crash, description still found
assert.deepEqual(f('sahilde', null), [])                   // no language given: nothing translated is searched
assert.deepEqual(f('beach plain', 'English'), ['Gece'])    // token-AND across description and translation

// Ücretsiz with a free event: shown, counted, combined with a date and a search (the screen's order: search, date, then free)
const freeEv = ev({ title: 'Free Jazz', price_from: 0, start_date: '2026-12-19T17:00:00Z', end_date: '2026-12-19T20:00:00Z' })
const paid = ev({ title: 'Paid Jazz', price_from: 150, start_date: '2026-12-19T17:00:00Z', end_date: '2026-12-19T20:00:00Z' })
const unknown = ev({ title: 'Unknown Jazz', price_from: null, start_date: '2026-12-19T17:00:00Z', end_date: '2026-12-19T20:00:00Z' })
const later = ev({ title: 'Free Later', price_from: 0, start_date: '2027-02-10T17:00:00Z', end_date: '2027-02-10T20:00:00Z' })
const feed = [freeEv, paid, unknown, later]
const now = new Date('2026-12-18T10:00:00Z')
const view = (query, dateKey) => searchEvents(feed, query, () => null, 'English').filter(e => eventInDate(e, dateKey, null, now))
const sat = view('', 'weekend')
assert.deepEqual(sat.map(e => e.title), ['Free Jazz', 'Paid Jazz', 'Unknown Jazz'])
assert.equal(sat.some(isFreeEvent), true)                                    // the pill shows
assert.deepEqual(sat.filter(isFreeEvent).map(e => e.title), ['Free Jazz'])   // only the recorded 0 is free
assert.equal(sat.filter(isFreeEvent).length, 1)                              // the count beside it
assert.deepEqual(view('jazz', 'weekend').filter(isFreeEvent).map(e => e.title), ['Free Jazz'])   // + search
assert.deepEqual(view('later', 'weekend').filter(isFreeEvent), [])           // search hits a free event outside the date: gone
assert.equal(view('', 'weekend').filter(e => e.title === 'Free Later').length, 0)                // date narrows
assert.deepEqual(view('free', 'month').filter(isFreeEvent).map(e => e.title), ['Free Jazz'])      // Dec month: Feb event out
assert.equal(feed.filter(e => e.price_from == null).some(isFreeEvent), false)                    // real data today: no price, pill hidden

// punctuation and letter variants (the event search's own fold; utils/searchFold.js is untouched)
const og = ev({ title: "Oğuzhan'la Şaşaalı Geceler", organizer_name: 'Club', location: 'Club, Girne' })
const pn = [og]
const g = q => searchEvents(pn, q, () => 'kyrenia', 'Turkish').length
assert.equal(g('oğuzhan’la'), 1)                  // curly apostrophe in the query, straight in the text
assert.equal(g("oğuzhan'la"), 1)
assert.equal(g('oguzhanla'), 1)                    // no apostrophe at all
assert.equal(g('geceler, girne'), 1)
assert.equal(g('geceler - girne'), 1)
assert.equal(g('geceler/girne'), 1)
assert.equal(g('geceler zzz'), 0)                  // positive control: a missing word still fails
assert.equal(foldEventText('Oğuzhan’la, Geceler - Girne!'), 'oguzhanla geceler girne')
assert.equal(searchEvents(pn, ' - , ! ', () => null, 'Turkish').length, 1)   // only punctuation = no search = everything
assert.equal(hasSearch(' - , ! '), false)
assert.equal(hasSearch('a'), true)
assert.equal(hasSearch("'"), false)
// Arabic ة/ه, ى/ي and Persian ک/ك, ی/ي are the same letters
const ar = ev({ title: 'مدينة الفعاليه', organizer_name: 'x', location: 'مصطفى' })
assert.equal(searchEvents([ar], 'الفعالية', () => null, 'Arabic').length, 1)     // ة in the query, ه in the text
assert.equal(searchEvents([ar], 'مصطفي', () => null, 'Arabic').length, 1)        // ي in the query, ى in the text
const fa = ev({ title: 'كنسرت ياس', organizer_name: 'x', location: 'y' })
assert.equal(searchEvents([fa], 'کنسرت یاس', () => null, 'Persian').length, 1)  // Persian ک ی against Arabic ك ي
assert.equal(searchEvents([fa], 'كنسرت', () => null, 'Persian').length, 1)
assert.equal(searchEvents([fa], 'قنسرت', () => null, 'Persian').length, 0)      // positive control
// a one-letter word in a query of several words must be a whole word ("R&B" -> r b)
const rnb = ev({ title: 'Hip Hop R&B Night', organizer_name: 'Club', location: 'Club, Girne' })
const other = ev({ title: 'Brass Band Concert', organizer_name: 'Hall', location: 'Hall, Girne' })   // has the letters r and b inside words
const three = [rnb, other]
const q = x => searchEvents(three, x, () => null, 'English').map(e => e.title)
assert.deepEqual(q('r&b'), ['Hip Hop R&B Night'])
assert.deepEqual(q('hip r&b'), ['Hip Hop R&B Night'])
assert.deepEqual(q('r b'), ['Hip Hop R&B Night'])      // the one-letter words match whole words only
assert.deepEqual(q('r'), ['Hip Hop R&B Night', 'Brass Band Concert'])   // a single typed letter still searches as you type
assert.deepEqual(q('bra'), ['Brass Band Concert'])
assert.deepEqual(q('girne r'), ['Hip Hop R&B Night'])                  // the last one-letter word is still being typed: a word start
// typing "jazz gecesi" letter by letter must never flash an empty result
const jg = [ev({ title: 'Jazz Gecesi', organizer_name: 'Pera', location: 'Pera, Girne' })]
for (const typed of ['j', 'ja', 'jazz', 'jazz ', 'jazz g', 'jazz ge', 'jazz gecesi']) assert.equal(searchEvents(jg, typed, () => null, 'Turkish').length, 1, typed)
assert.equal(searchEvents(jg, 'jazz z', () => null, 'Turkish').length, 0)       // positive control: no word starts with z
assert.equal(searchEvents(jg, 'g jazz', () => null, 'Turkish').length, 0)       // an EARLIER one-letter word stays whole-word (no word "g")
console.log('event search: OK')
