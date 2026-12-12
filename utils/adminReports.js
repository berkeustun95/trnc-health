// Admin Reports tab (components/admin/ReportsQueue.js): grouping, filter pills, counts, the Cyprus-midnight cut for "decided today",
// error texts, the push texts, and the Undo hold that sits between a tap and the admin_moderate_report call. English only.
import { supabase } from '../lib/supabase'
import { notifyUser } from './adminNotify'
import { REASON_LABELS, CONTENT_TABLE, AUTHOR_COL, AUTHOR_VIA_RPC, TEXT_COL, EXTRA_COLS } from './reportContent'

export { REASON_LABELS }

export const HOLD_MS = 5000

export const TYPE_LABELS = { review: 'Review', question: 'Question', answer: 'Answer', facility: 'Facility', place: 'Place', profile: 'Profile', message: 'Message', vehicle: 'Vehicle', listing: 'Listing' }

// Filter pills (Berke, 2026-12-10). null = every type; facility, place and profile are only under All.
export const PILLS = [
  { key: 'all', label: 'All', types: null },
  { key: 'review', label: 'Review', types: ['review', 'question', 'answer'] },
  { key: 'ad', label: 'Ad', types: ['listing', 'vehicle'] },
  { key: 'message', label: 'Message', types: ['message'] },
]

export const TYPE_ICONS = { review: 'star-outline', question: 'help-circle-outline', answer: 'chatbubble-ellipses-outline', message: 'mail-outline', listing: 'pricetag-outline', vehicle: 'car-outline', facility: 'business-outline', place: 'location-outline', profile: 'person-outline' }

export const itemKey = r => `${r.content_type}:${r.content_id}`

// One item per reported content, oldest first. Rows may carry extra fields (reporterName ...); they are kept on item.reports.
export function groupReports(rows) {
  const byKey = new Map()
  for (const r of rows ?? []) {
    const key = itemKey(r)
    if (!byKey.has(key)) byKey.set(key, { key, contentType: r.content_type, contentId: r.content_id, content: null, reports: [] })
    byKey.get(key).reports.push(r)
  }
  const items = [...byKey.values()]
  for (const it of items) it.reports.sort((a, b) => String(a.created_at).localeCompare(String(b.created_at)))
  return items.sort((a, b) => String(a.reports[0].created_at).localeCompare(String(b.reports[0].created_at)))
}

export function filterItems(items, pillKey) {
  const pill = PILLS.find(p => p.key === pillKey) ?? PILLS[0]
  return pill.types ? items.filter(it => pill.types.includes(it.contentType)) : items
}

export const pillCounts = items => Object.fromEntries(PILLS.map(p => [p.key, filterItems(items, p.key).length]))

// ─── Counts ─────────────────────────────────────────────────────────────────

// Items, not rows. null = could not be checked: a failed read, or fewer rows received than the exact count (the server caps
// the rows it returns), is never a number.
function distinctItems(res) {
  if (!res || res.error || !Array.isArray(res.data)) return null
  if (typeof res.count === 'number' && res.data.length < res.count) return null
  return groupReports(res.data)
}

// Read tickets: every count that reaches the shell carries the ticket taken when its read STARTED (a live update takes one when it
// happens), and the shell keeps a count only if its ticket is not older than the last one it applied. So an older read can never
// overwrite a newer count, whatever order the reads resolve in.
let readTicket = 0
export const nextReadSeq = () => ++readTicket
export function countApplier(set) {
  let last = 0
  return (value, seq) => { if (seq < last) return; last = seq; set(value) }
}

// A read is judged against what was true when it STARTED: a decision held, in flight, or confirmed after that moment may be an item
// the read saw as pending. Counting a result "now" would let a read that began before the decision push a stale count after it settled.
// A key confirmed BEFORE the read started is not excluded, so a new report on the same content after a decision still shows.
const CONFIRMED_KEEP_MS = 120000
let commitSeq = 0
const confirmedAt = new Map()   // key -> { seq, at }
function snapshotReads() { return { seq: commitSeq } }
function noteConfirmed(key) {
  const now = Date.now()
  for (const [k, v] of confirmedAt) if (now - v.at > CONFIRMED_KEEP_MS) confirmedAt.delete(k)
  confirmedAt.set(key, { seq: ++commitSeq, at: now })
}
const staleForRead = (snap, key) => isDecisionOpen(key) || (confirmedAt.get(key)?.seq ?? 0) > snap.seq

