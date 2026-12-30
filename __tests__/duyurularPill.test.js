// Berke, 2026-12-25: the deadline pill on Home's Duyurular card is solid white with dark teal text.
import React from 'react'
import { StyleSheet } from 'react-native'
import { render, screen } from '@testing-library/react-native'
import DuyurularBanner from '../components/home/redesign/DuyurularBanner'
import { tCount } from '../constants/i18n'
import { colors, contrastRatio } from '../constants/theme'

const mockRows = [{ id: 'a', title: 'T', institution: 'I', published_at: '2026-12-20' }]
jest.mock('../lib/supabase', () => {
  const q = { select: () => q, eq: () => q, gte: () => q, lte: () => q, then: f => Promise.resolve({ data: mockRows, count: 1, error: null }).then(f) }
  return { supabase: { from: () => q } }
})
jest.mock('@expo/vector-icons', () => ({ Ionicons: () => null }))

test('the pill is solid white with readable dark teal text', async () => {
  await render(<DuyurularBanner lang="Turkish" onPress={() => {}} />)
  const text = await screen.findByText(tCount('duyBannerSoon', 1, 'Turkish'))
  const ink = StyleSheet.flatten(text.props.style).color
  const ground = StyleSheet.flatten(text.parent.props.style).backgroundColor
  expect([ink, ground]).toEqual([colors.primaryDark, colors.card])
  expect(contrastRatio(ink, ground)).toBeGreaterThanOrEqual(4.5)
})
