// TalkBack ignores accessibilityViewIsModal, so an open question must move the screen reader's focus to its title (seen on a phone, 21 Dec).
import { render, screen, act } from '@testing-library/react-native'
import { AccessibilityInfo } from 'react-native'

jest.mock('react-native/Libraries/ReactNative/RendererProxy', () => ({
  ...jest.requireActual('react-native/Libraries/ReactNative/RendererProxy'), findNodeHandle: node => (node ? 77 : null),
}))
jest.mock('react-native-safe-area-context', () => require('react-native-safe-area-context/jest/mock').default)
jest.mock('@react-native-async-storage/async-storage', () => require('@react-native-async-storage/async-storage/jest/async-storage-mock'))
jest.mock('@expo/vector-icons', () => ({ Ionicons: () => null }))
jest.mock('expo-location', () => ({}))
jest.mock('expo-notifications', () => ({}))
jest.mock('../components/ui/PhotoFade', () => ({ __esModule: true, default: ({ children }) => children, CONTENT_MAX_W: 480 }))
jest.mock('../utils/backHandler', () => ({ addBackListener: () => ({ remove() {} }) }))

const PermissionPrimer = require('../components/PermissionPrimer').default
const { askPrimer, answerPrimer } = require('../utils/permissionPrimer')
const { t } = require('../constants/i18n')
const wait = ms => act(async () => { await new Promise(r => setTimeout(r, ms)) })

test.each([['eventAsk', 'eventAskTitle'], ['eventSettings', 'eventAskOffTitle']])('%s: focus goes to the title once', async (variant, title) => {
  const focus = jest.spyOn(AccessibilityInfo, 'setAccessibilityFocus').mockImplementation(() => {})
  focus.mockClear()
  await render(<PermissionPrimer lang="English" />)
  expect(focus).not.toHaveBeenCalled()
  const p = askPrimer('notifications', variant)
  expect(await screen.findByText(t(title, 'English'))).toBeTruthy()
  await wait(400)
  expect(focus.mock.calls).toEqual([[77]])
  await act(async () => { answerPrimer('later'); await p })
})

test('answered before the focus step: nothing is focused afterwards', async () => {
  const focus = jest.spyOn(AccessibilityInfo, 'setAccessibilityFocus').mockImplementation(() => {})
  focus.mockClear()
  await render(<PermissionPrimer lang="English" />)
  const p = askPrimer('notifications', 'eventAsk')
  await screen.findByText(t('eventAskTitle', 'English'))
  await act(async () => { answerPrimer('later'); await p })
  await wait(400)
  expect(focus).not.toHaveBeenCalled()
})
