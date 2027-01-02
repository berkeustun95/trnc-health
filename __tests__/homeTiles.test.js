// Home's three-tile row: the third tile's rules, its words, the match tile, and the customise sheet's three boxes.
jest.mock('@expo/vector-icons', () => {
  const { Text } = require('react-native')
  return { Ionicons: ({ name }) => <Text>{`icon:${name}`}</Text>, Feather: () => null, MaterialCommunityIcons: () => null }
})
jest.mock('react-native-safe-area-context', () => require('react-native-safe-area-context/jest/mock').default)
jest.mock('@react-native-async-storage/async-storage', () => require('@react-native-async-storage/async-storage/jest/async-storage-mock'))
jest.mock('../utils/useReduceMotion', () => () => true)
jest.mock('../components/ui/RemoteImage', () => {
  const { Text } = require('react-native')
  return ({ source, onError }) => <Text onPress={onError}>{`img:${source.uri}`}</Text>
})
const mockAnswers = {}
const mockReads = []
jest.mock('../lib/supabase', () => ({
  supabase: {
    from: table => {
      const q = {}
      for (const m of ['select', 'eq', 'or']) q[m] = (...a) => { mockReads.push([table, m, ...a]); return q }
      q.then = (res, rej) => Promise.resolve(mockAnswers[table]).then(res, rej)
      return q
    },
  },
}))

import { render, screen, act, fireEvent } from '@testing-library/react-native'
import { AppState } from 'react-native'
import { t, LANG_CODES } from '../constants/i18n'
import { moduleById } from '../constants/homeGroups'
import { resolveFavourites, resolveThirdTile, canBeThirdTile, thirdTileLabelKey, DEFAULT_FAVOURITES } from '../constants/homeFavourites'
import { matchStatus, countdownText, teamName } from '../utils/matchTileText'
import { trioMetrics } from '../components/home/redesign/Widgets'
import ThirdTile from '../components/home/redesign/ThirdTile'
import FavouritesEditSheet from '../components/home/FavouritesEditSheet'

const VISIBLE = ['duty', 'health', 'emergency', 'events', 'liveScores', 'eatery', 'hotels', 'accommodation', 'homeServices', 'pets', 'exchangeRates', 'exploreTab', 'municipal']
const NONE = new Array(8).fill(null)
const flush = async () => { await act(async () => { for (let i = 0; i < 6; i++) await Promise.resolve() }) }

describe('rules', () => {
  test('default, stored, hidden and refused ids', () => {
    expect(resolveThirdTile({ visible: VISIBLE })).toBe('liveScores')
    expect(resolveThirdTile({ id: 'pets', visible: VISIBLE })).toBe('pets')
    expect(resolveThirdTile({ id: 'cars', visible: VISIBLE })).toBe('liveScores')
    expect(resolveThirdTile({ id: 'duty', visible: VISIBLE })).toBe('liveScores')
    expect(resolveThirdTile({ visible: VISIBLE, not: ['liveScores'] })).toBe(DEFAULT_FAVOURITES.find(id => VISIBLE.includes(id)))
    expect(resolveThirdTile()).toBeNull()
    expect(['duty', 'emergency'].some(canBeThirdTile)).toBe(false)
  })
  test('the third tile\'s module never appears in the eight, pinned or auto-filled', () => {
    const pins = ['pets', ...new Array(7).fill(null)]
    expect(resolveFavourites({ pins, visible: VISIBLE })).toContain('pets')
    const without = resolveFavourites({ pins, visible: VISIBLE, exclude: 'pets' })
    expect(without).not.toContain('pets')
    expect(without).toHaveLength(8)
  })
  test('home services is Tadilat here', () => {
    expect(t(thirdTileLabelKey(moduleById('homeServices'), 'Turkish'), 'Turkish')).toBe('Tadilat')
    expect(t(thirdTileLabelKey(moduleById('accommodation'), 'Russian'), 'Russian')).toBe('Жильё')
    expect(thirdTileLabelKey(moduleById('pets'), 'Turkish')).toBe(moduleById('pets').labelKey)
  })
})

