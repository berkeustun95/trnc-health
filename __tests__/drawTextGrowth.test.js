/* eslint-env jest */
import React from 'react'
import { render, screen, fireEvent } from '@testing-library/react-native'

jest.mock('@expo/vector-icons', () => ({ Ionicons: () => null }))
jest.mock('react-native-safe-area-context', () => ({ useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }) }))
jest.mock('../lib/supabase', () => ({ supabase: { rpc: jest.fn() } }))

import { Heading, NamedHeading, Body, RemoveDialog, headingScale, guardianButtonScale } from '../components/checkins/draw/common'
import { ScreenHeader, ConfirmDialog } from '../components/ui'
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

test('the remove question: German text is capped, the other languages grow freely', async () => {
  const words = { name: null, message: 'words' }
  await render(<RemoveDialog lang="German" words={words} onConfirm={() => {}} onCancel={() => {}} />)
  expect(cap('words')).toBe(1.5)
  await render(<RemoveDialog lang="Russian" words={words} onConfirm={() => {}} onCancel={() => {}} />)
  expect(cap('words')).toBeUndefined()
})

test('at large text the two buttons stack, confirm first, and each label may take two lines', async () => {
  await render(<ConfirmDialog visible stacked title="t" confirmLabel="Remove it" cancelLabel="Keep it" onConfirm={() => {}} onCancel={() => {}} />)
  const labels = screen.getAllByText(/^(Remove it|Keep it)$/)
  expect(labels.map(l => l.props.children)).toEqual(['Remove it', 'Keep it'])
  for (const label of labels) expect(label.props.numberOfLines).toBe(2)
})

test('every other caller is as before: cancel stays live while the confirm loads', async () => {
  const onCancel = jest.fn()
  await render(<ConfirmDialog visible loading title="t" confirmLabel="ok" cancelLabel="no" onConfirm={() => {}} onCancel={onCancel} />)
  await fireEvent.press(screen.getAllByRole('button', { name: 'no' }).at(-1))
  expect(onCancel).toHaveBeenCalled()
  expect(screen.getByText('no').props.numberOfLines).toBe(1)
  expect(screen.queryByTestId('confirm-name')).toBeNull()
})
