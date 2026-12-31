/* eslint-env jest */
import React from 'react'
import { AccessibilityInfo, Dimensions, Platform, ScrollView } from 'react-native'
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

test('stacked: an error that lands brings the buttons into view; without one nothing moves', async () => {
  const spy = jest.spyOn(ScrollView.prototype, 'scrollToEnd').mockImplementation(() => {})
  const dialog = error => <ConfirmDialog visible stacked error={error} title="t" confirmLabel="ok" cancelLabel="no" onConfirm={() => {}} onCancel={() => {}} />
  const grow = () => fireEvent(screen.getByTestId('confirm-scroll'), 'contentSizeChange', 300, 900)
  const view = await render(dialog(null))
  await grow()
  expect(spy).not.toHaveBeenCalled()
  await view.rerender(dialog('No answer'))
  await grow()
  expect(spy).toHaveBeenCalledWith({ animated: false })
  spy.mockRestore()
})

test('every other caller is as before: cancel stays live while the confirm loads', async () => {
  const onCancel = jest.fn()
  await render(<ConfirmDialog visible loading title="t" confirmLabel="ok" cancelLabel="no" onConfirm={() => {}} onCancel={onCancel} />)
  await fireEvent.press(screen.getAllByRole('button', { name: 'no' }).at(-1))
  expect(onCancel).toHaveBeenCalled()
  expect(screen.getByText('no').props.numberOfLines).toBe(1)
  expect(screen.queryByTestId('confirm-name')).toBeNull()
})

describe('the remove question on a small phone or with larger text', () => {
  const real = Dimensions.get('window')
  afterEach(() => Dimensions.set({ window: real, screen: real }))
  const order = async (width, fontScale) => {
    Dimensions.set({ window: { ...real, width, fontScale }, screen: { ...real, width, fontScale } })
    await render(<RemoveDialog lang="German" words={{ name: null, message: 'words' }} onConfirm={() => {}} onCancel={() => {}} />)
    const [remove, cancel] = [t('drawRemove', 'German'), t('cancel', 'German')]
    return screen.getAllByText(new RegExp(`^(${remove}|${cancel})$`)).map(l => l.props.children)[0] === remove ? 'stacked' : 'side by side'
  }
  test.each([[384, 1, 'side by side'], [384, 1.15, 'side by side'], [384, 1.2, 'stacked'], [320, 1, 'stacked']])('%s wide, text %s: %s', async (w, f, want) => {
    expect(await order(w, f)).toBe(want)
  })
})

test('the question keeps its words while the link is being ended, and takes new ones after', async () => {
  const dialog = (message, busy) => <RemoveDialog lang="English" busy={busy} words={{ name: 'Ada', message }} onConfirm={() => {}} onCancel={() => {}} />
  const said = () => screen.getByTestId('confirm-message').props.children
  const { rerender } = await render(dialog('before', false))
  await rerender(dialog('after', true))
  expect(said()).toBe('before')
  await rerender(dialog('after', false))
  expect(said()).toBe('after')
})

test('a failure in the question is read out: by us on iPhone, by the live region on Android', async () => {
  const say = jest.spyOn(AccessibilityInfo, 'announceForAccessibility').mockImplementation(() => {})
  say.mockClear()
  const os = Platform.OS
  const dialog = error => <ConfirmDialog visible title="t" confirmLabel="ok" error={error} onConfirm={() => {}} onCancel={() => {}} />
  try {
    Platform.OS = 'ios'
    const { rerender } = await render(dialog(null))
    expect(say).not.toHaveBeenCalled()
    await rerender(dialog('no signal'))
    expect(say.mock.calls).toEqual([['no signal']])
    expect(screen.getByText('no signal').props.accessibilityLiveRegion).toBe('polite')
    say.mockClear()
    Platform.OS = 'android'
    await render(dialog('no signal'))
    expect(say).not.toHaveBeenCalled()
  } finally { Platform.OS = os; say.mockRestore() }
})