describe('words', () => {
  const MIN = 60000
  test('countdown', () => {
    const say = min => countdownText(min * MIN, 'Turkish')
    expect(say(0.2)).toBe('1 dk')
    expect(say(59)).toBe('59 dk')
    expect(say(24 * 60)).toBe('1 gün')
    expect(say(2 * 1440 + 4 * 60 + 9)).toBe('2 gün 4 sa')
    expect(say(8 * 1440 + 300)).toBe('8 gün')
  })
  test('states, in every language, leave no placeholder', () => {
    const now = new Date('2026-12-15T22:30:00Z')   // already the 16th in Famagusta
    expect(matchStatus({ state: 'started' }, 'Turkish', now)).toBe('Maç başladı')
    expect(matchStatus({ state: 'final' }, 'Turkish', now)).toBe('Bitti')
    expect(matchStatus({ state: 'final', showDate: true, day: '2026-12-20' }, 'Turkish', now)).toBe('20 Ara')
    expect(matchStatus({ state: 'waiting', day: '2026-12-16' }, 'Turkish', now)).toBe('16 Ara')   // never "Bugün"
    expect(matchStatus({ state: 'day', day: '2026-12-16' }, 'Turkish', now)).toBe(t('dateToday', 'Turkish'))
    expect(matchStatus({ state: 'day', day: '2026-12-17' }, 'Turkish', now)).toBe(t('stripTomorrow', 'Turkish'))
    expect(matchStatus({ state: 'day', day: '2026-12-19' }, 'Turkish', now)).toBe('Cumartesi')
    for (const L of Object.keys(LANG_CODES)) for (const min of [5, 200, 3000, 20000]) expect(countdownText(min * MIN, L)).not.toMatch(/[{}]/)
  })
  test('team names: English for English, Turkish otherwise, either as a fallback', () => {
    const m = { home_team_tr: 'Mağusa', home_team_en: 'Famagusta', away_team_tr: 'Gönyeli' }
    expect(teamName(m, 'home', 'English')).toBe('Famagusta')
    expect(teamName(m, 'home', 'German')).toBe('Mağusa')
    expect(teamName(m, 'away', 'English')).toBe('Gönyeli')
  })
})

describe('tile', () => {
  const LOGO = `${process.env.EXPO_PUBLIC_SUPABASE_URL || ''}/storage/v1/object/public/team-logos/`
  const fixture = over => ({ match_id: 5, league_id: 1, home_team_id: 10, away_team_id: 20, home_team_tr: 'Ev', away_team_tr: 'Konuk',
    home_logo_url: `${LOGO}h.png`, away_logo_url: `${LOGO}a.png`, home_score: '2', away_score: '1', match_local: '2026-12-20 14:00', kickoff_at: '2026-12-20T12:00:00Z', ...over })
  const answer = (teams, bells, fixtures) => Object.assign(mockAnswers, {
    ktff_team_follows: { data: teams, error: null }, ktff_match_follows: { data: bells, error: null }, ktff_fixtures: { data: fixtures, error: null } })
  let front, user = 0
  beforeEach(() => {
    mockReads.length = 0
    user += 1
    jest.spyOn(AppState, 'addEventListener').mockImplementation((_e, cb) => { front = cb; return { remove() {} } })
  })
  const show = async (over = {}) => {
    const el = <ThirdTile mod={moduleById('liveScores')} lang="Turkish" onPress={() => {}} height={104} trio={trioMetrics(393)} userId={`u${user}`} {...over} />
    const v = await render(el)
    await flush()
    return v
  }
  const tables = () => mockReads.filter(r => r[1] === 'select').map(r => r[0])

  test('guest: the plain tile, and nothing is read', async () => {
    await show({ userId: null })
    expect(screen.getByText(t('menuLiveScores', 'Turkish'))).toBeTruthy()
    expect(mockReads).toEqual([])
  })
  test('nothing followed: plain, and the fixtures are not read', async () => {
    answer([], [], [])
    await show()
    expect(screen.getByText(t('menuLiveScores', 'Turkish'))).toBeTruthy()
    expect(tables()).toEqual(['ktff_team_follows', 'ktff_match_follows'])
  })
  test('one followed team: its emblem only, both names, the goals, and the module in the spoken label', async () => {
    answer([{ team_id: 10, league_id: 1 }], [], [fixture()])
    await show()
    expect(screen.getByText('Ev')).toBeTruthy()
    expect(screen.getByText('Konuk')).toBeTruthy()
    expect(screen.queryAllByText(/^img:|^icon:football/)).toHaveLength(1)
    expect(screen.getByLabelText(new RegExp(`^${t('menuLiveScores', 'Turkish')}, .*Ev 2, Konuk 1$`))).toBeTruthy()
    expect(mockReads.find(r => r[1] === 'or')[2]).toBe('home_team_id.in.(10),away_team_id.in.(10)')
  })
  test('only a bell: both emblems; a missing one is the teal football', async () => {
    answer([], [{ match_id: 5 }], [fixture({ away_logo_url: null, home_logo_url: null })])
    await show()
    expect(screen.queryAllByText('icon:football')).toHaveLength(2)
  })
  test('a failed read on return keeps the last answer; another account never sees it', async () => {
    answer([{ team_id: 10, league_id: 1 }], [], [fixture()])
    await show()
    const before = tables().length
    mockAnswers.ktff_team_follows = { data: null, error: { message: 'offline' } }
    await act(async () => { front('active') })
    await flush()
    expect(tables().length).toBeGreaterThan(before)
    expect(screen.getByText('Ev')).toBeTruthy()
    await screen.unmount()
    await show({ userId: 'someone-else' })
    expect(screen.queryAllByText('Ev')).toHaveLength(0)
  })
  test('another module: its own name, no match read', async () => {
    await show({ mod: moduleById('homeServices') })
    expect(screen.getByText('Tadilat')).toBeTruthy()
    expect(mockReads).toEqual([])
  })
})

