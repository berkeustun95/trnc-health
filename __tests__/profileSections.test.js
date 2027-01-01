// Profil's drop-down sections (customers): closed on opening, a summary only when it is known, the open look unchanged for other roles.
import React from 'react'
import { Switch, Text, TouchableOpacity } from 'react-native'
import TestRenderer, { act } from 'react-test-renderer'
import { LANGUAGES, t, tCount } from '../constants/i18n'

jest.mock('@expo/vector-icons', () => ({ Ionicons: () => null, MaterialCommunityIcons: () => null }))
jest.mock('@react-native-async-storage/async-storage', () => require('@react-native-async-storage/async-storage/jest/async-storage-mock'))
jest.mock('../components/checkins/GoogleMapsAttribution', () => () => null)
jest.mock('../components/ui', () => ({ IconButton: () => null, RemoteImage: () => null, ConfirmDialog: () => null, Button: () => null }))
jest.mock('../screens/ExploreScreen', () => ({ placeName: p => p.id }))
jest.mock('../utils/googlePlaces', () => ({ useGoogleNames: () => ({}), notifyCheckinsChanged: () => {} }))
let mockAnswers = {}
jest.mock('../lib/supabase', () => {
  const query = table => {
    const q = new Proxy(function () {}, { get: (_, k) => k === 'then'
      ? (ok, bad) => Promise.resolve(mockAnswers[table] ?? { data: [], error: null }).then(ok, bad)
      : () => q })
    return q
  }
  return { isGuest: () => false, supabase: { from: query, rpc: name => query(name) } }
})

const ProfileSection = require('../components/ProfileSection').default
const { OwnRouteBadges } = require('../components/RouteBadges')
const MyPlans = require('../components/MyPlans').default
const MyCheckins = require('../components/checkins/MyCheckins').default
const MuseumPassport = require('../components/MuseumPassport').default

const lang = 'Turkish'
const session = { user: { id: 'u' } }
const drop = { titleStyle: {} }
const failed = { data: null, error: { message: 'x' } }
const row = tree => tree.root.findAll(n => n.type === TouchableOpacity && n.props.accessibilityState?.expanded !== undefined)[0]
async function mount(el) {
  let tree
  await act(async () => { tree = TestRenderer.create(el) })
  return tree
}

test('closed on opening, opens and closes on tap, and says so to a screen reader', async () => {
  const tree = await mount(<ProfileSection drop={drop} title="Rozet" summary="0 / 5"><Text>inside</Text></ProfileSection>)
  const inside = () => tree.root.findAll(n => n.type === Text && n.props.children === 'inside').length
  expect(row(tree).props.accessibilityLabel).toBe('Rozet, 0 / 5')
  expect([row(tree).props.accessibilityState.expanded, inside()]).toEqual([false, 0])
  act(() => row(tree).props.onPress())
  expect([row(tree).props.accessibilityState.expanded, inside()]).toEqual([true, 1])
  act(() => row(tree).props.onPress())
  expect([row(tree).props.accessibilityState.expanded, inside()]).toEqual([false, 0])
})

test('an open section is still open after Profil is left and opened again; another account, and a restarted app, start closed', async () => {
  const el = (who, id = 'a') => <ProfileSection id={id} drop={{ who, titleStyle: {} }} title="Rozet"><Text>inside</Text></ProfileSection>
  const expanded = async (...a) => { const tree = await mount(el(...a)); const v = row(tree).props.accessibilityState.expanded; act(() => tree.unmount()); return v }
  const tap = async (...a) => { const tree = await mount(el(...a)); act(() => row(tree).props.onPress()); act(() => tree.unmount()) }
  expect(await expanded('u1')).toBe(false)
  await tap('u1')
  expect([await expanded('u1'), await expanded('u1', 'b')]).toEqual([true, false])
  await tap('u1')
  expect(await expanded('u1')).toBe(false)
  await tap('u1')
  expect(await expanded('u2')).toBe(false)
  await tap('u2', 'b')
  expect(await expanded('u1')).toBe(false)
  expect(await expanded('u2', 'b')).toBe(true)
  // Nothing is stored on the phone, so a restarted app starts closed.
  expect(require('fs').readFileSync('components/ProfileSection.js', 'utf8')).not.toMatch(/AsyncStorage|SecureStore/)
})

test('every drop-down has its own id, so opening one never opens another', () => {
  const fs = require('fs')
  const files = ['screens/ProfileScreen.js', 'components/MyPlans.js', 'components/RouteBadges.js', 'components/MuseumPassport.js',
    'components/checkins/MyCheckins.js', 'components/events/EventsOrganiserRow.js']
  const src = files.map(f => fs.readFileSync(f, 'utf8')).join('\n')
  const ids = [...src.matchAll(/<ProfileSection id="(\w+)"/g)].map(m => m[1])
  expect(ids).toHaveLength((src.match(/<ProfileSection\b/g) || []).length)
  expect(new Set([...ids, 'personal']).size).toBe(ids.length + 1)
  expect(ids).toHaveLength(9)
})

test('without `drop` (every other role) the section is open and has no row to tap', async () => {
  const tree = await mount(<ProfileSection title="Rozet" summary="0 / 5"><Text>inside</Text></ProfileSection>)
  expect(row(tree)).toBeUndefined()
  expect(tree.root.findAllByType(Text).map(n => n.props.children)).toEqual(['Rozet', 'inside'])
})

