// Admin "Gizle / Göster" for events (Events 2A). No schema of its own: a hidden event is status 'rejected' with a
// rejection_reason this file writes and recognises, the same storage as the 15/18 Dec hide migrations (20261292,
// 20261301). The Gişe import never re-approves a row, so a hide holds. Organiser events are written by admin RPCs only
// (ev_guard_write), so they never get the switch.

export const HIDE_TAG = 'ADA-GIZLE'
export const HIDE_KINDS = [
  { key: 'iptal', label: 'İptal' },
  { key: 'ertelendi', label: 'Ertelendi' },
  { key: 'diger', label: 'Diğer' },
]
const KIND_LABEL = Object.fromEntries(HIDE_KINDS.map(k => [k.key, k.label]))

// The reasons the hide migrations stored (20261292: 3 rows, 20261301: 1 row). Exact text, nothing looser.
const LEGACY_RE = /^(Left Gişe feed|Gişe page gone), hidden (\d{1,2}) (Dec)$/
const MONTHS = { Dec: 11 }

export function buildHideReason(kind, at, adminId) {
  if (!KIND_LABEL[kind]) throw new Error(`unknown hide kind: ${kind}`)
  if (!(at instanceof Date) || Number.isNaN(at.getTime())) throw new Error('hide time missing')
  if (!adminId) throw new Error('admin id missing')
  return [HIDE_TAG, kind, at.toISOString(), adminId].join('|')
}

// → { kind, label, at (Date|null), by (uuid|null), legacy, text } or null when the reason is not a hide.
export function parseHide(reason, { year = 2026 } = {}) {
  if (typeof reason !== 'string') return null
  const parts = reason.split('|')
  if (parts[0] === HIDE_TAG) {
    if (parts.length !== 4 || !KIND_LABEL[parts[1]]) return null
    const at = new Date(parts[2])
    if (Number.isNaN(at.getTime())) return null
    return { kind: parts[1], label: KIND_LABEL[parts[1]], at, by: parts[3] || null, legacy: false, text: KIND_LABEL[parts[1]] }
  }
  const m = LEGACY_RE.exec(reason)
  if (m) {
    const at = new Date(Date.UTC(year, MONTHS[m[3]], Number(m[2]), 12))
    return { kind: null, label: m[1] === 'Left Gişe feed' ? 'Left Gişe feed' : 'Gişe page gone', at, by: null, legacy: true, text: reason }
  }
  return null
}

export const isHiddenEvent = e => e?.status === 'rejected' && parseHide(e.rejection_reason) != null
export const canHide = e => e?.status === 'approved' && e?.source !== 'organizer'
export const canShow = e => isHiddenEvent(e) && e?.source !== 'organizer'

// A search term made safe for PostgREST ilike inside or=(…): characters that would break the filter syntax go, and
// letters Turkish case/accents make unequal (İ/i/ı/I, ş/s, ç/c, ğ/g, ö/o, ü/u) become the one-character wildcard,
// so "vida" finds "VİDA". The client re-checks with searchMatch, so the wildcard never shows a wrong row.
const FOLD = /[iİıIsŞşSçÇcCğĞgGöÖoOüÜuU]/g
export function searchPattern(q) {
  const clean = String(q ?? '').replace(/[,()"'\\*%:.]/g, ' ').replace(/\s+/g, ' ').trim()
  if (clean.length < 2) return null
  return `*${clean.replace(FOLD, '_').replace(/ /g, '*')}*`
}
export function searchOr(q) {
  const p = searchPattern(q)
  if (!p) return null
  return ['title', 'organizer_name', 'location'].map(c => `${c}.ilike."${p}"`).join(',')
}

// Approved: upcoming soonest first, then past most recent first. `now` is ms.
export function splitByDate(rows, now) {
  const start = e => Date.parse(e.start_date)
  const up = rows.filter(e => !(start(e) < now)).sort((a, b) => start(a) - start(b))
  const past = rows.filter(e => start(e) < now).sort((a, b) => start(b) - start(a))
  return { up, past }
}

// Gizlenen: newest hide first.
export function sortHidden(rows) {
  const at = e => parseHide(e.rejection_reason)?.at?.getTime() ?? 0
  return [...rows].sort((a, b) => at(b) - at(a) || String(a.id).localeCompare(String(b.id)))
}