// { count, oldestAt } of the pending items, or null. The ONE read behind the tab-bar badge and the Home count. Items decided around
// the read are left out (see staleForRead), so nothing is subtracted by the caller.
export async function loadPendingItems() {
  try {
    const snap = snapshotReads()
    const res = await supabase.from('content_reports').select('content_type, content_id, created_at', { count: 'exact' }).eq('status', 'pending')
    const all = distinctItems(res)
    if (!all) return null
    const items = all.filter(it => !staleForRead(snap, it.key))
    return { count: items.length, oldestAt: items.length ? items[0].reports[0].created_at : null }
  } catch { return null }
}

// The instant of 00:00 Cyprus time today. Intl pattern and fixed UTC+3 fallback as nicosiaDate (constants/eatery.js); Asia/Famagusta
// shares Europe/Nicosia's offsets, and Europe/Nicosia is the zone that file already relies on.
let partsFmt = null
function cyprusParts(ms) {
  try {
    partsFmt = partsFmt || new Intl.DateTimeFormat('en-GB', { timeZone: 'Europe/Nicosia', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23' })
    const p = Object.fromEntries(partsFmt.formatToParts(new Date(ms)).map(x => [x.type, Number(x.value)]))
    if ([p.year, p.month, p.day, p.hour, p.minute, p.second].every(Number.isFinite)) return p
  } catch { /* fixed offset below */ }
  return null
}
export function cyprusMidnight(now = new Date()) {
  const ms = now.getTime()
  const p = cyprusParts(ms)
  if (!p) {
    const d = new Date(ms + 3 * 3600 * 1000)
    return new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()) - 3 * 3600 * 1000)
  }
  const wallOf = q => Date.UTC(q.year, q.month - 1, q.day, q.hour, q.minute, q.second)
  const sinceMidnight = ((p.hour * 60 + p.minute) * 60 + p.second) * 1000
  const localMidnight = wallOf(p) - sinceMidnight   // local midnight written as if it were UTC
  // The offset AT midnight, not now: on a summer-time change day the two differ.
  let at = localMidnight - (wallOf(p) - Math.floor(ms / 1000) * 1000)
  const q = cyprusParts(at)
  if (q) at = localMidnight - (wallOf(q) - at)
  return new Date(at)
}

// { kept, removed } of the items decided today (all admins), or null. One item = distinct content_type:content_id of the non-pending
// reports resolved since midnight, counted by its latest resolved_at: 'dismissed' = kept (Keep, restore), 'actioned' = removed.
export async function loadDecidedToday(now = new Date()) {
  try {
    const res = await supabase.from('content_reports').select('content_type, content_id, status, resolved_at', { count: 'exact' })
      .neq('status', 'pending').gte('resolved_at', cyprusMidnight(now).toISOString())
    if (!res || res.error || !Array.isArray(res.data)) return null
    if (typeof res.count === 'number' && res.data.length < res.count) return null
    const latest = new Map()
    for (const r of res.data) {
      const key = itemKey(r)
      const prev = latest.get(key)
      if (!prev || String(r.resolved_at) > String(prev.resolved_at)) latest.set(key, r)
    }
    let kept = 0, removed = 0
    for (const r of latest.values()) { if (r.status === 'dismissed') kept++; else if (r.status === 'actioned') removed++ }
    return { kept, removed }
  } catch { return null }
}

// The age wording of the card and of "Oldest waiting".
export function ageText(iso) {
  const mins = Math.max(0, Math.floor((Date.now() - new Date(iso).getTime()) / 60000))
  if (mins < 60) return `${mins}m ago`
  const hrs = Math.floor(mins / 60)
  if (hrs < 24) return `${hrs}h ago`
  return `${Math.floor(hrs / 24)}d ago`
}

// How long the oldest item has waited, against the 24 h SLA: '40 min', '26 h', '3 d' (hours kept up to 47 h).
export function waitText(iso) {
  const mins = Math.max(0, Math.floor((Date.now() - new Date(iso).getTime()) / 60000))
  if (mins < 60) return `${mins} min`
  const hrs = Math.floor(mins / 60)
  if (hrs < 48) return `${hrs} h`
  return `${Math.floor(hrs / 24)} d`
}

