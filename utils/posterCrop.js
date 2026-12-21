// Events organiser slice 2 (screen A, "Afişi yerleştir"): the poster crop as numbers. Pure, no react-native import.
// The file is never cropped or re-encoded (plan 3.8): the full poster stays as uploaded, and this JSON only says which square of it the list
// card shows. It is stored in event_submissions.poster_crop / events.poster_crop (an object, at most 2000 characters: event_submissions_crop_check).
//
//   { v: 1, rot: 0|90|180|270, fit: boolean, x, y, w, h, iw, ih }
//   iw / ih  natural size of the uploaded file (never rotated)
//   rot      clockwise turns in 90° steps, applied before the crop
//   x y w h  the crop as fractions (0..1) of the ROTATED image; w * rw === h * rh (a square in pixels) unless fit
//   fit      the whole rotated image sits inside the square (letterboxed); x y w h are 0 0 1 1
// null (no crop saved) = the centred largest square. `thumbStyleFor` is the one renderer: the editor, its live preview and the public list
// (slice 5) all draw an <Image resizeMode="stretch"> with its result, inside a box with overflow hidden.

export const CROP_VERSION = 1
export const ROTATIONS = [0, 90, 180, 270]
export const MAX_ZOOM = 5
export const SQUARE_TOLERANCE = 0.03
const MAX_JSON = 2000

const r4 = n => Math.round(n * 10000) / 10000
const r2 = n => Math.round(n * 100) / 100
const isNum = v => typeof v === 'number' && Number.isFinite(v)
const clamp = (v, lo, hi) => Math.min(Math.max(v, lo), hi)
const validSize = (iw, ih) => isNum(iw) && isNum(ih) && iw > 0 && ih > 0

export function rotatedSize(iw, ih, rot = 0) {
  return rot === 90 || rot === 270 ? { rw: ih, rh: iw } : { rw: iw, rh: ih }
}

// 'square' | 'landscape' | 'portrait' for the image as it is shown after the rotation; null when the size is unknown.
export function aspectKind(iw, ih, rot = 0) {
  if (!validSize(iw, ih)) return null
  const { rw, rh } = rotatedSize(iw, ih, rot)
  const ratio = rw / rh
  if (Math.abs(ratio - 1) <= SQUARE_TOLERANCE) return 'square'
  return ratio > 1 ? 'landscape' : 'portrait'
}

// The centred largest square (or the whole image letterboxed when fit). null for an unknown size.
export function defaultCrop(iw, ih, rot = 0, fit = false) {
  if (!validSize(iw, ih) || !ROTATIONS.includes(rot)) return null
  if (fit) return { v: CROP_VERSION, rot, fit: true, x: 0, y: 0, w: 1, h: 1, iw, ih }
  const { rw, rh } = rotatedSize(iw, ih, rot)
  const side = Math.min(rw, rh)
  const w = side / rw
  const h = side / rh
  return { v: CROP_VERSION, rot, fit: false, x: r4((1 - w) / 2), y: r4((1 - h) / 2), w: r4(w), h: r4(h), iw, ih }
}

// Keeps the frame square in pixels, no smaller than 1/MAX_ZOOM of the short side, and inside the image. Always returns a new object, 4 decimals.
export function clampCrop(c) {
  if (!c || !validSize(c.iw, c.ih) || !ROTATIONS.includes(c.rot)) return null
  if (c.fit) return defaultCrop(c.iw, c.ih, c.rot, true)
  if (![c.x, c.y, c.w, c.h].every(isNum)) return null
  const { rw, rh } = rotatedSize(c.iw, c.ih, c.rot)
  const short = Math.min(rw, rh)
  const side = clamp(Math.min(c.w * rw, c.h * rh), short / MAX_ZOOM, short)
  const w = side / rw
  const h = side / rh
  return {
    v: CROP_VERSION, rot: c.rot, fit: false,
    x: r4(clamp(c.x, 0, 1 - w)), y: r4(clamp(c.y, 0, 1 - h)), w: r4(w), h: r4(h), iw: c.iw, ih: c.ih,
  }
}

