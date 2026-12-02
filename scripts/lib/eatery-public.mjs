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

// `export const EATERY_GATES = { 'crunchy-express': CRUNCHY_EXPRESS }` -> { 'crunchy-express': 'CRUNCHY_EXPRESS' }.
// null (not found / anything else) = fail closed: the body is split on TOP-LEVEL commas and EVERY non-empty entry must be exactly
// `'<slug>': <NAME>` with <NAME>_LIVE in FLAG_KEYS and no repeated slug. An entry this cannot read (`!X`, `A && B`, `...SPREAD`,
// a nested object) would otherwise leave its slug ungated, i.e. public, while the app hides it.
export function parseGates(loaderText) {
  const code = stripComments(loaderText)
  const head = code.match(/export\s+const\s+EATERY_GATES\s*=\s*\{/)
  if (!head) return null
  const start = head.index + head[0].length
  const entries = []
  let depth = 0, quote = null, from = start, end = -1
  for (let i = start; i < code.length && end < 0; i++) {
    const c = code[i]
    if (quote) { if (c === '\\') i++; else if (c === quote) quote = null; continue }
    if (c === "'" || c === '"' || c === '`') quote = c
    else if (c === '{' || c === '(' || c === '[') depth++
    else if (c === ')' || c === ']') depth--
    else if (c === '}') { if (depth === 0) end = i; else depth-- }
    else if (c === ',' && depth === 0) { entries.push(code.slice(from, i)); from = i + 1 }
  }
  if (end < 0 || quote) return null
  entries.push(code.slice(from, end))
  const out = {}
  for (const e of entries) {
    if (!e.trim()) continue
    const m = e.match(/^\s*(['"])([a-z0-9][a-z0-9-]*)\1\s*:\s*([A-Z][A-Z0-9_]*)\s*$/)
    if (!m || !FLAG_KEYS.includes(`${m[3]}_LIVE`) || Object.hasOwn(out, m[2])) return null
    out[m[2]] = m[3]
  }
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
