// Admin Users tab (components/admin/UsersPanel.js, UserCard.js): the RPC wrappers, the plain-sentence refusals, the name and date
// formatters, the lock rules and the Undo hold that sits between a Block tap and admin_set_user_blocked. English only.
// Server: supabase/migrations/20261270_admin_users_audit_lock.sql. The card read also returns last_sign_in_at; it is dropped here
// on purpose and never reaches state or screen.
import { supabase } from '../lib/supabase'
import { notifyUser } from './adminNotify'

export const HOLD_MS = 5000
export const MIN_QUERY = 2
export const RECENT_LIMIT = 20

export const NO_NAME = 'No name set'
const PROVIDER_TEXT = "Provider account. Its role and block can't be changed here."
const UNCONFIRMED = 'Could not be saved. Showing what the server has now.'
const ERROR_TEXT = {
  SELF_DEMOTE: "You can't remove your own admin role.",
  LAST_ADMIN: 'This is the last admin. Make someone else an admin first.',
  PROVIDER_LOCKED: PROVIDER_TEXT,
  PROVIDER: PROVIDER_TEXT,
  GUEST_TARGET: "Guests can't be changed.",
  NOT_FOUND: 'This account no longer exists.',
  NOT_ADMIN: 'Admin access removed.',
  ADMIN: "Admins can't be blocked. Make them a customer first.",
  SELF: "You can't block yourself.",
}
const CODES = ['SELF_DEMOTE', 'LAST_ADMIN', 'PROVIDER_LOCKED', 'PROVIDER', 'GUEST_TARGET', 'NOT_FOUND', 'NOT_ADMIN', 'BAD_ROLE', 'BAD_DURATION', 'ADMIN', 'SELF']

// The refusal code carried in a Postgres error message, or null (network error, anything unknown).
export function refusalCode(error) {
  const msg = String(error?.message ?? error ?? '')
  return CODES.find(c => new RegExp(`(^|[^A-Z_])${c}([^A-Z_]|$)`).test(msg)) ?? null
}
// Never the raw server message.
export const errorText = code => ERROR_TEXT[code] ?? UNCONFIRMED
export const errorMessage = error => errorText(refusalCode(error))

export const BLOCK_DURATIONS = [{ key: '7d', label: '7 days' }, { key: '30d', label: '30 days' }, { key: 'permanent', label: 'Permanent' }]

// ─── Rows and the card ──────────────────────────────────────────────────────

const str = v => (typeof v === 'string' && v.trim() ? v.trim() : null)

// One row of a list. full_name arrives with a later migration; the client works with or without it.
export function normalizeUser(r) {
  return {
    id: r.id, display_name: str(r.display_name), full_name: str(r.full_name), email: str(r.email), role: r.role ?? null,
    is_guest: r.is_guest === true, ugc_banned_until: r.ugc_banned_until ?? null, blocked: r.blocked === true, created_at: r.created_at ?? null,
  }
}
export const normalizeList = data => (Array.isArray(data) ? data.filter(r => r && r.id).map(normalizeUser) : [])

const counts = c => (c && typeof c === 'object' ? { total: Number(c.total) || 0, pending: Number(c.pending) || 0 } : null)
// The card read. last_sign_in_at is left out deliberately (Berke, 2026-12-11).
export function normalizeCard(r) {
  return { ...normalizeUser(r), platform: r.platform ?? null, reports_against: counts(r.reports_against), reports_filed: counts(r.reports_filed) }
}

export const userName = u => str(u?.display_name) || str(u?.full_name) || null
export const nameLabel = u => userName(u) ?? NO_NAME

export const roleLabel = role => (role ? `${String(role).charAt(0).toUpperCase()}${String(role).slice(1).replace(/_/g, ' ')}` : 'Unknown')

export function platformText(p) {
  const k = String(p ?? '').toLowerCase()
  return k === 'android' ? 'Android' : k === 'ios' ? 'iOS' : k === 'web' ? 'Web' : 'Unknown'
}

// ─── Dates (Famagusta) ──────────────────────────────────────────────────────

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']
function famagustaParts(iso) {
  const ms = Date.parse(iso)
  if (!Number.isFinite(ms)) return null
  try {
    const p = Object.fromEntries(new Intl.DateTimeFormat('en-GB', { timeZone: 'Asia/Famagusta', year: 'numeric', month: 'numeric', day: 'numeric' })
      .formatToParts(new Date(ms)).map(x => [x.type, Number(x.value)]))
    return [p.year, p.month, p.day].every(Number.isFinite) ? p : null
  } catch { return null }
}
// "11 Dec 2026", or '' when unreadable.
export function famagustaDate(iso) {
  const p = famagustaParts(iso)
  return p ? `${p.day} ${MONTHS[p.month - 1]} ${p.year}` : ''
}

// The server stores a permanent block as the year 2999.
export function isPermanentBlock(iso) {
  const ms = Date.parse(iso)
  return Number.isFinite(ms) && new Date(ms).getUTCFullYear() >= 2999
}
// null when not blocked.
export function blockedText(u) {
  if (!u?.blocked) return null
  if (!u.ugc_banned_until || isPermanentBlock(u.ugc_banned_until)) return 'Blocked permanently'
  const d = famagustaDate(u.ugc_banned_until)
  return d ? `Blocked until ${d}` : 'Blocked'
}

