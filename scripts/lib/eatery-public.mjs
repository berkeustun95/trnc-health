// Which eatery partners can a logged-out visitor of the PRODUCTION app see? Used by the daily-health checks to decide whether a
// partner may be NAMED in the public issue / the push (a name for a hidden partner would leak it). Pure text parsing of the same
// source the guard already reads, never an import of app modules (they pull React Native).
//   public = the row came back from the anon key (RLS) AND is_active
//            AND EATERY_LIVE is true (the Yeme-İçme section is open)
//            AND the partner is not held back by an EATERY_GATES entry (utils/loadEateryPartners.js): a gate maps a slug to
//                the app flag NAME (CRUNCHY_EXPRESS), which in a production build is <NAME>_LIVE in constants/flags.js
//                (constants/redesign.js: `X = X_LIVE || dev || Preview`).
// Anything this cannot prove (a flag missing or not true/false, a gate naming an unknown flag, a row without is_active === true)
// means NOT public: fail closed to the generic wording.
export const stripComments = s => s.replace(/\/\*[\s\S]*?\*\//g, ' ').replace(/(^|[^:])\/\/.*$/gm, '$1')

export const FLAG_KEYS = ['EATERY_LIVE', 'CRUNCHY_EXPRESS_LIVE']

export function parseFlags(flagsText, keys = FLAG_KEYS) {
  const code = stripComments(flagsText)
  const out = {}
  for (const k of keys) {
    const m = code.match(new RegExp(`^export\\s+const\\s+${k}\\s*=\\s*(true|false)\\b`, 'm'))
    if (m) out[k] = m[1] === 'true'
  }
  return out
}

// `export const EATERY_GATES = { 'crunchy-express': CRUNCHY_EXPRESS }` -> { 'crunchy-express': 'CRUNCHY_EXPRESS' } | null (not found)
export function parseGates(loaderText) {
  const m = stripComments(loaderText).match(/export\s+const\s+EATERY_GATES\s*=\s*\{([^}]*)\}/)
  if (!m) return null
  const out = {}
  for (const x of m[1].matchAll(/(?:^|,)\s*(['"]?)([A-Za-z0-9_-]+)\1\s*:\s*([A-Za-z0-9_]+)\s*(?=,|$)/g)) out[x[2]] = x[3]
  return out
}

// rows = [{ slug, name, is_active }] exactly as the ANON key returned them -> Map(slug -> raw name) of the public ones.
export function publicPartners(rows, { flagsText, loaderText }) {
  const flags = parseFlags(flagsText)
  const gates = parseGates(loaderText)
  const out = new Map()
  if (flags.EATERY_LIVE !== true || gates === null || !Array.isArray(rows)) return out
  for (const r of rows) {
    if (!r || r.is_active !== true || typeof r.slug !== 'string' || typeof r.name !== 'string') continue
    if (Object.hasOwn(gates, r.slug)) {
      const flag = `${gates[r.slug]}_LIVE`
      if (!FLAG_KEYS.includes(flag) || flags[flag] !== true) continue
    }
    out.set(r.slug, r.name)
  }
  return out
}
