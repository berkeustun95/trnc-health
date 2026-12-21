// When Screen 2 may open the phone's question: 500 ms after the screen is up, only while the app is in front and no
// location request is running. Backgrounded -> the wait is dropped and restarts on return; a running location flow ->
// the caller pokes again when it ends. Fires once. Timers are injected so jest needs no fake clock.
export function createAskGate({ isActive, isLocating, fire, delayMs = 500, setTimer = setTimeout, clearTimer = clearTimeout }) {
  let timer = null
  let done = false
  function cancel() {
    if (timer != null) { clearTimer(timer); timer = null }
  }
  function poke() {
    if (done) return
    cancel()
    timer = setTimer(() => {
      timer = null
      if (done || !isActive() || isLocating()) return
      done = true
      fire()
    }, delayMs)
  }
  function stop() { done = true; cancel() }
  return { poke, cancel, stop }
}
