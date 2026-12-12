// Admin global search (components/admin/GlobalSearch.js): read-only over Users, Partners and Reports. Pure row/match helpers and the
// three reads. English only. No writes, no storage: the query and its results live in AdminScreen state and nowhere else.
// Reports are read from content_reports directly (newest first); reporter_id is never selected or filtered, and nobody is found by
// who reported or who wrote the content.
import { supabase } from '../lib/supabase'
import { MIN_QUERY, findUsers, userName, nameLabel, roleLabel, famagustaDate } from './adminUsers'
import { MODULE_LIVE, loadDirectory, buildSections, partnerStatus } from './adminPartners'
import { TYPE_LABELS, REASON_LABELS } from './adminReports'
import { matchesSearch } from './adminPartners'

export const GROUP_MAX = 8
const REPORT_READ = GROUP_MAX + 1
const REPORT_COLUMNS = 'id, content_type, content_id, reason, status, created_at, details'
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

// The trimmed query when it is long enough to search, else null.
export const searchQuery = q => {
  const t = String(q ?? '').trim()
  return t.length >= MIN_QUERY ? t : null
}

// ─── Users ──────────────────────────────────────────────────────────────────

// What a Users row shows: name, full email (null = nothing), role, Blocked badge.
export const userRow = u => ({ name: nameLabel(u), named: !!userName(u), email: u.email ?? null, role: roleLabel(u.role), blocked: u.blocked === true })

// The reply of findUsers (up to 25): the first 8, and whether there is more than 8 (only then a "See more" link is offered).
export const userHits = list => ({ rows: list.slice(0, GROUP_MAX), more: list.length > GROUP_MAX })

// ─── Partners ───────────────────────────────────────────────────────────────

const KIND_LABELS = {
  eatery: 'Eatery', dealer: 'Car dealer', towing: 'Towing', driving_school: 'Driving school', estate_agency: 'Estate agency',
  hotel: 'Hotel', dovec: 'Developer', north_houses: 'Holiday homes', alasia_dorm: 'Dorm', velesbit: 'Home banner',
  home_services: 'Home services', pets: 'Pets',
}
export const kindLabel = kind => KIND_LABELS[kind] ?? 'Partner'

// The Partners tab's own filter (buildSections, pill All): total = exactly what that tab lists for this query.
export function partnerHits(rows, q, nowMs = Date.now()) {
  const all = buildSections(rows, { pill: 'all', query: q, flags: MODULE_LIVE, nowMs }).flatMap(sec => sec.data)
  return {
    total: all.length,
    rows: all.slice(0, GROUP_MAX).map(r => ({
      key: `${r.kind}:${r.ref ?? ''}`, name: r.name, type: kindLabel(r.kind), visible: partnerStatus(r, MODULE_LIVE, nowMs).visible === true,
    })),
  }
}
export const partnerVisibleText = visible => (visible ? 'Visible in app' : 'Hidden')

// ─── Reports ────────────────────────────────────────────────────────────────

const STATUS_LABELS = { pending: 'Pending', dismissed: 'Kept', actioned: 'Removed' }

// What a Reports row shows. pending = the only kind that opens the Reports tab. No ids in anything returned for display.
export function reportRow(r) {
  const details = typeof r.details === 'string' ? r.details.split('\n').map(l => l.trim()).find(l => l) ?? '' : ''
  return {
    id: r.id,
    type: TYPE_LABELS[r.content_type] ?? 'Content',
    reason: REASON_LABELS[r.reason] ?? r.reason ?? '',
    status: STATUS_LABELS[r.status] ?? '',
    date: famagustaDate(r.created_at),
    details,
    pending: r.status === 'pending',
    contentType: r.content_type,
    contentId: r.content_id,
  }
}

// PostgREST turns * into a wildcard, so it is stripped; \ % _ are escaped for ILIKE.
export const likeNeedle = q => String(q ?? '').replace(/\*/g, '').trim()
export const likePattern = needle => `%${needle.replace(/[\\%_]/g, c => `\\${c}`)}%`

// The match set of the server's search (admin_global_search), minus reporter and author. A list of [column, op, value].
export function reportFilters(q) {
  const out = []
  const needle = likeNeedle(q)
  if (needle.length >= MIN_QUERY) {
    const pat = likePattern(needle)
    out.push(['reason', 'ilike', pat], ['details', 'ilike', pat])
    // The labels the rows show ("False info", "Review") are searchable too: a label hit becomes an exact .in() on the stored key.
    const reasons = Object.keys(REASON_LABELS).filter(k => matchesSearch(REASON_LABELS[k], needle))
    if (reasons.length) out.push(['reason', 'in', reasons])
    const types = Object.keys(TYPE_LABELS).filter(k => matchesSearch(TYPE_LABELS[k], needle))
    if (types.length) out.push(['content_type', 'in', types])
  }
  if (UUID.test(String(q).trim())) out.push(['id', 'eq', String(q).trim()], ['content_id', 'eq', String(q).trim()])
  return out
}

// Newest first, then id; one row per report; 8 of them, and whether more than 8 distinct matches came back.
export function mergeReports(lists) {
  const byId = new Map()
  for (const list of lists) for (const r of list) if (r && r.id != null && !byId.has(r.id)) byId.set(r.id, r)
  const all = [...byId.values()].sort((a, b) => String(b.created_at).localeCompare(String(a.created_at)) || String(a.id).localeCompare(String(b.id)))
  return { rows: all.slice(0, GROUP_MAX), more: all.length > GROUP_MAX }
}

// ─── Reads: each answers { ok: true, ... } | { ok: false }, never throws ────────────────────────────────────────────

export async function searchUsers(q) {
  const res = await findUsers(q)
  return res.ok ? { ok: true, ...userHits(res.data) } : { ok: false }
}

export async function searchPartners(q, nowMs = Date.now()) {
  const res = await loadDirectory()
  return res.rows ? { ok: true, ...partnerHits(res.rows, q, nowMs) } : { ok: false }
}

export async function searchReports(q) {
  try {
    const filters = reportFilters(q)
    if (filters.length === 0) return { ok: true, rows: [], more: false }
    const replies = await Promise.all(filters.map(([col, op, val]) => {
      const base = supabase.from('content_reports').select(REPORT_COLUMNS)
      return (op === 'ilike' ? base.ilike(col, val) : op === 'in' ? base.in(col, val) : base.eq(col, val)).order('created_at', { ascending: false }).limit(REPORT_READ)
    }))
    if (replies.some(r => !r || r.error || !Array.isArray(r.data))) return { ok: false }
    const { rows, more } = mergeReports(replies.map(r => r.data))
    return { ok: true, rows: rows.map(reportRow), more }
  } catch { return { ok: false } }
}

// The three groups, independent: one failing never hides the others.
export async function runSearch(q) {
  const safe = async fn => { try { return await fn() } catch { return { ok: false } } }
  const [users, partners, reports] = await Promise.all([safe(() => searchUsers(q)), safe(() => searchPartners(q)), safe(() => searchReports(q))])
  return { q, users, partners, reports }
}
