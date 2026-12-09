import React from 'react'
import { orderAppendOnly, markerSlots } from '../utils/mapChildOrder'

const el = key => React.createElement('Marker', { key })
const keys = list => list.map(c => c.key)

describe('orderAppendOnly', () => {
  test('initial render keeps render order', () => {
    expect(keys(orderAppendOnly([], [el('a'), el('b'), el('c')]))).toEqual(['a', 'b', 'c'])
  })
  test('empty current children', () => {
    expect(orderAppendOnly(['a', 'b'], [])).toEqual([])
    expect(orderAppendOnly([], [])).toEqual([])
  })
  test('survivors keep their previous relative order even when the render order changed', () => {
    expect(keys(orderAppendOnly(['a', 'b', 'c'], [el('c'), el('a'), el('b')]))).toEqual(['a', 'b', 'c'])
  })
  test('a new key renders mid-list but is appended last', () => {
    expect(keys(orderAppendOnly(['a', 'c'], [el('a'), el('n'), el('c')]))).toEqual(['a', 'c', 'n'])
  })
  test('several new keys go last in their current render order', () => {
    expect(keys(orderAppendOnly(['b'], [el('x'), el('b'), el('y')]))).toEqual(['b', 'x', 'y'])
  })
  test('removed keys drop out', () => {
    expect(keys(orderAppendOnly(['a', 'b', 'c'], [el('c'), el('a')]))).toEqual(['a', 'c'])
  })
  test('a removed key that comes back goes last', () => {
    const gone = orderAppendOnly(['a', 'b', 'c'], [el('a'), el('c')])
    expect(keys(orderAppendOnly(keys(gone), [el('a'), el('b'), el('c')]))).toEqual(['a', 'c', 'b'])
  })
})

describe('markerSlots', () => {
  const groups = [
    [el('h:1')], false, [el('g:1')],
    [el('p1'), el('c:1')], [el('ec:1'), el('ev:1')], [el('eatery:9')],
  ]

  test('android: the six groups come back untouched, one slot each', () => {
    const slots = markerSlots('android', groups, ['eatery:9', 'ev:1'])
    expect(slots).toBe(groups)
    expect(slots.map((s, i) => s === groups[i])).toEqual([true, true, true, true, true, true])
  })

  test('android: a MapView built from the slots renders main\'s child order', () => {
    const slots = markerSlots('android', groups, ['eatery:9'])
    const collect = n => (Array.isArray(n) ? n.flatMap(collect) : n ? [n.key] : [])
    expect(collect([slots[0], slots[1], slots[2], slots[3], slots[4], slots[5]]))
      .toEqual(['h:1', 'g:1', 'p1', 'c:1', 'ec:1', 'ev:1', 'eatery:9'])
  })

  test('ios: one ordered list in slot 0, the rest empty, new keys last', () => {
    const slots = markerSlots('ios', groups, ['eatery:9', 'p1'])
    expect(keys(slots[0])).toEqual(['eatery:9', 'p1', 'h:1', 'g:1', 'c:1', 'ec:1', 'ev:1'])
    expect(slots.slice(1)).toEqual([null, null, null, null, null])
  })
})
