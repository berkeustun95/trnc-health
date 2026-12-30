// Canlı Skor Home tile: which match, in what state, with which emblem(s). Pure: no React Native, no text, no reads.
// Rows as the tables hold them: ktff_team_follows, ktff_match_follows, ktff_fixtures (BOTH leagues).
import { eateryCyprusNow } from '../constants/eatery.js'

const PLAIN = Object.freeze({ state: 'plain', match: null, source: null, day: null, kickoffAt: null, score: null, showDate: false, emblems: Object.freeze([]) })

// No score this long after kick-off means postponed or KTFF is late: the tile stops saying "started" and shows the date.
const NO_SCORE_AFTER_MS = 3 * 3600e3

const idOf = v => (v === null || v === undefined || v === '' ? null : String(v))
const rows = list => (Array.isArray(list) ? list.filter(r => r && typeof r === 'object') : [])
const goals = v => (v === null || v === undefined ? '' : String(v).trim())

// Calendar arithmetic on a 'YYYY-MM-DD', so summer time cannot move the boundary.
function nextDay(day) {
  const [y, m, d] = day.split('-').map(Number)
  return new Date(Date.UTC(y, m - 1, d + 1)).toISOString().slice(0, 10)
}

// One fixture row read at `now`, or null when it has nothing to show (no id or day, or day-only, unscored and over).
// match_local is TRNC wall time already (screens/LiveScoresScreen.js parseLocal); 00:00 there means "time not fixed".
// live = { minute, home, away } from a live feed, or undefined.
function readMatch(m, nowMs, today, live) {
  const id = idOf(m.match_id)
  const local = /^(\d{4}-\d{2}-\d{2})(?: (\d{2}:\d{2}))?/.exec(typeof m.match_local === 'string' ? m.match_local : '')
  if (id === null || !local) return null
  const [, day, time] = local
  const parsed = Date.parse(m.kickoff_at)
  const at = Number.isFinite(parsed) ? parsed : null
  const timed = !!time && time !== '00:00' && at !== null
  const base = { id, m, day, at, kickoffAt: null, score: null }
  const home = goals(m.home_score), away = goals(m.away_score)
  if (home !== '' && away !== '') {
    return { ...base, state: 'final', score: { home, away }, group: today <= nextDay(day) ? 'recent' : 'stale' }
  }
  if (!timed) return today <= day ? { ...base, state: 'day', group: 'next' } : null
  if (nowMs < at) return { ...base, state: 'countdown', kickoffAt: at, group: 'next' }
  if (today > nextDay(day)) return { ...base, state: 'waiting', group: 'stale' }
  if (live) return { ...base, state: 'live', minute: live.minute ?? null, score: { home: goals(live.home), away: goals(live.away) }, group: 'recent' }
  return { ...base, state: nowMs - at < NO_SCORE_AFTER_MS ? 'started' : 'waiting', group: 'recent' }
}

const distance = (x, nowMs) => (x.at === null ? Infinity : Math.abs(x.at - nowMs))
// Nearest kick-off to now; a tie goes to the later day or kick-off, then the lower match id.
const nearest = (list, nowMs) => [...list].sort((a, b) =>
  (distance(a, nowMs) - distance(b, nowMs) || 0)
  || b.day.localeCompare(a.day) || (b.at || 0) - (a.at || 0)
  || a.id.localeCompare(b.id, 'en', { numeric: true }))[0] || null

// team id -> does a follow cover it on this fixture. Same rule as ktff_team_follow_matches (20261275): KTFF's team_id is not
// proven unique across leagues, so another league counts only when the id is seen in one league (here: of the given matches).
function teamCover(teamFollows, matches) {
  const leagues = new Map()
  for (const m of matches) {
    for (const t of [idOf(m.home_team_id), idOf(m.away_team_id)]) {
      if (t === null) continue
      if (!leagues.has(t)) leagues.set(t, new Set())
      leagues.get(t).add(idOf(m.league_id))
    }
  }
  return (follow, m, teamId) => {
    const t = idOf(teamId)
    return t !== null && idOf(follow.team_id) === t && (idOf(follow.league_id) === idOf(m.league_id) || leagues.get(t)?.size === 1)
  }
}

// The same allowed prefix as TeamLogo in screens/LiveScoresScreen.js: our team-logos bucket and nothing else.
function emblem(m, side, supabaseUrl) {
  const prefix = `${(supabaseUrl || '').replace(/\/+$/, '')}/storage/v1/object/public/team-logos/`
  const url = m[`${side}_logo_url`]
  const uri = typeof url === 'string' && url.startsWith(prefix) && !url.includes('..') ? url : null
  return { side, teamId: m[`${side}_team_id`] ?? null, uri, fallback: uri === null }
}

// `live` ({ [match_id]: { minute, home, away } }) is the seam for a KTFF live feed. Nobody passes it yet: without it a
// running match is 'started' and shows no score.
export function liveScoreTile({ teamFollows, matchFollows, matches, live = null, now = new Date(), supabaseUrl = process.env.EXPO_PUBLIC_SUPABASE_URL } = {}) {
  const nowDate = new Date(now)
  const nowMs = nowDate.getTime()
  if (!Number.isFinite(nowMs)) return PLAIN
  const today = eateryCyprusNow(nowDate).date
  const teams = rows(teamFollows)
  const belled = new Set(rows(matchFollows).map(f => idOf(f.match_id)).filter(id => id !== null))
  const fixtures = rows(matches)
  const covers = teamCover(teams, fixtures)
  const sides = m => ['home', 'away'].filter(side => teams.some(f => covers(f, m, m[`${side}_team_id`])))

  const read = fixtures.map(m => readMatch(m, nowMs, today, live?.[m.match_id])).filter(Boolean)
  const current = read.filter(x => x.group !== 'stale')

  let source = 'bell'
  let pick = nearest(current.filter(x => belled.has(x.id)), nowMs)
  if (!pick) {
    // One match per followed team (its recent one before its next one), then the nearest of those.
    const perTeam = teams.map(f => {
      const own = current.filter(x => covers(f, x.m, x.m.home_team_id) || covers(f, x.m, x.m.away_team_id))
      const recent = own.filter(x => x.group === 'recent')
      return nearest(recent.length ? recent : own, nowMs)
    })
    pick = nearest(perTeam.filter(Boolean), nowMs)
    source = 'team'
  }
  if (!pick) {
    pick = nearest(read.filter(x => x.group === 'stale' && (belled.has(x.id) || sides(x.m).length)), nowMs)
    if (!pick) return PLAIN
    source = belled.has(pick.id) ? 'bell' : 'team'
  }

  const followed = sides(pick.m)
  return {
    state: pick.state,
    match: pick.m,
    source,
    day: pick.day,
    kickoffAt: pick.kickoffAt,
    score: pick.score,
    minute: pick.minute ?? null,
    showDate: pick.group === 'stale',
    emblems: (followed.length === 1 ? followed : ['home', 'away']).map(side => emblem(pick.m, side, supabaseUrl)),
  }
}
