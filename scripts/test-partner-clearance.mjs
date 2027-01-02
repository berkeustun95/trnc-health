// utils/partnerClearance.js: nothing a free pin or cluster draws may overlap a partner logo.
import { readFileSync } from 'node:fs'
import assert from 'node:assert/strict'
import { clearOfPartners, toScreen, markerBox, eventClusterSize, countBubble, venuePinFit, liveLabelScale, pointFrom, liveUnder, tapTarget } from '../utils/partnerClearance.js'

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

// What a tap is really on (2026-12-16: the middle of a live pin opened the partner below it). Every dp around a live pin moved clear of a
// logo: the drawn pin and label always give the event, the logo always the partner, whichever marker the press comes from.
{
  const LW = 39, NOW = 1e6, P = { latitude: partner.lat, longitude: partner.lng }, other = { latitude: partner.lat + dLat(60), longitude: partner.lng + 0.01 }
  const at = toScreen(partner.lng, partner.lat, region, W, H)
  // how: android = raw pixels in the event, no points back yet; ios = points only, the event has no position; turned = the same on a map turned 90 or 180 degrees
  const press = (how, c, x, y, o = {}) => {
    const turn = { turned90: [0, 1], turned180: [-1, 0] }[how] ?? [1, 0]
    const q0 = pointFrom(P, at, c.drawAt, region, W)
    const q = { x: at.x + (q0.x - at.x) * turn[0] - (q0.y - at.y) * turn[1], y: at.y + (q0.x - at.x) * turn[1] + (q0.y - at.y) * turn[0] }
    const base = o.logo ? at : q, from = o.from ?? P, fp = pointFrom(P, at, from, region, W)
    return tapTarget({
      touch: { x: base.x + x, y: base.y + y, t: NOW - (o.age ?? 80), points: how === 'android' ? (o.stale ? [{ latitude: 1, longitude: 1, x: base.x + x, y: base.y + y }] : []) : [{ ...c.drawAt, ...q }, { ...P, ...at }] },
      live: [{ item: c, to: c.drawAt }], partners: [{ item: partner, to: P }],
      event: how === 'android' ? { coordinate: from, position: { x: fp.x * 2.8125, y: fp.y * 2.8125 } } : { coordinate: from }, scale: how === 'android' ? 2.8125 : 1,
      region, width: W, labelScale: o.k ?? 1, labelW: LW, now: NOW })
  }
  let pin = 0, logo = 0, beside = 0
  for (const how of ['android', 'ios']) for (const from of [P, other]) for (const k of [1, 4 / 3]) for (const n of [1, 12]) for (const dx of [-20, 0, 14]) {
    const [c] = clearOfPartners([liveAt(dx, 0, n)], [partner], region, W, H, k)
    assert.ok(c.drawAt, 'moved off the logo')
    const half = n < 2 ? 18 : 24
    for (let x = -60; x <= 60; x += 2) for (let y = -80; y <= 24; y += 2) {
      const r = press(how, c, x, y, { from, k })
      if ((Math.abs(x) <= half && y >= -18 && y <= 18) || (Math.abs(x) <= LW * k / 2 && y < -18 && y >= -36 * k)) { pin++; assert.equal(r?.live, c, `${how}: on the live pin at ${x},${y}`) }
      if (y < -18 - 4 ? Math.abs(x) > LW * k / 2 + 5 : Math.abs(x) > half + 5 && Math.abs(x) > LW * k / 2 + 5) { beside++; assert.ok(!r?.live, `${how}: beside it at ${x},${y}`) }
    }
    for (let x = -25; x <= 25; x += 2) for (let y = -25; y <= 25; y += 2) { logo++; assert.equal(press(how, c, x, y, { from, k, logo: true })?.partner, partner, `${how}: on the logo at ${x},${y}`) }
  }
  assert.ok(pin > 1000 && logo > 1000 && beside > 1000, 'all three were really walked over')
  const [c] = clearOfPartners([liveAt(0, 0)], [partner], region, W, H)
  for (const how of ['turned90', 'turned180']) {
    assert.equal(press(how, c, 0, 0)?.live, c, `${how}: the pin`)
    assert.equal(press(how, c, 0, 0, { logo: true })?.partner, partner, `${how}: the logo`)
  }
  assert.equal(press('android', c, 0, 0, { stale: true })?.live, c, 'a point for a coordinate the pin has left is not used')
  assert.equal(press('ios', c, 0, 0, { age: 2500 }), null, 'an old touch decides nothing')
  const args = { live: [{ item: c, to: c.drawAt }], partners: [], event: { coordinate: P }, region, width: W, labelW: LW, now: NOW }
  assert.equal(tapTarget({ ...args, touch: null }), null, 'no touch (screen reader)')
  assert.equal(tapTarget({ ...args, touch: { x: null, y: 0, t: NOW, points: [] } }), null, 'touch not measured')
  assert.equal(tapTarget({ ...args, touch: { x: 1, y: 1, t: NOW, points: [] } }), null, 'no points and no position: the press stays as reported')
  // Two live pins: the nearer one; the far end of a label still belongs to its own pin.
  const a = { item: liveAt(0, 0), x: 100, y: 100 }, b = { item: liveAt(0, 0), x: 124, y: 100 }, up = { item: liveAt(0, 0), x: 142, y: 73 }
  assert.equal(liveUnder({ x: 106, y: 100 }, [a, b]), a.item); assert.equal(liveUnder({ x: 119, y: 100 }, [a, b]), b.item)
  assert.equal(liveUnder({ x: 126, y: 73 }, [a, up], 1, 61), a.item); assert.equal(liveUnder({ x: 1, y: 1 }, []), null)
  // The map is Mercator: at 35.2 N a degree of latitude is drawn 1 / cos(35.2) = 1.2238 times a degree of longitude.
  const o = { latitude: 35.195, longitude: 33.36 }, z = { x: 0, y: 0 }
  const e1 = pointFrom(o, z, { ...o, longitude: 33.37 }, region, W), n1 = pointFrom(o, z, { ...o, latitude: 35.205 }, region, W)
  assert.ok(Math.abs(-n1.y / e1.x - 1.2238) < 0.0005 && e1.y === 0 && n1.x === 0, `Mercator ratio ${-n1.y / e1.x}`)
}

