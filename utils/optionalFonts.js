import { useEffect, useState } from 'react'

// Fonts the app can do without (useFonts in App.js holds the ones it cannot). Each loads on its
// own; a failure or a slow load only loses that family. What is usable is FROZEN when all have
// answered or the time is up, so a late arrival never swaps the face under a screen being read.
const usable = new Set()
let frozen = false
let pending = null

function loadOnce(map, timeoutMs) {
  if (pending) return pending
  // Required here: every screen with a heading imports this file, only the app's boot loads fonts.
  const Font = require('expo-font')
  let timer
  const all = Promise.all(Object.entries(map).map(([family, source]) =>
    // then() first, so a synchronous throw from loadAsync is caught like a rejection.
    Promise.resolve()
      .then(() => Font.loadAsync({ [family]: source }))
      .then(() => { if (!frozen) usable.add(family) }, () => {})))
  const timeUp = new Promise(resolve => { timer = setTimeout(resolve, timeoutMs) })
  pending = Promise.race([all, timeUp]).then(() => { clearTimeout(timer); frozen = true })
  return pending
}

export function useOptionalFonts(map, timeoutMs = 2000) {
  const [settled, setSettled] = useState(() => frozen)
  useEffect(() => {
    if (settled) return
    let alive = true
    loadOnce(map, timeoutMs).then(() => { if (alive) setSettled(true) })
    return () => { alive = false }
  }, [])
  return settled
}

export const isOptionalFontUsable = family => frozen && usable.has(family)
