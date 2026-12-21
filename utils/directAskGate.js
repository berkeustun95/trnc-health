// When Screen 2 may open the phone's question: 500 ms after the screen is up (and uncovered by the boot splash), only while
// the app is in front and no location request is running. Backgrounded -> the wait is dropped and restarts on return; a running
// location flow -> the caller pokes again when it ends. Fires once. Timers are injected so jest needs no fake clock.
export function createAskGate({ isActive, isLocating, isCovered = () => false, fire, delayMs = 500, setTimer = setTimeout, clearTimer = clearTimeout }) {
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
      if (done || isCovered() || !isActive() || isLocating()) return
      done = true
      fire()
    }, delayMs)
  }
  function stop() { done = true; cancel() }
  return { poke, cancel, stop }
}

// The question is open but its answer never came back (the activity was recreated and the callback lost). While Android's
// dialog is up the app is not 'active', so the 3 s only start when the app comes back to 'active' after having been non-active
// since start(). start() itself arms nothing: on a slow phone the dialog can take seconds to appear, and if some phone kept
// the app 'active' under the dialog, a timer armed at start() would settle the question while the user is still reading it.
// Going away again cancels the timer; coming back restarts it. stop() ends it for good.
export function createStuckWatch({ onStuck, delayMs = 3000, setTimer = setTimeout, clearTimer = clearTimeout }) {
  let timer = null
  let open = false
  let wasAway = false
  function cancel() {
    if (timer != null) { clearTimer(timer); timer = null }
  }
  function setActive(active) {
    cancel()
    if (!open) return
    if (!active) { wasAway = true; return }
    if (!wasAway) return
    timer = setTimer(() => { timer = null; if (open) onStuck() }, delayMs)
  }
  function start() { open = true; wasAway = false; cancel() }
  function stop() { open = false; wasAway = false; cancel() }
  return { start, setActive, stop }
}
