// utils/partnerClearance.js: nothing a free pin or cluster draws may overlap a partner logo.
import assert from 'node:assert/strict'
import { clearOfPartners, toScreen, markerBox, eventClusterSize, liveLabelScale } from '../utils/partnerClearance.js'

const W = 400, H = 800
// ~0.004° lat across 800 dp → 1 dp ≈ 0.000005°, a close old-city zoom.
const region = { latitude: 35.175, longitude: 33.362, latitudeDelta: 0.004, longitudeDelta: 0.002 }
const dLat = dp => (dp / H) * region.latitudeDelta
const dLng = dp => (dp / W) * region.longitudeDelta
const partner = { lat: 35.175, lng: 33.362 }
const pinAt = (dx, dy, extra = {}) => ({ type: 'Feature', properties: { pin: { kind: 'place', ...extra } },
  geometry: { coordinates: [partner.lng + dLng(dx), partner.lat - dLat(dy)] } })
const clusterAt = (dx, dy, n = 10) => ({ type: 'Feature', properties: { cluster: true, cluster_id: 1, point_count: n },
  geometry: { coordinates: [partner.lng + dLng(dx), partner.lat - dLat(dy)] } })

// A default pin standing just SOUTH of the partner (its body reaches up over the logo): hidden.
let out = clearOfPartners([pinAt(0, 30)], [partner], region, W, H)
assert.equal(out.length, 0, 'pin whose body covers the logo is hidden')
// Far away: kept.
out = clearOfPartners([pinAt(120, 120)], [partner], region, W, H)
assert.equal(out.length, 1, 'far pin kept')
// Directly north of the logo, standing above it: its box ends at its point, above the logo → kept.
out = clearOfPartners([pinAt(0, -40)], [partner], region, W, H)
assert.equal(out.length, 1, 'pin above the logo, not overlapping, kept')
// Icon disc overlapping: hidden.
out = clearOfPartners([pinAt(10, 10, { iconPin: true })], [partner], region, W, H)
assert.equal(out.length, 0, 'icon disc overlapping hidden')

// A cluster on top of the partner: moved below, and the moved box no longer overlaps.
out = clearOfPartners([clusterAt(5, 10)], [partner], region, W, H)
assert.equal(out.length, 1, 'cluster kept (moved)')
assert.ok(out[0].drawAt, 'cluster has drawAt')
const p = toScreen(partner.lng, partner.lat, region, W, H)
const m = toScreen(out[0].drawAt.longitude, out[0].drawAt.latitude, region, W, H)
const b = markerBox(out[0])
assert.ok(m.y + b.t >= p.y + 26, `moved cluster top ${m.y + b.t} clears logo bottom ${p.y + 26}`)

// ─── Event overlay (EVENTS_SOCIAL): venue pins and event clusters ──────────────────────────
const venueAt = (dx, dy, n = 1) => ({ type: 'Feature', properties: { venue: { events: Array.from({ length: n }, (_, i) => ({ id: i })) } },
  geometry: { coordinates: [partner.lng + dLng(dx), partner.lat - dLat(dy)] } })
const eventClusterAt = (dx, dy, n = 10) => ({ type: 'Feature', properties: { cluster: true, eventCluster: true, cluster_id: 7, point_count: n },
  geometry: { coordinates: [partner.lng + dLng(dx), partner.lat - dLat(dy)] } })

assert.deepEqual(markerBox(venueAt(0, 0)), { l: -18, r: 18, t: -18, b: 18 }, 'single venue: 36 dp square (32 disc + padding)')
assert.deepEqual(markerBox(venueAt(0, 0, 3)), { l: -22, r: 22, t: -18, b: 18 }, 'multi venue: + the 8 dp the badge sticks out')
assert.deepEqual(markerBox(venueAt(0, 0, 12)), { l: -24, r: 24, t: -18, b: 18 }, 'venue with a 2-digit badge')
assert.equal(eventClusterSize(5), 40); assert.equal(eventClusterSize(50), 48); assert.equal(eventClusterSize(500), 56)
assert.deepEqual(markerBox(eventClusterAt(0, 0, 5)), { l: -20, r: 20, t: -20, b: 20 }, 'event cluster box from its own size, not the place cluster')
assert.notDeepEqual(markerBox(eventClusterAt(0, 0, 5)), markerBox(clusterAt(0, 0, 5)), 'event cluster differs from a place cluster')

