// Weekly draw: every network call the app makes for it, plus the pure rules the screens share.
// Server half and who-sees-what: supabase/migrations/20261341_checkin_parts.sql and 20261342_checkin_draw.sql.
// The client and the storage are arguments, never imports (utils/checkins.js). Nothing here throws.
// The app never grants or counts a ticket: it shows what the server says, and an unreadable value is null, never 0.
import { DRAW_RULES_VERSION, DRAW_CONSENT_VERSION } from '../constants/checkinDraw.js'
import { isAdultForOrder } from '../constants/eatery.js'

// Codes besides the server's own: 'MISSING' (no such function: today's production), 'NETWORK',
// 'UNKNOWN' (any other server error), 'UNREADABLE' (an answer that is not the promised shape),
// 'BAD_INPUT' (refused on the phone, nothing sent).
const START = ['AUTH_REQUIRED', 'PART_OFF', 'BANNED', 'NOT_OPEN']
export const DRAW_REFUSALS = {
  join: [...START, 'OLD_RULES'],
  seen: ['AUTH_REQUIRED', 'PART_OFF', 'NOT_FOUND'],
  createCode: [...START, 'NOT_NEEDED', 'ALREADY_LINKED', 'TOO_MANY'],
  claim: [...START, 'BIRTHDATE_NEEDED', 'ADULT_ONLY', 'AGE_CHECK', 'CHILD_LIMIT', 'CONSENT_NEEDED'],
  claimResult: ['TOO_MANY', 'INVALID'],
  confirm: [...START, 'NOTHING_WAITING', 'EXPIRED', 'NOT_NEEDED', 'ALREADY_LINKED', 'GUARDIAN_NOT_ELIGIBLE'],
  end: ['AUTH_REQUIRED', 'NOT_LINKED'],
}

// Exact match on the whole message: NOT_OPEN, NOT_NEEDED, NOT_LINKED and NOT_FOUND must never pass for each other.
export function drawErrorCode(error, status, known = []) {
  if (!error) return null
  const message = String(error.message ?? '').trim()
  if (known.includes(message)) return message
  if (error.code === 'PGRST202' || error.code === '42883') return 'MISSING'
  return status === 0 ? 'NETWORK' : 'UNKNOWN'
}

const isObject = v => v !== null && typeof v === 'object' && !Array.isArray(v)
const text = v => (typeof v === 'string' && v.trim() !== '' ? v : null)
const isDate = v => typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v)

// One rpc. `read` turns the payload into the success fields, or null when it is not the promised shape.
async function call(client, fn, args, { known, read, empty = {} }) {
  try {
    const { data, error, status } = await client.rpc(fn, args)
    if (error) return { ok: false, ...empty, code: drawErrorCode(error, status, known) }
    const out = read ? read(data) : {}
    if (!out) return { ok: false, ...empty, code: 'UNREADABLE' }
    return { ok: true, code: null, ...out }
  } catch {
    return { ok: false, ...empty, code: 'UNKNOWN' }
  }
}

export function loadCheckinParts(client) {
  return call(client, 'get_my_checkin_parts', undefined, {
    empty: { parts: null },
    read: data => {
      const row = Array.isArray(data) ? data[0] : data
      if (!isObject(row) || typeof row.draw !== 'boolean') return null
      return { parts: { draw: row.draw, questions: row.questions === true, photos: row.photos === true, hidden: row.hidden === true } }
    },
  })
}

// status null = the server answered with no row (off, no prize this week, or cancelled).
export function loadDrawStatus(client, lang) {
  return call(client, 'get_draw_status', { p_lang: lang ?? null }, {
    empty: { status: null },
    read: data => {
      if (!Array.isArray(data)) return null
      if (data.length === 0) return { status: null }
      const r = data[0]
      if (!isObject(r) || !isDate(r.week_start) || !text(r.prize)) return null
      return {
        status: {
          week_start: r.week_start,
          prize: r.prize,
          partner_name: text(r.partner_name),
          award_on: isDate(r.award_on) ? r.award_on : null,
          tickets: Number.isInteger(r.tickets) && r.tickets >= 0 ? r.tickets : null,
          // null is a guest; anything that is not a word is not one.
          eligibility: r.eligibility == null ? null : text(r.eligibility) ?? 'unknown',
          paused_until: isDate(r.paused_until) ? r.paused_until : null,
        },
      }
    },
  })
}

// rules null = the part is off for this caller.
export function loadDrawRules(client) {
  return call(client, 'get_draw_rules', undefined, {
    empty: { rules: null },
    read: data => {
      if (data === null) return { rules: null }
      return isObject(data) && text(data.rules_version) && text(data.consent_version) ? { rules: data } : null
    },
  })
}

export function joinDraw(client, version = DRAW_RULES_VERSION) {
  return call(client, 'join_draw', { p_version: version }, { known: DRAW_REFUSALS.join })
}

const ROLES = ['winner', 'child', 'guardian']
const STATES = ['active', 'used', 'expired']

