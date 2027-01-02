// Back for a sheet that sits straight on a screen (A1's Remove sheet, the Events tab's Remove / Delete sheets): Android back reaches the sheet's own
// onRequestClose, but the iOS edge swipe goes only through addBackListener, and without a listener it would close the screen underneath. While a
// decision runs (`locked`) back does nothing.
import { useEffect, useRef } from 'react'
import { addBackListener } from '../../utils/backHandler'

export default function useOrganiserSheetBack(active, locked, close) {
  const live = useRef({})
  live.current = { locked, close }
  useEffect(() => {
    if (!active) return
    const sub = addBackListener(() => {
      if (live.current.locked) return true
      live.current.close()
      return true
    })
    return () => sub.remove()
  }, [active])
}
