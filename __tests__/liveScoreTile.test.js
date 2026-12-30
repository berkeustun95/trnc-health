// Canlı Skor Home tile (utils/liveScoreTile.js): which match, which state, which emblem(s). All rows are made up.
// match_local is Famagusta wall time, kickoff_at the UTC instant: UTC+2 in winter, UTC+3 in summer.
const { liveScoreTile } = require('../utils/liveScoreTile')

const URL_ = 'https://example.supabase.co'
const logo = t => `${URL_}/storage/v1/object/public/team-logos/ktff/${t}.png`

// local 'YYYY-MM-DD HH:mm', offset = Famagusta's on that day.
const match = (match_id, local, over = {}) => {
  const offset = over.offset ?? '+02:00'
  const { offset: _o, ...rest } = over
  return {
    match_id, league_id: 1, match_local: local, kickoff_at: `${local.replace(' ', 'T')}:00${offset}`,
    home_team_id: 10, away_team_id: 20, home_logo_url: logo(10), away_logo_url: logo(20), home_score: null, away_score: null,
    ...rest,
  }
}
const scored = { home_score: '2', away_score: '1' }
const team = (team_id, league_id = 1) => ({ team_id, league_id })
const bell = match_id => ({ match_id })
const tile = (now, { teams = [], bells = [], matches = [] }) =>
  liveScoreTile({ teamFollows: teams, matchFollows: bells, matches, now: new Date(now), supabaseUrl: URL_ })
const sidesOf = r => r.emblems.map(e => e.side)

const SAT = '2027-01-09 14:00' // 12:00Z
const M = match(1, SAT)
const NEXT = match(2, '2027-01-16 14:00')

describe('plain', () => {
  test('nothing followed or belled', () => {
    expect(tile('2027-01-09T09:00:00Z', { matches: [M] })).toEqual({
      state: 'plain', match: null, source: null, day: null, kickoffAt: null, score: null, showDate: false, emblems: [],
    })
  })
  test('follows with no usable match', () => {
    expect(tile('2027-01-09T09:00:00Z', { teams: [team(99)], bells: [bell(99)], matches: [M] }).state).toBe('plain')
    expect(tile('2027-01-09T09:00:00Z', { teams: [team(10)] }).state).toBe('plain')
  })
  test('no input, null input, bad now', () => {
    expect(liveScoreTile().state).toBe('plain')
    expect(liveScoreTile({ teamFollows: null, matchFollows: null, matches: null }).state).toBe('plain')
    expect(liveScoreTile({ teamFollows: [team(10)], matches: [M], now: 'nonsense' }).state).toBe('plain')
  })
  test('null and malformed rows are skipped, not thrown on', () => {
    const bad = [null, undefined, 7, 'x', {}, match(null, SAT), match(3, SAT, { match_local: null }), match(4, SAT, { match_local: 'soon' })]
    const r = tile('2027-01-09T09:00:00Z', { teams: [null, {}, team(10)], bells: [null, {}, bell(null)], matches: [...bad, M] })
    expect(r.match).toBe(M)
    expect(tile('2027-01-09T09:00:00Z', { teams: [team(10)], matches: bad }).state).toBe('plain')
  })
  test('a null team id on the fixture is followed by nobody', () => {
    const r = tile('2027-01-09T09:00:00Z', { teams: [{ team_id: null, league_id: 1 }], matches: [match(1, SAT, { home_team_id: null })] })
    expect(r.state).toBe('plain')
  })
})

