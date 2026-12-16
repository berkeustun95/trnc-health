// Events round 2 (1A): search folding/aliases/token-AND and the Ücretsiz predicate. Node, no deps.
import assert from 'node:assert/strict'
import { searchEvents, isFreeEvent, eventHaystack } from '../utils/eventSearch.js'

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

// free predicate: only a recorded 0; unknown is never free
assert.equal(isFreeEvent({ price_from: 0 }), true)
assert.equal(isFreeEvent({ price_from: '0' }), true)
assert.equal(isFreeEvent({ price_from: null }), false)
assert.equal(isFreeEvent({}), false)
assert.equal(isFreeEvent({ price_from: 150 }), false)
assert.equal(isFreeEvent({ price_from: null, price_text: 'Ücretsiz' }), false)
console.log('event search: OK')
