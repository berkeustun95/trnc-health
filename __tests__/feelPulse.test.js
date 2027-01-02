// Feel pass slice C: a bounce on follow / pin / send, a crossfade on bell, star, mic and pin badge; both off with reduce motion.
import React from 'react'
import renderer, { act } from 'react-test-renderer'
import { Animated, Text } from 'react-native'
import fs from 'fs'
import path from 'path'

jest.mock('@expo/vector-icons', () => ({ Ionicons: ({ name }) => require('react').createElement('Icon', { name }) }))
jest.mock('../utils/useReduceMotion', () => jest.fn(() => false))
const useReduceMotion = require('../utils/useReduceMotion')
const Pulse = require('../components/ui/Pulse').default
const IconSwap = require('../components/ui/IconSwap').default

beforeEach(() => { useReduceMotion.mockReturnValue(false); jest.spyOn(Animated, 'timing') })
afterEach(() => jest.restoreAllMocks())

const bounce = (trigger) => <Pulse trigger={trigger}><Text>x</Text></Pulse>

test('a bounce only when the trigger turns to a new truthy value', () => {
  let tree
  act(() => { tree = renderer.create(bounce(false)) })
  expect(Animated.timing).not.toHaveBeenCalled()          // first render: never
  act(() => { tree.update(bounce(true)) })
  expect(Animated.timing).toHaveBeenCalledTimes(1)        // follow
  act(() => { tree.update(bounce(false)) })
  expect(Animated.timing).toHaveBeenCalledTimes(1)        // unfollow: no bounce
  act(() => { tree.update(bounce(1)) }); act(() => { tree.update(bounce(2)) })
  expect(Animated.timing).toHaveBeenCalledTimes(3)        // each send / pin counts
  act(() => { tree.unmount() })
})

test('ref.bounce() starts at once, and not with reduce motion on', () => {
  const ref = React.createRef()
  act(() => { renderer.create(<Pulse ref={ref}><Text>x</Text></Pulse>) })
  act(() => { ref.current.bounce() })
  expect(Animated.timing).toHaveBeenCalledTimes(1)
  useReduceMotion.mockReturnValue(true)
  const r2 = React.createRef()
  act(() => { renderer.create(<Pulse ref={r2}><Text>x</Text></Pulse>) })
  act(() => { r2.current.bounce() })
  expect(Animated.timing).toHaveBeenCalledTimes(1)
})

test('no bounce with reduce motion on', () => {
  useReduceMotion.mockReturnValue(true)
  let tree
  act(() => { tree = renderer.create(bounce(0)) })
  act(() => { tree.update(bounce(1)) })
  expect(Animated.timing).not.toHaveBeenCalled()
})

const icons = tree => tree.root.findAll(n => n.type === 'Icon').map(n => n.props.name)

test('icon change crossfades: old and new are both drawn, then only the new', () => {
  let tree
  act(() => { tree = renderer.create(<IconSwap name="star-outline" size={22} color="#000" />) })
  expect(icons(tree)).toEqual(['star-outline'])
  act(() => { tree.update(<IconSwap name="star" size={22} color="#000" />) })
  expect(icons(tree)).toEqual(['star-outline', 'star'])
  act(() => { tree.unmount() })
})

test('still: a change the user did not tap (data loading in) does not animate', () => {
  let tree
  act(() => { tree = renderer.create(<IconSwap still name="star-outline" size={22} color="#000" />) })
  act(() => { tree.update(<IconSwap still name="star" size={22} color="#000" />) })
  expect(icons(tree)).toEqual(['star'])
})

test('with reduce motion on the icon just changes', () => {
  useReduceMotion.mockReturnValue(true)
  let tree
  act(() => { tree = renderer.create(<IconSwap name="mic-outline" size={20} color="#000" />) })
  act(() => { tree.update(<IconSwap name="stop-circle" size={20} color="#000" />) })
  expect(icons(tree)).toEqual(['stop-circle'])
})

test('only the agreed spots use it; shared buttons that provider and partner screens use stay unchanged', () => {
  const read = f => fs.readFileSync(path.join(__dirname, '..', f), 'utf8')
  for (const f of ['components/ui/IconButton.js', 'components/ui/Button.js', 'components/ui/ContactBar.js', 'components/events/GoingToggle.js']) {
    if (!fs.existsSync(path.join(__dirname, '..', f))) continue
    expect([f, /Pulse|IconSwap/.test(read(f))]).toEqual([f, false])
  }
  const live = read('screens/LiveScoresScreen.js')
  // Follows also load in on open and on return to the app: only the control the user tapped animates (QA, 22 Dec).
  expect(live).toMatch(/<IconSwap still=\{!fx\} name=\{filled \? 'notifications'/)
  expect(live).toMatch(/<Pulse trigger=\{on && fx \? fx : 0\}>\s*<IconSwap still=\{!fx\} name=\{on \? 'star'/)
  expect(live.match(/<Pulse trigger=\{on && fx \? fx : 0\}>/g)).toHaveLength(2)   // standings star + fixture logo
  expect(live).not.toMatch(/<Pulse trigger=\{on\}>/)
  expect(read('components/OliMic.js')).toMatch(/<IconSwap name=\{listening \? 'stop-circle'/)
  expect(read('components/OliChatSheet.js')).toMatch(/sendPulse\.current\?\.bounce\(\); haptic\(\); send\(input\)/)
  const fav = read('components/home/FavouritesEditSheet.js')
  expect(fav).toMatch(/<Pulse trigger=\{bump\}/)
  expect(fav).toMatch(/<Swap swapKey=\{isPinned\(mod\.id\)\}/)
  expect(fav).toMatch(/const isPinned = id => draft\.includes\(id\) \|\|/)
})
