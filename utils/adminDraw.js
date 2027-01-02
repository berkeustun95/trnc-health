// Weekly draw, admin side: one function per admin_* rpc of supabase/migrations/20261341_checkin_parts.sql and 20261342_checkin_draw.sql.
// Same shape as utils/checkinDraw.js: { ok, code, … }, never throws, the client is an argument. The server is the only gate.
// Nothing here logs: a prize code and a tester's e-mail go to their rpc and nowhere else.
import { drawErrorCode, normalizePrizeCode, cyprusWallClock } from './checkinDraw.js'

// The keys draw_weeks_prize_check allows. An empty one falls back to English on the server.
export const PRIZE_LANGUAGES = ['Turkish', 'English', 'Arabic', 'Russian', 'Greek', 'French', 'Spanish', 'German', 'Persian']
export const REQUIRED_LANGUAGES = ['Turkish', 'English']
export const TEST_DRAW_OUTCOMES = ['drawn', 'no_tickets', 'waiting', 'no_prize', 'already', 'not_over']

// private.admin_gate raises ADMIN_ONLY in every one of them.
const known = (...codes) => ['ADMIN_ONLY', ...codes]
export const ADMIN_DRAW_REFUSALS = {
  read: known(),
  setPart: known('BAD_PART', 'NEEDS_MIGRATION', 'BAD_MODE'),
  tester: known('NOT_FOUND'),
  save: known('BAD_WEEK', 'BAD_DATE', 'WEEK_STARTED', 'LOCKED', 'BAD_PRIZE'),
  publish: known('NOT_FOUND', 'LOCKED', 'WEEK_STARTED'),
  cancelWeek: known('REASON_NEEDED', 'NOT_FOUND', 'LOCKED'),
  markUsed: known('NOT_FOUND', 'ALREADY_USED', 'EXPIRED'),
  cancelCode: known('NOT_FOUND', 'ALREADY_USED', 'NOT_BANNED'),
  testDraw: known('NOT_TESTING'),
  clearFlag: known('NOT_FOUND'),
}

async function call(client, fn, args, refusals, read, empty = {}) {
  try {
    const { data, error, status } = await client.rpc(fn, args)
    if (error) return { ok: false, ...empty, code: drawErrorCode(error, status, refusals) }
    const out = read ? read(data) : {}
    if (!out) return { ok: false, ...empty, code: 'UNREADABLE' }
    return { ok: true, code: null, ...out }
  } catch {
    return { ok: false, ...empty, code: 'UNKNOWN' }
  }
}

const isObject = v => v !== null && typeof v === 'object' && !Array.isArray(v)
const text = v => (typeof v === 'string' && v.trim() !== '' ? v : null)
const count = v => (Number.isInteger(v) && v >= 0 ? v : null)

// ─── Switch and testers (20261341) ───────────────────────────────────────────

export function loadDrawSwitch(client) {
  return call(client, 'admin_get_checkin_parts', undefined, ADMIN_DRAW_REFUSALS.read, data => {
    if (!isObject(data) || !Array.isArray(data.parts) || !Array.isArray(data.testers)) return null
    const draw = data.parts.find(p => p?.part === 'draw')
    if (!text(draw?.mode)) return null
    return {
      draw: {
        mode: draw.mode,
        liveFrom: text(draw.live_from),
        testers: data.testers.map(t => ({ userId: t.user_id, name: text(t.name), addedAt: text(t.added_at) })),
      },
    }
  }, { draw: null })
}

export const setDrawMode = (client, mode) =>
  call(client, 'admin_set_checkin_part', { p_part: 'draw', p_mode: mode }, ADMIN_DRAW_REFUSALS.setPart)

export const addTester = (client, email) =>
  call(client, 'admin_add_checkin_tester', { p_email: String(email ?? '').trim() }, ADMIN_DRAW_REFUSALS.tester)

export const removeTester = (client, email) =>
  call(client, 'admin_remove_checkin_tester', { p_email: String(email ?? '').trim() }, ADMIN_DRAW_REFUSALS.tester)

// ─── Prize weeks ─────────────────────────────────────────────────────────────

export function cleanPrize(prize) {
  const out = {}
  for (const lang of PRIZE_LANGUAGES) {
    const v = String(prize?.[lang] ?? '').trim()
    if (v) out[lang] = v
  }
  return out
}

export const savePrizeWeek = (client, { week, isTest, prize, partner, awardOn }) =>
  call(client, 'admin_save_prize_week', {
    p_week: week, p_is_test: isTest === true, p_prize: cleanPrize(prize),
    p_partner: String(partner ?? '').trim() || null, p_award_on: awardOn,
  }, ADMIN_DRAW_REFUSALS.save)

export const publishPrizeWeek = (client, week, isTest) =>
  call(client, 'admin_publish_prize_week', { p_week: week, p_is_test: isTest === true }, ADMIN_DRAW_REFUSALS.publish)

export const cancelPrizeWeek = (client, week, isTest, reason) =>
  call(client, 'admin_cancel_prize_week', { p_week: week, p_is_test: isTest === true, p_reason: String(reason ?? '').trim() }, ADMIN_DRAW_REFUSALS.cancelWeek)

