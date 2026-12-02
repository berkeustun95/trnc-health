// The JS twin of public.data_job_item_name(text) in supabase/migrations/20261253_daily_health_item_names.sql: both must return
// IDENTICAL output for every input (scripts/test-health-item-name-parity.mjs asserts it on fixtures and a seeded fuzz).
// Why: a partner's display name is typed by a partner, and daily-health copies it into a public GitHub issue and an admin push.
// Integer code-point comparisons only (no \p{L}, no locale classes). Pure; no imports.
export const NAME_MAX = 30
export const RAW_MAX = 200

// code point ranges that become a space (inclusive), above ASCII. Hex in the order of the brief.
const SPACE_RANGES = [
  [0x80, 0xa0], [0xad, 0xad], [0x34f, 0x34f], [0x61c, 0x61c], [0x115f, 0x1160], [0x17b4, 0x17b5], [0x180b, 0x180f],
  [0x2000, 0x200f], [0x2028, 0x202f], [0x205f, 0x206f], [0x3000, 0x3000], [0x3164, 0x3164], [0xfe00, 0xfe0f], [0xfe50, 0xfe6f],
  [0xfeff, 0xfeff], [0xff00, 0xffef], [0xfff0, 0xffff], [0xe000, 0xf8ff], [0x1d173, 0x1d17a], [0xe0000, 0xe0fff], [0xf0000, 0x10ffff],
]
const isDigit = c => c >= 48 && c <= 57
const isKept = c => (c >= 65 && c <= 90) || (c >= 97 && c <= 122) || isDigit(c) || c === 38 || c === 39 || c === 44
const becomesSpace = (c, next) => {
  if (c < 128) {
    if (isKept(c)) return false
    if (c === 45) return next !== undefined && isDigit(next)
    return true
  }
  for (const [a, b] of SPACE_RANGES) if (c >= a && c <= b) return true
  return false
}

export const cleanItemName = raw => {
  if (typeof raw !== 'string') return null
  const cps = Array.from(raw).slice(0, RAW_MAX)
  let out = ''
  let last = true
  for (let i = 0; i < cps.length; i++) {
    const c = cps[i].codePointAt(0)
    const next = i + 1 < cps.length ? cps[i + 1].codePointAt(0) : undefined
    if (becomesSpace(c, next)) {
      if (!last) { out += ' '; last = true }
    } else {
      out += cps[i]
      last = false
    }
  }
  out = out.replace(/ +$/, '')
  if (out === '') return null
  const cp = Array.from(out)
  if (cp.length > NAME_MAX) return cp.slice(0, NAME_MAX - 1).join('').replace(/ +$/, '') + '…'
  return out
}
