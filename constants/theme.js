export const colors = {
  primary:       '#0E7C7B',
  primaryLight:  '#E6F4F4',
  // Deeper teal for TEXT sitting on primaryLight. `primary` on `primaryLight` is only
  // 4.44:1 — it scrapes AA for body text and reads washed out when the tinted bar sits
  // over a PageBackground photo. This is 6.71:1 on the same tint.
  primaryDark:   '#0A5E5D',
  accent:        '#FF8552',
  accentLight:   '#FFF0EB',
  bg:            '#F7F8FA',
  // Home V2's page canvas, below the hero band. A WARM cream against the app's otherwise
  // cool greys, so the photo band reads as a distinct object sitting ON a page rather
  // than as the page itself.
  //
  // WHY A NEW TOKEN AND NOT `sand`. sand (#EFEBE2) is the obvious candidate and is the
  // wrong one: it is documented below as the towing coverage map's "uncovered region"
  // fill and is MIRRORED in scripts/generate-towing-map.mjs, so a third consumer with
  // different needs would mean a change made for Home silently shifts a generated map
  // legend. Same hue family, deliberately — this is sand's much lighter sibling — but its
  // own token with its own reason to change.
  //
  // ONE canvas colour, not two: cards on top of it are `cardBg` (#FFFFFF) as everywhere
  // else in the app. Do not add a second background surface.
  //
  // RETUNED 2026-09-03 (polish round 2): was #FAF6EF, which measured 11 points of
  // R-minus-B warmth and read yellow and heavy against white cards rather than as a
  // near-white ground. This is 2 points warm and a luminance of 0.955 against 0.925 —
  // lighter and much closer to neutral, while still not the cool blue-grey of `bg`.
  bgWarm:        '#FAFAF8',
  cardBg:        '#FFFFFF',
  surface:       '#FFFFFF',
  border:        '#E8EDF2',
  textPrimary:   '#1A2B33',
  // Was #64748B, which passed AA only on white (4.48 on bg, 4.22 on primaryLight). #55657A
  // measures 5.95 white · 5.48 canvas · 5.27 primaryLight · 5.11 on the lowest category tint.
  textSecondary: '#55657A',
  // textSecondary for text sitting DIRECTLY on PageCanvas (not in a white card). The gradient
  // is fixed, so any of it can scroll up to pageTop, where textSecondary is 4.49. This is 4.56
  // on pageTop, 5.22 on pageMid, 5.59 on pageBase, 6.04 on white.
  textSecondaryOnPage: '#546479',

  // ─── Redesign roles (feat/redesign, Slice 0) ──────────────────────────────
  // Added BESIDE the legacy names rather than over them: `bg` and friends stay until each
  // screen is migrated in its own slice, so no untouched screen changes colour by accident.
  canvas:        '#F4F6F5',   // legacy page ground, for screens not yet on PageCanvas (Base C, below)
  // Base C (Berke, 2026-11-01): the page ground drawn by components/ui/PageCanvas.js. pageBase
  // is the flat ground; pageTop → pageMid → pageBase is the top gradient (pageCanvas below).
  // scripts/generate-page-canvas.mjs bakes the PNGs from these: change one, rerun it.
  pageBase:      '#F8F6F1',
  pageTop:       '#CBE5E3',
  pageMid:       '#E4F1EF',
  card:          '#FFFFFF',
  tileInk:       '#3F4E57',   // grid tile labels — 7.93 on canvas
  divider:       '#EEF1F4',
  soft:          '#F1F4F6',   // inset wells, skeleton base
  // ALL red text. `danger` #D1495B is 4.36 on white and fails AA on every surface; this is
  // 5.38 on white, 4.61 on the lowest category tint. `danger` stays for icons and fills.
  dangerInk:     '#C0384A',
  // dangerInk for text sitting DIRECTLY on PageCanvas: dangerInk is 4.06 on pageTop. This is
  // 4.54 on pageTop, 5.19 on pageMid, 5.57 on pageBase, 6.01 on white.
  dangerInkOnPage: '#B33445',
  fieldBorder:   '#7A8796',   // input / control boundary on white: 3.66:1 (WCAG 1.4.11 asks 3:1; colors.border is 1.18)
  onPrimary:     '#FFFFFF',
  success:       '#2E9E5B',
  successLight:  '#E6F5ED',
  successInk:    '#1D7441',   // success TEXT on successLight (5.14); success itself is 3.03 there
  danger:        '#D1495B',
  dangerLight:   '#FAEAEC',

  // Home icon tints, one pair per module category. Urgent and service alias the
  // existing palette; tintLifestyleFg is a deepened accent because accent itself
  // only hits 2.17 contrast on accentLight and is unreadable at icon size.
  tintUrgentBg:    '#FAEAEC',
  tintUrgentFg:    '#D1495B',
  tintServiceBg:   '#E6F4F4',
  tintServiceFg:   '#0E7C7B',
  tintLifestyleBg: '#FFF0EB',
  tintLifestyleFg: '#C2410C',

  // Warm neutral from the Çekici module's design. ADA's palette is otherwise cool
  // (bg/border are blue-greys), so this is the ONE warm token — it exists because the
  // coverage map needs an "uncovered region" fill that reads as land rather than as a
  // disabled UI surface, and because the logo tile needs a backdrop that flatters mixed
  // firm logos. Mirrored in scripts/generate-towing-map.mjs as SAND; if you change one,
  // change both or the legend swatch stops matching the map.
  sand:            '#EFEBE2',
}

