// One server read for a draw view: on mount, on foreground, and on a light poll while asked. Only the newest
// answer lands, and a failed re-read keeps what is already shown.
import { useState, useEffect, useRef, useCallback } from 'react'
import { AppState } from 'react-native'

export function useServerRead(read, key, pollWhile) {
  const [result, setResult] = useState(null)   // { key, ...the loader's answer }
  const request = useRef(0)
  const latest = useRef({})
  latest.current = { read, key }

  const reload = useCallback(async () => {
    const id = ++request.current
    const asked = latest.current
    const res = await asked.read()
    if (id !== request.current || latest.current.key !== asked.key) return
    setResult(prev => (!res.ok && prev?.ok && prev.key === asked.key ? prev : { ...res, key: asked.key }))
    return res
  }, [])

  useEffect(() => {
    reload()
    const sub = AppState.addEventListener('change', state => { if (state === 'active') reload() })
    return () => { request.current += 1; sub?.remove() }
  }, [key, reload])

  const mine = result && result.key === key ? result : null
  const poll = !!mine && !!pollWhile?.(mine)
  useEffect(() => {
    if (!poll) return
    const id = setInterval(() => { if (!/inactive|background/.test(AppState.currentState ?? '')) reload() }, 30000)
    return () => clearInterval(id)
  }, [poll, reload])

  return [mine, reload]
}