// No partners: identity.
const cs = [pinAt(0, 30)]
assert.equal(clearOfPartners(cs, [], region, W, H), cs)

// Numbered circles: Android cuts a marker at 100 px, so every circle must fit there on every screen; iOS sizes never change.
for (const ratio of [1.5, 2, 2.625, 2.8125, 3, 3.5, 4]) {
  for (const [dp, font] of [[34, 13], [38, 14], [40, 14], [46, 14], [48, 14], [54, 14], [56, 14]]) {
    for (const n of [2, 45, 128]) {
      const a = countBubble(dp, n, font, true, ratio)
      assert.ok(a.box * ratio <= 100.001 && a.size < a.box && a.size <= dp, `${dp} dp circle fits Android's 100 px at ${ratio}x: ${a.size * ratio} px`)
      assert.ok(a.fontSize <= font && String(n).length * 0.7 * a.fontSize <= a.size - 5 + 0.001, `${n} fits its ${a.size} dp circle at ${ratio}x: ${a.fontSize}`)
      assert.deepEqual(countBubble(dp, n, font, false, ratio), { box: null, size: dp, fontSize: font }, 'iOS circle unchanged')
    }
  }
}
for (const f of ['screens/ExploreMapScreen.js', 'components/MapEvents.js', 'components/MapHotels.js']) {
  assert.match(readFileSync(new URL('../' + f, import.meta.url), 'utf8'), /<CountBubble count=\{count\} size=/, `${f}: number circles go through CountBubble`)
}

// The Android venue pin (disc + corner badge) fits the 100 px bitmap at every screen ratio.
for (const ratio of [1, 2, 2.625, 2.75, 2.8125, 3, 3.5, 4]) {
  const { box, disc } = venuePinFit(ratio)
  assert.ok(box * ratio <= 100 + 1e-9 && disc < box, `venue pin cut at ${ratio}x`)
  assert.ok(box >= 22, `a 2-digit badge no longer fits at ${ratio}x`)
}

console.log('partner clearance: OK (hide overlapping pins/discs, move clusters below, keep the rest)')
