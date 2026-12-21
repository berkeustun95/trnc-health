import {
  defaultCrop, clampCrop, panCrop, zoomCrop, rotateCrop, setFit, normalizeCrop, cropIsStorable, thumbStyleFor, aspectKind, rotatedSize, MAX_ZOOM,
} from '../utils/posterCrop'

const sq = c => c.w * rotatedSize(c.iw, c.ih, c.rot).rw - c.h * rotatedSize(c.iw, c.ih, c.rot).rh

describe('aspectKind', () => {
  test('square, landscape, portrait, rotated', () => {
    expect(aspectKind(1000, 1000)).toBe('square')
    expect(aspectKind(1000, 1020)).toBe('square')
    expect(aspectKind(1600, 900)).toBe('landscape')
    expect(aspectKind(900, 1600)).toBe('portrait')
    expect(aspectKind(1600, 900, 90)).toBe('portrait')
    expect(aspectKind(0, 10)).toBeNull()
    expect(aspectKind(null, 10)).toBeNull()
  })
})

describe('defaultCrop', () => {
  test('centred largest square of a landscape poster', () => {
    const c = defaultCrop(1600, 900)
    expect(c).toEqual({ v: 1, rot: 0, fit: false, x: 0.2188, y: 0, w: 0.5625, h: 1, iw: 1600, ih: 900 })
    expect(Math.abs(sq(c))).toBeLessThan(1)
  })
  test('portrait', () => {
    const c = defaultCrop(900, 1600)
    expect(c.w).toBe(1)
    expect(c.h).toBe(0.5625)
    expect(c.y).toBe(0.2188)
  })
  test('rotated 90 swaps the sides', () => {
    const c = defaultCrop(1600, 900, 90)
    expect(c.w).toBe(1)
    expect(c.h).toBe(0.5625)
  })
  test('fit is the whole image; bad input is null', () => {
    expect(defaultCrop(1600, 900, 0, true)).toMatchObject({ fit: true, x: 0, y: 0, w: 1, h: 1 })
    expect(defaultCrop(0, 900)).toBeNull()
    expect(defaultCrop(10, 10, 45)).toBeNull()
  })
})

describe('clampCrop', () => {
  const base = defaultCrop(1600, 900)
  test('never leaves the image', () => {
    const c = clampCrop({ ...base, x: 5, y: -3 })
    expect(c.x).toBeCloseTo(1 - c.w, 3)
    expect(c.y).toBe(0)
  })
  test('stays a square in pixels and inside the zoom limits', () => {
    const big = clampCrop({ ...base, w: 3, h: 3 })
    expect(big.w).toBe(0.5625)
    expect(big.h).toBe(1)
    const tiny = clampCrop({ ...base, w: 0.001, h: 0.001 })
    expect(tiny.h).toBeCloseTo(1 / MAX_ZOOM, 3)
    expect(Math.abs(sq(tiny))).toBeLessThan(1)
  })
  test('fit snaps to the whole image; junk is null', () => {
    expect(clampCrop({ ...base, fit: true, x: 0.3 })).toMatchObject({ fit: true, x: 0, y: 0, w: 1, h: 1 })
    expect(clampCrop(null)).toBeNull()
    expect(clampCrop({ ...base, x: NaN })).toBeNull()
  })
  test('rounds to 4 decimals', () => {
    const c = clampCrop({ ...base, x: 0.123456789, y: 0 })
    expect(c.x).toBe(0.1235)
  })
})

describe('pan and zoom', () => {
  const base = defaultCrop(900, 1600)
  test('dragging down shows the upper part (y gets smaller), clamped at the edge', () => {
    const c = panCrop(base, 0, 100, 300)
    expect(c.y).toBeLessThan(base.y)
    expect(panCrop(base, 0, 100000, 300).y).toBe(0)
    expect(panCrop(base, 0, -100000, 300).y).toBeCloseTo(1 - base.h, 3)
  })
  test('a full-frame drag moves by one frame of the image', () => {
    const c = panCrop(base, 0, 10, 300)
    expect(base.y - c.y).toBeCloseTo((10 * base.h) / 300, 3)
  })
  test('zoom in shrinks around the centre, zoom out stops at the full short side', () => {
    const z = zoomCrop(base, 2)
    expect(z.w).toBeCloseTo(base.w / 2, 3)
    expect(z.x + z.w / 2).toBeCloseTo(base.x + base.w / 2, 3)
    expect(zoomCrop(base, 0.1).w).toBe(1)
    expect(zoomCrop(base, 1000).w).toBeCloseTo(1 / MAX_ZOOM, 3)
  })
  test('fit and null ignore gestures', () => {
    const f = setFit(base, true)
    expect(panCrop(f, 50, 50, 300)).toBe(f)
    expect(zoomCrop(f, 2)).toBe(f)
    expect(panCrop(null, 1, 1, 300)).toBeNull()
  })
})

