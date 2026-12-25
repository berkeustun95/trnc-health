// Elegance pass c: Profil's settings rows sit straight on the page for guests and customers only. Every other role that
// reaches Profil keeps today's white cards and icon wells.
import React from 'react'
import fs from 'fs'
import path from 'path'
import { StyleSheet } from 'react-native'
import { render, screen } from '@testing-library/react-native'
import { SettingsGroups } from '../components/shell/Settings'
import { colors, category } from '../constants/theme'

jest.mock('../utils/previewTools', () => ({ CAN_RESET_ONBOARDING: false }))
jest.mock('../lib/supabase', () => ({ supabase: {} }))
jest.mock('react-native-safe-area-context', () => require('react-native-safe-area-context/jest/mock').default)
jest.mock('@expo/vector-icons', () => ({ Ionicons: () => null, Feather: () => null }))

const grounds = node => {
  if (!node || typeof node === 'string') return []
  if (Array.isArray(node)) return node.flatMap(grounds)
  const bg = StyleSheet.flatten(node.props?.style)?.backgroundColor
  return [...(bg ? [bg] : []), ...grounds(node.children)]
}
const a = { onDeleteAccount: () => {} }

test('default: white cards and tinted icon wells, as provider accounts see them', async () => {
  await render(<SettingsGroups lang="Turkish" a={a} />)
  const g = grounds(screen.toJSON())
  expect(g.filter(c => c === colors.card)).toHaveLength(4)
  expect(g).toContain(category.city.bg)
})

test('flat: no card and no icon well, the same rows', async () => {
  await render(<SettingsGroups lang="Turkish" a={a} flat />)
  const g = grounds(screen.toJSON())
  expect(g).not.toContain(colors.card)
  for (const c of Object.values(category)) expect(g).not.toContain(c.bg)
  const flatTexts = screen.getAllByText(/./).map(n => n.children.join(''))
  await screen.unmount()
  await render(<SettingsGroups lang="Turkish" a={a} />)
  expect(flatTexts.length).toBeGreaterThan(8)
  expect(flatTexts).toEqual(screen.getAllByText(/./).map(n => n.children.join('')))
})

test('App passes flat only for the customer role', () => {
  const app = fs.readFileSync(path.join(__dirname, '../App.js'), 'utf8')
  const mounts = app.match(/<SettingsGroups[^\n]*/g)
  expect(mounts).toHaveLength(1)
  expect(mounts[0]).toContain("flat={profile?.role === 'customer'}")
})
