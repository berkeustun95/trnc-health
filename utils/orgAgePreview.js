// ADA Preview only: open the organiser age sheets E1 ('adult', under 18) and E2 ('nodob') from Hakkında, so they can be
// checked on a phone without changing any account (Berke, 19 Dec 2026: no account ticks a consent it never gave).
// In memory only. The store app "ADA" never gets it: AGE_PREVIEW_ENABLED is IS_PREVIEW_BUILD, false there.
import { IS_PREVIEW_BUILD } from '../constants/redesign'

export const AGE_PREVIEW_ENABLED = IS_PREVIEW_BUILD
const subs = new Set()

export function requestAgeSheet(kind) {
  if (!AGE_PREVIEW_ENABLED || (kind !== 'adult' && kind !== 'nodob')) return
  subs.forEach(f => f(kind))
}

export function onAgeSheetRequest(f) {
  if (!AGE_PREVIEW_ENABLED) return () => {}
  subs.add(f)
  return () => { subs.delete(f) }
}
