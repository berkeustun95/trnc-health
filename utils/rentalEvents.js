import * as Updates from 'expo-updates'
import { logContactEvent } from './logContactEvent'
import { isTestDevice } from './onboardingEvents'

// Anonymous counts for the rental section: a firm page opened, a call tap, a WhatsApp request. One row per tap in
// contact_events (module 'cars'), no user or device id (logContactEvent RULE TWO). Only production store installs count:
// Preview, dev bundles, Expo Go, a phone marked ada://test-device and a demo firm never send (the database refuses
// demo, non-live and Preview rows too, 20261255). Fails closed: anything unknown is no row.
// Like logContactEvent it is never awaited and never throws: counting must not delay WhatsApp or the dialer.
export const SENDS_RENTAL_EVENTS = Updates.channel === 'production' && !__DEV__
export const RENTAL_ACTIONS = ['page_view', 'call', 'request_whatsapp']

export function logRentalEvent(firm, action, vehicleId = null) {
  try {
    if (!SENDS_RENTAL_EVENTS || !firm?.id || firm.is_demo !== false || !RENTAL_ACTIONS.includes(action)) return
    isTestDevice().then(blocked => {
      if (!blocked) logContactEvent('cars', firm.id, action, null, null, null, vehicleId || null)
    }).catch(() => {})
  } catch { /* a dropped count is nothing; a thrown error would stop the call */ }
}