export function loadMyPrizes(client, lang) {
  return call(client, 'get_my_prize', { p_lang: lang ?? null }, {
    empty: { prizes: [] },
    read: data => {
      if (!Array.isArray(data)) return null
      const prizes = []
      for (const r of data) {
        if (!isObject(r) || !text(r.week_id) || !ROLES.includes(r.role) || !STATES.includes(r.state) || !text(r.prize)) return null
        const code = r.role === 'child' ? null : text(r.code)
        if (r.role !== 'child' && !code) return null
        prizes.push({
          week_id: r.week_id, role: r.role, prize: r.prize, partner_name: text(r.partner_name),
          award_on: isDate(r.award_on) ? r.award_on : null,
          code, expires_at: text(r.expires_at), state: r.state, seen: r.seen === true,
          // A child's row only, from 20261351; null = the server did not say.
          guardian_ready: r.role === 'child' && typeof r.guardian_ready === 'boolean' ? r.guardian_ready : null,
          // A guardian's row only: which linked child won. '' = no name; null = the server did not say.
          child_name: r.role === 'guardian' && typeof r.child_name === 'string' ? r.child_name.trim() : null,
        })
      }
      return { prizes }
    },
  })
}

export function markPrizeSeen(client, weekId) {
  return call(client, 'mark_draw_prize_seen', { p_week_id: weekId }, { known: DRAW_REFUSALS.seen })
}

// guardianCode, not code: `code` is always the refusal.
export function createGuardianCode(client) {
  return call(client, 'create_guardian_code', undefined, {
    known: DRAW_REFUSALS.createCode,
    empty: { guardianCode: null, expiresAt: null },
    read: data => (data?.ok === true && /^\d{6}$/.test(data.code ?? '')
      ? { guardianCode: data.code, expiresAt: text(data.expires_at) } : null),
  })
}

// TOO_MANY and INVALID arrive as a RESULT (the server counts the attempt), every other refusal as an error.
export async function claimGuardianCode(client, input, consentVersion = DRAW_CONSENT_VERSION) {
  const empty = { childInitial: null }
  const digits = normalizeGuardianCode(input)
  if (!digits) return { ok: false, ...empty, code: 'BAD_INPUT' }
  const res = await call(client, 'claim_guardian_code', { p_code: digits, p_consent_version: consentVersion }, {
    known: DRAW_REFUSALS.claim,
    empty,
    read: data => {
      if (data?.ok === true) return { childInitial: text(data.child_initial) }
      if (data?.ok === false && DRAW_REFUSALS.claimResult.includes(data.code)) return { refused: data.code }
      return null
    },
  })
  return res.refused ? { ok: false, ...empty, code: res.refused } : res
}

export function confirmGuardian(client, yes) {
  return call(client, 'confirm_guardian', { p_yes: yes === true }, {
    known: DRAW_REFUSALS.confirm,
    empty: { linked: null },
    read: data => (data?.ok === true && typeof data.linked === 'boolean' ? { linked: data.linked } : null),
  })
}

// null = a teen removes their own guardian; a guardian passes the link id.
export function endGuardianLink(client, linkId = null) {
  return call(client, 'end_guardian_link', { p_link: linkId }, { known: DRAW_REFUSALS.end })
}

const KINDS = ['guardian', 'teen', 'waiting', 'code', 'claimed']

export function loadGuardianLinks(client) {
  return call(client, 'get_my_guardian_links', undefined, {
    empty: { links: [] },
    read: data => {
      if (!Array.isArray(data) || !data.every(r => isObject(r) && typeof r.kind === 'string')) return null
      return {
        links: data.filter(r => KINDS.includes(r.kind)).map(r => ({
          kind: r.kind, link_id: text(r.link_id), other_name: text(r.other_name), code: text(r.code),
          expires_at: text(r.expires_at), since: text(r.since),
        })),
      }
    },
  })
}

// ─── Pure rules ──────────────────────────────────────────────────────────────

// What to show for a loadDrawStatus result: 'off' (unreadable or part off), 'hidden' (nothing to say),
// 'join', 'count', 'step' (needs a birth date or a guardian), 'paused', 'agecheck'.
export function drawSurface(result) {
  if (result?.ok !== true) return 'off'
  const s = result.status
  if (!s) return 'hidden'
  switch (s.eligibility) {
    case null:
    case 'not_joined': return 'join'
    case 'ok_self':
    case 'ok_guardian': return s.tickets == null ? 'hidden' : 'count'
    case 'needs_guardian':
    case 'needs_birthdate_or_guardian': return 'step'
    case 'won_recently': return 'paused'
    case 'age_check': return 'agecheck'
    default: return 'hidden'
  }
}

// Who is shown the way to type a child's code. undefined = not read yet: the way in waits, so an
// account under 18 never sees it appear and go.
export const guardianAge = birthDate => (birthDate === undefined ? 'unknown' : !birthDate ? 'none' : isAdultForOrder(birthDate) ? 'adult' : 'under')

