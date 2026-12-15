// Canlı Skor's notification question (Berke, 2026-12-15, option A): a yes turns on match notifications only, never the duty alert,
// the Friday note or any other push. Pure steps, no React Native imports; App.js passes the native pieces in.
import { KEY_DUTY_OFFER, OFFER_LATER } from './onboardingState'

// Once the phone allows notifications, the next launch registers it for every ADA push unless the stored duty answer is "later"
// (launchMayRegisterPush). So "later" is stored first and the old answer is put back on a no. "later" also keeps the ways in: the
// inbox's "Bildirimleri aç" row and the one-time duty offer. `offer` is App's live copy; resolves to the undo.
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

// true = this question turned match notifications on. Already allowed: nothing to ask or change. Held BEFORE asking, so the app being
// closed on the phone's dialog ends match-only; an answer that cannot be stored is not asked for.
let asking = false   // a second ask while one is open would take the held "later" for the old answer
export async function askMatchPushOnly(deps) {
  if (asking) return false
  asking = true
  try { return await ask(deps) } finally { asking = false }
}

async function ask({ getStatus, hold, request, register }) {
  try { if ((await getStatus()) === 'granted') return false } catch { return false }
  let undo
  try { undo = await hold() } catch { return false }
  let granted = false
  try { granted = (await request()).status === 'granted' } catch {}
  if (!granted) { try { await undo() } catch {}; return false }
  try { await register() } catch {}
  return true
}
