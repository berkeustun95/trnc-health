// ADA Preview only: the Events 2C hide screens with sample data (Berke, 20 Dec 2026), because Preview runs against the production
// database where 20261310 is not applied and EVENTS_GISE_HIDE_LIVE is false. In memory only: never written to or read from the
// database, gone when the app is closed (module state, no AsyncStorage). The store app "ADA" never gets it: SAMPLE_GISE_ENABLED is
// IS_PREVIEW_BUILD, false there, and every entry point checks it. Turning it on shows one hidden plan and one cancelled plan in
// Planlarım, one auto hide in the admin Gizlenen tab, and fires ONE local notification (no push token, nothing sent by a server).
import { useSyncExternalStore } from 'react'
import { IS_PREVIEW_BUILD } from '../constants/redesign'

export const SAMPLE_GISE_ENABLED = IS_PREVIEW_BUILD
export const SAMPLE_HIDDEN_ID = 'sample-gise-hidden'
export const SAMPLE_CANCELLED_ID = 'sample-gise-cancelled'
export const SAMPLE_HIDDEN_TITLE = 'ÖRNEK: Gişe\'den kalkan etkinlik – test'
export const SAMPLE_CANCELLED_TITLE = 'ÖRNEK: iptal edilen etkinlik – test'
// The approved plan_check push text (TR), with {e} = the sample title.
export const SAMPLE_PUSH_TITLE = 'Planındaki etkinliği kontrol et'
export const samplePushBody = (title = SAMPLE_HIDDEN_TITLE) => `${title} artık Gişe Kıbrıs'ta görünmüyor. Gitmeden önce kontrol et.`

let on = false
const subs = new Set()
const emit = () => subs.forEach(f => f())

// expo-notifications is a native module: required inside the function. A local notification only, shown at once.
export async function fireSamplePlanCheck() {
  if (!SAMPLE_GISE_ENABLED) return false
  try {
    const N = require('expo-notifications')
    let { status } = await N.getPermissionsAsync()
    if (status !== 'granted') ({ status } = await N.requestPermissionsAsync())
    if (status !== 'granted') return false
    await N.scheduleNotificationAsync({ content: { title: SAMPLE_PUSH_TITLE, body: samplePushBody(), data: { sample: true } }, trigger: null })
    return true
  } catch { return false }
}

export function setSampleGiseHide(next) {
  if (!SAMPLE_GISE_ENABLED) return
  const was = on
  on = next === true
  emit()
  if (on && !was) fireSamplePlanCheck()
}
export const sampleGiseHideOn = () => SAMPLE_GISE_ENABLED && on
const subscribe = f => { subs.add(f); return () => subs.delete(f) }
export const useSampleGiseHide = () => useSyncExternalStore(subscribe, sampleGiseHideOn)

const DAY = 24 * 3600 * 1000
const planBase = { image: null, end_date: null, latitude: null, longitude: null, source: 'gisekibris', ticket_url: null, sample: true }
// my_event_plans_v2 rows (the 11 columns of v1 + source, hidden, cancelled, ticket_url).
export function samplePlans(now = Date.now()) {
  return [
    { ...planBase, event_id: SAMPLE_HIDDEN_ID, title: SAMPLE_HIDDEN_TITLE, start_date: new Date(now + 3 * DAY).toISOString(), location: 'Örnek mekân (test), Lefkoşa',
      ended: false, off_sale: false, going_since: new Date(now - DAY).toISOString(), hidden: true, cancelled: false },
    { ...planBase, event_id: SAMPLE_CANCELLED_ID, title: SAMPLE_CANCELLED_TITLE, start_date: new Date(now + 5 * DAY).toISOString(), location: 'Örnek mekân (test), Girne',
      ended: true, off_sale: true, going_since: new Date(now - DAY).toISOString(), hidden: true, cancelled: true },
  ]
}
export const withSamplePlans = (rows, flag, now) => (SAMPLE_GISE_ENABLED && flag ? [...samplePlans(now), ...rows] : rows)

// The admin Gizlenen row: an automatic hide ("Gişe page gone", by auto), the shape admin_gise_hidden_events returns.
export function sampleHiddenRow(now = Date.now()) {
  return {
    id: SAMPLE_HIDDEN_ID, sample: true, title: SAMPLE_HIDDEN_TITLE, organizer_name: 'Örnek (test)', start_date: new Date(now + 3 * DAY).toISOString(),
    end_date: null, location: 'Örnek mekân (test), Lefkoşa', images: [], category: 'music', source: 'gisekibris', status: 'approved',
    created_at: new Date(now - 10 * DAY).toISOString(), hide_reason: `ADA-GIZLE|sayfa_yok|${new Date(now - 3600 * 1000).toISOString()}|auto`,
    hidden_at: new Date(now - 3600 * 1000).toISOString(), storage: 'hidden',
  }
}