describe('states of one match', () => {
  const on = now => tile(now, { teams: [team(10)], matches: [M] })

  test('countdown until the kick-off instant, then started with no score', () => {
    const before = on('2027-01-09T11:59:59Z')
    expect(before).toMatchObject({ state: 'countdown', kickoffAt: Date.parse('2027-01-09T12:00:00Z'), day: '2027-01-09', score: null })
    expect(on('2027-01-09T12:00:00Z')).toMatchObject({ state: 'started', kickoffAt: null, score: null, showDate: false })
  })
  test('00:00 is day only, through the end of that day, never started', () => {
    const tbd = match(1, '2027-01-09 00:00')
    const at = now => tile(now, { teams: [team(10)], matches: [tbd] })
    expect(at('2027-01-05T10:00:00Z')).toMatchObject({ state: 'day', day: '2027-01-09', kickoffAt: null })
    expect(at('2027-01-08T21:59:59Z').state).toBe('day')   // 23:59:59 the night before
    expect(at('2027-01-08T22:00:00Z').state).toBe('day')   // its own 00:00
    expect(at('2027-01-09T21:59:59Z').state).toBe('day')
    expect(at('2027-01-09T22:00:00Z').state).toBe('plain')
  })
  test('00:00 match with a result the next day is final', () => {
    const r = tile('2027-01-10T10:00:00Z', { teams: [team(10)], matches: [match(1, '2027-01-09 00:00', scored)] })
    expect(r).toMatchObject({ state: 'final', score: { home: '2', away: '1' }, showDate: false })
  })
  test('a time with no readable instant is day only', () => {
    expect(tile('2027-01-09T13:00:00Z', { teams: [team(10)], matches: [match(1, SAT, { kickoff_at: null })] }).state).toBe('day')
  })
  test('"0" and 0 are results; an empty, blank or missing side is not', () => {
    const at = over => tile('2027-01-09T14:00:00Z', { teams: [team(10)], matches: [match(1, SAT, over)] })
    expect(at({ home_score: '0', away_score: '0' })).toMatchObject({ state: 'final', score: { home: '0', away: '0' } })
    expect(at({ home_score: 0, away_score: 0 })).toMatchObject({ state: 'final', score: { home: '0', away: '0' } })
    expect(at({ home_score: '', away_score: '' }).state).toBe('started')
    expect(at({ home_score: ' ', away_score: '1' }).state).toBe('started')
    expect(at({ home_score: '1', away_score: null }).state).toBe('started')
  })
  test('no score 3 hours after kick-off (postponed, or KTFF is late): the match date, until a score arrives', () => {
    expect(on('2027-01-09T14:59:59Z').state).toBe('started')
    expect(on('2027-01-09T15:00:00Z')).toMatchObject({ state: 'waiting', match: M, day: '2027-01-09', kickoffAt: null, score: null })
    expect(on('2027-01-20T10:00:00Z')).toMatchObject({ state: 'waiting', match: M })
    const late = { ...M, ...scored }
    expect(tile('2027-01-09T15:00:00Z', { teams: [team(10)], matches: [late] }).state).toBe('final')
  })
  test('the date gives way to the next match after the end of the day after, and to a newer result', () => {
    const at = now => tile(now, { teams: [team(10)], matches: [M, NEXT] })
    expect(at('2027-01-10T21:59:59Z')).toMatchObject({ state: 'waiting', match: M })
    expect(at('2027-01-10T22:00:00Z')).toMatchObject({ state: 'countdown', match: NEXT })
    const newer = { ...NEXT, ...scored }
    expect(tile('2027-01-20T10:00:00Z', { teams: [team(10)], matches: [M, newer] }).match).toBe(newer)
  })
  test('a moved match counts down to its new time', () => {
    const moved = match(1, '2027-01-13 14:00')
    expect(tile('2027-01-09T16:00:00Z', { teams: [team(10)], matches: [moved] })).toMatchObject({ state: 'countdown', match: moved })
  })
  test('a live feed still wins after 3 hours', () => {
    const r = liveScoreTile({ teamFollows: [team(10)], matches: [M], live: { 1: { minute: 120, home: 1, away: 1 } }, now: new Date('2027-01-09T15:30:00Z'), supabaseUrl: URL_ })
    expect(r).toMatchObject({ state: 'live', minute: 120 })
  })
})

