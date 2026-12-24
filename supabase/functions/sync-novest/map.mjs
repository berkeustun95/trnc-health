// One feed listing -> one properties row (or a skip). The rules themselves live in ../_shared/novest-feed.mjs.
import {
  SOURCE, decodeEntities, cleanDescription, contactCutReport, assertNoContact,
  num, int, meta, mapPropertyType, extractDeedType, coordsInCyprus,
  INTENT_BY_STATUS, DISTRICT_BY_STATE, FEATURE_TO_COLUMN, placeListing, TYPE_PRIORITY, KONUT,
} from '../_shared/novest-feed.mjs'
import { AREAS_BY_REGION, areaSlug } from '../../../constants/areas.js'

// Identical list, identical order to import-novest-properties.mjs. If you change one,
// change both — the content_hash is computed over exactly these keys, so a divergence
// makes every row look modified on the next run of whichever side changed.
const MUTABLE = [
  'title', 'description', 'intent', 'property_type', 'price', 'currency', 'price_period',
  'bedrooms', 'bathrooms', 'living_rooms', 'area_sqm', 'plot_sqm',
  'district', 'area', 'deed_type', 'amenities', 'furnished', 'gated_community',
  'source_url', 'published_at',
]

const ALLOWED = {
  property_type: ['apartment', 'villa', 'studio', 'house', 'land', 'commercial'],
  intent: ['rent', 'sale', 'short_term'],
  currency: ['GBP', 'TRY', 'EUR', 'USD'],
  price_period: ['monthly', 'nightly', 'weekly', 'yearly', 'total'],
  district: ['nicosia', 'kyrenia', 'famagusta', 'morphou', 'iskele', 'lefke', 'karpaz'],
  deed_type: ['turkish', 'exchange', 'foreign', 'allocation', 'tmd'],
}

async function sha256Hex(s) {
  const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(s))
  return [...new Uint8Array(buf)].map(b => b.toString(16).padStart(2, '0')).join('')
}

function validateRow(r) {
  const bad = []
  for (const [k, vals] of Object.entries(ALLOWED)) {
    if (r[k] != null && !vals.includes(r[k])) bad.push(`${k}=${JSON.stringify(r[k])}`)
  }
  const a = r.amenities
  if (a !== null && (!Array.isArray(a) || a.length < 1 || a.length > 60)) {
    bad.push(`amenities cardinality ${a?.length} (use null, never [])`)
  }
  if (!(r.price > 0)) bad.push(`price=${r.price}`)
  if (!r.title) bad.push('title empty')
  return bad
}

export async function mapListings(feed, { T, S, ST, CI, F }, say) {
  const rows = []
  const skipped = []
  const flagged = []   // ids + kind only: a cut that removed more than a short contact block
  const unknown = new Set()
  const unplaced = new Set()   // has a city term we could not turn into an area
  const oddType = new Set()    // has a type slug we do not know, whatever it mapped to
  const carried = new Set(feed.flatMap(p => (p.property_feature || []).map(i => F.get(i)?.slug)))
  const goneFlags = Object.entries(FEATURE_TO_COLUMN).filter(([slug]) => !carried.has(slug)).map(([, column]) => column)

  for (const p of feed) {
    const typeSlugs = (p.property_type || []).map(i => T.get(i)?.slug).filter(Boolean)
    const property_type = mapPropertyType(typeSlugs)
    const statusSlug = (p.property_status || []).map(i => S.get(i)?.slug).filter(Boolean)[0]
    const intent = INTENT_BY_STATUS[statusSlug]
    const stateSlug = (p.property_state || []).map(i => ST.get(i)?.slug).filter(Boolean)[0]
    // Only the 'konut' fallback answered, and it sits beside a type slug we do not know.
    const konutGuess = typeSlugs.some(s => s !== KONUT) && !TYPE_PRIORITY.some(([, slugs]) => typeSlugs.some(s => slugs.includes(s)))
    // Tagged, but with a term we do not know: the caller must not touch or delist what it already stores.
    if (konutGuess || (p.property_type?.length && !property_type) || (p.property_status?.length && !intent) ||
        (p.property_state?.length && !DISTRICT_BY_STATE[stateSlug])) {
      unknown.add(`${SOURCE}-${p.id}`)
    }

    if (!property_type) { skipped.push(`${p.id}: no property_type`); continue }

    if (!intent) { skipped.push(`${p.id}: no property_status`); continue }

    const price = num(meta(p, 'fave_property_price'))
    if (price === null || price <= 0) { skipped.push(`${p.id}: price ${JSON.stringify(meta(p, 'fave_property_price'))}`); continue }

    const citySlug = (p.property_city || []).map(i => CI.get(i)?.slug).filter(Boolean)[0]
    // Same function as the local importer: Karpaz villages filed under İskele move to karpaz.
    const { district, area } = placeListing(stateSlug, citySlug, AREAS_BY_REGION, areaSlug)

    const featureSlugs = (p.property_feature || []).map(i => F.get(i)?.slug).filter(Boolean)
    const amenityNames = (p.property_feature || [])
      .map(i => F.get(i))
      .filter(f => f && !FEATURE_TO_COLUMN[f.slug])
      .map(f => decodeEntities(f.name))

    const title = decodeEntities(p.title.rendered).trim()
    const description = cleanDescription(p.content.rendered) || null
    const cutFlag = contactCutReport(p.content.rendered).flagged
    if (cutFlag) flagged.push(`${p.id}: ${cutFlag}`)

    // Throws -> the listing is skipped, never stored. A missing listing is a smaller
    // failure than a partner's private mobile number published inside it.
    try { assertNoContact(String(p.id), title, description) }
    catch (e) { skipped.push(`${p.id}: ${e.message}`); continue }

    if (coordsInCyprus(num(meta(p, 'houzez_geolocation_lat')), num(meta(p, 'houzez_geolocation_long')))) {
      say(`⚠ ${p.id} now carries coordinates inside the Cyprus box — NOT imported`)
    }

    /** @type {Record<string, any>} */
    const row = {
      external_id: `${SOURCE}-${p.id}`,
      title, description, intent, property_type, price,
      currency: 'GBP',
      price_period: intent === 'rent' ? 'monthly' : 'total',
      bedrooms:     int(meta(p, 'fave_property_bedrooms')),
      bathrooms:    int(meta(p, 'fave_property_bathrooms')),
      living_rooms: int(meta(p, 'fave_property_rooms')),
      area_sqm:     num(meta(p, 'fave_property_size')),
      plot_sqm:     num(meta(p, 'fave_property_land')),
      district, area,
      deed_type: extractDeedType(p.content.rendered),
      // null, never [] — properties_amenities_shape_check rejects an empty array.
      amenities: amenityNames.length ? amenityNames : null,
      furnished:       featureSlugs.includes('esyali') || null,
      gated_community: featureSlugs.includes('siteicerisinde') || null,
      source_url: p.link,
      published_at: p.date_gmt ? `${p.date_gmt}Z` : null,
    }

    const bad = validateRow(row)
    if (bad.length) { skipped.push(`${p.id}: ${bad.join('; ')}`); continue }

    row.content_hash = await sha256Hex(JSON.stringify(MUTABLE.map(k => row[k] ?? null)))
    rows.push(row)
    if (p.property_city?.length && !area) unplaced.add(row.external_id)
    if (typeSlugs.some(s => s !== KONUT && !TYPE_PRIORITY.some(([, slugs]) => slugs.includes(s)))) oddType.add(row.external_id)
  }

  return { rows, skipped, flagged, unknown, unplaced, oddType, goneFlags }
}
