// The History question after a check-in, as one state machine. Every reply is checked against `token`: asking,
// closing, leaving and unmounting move it on. `ref` holds the state so that a second tap reads the first one's
// result before React has drawn it.
import { useEffect, useRef, useState } from 'react'
import { AccessibilityInfo, AppState, Dimensions, Keyboard, Platform } from 'react-native'
import { useSafeAreaInsets } from 'react-native-safe-area-context'
import { supabase } from '../../../lib/supabase'
import { CHECKIN_QUESTIONS, CHECKIN_DRAW } from '../../../constants/redesign'
import { questionState, startQuestion, answerQuestion, closeQuestion, QUESTION_WAIT_MS } from '../../../utils/checkinQuestions'
import { loadDrawStatus } from '../../../utils/checkinDraw'
import { withTimeout } from '../../../utils/withTimeout'
import { getAppWindow, subscribeAppWindow, windowKind, becameSmallWindow } from '../../../utils/appWindow'
import useLeftApp from '../../../utils/useLeftApp'
import useKeepAwake from '../../../utils/useKeepAwake'

// A window passes through odd sizes while it folds or animates.
export const SMALL_WINDOW_SETTLE_MS = 400
export const TIMEUP_FIRST_MS = 3500
export const TIMEUP_AGAIN_MS = 1000
const TIMEUP_TRIES = 3
const TIMEUP_MAX_TRIES = 60   // ends the loop even if the phone's clock is set back meanwhile
// The server counts from when it handles the start, the card only hears of it later: this much past the send, no more.
const START_TRAVEL_MS = 1500
const SERVER_OVER_MS = 3500

const HIDDEN = {
  open: false, phase: 'hidden', checkinId: null, attempt: null, choice: null, result: null, late: false, story: null,
  tickets: 0, errorKey: null, needsFullScreen: false, confirm: false, pill: false, deadline: 0, total: 20, left: 0,
}
const GONE = ['PART_OFF', 'NO_QUESTION', 'TOO_LATE', 'CHECKIN_NOT_FOUND', 'BAD_SHAPE', 'MISSING']

export const isRunning = phase => phase === 'starting' || phase === 'live'

const wait = ms => new Promise(done => setTimeout(done, ms))

// A close that did not get through is tried once more when the app is next in front.
async function closeAttempt(id) {
  let cameBack = false, owed = false
  const sub = AppState.addEventListener('change', state => {
    if (state !== 'active') return
    cameBack = true
    if (owed) again()
  })
  function again() { sub?.remove(); closeQuestion(supabase, id) }
  const res = await closeQuestion(supabase, id)
  if (res.ok) sub?.remove()
  else if (cameBack) again()
  else owed = true
}

