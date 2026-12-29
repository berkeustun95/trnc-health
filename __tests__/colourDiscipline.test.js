// Elegance pass d: Profil's Tercihler, Destek and Yasal rows are teal for guests and customers only. Every other role that
// reaches Profil keeps today's group tints.
import React from 'react'
import fs from 'fs'
import path from 'path'
import { StyleSheet } from 'react-native'
import { render, screen } from '@testing-library/react-native'
import { SettingsGroups, GuestProfile } from '../components/shell/Settings'
import { ServiceTile } from '../components/home/redesign/ServicePanels'
import { colors, category } from '../constants/theme'

jest.mock('../utils/previewTools', () => ({ CAN_RESET_ONBOARDING: false }))
jest.mock('../lib/supabase', () => ({ supabase: {} }))
jest.mock('react-native-safe-area-context', () => require('react-native-safe-area-context/jest/mock').default)
jest.mock('@expo/vector-icons', () => {
  const { Text } = require('react-native')
  const Icon = ({ color }) => <Text>{`ink:${color}`}</Text>
  return { Ionicons: Icon, Feather: Icon }
})

const grounds = node => {
  if (!node || typeof node === 'string') return []
  if (Array.isArray(node)) return node.flatMap(grounds)
  const bg = StyleSheet.flatten(node.props?.style)?.backgroundColor
  return [...(bg ? [bg] : []), ...grounds(node.children)]
}
const count = (g, c) => g.filter(x => x === c).length
const a = { onDeleteAccount: () => {} }

test('default: the group tints, as provider accounts see them', async () => {
  await render(<SettingsGroups lang="Turkish" a={a} />)
  const g = grounds(screen.toJSON())
  expect(count(g, category.city.bg)).toBe(3)
  expect(count(g, category.homeLife.bg)).toBeGreaterThan(3)
  expect(count(g, category.explore.bg)).toBe(2)
  expect(g).not.toContain(category.ada.bg)
})

test('calm: every row is teal except the red Hesap rows', async () => {
  await render(<SettingsGroups lang="Turkish" a={a} calm />)
  const g = grounds(screen.toJSON())
  expect(g).not.toContain(category.city.bg)
  expect(g).not.toContain(category.homeLife.bg)
  expect(count(g, category.ada.bg)).toBeGreaterThan(6)
  expect(g).not.toContain(category.explore.bg)
  expect(count(g, category.health.bg)).toBe(2)
})

test('a guest gets the calm rows: teal icons, no group ink', async () => {
  await render(<GuestProfile lang="Turkish" a={a} onCreateAccount={() => {}} />)
  const inks = ink => screen.queryAllByText(`ink:${ink}`, { includeHiddenElements: true }).length
  expect(inks(category.ada.ink)).toBeGreaterThan(6)
  for (const cat of ['city', 'homeLife', 'explore']) expect(inks(category[cat].ink)).toBe(0)
})

test('App passes calm only for the customer role', () => {
  const app = fs.readFileSync(path.join(__dirname, '../App.js'), 'utf8')
  const mounts = app.match(/<SettingsGroups[^\n]*/g)
  expect(mounts).toHaveLength(1)
  expect(mounts[0]).toContain("calm={profile?.role === 'customer'}")
})

test('Home tiles share one neutral well and keep the group colour in the icon', async () => {
  for (const cat of ['health', 'explore', 'homeLife', 'city']) {
    await render(<ServiceTile mod={{ id: 'x', icon: 'home-outline', labelKey: 'menuAbout' }} cat={cat} lang="Turkish" onPress={() => {}} />)
    const g = grounds(screen.toJSON())
    expect(g).toContain(colors.soft)
    expect(g).not.toContain(category[cat].bg)
    expect(screen.getByText(`ink:${category[cat].ink}`, { includeHiddenElements: true })).toBeTruthy()
    await screen.unmount()
  }
})