// ─── What an admin may do with this account ─────────────────────────────────

// null = actions are offered. Otherwise the reason, in order: 'self' | 'guest' | 'organizer' | 'provider'.
export function lockKind(u, selfId) {
  if (selfId && u.id === selfId) return 'self'
  if (u.is_guest) return 'guest'
  if (u.role === 'organizer') return 'organizer'
  if (u.role !== 'customer' && u.role !== 'admin') return 'provider'
  return null
}
export const LOCK_TEXT = {
  self: "This is you. You can't change your own role or block yourself.",
  guest: 'Guest. Nothing to change.',
  organizer: "Organiser account. Its role and block can't be changed here.",
  provider: PROVIDER_TEXT,
}
// Non-customer/non-admin roles only: used by the old Users tab rows.
export const isRoleLocked = role => role !== 'customer' && role !== 'admin'
export const ADMIN_BLOCK_TEXT = "Admins can't be blocked. Make them a customer first."

// ─── Search: only the newest reply counts ───────────────────────────────────

// begin() takes a ticket when a read starts; isCurrent(ticket) is true only while no newer read has begun.
export function createLatest() {
  let n = 0
  return { begin: () => ++n, isCurrent: t => t === n }
}

// ─── RPC wrappers: { ok: true, data } | { ok: false, code, message }. Never throw. ───

async function call(name, args, shape) {
  try {
    const { data, error } = await supabase.rpc(name, args)
    if (error) { const code = refusalCode(error); return { ok: false, code, message: errorText(code) } }
    const out = shape(data)
    if (out === undefined) return { ok: false, code: null, message: UNCONFIRMED }
    return { ok: true, data: out }
  } catch { return { ok: false, code: null, message: UNCONFIRMED } }
}
const listShape = d => (Array.isArray(d) ? normalizeList(d) : undefined)
const cardShape = d => (d && typeof d === 'object' && !Array.isArray(d) && d.id ? normalizeCard(d) : undefined)

export const findUsers = q => call('admin_find_users', { p_q: q }, listShape)
export const recentSignups = (limit = RECENT_LIMIT) => call('admin_recent_signups', { p_limit: limit }, listShape)
export const loadUserCard = id => call('admin_user_card', { p_user_id: id }, cardShape)
export const setUserRole = (id, role) => call('admin_set_user_role', { p_user_id: id, p_new_role: role }, d => (d && typeof d === 'object' ? d : undefined))
export const setUserBlocked = (id, duration) => call('admin_set_user_blocked', { p_user_id: id, p_duration: duration }, d => (d === undefined ? undefined : (d ?? {})))

// ─── The Undo hold ──────────────────────────────────────────────────────────
// Module level, like utils/adminReports.js: leaving the tab must not lose or double a block, so the panel only starts and undoes;
// the commit survives its unmounting. A decision: { key (the user id), userId, name, duration }. hooks (optional): onStart,
// onDone(data), onFail({ code, message }), onSettled.
let held = null

export const isBlockHeld = userId => held?.decision.userId === userId

const SUPPORT_LINE = 'If you think this is a mistake, email info@getadaapp.com.'
const BLOCK_NOTICE_BODY = {
  '7d': `You cannot post or send messages for 7 days. ${SUPPORT_LINE}`,
  '30d': `You cannot post or send messages for 30 days. ${SUPPORT_LINE}`,
  permanent: `You can no longer post or send messages. ${SUPPORT_LINE}`,
}
// The notice a committed block sends the user; null for 'none' (unblock) and anything else.
export const blockNoticeFor = duration => (BLOCK_NOTICE_BODY[duration] ? { title: 'Posting suspended', body: BLOCK_NOTICE_BODY[duration] } : null)

async function commit(decision, hooks) {
  try {
    hooks.onStart?.()
    const res = await setUserBlocked(decision.userId, decision.duration)
    if (res.ok) {
      const notice = blockNoticeFor(decision.duration)
      if (notice) { try { await notifyUser(decision.userId, notice.title, notice.body) } catch {} }
      hooks.onDone?.(res.data)
    } else hooks.onFail?.(res)
  } finally {
    hooks.onSettled?.()
  }
}

// A new decision commits the one already held at once (one toast at a time).
export function holdBlock(decision, hooks = {}) {
  flushBlock()
  held = { decision, hooks, timer: setTimeout(() => { flushBlock() }, HOLD_MS) }
}

export function undoBlock() {
  if (!held) return null
  clearTimeout(held.timer)
  const { decision } = held
  held = null
  return decision
}

// Commit the held block now (new decision, tab left, app backgrounded, the 5 s ran out). Resolves when the commit is done.
export function flushBlock() {
  if (!held) return Promise.resolve()
  const { decision, hooks, timer } = held
  clearTimeout(timer)
  held = null
  return commit(decision, hooks)
}

export const blockToast = (name, duration) => `Blocked ${name ?? 'this user'} (${BLOCK_DURATIONS.find(d => d.key === duration)?.label.toLowerCase() ?? duration})`
