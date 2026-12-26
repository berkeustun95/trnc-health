import { isOptionalFontUsable } from './optionalFonts'

// Literata for ADA's OWN headings, never for names, prices or partner text. Used at render time:
// style={[s.title, headingFace(lang)]}. null keeps the style's own family: Arabic, Persian (the
// vendored file has no Arabic script), an unknown language, or a font that did not load.
const LITERATA = { fontFamily: 'Literata_600SemiBold' }
const LANGS = new Set(['Turkish', 'English', 'Russian', 'Greek', 'German', 'French', 'Spanish'])

export const headingFace = lang =>
  (LANGS.has(lang) && isOptionalFontUsable(LITERATA.fontFamily) ? LITERATA : null)