// A venue pin on a partner logo: hidden. Beside it, clear: kept. Just outside the 26 + 4 gap: kept.
out = clearOfPartners([venueAt(10, 10)], [partner], region, W, H)
assert.equal(out.length, 0, 'venue pin over a partner hidden')
out = clearOfPartners([venueAt(60, 0)], [partner], region, W, H)
assert.equal(out.length, 1, 'venue pin well clear kept')
out = clearOfPartners([venueAt(26 + 4 + 18 + 0.5, 0)], [partner], region, W, H)
assert.equal(out.length, 1, 'venue pin just outside the gap kept')
out = clearOfPartners([venueAt(26 + 4 + 18 - 0.5, 0)], [partner], region, W, H)
assert.equal(out.length, 0, 'venue pin just inside the gap hidden')
// A multi-event venue's box is 22 dp each side (single: 18), so it is hidden from 4 dp further away.
out = clearOfPartners([venueAt(-(26 + 4 + 22 + 0.5), 0, 3)], [partner], region, W, H)
assert.equal(out.length, 1, 'badge venue left of the logo: box is 22 wide each side, clear just outside it')
out = clearOfPartners([venueAt(-(26 + 4 + 22 - 0.5), 0, 3)], [partner], region, W, H)
assert.equal(out.length, 0, 'badge venue 1 dp closer: hit')

// An event cluster on a partner: moved below with the EVENT size, not hidden; the moved box clears the logo.
out = clearOfPartners([eventClusterAt(5, 10, 50)], [partner], region, W, H)
assert.equal(out.length, 1, 'event cluster kept (moved)')
assert.ok(out[0].drawAt && out[0].properties.eventCluster, 'event cluster has drawAt and keeps its flag')
const em = toScreen(out[0].drawAt.longitude, out[0].drawAt.latitude, region, W, H)
assert.ok(em.y + markerBox(out[0]).t >= p.y + 26, 'moved event cluster clears the logo bottom (48 dp bubble)')
// A free event pin between two partners where the cluster has nowhere to go: dropped, never drawn over a logo.
out = clearOfPartners([eventClusterAt(0, 20, 5)], [partner, { lat: partner.lat - dLat(60), lng: partner.lng }], region, W, H)
assert.equal(out.length, 0, 'event cluster squeezed between two partners dropped')

// A LIVE venue (Şimdi) is never hidden: it moves up, clear of every logo in its way, label included; its longitude stays.
const liveAt = (dx, dy, n = 1) => { const v = venueAt(dx, dy, n); return { ...v, properties: { venue: { ...v.properties.venue, live: true } } } }
const stack = [partner, { lat: partner.lat + dLat(40), lng: partner.lng }, { lat: partner.lat + dLat(95), lng: partner.lng }]
assert.deepEqual([1, 2, 2.25, 2.625, 3, 3.5, 5].map(r => +liveLabelScale(r).toFixed(3)), [1, 1, 1.333, 1.143, 1, 1.143, 0.8])
for (const k of [1, 4 / 3, 2 / 1.5]) for (const ps of [[partner], stack]) for (const n of [1, 2, 12]) for (let dx = -90; dx <= 90; dx += 3) for (let dy = -140; dy <= 80; dy += 7) {
  const [o, ...rest] = clearOfPartners([liveAt(dx, dy, n)], ps, region, W, H, k)
  assert.ok(o && !rest.length, 'live venue kept')
  const [lng, lat] = o.geometry.coordinates, at = o.drawAt ?? { latitude: lat, longitude: lng }
  assert.equal(at.longitude, lng); assert.ok(at.latitude >= lat, 'only ever moved up')
  const q = toScreen(at.longitude, at.latitude, region, W, H), bx = { l: Math.min(-18, -32 * k), r: Math.max(18, 32 * k), t: -36 * k, b: 18 }   // what is really drawn
  for (const pp of ps) { const l = toScreen(pp.lng, pp.lat, region, W, H)
    assert.ok(q.x + bx.r <= l.x - 26 || q.x + bx.l >= l.x + 26 || q.y + bx.b <= l.y - 26 || q.y + bx.t >= l.y + 26, `live venue covers a logo at ${dx},${dy}`) }
}
assert.equal(clearOfPartners([liveAt(150, 0)], [partner], region, W, H)[0].drawAt, undefined, 'clear of logos: not moved')

// No partners: identity.
const cs = [pinAt(0, 30)]
assert.equal(clearOfPartners(cs, [], region, W, H), cs)

console.log('partner clearance: OK (hide overlapping pins/discs, move clusters below, keep the rest)')