export const typeColors = {
  pharmacy: { bg: '#F3E8FF', text: '#7C3AED' },
  clinic:   { bg: '#E6F4F4', text: '#0E7C7B' },
  hospital: { bg: '#FAEAEC', text: '#D1495B' },
  dentist:  { bg: '#E6F5ED', text: '#2E9E5B' },
  vet:      { bg: '#FEF3C7', text: '#D97706' },
  grooming: { bg: '#FCE7F3', text: '#BE185D' },
}

export const placeColors = {
  beach:    { bg: '#E0F2FE', text: '#0369A1' },
  landmark: { bg: '#FEF9C3', text: '#A16207' },
  // Pet hotel partner pin (constants/mapSources.js). Lime, hue 86: Android's default marker
  // keeps only the HUE of pinColor, so this must sit well clear of every other pin, the
  // duty-pharmacy accent (hue 18) above all. validate-map-sources.mjs asserts >= 30 degrees
  // from every source. Text on bg is 4.82:1.
  petHotel: { bg: '#F7FEE7', text: '#4D7C0F' },
  // Eatery partner pin (constants/mapSources.js). Indigo, hue 232: the ONLY hue at least 30 deg
  // from all 11 other pins (nearest: pharmacy 262 at 30.1, beach 201 at 30.7). Android's default
  // marker keeps only the HUE of pinColor, so no navy/slate. validate-map-sources.mjs asserts
  // >= 30 degrees from every source. Text on bg is 5.36:1.
  eatery: { bg: '#EEF0FD', text: '#4054D6' },
  // Google place pin (check-ins, 20261093). Hue 298, the widest free gap: 36 deg from the
  // pharmacy pin (262), 37 from grooming (335) — Android markers keep only the hue.
  googlePlace: { bg: '#FAE8FF', text: '#A01DA5' },
}

