// The Canlı Skor follow variant of the notification primer (components/PermissionPrimer.js): the follow copy shows for
// variant 'ktffFollow', the generic copy for no variant, and every language has both keys.
import { render, screen, act } from '@testing-library/react-native'
import { t, LANGUAGES } from '../constants/i18n'

jest.mock('react-native-safe-area-context', () => require('react-native-safe-area-context/jest/mock').default)
jest.mock('@react-native-async-storage/async-storage', () => require('@react-native-async-storage/async-storage/jest/async-storage-mock'))
jest.mock('@expo/vector-icons', () => ({ Ionicons: () => null }))
jest.mock('expo-location', () => ({}))
jest.mock('expo-notifications', () => ({
  getPermissionsAsync: jest.fn(async () => ({ status: 'undetermined', canAskAgain: true })),
  requestPermissionsAsync: jest.fn(async () => ({ status: 'granted', canAskAgain: true })),
}))
jest.mock('../components/ui/PhotoFade', () => ({ __esModule: true, default: ({ children }) => children, CONTENT_MAX_W: 480 }))
jest.mock('../utils/backHandler', () => ({ addBackListener: () => ({ remove() {} }) }))

const PermissionPrimer = require('../components/PermissionPrimer').default
const { requestWithPrimer, answerPrimer } = require('../utils/permissionPrimer')
const L = 'English'

const ask = variant => {
  return requestWithPrimer('notifications', { variant })
}

test('variant ktffFollow shows the follow copy, not the generic one', async () => {
  await render(<PermissionPrimer lang={L} />)
  const p = ask('ktffFollow')
  expect(await screen.findByText(t('permNotifFollowTitle', L))).toBeTruthy()
  expect(screen.getByText(t('permNotifFollowBody', L))).toBeTruthy()
  expect(screen.queryByText(t('permNotifTitle', L))).toBeNull()
  await act(async () => { answerPrimer('later'); await p })
})

test('no variant shows the generic copy', async () => {
  await render(<PermissionPrimer lang={L} />)
  const p = ask(undefined)
  expect(await screen.findByText(t('permNotifTitle', L))).toBeTruthy()
  expect(screen.queryByText(t('permNotifFollowTitle', L))).toBeNull()
  await act(async () => { answerPrimer('later'); await p })
})

test('the follow copy exists in every language, and is not the English fallback outside English', () => {
  const langs = LANGUAGES.map(x => x.key)
  expect(langs.length).toBe(9)
  for (const l of langs) {
    for (const k of ['permNotifFollowTitle', 'permNotifFollowBody']) {
      const v = t(k, l)
      expect(`${l} ${k}: ${v}`).not.toMatch(/undefined|^\s*$/)
      expect(typeof v === 'string' && v.length > 0).toBe(true)
      if (l !== 'English') expect(`${l} ${k}: ${v}`).not.toBe(`${l} ${k}: ${t(k, 'English')}`)
    }
  }
})
