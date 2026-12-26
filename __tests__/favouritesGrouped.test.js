// Feel pass audit fix (Berke, 22 Dec): the favourites picker shows its modules under the four Tüm hizmetler headings.
// Same modules, same order; only the headings are new.
import React from 'react'
import renderer, { act } from 'react-test-renderer'
import { Text } from 'react-native'
import { t } from '../constants/i18n'
import { HOME_GROUPS, categoryOf } from '../constants/homeGroups'

jest.mock('@expo/vector-icons', () => ({ Ionicons: () => null, Feather: () => null, MaterialCommunityIcons: () => null }))
jest.mock('../components/home/ModuleTile', () => {
  const { Text: T } = require('react-native')
  return ({ mod }) => <T>{`TILE:${mod.id}`}</T>
})

test('modules sit under their category headings, in the order given', () => {
  const Sheet = require('../components/home/FavouritesEditSheet').default
  const ids = ['duty', 'health', 'events', 'liveScores', 'accommodation', 'pets', 'municipal', 'exchangeRates']
  let tree
  act(() => { tree = renderer.create(<Sheet visible pins={new Array(8).fill(null)} usage={{}} visibleIds={ids} lang="Turkish" onSave={() => {}} onClose={() => {}} />) })
  const texts = tree.root.findAllByType(Text).map(n => [].concat(n.props.children).join(''))
  const list = texts.slice(texts.findIndex(x => x === t(HOME_GROUPS[0].titleKey, 'Turkish')))
  const want = []
  for (const g of HOME_GROUPS) {
    const mods = ids.filter(id => categoryOf(id) === g.key)
    if (mods.length) want.push(t(g.titleKey, 'Turkish'), ...mods.map(id => `TILE:${id}`))
  }
  expect(list.filter(x => x.startsWith('TILE:') || HOME_GROUPS.some(g => t(g.titleKey, 'Turkish') === x))).toEqual(want)
  expect(want.length).toBe(ids.length + 4)   // positive control: all four headings present for this set
})

test('a group with no visible module gets no heading', () => {
  const Sheet = require('../components/home/FavouritesEditSheet').default
  let tree
  act(() => { tree = renderer.create(<Sheet visible pins={new Array(8).fill(null)} usage={{}} visibleIds={['events']} lang="Turkish" onSave={() => {}} onClose={() => {}} />) })
  const texts = tree.root.findAllByType(Text).map(n => [].concat(n.props.children).join(''))
  expect(texts.filter(x => HOME_GROUPS.some(g => t(g.titleKey, 'Turkish') === x))).toEqual([t('hrGroupExplore', 'Turkish')])
})
