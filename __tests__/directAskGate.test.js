// utils/directAskGate.js: when Screen 2 may open the phone's question (500 ms, app in front, no location request).
const { createAskGate } = require('../utils/directAskGate')

function rig(over = {}) {
  const timers = []
  const state = { active: true, locating: false, fired: 0 }
  const gate = createAskGate({
    isActive: () => state.active,
    isLocating: () => state.locating,
    fire: () => { state.fired++ },
    setTimer: (fn, ms) => { const t = { fn, ms, live: true }; timers.push(t); return t },
    clearTimer: t => { t.live = false },
    ...over,
  })
  const run = () => { for (const t of timers.splice(0)) if (t.live) { t.live = false; t.fn() } }
  return { gate, state, timers, run }
}

test('fires once, 500 ms after the first poke', () => {
  const { gate, state, timers, run } = rig()
  gate.poke()
  expect(timers[0].ms).toBe(500)
  expect(state.fired).toBe(0)
  run()
  expect(state.fired).toBe(1)
  gate.poke(); run()
  expect(state.fired).toBe(1)
})

test('a poke restarts the wait: only the last timer counts', () => {
  const { gate, state, timers } = rig()
  gate.poke(); gate.poke()
  expect(timers.filter(t => t.live)).toHaveLength(1)
  expect(state.fired).toBe(0)
})

test('backgrounded when the wait ends: no question; back in front, a fresh 500 ms', () => {
  const { gate, state, run, timers } = rig()
  gate.poke()
  state.active = false
  run()
  expect(state.fired).toBe(0)
  state.active = true
  gate.poke()
  expect(timers.filter(t => t.live)).toHaveLength(1)
  run()
  expect(state.fired).toBe(1)
})

test('cancel (the app went to the background) drops the pending wait', () => {
  const { gate, state, timers, run } = rig()
  gate.poke()
  gate.cancel()
  expect(timers[0].live).toBe(false)
  run()
  expect(state.fired).toBe(0)
})

test('a running location flow holds the question until it ends and pokes again', () => {
  const { gate, state, run } = rig()
  gate.poke()
  state.locating = true
  run()
  expect(state.fired).toBe(0)
  state.locating = false
  gate.poke(); run()
  expect(state.fired).toBe(1)
})

test('stop (unmount, or the question already asked) never fires', () => {
  const { gate, state, run } = rig()
  gate.poke(); gate.stop(); run()
  gate.poke(); run()
  expect(state.fired).toBe(0)
})
