// Partner pins always fully visible (Berke 2026-11-08). On Android a marker's zIndex never reaches the
// native view on this build (react-native-maps 1.20.1, new-architecture interop — measured), and Google
// Maps draws whatever lies further south on top. So the map keeps the space around a partner clear
// instead: a free pin whose drawn box would overlap a partner's logo is hidden, and a cluster is moved
// just below the logo (its count stays visible). Pure, screen-space, in dp; scripts/test-partner-clearance.mjs.
//
// Boxes relative to the marker's coordinate, y down: a partner logo is centred (anchor 0.5,0.5, 44 dp + its
// star); a default pin stands on its point (≈ 28 × 44 dp, above it); a cluster or icon disc is centred.
const PARTNER = { l: -26, r: 26, t: -26, b: 26 }
const GAP = 4

// Event bubble, shared with components/MapEvents.js EventClusterMarker (EVENTS_SOCIAL overlay).
export const eventClusterSize = n => (n < 10 ? 40 : n < 100 ? 48 : 56)

// A live venue pin (MAP_NOW) carries a "Şimdi" label above the disc and an equal blank spacer below, so the marker's box stays
// centred on its point. Shared with components/MapEvents.js EventVenueMarker.
export const LIVE_LABEL_H = 18
export const LIVE_LABEL_W = 64   // fits the longest label (French "En cours") with its padding and border

// Android draws the label picture at its raw pixel size, and React Native picks the next larger of the 1x-4x files: on a 2.25 screen the 3x
// picture shows a third bigger. The clearance counts the size really drawn.
export const liveLabelScale = ratio => ([1, 2, 3, 4].find(s => s >= ratio) ?? 4) / ratio

export function markerBox(c, labelScale = 1) {
  if (c.properties?.eventCluster) {
    const h = eventClusterSize(c.properties.point_count) / 2
    return { l: -h, r: h, t: -h, b: h }
  }
  // An event venue pin: the marker wrapper (EventVenueMarker) is the 32 dp disc + 2 dp padding all round, centred
  // on the point; a multi-event venue adds its badge in the row (18 dp, 22 from 10 events, overlapping the disc by 10).
  if (c.properties?.venue) {
    const n = c.properties.venue.events.length
    const extra = n < 2 ? 0 : (n < 10 ? 18 : 22) - 10
    if (c.properties.venue.live) {
      const lw = Math.max(36 + extra, LIVE_LABEL_W * labelScale)
      return { l: -lw / 2, r: lw / 2, t: -(18 + LIVE_LABEL_H) * Math.max(1, labelScale), b: 18 }   // the spacer below is blank, it covers nothing
    }
    const w = 36 + extra
    return { l: -w / 2, r: w / 2, t: -18, b: 18 }
  }
  if (c.properties?.cluster) {
    const n = c.properties.point_count
    const h = (n < 10 ? 38 : n < 100 ? 46 : 54) / 2   // ExploreMapScreen ClusterMarker sizes
    return { l: -h, r: h, t: -h, b: h }
  }
  const pin = c.properties?.pin
  if (pin?.kind === 'place' && pin.iconPin) return { l: -15, r: 15, t: -15, b: 15 }
  return { l: -14, r: 14, t: -44, b: 0 }
}

// MAP_NOW: what a tap is really on. Google Maps' tap area of a marker reaches well past its picture (measured 2026-12-16: about 35 dp above
// a partner logo) and repeated taps go round the neighbours, so the marker it reports can be the one next to the finger. The finger's own
// point decides instead. Everything in dp of the map view.
const TAP_SLACK = 4   // = GAP: a tap just beside a live pin counts, and never reaches a logo (clearOfPartners keeps them that far apart)
const mercY = lat => Math.log(Math.tan(Math.PI / 4 + (lat * Math.PI) / 360)) * (180 / Math.PI)

// Where `to` is drawn, from a marker whose coordinate and screen point are both known (a press event carries the two).
export function pointFrom(from, at, to, region, width) {
  const k = width / region.longitudeDelta
  return { x: at.x + (to.longitude - from.longitude) * k, y: at.y - (mercY(to.latitude) - mercY(from.latitude)) * k }
}

// touch: {x, y}. live: [{ c, x, y }], c = the feature, x/y = its drawn point. Inside the round pin or its label (drawn size + slack): that
// feature, the nearest one when two overlap; otherwise null.
export function liveUnder(touch, live, labelScale = 1) {
  let best = null, bestD = Infinity
  for (const { c, x, y } of live) {
    const b = markerBox(c, labelScale), dx = touch.x - x, dy = touch.y - y
    const half = markerBox({ properties: { venue: { ...c.properties.venue, live: false } } }).r
    const w = dy < -18 ? b.r : half
    if (Math.abs(dx) > w + TAP_SLACK || dy < b.t - TAP_SLACK || dy > b.b + TAP_SLACK) continue
    const d = Math.hypot(dx, dy < -18 ? dy + 27 : dy)
    if (d < bestD) { best = c; bestD = d }
  }
  return best
}
// The partner logo under the finger: [{ pin, x, y }].
export const partnerUnder = (touch, partners) =>
  partners.find(({ x, y }) => touch.x >= x + PARTNER.l && touch.x <= x + PARTNER.r && touch.y >= y + PARTNER.t && touch.y <= y + PARTNER.b) ?? null

// lng/lat → dp offset from the region centre (equirectangular; exact enough at map zooms within a city).
export function toScreen(lng, lat, region, width, height) {
  return {
    x: ((lng - region.longitude) / region.longitudeDelta) * width,
    y: ((region.latitude - lat) / region.latitudeDelta) * height,
  }
}

const hit = (a, ax, ay, b, bx, by) =>
  ax + a.l < bx + b.r + GAP && ax + a.r > bx + b.l - GAP && ay + a.t < by + b.b + GAP && ay + a.b > by + b.t - GAP

// clusters: Supercluster features. partners: pins {lat, lng}. Returns the features to draw; a moved cluster
// carries `drawAt` = { latitude, longitude } (the tap still expands the real cluster).
export function clearOfPartners(clusters, partners, region, width, height, labelScale = 1) {
  if (!partners.length || !region || !width || !height) return clusters
  const ps = partners.map(p => toScreen(p.lng, p.lat, region, width, height))
  const out = []
  for (const c of clusters) {
    const [lng, lat] = c.geometry.coordinates
    const s = toScreen(lng, lat, region, width, height)
    const box = markerBox(c, labelScale)
    const over = ps.find(p => hit(box, s.x, s.y, PARTNER, p.x, p.y))
    if (!over) { out.push(c); continue }
    if (c.properties.venue?.live) {
      // MAP_NOW: something is on there NOW, so it is never hidden: it goes up until it is clear of every logo in its way.
      let y = s.y, p = over
      while (p) { y = p.y + PARTNER.t - GAP - 0.5 - box.b; p = ps.find(q => hit(box, s.x, y, PARTNER, q.x, q.y)) }
      out.push({ ...c, drawAt: { latitude: region.latitude - (y / height) * region.latitudeDelta, longitude: lng } })
      continue
    }
    if (!c.properties.cluster) continue   // a free pin under a partner: hidden at this zoom
    // A cluster: straight below the logo, clear of it; drop it if that spot is taken by another partner.
    const y = over.y + PARTNER.b + GAP - box.t
    if (ps.some(p => hit(box, s.x, y, PARTNER, p.x, p.y))) continue
    out.push({ ...c, drawAt: {
      latitude: region.latitude - (y / height) * region.latitudeDelta,
      longitude: lng,
    } })
  }
  return out
}