describe('rotate and fit', () => {
  test('quarter turns cycle back after four', () => {
    let c = defaultCrop(1600, 900)
    const rots = []
    for (let i = 0; i < 4; i++) { c = rotateCrop(c); rots.push(c.rot) }
    expect(rots).toEqual([90, 180, 270, 0])
    expect(c).toEqual(defaultCrop(1600, 900))
  })
  test('rotating keeps fit; setFit toggles', () => {
    expect(rotateCrop(setFit(defaultCrop(1600, 900), true)).fit).toBe(true)
    expect(setFit(setFit(defaultCrop(1600, 900), true), false).fit).toBe(false)
  })
})

describe('normalizeCrop', () => {
  const good = defaultCrop(1600, 900)
  test('a saved crop of the same picture comes back', () => {
    expect(normalizeCrop(JSON.parse(JSON.stringify(good)), 1600, 900)).toEqual(good)
  })
  test('same picture at another resolution still matches', () => {
    expect(normalizeCrop(good, 800, 450)).toMatchObject({ iw: 800, ih: 450, w: 0.5625 })
  })
  test('another picture, version or junk is null', () => {
    expect(normalizeCrop(good, 900, 1600)).toBeNull()
    expect(normalizeCrop({ ...good, v: 2 }, 1600, 900)).toBeNull()
    expect(normalizeCrop({ ...good, rot: 45 }, 1600, 900)).toBeNull()
    expect(normalizeCrop({ ...good, w: 'a' }, 1600, 900)).toBeNull()
    expect(normalizeCrop({ ...good, w: 4 }, 1600, 900)).toBeNull()
    expect(normalizeCrop(null, 1600, 900)).toBeNull()
    expect(normalizeCrop('x', 1600, 900)).toBeNull()
    expect(normalizeCrop(good, 0, 900)).toBeNull()
  })
  test('fit survives', () => {
    expect(normalizeCrop(defaultCrop(1600, 900, 90, true), 1600, 900)).toMatchObject({ fit: true, rot: 90 })
  })
})

describe('cropIsStorable', () => {
  test('a crop is far under 2000 characters; junk is not storable', () => {
    expect(cropIsStorable(defaultCrop(4000, 3000))).toBe(true)
    expect(JSON.stringify(defaultCrop(4000, 3000)).length).toBeLessThan(200)
    expect(cropIsStorable(null)).toBe(false)
    expect(cropIsStorable('x')).toBe(false)
    expect(cropIsStorable({ big: 'x'.repeat(2001) })).toBe(false)
  })
})

describe('thumbStyleFor', () => {
  test('landscape default in a 100 box: the middle square fills it', () => {
    const st = thumbStyleFor(defaultCrop(1600, 900), 100)
    expect(st.height).toBe(100)
    expect(st.width).toBeCloseTo(177.78, 1)
    expect(st.left).toBeCloseTo(-38.89, 1)
    expect(st.top).toBe(0)
    expect(st.transform).toBeUndefined()
  })
  test('null crop with a size = the centred square', () => {
    expect(thumbStyleFor(null, 100, 100, { iw: 1600, ih: 900 })).toEqual(thumbStyleFor(defaultCrop(1600, 900), 100))
    expect(thumbStyleFor(null, 100)).toBeNull()
  })
  test('fit letterboxes the whole picture', () => {
    const st = thumbStyleFor(defaultCrop(1600, 900, 0, true), 100)
    expect(st.width).toBe(100)
    expect(st.height).toBeCloseTo(56.25, 1)
    expect(st.left).toBe(0)
    expect(st.top).toBeCloseTo(21.88, 1)
  })
  test('rotation turns the element about its centre and the centre stays in the box', () => {
    const st = thumbStyleFor(defaultCrop(1600, 900, 90, true), 100)
    expect(st.transform).toEqual([{ rotate: '90deg' }])
    expect(st.left + st.width / 2).toBeCloseTo(50, 1)
    expect(st.top + st.height / 2).toBeCloseTo(50, 1)
    expect(st.width).toBe(100)
    expect(st.height).toBeCloseTo(56.25, 1)
  })
  test('a panned crop moves the picture the other way', () => {
    const c = defaultCrop(1600, 900)
    const right = thumbStyleFor({ ...c, x: 0.4375 }, 100)
    expect(right.left).toBeLessThan(thumbStyleFor(c, 100).left)
  })
  test('a taller-than-wide box is covered by the square frame', () => {
    const st = thumbStyleFor(defaultCrop(900, 900), 148, 160)
    expect(st.height).toBe(160)
    expect(st.width).toBe(160)
    expect(st.left).toBe(-6)
  })
  test('unusable input is null', () => {
    expect(thumbStyleFor(defaultCrop(10, 10), 0)).toBeNull()
    expect(thumbStyleFor({ rot: 0 }, 100)).toBeNull()
  })
})