// The most-reported reason, plus " +N" for the N other reasons (ties: the one reported first).
function reasonParts(item) {
  const count = new Map()
  for (const r of item.reports) count.set(r.reason, (count.get(r.reason) ?? 0) + 1)
  const [top] = [...count.entries()].reduce((best, e) => (e[1] > best[1] ? e : best))
  return { label: REASON_LABELS[top] ?? top, more: count.size - 1 }
}
export function reasonPill(item) {
  const { label, more } = reasonParts(item)
  return `${label}${more > 0 ? ` +${more}` : ''}`
}
export function reasonSpoken(item) {
  const { label, more } = reasonParts(item)
  return more > 0 ? `${label} and ${more} other reason${more > 1 ? 's' : ''}` : label
}

// ─── What the card shows ────────────────────────────────────────────────────

// A car reads "Toyota Corolla 2018 — <description>"; a Bandabuliya listing "<title> — <description>".
export function itemText(item) {
  const c = item.content
  if (!c) return ''
  if (item.contentType === 'vehicle') return [`${c.make} ${c.model} ${c.year}`, c.description].filter(Boolean).join(' — ')
  if (item.contentType === 'listing') return [c.title, c.description].filter(Boolean).join(' — ')
  return c[TEXT_COL[item.contentType]] ?? ''
}

export const isAutoHidden = item => !!item.content?.hidden_at && item.content?.hidden_reason === 'auto_reports'

// Status chips, read-only text. tone 'danger' = something is hidden or gone.
export function itemChips(item) {
  const c = item.content
  const chips = []
  if (!c) return [{ label: 'Content gone', tone: 'danger' }]
  if (item.contentType === 'profile') chips.push({ label: 'Profile', tone: 'neutral' })
  if (c.hidden_at) chips.push({ label: c.hidden_reason === 'auto_reports' ? 'Auto-hidden' : 'Hidden', tone: 'danger' })
  if (c.deleted_at) chips.push({ label: item.contentType === 'listing' ? 'Deleted by seller' : 'Withdrawn by sender', tone: 'neutral' })
  return chips
}

export const authorIdOf = item => {
  const c = item.content
  if (!c) return null
  if (item.contentType === 'profile') return null
  const col = AUTHOR_COL[item.contentType]
  return c[col] ?? null
}

// Who wrote it, for the card: { text, fallback } (fallback = a stand-in, not a real name). names: Map id -> { full_name, display_name }, or null when the name read failed.
export function authorLabel(item, names) {
  const c = item.content
  const fb = text => ({ text, fallback: true })
  if (!c) return fb('Deleted account')
  if (c.authorUnresolved) return fb('Seller unknown')
  const id = item.contentType === 'profile' ? item.contentId : authorIdOf(item)
  if (!id) {
    if (item.contentType === 'vehicle') return fb('Dealer listing')
    if (item.contentType === 'facility' || item.contentType === 'place') return fb('No owner on record')
    return fb('Deleted account')
  }
  const p = names?.get(id)
  if (names === null) return item.contentType === 'profile' && c.display_name ? { text: c.display_name, fallback: false } : fb('Name unavailable')
  if (!p) return fb('Deleted account')
  const name = p.full_name || p.display_name
  return name ? { text: name, fallback: false } : fb('No name set')
}

// Remove: the content exists, is not a profile (no hidden state), is not withdrawn, and is not already hidden by an admin.
// Auto-hidden content stays removable: that is how an admin agrees with the reporters and closes the report.
export const canRemove = item => !!item.content && item.contentType !== 'profile' && !item.content.deleted_at
  && (!item.content.hidden_at || isAutoHidden(item))
// Remove and block author: not where the old tab hid Ban (facility, place, profile, no owner, missing content, unresolved seller).
export const canBlock = item => !!item.content && !['facility', 'place', 'profile'].includes(item.contentType)
  && !item.content.authorUnresolved && !!authorIdOf(item)

// ─── Decisions ──────────────────────────────────────────────────────────────