const SITES = { data: [{ id: 'a' }, { id: 'b' }], error: null }
const ROUTES = { data: [{ id: 'r1', region: 'x' }, { id: 'r2', region: 'x' }], error: null }
const label = async (C, answers) => {
  mockAnswers = answers
  const tree = await mount(<C session={session} lang={lang} drop={drop} />)
  return row(tree)?.props.accessibilityLabel
}

test('`always`: a heading, nothing to tap, the rows always there', async () => {
  const tree = await mount(<ProfileSection drop={drop} always title="Çekiliş"><Text>inside</Text></ProfileSection>)
  expect(row(tree)).toBeUndefined()
  expect(tree.root.findAll(n => n.type === Text && n.props.children === 'inside')).toHaveLength(1)
  expect(tree.root.findAll(n => n.type === Text && n.props.accessibilityRole === 'header').map(n => n.props.children)).toEqual(['Çekiliş'])
})

test('a read that worked gives the summary', async () => {
  expect(await label(OwnRouteBadges, { walking_routes: ROUTES })).toBe(`${t('badgesTitle', lang)}, 0 / 2 rozet`)
  expect(await label(MuseumPassport, { places: SITES })).toBe(`${t('passportTitle', lang)}, 0 / 2 damga`)
  expect(await label(MyPlans, {})).toBe(`${t('myPlans', lang)}, ${t('profileNoneYet', lang)}`)
  expect(await label(MyCheckins, {})).toBe(`${t('checkinMineTitle', lang)}, ${t('profileNoneYet', lang)}`)
})

test('a failed read never becomes "Henüz yok" or 0', async () => {
  const all = { walking_routes: ROUTES, places: SITES, route_medals: failed, checkins: failed, event_going: failed, my_event_plans: failed, event_attendance: failed }
  expect(await label(OwnRouteBadges, all)).toBeUndefined()
  expect(await label(MuseumPassport, all)).toBe(t('passportTitle', lang))
  expect(await label(MyCheckins, all)).toBeUndefined()
  mockAnswers = new Proxy({}, { get: () => failed })
  const plans = await mount(<MyPlans session={session} lang={lang} drop={drop} />)
  expect(row(plans).props.accessibilityLabel).toBe(t('myPlans', lang))
})

test('deleting every loaded check-in never says "Henüz yok" while older ones are not loaded', async () => {
  const { MINE_PAGE } = require('../utils/checkins')
  const { IconButton, ConfirmDialog } = require('../components/ui')
  const page = Array.from({ length: MINE_PAGE }, (_, i) => ({ id: `c${i}`, created_at: '2026-12-01T10:00:00Z', places: { name: 'a' } }))
  mockAnswers = { checkins: { data: page, error: null } }
  const tree = await mount(<MyCheckins session={session} lang={lang} drop={drop} />)
  expect(row(tree).props.accessibilityLabel).toBe(`${t('checkinMineTitle', lang)}, ${MINE_PAGE}+`)
  act(() => row(tree).props.onPress())
  mockAnswers = { checkins: { data: [{ id: 'c' }], error: null } }
  for (let i = 0; i < MINE_PAGE; i++) {
    act(() => tree.root.findAllByType(IconButton)[0].props.onPress())
    await act(async () => { await tree.root.findByType(ConfirmDialog).props.onConfirm() })
  }
  expect(tree.root.findAllByType(IconButton)).toHaveLength(0)
  expect(row(tree).props.accessibilityLabel).toBe(t('checkinMineTitle', lang))
})

test('while loading there is no summary', () => {
  let tree
  act(() => { tree = TestRenderer.create(<MyPlans session={session} lang={lang} drop={drop} />) })
  expect(row(tree).props.accessibilityLabel).toBe(t('myPlans', lang))
  act(() => tree.unmount())
})

test('the privacy switches sit inside the section, never on the closed row', async () => {
  for (const [C, a] of [[OwnRouteBadges, { walking_routes: ROUTES }], [MyCheckins, {}]]) {
    mockAnswers = a
    const tree = await mount(<C session={session} lang={lang} drop={drop} />)
    expect(tree.root.findAllByType(Switch)).toHaveLength(0)
    act(() => row(tree).props.onPress())
    expect(tree.root.findAllByType(Switch)).toHaveLength(1)
  }
})

test('every language has its own summary words', () => {
  const langs = LANGUAGES.map(x => x.key ?? x)
  expect(langs).toHaveLength(9)
  for (const l of langs) {
    for (const k of ['badgesProgress', 'profileNoneYet', 'profileListed', 'profileNotListed']) {
      const v = t(k, l)
      expect([l, k, !!v && v !== k]).toEqual([l, k, true])
      if (l !== 'English' && !(l === 'French' && k === 'badgesProgress')) expect([l, k, v]).not.toEqual([l, k, t(k, 'English')])
    }
    for (const n of [0, 1, 2, 5, 11, 21]) for (const k of ['myPlansCount', 'profileSwitchesOn']) expect(tCount(k, n, l)).not.toMatch(/\{|myPlansCount|profileSwitchesOn|undefined/)
  }
  expect([0, 1, 2].map(n => tCount('profileSwitchesOn', n, lang))).toEqual(['0 açık', '1 açık', '2 açık'])
  expect(tCount('myPlansCount', 1, lang)).toBe('1 plan')
})