export default function useCheckinQuestion({ session, lang, blocked = false }) {
  const uid = session?.user?.id ?? null
  const [view, setView] = useState(HIDDEN)
  const ref = useRef(HIDDEN)
  const token = useRef(0)
  const alive = useRef(true)
  const now = useRef({})
  const insets = useSafeAreaInsets()
  now.current = { uid, lang, blocked, insets }
  const closing = useRef(false)
  const request = useRef({ id: null, moreTime: false })
  const startWin = useRef(null)
  const reader = useRef(false)
  const [readerOn, setReaderOn] = useState(false)

  const set = patch => {
    ref.current = { ...ref.current, ...patch }
    if (alive.current) setView(ref.current)
  }
  const current = mine => alive.current && mine === token.current
  const showing = (...phases) => ref.current.open && phases.includes(ref.current.phase)

  // Moved on: close what is running. A start reply still on its way sees the old token and closes its own attempt.
  function cancel() {
    const was = ref.current
    token.current += 1
    if (!was.open) return
    set({ open: false, confirm: false, needsFullScreen: false })
    if (was.phase === 'live') closeAttempt(was.attempt.attempt_id)
  }

  // The sheet began to slide away; Start is still on it for a moment and must not spend the try.
  function sheetClosing() {
    if (ref.current.open) closing.current = true
    else token.current += 1
  }

  function reset() {
    cancel()
    set(HIDDEN)
  }

  async function ask(checkinId) {
    if (!CHECKIN_QUESTIONS || !checkinId || !alive.current) return
    cancel()
    closing.current = false
    const mine = token.current
    const asker = now.current.uid
    const res = await questionState(supabase, checkinId)
    if (!current(mine) || now.current.uid !== asker || now.current.blocked || AppState.currentState !== 'active') return
    if (res.state !== 'ready' && res.state !== 'tried') return
    set({ ...HIDDEN, open: true, phase: res.state === 'ready' ? 'offer' : 'tried', checkinId })
    if (res.state === 'ready') loadPill(mine)
  }

  async function loadPill(mine) {
    if (!CHECKIN_DRAW) return
    const res = await withTimeout(() => loadDrawStatus(supabase, now.current.lang), QUESTION_WAIT_MS).catch(() => null)
    // Never once the clock runs: it would move the options under a finger.
    if (current(mine) && showing('offer', 'starting') && ['ok_self', 'ok_guardian'].includes(res?.status?.eligibility)) set({ pill: true })
  }

  const readWindow = () => ({
    win: getAppWindow(), insets: now.current.insets, screen: Dimensions.get('screen'), os: Platform.OS,
    keyboard: Keyboard.isVisible?.() === true,
  })

  // Also the gate for a retried start: a question must not be started into a small window.
  function mayStart() {
    const reading = readWindow()
    const kind = windowKind(reading)
    if (kind) set({ needsFullScreen: true })
    else startWin.current = { win: reading.win, kind }
    return !kind
  }

  function start() {
    if (closing.current || !showing('offer') || !mayStart()) return
    // Required here: the module pulls AsyncStorage, which every check-in screen would otherwise load with it.
    const { newId } = require('../../../utils/logContactEvent')
    request.current = { id: newId(), moreTime: reader.current }
    set({ phase: 'starting', needsFullScreen: false })
    runStart()
  }

  function retryStart() {
    if (closing.current || !showing('startFailed') || !mayStart()) return
    set({ phase: 'starting', needsFullScreen: false, errorKey: null })
    runStart()
  }

  async function runStart() {
    const mine = token.current
    const { id, moreTime } = request.current
    const sentAt = Date.now()
    const res = await startQuestion(supabase, { checkinId: ref.current.checkinId, requestId: id, lang: now.current.lang, moreTime })
    if (!current(mine)) {
      if (res.ok) closeAttempt(res.attempt.attempt_id)
      return
    }
    if (res.ok) {
      const { seconds } = res.attempt
      const replyAt = Date.now()
      const deadline = Math.min(replyAt + seconds * 1000, sentAt + seconds * 1000 + START_TRAVEL_MS)
      const left = Math.max(0, Math.ceil((deadline - replyAt) / 1000))
      request.current.serverOver = replyAt + seconds * 1000 + SERVER_OVER_MS
      set({ attempt: res.attempt, deadline, left, total: Math.max(seconds, moreTime ? 40 : 20) })
      if (left === 0) timeUp()
      else set({ phase: 'live' })
      return
    }
    const lost = res.code === 'NETWORK' || res.code === 'TIMEOUT'
    if (lost || res.code === 'UNKNOWN' || res.code === 'UNREADABLE') {
      set({ phase: 'startFailed', confirm: false, errorKey: lost ? 'checkinQNoSignal' : 'drawErrGeneric' })
      return
    }
    const phase = res.code === 'ALREADY_ASKED' ? 'tried' : GONE.includes(res.code) ? 'gone'
      : res.code === 'BANNED' ? 'banned' : 'signedOut'
    set({ phase, confirm: false })
  }

  function settle(res, chose) {
    if (res.result === 'left') { set({ phase: 'gone' }); return }
    set({ phase: 'result', result: res.result, late: chose && res.result === 'timeout', story: res.story, tickets: res.tickets ?? 0 })
  }

  function answer(choice) {
    if (!showing('live') || ref.current.confirm) return
    set({ phase: 'sending', choice })
    send()
  }

  function retrySend() {
    if (!showing('sendFailed')) return
    set({ phase: 'sending' })
    send()
  }

  async function send() {
    const mine = token.current
    const { attempt, choice } = ref.current
    const go = () => answerQuestion(supabase, attempt.attempt_id, choice, now.current.lang)
    let res = await go()
    // One silent retry. The first result wins on the server, so a repeat is safe.
    if (current(mine) && !res.ok && res.code !== 'ATTEMPT_NOT_FOUND' && res.code !== 'AUTH_REQUIRED') res = await go()
    if (!current(mine)) return
    if (res.ok) settle(res, true)
    else if (res.code === 'ATTEMPT_NOT_FOUND') set({ phase: 'gone' })
    else if (res.code === 'AUTH_REQUIRED') set({ phase: 'signedOut' })
    else set({ phase: 'sendFailed' })
  }

  // The server takes "no answer" only after its 3 s of grace, so the first ask waits for them.
  async function timeUp() {
    const mine = token.current
    const { attempt } = ref.current
    const { serverOver } = request.current
    set({ phase: 'timeUp', confirm: false, left: 0 })
    await wait(TIMEUP_FIRST_MS)
    for (let tries = 1; tries <= TIMEUP_MAX_TRIES; tries++) {
      if (!current(mine)) return
      const sentAt = Date.now()
      const res = await answerQuestion(supabase, attempt.attempt_id, null, now.current.lang)
      if (!current(mine)) return
      if (res.ok) { settle(res, false); return }
      if (res.code === 'ATTEMPT_NOT_FOUND') { set({ phase: 'gone' }); return }
      if (tries >= TIMEUP_TRIES && sentAt >= serverOver) break
      await wait(TIMEUP_AGAIN_MS)
    }
    if (current(mine)) set({ phase: 'result', result: 'timeout', late: false, story: null })
  }

  function leave() {
    if (!showing('starting', 'live')) return
    const { phase, attempt } = ref.current
    token.current += 1
    set({ phase: 'left', confirm: false })
    if (phase === 'live') closeAttempt(attempt.attempt_id)
  }

  function askClose() {
    if (showing('starting', 'live')) set({ confirm: true })
  }

  function keepGoing() {
    if (ref.current.confirm) set({ confirm: false })
  }

  function confirmClose() {
    if (!showing('starting', 'live') || !ref.current.confirm) return
    const { phase, attempt } = ref.current
    token.current += 1
    set({ phase: 'closed', confirm: false })
    if (phase === 'live') closeAttempt(attempt.attempt_id)
  }

  // Android back. true = handled here, the sheet stays.
  function back() {
    if (!showing('starting', 'live')) return false
    if (ref.current.confirm) keepGoing()
    else askClose()
    return true
  }

  function recheckFullScreen() {
    if (ref.current.needsFullScreen && !windowKind(readWindow())) set({ needsFullScreen: false })
  }

  useEffect(() => {
    alive.current = true
    return () => { alive.current = false; cancel() }
  }, [])

  const owner = useRef(uid)
  useEffect(() => {
    if (owner.current === uid) return
    owner.current = uid
    reset()
  }, [uid])

  useEffect(() => {
    if (!CHECKIN_QUESTIONS) return
    let live = true
    const note = on => { reader.current = on === true; if (live) setReaderOn(on === true) }
    Promise.resolve(AccessibilityInfo.isScreenReaderEnabled?.()).then(note).catch(() => {})
    const sub = AccessibilityInfo.addEventListener('screenReaderChanged', note)
    return () => { live = false; sub?.remove() }
  }, [])

  const running = view.open && isRunning(view.phase)
  useLeftApp(running, leave)
  // The phone's own screen timer would otherwise close the question: a dark screen counts as leaving.
  useKeepAwake(running, 'checkin-question')

  // A split or floating window during a question is the same as leaving the app.
  useEffect(() => {
    if (!running) return
    let timer = null
    const small = () => becameSmallWindow(startWin.current, readWindow())
    const check = () => {
      if (!small()) { clearTimeout(timer); timer = null; return }
      timer ??= setTimeout(() => { timer = null; if (small()) leave() }, SMALL_WINDOW_SETTLE_MS)
    }
    check()
    const unsubscribe = subscribeAppWindow(check)
    const screenSub = Dimensions.addEventListener('change', check)
    return () => { unsubscribe(); screenSub?.remove(); clearTimeout(timer) }
  }, [running, insets.top, insets.bottom])

  // The number is read from the deadline; the timeouts only say when to look again.
  const ticking = view.open && view.phase === 'live'
  useEffect(() => {
    if (!ticking) return
    let timer
    const look = () => {
      if (!showing('live')) return
      const ms = ref.current.deadline - Date.now()
      if (ms <= 0) { timeUp(); return }
      const left = Math.ceil(ms / 1000)
      if (left !== ref.current.left) set({ left })
      timer = setTimeout(look, ms - (left - 1) * 1000)
    }
    look()
    return () => clearTimeout(timer)
  }, [ticking])

  return {
    ...view, reader: readerOn,
    ask, cancel, reset, sheetClosing, start, retryStart, answer, retrySend, askClose, keepGoing, confirmClose, back, recheckFullScreen,
  }
}