// Keep: an auto-hidden item is shown again (restore, the seller gets "visible again"); anything else just clears the reports.
export const keepAction = item => (isAutoHidden(item) && item.contentType !== 'profile' ? 'restore' : 'dismiss')

export const BAN_DURATIONS = [{ key: '7d', label: '7 days' }, { key: '30d', label: '30 days' }, { key: 'permanent', label: 'Permanent' }]

const PROVIDER_LOCKED_TEXT = 'This author is a business account (provider or organiser). Blocking is locked for these accounts. Nothing was changed.'
const ERROR_TEXT = {
  NOT_ADMIN: 'You are not signed in as an admin, so nothing was saved.',
  BAD_ACTION: 'The app sent a request the server did not understand. Nothing was changed.',
  BAD_DURATION: 'The app sent a request the server did not understand. Nothing was changed.',
  NOT_FOUND: 'This report no longer exists. Nothing was changed. Pull down to refresh.',
  ALREADY_RESOLVED: 'Another admin already decided this one. The list has been reloaded.',
  UNSUPPORTED_TYPE: 'This kind of content cannot be removed here. Choose Keep to clear the report. Nothing was changed.',
  CONTENT_GONE: 'The content no longer exists, so it cannot be removed or shown again. Choose Keep to clear the report. Nothing was changed.',
  NO_AUTHOR: 'This content has no author on record, so nobody can be blocked. Nothing was changed.',
  SELF: 'You cannot block yourself. Nothing was changed.',
  ADMIN: 'This author is an admin and cannot be blocked. Nothing was changed.',
  GUEST_TARGET: 'This author is a guest account and cannot be blocked. Nothing was changed.',
  PROVIDER_LOCKED: PROVIDER_LOCKED_TEXT,
}
const UNCONFIRMED = 'Could not confirm this was saved, so the card is back in the list. Pull down to refresh to check.'
const CODES = ['NOT_ADMIN', 'BAD_ACTION', 'BAD_DURATION', 'NOT_FOUND', 'ALREADY_RESOLVED', 'UNSUPPORTED_TYPE', 'CONTENT_GONE', 'NO_AUTHOR', 'SELF', 'ADMIN', 'GUEST_TARGET', 'PROVIDER_LOCKED']

// The refusal code carried in a Postgres error message, or null (network error, anything unknown).
export function refusalCode(error) {
  const msg = String(error?.message ?? error ?? '')
  return CODES.find(c => new RegExp(`(^|[^A-Z_])${c}([^A-Z_]|$)`).test(msg)) ?? null
}
export const errorText = code => ERROR_TEXT[code] ?? UNCONFIRMED

// notify kind (from the RPC) -> the text keys notifyUser localizes to the author's language. null = send nothing.
// 'banned' is the notice the old Ban author button sent: plain text, as it always was.
export function pushFor(notify, contentType, banDuration) {
  if (notify === 'hidden') return { title: 'notifListingHiddenTitle', body: 'notifListingHiddenBody' }
  if (notify === 'removed') return { title: 'notifContentRemovedTitle', body: 'notifContentRemovedBody' }
  if (notify === 'restored') return { title: 'notifListingVisibleTitle', body: 'notifListingVisibleBody' }
  if (notify === 'banned') {
    const days = banDuration === '7d' ? 7 : banDuration === '30d' ? 30 : null
    return {
      title: 'Posting suspended',
      body: days
        ? `Your ${contentType} was removed and you cannot post or send messages for ${days} days. If you think this is a mistake, email info@getadaapp.com.`
        : `Your ${contentType} was removed and you can no longer post or send messages. If you think this is a mistake, email info@getadaapp.com.`,
    }
  }
  return null
}

// { ok: true, data } | { ok: false, code, message }. Never throws.
export async function moderateReport(reportId, action, banDuration) {
  try {
    const { data, error } = await supabase.rpc('admin_moderate_report', {
      p_report_id: reportId, p_action: action, p_ban_duration: action === 'remove_ban' ? banDuration : null,
    })
    if (error) { const code = refusalCode(error); return { ok: false, code, message: errorText(code) } }
    if (!data || typeof data !== 'object') return { ok: false, code: null, message: UNCONFIRMED }
    return { ok: true, data }
  } catch { return { ok: false, code: null, message: UNCONFIRMED } }
}