const NEEDS_GUARDIAN = ['needs_guardian', 'needs_birthdate_or_guardian']

// A link stays listed after its guardian stops qualifying; only the account's status says so.
// No readable status, no verdict.
export const hasUnfitGuardian = (links, eligibility) =>
  NEEDS_GUARDIAN.includes(eligibility) && links.some(l => l.kind === 'guardian')

const seenKey = uid => `@ada_draw_seen:${uid}`

// First open of a draw week, per account. Anything unreadable counts as seen.
export async function hasSeenDrawWeek(storage, uid, weekStart) {
  if (!uid || !isDate(weekStart)) return true
  try {
    return (await storage.getItem(seenKey(uid))) === weekStart
  } catch {
    return true
  }
}

export async function markDrawWeekSeen(storage, uid, weekStart) {
  if (!uid || !isDate(weekStart)) return
  try {
    await storage.setItem(seenKey(uid), weekStart)
  } catch {}
}

export const formatPrizeCode = code =>
  typeof code === 'string' && code.length === 8 ? `${code.slice(0, 4)}-${code.slice(4)}` : code ?? ''

export const formatGuardianCode = code =>
  typeof code === 'string' && code.length === 6 ? `${code.slice(0, 3)} ${code.slice(3)}` : code ?? ''

const strip = input => String(input ?? '').replace(/[\s\-\u2010-\u2015]/g, '')
// Arabic-Indic and Persian digits, as their keyboards type them.
export const asciiDigits = s => s.replace(/[\u0660-\u0669\u06F0-\u06F9]/g, d => String(d.charCodeAt(0) & 0xF))

// Exactly 6 digits or null: the server counts every wrong try, so a partial code is never sent.
export function normalizeGuardianCode(input) {
  const s = asciiDigits(strip(input))
  return /^\d{6}$/.test(s) ? s : null
}

// private.random_code's alphabet: no I, L, O, 0, 1.
export function normalizePrizeCode(input) {
  const s = strip(input).toUpperCase()
  return /^[A-HJKMNP-Z2-9]{8}$/.test(s) ? s : null
}

const HOUR = 60 * 60 * 1000

// 01:00 UTC on the last Sunday of a month (0-based), where Cyprus changes its clocks.
const clockChange = (year, month) => {
  const end = new Date(Date.UTC(year, month + 1, 0))
  return Date.UTC(year, month, end.getUTCDate() - end.getUTCDay(), 1)
}
// Computed, not asked of Intl or the device: UTC+3 between the March and October changes, else UTC+2.
const cyprusOffsetHours = ms => {
  const year = new Date(ms).getUTCFullYear()
  return ms >= clockChange(year, 2) && ms < clockChange(year, 9) ? 3 : 2
}

// The week that starts on the server's week_start (a Monday) closes at the next Monday 00:00 in Cyprus.
export function weekClosesAt(weekStart) {
  if (!isDate(weekStart)) return null
  const [y, m, d] = weekStart.split('-').map(Number)
  const midnight = Date.UTC(y, m - 1, d + 7)
  if (!Number.isFinite(midnight)) return null
  return midnight - cyprusOffsetHours(midnight - 2 * HOUR) * HOUR
}

// The Cyprus wall clock of an instant, as a Date to be read in UTC. null when unreadable.
export function cyprusWallClock(iso) {
  const ms = Date.parse(iso ?? '')
  return Number.isFinite(ms) ? new Date(ms + cyprusOffsetHours(ms) * HOUR) : null
}

// The prize worth pointing at: a live code for whoever collects it, and for the child until they have seen it.
export const prizeToAnnounce = prizes =>
  prizes?.find(p => p.state === 'active' && (p.role !== 'child' || !p.seen)) ?? null

// A child's prize still waiting to be collected; one that no guardian can see comes first.
export function openChildPrize(prizes) {
  const open = (prizes ?? []).filter(p => p.state === 'active' && p.role === 'child')
  return open.find(p => p.guardian_ready === false) ?? open[0] ?? null
}

// { closed, days, hours, minutes } until Sunday 23:59, or null when the week is unreadable.
export function timeLeftInWeek(weekStart, now = Date.now()) {
  const closes = weekClosesAt(weekStart)
  if (closes == null || !Number.isFinite(now)) return null
  const min = Math.max(0, Math.floor((closes - now) / 60000))
  return { closed: now >= closes, days: Math.floor(min / 1440), hours: Math.floor(min / 60) % 24, minutes: min % 60 }
}

// Where a draw push or notification row lands: what App.js puts in its `showDraw` state, or null.
export function drawTarget(route) {
  if (route === 'draw') return { view: 'main' }
  if (route === 'draw_prize') return { view: 'prize' }
  if (route === 'draw_guardian') return { view: 'guardian' }
  // Either side of a link can receive it, so it lands on the main view, not on one side's.
  if (route === 'draw_ended') return { view: 'main', ended: true }
  return null
}