export const gameColors = {
  // 2048 tile ramp — a cohesive designed gradient, kept whole as literals.
  tile2048: {
    2:    { bg: '#E6F4F4', text: colors.textPrimary },
    4:    { bg: '#CDEAEA', text: colors.textPrimary },
    8:    { bg: '#FFF0EB', text: '#C2410C' },
    16:   { bg: '#FFD9C7', text: '#C2410C' },
    32:   { bg: '#FF8552', text: '#FFFFFF' },
    64:   { bg: '#F97316', text: '#FFFFFF' },
    128:  { bg: '#FBBF24', text: '#FFFFFF' },
    256:  { bg: '#F59E0B', text: '#FFFFFF' },
    512:  { bg: '#2E9E5B', text: '#FFFFFF' },
    1024: { bg: '#0E7C7B', text: '#FFFFFF' },
    2048: { bg: '#7C3AED', text: '#FFFFFF' },
    high: { bg: colors.primaryDark, text: '#FFFFFF' },   // >= 4096
  },

  // Sudoku selection/peer highlights — no token equivalents.
  sudoku: {
    selected:  '#BFE3E3',
    sameValue: '#DCF0F0',
    peer:      '#F1F7F7',
  },

  // Memory face tints — all 9 are exact matches to existing tokens.
  memoryTints: [
    colors.primary, colors.accent, colors.success, colors.danger,
    typeColors.pharmacy.text, typeColors.vet.text, typeColors.grooming.text,
    placeColors.beach.text, placeColors.landmark.text,
  ],
}

export const shadow = {
  shadowColor:   '#1A2B33',
  shadowOpacity: 0.07,
  shadowRadius:  12,
  shadowOffset:  { width: 0, height: 3 },
  elevation:     3,
}

export const spacing = {
  xs: 4,
  sm: 8,
  md: 16,
  lg: 24,
  xl: 40,
}

// ─── ellipsizeSlack ─────────────────────────────────────────────────────────
//
// React Native ellipsizes a single-line <Text> whose string fits its box EXACTLY. Not
// "nearly" — exactly, to the decimal. Spread this into any `numberOfLines` label that hugs
// its own measured width, and the string draws in full.
//
//     chipText: { ...ellipsizeSlack, fontSize: 13, fontFamily: 'Inter_400Regular' },
//
// ─── THE MEASUREMENT, WHICH IS THE WHOLE JUSTIFICATION ─────────────────────
//
// Measured on device 2026-09-20 with the `needs` probe in utils/devTextAudit.js, which
// renders the same text in the same resolved style with nothing constraining it. Five
// clipped labels, all at fontScale 1:
//
//     string        box     needs   glyphs     (all three: the engine's own numbers)
//     Diğer         33.8    33.8    33.8
//     Spor          29.5    29.5    29.5
//     Aile          23.8    23.8    23.8
//     Gece Hayatı   76.4    76.4    76.4
//     Bu hafta      51.6    51.6    51.6
//
// `box` is the width the Text was laid out at, `needs` the same Text measured
// unconstrained, `glyphs` the full string's own width. THE MEASURE PASS AND THE DRAW PASS
// AGREE TO THE DECIMAL, the string fits its box exactly, and it is ellipsized regardless.
// That pins the fault to the COMPARISON — not to either measurement — so any slack at all
// is the fix, and it does not have to scale with the string. The 16-glyph
// t('stripStartingSoon') takes the same 2dp as the 4-glyph t('catSports') — though that
// tag is INFERRED from the same signature, not one of the five measured. See LiveStrip.
//
// ► THE EXACT COMPARISON BUG IS NOT MEASURED AND IS NOT CLAIMED. A `>=` where `>` was
//   meant, or a fraction dropped in a cast, would both produce this; nothing here
//   distinguishes them, and naming one would be a mechanism invented to explain a number
//   rather than read off it. What is measured is that equality cuts, and that slack cures.
//
// ► 2dp BECAUSE 2dp IS WHAT WAS TESTED ON DEVICE, twice, before this token existed
//   (38289d0 on HomeHero's district, ab2c6bf on BackButton's label). 1dp would very
//   probably do — the bug needs any slack, and 1dp is 3 physical pixels at density 3 —
//   but it has not been tried, and shrinking a value that is known to work in order to
//   save a point of padding is not a trade worth making.
//
// ► THREE HYPOTHESES DIED HERE. Recorded because each was reasonable, each cost time, and
//   each will look reasonable again to the next person:
//     * PIXEL-GRID ROUNDING (08d198f, via PixelGrid.cpp:85's force-ceil). Killed by scale:
//       the grid quantum is 0.36dp and the apparent gaps ran to 3.14dp. Killed again by
//       `needs == box`, which leaves no fraction anywhere to round.
//     * A FONT SWAP AT DRAW TIME — fallback, synthetic weight, or EventsScreen's active
//       chip switching Inter_400Regular to Inter_700Bold. Killed by measuring the painted
//       strings against both weights: |drew − Regular| was 0.08–0.66dp, |drew − Bold|
//       1.63–2.81dp. The draw font is exactly what the style names, and every clipped chip
//       was inactive.
//     * letterSpacing / fontVariant ADDING TRACKING AFTER MEASUREMENT. Killed by sweep:
//       none of the four components carries either on these styles. EventsScreen's
//       `letterSpacing: 0.6` is on `catLabel`, a card label, not on `chipText`.
//
// ► AND ONE CORRECTION THAT MATTERS MORE THAN THE THREE DEAD ONES, because it was an
//   instrument error and it nearly became a fourth hypothesis. Before the probe existed,
//   these clips were investigated by summing glyph advances out of the real .ttf files and
//   comparing that total to the laid-out box. Every instance came back with the box ALREADY
//   WIDER than the advances — +0.40 to +3.14dp — truncating anyway, which looked like a
//   deep contradiction and was reported as one.
//   It was not. The engine's own width for those same strings is EXACTLY the box, so that
//   entire spread was the gap between ANDROID'S TEXT MEASUREMENT AND A BARE ADVANCE SUM,
//   never slack in the layout. Two measurement systems, subtracted from each other as
//   though they were one — the standing hazard in CLAUDE.md, arrived at from a new
//   direction. Do not rebuild that table: compare the engine to the engine, which is what
//   `needs` is for.
export const ellipsizeSlack = { paddingRight: 2 }