// A drag of (dx, dy) screen pixels on a frame drawn `frame` pixels wide moves the picture with the finger.
export function panCrop(c, dx, dy, frame) {
  if (!c || c.fit || !(frame > 0)) return c
  return clampCrop({ ...c, x: c.x - (dx * c.w) / frame, y: c.y - (dy * c.h) / frame })
}

// factor > 1 zooms in around the centre of the frame.
export function zoomCrop(c, factor) {
  if (!c || c.fit || !isNum(factor) || factor <= 0) return c
  const w = c.w / factor
  const h = c.h / factor
  return clampCrop({ ...c, x: c.x + (c.w - w) / 2, y: c.y + (c.h - h) / 2, w, h })
}

// A quarter turn clockwise. The crop starts again from the centred square (or the whole image when it was fit).
export function rotateCrop(c) {
  if (!c) return c
  return defaultCrop(c.iw, c.ih, (c.rot + 90) % 360, c.fit)
}

export function setFit(c, fit) {
  return c ? defaultCrop(c.iw, c.ih, c.rot, fit === true) : c
}

// What the database sent back (or the phone copy) → a crop for a file of this size, or null when it cannot be used (another version, another
// picture, numbers out of range). null = the caller falls back to defaultCrop.
export function normalizeCrop(raw, iw, ih) {
  if (!raw || typeof raw !== 'object' || raw.v !== CROP_VERSION || !ROTATIONS.includes(raw.rot)) return null
  if (!validSize(iw, ih) || !validSize(raw.iw, raw.ih)) return null
  if (Math.abs(raw.iw / raw.ih - iw / ih) > 0.02 * (iw / ih)) return null
  if (raw.fit === true) return defaultCrop(iw, ih, raw.rot, true)
  if (![raw.x, raw.y, raw.w, raw.h].every(isNum) || raw.w <= 0 || raw.h <= 0 || raw.w > 1.0001 || raw.h > 1.0001) return null
  return clampCrop({ ...raw, fit: false, iw, ih })
}

// Fits the table CHECK: an object of at most 2000 characters.
export function cropIsStorable(c) {
  if (!c || typeof c !== 'object') return false
  try { return JSON.stringify(c).length <= MAX_JSON } catch { return false }
}

// The style of an <Image resizeMode="stretch"> showing the crop inside a boxW × boxH box (overflow hidden, position relative). The box is the
// square list thumb, or a little taller than wide on narrow phones: the square frame then COVERS the box (the same rule as resizeMode cover).
// `size` ({ iw, ih }) is used when there is no crop yet (null = the centred square). null when nothing can be drawn.
export function thumbStyleFor(crop, boxW, boxH = boxW, size = null) {
  const c = crop ?? (size ? defaultCrop(size.iw, size.ih) : null)
  if (!c || !validSize(c.iw, c.ih) || !(boxW > 0) || !(boxH > 0)) return null
  const { rw, rh } = rotatedSize(c.iw, c.ih, c.rot)
  let k
  let cx = 0.5
  let cy = 0.5
  if (c.fit) {
    k = Math.min(boxW / rw, boxH / rh)
  } else {
    k = Math.max(boxW / (c.w * rw), boxH / (c.h * rh))
    cx = c.x + c.w / 2
    cy = c.y + c.h / 2
  }
  // Where the CENTRE of the rotated image lands; the unrotated element is centred there and turned about its own centre.
  const centreX = boxW / 2 - (cx - 0.5) * rw * k
  const centreY = boxH / 2 - (cy - 0.5) * rh * k
  const width = c.iw * k
  const height = c.ih * k
  const style = { position: 'absolute', width: r2(width), height: r2(height), left: r2(centreX - width / 2), top: r2(centreY - height / 2) }
  if (c.rot) style.transform = [{ rotate: `${c.rot}deg` }]
  return style
}
