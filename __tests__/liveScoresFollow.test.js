// Canlı Skor follow, rendered: the real LiveScoresScreen over a mocked supabase. Evidence about wiring (what shows when the
// flag is off or on, what each tap writes, what the screen does with a refusal), not about layout on a phone.
import { render, screen, fireEvent, waitFor } from '@testing-library/react-native'
import { t } from '../constants/i18n'

const mockFlag = { on: true }
const mockState = { perm: 'granted' }
const mockDb = {}
jest.mock('react-native-safe-area-context', () => require('react-native-safe-area-context/jest/mock').default)
jest.mock('@expo/vector-icons', () => ({ Ionicons: () => null }))
jest.mock('@react-native-async-storage/async-storage', () => require('@react-native-async-storage/async-storage/jest/async-storage-mock'))
jest.mock('expo-notifications', () => ({ getPermissionsAsync: jest.fn(async () => ({ status: mockState.perm })) }))
jest.mock('../constants/redesign', () => ({ REDESIGN: true, get KTFF_FOLLOW() { return mockFlag.on } }))
jest.mock('../lib/supabase', () => {
  const run = q => {
    const d = mockDb
    const log = { table: q.table, op: q.op, eq: { ...q.eq }, inn: q.inn, row: q.row, opts: q.opts }
    d.calls.push(log)
    const fail = d.fail[`${q.table}:${q.op}`]
    if (fail) return { data: null, error: fail }
    if (q.table === 'ktff_leagues') return { data: d.leagues, error: null }
    if (q.table === 'ktff_fixtures') {
      if (q.inn) return { data: d.fixtures.filter(m => q.inn[1].includes(m.match_id)), error: null }
      return { data: d.fixtures.filter(m => m.league_id === q.eq.league_id && m.week === q.eq.week), error: null }
    }
    if (q.table === 'ktff_standings') {
      if (q.inn) return { data: d.standings.filter(r => q.inn[1].includes(r.team_id)), error: null }
      return { data: d.standings.filter(r => r.league_id === q.eq.league_id), error: null }
    }
    if (q.table === 'ktff_team_follows') {
      if (q.op === 'upsert') { d.teams.push({ team_id: q.row.team_id, league_id: q.row.league_id, team_name: 'x' }); return { data: null, error: null } }
      if (q.op === 'delete') { d.teams = d.teams.filter(x => x.team_id !== q.eq.team_id); return { data: null, error: null } }
      return { data: d.teams, error: null }
    }
    if (q.table === 'ktff_match_follows') {
      if (q.op === 'upsert') { d.matches.push({ match_id: q.row.match_id }); return { data: null, error: null } }
      if (q.op === 'delete') { d.matches = d.matches.filter(x => x.match_id !== q.eq.match_id); return { data: null, error: null } }
      return { data: d.matches, error: null }
    }
    if (q.table === 'ktff_follow_settings') {
      if (q.op === 'upsert') { d.settings = { push_on: q.row.push_on }; return { data: null, error: null } }
      return { data: d.settings, error: null }
    }
    return { data: [], error: null }
  }
  const from = table => {
    const q = { table, op: 'select', eq: {} }
    const chain = new Proxy({}, {
      get: (_, k) => {
        if (k === 'then') return res => res(run(q))
        return (...a) => {
          if (k === 'upsert') { q.op = 'upsert'; q.row = a[0]; q.opts = a[1] }
          else if (k === 'delete') q.op = 'delete'
          else if (k === 'eq') q.eq[a[0]] = a[1]
          else if (k === 'in') q.inn = a
          return chain
        }
      },
    })
    return chain
  }
  return { supabase: { from }, isGuest: s => s?.user?.is_anonymous === true }
})

