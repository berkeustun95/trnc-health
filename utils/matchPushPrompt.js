// Canlı Skor's notification question (Berke, 2026-12-15, option A): a yes turns on match notifications only, never the duty alert,
// the Friday note or any other push. Pure steps, no React Native imports; App.js passes the native pieces in.
import { KEY_DUTY_OFFER, OFFER_LATER } from './onboardingState'
import { withTimeout } from './withTimeout'

// Once the phone allows notifications, the next launch registers it for every ADA push unless the stored duty answer is "later"
// (launchMayRegisterPush). So "later" is stored first and the old answer is put back on a no. "later" also keeps the ways in: the
// inbox's "Bildirimleri aç" row and the one-time duty offer, except on a phone whose own question on Screen 2 was refused or
// closed (decideReoffer checks that first, so the offer then follows that marker instead). `offer` is App's live copy;
// resolves to the undo.
export function offerHold(storage, offer) {
  return async () => {
    const before = offer.get()
    await storage.setItem(KEY_DUTY_OFFER, OFFER_LATER)
    offer.set(OFFER_LATER)
    return async () => {
      offer.set(before)
      if (before == null) await storage.removeItem(KEY_DUTY_OFFER)
      else await storage.setItem(KEY_DUTY_OFFER, before)
    }
  }
}

// true = this question turned match notifications on; false = already allowed, or a no; null = could not be prepared, so not asked.
// Both safety steps run BEFORE the phone asks, so the app being closed on its dialog, or going offline after the yes, stays match-only:
// "later" is stored (hold), and an address left on the profile from before notifications were switched off comes off it (clearOld).
// That costs a "no" nothing: the phone receives nothing while notifications are off, and a launch registers it again once they are on.
let asking = false   // a second ask while one is open would take the held "later" for the old answer
export async function askMatchPushOnly(deps) {
  if (asking) return false
  asking = true
  try { return await ask(deps) } finally { asking = false }
}

async function ask({ getStatus, hold, clearOld, request, register, waitMs = 15000 }) {
  try { if ((await getStatus()) === 'granted') return false } catch { return null }
  let undo
  try { undo = await hold() } catch { return null }
  let ready = false
  try { ready = (await clearOld()) === true } catch {}
  let granted = false
  if (ready) { try { granted = (await request()).status === 'granted' } catch {} }
  if (!granted) { try { await undo() } catch {}; return ready ? false : null }
  try { await withTimeout(() => register(), waitMs) } catch {}   // a slow save finishes on its own, and the screen checks again
  return true
}

// Takes this phone's address off the profile; another phone's stays. The remembered address answers it without a call. Phones that
// registered before addresses were remembered, and reinstalls, have none, so the real one is fetched and compared. Anything unknown
// = false = not asked. One limit covers every step: a hung request never settles on Android, and the question would stay open.
export async function clearOldAddress({ readProfile, remembered, real, clear, waitMs = 8000 }) {
  try {
    return await withTimeout(async signal => {
      const onProfile = await readProfile()
      if (!onProfile) return true
      if (onProfile !== await remembered()) {
        const mine = await real()
        if (!mine) return false
        if (mine !== onProfile) return true
      }
      if (signal.aborted) return false
      return (await clear(onProfile)) === true
    }, waitMs)
  } catch { return false }
}
