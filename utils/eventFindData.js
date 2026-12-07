// Events round 2 reads (event_sources, event_venue_places, preview_official_events). Every one tolerates the object not
// existing yet (migration unapplied) or any error: it returns the empty answer and the screen renders as without it.
import { supabase } from '../lib/supabase'
import { EVENTS_FIND } from '../constants/redesign'
import { EVENTS_FIND_LIVE } from '../constants/flags'
import { maybeListedFilter, isEventOver } from './eventVisibility'
import { withReadableTitle } from './readableTitle'
import { eventVenueKey } from './eventFind'

// Dev bundles and ADA Preview only: once EVENTS_FIND_LIVE is on, official rows are approved and arrive through the normal read.
export const MERGE_PREVIEW_OFFICIAL = EVENTS_FIND && !EVENTS_FIND_LIVE

// Same columns as EventsScreen's list query (EventDetailScreen gets the row it expects).
export const EVENT_FIND_COLS = 'id, title, description, description_i18n, images, start_date, end_date, location, location_url, organizer_name, category, ticket_url, latitude, longitude, price_from, price_text, source'

// { [event_id]: [{ source, url, title_i18n }] } for the loaded events.
export async function fetchEventSources(ids) {
  const out = {}
  if (!ids?.length) return out
  try {
    const { data, error } = await supabase.from('event_sources').select('event_id, source, url, title_i18n').in('event_id', ids)
    if (error) return out
    for (const r of data ?? []) (out[r.event_id] ||= []).push({ source: r.source, url: r.url, title_i18n: r.title_i18n })
  } catch {}
  return out
}

// Official DRAFT rows for ADA Preview (the RPC returns nothing unless the caller is a previewer). Each row carries `sources`.
export async function fetchPreviewOfficial() {
  if (!MERGE_PREVIEW_OFFICIAL) return []
  try {
    const { data, error } = await supabase.rpc('preview_official_events')
    if (error || !Array.isArray(data)) return []
    return data.map(r => ({ ...r, _preview: true }))
  } catch { return [] }
}

// Venue → linked Explore place: { place_id } or null.
export async function fetchVenuePlace(venue) {
  try {
    const { data, error } = await supabase.from('event_venue_places').select('place_id').eq('venue', venue).maybeSingle()
    return error ? null : data
  } catch { return null }
}

// Venues curated for one Explore place.
export async function fetchPlaceVenues(placeId) {
  try {
    const { data, error } = await supabase.from('event_venue_places').select('venue').eq('place_id', placeId)
    return error ? [] : (data ?? []).map(r => r.venue)
  } catch { return [] }
}

// Upcoming approved events at any of the venues (listed window, as the Etkinlikler list).
export async function fetchUpcomingAtVenues(venues) {
  if (!venues?.length) return []
  try {
    const now = new Date()
    const { data, error } = await supabase.from('events').select(EVENT_FIND_COLS)
      .eq('status', 'approved').or(maybeListedFilter(now)).order('start_date', { ascending: true })
    if (error) return []
    return (data ?? []).filter(e => !isEventOver(e, now) && venues.includes(eventVenueKey(e))).map(withReadableTitle)
  } catch { return [] }
}

// The linked Explore place's address and pin, or null (active places only).
export async function fetchPlaceAddress(placeId) {
  try {
    const { data, error } = await supabase.from('places').select('address, latitude, longitude').eq('id', placeId).in('status', ['active', 'staged']).maybeSingle()
    return error ? null : data
  } catch { return null }
}
