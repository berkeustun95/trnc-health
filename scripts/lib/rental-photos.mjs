// ─── Araç Kiralama photos: partner NUMBER in, paths out. Never a slug, never a name. ────────────────────────────
// Used by scripts/upload-dealer-photos.mjs (--partner, on the Mac) and scripts/import-rental-photos.mjs (CI).
//
// Staging (private bucket dealer-intake, 20261188 policy: exactly <a-z0-9-, 2-60 chars>/<A-Za-z0-9-, 1-40>/<n>.<jpg|png|webp>)
//   rental-<dealer_uuid>/<external_id>/<n>.<ext>          e.g. rental-6a1f…/c1/1.jpg
//   rental-<dealer_uuid>/logo/1.<ext>
// The policy allows three segments only, so the contract's "rental/<uuid>/…" becomes one first segment, "rental-<uuid>".
// Live (public bucket vehicle-images): partner/rental/<dealer_uuid>/<vehicle_uuid>/<n>-<hash>.<ext> (a folder the nightly
// sweep never lists), logo at partner/rental/<dealer_uuid>/logo-<hash>.<ext>.
// The partner number is the only handle anyone types; the uuid is resolved server side (admin_rental_firms / rental_partner_dealer).
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/
const EXT = /^(jpg|png|webp)$/

export const PARTNER_RE = /^[0-9]{1,4}$/
export const CAR_REF_RE = /^c[0-9]{1,4}$/
export const STAGING_PREFIX = 'rental-'
export const LIVE_ROOT = 'partner/rental'

// '12' → 12; anything else (0, 012, 12abc, '', 12345, a slug) → null. Leading zeros refused: "#7" has one spelling.
export function parsePartnerNo(s) {
  if (typeof s !== 'string' || !PARTNER_RE.test(s) || !/^[1-9]/.test(s)) return null
  return Number(s)
}
const needUuid = id => { if (!UUID.test(id ?? '')) throw new Error('dealer id is not a uuid') }
const needExt = e => { if (!EXT.test(e ?? '')) throw new Error('extension must be jpg, png or webp') }
const needN = n => { if (!Number.isInteger(n) || n < 1 || n > 99) throw new Error('photo number must be 1..99') }

export const stagingPrefix = dealerId => { needUuid(dealerId); return `${STAGING_PREFIX}${dealerId}` }
export function stagingPath(dealerId, ref, n, ext) {
  if (!CAR_REF_RE.test(ref ?? '')) throw new Error('car folder must be c<number>')
  needN(n); needExt(ext)
  return `${stagingPrefix(dealerId)}/${ref}/${n}.${ext}`
}
export function stagingLogoPath(dealerId, ext) { needExt(ext); return `${stagingPrefix(dealerId)}/logo/1.${ext}` }
// The dealer-intake INSERT policy, copied: if a path we build fails this, the upload would be refused after the sign-in.
export const INTAKE_POLICY_RE = /^[a-z0-9][a-z0-9-]{1,59}\/[A-Za-z0-9-]{1,40}\/[0-9]{1,2}\.(jpg|png|webp)$/

export function livePhotoPath(dealerId, vehicleId, n, hash, ext) {
  needUuid(dealerId); needUuid(vehicleId); needN(n); needExt(ext)
  if (!/^[0-9a-f]{8,64}$/.test(hash ?? '')) throw new Error('hash must be hex')
  return `${LIVE_ROOT}/${dealerId}/${vehicleId}/${n}-${hash}.${ext}`
}
export function liveLogoPath(dealerId, hash, ext) {
  needUuid(dealerId); needExt(ext)
  if (!/^[0-9a-f]{8,64}$/.test(hash ?? '')) throw new Error('hash must be hex')
  return `${LIVE_ROOT}/${dealerId}/logo-${hash}.${ext}`
}
// vehicle_images_path_check (20261165), copied.
export const VEHICLE_IMAGE_PATH_RE = /^[A-Za-z0-9][A-Za-z0-9/_.-]*$/
export const ownsLivePath = (dealerId, p) => typeof p === 'string' && p.startsWith(`${LIVE_ROOT}/${dealerId}/`)

// The only log lines the rental tools print about a firm or a car: numbers and car refs, nothing else.
export const partnerTag = n => `partner #${n}`
export const carLine = (n, ref, count) => `${partnerTag(n)}, car ${ref}: ${count} photo${count === 1 ? '' : 's'}`
export const logoLine = n => `${partnerTag(n)}, logo`