export const fontSize = {
  sm: 13,
  md: 16,
  lg: 20,
  xl: 26,
}

export const radius = {
  sm:   8,
  md:   12,
  card: 16,
  lg:   20,
  xl:   28,
}

// ═══ Redesign foundation (feat/redesign, Slice 0) ═══════════════════════════
//
// NEW NAMES, not new values under old names. `radius`, `spacing` and `fontSize` above are
// legacy and stay exactly as they were: radius.card 16 → 20 would silently re-round 68
// cards on screens nobody has redesigned yet. Screens move onto these as their slice lands;
// the legacy scales are retired in the S6 sweep.

// Module identity, app-wide. Ink on its own bg (computed): health 5.05 · explore 6.04 ·
// homeLife 5.24 · city 4.82. A partner's brand colour always overrides these.
// city was blue #E7EEFB / #2F55B5 until 2026-10-15 (no blue or navy in ADA's frame, Berke picked olive):
// the same values as placeColors.petHotel, copied rather than aliased so a map-pin retune never recolours it.
export const category = {
  health:   { bg: '#FBEAEC', ink: '#B83246' },
  explore:  { bg: '#F1EAFB', ink: '#6B3FB0' },   // Keşfet & Eğlence
  homeLife: { bg: '#FBF0E0', ink: '#92560C' },   // Ev & Yaşam
  city:     { bg: '#F7FEE7', ink: '#4D7C0F' },   // Şehir & Ulaşım
  ada:      { bg: colors.primaryLight, ink: colors.primaryDark },   // ADA's own rows (Profil), no module group: 6.71
}

// Base C geometry, pt from the top of the screen: pageTop at 0, pageMid at midAt, pageBase at endAt.
export const pageCanvas = {
  gradient: { midAt: 260, endAt: 640 },
}

// Inter, and only the four registered weights (ADA's own headings add Literata: utils/headingFace.js). Every role carries its family, so a
// weight can never be set without one (a bare fontWeight renders in the system font on
// Android — 109 such styles found by the 2026-09 audit).
export const font = {
  regular:  'Inter_400Regular',
  medium:   'Inter_500Medium',
  semibold: 'Inter_600SemiBold',
  bold:     'Inter_700Bold',
}

