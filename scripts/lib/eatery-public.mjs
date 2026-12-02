// Which eatery partners may the daily-health checks NAME in the public GitHub issue and in the admin push? Pure text parsing of the
// app source (never an import of app modules: they pull React Native).
// Rule (Berke, 2026-12-02): name a partner only once it is actually visible in the PRODUCTION app, not merely marked active.
//   public = the row came back from the anon key (RLS) AND is_active === true
//            AND EATERY_LIVE is true (the Yeme-Icme section is open)
//            AND the slug is NOT a key of EATERY_GATES (utils/loadEateryPartners.js)
//            AND the slug is NOT in NAME_HOLD.
// Why gated partners are never public: CI reads the flag from main, but main runs ahead of the production OTA, and Actions has no
// EAS credential to read which commit production runs. A flag that is true on main may not be in production yet, so CI cannot prove
// a gated partner is visible. An ungated active partner is visible the moment its row is active (the production app filters
// is_active=true), which the anon read proves.
// Anything this cannot prove (gates unreadable, a gate key missing from NAME_HOLD, EATERY_LIVE not true, a row without
// is_active === true) means NOBODY (or that partner) is public: fail closed to the generic wording.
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

// Slugs that are, or ever were, behind an app gate: never named. Every EATERY_GATES key must be listed here (holdProblems; the
// offline half of scripts/check-eatery-partners.mjs reports a missing one, and publicPartners returns nobody). A slug stays here
// after its gate is removed from main, because main runs ahead of the OTA. Remove a slug only after its production OTA is
// confirmed, with Berke's go.
export const NAME_HOLD = ['crunchy-express']

// -> list of problems (empty = fine): every gate key must be in the hold list. gates = parseGates() result.
export function holdProblems(gates, hold = NAME_HOLD) {
  if (gates === null) return ['EATERY_GATES could not be parsed']
  return Object.keys(gates).filter(k => !hold.includes(k)).map(k => `EATERY_GATES key '${k}' is not in NAME_HOLD (scripts/lib/eatery-public.mjs): add it, or a gated partner could be named before its OTA`)
}

// rows = [{ slug, name, is_active }] exactly as the ANON key returned them -> Map(slug -> raw name) of the public ones.
export function publicPartners(rows, { flagsText, loaderText }, hold = NAME_HOLD) {
  const flags = parseFlags(flagsText)
  const gates = parseGates(loaderText)
  const out = new Map()
  if (flags.EATERY_LIVE !== true || holdProblems(gates, hold).length || !Array.isArray(rows)) return out
  for (const r of rows) {
    if (!r || r.is_active !== true || typeof r.slug !== 'string' || typeof r.name !== 'string') continue
    if (Object.hasOwn(gates, r.slug) || hold.includes(r.slug)) continue
    out.set(r.slug, r.name)
  }
  return out
}
