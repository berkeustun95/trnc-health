// One admin decision at a time (slice 4). run(fn) takes an async function that answers { status, message, resume?, sticky? }:
// 'done' -> onDone(result); 'stuck' / 'unsure' -> the message stays with a real "Try again" (tryAgain runs the result's resume); any other status ->
// the message only. A second tap while one runs is ignored (a ref, so two taps in the same frame cannot both pass).
import { useState, useRef, useCallback, useEffect } from 'react'

const GENERIC = 'Something went wrong. Try again.'

export default function useOrganiserDecision(onDone) {
  const busyRef = useRef(false)
  const alive = useRef(true)
  const resumeRef = useRef(null)
  const doneRef = useRef(onDone)
  doneRef.current = onDone
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState(null)
  const [stuck, setStuck] = useState(false)
  useEffect(() => { alive.current = true; return () => { alive.current = false } }, [])

  const run = useCallback(async fn => {
    if (busyRef.current) return null
    busyRef.current = true
    setBusy(true); setError(null); setStuck(false)
    let r
    try { r = await fn() } catch { r = { status: 'error', message: GENERIC } }
    busyRef.current = false
    resumeRef.current = null
    if (r?.status === 'done') doneRef.current?.(r)
    if (!alive.current) return r
    setBusy(false)
    if (r?.status === 'done') return r
    const again = (r?.status === 'stuck' || r?.status === 'unsure') && typeof r.resume === 'function'
    resumeRef.current = again ? r.resume : null
    setError(r?.message ?? GENERIC)
    setStuck(again)
    return r
  }, [])

  const tryAgain = useCallback(() => (resumeRef.current ? run(resumeRef.current) : null), [run])
  const clear = useCallback(() => { resumeRef.current = null; setError(null); setStuck(false) }, [])
  return { busy, error, stuck, run, tryAgain, clear }
}
