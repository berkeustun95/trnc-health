// The KTFF "kicked off, still no score" rule (Berke, 2026-12-10: "The daily health check flags any match that kicked off
// 6+ hours ago and still has no score."). Pure: rows + now in, flagged rows out. Used by scripts/check-ktff-scores.mjs.
import { localToUtcIso } from '../../supabase/functions/_shared/ktff.mjs'

export const OVERDUE_H = 6

const missing = v => v === null || v === undefined || String(v).trim() === ''

// 'YYYY-MM-DD 00:00' of the day after a 'YYYY-MM-DD HH:mm' local string
function nextLocalMidnight(local) {
  const m = /^(\d{4})-(\d{2})-(\d{2}) /.exec(local)
  if (!m) return null
  const d = new Date(Date.UTC(+m[1], +m[2] - 1, +m[3] + 1))
  return `${d.toISOString().slice(0, 10)} 00:00`
}

// The instant the match counts as started, or null when it cannot be judged.
// KTFF writes "00:00" when no kick-off time has been set, so a 00:00 match_local is a placeholder, not a midnight kick-off.
// Its real time is unknown: treat it as the END of that local day (Asia/Famagusta), so it can flag only from 06:00 local the
// day AFTER the match date, never at 06:00 on match day while the game may still be ahead.
export function effectiveKickoffMs(row) {
  if (!row.kickoff_at) return null
  const ko = Date.parse(row.kickoff_at)
  if (Number.isNaN(ko)) return null
  if (typeof row.match_local === 'string' && row.match_local.endsWith(' 00:00')) {
    const end = nextLocalMidnight(row.match_local)
    const iso = end && localToUtcIso(end)
    return iso ? Date.parse(iso) : null
  }
  return ko
}

// Age-out (Berke, 2026-12-10: "A match with no score is flagged for 3 days after its kick-off date, then that match is no longer
// flagged. '00:00' placeholder matches still count from the end of their day."). All dates are Asia/Famagusta calendar dates.
//   D_ko  = the Famagusta date of the kick-off; for a 00:00 placeholder, the match_local date itself.
//   D_run = the Famagusta date of `now`.
// A match is flagged only when BOTH hold:
//   (1) no score, and the effective kick-off is OVERDUE_H (6 h) or more before now (a placeholder: the end of its day);
//   (2) D_run <= D_ko + AGE_OUT_DAYS (3).
// From D_ko + 4 it is no longer flagged (counted as agedOut). With daily-health at 07:07 Famagusta, an evening match is flagged on
// the runs of D+1, D+2 and D+3, and a placeholder on the same three. A postponed match left on its old date therefore stops
// flagging by itself after three runs. Calendar dates, never 24 h blocks, so the DST change (25 Oct 2026) cannot shift a boundary.
export const AGE_OUT_DAYS = 3

const FAMAGUSTA_DAY = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Famagusta', year: 'numeric', month: '2-digit', day: '2-digit' })
const dayNumber = ymd => { const [y, m, d] = ymd.split('-').map(Number); return Date.UTC(y, m - 1, d) / 864e5 }
const famDay = ms => dayNumber(FAMAGUSTA_DAY.format(ms))

// D_ko as a day number, or null when it cannot be read.
function kickoffDay(row) {
  if (typeof row.match_local === 'string' && row.match_local.endsWith(' 00:00')) {
    const m = /^(\d{4}-\d{2}-\d{2}) /.exec(row.match_local)
    return m ? dayNumber(m[1]) : null
  }
  return famDay(Date.parse(row.kickoff_at))
}

export function findUnscored(rows, now = Date.now()) {
  const flagged = []
  let noKickoff = 0
  let agedOut = 0
  const runDay = famDay(now)
  for (const r of rows) {
    if (!missing(r.home_score) && !missing(r.away_score)) continue
    const at = effectiveKickoffMs(r)
    if (at === null) { noKickoff++; continue }
    if (at > now - OVERDUE_H * 36e5) continue
    const ko = kickoffDay(r)
    if (ko === null) { noKickoff++; continue }
    if (runDay > ko + AGE_OUT_DAYS) { agedOut++; continue }
    flagged.push(r)
  }
  return { flagged, noKickoff, agedOut }
}

const localOf = r => r.match_local || r.kickoff_at
const team = (tr, en) => tr || en || '?'

export function describe(r, leagueNames = {}) {
  const league = leagueNames[r.league_id] || `league ${r.league_id}`
  return `${league}, week ${r.week}, match ${r.match_id}, ${localOf(r)}: ${team(r.home_team_tr, r.home_team_en)} - ${team(r.away_team_tr, r.away_team_en)}`
}

// ktff_fixtures cannot legitimately be empty once Canlı Skor is live: an empty read (dropped anon policy, emptied table) is an error, not a pass.
export const fixturesReadUsable = rows => Array.isArray(rows) && rows.length > 0