export function loadPrizeWeeks(client) {
  return call(client, 'admin_list_prize_weeks', undefined, ADMIN_DRAW_REFUSALS.read, data => {
    if (!Array.isArray(data) || !data.every(w => isObject(w) && isDate(w.week_start) && typeof w.is_test === 'boolean')) return null
    return {
      weeks: data.map(w => ({
        week: w.week_start,
        isTest: w.is_test,
        prize: isObject(w.prize) ? w.prize : {},
        partner: text(w.partner_name),
        awardOn: text(w.award_on),
        publishedAt: text(w.published_at),
        outcome: text(w.outcome),
        cancelReason: text(w.cancel_reason),
        faultCode: text(w.fault_code),
        waiting: w.waiting === true,
        tickets: count(w.tickets),
        ticketsInDraw: count(w.tickets_in_draw),
        winnerLeft: w.winner_left === true,
        winner: isObject(w.winner) ? {
          name: text(w.winner.name),
          needsGuardian: w.winner.needs_guardian === true,
          hasGuardian: w.winner.has_guardian === true,
          guardianMissing: w.winner.guardian_missing === true,
          banned: w.winner.banned === true,
          familyWarning: w.winner.family_warning === true,
          codeState: text(w.winner.code_state),
          expiresAt: text(w.winner.expires_at),
          usedAt: text(w.winner.used_at),
        } : null,
      })),
    }
  }, { weeks: null })
}

// ─── Codes, test draw, flags, misses ─────────────────────────────────────────

// The server only trims and upper-cases, so hyphens and spaces are stripped here. A partial code is not sent.
export async function markPrizeUsed(client, input) {
  const code = normalizePrizeCode(input)
  if (!code) return { ok: false, code: 'BAD_INPUT' }
  return call(client, 'admin_mark_prize_used', { p_code: code }, ADMIN_DRAW_REFUSALS.markUsed)
}

export const cancelPrizeCode = (client, week, isTest) =>
  call(client, 'admin_cancel_prize_code', { p_week: week, p_is_test: isTest === true }, ADMIN_DRAW_REFUSALS.cancelCode)

export const runTestDraw = (client, week) =>
  call(client, 'admin_run_test_draw', { p_week: week }, ADMIN_DRAW_REFUSALS.testDraw,
    data => (TEST_DRAW_OUTCOMES.includes(data) ? { outcome: data } : null), { outcome: null })

export function loadDrawFlags(client) {
  return call(client, 'admin_list_draw_flags', undefined, ADMIN_DRAW_REFUSALS.read,
    data => (Array.isArray(data) ? { flags: data.map(f => ({ userId: f.user_id, name: text(f.name), flaggedAt: text(f.flagged_at), drawOn: typeof f.draw_on === 'boolean' ? f.draw_on : null })) } : null),
    { flags: null })
}

export const clearDrawFlag = (client, userId) =>
  call(client, 'admin_clear_draw_flag', { p_user_id: userId }, ADMIN_DRAW_REFUSALS.clearFlag)

export function loadDrawMisses(client) {
  return call(client, 'admin_list_draw_misses', undefined, ADMIN_DRAW_REFUSALS.read,
    data => (Array.isArray(data) ? { misses: data.map(m => ({ errorCode: text(m.error_code), at: text(m.at) })) } : null),
    { misses: null })
}

// ─── Dates (all on the Cyprus calendar, as 'YYYY-MM-DD') ─────────────────────

const DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat']
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']
const utc = date => new Date(`${date}T00:00:00Z`)
const ymd = d => d.toISOString().slice(0, 10)

export function isDate(v) {
  if (typeof v !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(v)) return false
  const d = utc(v)
  return Number.isFinite(d.getTime()) && ymd(d) === v
}

export function addDays(date, days) {
  const d = utc(date)
  d.setUTCDate(d.getUTCDate() + days)
  return ymd(d)
}

export const cyprusToday = (now = Date.now()) => ymd(cyprusWallClock(new Date(now).toISOString()))

// A test week starts with the current one (only the current week collects tickets); a real week must not have started.
export function weekChoices(isTest, now = Date.now(), length = 8) {
  const today = cyprusToday(now)
  const monday = addDays(today, -((utc(today).getUTCDay() + 6) % 7))
  return Array.from({ length }, (_, i) => addDays(monday, 7 * (i + (isTest ? 0 : 1))))
}

export function dayLabel(date) {
  if (!isDate(date)) return 'unknown date'
  const d = utc(date)
  return `${DAYS[d.getUTCDay()]} ${d.getUTCDate()} ${MONTHS[d.getUTCMonth()]} ${d.getUTCFullYear()}`
}

export function weekLabel(week) {
  if (!isDate(week)) return 'unknown week'
  const a = utc(week)
  const b = utc(addDays(week, 6))
  const from = a.getUTCMonth() === b.getUTCMonth() ? `${a.getUTCDate()}` : `${a.getUTCDate()} ${MONTHS[a.getUTCMonth()]}`
  return `${from} – ${b.getUTCDate()} ${MONTHS[b.getUTCMonth()]} ${b.getUTCFullYear()}`
}

// A server timestamp as the Cyprus wall clock.
export function instantLabel(iso) {
  const d = cyprusWallClock(iso)
  return d ? `${dayLabel(ymd(d))}, ${d.toISOString().slice(11, 16)}` : 'unknown time'
}
