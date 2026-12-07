// ─── Pure helpers for scripts/quarantine-orphan-photos.mjs (offline-testable) ─────────────────────────
// An ORPHAN is an object in a user-writable photo bucket that no events / places row points at, older than
// a grace period. It is MOVED (never deleted) into the private photo-quarantine bucket.

export const GRACE_HOURS = 24
export const QUARANTINE = 'photo-quarantine'
const UUID = '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}'
export const UUID_RE = new RegExp(`^${UUID}$`, 'i')

// What the sweep may touch: place-photos `<uuid>/…` (a user's own folder) and event-images `events/<uuid>/…`.
// Everything else (place-photos `places/…` and root seeds, event-images `events/gisekibris/…`) is out of scope.
export const SCOPES = {
  'place-photos': { root: '', isUserFolder: n => UUID_RE.test(n) },
  'event-images': { root: 'events', isUserFolder: n => UUID_RE.test(n) },
}
export const inScope = (bucket, path) => {
  const s = SCOPES[bucket]
  if (!s) return false
  const parts = path.split('/')
  const i = s.root ? 1 : 0
  return (!s.root || parts[0] === s.root) && parts.length > i + 1 && s.isUserFolder(parts[i])
}

// Every string a row stores for a photo: a URL or a bare path. Matching is by containing `/<bucket>/<path>`
// (also percent-encoded) or equalling the path, so a stored variant (query string, encoding) still counts.
export function isReferenced(bucket, path, refs) {
  const enc = encodeURI(path)
  for (const r of refs) {
    if (typeof r !== 'string' || !r) continue
    if (r === path || r === enc) return true
    if (r.includes(`/${bucket}/${path}`) || r.includes(`/${bucket}/${enc}`)) return true
  }
  return false
}

export const ageHours = (createdAt, now) => {
  const t = Date.parse(createdAt)
  return Number.isFinite(t) ? (now - t) / 36e5 : null
}

// objects: [{ bucket, path, created_at }]. Returns { candidates, kept, undated, outOfScope }.
export function plan(objects, refs, now = Date.now()) {
  const out = { candidates: [], referenced: [], young: [], undated: [], outOfScope: [] }
  for (const o of objects) {
    if (!inScope(o.bucket, o.path)) { out.outOfScope.push(o); continue }
    if (isReferenced(o.bucket, o.path, refs)) { out.referenced.push(o); continue }
    const h = ageHours(o.created_at, now)
    if (h === null) { out.undated.push(o); continue }
    if (h < GRACE_HOURS) { out.young.push(o); continue }
    out.candidates.push(o)
  }
  return out
}
