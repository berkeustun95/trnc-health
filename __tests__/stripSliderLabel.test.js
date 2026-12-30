// The slider is one control to a screen reader: a partner that is closed right now must be said, not only drawn.
jest.mock('@expo/vector-icons', () => new Proxy({}, { get: () => () => null }))
jest.mock('react-native-safe-area-context', () => require('react-native-safe-area-context/jest/mock').default)
jest.mock('@react-native-async-storage/async-storage', () => require('@react-native-async-storage/async-storage/jest/async-storage-mock'))
jest.mock('../lib/supabase', () => ({ supabase: {} }))
let mockStatus
jest.mock('../constants/eatery', () => ({ ...jest.requireActual('../constants/eatery'), eateryOpenStatus: () => mockStatus }))

import { render, screen, act } from '@testing-library/react-native'
import { StripSlider } from '../components/home/redesign/Widgets'

const slides = [
  { id: 'a', kind: 'promo', eaterySlug: 'test-place', title: 'Test Place', subtitle: 'Menu', openingHours: {}, logoPath: null, heroPath: null },
  { id: 'b', kind: 'event', title: 'Concert' },
]
const label = async () => {
  await render(<StripSlider slides={slides} lang="English" onPress={() => {}} />)
  return screen.getByRole('adjustable').props.accessibilityLabel
}

test('a closed partner slide says it is closed', async () => {
  mockStatus = { text: 'Opens at 10:00', tone: 'neutral' }
  expect(await label()).toBe('Test Place, Opens at 10:00, Menu')
})
test('an open partner slide adds nothing', async () => {
  mockStatus = { text: 'Open until 23:00', tone: 'ok' }
  expect(await label()).toBe('Test Place, Menu')
})
test('a partner that closes while the slide is showing is said to be closed within a minute', async () => {
  jest.useFakeTimers()
  try {
    mockStatus = { text: 'Open until 23:00', tone: 'ok' }
    expect(await label()).toBe('Test Place, Menu')
    mockStatus = { text: 'Opens at 10:00', tone: 'neutral' }
    await act(async () => { jest.advanceTimersByTime(60000) })
    expect(screen.getByRole('adjustable').props.accessibilityLabel).toBe('Test Place, Opens at 10:00, Menu')
  } finally { jest.useRealTimers() }
})