export const type = {
  caption:        { fontSize: 11, lineHeight: 14, fontFamily: font.medium },
  meta:           { fontSize: 12, lineHeight: 16, fontFamily: font.medium },
  small:          { fontSize: 13, lineHeight: 18, fontFamily: font.regular },
  body:           { fontSize: 14, lineHeight: 20, fontFamily: font.regular },
  rowTitle:       { fontSize: 15, lineHeight: 20, fontFamily: font.semibold },
  sheetTitle:     { fontSize: 17, lineHeight: 22, fontFamily: font.bold },
  sectionHeading: { fontSize: 18, lineHeight: 24, fontFamily: font.bold },
  detailTitle:    { fontSize: 24, lineHeight: 30, fontFamily: font.bold },
  heroHeadline:   { fontSize: 26, lineHeight: 32, fontFamily: font.bold },
  pageTitle:      { fontSize: 28, lineHeight: 34, fontFamily: font.bold },
  display:        { fontSize: 30, lineHeight: 36, fontFamily: font.bold },
}

// The elegance-pass scale, beside `type` (whose values stay as they are). page/heading carry
// font.bold as the fallback face; Literata comes from headingFace() at render.
export const scale = {
  page:    { fontSize: 28, lineHeight: 34, fontFamily: font.bold },
  heading: { fontSize: 20, lineHeight: 26, fontFamily: font.bold },
  name:    { fontSize: 16, lineHeight: 22, fontFamily: font.semibold },
  body:    { fontSize: 15, lineHeight: 22, fontFamily: font.regular },
  small:   { fontSize: 13, lineHeight: 18, fontFamily: font.regular },
  chip:    { fontSize: 13, lineHeight: 18, fontFamily: font.semibold },
  meta:    { fontSize: 12, lineHeight: 16, fontFamily: font.regular },
}

export const radii = {
  xs: 6, sm: 10, md: 12, tile: 16, card: 20, widget: 24, sheet: 28, pill: 999,
}

// 4 icon to its text · 8 inside one group · 12 between cards · 16 screen edge, card inside, between
// blocks · 24 before a new section · 32 page end. 20 is legacy: no new uses.
export const space = { 4: 4, 8: 8, 12: 12, 16: 16, 20: 20, 24: 24, 32: 32 }

// iOS shadow + Android elevation per level. shadowColor is textPrimary, as `shadow` above.
const lift = (y, blur, opacity, elevation) => ({
  shadowColor: '#1A2B33', shadowOpacity: opacity, shadowRadius: blur,
  shadowOffset: { width: 0, height: y }, elevation,
})
export const elevation = {
  none:     { shadowOpacity: 0, elevation: 0 },
  card:     lift(3, 12, 0.07, 3),    // == legacy `shadow`
  floating: lift(8, 24, 0.12, 8),
  tabBar:   lift(10, 30, 0.16, 12),
}

export const motion = {
  fast: 180, base: 250, sheetIn: 280, sheetOut: 220,
  spring: { bounciness: 4, speed: 12 },
}

export const press = { small: 0.7, card: 0.85 }

// 44pt: the floor for every tap target in components/ui.
export const TAP = 44

// Android draws edge-to-edge: a list that fills its screen runs under the navigation bar, so
// its last row needs the bottom inset plus a normal gap to end above it. (The Konaklama
// cut-off of 2026-10-04/05 was NOT the inset, which read 48 on device: Oteller's wrapper
// was 130 px taller than its pane; see HotelsTab `root`.)
export const LIST_END_GAP = 24
export const listBottomPad = insets => insets.bottom + LIST_END_GAP

// ─── Readable foreground on an arbitrary colour ─────────────────────────────
//
// WHY THIS EXISTS. A partner supplies their own brand hex and it is drawn as a filled
// surface with text on it — the dorm showcase's deal band is the first. Hardcoding white
// works right up until the brand is light, and then the text is simply gone: white on a
// brand yellow measures 1.43:1 against the 4.5:1 body text needs. The ADA teal fallback
// had hidden that since the band was written, because the band had never once rendered
// against a real accent.
//
// This is the same problem the `tintLifestyleFg` note above records — accent is unreadable
// at icon size on accentLight — solved once as a function instead of once per surface by
// hand. It is deliberately NOT partner-specific: any future partner's colour goes through
// the same call and needs no further work.
//
// No react-native import: constants/theme.js is plain data and a Node-side guard imports
// these to assert every configured accent produces a readable foreground.

