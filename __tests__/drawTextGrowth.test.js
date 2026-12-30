/* eslint-env jest */
import React from 'react'
import { render, screen } from '@testing-library/react-native'

jest.mock('@expo/vector-icons', () => ({ Ionicons: () => null }))
jest.mock('react-native-safe-area-context', () => ({ useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }) }))
jest.mock('../lib/supabase', () => ({ supabase: { rpc: jest.fn() } }))

import { Heading, NamedHeading, Body, headingScale, guardianButtonScale } from '../components/checkins/draw/common'
import { ScreenHeader } from '../components/ui'
import { t } from '../constants/i18n'

const cap = text => screen.getByText(text).props.maxFontSizeMultiplier

test('headings stop growing before their longest word breaks, German soonest', async () => {
  await render(<>
    <Heading k="drawGuardianTitle" lang="German" />
    <Heading k="drawTitle" lang="Russian" />
    <NamedHeading lang="German" text="Zeynep" />
  </>)
  expect(cap(t('drawGuardianTitle', 'German'))).toBe(1.25)
  expect(cap(t('drawTitle', 'Russian'))).toBe(1.6)
  expect(cap('Zeynep')).toBe(1.25)
})

test('only the German guardian button is capped, and body text never is', async () => {
  await render(<Body text="body" />)
  expect(guardianButtonScale('German')).toBe(1.5)
  expect(guardianButtonScale('Turkish')).toBeUndefined()
  expect(cap('body')).toBeUndefined()
})

test('the shared header is capped only when a screen asks for it', async () => {
  await render(<>
    <ScreenHeader title="other" lang="German" />
    <ScreenHeader title="draw" lang="German" titleMaxScale={headingScale('German')} />
  </>)
  expect(cap('other')).toBeUndefined()
  expect(cap('draw')).toBe(1.25)
})
