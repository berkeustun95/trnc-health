// ADA Preview only: one fake live event for the Şimdi tap test (Berke, 18 Dec 2026), so an iPhone can be tested at any
// time of day. In memory only: never written to or read from the database, and gone when the app is closed (module
// state, no AsyncStorage). The store app "ADA" never gets it: SAMPLE_ENABLED is IS_PREVIEW_BUILD, false there
// (Constants.expoConfig.extra.appVariant is set only by eas.json's preview profile), and every entry point checks it.
import { useSyncExternalStore } from 'react'
import { IS_PREVIEW_BUILD } from '../constants/redesign'

export const SAMPLE_ENABLED = IS_PREVIEW_BUILD
export const SAMPLE_ID = 'sample-live-event'
export const SAMPLE_TITLE = 'ÖRNEK ETKİNLİK – test'
const LEFKOSA = { minLat: 35.14, maxLat: 35.23, minLng: 33.29, maxLng: 33.43 }
const FALLBACK = { lat: 35.1759, lng: 33.3618 }   // Sarayönü, if no partner logo is in Lefkoşa
const NORTH = 0.00025                              // ~28 m: beside the logo, close enough to meet it on screen

let startedAt = null
const subs = new Set()
const emit = () => subs.forEach(f => f())

export function setSampleLive(on) {
  if (!SAMPLE_ENABLED) return
  startedAt = on ? Date.now() : null
  emit()
}
export const sampleLiveOn = () => SAMPLE_ENABLED && startedAt != null
const subscribe = f => { subs.add(f); return () => subs.delete(f) }
export const useSampleLive = () => useSyncExternalStore(subscribe, sampleLiveOn)

// Started 15 minutes before the switch was turned on, ends 2 hours after: live for the whole test.
export function sampleLiveRow(partners = [], at = startedAt) {
  const p = partners.find(x => x.lat >= LEFKOSA.minLat && x.lat <= LEFKOSA.maxLat && x.lng >= LEFKOSA.minLng && x.lng <= LEFKOSA.maxLng)
  const lat = (p ? p.lat : FALLBACK.lat) + NORTH, lng = p ? p.lng : FALLBACK.lng
  return {
    id: SAMPLE_ID, sample: true, title: SAMPLE_TITLE, description: null, images: [],
    start_date: new Date(at - 15 * 60 * 1000).toISOString(), end_date: new Date(at + 2 * 3600 * 1000).toISOString(),
    location: 'Örnek mekân (test), Lefkoşa', location_url: null, organizer_name: null, category: 'music', ticket_url: null,
    latitude: lat, longitude: lng, price_from: null, price_text: null, source: 'sample', last_seen_at: null, is_nightlife: false,
  }
}
export const withSample = (rows, on, partners) => (SAMPLE_ENABLED && on && startedAt != null ? [...rows, sampleLiveRow(partners)] : rows)