describe('result window', () => {
  const done = match(1, SAT, scored)
  const at = now => tile(now, { teams: [team(10)], matches: [done, NEXT] })

  test('kept to the end of the day after, then the next match', () => {
    expect(at('2027-01-10T21:59:59Z')).toMatchObject({ state: 'final', match: done, showDate: false })
    expect(at('2027-01-10T22:00:00Z')).toMatchObject({ state: 'countdown', match: NEXT })
  })
  test('no next match: the last result stays, flagged for its date', () => {
    const older = match(3, '2027-01-02 14:00', scored)
    const r = tile('2027-02-20T10:00:00Z', { teams: [team(10)], matches: [older, done] })
    expect(r).toMatchObject({ state: 'final', match: done, showDate: true, source: 'team' })
    expect(tile('2027-01-10T22:00:00Z', { teams: [team(10)], matches: [done] })).toMatchObject({ match: done, showDate: true })
  })
  test('the same for a bell on its own', () => {
    expect(tile('2027-02-20T10:00:00Z', { bells: [bell(1)], matches: [done] })).toMatchObject({ source: 'bell', showDate: true })
  })
  test('for one team: recent result or started match before the next one, even when the next is nearer', () => {
    const soon = match(2, '2027-01-10 20:00')
    expect(tile('2027-01-10T17:00:00Z', { teams: [team(10)], matches: [soon, done] }).match).toBe(done)
    expect(tile('2027-01-10T17:00:00Z', { teams: [team(10)], matches: [soon, M] })).toMatchObject({ state: 'waiting', match: M })
  })
  test('a stale result loses to anything current from another followed team or a bell', () => {
    const old = match(1, SAT, scored)
    const far = match(5, '2027-03-06 14:00', { home_team_id: 30, away_team_id: 40 })
    const now = '2027-01-12T10:00:00Z'
    expect(tile(now, { teams: [team(10), team(30)], matches: [old, far] }).match).toBe(far)
    expect(tile(now, { teams: [team(10)], bells: [bell(5)], matches: [old, far] })).toMatchObject({ match: far, source: 'bell' })
  })
  test('across followed teams the nearest of their matches is shown', () => {
    const other = match(5, '2027-01-11 14:00', { home_team_id: 30, away_team_id: 40 })
    expect(tile('2027-01-10T20:00:00Z', { teams: [team(10), team(30)], matches: [done, other] }).match).toBe(other)
    expect(tile('2027-01-09T16:00:00Z', { teams: [team(10), team(30)], matches: [done, other] }).match).toBe(done)
  })
})

describe('summer time', () => {
  const at = (m, now) => tile(now, { teams: [team(10)], matches: [m] })

  test('summer day ends at 21:00Z', () => {
    const m = match(1, '2027-06-05 17:00', { offset: '+03:00', ...scored })
    expect(at(m, '2027-06-06T20:59:59Z').showDate).toBe(false)
    expect(at(m, '2027-06-06T21:00:00Z').showDate).toBe(true)
  })
  test('clocks go back inside the window (25 Oct 2026): it ends on winter time', () => {
    const m = match(1, '2026-10-24 17:00', { offset: '+03:00', ...scored })
    expect(at(m, '2026-10-25T21:59:59Z').showDate).toBe(false)
    expect(at(m, '2026-10-25T22:00:00Z').showDate).toBe(true)
  })
  test('clocks go forward inside the window (28 Mar 2027): it ends on summer time', () => {
    const m = match(1, '2027-03-27 17:00', scored)
    expect(at(m, '2027-03-28T20:59:59Z').showDate).toBe(false)
    expect(at(m, '2027-03-28T21:00:00Z').showDate).toBe(true)
  })
  test('a 00:00 match on a change day lasts exactly that local day', () => {
    const m = match(1, '2026-10-25 00:00', { offset: '+03:00' })
    expect(at(m, '2026-10-25T21:59:59Z').state).toBe('day')
    expect(at(m, '2026-10-25T22:00:00Z').state).toBe('plain')
  })
})

