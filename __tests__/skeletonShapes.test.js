import { render } from '@testing-library/react-native'
import { StyleSheet } from 'react-native'

let mockReduce = false
jest.mock('../utils/useReduceMotion', () => ({ __esModule: true, default: () => mockReduce }))

const { Animated } = require('react-native')
const { PropertyCardSkeleton, HotelCardSkeleton, LogoCardSkeleton, PlaceCardSkeleton, TileRowsSkeleton, SurfaceBone } =
  require('../components/ui/Skeleton')

const SHAPES = [
  ['Emlak card', <PropertyCardSkeleton photoHeight={180} bodyStyle={{ padding: 14 }} />],
  ['Oteller card', <HotelCardSkeleton photoHeight={150} bodyStyle={{ padding: 14 }} />],
  ['Yeme & İçme card', <LogoCardSkeleton />],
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
