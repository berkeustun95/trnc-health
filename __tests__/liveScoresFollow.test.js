// Canlı Skor follow, rendered: the real LiveScoresScreen over a mocked supabase. Evidence about wiring (what shows when the
// flag is off or on, what each tap writes, what the screen does with a refusal), not about layout on a phone.
import { render, screen, fireEvent, waitFor } from '@testing-library/react-native'
import AsyncStorage from '@react-native-async-storage/async-storage'
import { t } from '../constants/i18n'

const mockFlag = { on: true }
const mockState = { perm: 'granted', canAsk: null }
const mockDb = {}
jest.mock('react-native-safe-area-context', () => require('react-native-safe-area-context/jest/mock').default)
jest.mock('@expo/vector-icons', () => ({ Ionicons: () => null }))
jest.mock('@react-native-async-storage/async-storage', () => require('@react-native-async-storage/async-storage/jest/async-storage-mock'))
const mockNotif = {
  getPermissionsAsync: jest.fn(async () => ({ status: mockState.perm, canAskAgain: mockState.canAsk ?? mockState.perm !== 'denied' })),
  getExpoPushTokenAsync: jest.fn(async () => ({ data: 'ExponentPushToken[follow]' })),
  setNotificationChannelAsync: jest.fn(async () => {}),
  AndroidImportance: { MAX: 5 },
}
jest.mock('expo-notifications', () => mockNotif)
jest.mock('../constants/redesign', () => ({ REDESIGN: true, get KTFF_FOLLOW() { return mockFlag.on } }))
jest.mock('../lib/supabase', () => {
  const run = q => {
    const d = mockDb
    const log = { table: q.table, op: q.op, eq: { ...q.eq }, inn: q.inn, row: q.row, opts: q.opts }
    d.calls.push(log)
    const fail = q.table !== 'profiles' && d.fail[`${q.table}:${q.op}`]
    if (fail) return { data: null, error: fail }
    if (q.table === 'profiles') {
      if (d.fail['profiles:select']) return { data: null, error: d.fail['profiles:select'] }
      return { data: { push_token: d.token || null, role: 'customer' }, error: null }
    }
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
      return { data: d.teams.map(x => ({ ...x })), error: null }   // a real client returns fresh rows, never the store
    }
    if (q.table === 'ktff_match_follows') {
      if (q.op === 'upsert') { d.matches.push({ match_id: q.row.match_id }); return { data: null, error: null } }
      if (q.op === 'delete') { d.matches = d.matches.filter(x => x.match_id !== q.eq.match_id); return { data: null, error: null } }
      return { data: d.matches, error: null }
    }
    if (q.table === 'ktff_follow_settings') {
      if (q.op === 'upsert') {
        if (d.fail['ktff_follow_settings:upsert']) return { data: null, error: d.fail['ktff_follow_settings:upsert'] }
        const { user_id, ...cols } = q.row
        d.settings = { ...(d.settings || {}), ...cols }
        return { data: null, error: null }
      }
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
  return { supabase: { from, auth: { getSession: async () => ({ data: { session: { user: { id: 'me-uid' } } } }) }, rpc: name => { mockDb.calls.push({ table: `rpc:${name}`, op: 'rpc' }); return Promise.resolve({ data: null, error: null }) } }, isGuest: s => s?.user?.is_anonymous === true }
})

const LiveScoresScreen = require('../screens/LiveScoresScreen').default
const { supabase } = require('../lib/supabase')
const { registerFollowPushToken } = require('../utils/ktffFollow')
const { saveFollowPushToken } = require('../utils/signOut')
const L = 'English'
const session = { user: { id: 'me-uid' } }
const lg = id => ({ league_id: id, name_tr: id === 1 ? 'Süper Lig' : '1. Lig', name_en: id === 1 ? 'Super League' : 'First League', logo_url: null, available_weeks: [1, 2, 3], current_week: 2, legend: [] })
// Always a few days ahead of today: a fixed calendar date goes stale and turns every match into "already started".
const DAY = new Date(Date.now() + 3 * 24 * 3600e3).toISOString().slice(0, 10)
const fx = (match_id, league_id, week, home, away, ids, score) => ({
  match_id, league_id, week, home_team_tr: home, away_team_tr: away, home_team_id: ids[0], away_team_id: ids[1],
  home_score: score ? score[0] : null, away_score: score ? score[1] : null,
  match_local: `${DAY} 15:00`, kickoff_at: `${DAY}T13:00:00Z`, home_logo_url: null, away_logo_url: null,
})
const row = (team_id, team_tr, rank) => ({ league_id: 1, team_id, team_tr, rank, points: 10, played: 5, won: 3, drawn: 1, lost: 1, goal_difference: 4, logo_url: null })
const HINT_KEY = '@ada_ktff_follow_hint_dismissed'
const reset = () => {
  AsyncStorage.clear()
  AsyncStorage.setItem('ada_registered_push_token', 'ExponentPushToken[ok]')   // the profile's address is this phone's
  mockFlag.on = true; mockState.perm = 'granted'
  Object.assign(mockDb, {
    calls: [], fail: {}, token: 'ExponentPushToken[ok]', teams: [], matches: [], settings: null, leagues: [lg(1), lg(2)],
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
const FOLLOW_KEY = 'ada_registered_follow_push_token'
// What a successful save leaves: this phone's address on the settings row, and remembered on the phone.
const saveHere = () => { mockDb.settings = { ...(mockDb.settings || {}), push_token: 'ExponentPushToken[new]' }; AsyncStorage.setItem(FOLLOW_KEY, 'ExponentPushToken[new]') }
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
  test('no token read and no registration from this screen, even with no token and notifications allowed', async () => {
    mockFlag.on = false
    mockDb.token = null
    const onEnsurePush = jest.fn()
    await mount({ onEnsurePush })
    await openStandings()
    expect(sawProfiles()).toBe(false)
    expect(onEnsurePush).not.toHaveBeenCalled()
  })
  test('flag off: a team on a fixture row is not tappable, rows have no follow actions or star marks, and only the three KTFF tables are read', async () => {
    mockFlag.on = false
    mockDb.teams = [{ team_id: 10, league_id: 1, team_name: 'Alpha' }]   // even an existing follow row must not surface
    const notif = require('expo-notifications')
    notif.getPermissionsAsync.mockClear()
    await mount()
    for (const name of ['Alpha', 'Beta', 'Played A', 'Played B']) await fireEvent.press(screen.getByText(name))
    expect(screen.getByLabelText('Alpha 15:00, Beta').props.accessibilityActions).toBeUndefined()
    expect(screen.getByLabelText('Played A 2–1 Played B').props.accessibilityActions).toBeUndefined()
    expect(screen.queryAllByLabelText(/★/)).toHaveLength(0)
    expect(screen.queryByText(t('lsFollowedTeamToast', L).replace('{team}', 'Alpha'))).toBeNull()
    await openStandings()
    expect([...new Set(mockDb.calls.map(c => `${c.table}:${c.op}`))].sort())
      .toEqual(['ktff_fixtures:select', 'ktff_leagues:select', 'ktff_standings:select'])
    expect(notif.getPermissionsAsync).not.toHaveBeenCalled()
  })
  test('flag on but no session user: still nothing', async () => {
    await render(<LiveScoresScreen lang={L} onBack={() => {}} session={null} />)
    await screen.findByText('Week 2')
    expect(screen.queryByText(t('lsTabFollowing', L))).toBeNull()
    expect(screen.queryAllByLabelText(/^Follow the match/)).toHaveLength(0)
  })
})

const sawProfiles = () => mockDb.calls.some(c => c.table === 'profiles')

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
    mockDb.fixtures[1] = { ...mockDb.fixtures[1], match_local: `${DAY} 00:00` }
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

  test('Fikstür: tapping a team on an upcoming match stars it, marks the row and lists it in Takip with no reload', async () => {
    await mount()
    await fireEvent.press(screen.getByText('Alpha'))
    await waitFor(() => expect(writes('ktff_team_follows')).toHaveLength(1))
    expect(writes('ktff_team_follows')[0]).toMatchObject({ op: 'upsert', row: expect.objectContaining({ team_id: 10, league_id: 1 }) })
    expect(await screen.findByText(t('lsFollowedTeamToast', L).replace('{team}', 'Alpha'))).toBeTruthy()
    expect(screen.getByLabelText('Alpha ★ 15:00, Beta')).toBeTruthy()
    const reads = () => mockDb.calls.filter(c => c.table === 'ktff_standings' && c.inn).length
    const before = reads()
    await fireEvent.press(screen.getByText(t('lsTabFollowing', L)))
    expect(await screen.findByLabelText('Stop following Alpha')).toBeTruthy()
    expect(reads()).toBe(before)
  })

  test('Fikstür: a finished match has no bell, but both of its teams can be starred', async () => {
    await mount()
    expect(screen.queryByLabelText('Follow the match Played A – Played B')).toBeNull()
    await fireEvent.press(screen.getByText('Played B'))
    await waitFor(() => expect(writes('ktff_team_follows')).toHaveLength(1))
    expect(writes('ktff_team_follows')[0].row.team_id).toBe(21)
    expect(screen.getByLabelText('Played A 2–1 Played B ★')).toBeTruthy()
  })

  test('Fikstür: tapping a followed team unstars it and says so', async () => {
    mockDb.teams = [{ team_id: 11, league_id: 1, team_name: 'Beta' }]
    await mount()
    await screen.findByLabelText('Alpha 15:00, Beta ★')
    await fireEvent.press(screen.getByText('Beta'))
    await waitFor(() => expect(writes('ktff_team_follows')).toHaveLength(1))
    expect(writes('ktff_team_follows')[0].op).toBe('delete')
    expect(await screen.findByText(t('lsUnfollowedTeamToast', L).replace('{team}', 'Beta'))).toBeTruthy()
    expect(screen.getByLabelText('Alpha 15:00, Beta')).toBeTruthy()
  })

  test('Fikstür: a team KTFF gave no id is not tappable and writes nothing', async () => {
    mockDb.fixtures.push(fx(5, 1, 2, 'NoId', 'Beta2', [null, 15]))
    await mount()
    await fireEvent.press(screen.getByText('NoId'))
    await fireEvent.press(screen.getByLabelText('NoId 15:00, Beta2'), 'accessibilityAction', { nativeEvent: { actionName: 'home' } })
    expect(writes('ktff_team_follows')).toHaveLength(0)
    expect(screen.getByLabelText('NoId 15:00, Beta2').props.accessibilityActions).toEqual([{ name: 'away', label: 'Follow Beta2' }])
  })

  test('Fikstür: a screen reader follows a team through the row action, the row keeps one reading', async () => {
    await mount()
    const r = screen.getByLabelText('Gamma 15:00, Delta')
    expect(r.props.accessibilityActions).toEqual([{ name: 'home', label: 'Follow Gamma' }, { name: 'away', label: 'Follow Delta' }])
    await fireEvent(r, 'accessibilityAction', { nativeEvent: { actionName: 'away' } })
    await waitFor(() => expect(writes('ktff_team_follows')).toHaveLength(1))
    expect(writes('ktff_team_follows')[0].row.team_id).toBe(13)
  })

  test('a match that kicked off with no score keeps its bell; following it promises the result only', async () => {
    const m = fx(6, 1, 2, 'Live A', 'Live B', [40, 41])
    m.kickoff_at = new Date(Date.now() - 3600e3).toISOString()
    mockDb.fixtures.push(m)
    await mount()
    await fireEvent.press(screen.getByLabelText('Follow the match Live A – Live B'))
    await waitFor(() => expect(writes('ktff_match_follows')).toHaveLength(1))
    expect(await screen.findByText(t('lsFollowedStartedToast', L))).toBeTruthy()
    expect(screen.queryByText(t('lsFollowedMatchToast', L))).toBeNull()
  })

  test('an unscored match that kicked off more than 3 days ago has no bell (no result push could follow)', async () => {
    const m = fx(7, 1, 2, 'Old A', 'Old B', [42, 43])
    m.kickoff_at = new Date(Date.now() - 4 * 24 * 3600e3).toISOString()
    mockDb.fixtures.push(m)
    await mount()
    expect(screen.queryByLabelText('Follow the match Old A – Old B')).toBeNull()
    expect(screen.getByLabelText('Old A 15:00, Old B')).toBeTruthy()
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

  test.each([['yes', true, false], ['no', false, true]])('the answer shows on Takip at once: %s', async (_, answer, warned) => {
    mockState.perm = 'undetermined'
    const onAskPush = jest.fn(async () => { if (answer) mockState.perm = 'granted'; return answer })
    await mount({ onAskPush })
    await fireEvent.press(screen.getByLabelText('Follow the match Alpha – Beta'))
    await waitFor(() => expect(onAskPush).toHaveBeenCalledTimes(1))
    await fireEvent.press(screen.getByText(t('lsTabFollowing', L)))
    await screen.findByText(t('lsFollowPushTitle', L))
    expect(!!screen.queryByText(t('lsFollowNotifOff', L))).toBe(warned)
  })

  test.each([[true, 1, 0], [false, 0, 1]])('Takip button while notifications are "denied", phone can still ask: %s', async (canAsk, asks, opens) => {
    const { Linking } = require('react-native')
    const open = jest.spyOn(Linking, 'openSettings').mockResolvedValue()
    mockState.perm = 'denied'; mockState.canAsk = canAsk
    mockDb.teams = [{ team_id: 10, league_id: 1, team_name: 'Alpha' }]
    const onAskPush = jest.fn(async () => false)
    try {
      await mount({ onAskPush })
      await fireEvent.press(screen.getByText(t('lsTabFollowing', L)))
      const row = await screen.findByText(t('lsFollowNotifOff', L))
      expect(row).toBeTruthy()
      await fireEvent.press(screen.getByText(t(canAsk ? 'permNotifTurnOn' : 'lsFollowOpenSettings', L)))
      await waitFor(() => expect(onAskPush.mock.calls.length + open.mock.calls.length).toBe(1))
      expect([onAskPush.mock.calls.length, open.mock.calls.length]).toEqual([asks, opens])
    } finally { mockState.canAsk = null; open.mockRestore() }
  })

  test('the profile holds ANOTHER phone\'s address: this phone registers its own for match pushes', async () => {
    mockDb.token = 'ExponentPushToken[other-phone]'
    mockDb.teams = [{ team_id: 10, league_id: 1, team_name: 'Alpha' }]
    const onEnsurePush = jest.fn()
    await mount({ onEnsurePush })
    await waitFor(() => expect(onEnsurePush).toHaveBeenCalled())
  })

  test('the match address on file is an OLD phone\'s: this phone registers its own', async () => {
    mockDb.token = null
    mockDb.settings = { push_on: true, push_token: 'ExponentPushToken[old-phone]' }
    mockDb.teams = [{ team_id: 10, league_id: 1, team_name: 'Alpha' }]
    const onEnsurePush = jest.fn()
    await mount({ onEnsurePush })
    await waitFor(() => expect(onEnsurePush).toHaveBeenCalled())
  })

  test('the question could not be prepared: the follow stays saved and the message is about notifications, not about saving', async () => {
    mockState.perm = 'undetermined'
    await mount({ onAskPush: jest.fn(async () => null) })
    await fireEvent.press(screen.getByLabelText('Follow the match Alpha – Beta'))
    expect(await screen.findByText(t('lsFollowNoToken', L))).toBeTruthy()
    expect(screen.queryByText(t('lsFollowError', L))).toBeNull()
    expect(writes('ktff_match_follows')).toHaveLength(1)
  })

  test('notifications already on: no ask', async () => {
    const onAskPush = jest.fn()
    await mount({ onAskPush })
    await fireEvent.press(screen.getByLabelText('Follow the match Alpha – Beta'))
    await waitFor(() => expect(writes('ktff_match_follows')).toHaveLength(1))
    expect(onAskPush).not.toHaveBeenCalled()
  })

  test('notifications allowed but no token saved: a follow registers one', async () => {
    mockDb.token = null
    const onEnsurePush = jest.fn(async () => { saveHere() })
    await mount({ onEnsurePush })
    await fireEvent.press(screen.getByLabelText('Follow the match Alpha – Beta'))
    await waitFor(() => expect(onEnsurePush).toHaveBeenCalledTimes(1))
    await fireEvent.press(screen.getByText(t('lsTabFollowing', L)))
    await screen.findByText(t('lsFollowPushTitle', L))
    expect(screen.queryByText(t('lsFollowNoToken', L))).toBeNull()
  })

  test('a token already saved: a follow does not register again', async () => {
    const onEnsurePush = jest.fn()
    await mount({ onEnsurePush })
    await fireEvent.press(screen.getByLabelText('Follow the match Alpha – Beta'))
    await waitFor(() => expect(writes('ktff_match_follows')).toHaveLength(1))
    await waitFor(() => expect(sawProfiles()).toBe(true))
    expect(onEnsurePush).not.toHaveBeenCalled()
  })

  test('no token: Takip says so, and the button registers and clears the warning', async () => {
    mockDb.token = null
    let works = false
    const onEnsurePush = jest.fn(async () => { if (works) saveHere() })
    await mount({ onEnsurePush })
    await fireEvent.press(screen.getByLabelText('Follow the match Alpha – Beta'))
    await waitFor(() => expect(onEnsurePush).toHaveBeenCalledTimes(1))
    await fireEvent.press(screen.getByText(t('lsTabFollowing', L)))
    expect(await screen.findByText(t('lsFollowNoToken', L))).toBeTruthy()
    works = true
    await fireEvent.press(screen.getByText(t('lsFollowNoTokenRetry', L)))
    await waitFor(() => expect(screen.queryByText(t('lsFollowNoToken', L))).toBeNull())
  })

  test('bad network: a failed save keeps the warning, and the next Takip open retries', async () => {
    mockDb.token = null
    let works = false
    const onEnsurePush = jest.fn(async () => { if (works) saveHere() })
    await mount({ onEnsurePush })
    await fireEvent.press(screen.getByLabelText('Follow the match Alpha – Beta'))
    await waitFor(() => expect(onEnsurePush).toHaveBeenCalledTimes(1))
    await fireEvent.press(screen.getByText(t('lsTabFollowing', L)))
    expect(await screen.findByText(t('lsFollowNoToken', L))).toBeTruthy()
    await fireEvent.press(screen.getByText(t('lsTabFixtures', L)))
    const before = onEnsurePush.mock.calls.length
    works = true
    await fireEvent.press(screen.getByText(t('lsTabFollowing', L)))
    await waitFor(() => expect(onEnsurePush.mock.calls.length).toBeGreaterThan(before))
    await waitFor(() => expect(screen.queryByText(t('lsFollowNoToken', L))).toBeNull())
  })

  test('the token read failing shows no warning (unknown is not missing) and registers nothing', async () => {
    mockDb.token = null
    mockDb.fail['profiles:select'] = { code: 'x' }
    const onEnsurePush = jest.fn()
    await mount({ onEnsurePush })
    await fireEvent.press(screen.getByLabelText('Follow the match Alpha – Beta'))
    await waitFor(() => expect(writes('ktff_match_follows')).toHaveLength(1))
    await fireEvent.press(screen.getByText(t('lsTabFollowing', L)))
    await screen.findByText(t('lsFollowPushTitle', L))
    expect(screen.queryByText(t('lsFollowNoToken', L))).toBeNull()
    expect(onEnsurePush).not.toHaveBeenCalled()
  })

  // The follow-only token: what App's ensureFollowPush does, through the real helper and the mocked client.
  const followEnsure = () => jest.fn(() => registerFollowPushToken('me-uid', 'Turkish', { Notifications: mockNotif, Platform: { OS: 'android' }, projectId: 'p', save: saveFollowPushToken }))
  const tokenWrites = () => writes('ktff_follow_settings').filter(c => c.row && 'push_token' in c.row)
  const profileWrites = () => mockDb.calls.filter(c => (c.table === 'profiles' && c.op !== 'select') || c.table.startsWith('rpc:'))

  test('"Şimdi değil", no profile token: a follow saves the token to ktff_follow_settings only, and the later stays', async () => {
    const AsyncStorage = require('@react-native-async-storage/async-storage')
    await AsyncStorage.setItem('@trnc_duty_offer', 'later')
    try {
      mockDb.token = null
      const onEnsurePush = followEnsure()
      await mount({ onEnsurePush })
      await fireEvent.press(screen.getByLabelText('Follow the match Alpha – Beta'))
      await waitFor(() => expect(tokenWrites()).toHaveLength(1))
      expect(tokenWrites()[0].row).toEqual({ user_id: 'me-uid', push_token: 'ExponentPushToken[follow]', push_lang: 'Turkish' })
      expect(tokenWrites()[0].opts).toEqual({ onConflict: 'user_id' })
      expect(profileWrites()).toEqual([])
      expect(await AsyncStorage.getItem('@trnc_duty_offer')).toBe('later')
      await fireEvent.press(screen.getByText(t('lsTabFollowing', L)))
      await screen.findByText(t('lsFollowPushTitle', L))
      expect(screen.queryByText(t('lsFollowNoToken', L))).toBeNull()
    } finally { await AsyncStorage.removeItem('@trnc_duty_offer') }
  })

  test('"Şimdi değil", follows already there: opening the screen registers the follow-only token without a tap', async () => {
    const AsyncStorage = require('@react-native-async-storage/async-storage')
    await AsyncStorage.setItem('@trnc_duty_offer', 'later')
    try {
      mockDb.token = null
      mockDb.teams = [{ team_id: 10, league_id: 1, team_name: 'Alpha' }]
      await mount({ onEnsurePush: followEnsure() })
      await waitFor(() => expect(tokenWrites()).toHaveLength(1))
      expect(profileWrites()).toEqual([])
      expect(await AsyncStorage.getItem('@trnc_duty_offer')).toBe('later')
    } finally { await AsyncStorage.removeItem('@trnc_duty_offer') }
  })

  test('a profile token already saved: nothing is written to ktff_follow_settings.push_token', async () => {
    const onEnsurePush = followEnsure()
    await mount({ onEnsurePush })
    await fireEvent.press(screen.getByLabelText('Follow the match Alpha – Beta'))
    await waitFor(() => expect(writes('ktff_match_follows')).toHaveLength(1))
    await waitFor(() => expect(sawProfiles()).toBe(true))
    expect(onEnsurePush).not.toHaveBeenCalled()
    expect(tokenWrites()).toEqual([])
  })

  test('only the follow-settings token exists: no warning, no registration', async () => {
    mockDb.token = null
    mockDb.settings = { push_on: true, push_token: 'ExponentPushToken[follow]' }
    await AsyncStorage.setItem(FOLLOW_KEY, 'ExponentPushToken[follow]')
    mockDb.teams = [{ team_id: 10, league_id: 1, team_name: 'Alpha' }]
    const onEnsurePush = followEnsure()
    await mount({ onEnsurePush })
    await fireEvent.press(screen.getByText(t('lsTabFollowing', L)))
    await screen.findByText(t('lsFollowPushTitle', L))
    expect(screen.queryByText(t('lsFollowNoToken', L))).toBeNull()
    expect(onEnsurePush).not.toHaveBeenCalled()
    expect(tokenWrites()).toEqual([])
  })

  test('the settings token read failing shows no warning (unknown is not missing)', async () => {
    mockDb.token = null
    mockDb.fail['ktff_follow_settings:select'] = { code: 'x' }
    mockDb.teams = [{ team_id: 10, league_id: 1, team_name: 'Alpha' }]
    const onEnsurePush = followEnsure()
    await mount({ onEnsurePush })
    await fireEvent.press(screen.getByText(t('lsTabFollowing', L)))
    expect(screen.queryByText(t('lsFollowNoToken', L))).toBeNull()
    expect(tokenWrites()).toEqual([])
  })

  test("Canlı Skor pushes switched off: no won't-reach-you warning and no registration", async () => {
    mockDb.token = null
    mockDb.settings = { push_on: false }
    mockDb.teams = [{ team_id: 10, league_id: 1, team_name: 'Alpha' }]
    const onEnsurePush = jest.fn()
    await mount({ onEnsurePush })
    await fireEvent.press(screen.getByText(t('lsTabFollowing', L)))
    await screen.findByText(t('lsFollowPushTitle', L))
    expect(screen.queryByText(t('lsFollowNoToken', L))).toBeNull()
    expect(onEnsurePush).not.toHaveBeenCalled()
    expect(tokenWrites()).toEqual([])
  })

  test('notifications off: no registration attempt (the ask path owns that), the old warning shows', async () => {
    mockState.perm = 'denied'
    mockDb.token = null
    const onEnsurePush = jest.fn()
    await mount({ onEnsurePush, onAskPush: jest.fn() })
    await fireEvent.press(screen.getByLabelText('Follow the match Alpha – Beta'))
    await waitFor(() => expect(writes('ktff_match_follows')).toHaveLength(1))
    await fireEvent.press(screen.getByText(t('lsTabFollowing', L)))
    expect(await screen.findByText(t('lsFollowNotifOff', L))).toBeTruthy()
    expect(onEnsurePush).not.toHaveBeenCalled()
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

describe('registerFollowPushToken (the follow-only token)', () => {
  const save = jest.fn(async () => true)
  const deps = (os = 'android') => ({ Notifications: mockNotif, Platform: { OS: os }, projectId: 'p', save })
  beforeEach(() => { mockNotif.getExpoPushTokenAsync.mockClear(); mockNotif.setNotificationChannelAsync.mockClear(); save.mockClear() })

  test('allowed: sets the Android channel, hands the token to the writer in utils/signOut.js, touches no table itself', async () => {
    expect(await registerFollowPushToken('u1', 'Turkish', deps())).toBe(true)
    expect(mockNotif.setNotificationChannelAsync).toHaveBeenCalledWith('default', expect.objectContaining({ importance: 5 }))
    expect(mockNotif.getExpoPushTokenAsync).toHaveBeenCalledWith({ projectId: 'p' })
    expect(save).toHaveBeenCalledWith('ExponentPushToken[follow]', 'u1', 'Turkish')
    expect(mockDb.calls).toEqual([])
  })
  test('iOS: no channel', async () => {
    await registerFollowPushToken('u1', 'English', deps('ios'))
    expect(mockNotif.setNotificationChannelAsync).not.toHaveBeenCalled()
  })
  test('notifications not allowed: no token asked, nothing saved', async () => {
    mockState.perm = 'denied'
    expect(await registerFollowPushToken('u1', 'English', deps())).toBe(false)
    expect(mockNotif.getExpoPushTokenAsync).not.toHaveBeenCalled()
    expect(save).not.toHaveBeenCalled()
  })
  test('a refused write or a failing token fetch returns false and throws nothing', async () => {
    save.mockResolvedValueOnce(false)
    expect(await registerFollowPushToken('u1', 'English', deps())).toBe(false)
    mockNotif.getExpoPushTokenAsync.mockRejectedValueOnce(new Error('offline'))
    expect(await registerFollowPushToken('u1', 'English', deps())).toBe(false)
  })
})

describe('Takip token read-back', () => {
  test('the follow token is saved, but the re-read fails: unknown, never a false warning', async () => {
    mockDb.token = null
    mockDb.teams = [{ team_id: 10, league_id: 1, team_name: 'Alpha' }]
    const onEnsurePush = jest.fn(async () => { mockDb.fail['ktff_follow_settings:select'] = { code: 'x' } })
    await mount({ onEnsurePush })
    await waitFor(() => expect(onEnsurePush).toHaveBeenCalled())
    await fireEvent.press(screen.getByText(t('lsTabFollowing', L)))
    await screen.findByText(t('lsFollowPushTitle', L))
    expect(screen.queryByText(t('lsFollowNoToken', L))).toBeNull()
  })
  test('a simulator (App says unsupported): unknown, no warning', async () => {
    mockDb.token = null
    mockDb.teams = [{ team_id: 10, league_id: 1, team_name: 'Alpha' }]
    const onEnsurePush = jest.fn(async () => 'unsupported')
    await mount({ onEnsurePush })
    await waitFor(() => expect(onEnsurePush).toHaveBeenCalled())
    await fireEvent.press(screen.getByText(t('lsTabFollowing', L)))
    await screen.findByText(t('lsFollowPushTitle', L))
    expect(screen.queryByText(t('lsFollowNoToken', L))).toBeNull()
  })
})

describe('follow hint in Fikstür', () => {
  test('shows above the matches with follow on, with a labelled close control', async () => {
    await mount()
    expect(await screen.findByText(t('lsFollowHint', L))).toBeTruthy()
    expect(screen.getByLabelText(t('lsFollowHintCloseA11y', L))).toBeTruthy()
  })
  test('dismissing hides it for good, also after a remount', async () => {
    await mount()
    await fireEvent.press(await screen.findByLabelText(t('lsFollowHintCloseA11y', L)))
    await waitFor(() => expect(screen.queryByText(t('lsFollowHint', L))).toBeNull())
    expect(await AsyncStorage.getItem(HINT_KEY)).toBe('1')
    await screen.unmount()
    await mount()
    await new Promise(r => setTimeout(r, 50))   // let the stored flag be read; a hint that ignored it would be up by now
    expect(screen.queryByText(t('lsFollowHint', L))).toBeNull()
  })
  test('absent with the flag off', async () => {
    mockFlag.on = false
    await mount()
    expect(screen.queryByText(t('lsFollowHint', L))).toBeNull()
  })
})

// 2026-12-13: following needs an account. A guest reads everything and sees the stars and bells, but a tap only asks for an
// account, and no follow table is read or written for them.
describe('guest: following needs an account', () => {
  const guest = { user: { id: 'g-uid', is_anonymous: true } }
  const followCalls = () => mockDb.calls.filter(c => /^ktff_(team|match)_follows$|^ktff_follow_settings$|^profiles$/.test(c.table))

  test('a star tap asks for an account with the place to come back to, and writes nothing', async () => {
    const onRequireAccount = jest.fn()
    await mount({ session: guest, onRequireAccount })
    await openStandings()
    await fireEvent.press(screen.getByLabelText('Follow Alpha'))
    expect(onRequireAccount).toHaveBeenCalledTimes(1)
    expect(onRequireAccount).toHaveBeenCalledWith('lsFollowGuestGate', { leagueId: 1, week: 2, tab: 'standings' })
    expect(writes('ktff_team_follows')).toHaveLength(0)
    expect(screen.queryByLabelText('Stop following Alpha')).toBeNull()
  })

  test('a guest closing the follow hint does not write the per-phone flag; an account does', async () => {
    await mount({ session: guest })
    await fireEvent.press(await screen.findByLabelText(t('lsFollowHintCloseA11y', L)))
    await waitFor(() => expect(screen.queryByText(t('lsFollowHint', L))).toBeNull())
    expect(await AsyncStorage.getItem(HINT_KEY)).toBeNull()
  })

  test('a bell tap does the same on the fixtures tab', async () => {
    const onRequireAccount = jest.fn()
    await mount({ session: guest, onRequireAccount })
    await fireEvent.press(screen.getByLabelText('Follow the match Alpha – Beta'))
    expect(onRequireAccount).toHaveBeenCalledWith('lsFollowGuestGate', { leagueId: 1, week: 2, tab: 'fixtures' })
    expect(writes('ktff_match_follows')).toHaveLength(0)
    expect(screen.queryByLabelText('Stop following the match Alpha – Beta')).toBeNull()
  })

  test('the stars and bells still render, and nothing follow-related is read or registered on open', async () => {
    const onEnsurePush = jest.fn()
    await mount({ session: guest, onEnsurePush })
    expect(screen.getAllByLabelText(/^Follow the match/)).toHaveLength(2)
    await openStandings()
    expect(screen.getByLabelText('Follow Alpha')).toBeTruthy()
    expect(followCalls()).toHaveLength(0)
    expect(onEnsurePush).not.toHaveBeenCalled()
  })

  test('the Takip tab is an invitation whose button opens the same gate, with no follow reads', async () => {
    const onRequireAccount = jest.fn()
    await mount({ session: guest, onRequireAccount })
    await fireEvent.press(screen.getByText(t('lsTabFollowing', L)))
    expect(await screen.findByText(t('lsFollowGuestTitle', L))).toBeTruthy()
    expect(screen.getByText(t('lsFollowGuestBody', L))).toBeTruthy()
    expect(screen.queryByText(t('lsFollowPushTitle', L))).toBeNull()
    await fireEvent.press(screen.getByText(t('lsFollowGuestCta', L)))
    expect(onRequireAccount).toHaveBeenCalledWith('lsFollowGuestGate', expect.objectContaining({ leagueId: 1, tab: 'following' }))
    expect(followCalls()).toHaveLength(0)
  })

  test('a signed-in account is unchanged: the star writes and the gate is never asked', async () => {
    const onRequireAccount = jest.fn()
    await mount({ onRequireAccount })
    await openStandings()
    await fireEvent.press(screen.getByLabelText('Follow Alpha'))
    await waitFor(() => expect(writes('ktff_team_follows')).toHaveLength(1))
    expect(onRequireAccount).not.toHaveBeenCalled()
  })
})

describe('openAt carries the tab (the sign-in return); a push tap has none and still opens the fixtures', () => {
  test('tab standings opens the standings of that league', async () => {
    await render(<LiveScoresScreen lang={L} onBack={() => {}} session={session} openAt={{ leagueId: 1, week: 2, tab: 'standings', at: 1 }} onOpenAtConsumed={() => {}} />)
    expect(await screen.findByLabelText('1. Alpha, 10 Pts')).toBeTruthy()
  })
  test('tab following opens Takip', async () => {
    await render(<LiveScoresScreen lang={L} onBack={() => {}} session={session} openAt={{ leagueId: 2, week: 3, tab: 'following', at: 1 }} onOpenAtConsumed={() => {}} />)
    expect(await screen.findByText(t('lsFollowPushTitle', L))).toBeTruthy()
  })
  test('no tab: the fixtures, as a push tap always did', async () => {
    await render(<LiveScoresScreen lang={L} onBack={() => {}} session={session} openAt={{ leagueId: 2, week: 3, at: 1 }} onOpenAtConsumed={() => {}} />)
    expect(await screen.findByText('Week 3')).toBeTruthy()
    expect(screen.getByLabelText('Omega 15:00, Sigma')).toBeTruthy()
  })
})