const srgb = c => (c <= 0.03928 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4))

// WCAG relative luminance. Accepts #rgb or #rrggbb; returns null for anything else rather
// than guessing, so a malformed hex fails loudly at the guard instead of silently
// resolving to black and looking like a design decision.
export function luminance(hex) {
  let h = String(hex || '').trim().replace(/^#/, '')
  if (h.length === 3) h = h.split('').map(c => c + c).join('')
  if (!/^[0-9a-fA-F]{6}$/.test(h)) return null
  const [r, g, b] = [0, 2, 4].map(i => srgb(parseInt(h.slice(i, i + 2), 16) / 255))
  return 0.2126 * r + 0.7152 * g + 0.0722 * b
}

// WCAG contrast ratio, 1..21. null if either colour is unreadable as a hex.
export function contrastRatio(a, b) {
  const la = luminance(a), lb = luminance(b)
  if (la == null || lb == null) return null
  const [hi, lo] = la > lb ? [la, lb] : [lb, la]
  return (hi + 0.05) / (lo + 0.05)
}

// The better of white and ink for text sitting ON `bg`. Returns whichever scores higher —
// it does NOT promise 4.5:1, because for some mid-tone colours neither reaches it and this
// function cannot invent a third option. `scripts/check-dorms.mjs` asserts that every
// accent actually CONFIGURED clears 4.5:1, which is the check that has teeth; this just
// picks the best available.
//
// Falls back to white on an unparseable hex — the same thing the old hardcoded behaviour
// did, so a bad value degrades to the previous state rather than to black-on-black.
export function readableOn(bg, { light = '#FFFFFF', dark = colors.textPrimary } = {}) {
  const cl = contrastRatio(light, bg)
  const cd = contrastRatio(dark, bg)
  if (cl == null || cd == null) return light
  return cl >= cd ? light : dark
}

// A BRAND colour used as TEXT on one of our own surfaces — the inverse problem to
// readableOn(). There the background is the brand and we pick the text; here the text is
// the brand and the background is ours, so the brand is what has to give way.
//
// Returns the brand colour when it is legible on `on`, and `fallback` when it is not. The
// partner design sets package names and prices in the operator's dark navy, which measures
// 15.59:1 on a white card and is exactly right — but brand_secondary is a SQL-swappable
// column, and the same markup handed a pale brand would render near-invisible text with
// nothing to say it had happened. Decorative use of a brand colour must never be the reason
// a price cannot be read.
export function brandInk(brand, { on = colors.cardBg, fallback = colors.textPrimary, min = 4.5 } = {}) {
  const c = contrastRatio(brand, on)
  return (c != null && c >= min) ? brand : fallback
}

// A brand colour at reduced opacity, as an 8-digit hex.
//
// Written because `brand + '33'` — the obvious inline form — is only correct for a 6-digit
// value. `luminance()` above accepts #rgb and expands it; string concatenation does not, so
// a perfectly valid `#FC0` in the operators table would produce `#FC033`, which React Native
// cannot parse: the wash silently disappears and the tag renders on nothing. The whole
// premise of this module is that brand values are swapped by SQL, so the short form WILL
// arrive eventually and it must not fail silently when it does.
export function withAlpha(hex, alpha = 0.2) {
  let h = String(hex || '').trim().replace(/^#/, '')
  if (h.length === 3) h = h.split('').map(c => c + c).join('')
  if (!/^[0-9a-fA-F]{6}$/.test(h)) return 'transparent'
  const a = Math.round(Math.min(Math.max(alpha, 0), 1) * 255).toString(16).padStart(2, '0')
  return `#${h}${a}`
}