const LiveScoresScreen = require('../screens/LiveScoresScreen').default
const L = 'English'
const session = { user: { id: 'me-uid' } }
const lg = id => ({ league_id: id, name_tr: id === 1 ? 'Süper Lig' : '1. Lig', name_en: id === 1 ? 'Super League' : 'First League', logo_url: null, available_weeks: [1, 2, 3], current_week: 2, legend: [] })
const fx = (match_id, league_id, week, home, away, ids, score) => ({
  match_id, league_id, week, home_team_tr: home, away_team_tr: away, home_team_id: ids[0], away_team_id: ids[1],
  home_score: score ? score[0] : null, away_score: score ? score[1] : null,
  match_local: '2026-12-20 15:00', kickoff_at: '2026-12-20T13:00:00Z', home_logo_url: null, away_logo_url: null,
})
const row = (team_id, team_tr, rank) => ({ league_id: 1, team_id, team_tr, rank, points: 10, played: 5, won: 3, drawn: 1, lost: 1, goal_difference: 4, logo_url: null })
const reset = () => {
  mockFlag.on = true; mockState.perm = 'granted'
  Object.assign(mockDb, {
    calls: [], fail: {}, teams: [], matches: [], settings: null, leagues: [lg(1), lg(2)],
    fixtures: [
      fx(1, 1, 2, 'Played A', 'Played B', [20, 21], [2, 1]),
      fx(2, 1, 2, 'Alpha', 'Beta', [10, 11]),
      fx(3, 1, 2, 'Gamma', 'Delta', [12, 13]),
      fx(4, 2, 3, 'Omega', 'Sigma', [30, 31]),
    ],
    standings: [row(10, 'Alpha', 1), row(11, 'Beta', 2)],
  })
}
const mount = async (props = {}) => {
  const r = await render(<LiveScoresScreen lang={L} onBack={() => {}} session={session} {...props} />)
  await screen.findByText('Week 2')
  return r
}
const openStandings = async () => { await fireEvent.press(screen.getByText(t('lsTabStandings', L))); await screen.findByLabelText('1. Alpha, 10 Pts') }
const writes = table => mockDb.calls.filter(c => c.table === table && c.op !== 'select')

beforeEach(reset)

describe('flag off (dark): the screen is what it was', () => {
  test('no Takip pill, no bell, no star, and the follow tables are never read', async () => {
    mockFlag.on = false
    await mount()
    expect(screen.queryByText(t('lsTabFollowing', L))).toBeNull()
    expect(screen.queryAllByLabelText(/^Follow the match/)).toHaveLength(0)
    await openStandings()
    expect(screen.queryAllByLabelText(/^Follow /)).toHaveLength(0)
    expect(mockDb.calls.some(c => /follow/.test(c.table))).toBe(false)
  })
  test('flag on but no session user: still nothing', async () => {
    await render(<LiveScoresScreen lang={L} onBack={() => {}} session={null} />)
    await screen.findByText('Week 2')
    expect(screen.queryByText(t('lsTabFollowing', L))).toBeNull()
    expect(screen.queryAllByLabelText(/^Follow the match/)).toHaveLength(0)
  })
})

