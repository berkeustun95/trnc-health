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

// Open question for Berke: a postponed match left on its old date has no score and WILL flag every day. No lookback limit and
// no postponed special case on purpose, until he decides.
export function findUnscored(rows, now = Date.now()) {
  const flagged = []
  let noKickoff = 0
  for (const r of rows) {
    if (!missing(r.home_score) && !missing(r.away_score)) continue
    const at = effectiveKickoffMs(r)
    if (at === null) { noKickoff++; continue }
    if (at <= now - OVERDUE_H * 36e5) flagged.push(r)
  }
  return { flagged, noKickoff }
}

const localOf = r => r.match_local || r.kickoff_at
const team = (tr, en) => tr || en || '?'

export function describe(r, leagueNames = {}) {
  const league = leagueNames[r.league_id] || `league ${r.league_id}`
  return `${league}, week ${r.week}, match ${r.match_id}, ${localOf(r)}: ${team(r.home_team_tr, r.home_team_en)} - ${team(r.away_team_tr, r.away_team_en)}`
}

// ktff_fixtures cannot legitimately be empty once Canlı Skor is live: an empty read (dropped anon policy, emptied table) is an error, not a pass.
export const fixturesReadUsable = rows => Array.isArray(rows) && rows.length > 0
