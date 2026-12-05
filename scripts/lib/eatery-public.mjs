// Which eatery partners may the daily-health checks NAME in the public GitHub issue and in the admin push? Pure text parsing of the
// app source (never an import of app modules: they pull React Native).
// Rule (Berke, 2026-12-02): name a partner only once it is actually visible in the PRODUCTION app, not merely marked active.
//   public = the row came back from the anon key (RLS) AND is_active === true
//            AND EATERY_LIVE is true (the Yeme-Icme section is open)
//            AND the slug is NOT in NAME_HOLD
//            AND, if the slug is a key of EATERY_GATES (utils/loadEateryPartners.js): it is in NAME_SHIPPED AND its gate's
//                <NAME>_LIVE flag is true on main.
// Why a gated partner needs NAME_SHIPPED: CI reads the flag from main, but main runs ahead of the production OTA, and Actions has no
// EAS credential to read which commit production runs. A flag that is true on main may not be in production yet, so CI cannot prove
// a gated partner is visible; NAME_SHIPPED is the human confirmation (Berke's go) that its OTA is out. An ungated active partner is visible the moment its row is active (the production app filters
// is_active=true), which the anon read proves.
// Anything this cannot prove (gates unreadable, a gate key in neither list or in both, EATERY_LIVE not true, a row without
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

// Every EATERY_GATES key must be in exactly one of these two lists (holdProblems; the offline half of
// scripts/check-eatery-partners.mjs reports a slug in neither or both, and publicPartners then returns nobody).
// NAME_HOLD: gated slugs whose launch is NOT yet confirmed in production: never named. A slug stays here after its gate is
//   removed from main, because main runs ahead of the OTA.
// NAME_SHIPPED: gated slugs whose launch IS confirmed in the production app; named while their gate flag stays true on main.
//   Move a slug from NAME_HOLD to NAME_SHIPPED only after its production OTA is confirmed, with Berke's go, and say which.
//   crunchy-express: CRUNCHY_EXPRESS_LIVE flipped in 60238730 (2026-10-22), live in production since; Berke's go 2026-12-02.
export const NAME_HOLD = []
export const NAME_SHIPPED = ['crunchy-express']

// -> list of problems (empty = fine). gates = parseGates() result.
export function holdProblems(gates, hold = NAME_HOLD, shipped = NAME_SHIPPED) {
  if (gates === null) return ['EATERY_GATES could not be parsed']
  const both = hold.filter(k => shipped.includes(k)).map(k => `'${k}' is in both NAME_HOLD and NAME_SHIPPED (scripts/lib/eatery-public.mjs)`)
  const missing = Object.keys(gates).filter(k => !hold.includes(k) && !shipped.includes(k)).map(k => `EATERY_GATES key '${k}' is in neither NAME_HOLD nor NAME_SHIPPED (scripts/lib/eatery-public.mjs): add it to NAME_HOLD, or a gated partner could be named before its OTA`)
  return [...both, ...missing]
}

// -> problems: a NAME_SHIPPED slug whose gate flag is not true on main. A shipped partner turned dark must go back to NAME_HOLD
// (and needs Berke's go again to return), or turning the flag back on on main alone, before its OTA, would name a hidden partner.
export function shippedProblems(gates, flags, shipped = NAME_SHIPPED) {
  if (gates === null) return ['EATERY_GATES could not be parsed']
  return shipped.filter(k => Object.hasOwn(gates, k) && flags[`${gates[k]}_LIVE`] !== true).map(k => `NAME_SHIPPED slug '${k}' has its gate flag ${gates[k]}_LIVE not true on main: move it back to NAME_HOLD (scripts/lib/eatery-public.mjs)`)
}

// rows = [{ slug, name, is_active }] exactly as the ANON key returned them -> Map(slug -> raw name) of the public ones.
export function publicPartners(rows, { flagsText, loaderText }, hold = NAME_HOLD, shipped = NAME_SHIPPED) {
  const flags = parseFlags(flagsText)
  const gates = parseGates(loaderText)
  const out = new Map()
  if (flags.EATERY_LIVE !== true || holdProblems(gates, hold, shipped).length || !Array.isArray(rows)) return out
  for (const r of rows) {
    if (!r || r.is_active !== true || typeof r.slug !== 'string' || typeof r.name !== 'string') continue
    if (hold.includes(r.slug)) continue
    if (Object.hasOwn(gates, r.slug) && !(shipped.includes(r.slug) && flags[`${gates[r.slug]}_LIVE`] === true)) continue
    out.set(r.slug, r.name)
  }
  return out
}

// Actions logs are public. A partner's slug may be printed only if the production app shows it (pub = publicPartners());
// every other slug (inactive, gated, held, or the public list unreadable = empty pub) prints as "partner #N", numbered in order
// of first mention within this run. Never a hash: slugs are short and guessable.
export function partnerLabel(pub = new Map()) {
  const seen = new Map()
  const label = slug => {
    if (pub.has(slug)) return slug
    if (!seen.has(slug)) seen.set(slug, `partner #${seen.size + 1}`)
    return seen.get(slug)
  }
  label.isPublic = slug => pub.has(slug)
  return label
}
