import { useEffect, useState } from 'react'
import { Alert, AppState } from 'react-native'
import { supabase } from '../lib/supabase'
import { t } from '../constants/i18n'
import { openPartnerPage } from './eaterySite'
import { WHEEL_KEY, wheelVisible, shouldAskOptIn } from './partnerPromo'

// Every read answers null on any error (the DB objects may not exist yet): callers then draw nothing.
async function rpc(name, args) {
  try {
    const { data, error } = await supabase.rpc(name, args)
    return error ? null : data ?? null
  } catch {
    return null
  }
}

export const fetchPartnerOffers = () => rpc('my_partner_offers')

export async function setPartnerOffers(on) {
  const { error } = await supabase.rpc('set_partner_offers', { p_on: on })
  if (error) throw error
}

export function recordWheelTap(surface) {
  rpc('record_partner_promo_tap', { p_key: WHEEL_KEY, p_surface: surface })
}

export async function fetchWheelPromo() {
  const promo = await rpc('partner_promo_for_me', { p_key: WHEEL_KEY })
  return wheelVisible(promo) ? promo : null
}

// Last answer per account, so a remounting Home draws the card in place instead of shifting the page. Refetched every mount.
const seen = new Map()

// userId null (guest, signed out) asks nothing.
export function useWheelPromo(userId, enabled = true) {
  const key = enabled && userId ? userId : null
  const [state, setState] = useState(() => ({ key, promo: seen.get(key) ?? null }))
  useEffect(() => {
    if (!key) return
    let alive = true
    fetchWheelPromo().then(promo => {
      seen.set(key, promo)
      if (alive) setState({ key, promo })
    })
    return () => { alive = false }
  }, [key])
  if (!key) return null
  return state.key === key ? state.promo : seen.get(key) ?? null
}

// ─── Ask once ───
// The server stamp is the only lasting memory (Android Auto Backup restores AsyncStorage). This set only stops a second
// prompt in the same run while the first answer is still on its way.
const asked = new Set()

async function askOptInOnce(userId, lang) {
  const offers = await fetchPartnerOffers()
  if (!shouldAskOptIn(offers) || asked.has(userId)) return
  asked.add(userId)
  const decline = () => { rpc('mark_partner_offers_asked') }
  Alert.alert(t('partnerOffersAsk', lang), t('partnerOffersHint', lang), [
    { text: t('accomNo', lang), style: 'cancel', onPress: decline },
    { text: t('accomYes', lang), onPress: () => { setPartnerOffers(true).catch(() => { asked.delete(userId) }) } },
  ], { cancelable: true, onDismiss: decline })
}

// Android's Custom Tab call returns while the tab is still up.
const untilActive = () => new Promise(resolve => {
  if (AppState.currentState === 'active') { resolve(); return }
  const sub = AppState.addEventListener('change', s => { if (s === 'active') { sub.remove(); resolve() } })
})

let opening = false
export async function openWheel({ url, surface, userId, lang, toolbarColor }) {
  if (opening) return
  opening = true
  try {
    recordWheelTap(surface)
    if (!(await openPartnerPage(url, toolbarColor))) return
    await untilActive()
    // iOS drops an alert raised while the browser sheet is still sliding away.
    await new Promise(resolve => setTimeout(resolve, 500))
    await askOptInOnce(userId, lang)
  } finally {
    opening = false
  }
}