describe('flag on', () => {
  test('a bell only on matches with no score; a star on every standings row; the Takip pill', async () => {
    await mount()
    expect(screen.getByText(t('lsTabFollowing', L))).toBeTruthy()
    expect(screen.getAllByLabelText(/^Follow the match/)).toHaveLength(2)
    expect(screen.queryByLabelText('Follow the match Played A – Played B')).toBeNull()
    await openStandings()
    expect(screen.getByLabelText('Follow Alpha')).toBeTruthy()
    expect(screen.getByLabelText('Follow Beta')).toBeTruthy()
  })

  test('a team limit refusal (KF005) shows the friendly message and puts the star back', async () => {
    mockDb.fail['ktff_team_follows:upsert'] = { code: 'KF005' }
    await mount()
    await openStandings()
    await fireEvent.press(screen.getByLabelText('Follow Alpha'))
    expect(await screen.findByText(t('lsFollowLimitTeams', L).replace('{n}', '10'))).toBeTruthy()
    expect(screen.getByLabelText('Follow Alpha')).toBeTruthy()
    expect(screen.queryByLabelText('Stop following Alpha')).toBeNull()
  })

  test('a match limit refusal (KF006) shows the friendly message with the cap and puts the bell back', async () => {
    mockDb.fail['ktff_match_follows:upsert'] = { code: 'KF006' }
    await mount()
    await fireEvent.press(screen.getByLabelText('Follow the match Alpha – Beta'))
    expect(await screen.findByText(t('lsFollowLimitMatches', L).replace('{n}', '30'))).toBeTruthy()
    expect(screen.getByLabelText('Follow the match Alpha – Beta')).toBeTruthy()
    expect(screen.queryByText(t('lsFollowError', L))).toBeNull()
  })

  test('a match refusal for a started match (KF004) says so', async () => {
    mockDb.fail['ktff_match_follows:upsert'] = { code: 'KF004' }
    await mount()
    await fireEvent.press(screen.getByLabelText('Follow the match Alpha – Beta'))
    expect(await screen.findByText(t('lsFollowStarted', L))).toBeTruthy()
  })

  test('a followed team marks its matches; tapping that bell explains and writes nothing', async () => {
    mockDb.teams = [{ team_id: 10, league_id: 1, team_name: 'Alpha' }]
    await mount()
    const bell = await screen.findByLabelText(t('lsFollowedViaTeam', L).replace('{team}', 'Alpha'))
    await fireEvent.press(bell)
    expect(await screen.findAllByText(t('lsFollowedViaTeam', L).replace('{team}', 'Alpha'))).toBeTruthy()
    expect(writes('ktff_match_follows')).toHaveLength(0)
  })

  test('the Takip switch writes push_on false to the settings row', async () => {
    await mount()
    await fireEvent.press(screen.getByText(t('lsTabFollowing', L)))
    const sw = await screen.findByLabelText(t('lsFollowPushTitle', L))
    await fireEvent(sw, 'valueChange', false)
    await waitFor(() => expect(writes('ktff_follow_settings')).toHaveLength(1))
    const w = writes('ktff_follow_settings')[0]
    expect(w.op).toBe('upsert')
    expect(w.row).toMatchObject({ user_id: 'me-uid', push_on: false })
    expect(w.opts).toEqual({ onConflict: 'user_id' })
  })

  test('a switch write that fails puts the switch back and says so', async () => {
    mockDb.fail['ktff_follow_settings:upsert'] = { code: '42501' }
    await mount()
    await fireEvent.press(screen.getByText(t('lsTabFollowing', L)))
    const sw = await screen.findByLabelText(t('lsFollowPushTitle', L))
    await fireEvent(sw, 'valueChange', false)
    expect(await screen.findByText(t('lsFollowError', L))).toBeTruthy()
    await waitFor(() => expect(screen.getByLabelText(t('lsFollowPushTitle', L)).props.value).toBe(true))
  })

  test('the Takip tab with nothing followed shows the empty state, not a blank page', async () => {
    await mount()
    await fireEvent.press(screen.getByText(t('lsTabFollowing', L)))
    expect(await screen.findByText(t('lsFollowEmptyTitle', L))).toBeTruthy()
  })

  test('a 00:00 kick-off reads as "time to be confirmed" and the match can still be followed', async () => {
    mockDb.fixtures[1] = { ...mockDb.fixtures[1], match_local: '2026-12-20 00:00' }
    await mount()
    expect(screen.getAllByText(t('lsTimeTbd', L)).length).toBeGreaterThan(0)
    expect(screen.queryByText('00:00')).toBeNull()
    expect(screen.getByLabelText('Follow the match Alpha – Beta')).toBeTruthy()
  })

  test('the Takip tab lists a follow and removes it; the league bar is hidden there', async () => {
    mockDb.teams = [{ team_id: 10, league_id: 1, team_name: 'Alpha' }]
    mockDb.matches = [{ match_id: 3 }, { match_id: 999 }]
    await mount()
    await fireEvent.press(screen.getByText(t('lsTabFollowing', L)))
    expect(await screen.findByLabelText('Stop following Gamma – Delta')).toBeTruthy()
    expect(screen.getByLabelText(t('lsFollowRemoveA11y', L).replace('{name}', t('lsFollowMatchGone', L)))).toBeTruthy()
    expect(screen.queryByText('First League')).toBeNull()
    await fireEvent.press(screen.getByLabelText('Stop following Alpha'))
    await waitFor(() => expect(writes('ktff_team_follows')).toHaveLength(1))
    expect(writes('ktff_team_follows')[0].op).toBe('delete')
  })

  test('a match followed in this visit shows by name in Takip, never as gone (no reload in between)', async () => {
    await mount()
    await fireEvent.press(screen.getByLabelText('Follow the match Alpha – Beta'))
    await waitFor(() => expect(writes('ktff_match_follows')).toHaveLength(1))
    const fixtureReads = () => mockDb.calls.filter(c => c.table === 'ktff_fixtures' && c.inn).length
    const before = fixtureReads()
    await fireEvent.press(screen.getByText(t('lsTabFollowing', L)))
    expect(await screen.findByLabelText('Stop following Alpha – Beta')).toBeTruthy()
    expect(screen.queryByText(t('lsFollowMatchGone', L))).toBeNull()
    expect(fixtureReads()).toBe(before)
  })

  test('the first add with notifications off asks once, and the row is still saved', async () => {
    mockState.perm = 'undetermined'
    const onAskPush = jest.fn()
    await mount({ onAskPush })
    await fireEvent.press(screen.getByLabelText('Follow the match Alpha – Beta'))
    await waitFor(() => expect(onAskPush).toHaveBeenCalledTimes(1))
    const w = writes('ktff_match_follows')
    expect(w).toHaveLength(1)
    expect(w[0].row).toEqual({ user_id: 'me-uid', match_id: 2 })
    expect(w[0].opts).toEqual({ onConflict: 'user_id,match_id', ignoreDuplicates: true })
    await fireEvent.press(await screen.findByLabelText('Follow the match Gamma – Delta'))
    await waitFor(() => expect(writes('ktff_match_follows')).toHaveLength(2))
    expect(onAskPush).toHaveBeenCalledTimes(1)
  })

  test('notifications already on: no ask', async () => {
    const onAskPush = jest.fn()
    await mount({ onAskPush })
    await fireEvent.press(screen.getByLabelText('Follow the match Alpha – Beta'))
    await waitFor(() => expect(writes('ktff_match_follows')).toHaveLength(1))
    expect(onAskPush).not.toHaveBeenCalled()
  })

  test('openAt: fixtures of that league and week are queried, and the request is consumed', async () => {
    const onOpenAtConsumed = jest.fn()
    await render(<LiveScoresScreen lang={L} onBack={() => {}} session={session}
      openAt={{ leagueId: 2, week: 3, at: 1 }} onOpenAtConsumed={onOpenAtConsumed} />)
    await screen.findByText('Week 3')
    const q = mockDb.calls.filter(c => c.table === 'ktff_fixtures' && !c.inn)
    expect(q[q.length - 1].eq).toMatchObject({ league_id: 2, week: 3 })
    expect(screen.getByText('Omega')).toBeTruthy()
    expect(onOpenAtConsumed).toHaveBeenCalled()
  })

  test('openAt is ignored while the flag is off', async () => {
    mockFlag.on = false
    await render(<LiveScoresScreen lang={L} onBack={() => {}} session={session} openAt={{ leagueId: 2, week: 3, at: 1 }} />)
    await screen.findByText('Week 2')
    expect(mockDb.calls.some(c => c.table === 'ktff_fixtures' && c.eq.league_id === 2)).toBe(false)
  })

  test('openAt is consumed even when the flag is off, so it never replays later', async () => {
    mockFlag.on = false
    const onOpenAtConsumed = jest.fn()
    await render(<LiveScoresScreen lang={L} onBack={() => {}} session={session}
      openAt={{ leagueId: 2, week: 3, at: 1 }} onOpenAtConsumed={onOpenAtConsumed} />)
    await screen.findByText('Week 2')
    expect(onOpenAtConsumed).toHaveBeenCalledTimes(1)
  })

  test('the Takip tab shows while the leagues read fails, and it does not show the leagues error', async () => {
    mockDb.teams = [{ team_id: 10, league_id: 1, team_name: 'Alpha' }]
    mockDb.fail['ktff_leagues:select'] = { message: 'down' }
    await render(<LiveScoresScreen lang={L} onBack={() => {}} session={session} />)
    await fireEvent.press(screen.getByText(t('lsTabFollowing', L)))
    expect(await screen.findByLabelText('Stop following Alpha')).toBeTruthy()
    expect(screen.getByText(t('lsFollowPushTitle', L))).toBeTruthy()
  })
})
