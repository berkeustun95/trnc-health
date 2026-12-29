// Berke, 2026-12-25: every Emlak type badge is one white pill with teal text; the icon tells the types apart.
import React from 'react'
import { StyleSheet } from 'react-native'
import { render, screen } from '@testing-library/react-native'
import { IntentBadge } from '../screens/AccommodationScreen'
import PropertyDetailScreen from '../screens/PropertyDetailScreen'
import { t, LANGUAGES } from '../constants/i18n'
import { colors, category, contrastRatio, ellipsizeSlack } from '../constants/theme'

jest.mock('../lib/supabase', () => ({ supabase: {} }))
jest.mock('@react-native-async-storage/async-storage', () => require('@react-native-async-storage/async-storage/jest/async-storage-mock'))
jest.mock('react-native-safe-area-context', () => require('react-native-safe-area-context/jest/mock').default)
jest.mock('@expo/vector-icons', () => {
  const { Text } = require('react-native')
  const Icon = ({ name, color, size }) => <Text>{`icon:${name}:${color}:${size}`}</Text>
  return { Ionicons: Icon, Feather: Icon, MaterialCommunityIcons: Icon, FontAwesome: Icon }
})

const flat = n => StyleSheet.flatten(n.props.style)
const TYPES = [['sale', 'accomSale', 'pricetag'], ['rent', 'accomRent', 'key'], ['short_term', 'accomShortTerm', 'calendar']]

test.each(TYPES)('%s: white pill, teal text, its own teal icon, in every language', async (intent, key, icon) => {
  for (const lang of LANGUAGES.map(l => l.key)) {
    await render(<IntentBadge intent={intent} lang={lang} />)
    const root = screen.toJSON()
    expect(flat(root).backgroundColor).toBe(colors.card)
    expect(root.props.pointerEvents).toBe('none')
    expect(flat(screen.getByText(t(key, lang)))).toMatchObject({ color: colors.primaryDark, ...ellipsizeSlack })
    expect(screen.getByText(`icon:${icon}:${colors.primaryDark}:20`)).toBeTruthy()
    await screen.unmount()
  }
})

test.each(TYPES)('%s: the detail page tag shows the same icon and text space as the list badge', async (intent, key, icon) => {
  await render(<PropertyDetailScreen property={{ ...listing, intent, property_images: [] }} lang="Turkish" onBack={() => {}} />)
  expect(screen.getByText(`icon:${icon}:${colors.primaryDark}:16`)).toBeTruthy()
  expect(flat(screen.getByText(t(key, 'Turkish')))).toMatchObject(ellipsizeSlack)
})

test('an unknown type shows no icon', async () => {
  await render(<IntentBadge intent="swap" lang="Turkish" />)
  expect(screen.queryByText(/^icon:/)).toBeNull()
})

test('contrast: teal on the white pill', () => {
  expect(contrastRatio(colors.primaryDark, colors.card)).toBeGreaterThanOrEqual(4.5)
})

const listing = { id: 'p', title: 'T', property_type: 'apartment', intent: 'rent', price: 1, currency: 'GBP', district: 'Lefkoşa', external_id: 1,
  amenities: ['x'] }
const seen = async images => {
  await render(<PropertyDetailScreen property={{ ...listing, property_images: images }} lang="Turkish" onBack={() => {}} />)
  const s = JSON.stringify(screen.toJSON())
  await screen.unmount()
  return s
}
test('a listing without a photo has no amber on its detail page; one with a photo keeps it', async () => {
  const none = await seen([])
  expect(none).toContain(category.ada.bg)
  expect(none).not.toContain(category.homeLife.ink)
  expect(none).not.toContain(category.homeLife.bg)
  expect(await seen([{ id: 'i', url: 'https://x/y.jpg', sort_order: 0, is_primary: true }])).toContain(category.homeLife.ink)
})
