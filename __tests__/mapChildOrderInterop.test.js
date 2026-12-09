import React from 'react'
import * as order from '../utils/mapChildOrder'

// markerFlowProps is optional here only so this file can be run against the source before it existed.
const flowProps = os => (order.markerFlowProps ? order.markerFlowProps(os) : null)
const { markerSlots } = order

// Test-only model of the two native layers under the Keşfet MapView (see utils/mapChildOrder.js).
// Marker.js forces position:absolute; the style a site passes comes after it.
const effectiveStyle = props => Object.assign({ position: 'absolute' }, props.style)
const orderIndex = props => (effectiveStyle(props).position !== 'static' ? (props.zIndex ?? 0) : 0)

// Fabric: children are stably sorted by orderIndex before mount indexes are computed.
const fabricOrder = children => children
  .map((c, i) => ({ c, i, o: orderIndex(c.props) }))
  .sort((a, b) => a.o - b.o || a.i - b.i)
  .map(x => x.c.key)

function makeMap() {
  const st = { fabric: [], paper: [], queue: [], gms: new Set() }
  const insert = (key, index) => {
    if (index === st.paper.length) { st.paper.push(key); st.gms.add(key) } else st.queue.push({ key, index })
  }
  const unmount = index => {
    if (index < st.paper.length) { const [k] = st.paper.splice(index, 1); st.gms.delete(k) }
    // else: the Fabric wrapper is queued; AIRGoogleMap ignores it, the GMSMarker stays
  }
  st.commit = children => {
    const next = fabricOrder(children)
    const prevSet = new Set(st.fabric)
    const nextSet = new Set(next)
    for (let i = st.fabric.length - 1; i >= 0; i--) if (!nextSet.has(st.fabric[i])) unmount(i)
    next.forEach((k, j) => { if (!prevSet.has(k)) insert(k, j) })
    st.fabric = next
  }
  return st
}

const marker = (key, props) => React.createElement('Marker', { key, ...flowProps('ios'), ...props })
const place = n => marker(`pl:${n}`, {})
const partner = n => marker(`pa:${n}`, { zIndex: 1000 })
const venue = n => marker(`ev:${n}`, { zIndex: 1 })
const eventCluster = n => marker(`ec:${n}`, { zIndex: 1 })

describe('iOS marker order through Fabric sort + legacy interop', () => {
  // Same slot order as ExploreMapScreen: [hotel, eventVenue, google, place, eventLayer, partner]
  let map
  let prev
  const render = (places, events, partners) => {
    const slots = markerSlots('ios', [false, false, false, places, events, partners], prev)
    prev = slots[0].map(c => c.key)
    map.commit(slots[0])
    return prev
  }
  const visible = () => [...map.gms].sort()
  beforeEach(() => { map = makeMap(); prev = [] })

  test('Etkinlikler on, then "Bu akşam" (no events): no ghost, no partner lost', () => {
    const places = [place(1), place(2), place(3)]
    const partners = [partner(1), partner(2)]
    let rendered = render(places, [], partners)
    expect(visible()).toEqual([...rendered].sort())

    rendered = render(places, [venue(1), venue(2), eventCluster(1)], partners)
    expect(visible()).toEqual([...rendered].sort())

    rendered = render(places, [], partners)
    expect(rendered).toEqual(['pl:1', 'pl:2', 'pl:3', 'pa:1', 'pa:2'])
    expect(visible()).toEqual([...rendered].sort())
    expect(map.queue).toEqual([])
  })

  test('Etkinlikler off again, zoom swaps places: still in sync', () => {
    let rendered = render([place(1), place(2)], [], [partner(1), partner(2)])
    rendered = render([place(1), place(2)], [venue(1), eventCluster(1)], [partner(1), partner(2)])
    rendered = render([place(1), place(3), place(4)], [venue(1)], [partner(1), partner(2)])
    rendered = render([place(3)], [], [partner(2)])
    expect(visible()).toEqual([...rendered].sort())
    expect(map.queue).toEqual([])
  })
})

describe('markerFlowProps', () => {
  test('android: nothing at all, not even a style key', () => {
    expect(flowProps('android')).toBeNull()
    expect(order.markerFlowProps?.('android') ?? null).toBeNull()
  })
  test('ios: a static, shrink-to-fit style', () => {
    expect(order.markerFlowProps('ios')).toEqual({ style: { position: 'static', alignSelf: 'flex-start' } })
  })
})