describe('customise sheet', () => {
  const name = id => t(moduleById(id).labelKey, 'Turkish')
  const open = async over => {
    const onSave = jest.fn()
    await render(<FavouritesEditSheet visible pins={NONE} usage={{}} visibleIds={VISIBLE} third="liveScores" lang="Turkish" onSave={onSave} onClose={() => {}} {...over} />)
    return { onSave, done: async () => { await fireEvent.press(screen.getByText(t('favDone', 'Turkish'))); return onSave.mock.calls.at(-1) } }
  }
  const thirdBox = id => screen.getByLabelText(`${name(id)}, ${t('favTileThird', 'Turkish')}`)
  const first = async id => fireEvent.press(thirdBox(id))
  const last = async id => fireEvent.press(screen.getAllByLabelText(name(id)).at(-1))

  test('without `third` the sheet has no top row and saves the pins alone', async () => {
    const { done } = await open({ third: undefined })
    expect(screen.queryAllByText('icon:lock-closed')).toHaveLength(0)
    expect(await done()).toEqual([NONE])
  })
  test('Nöbetçi and Acil are locked, and are not offered for the third tile', async () => {
    await open()
    expect(screen.queryAllByText('icon:lock-closed')).toHaveLength(2)
    const offered = screen.getAllByLabelText(name('emergency')).length
    await first('liveScores')
    expect(screen.queryAllByLabelText(name('emergency')).length).toBe(offered - 1)
  })
  test('screen reader: the area above the sheet is a named close button, and pinned modules say so', async () => {
    const onClose = jest.fn()
    await open({ pins: ['pets', ...new Array(7).fill(null)], onClose })
    const state = id => screen.getAllByLabelText(name(id)).at(-1).props.accessibilityState?.selected
    expect([state('pets'), state('liveScores'), state('events')]).toEqual([true, true, false])
    expect(screen.getByRole('header', { name: t('favEditTitle', 'Turkish') })).toBeTruthy()
    await fireEvent.press(screen.getByLabelText(t('uiClose', 'Turkish')))
    expect(onClose).toHaveBeenCalledTimes(1)
  })
  test('a module picked for the third tile leaves the eight', async () => {
    const { done } = await open({ pins: ['pets', ...new Array(7).fill(null)] })
    await first('liveScores')
    await last('pets')
    expect(await done()).toEqual([NONE, 'pets', true])
  })
  test('the third box stays selected after a pick, so a second tap changes it and not the first favourite', async () => {
    const { done } = await open({ pins: ['hotels', ...new Array(7).fill(null)] })
    await first('liveScores')
    await last('pets')
    expect(thirdBox('pets').props.accessibilityState.selected).toBe(true)
    await last('eatery')
    expect(await done()).toEqual([['hotels', ...new Array(7).fill(null)], 'eatery', true])
  })
  test('Bitti without touching the third tile says so, and a reset counts as touching it', async () => {
    const a = await open()
    await last('pets')
    expect((await a.done())[2]).toBe(false)
    await fireEvent.press(screen.getByText(t('favReset', 'Turkish')))
    expect((await a.done())[2]).toBe(true)
  })
  test('putting the third tile\'s module into one of the eight swaps them', async () => {
    const { done } = await open({ third: 'pets', pins: ['hotels', ...new Array(7).fill(null)] })
    await last('pets')
    const [pins, third] = await done()
    expect(pins[0]).toBe('pets')
    expect(third).toBe('hotels')
  })
  test('screen reader: the two action buttons say their words, not their icon', async () => {
    await open()
    for (const k of ['favClearSlot', 'favReset']) {
      expect(screen.getByRole('button', { name: t(k, 'Turkish') }).props.accessibilityLabel).toBe(t(k, 'Turkish'))
    }
  })
  test('Kutuyu temizle and Otomatik sırala both bring Canlı Skor back', async () => {
    const a = await open({ third: 'pets' })
    await first('pets')
    await fireEvent.press(screen.getByText(t('favClearSlot', 'Turkish')))
    expect((await a.done())[1]).toBe('liveScores')
    await screen.unmount()
    const b = await open({ third: 'pets', pins: ['liveScores', ...new Array(7).fill(null)] })
    await fireEvent.press(screen.getByText(t('favReset', 'Turkish')))
    expect(await b.done()).toEqual([NONE, 'liveScores', true])
  })
})
