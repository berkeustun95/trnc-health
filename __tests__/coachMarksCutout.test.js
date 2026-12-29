// The tour's highlight around a target near the bottom edge, on Androids whose window height leaves out
// the system bars (spare phone, 2026-12-29: the ring came out squashed and cut Oli off).
let mockLayout = true
jest.mock('../constants/redesign', () => Object.defineProperty({ ...jest.requireActual('../constants/redesign') }, 'HOME_LAYOUT', { get: () => mockLayout }))
jest.mock('react-native-safe-area-context', () => ({ useSafeAreaInsets: () => ({ top: 26, bottom: 48, left: 0, right: 0 }) }))

import { render, screen, act, fireEvent } from '@testing-library/react-native'
import { Dimensions, StyleSheet } from 'react-native'
import TutorialCoachMarks from '../screens/TutorialCoachMarks'

const WINDOW = { width: 384, height: 780, scale: 2.8, fontScale: 1 }
const LAYER = { x: 0, y: 0, width: 384, height: 853 }
const OLI = { x: 312, y: 733, w: 56, h: 56, title: 'Oli', body: 'b', ringRadius: 999 }
const CARD = { x: 300, y: 250, w: 60, h: 44, title: 'W', body: 'b' }

const open = async step => {
  Dimensions.set({ window: WINDOW, screen: WINDOW })
  await render(<TutorialCoachMarks steps={[step]} visible onFinish={() => {}} lang="English" />)
  let n = screen.getByText(step.title)
  while (n && !n.props.onStartShouldSetResponder) n = n.parent
  if (n.props.onLayout) await act(async () => { fireEvent(n, 'layout', { nativeEvent: { layout: LAYER } }) })
}
const all = n => [n, ...(n.children || []).filter(c => typeof c === 'object').flatMap(all)]
const ring = () => all(screen.root).map(n => StyleSheet.flatten(n.props.style) || {}).find(x => x.borderWidth === 2.5)

beforeEach(() => { mockLayout = true })

test('the highlight is measured against the real layer, so it stays square around a low target', async () => {
  await open(OLI)
  expect(ring()).toMatchObject({ top: 723, left: 302, width: 76, height: 76 })
})

test.each([['round', OLI, 38], ['card', CARD, 14]])('the dark corners follow the ring: %s', async (_, step, r) => {
  await open(step)
  const cut = screen.getByTestId('coach-round-cutout')
  const { width, height } = StyleSheet.flatten(cut.props.style)
  const c = StyleSheet.flatten(all(cut)[1].props.style)
  expect(c.width - c.borderWidth * 2).toBe(width)
  expect(c.height - c.borderWidth * 2).toBe(height)
  expect([c.left + c.borderWidth, c.top + c.borderWidth]).toEqual([0, 0])
  expect(c.borderRadius - c.borderWidth).toBe(r)
})

test('with the new layout off the tour is untouched', async () => {
  mockLayout = false
  await open(CARD)
  expect(screen.queryByTestId('coach-round-cutout')).toBeNull()
})
