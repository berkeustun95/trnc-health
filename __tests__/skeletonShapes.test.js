import { render } from '@testing-library/react-native'
import { StyleSheet } from 'react-native'

let mockReduce = false
jest.mock('../utils/useReduceMotion', () => ({ __esModule: true, default: () => mockReduce }))

const { Animated } = require('react-native')
const { PropertyCardSkeleton, HotelCardSkeleton, LogoCardSkeleton, QuizCardSkeleton, PlaceCardSkeleton, TileRowsSkeleton, SurfaceBone } =
  require('../components/ui/Skeleton')

const SHAPES = [
  ['Emlak card', <PropertyCardSkeleton photoHeight={180} bodyStyle={{ padding: 14 }} />],
  ['Oteller card', <HotelCardSkeleton photoHeight={150} bodyStyle={{ padding: 14 }} />],
  ['Yeme & İçme card', <LogoCardSkeleton />],
  ['Quiz card', <QuizCardSkeleton />],
  ['Keşfet place card', <PlaceCardSkeleton />],
  ['Keşfet landing', <TileRowsSkeleton />],
  ['filter pill', <SurfaceBone width={80} height={38} />],
]

describe.each(SHAPES)('%s skeleton', (_, el) => {
  let loop
  beforeEach(() => { loop = jest.spyOn(Animated, 'loop').mockReturnValue({ start: jest.fn(), stop: jest.fn() }) })
  afterEach(() => loop.mockRestore())

  it('pulses by default', async () => {
    mockReduce = false
    await render(el)
    expect(loop).toHaveBeenCalled()
  })

  it('stands still with reduce motion on', async () => {
    mockReduce = true
    const { toJSON } = await render(el)
    expect(toJSON()).toBeTruthy()
    expect(loop).not.toHaveBeenCalled()
  })
})

it('the photo block takes the height the screen passes', async () => {
  mockReduce = true
  const { toJSON } = await render(<HotelCardSkeleton photoHeight={150} bodyStyle={{ padding: 14 }} />)
  expect(StyleSheet.flatten(toJSON().children[0].props.style).height).toBe(150)
})

// Laid-out height at font scale 1, from the styles alone (columns add up, rows take the tallest).
function outer(node) {
  const st = StyleSheet.flatten(node.props.style) || {}
  return inner(node, st) + (st.marginTop || 0) + (st.marginBottom || 0)
}
function inner(node, st) {
  if (typeof st.height === 'number') return st.height
  const kids = (node.children || []).map(outer)
  const top = st.paddingTop ?? st.padding ?? 0
  const bottom = st.paddingBottom ?? st.padding ?? 0
  const body = !kids.length ? 0 : st.flexDirection === 'row'
    ? Math.max(...kids)
    : kids.reduce((a, b) => a + b, 0) + (st.gap || 0) * (kids.length - 1)
  return top + bottom + body
}

// The loaded cards, added up from their own styles: a two-line Emlak title, a bookable hotel with a
// three-line description, a place with a two-line description.
it.each([
  ['Emlak', <PropertyCardSkeleton photoHeight={0} bodyStyle={{ paddingTop: 12, paddingBottom: 14, gap: 6 }} />, 116],
  ['Oteller', <HotelCardSkeleton photoHeight={0} bodyStyle={{ padding: 16 }} />, 315],
  ['Yeme & İçme', <LogoCardSkeleton />, 96],
  ['Quiz', <QuizCardSkeleton />, 96],
  ['Keşfet place', <PlaceCardSkeleton />, 204],
])('%s placeholder is as tall as its loaded card', async (_, el, height) => {
  mockReduce = true
  const { toJSON } = await render(el)
  expect(outer(toJSON())).toBe(height)
})