// Old Reports tab Remove / Restore / Dismiss / Ban author: one atomic admin_moderate_report call and the same notice as
// the new tab, without the Undo hold. { ok: true } | { ok: false, message }. action: 'hide' | 'restore' | 'dismiss' |
// 'remove_ban'; days (7, 30 or null = permanent) is read only for remove_ban. A notice failure never undoes a decision.
// The shared sentences tell the new queue's admin to choose Keep or pull down; this tab has neither, so these differ.
const OLD_TAB_TEXT = {
  UNSUPPORTED_TYPE: 'This kind of content cannot be removed here. Choose Dismiss to clear the report. Nothing was changed.',
  CONTENT_GONE: 'The content no longer exists, so it cannot be removed. Choose Dismiss to clear the report. Nothing was changed.',
  NOT_FOUND: 'This report no longer exists. Nothing was changed. The list has been reloaded.',
}
const OLD_TAB_TEXT_ACTION = {
  UNSUPPORTED_TYPE: 'This kind of content cannot be removed or shown again here. Choose Dismiss to clear the report. Nothing was changed.',
  CONTENT_GONE: 'The content no longer exists, so it cannot be removed or shown again. Choose Dismiss to clear the report. Nothing was changed.',
  NOT_FOUND: OLD_TAB_TEXT.NOT_FOUND,
}
const OLD_TAB_TEXT_UNCONFIRMED = 'Could not confirm the ban was saved. The list has been reloaded: if the report is gone, the ban was saved.'
const OLD_TAB_TEXT_UNCONFIRMED_ACTION = 'Could not confirm this was saved. The list has been reloaded: if the report is gone, it was saved.'

export async function decideFromReport(reportId, action, contentType, days) {
  const ban = action === 'remove_ban'
  const res = await moderateReport(reportId, action, days === 7 ? '7d' : days === 30 ? '30d' : 'permanent')
  if (!res.ok) {
    const table = ban ? OLD_TAB_TEXT : OLD_TAB_TEXT_ACTION
    return { ok: false, message: res.code ? (table[res.code] ?? res.message) : (ban ? OLD_TAB_TEXT_UNCONFIRMED : OLD_TAB_TEXT_UNCONFIRMED_ACTION) }
  }
  const text = pushFor(res.data.notify, contentType, res.data.ban_duration)
  if (text && res.data.author_id) { try { await notifyUser(res.data.author_id, text.title, text.body) } catch { /* decision stays committed */ } }
  return { ok: true }
}

// ─── The Undo hold ──────────────────────────────────────────────────────────
// Lives at module level, not in the tab: leaving the tab must not lose or double a decision, so the tab only starts and
// undoes; the commit survives its unmounting. hooks (all optional): onStart (the RPC is about to run), onDone(data),
// onFail({ code, message }), onSettled. A decision: { key, item, action, banDuration }.
let held = null
const inFlight = new Set()

export const isDecisionOpen = key => held?.decision.key === key || inFlight.has(key)

async function commit(decision, hooks) {
  inFlight.add(decision.key)
  try {
    hooks.onStart?.()
    const res = await moderateReport(decision.item.reports[0].id, decision.action, decision.banDuration)
    if (res.ok) {
      noteConfirmed(decision.key)
      // Push only AFTER the commit, to the author the server named; a push failure never undoes a decision.
      const text = pushFor(res.data.notify, decision.item.contentType, res.data.ban_duration)
      if (text && res.data.author_id) { try { await notifyUser(res.data.author_id, text.title, text.body) } catch { /* decision stays committed */ } }
      hooks.onDone?.(res.data)
    } else hooks.onFail?.(res)
  } finally {
    inFlight.delete(decision.key)
    hooks.onSettled?.()
  }
}

// A new decision commits the one already held at once (one toast at a time).
export function holdDecision(decision, hooks = {}) {
  flushDecision()
  held = { decision, hooks, timer: setTimeout(() => { flushDecision() }, HOLD_MS) }
}

export function undoDecision() {
  if (!held) return null
  clearTimeout(held.timer)
  const { decision } = held
  held = null
  return decision
}

