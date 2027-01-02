// utils/directAskGate.js: when Screen 2 may open the phone's question (500 ms, app in front, no location request).
const { createAskGate, createStuckWatch } = require('../utils/directAskGate')

function rig(over = {}) {
  const timers = []
  const state = { active: true, locating: false, covered: false, fired: 0 }
  const gate = createAskGate({
    isActive: () => state.active,
    isLocating: () => state.locating,
    isCovered: () => state.covered,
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

test('covered by the boot splash: no question; when it ends a poke starts a fresh 500 ms', () => {
  const { gate, state, timers, run } = rig()
  state.covered = true
  gate.poke(); run()
  expect(state.fired).toBe(0)
  state.covered = false
  gate.poke()
  expect(timers[0].ms).toBe(500)
  run()
  expect(state.fired).toBe(1)
})

describe('createStuckWatch (lost permission callback)', () => {
  function watch() {
    const timers = []
    const w = { stuck: 0 }
    w.watch = createStuckWatch({
      onStuck: () => { w.stuck++ },
      setTimer: (fn, ms) => { const t = { fn, ms, live: true }; timers.push(t); return t },
      clearTimer: t => { t.live = false },
    })
    w.run = () => { for (const t of timers.splice(0)) if (t.live) { t.live = false; t.fn() } }
    w.timers = timers
    return w
  }
  test('start alone arms nothing, even with the app in front', () => {
    const w = watch()
    w.watch.start()
    expect(w.timers.length).toBe(0)
    w.run()
    expect(w.stuck).toBe(0)
  })
  test("'active' without a prior non-active since start() never fires", () => {
    const w = watch()
    w.watch.start()
    w.watch.setActive(true)
    expect(w.timers.length).toBe(0)
    w.run()
    expect(w.stuck).toBe(0)
  })
  test('non-active, then active for 3 s: onStuck once', () => {
    const w = watch()
    w.watch.start()
    w.watch.setActive(false)
    w.watch.setActive(true)
    expect(w.timers[0].ms).toBe(3000)
    w.run()
    expect(w.stuck).toBe(1)
    w.run()
    expect(w.stuck).toBe(1)
  })
  test('going away again cancels the running timer; coming back restarts a fresh 3 s', () => {
    const w = watch()
    w.watch.start()
    w.watch.setActive(false)
    w.watch.setActive(true)
    w.watch.setActive(false)
    w.run()
    expect(w.stuck).toBe(0)
    w.watch.setActive(true)
    w.run()
    expect(w.stuck).toBe(1)
  })
  test('a new start() forgets an earlier away', () => {
    const w = watch()
    w.watch.start(); w.watch.setActive(false)
    w.watch.start(); w.watch.setActive(true)
    w.run()
    expect(w.stuck).toBe(0)
  })
  test('not started, or stopped (answered, unmounted): never fires', () => {
    const w = watch()
    w.watch.setActive(false); w.watch.setActive(true); w.run()
    expect(w.stuck).toBe(0)
    w.watch.start(); w.watch.setActive(false); w.watch.setActive(true); w.watch.stop(); w.run()
    w.watch.setActive(false); w.watch.setActive(true); w.run()
    expect(w.stuck).toBe(0)
  })
})