describe('bells', () => {
  const mine = match(1, '2027-01-09 14:00')
  const far = match(5, '2027-02-06 14:00', { home_team_id: 30, away_team_id: 40 })
  const farther = match(6, '2027-02-13 14:00', { home_team_id: 50, away_team_id: 60 })

  test('a current bell beats a nearer followed-team match', () => {
    expect(tile('2027-01-09T09:00:00Z', { teams: [team(10)], bells: [bell(5)], matches: [mine, far] }))
      .toMatchObject({ match: far, source: 'bell' })
  })
  test('a bell stays current while started and while its result is in the window', () => {
    const teamSoon = match(9, '2027-02-06 20:00')
    const follow = { teams: [team(10)], bells: [bell(5)] }
    expect(tile('2027-02-06T13:00:00Z', { ...follow, matches: [far, teamSoon] })).toMatchObject({ state: 'started', match: far })
    expect(tile('2027-02-06T17:00:00Z', { ...follow, matches: [far, teamSoon] })).toMatchObject({ state: 'waiting', match: far })
    const result = { ...far, ...scored }
    expect(tile('2027-02-07T21:59:59Z', { ...follow, matches: [result, match(9, '2027-02-08 01:00')] }).match).toBe(result)
  })
  test('once the bell is over, the followed team is back', () => {
    const next = match(9, '2027-02-20 14:00')
    const r = tile('2027-02-07T22:00:00Z', { teams: [team(10)], bells: [bell(5)], matches: [{ ...far, ...scored }, next] })
    expect(r).toMatchObject({ match: next, source: 'team' })
  })
  test('several bells: nearest to now, before or after', () => {
    const bells = [bell(5), bell(6)]
    expect(tile('2027-01-20T10:00:00Z', { bells, matches: [farther, far] }).match).toBe(far)
    const past = match(5, '2027-02-12 14:00', { ...scored, home_team_id: 30 })
    expect(tile('2027-02-13T01:00:00Z', { bells, matches: [farther, past] }).match).toBe(farther)
    expect(tile('2027-02-12T13:00:00Z', { bells, matches: [farther, past] }).match).toBe(past)
  })
  test('a tie does not depend on input order', () => {
    const a = match(7, SAT), b = match(11, SAT, { home_team_id: 30, away_team_id: 40 })
    for (const matches of [[a, b], [b, a]]) {
      expect(tile('2027-01-09T09:00:00Z', { bells: [bell(11), bell(7)], matches }).match).toBe(a)
      expect(tile('2027-01-09T09:00:00Z', { teams: [team(30), team(10)], matches }).match).toBe(a)
    }
  })
  test('string and numeric ids are the same id', () => {
    expect(tile('2027-01-09T09:00:00Z', { bells: [bell('5')], matches: [far] }).match).toBe(far)
    const r = tile('2027-01-09T09:00:00Z', { teams: [{ team_id: '30', league_id: '1' }], matches: [far] })
    expect(sidesOf(r)).toEqual(['home'])
  })
})

describe('leagues (team_id is not proven unique across them)', () => {
  const now = '2027-01-09T09:00:00Z'
  const second = match(8, '2027-01-09 13:00', { league_id: 2 })

  test('an id seen in both leagues follows only the league it was followed in', () => {
    const r = tile(now, { teams: [team(10, 1)], matches: [second, M] })
    expect(r.match).toBe(M)
  })
  test('a team that moved league keeps its follow', () => {
    expect(tile(now, { teams: [team(10, 1)], matches: [second] }).match).toBe(second)
  })
})

describe('emblems', () => {
  const now = '2027-01-09T09:00:00Z'

  test('one followed team: its emblem, home or away', () => {
    expect(tile(now, { teams: [team(10)], matches: [M] }).emblems).toEqual([{ side: 'home', teamId: 10, uri: logo(10), fallback: false }])
    expect(sidesOf(tile(now, { teams: [team(20)], matches: [M] }))).toEqual(['away'])
  })
  test('both teams followed: both', () => {
    expect(sidesOf(tile(now, { teams: [team(20), team(10)], matches: [M] }))).toEqual(['home', 'away'])
  })
  test('bell only, neither followed: both', () => {
    expect(sidesOf(tile(now, { teams: [team(99)], bells: [bell(1)], matches: [M] }))).toEqual(['home', 'away'])
  })
  test('belled match with one followed team: that emblem', () => {
    const r = tile(now, { teams: [team(20)], bells: [bell(1)], matches: [M] })
    expect(r.source).toBe('bell')
    expect(sidesOf(r)).toEqual(['away'])
  })
  test.each([
    ['missing', null], ['empty', ''], ['not a string', 5], ['another host', 'https://ktff.org/a.png'],
    ['another bucket', `${URL_}/storage/v1/object/public/avatars/a.png`],
    ['look-alike host', 'https://example.supabase.co.evil.test/storage/v1/object/public/team-logos/a.png'],
    ['path that climbs out of the bucket', `${URL_}/storage/v1/object/public/team-logos/../avatars/a.png`],
  ])('%s logo: fallback, per emblem', (_name, url) => {
    const r = tile(now, { bells: [bell(1)], matches: [match(1, SAT, { home_logo_url: url })] })
    expect(r.emblems).toEqual([
      { side: 'home', teamId: 10, uri: null, fallback: true },
      { side: 'away', teamId: 20, uri: logo(20), fallback: false },
    ])
  })
})