// Commit the held decision now (new decision, tab left, app backgrounded, the 5 s ran out). Resolves when the commit is done.
export function flushDecision() {
  if (!held) return Promise.resolve()
  const { decision, hooks, timer } = held
  clearTimeout(timer)
  held = null
  return commit(decision, hooks)
}

// ─── The queue read ─────────────────────────────────────────────────────────


// Every pending item with its content, reporter names and author. Throws on a failed or truncated read: the tab shows an error
// state, never a short list. The old tab's read, on the same maps (utils/reportContent.js).
// ► The type list, the column maps and the review/vehicle author-by-RPC rule come from utils/reportContent.js, for the reasons given there:
//   profiles has no hidden_* columns; reviews.customer_id is unreadable (20261033) so the author comes from admin_content_author,
//   as does vehicles.owner_id (20261165, 20261181). One unreadable named column fails the whole select.
export async function loadReportItems() {
  const snap = snapshotReads()
  const { data: rows, count, error } = await supabase.from('content_reports')
    .select('id, content_type, content_id, reason, details, created_at, reporter_id', { count: 'exact' })
    .eq('status', 'pending').order('created_at', { ascending: true })
  if (error) throw error
  if (typeof count === 'number' && (rows ?? []).length < count) throw new Error('truncated')
  if (!rows?.length) return []

  const reporterIds = [...new Set(rows.map(r => r.reporter_id))]
  const { data: reporters } = await supabase.from('profiles').select('id, full_name').in('id', reporterIds)
  const nameById = new Map((reporters ?? []).map(p => [p.id, p.full_name]))
  const items = groupReports(rows.map(r => ({ ...r, reporterName: nameById.get(r.reporter_id) ?? 'Unknown' })))

  const contentByKey = new Map()
  for (const type of Object.keys(CONTENT_TABLE)) {
    const ids = [...new Set(items.filter(it => it.contentType === type).map(it => it.contentId))]
    if (!ids.length) continue
    const authorCol = AUTHOR_COL[type]
    const viaRpc = AUTHOR_VIA_RPC.has(type)
    const cols = [...new Set([
      'id', TEXT_COL[type],
      ...(viaRpc ? [] : [authorCol]),
      ...(type === 'profile' ? [] : ['hidden_at', 'hidden_reason', ...(EXTRA_COLS[type] ?? [])]),
    ])].join(', ')
    const { data, error: contentError } = await supabase.from(CONTENT_TABLE[type]).select(cols).in('id', ids)
    if (contentError) throw contentError
    for (const row of data ?? []) contentByKey.set(`${type}:${row.id}`, row)
    if (viaRpc) {
      const got = await Promise.all(ids.map(id => supabase.rpc('admin_content_author', { p_content_type: type, p_content_id: id })))
      if (got.every(r => !r.error)) {
        ids.forEach((id, i) => { const row = contentByKey.get(`${type}:${id}`); if (row) row[authorCol] = got[i].data ?? null })
      } else if (type === 'vehicle') {
        for (const id of ids) { const row = contentByKey.get(`${type}:${id}`); if (row) row.authorUnresolved = true }
      } else {
        const { data: authors } = await supabase.from(CONTENT_TABLE[type]).select(`id, ${authorCol}`).in('id', ids)
        for (const a of authors ?? []) { const row = contentByKey.get(`${type}:${a.id}`); if (row) row[authorCol] = a[authorCol] }
      }
    }
  }
  for (const it of items) it.content = contentByKey.get(it.key) ?? null

  // The author's name: one read for every author (and every reported profile). A failed read is soft: "Name unavailable".
  const authorIds = [...new Set(items.map(it => (it.contentType === 'profile' ? it.contentId : authorIdOf(it))).filter(Boolean))]
  let names = new Map()
  if (authorIds.length) {
    try {
      const { data: people, error: namesError } = await supabase.from('profiles').select('id, full_name, display_name').in('id', authorIds)
      names = namesError || !Array.isArray(people) ? null : new Map(people.map(p => [p.id, p]))
    } catch { names = null }
  }
  for (const it of items) { const a = authorLabel(it, names); it.authorName = a.text; it.authorFallback = a.fallback }
  return items.filter(it => !staleForRead(snap, it.key))
}
