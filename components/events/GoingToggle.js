// "Gidiyorum" on an event: toggle + the 3+ count line (event_going, 20261261). Module-level so the Keşfet map sheet can reuse it.
// RLS lets a person read only their own going rows; everyone else's only ever reach us as the 3+ count RPC.
import { useEffect, useRef, useState } from 'react'
import { View, Text, StyleSheet } from 'react-native'
import AsyncStorage from '@react-native-async-storage/async-storage'
import { supabase, isGuest } from '../../lib/supabase'
import { Button } from '../ui'
import { haptic } from '../ui/haptics'
import { colors, type } from '../../constants/theme'
import { t } from '../../constants/i18n'
import { PENDING_GOING_KEY, pendingGoingValue, parkedGoingSettled } from '../../utils/eventGoing'

// onRequireAccount: App's requireAccount (true = gated). onGoingAdded(startDate): App asks for push permission after a going was saved.
export default function GoingToggle({ eventId, startDate, lang, session, onRequireAccount, onGoingAdded, style }) {
  const uid = session?.user?.id
  const signedIn = !!uid && !isGuest(session)
  const [going, setGoing] = useState(false)
  const [count, setCount] = useState(null)
  const [countReady, setCountReady] = useState(false)
  const [goingReady, setGoingReady] = useState(false)
  const [error, setError] = useState(null)
  const busy = useRef(false)

  async function loadCount() {
    try {
      const { data, error: e } = await supabase.rpc('event_going_count', { p_event: eventId })
      if (!e) setCount(typeof data === 'number' ? data : null)
    } catch {}
    setCountReady(true)
  }

  useEffect(() => {
    let gone = false
    setGoing(false); setCount(null); setError(null); setCountReady(false); setGoingReady(false)
    ;(async () => {
      try {
        const { data, error: e } = await supabase.rpc('event_going_count', { p_event: eventId })
        if (!gone && !e) setCount(typeof data === 'number' ? data : null)
      } catch {}
      if (!gone) setCountReady(true)
      if (!signedIn) { if (!gone) setGoingReady(true); return }
      let capTimer
      await Promise.race([parkedGoingSettled(), new Promise(r => { capTimer = setTimeout(r, 5000) })])
      clearTimeout(capTimer)
      try {
        const { data, error: e } = await supabase.from('event_going').select('event_id').eq('event_id', eventId)
        if (!gone && !e) setGoing((data?.length ?? 0) > 0)
      } catch {}
      if (!gone) setGoingReady(true)
    })()
    return () => { gone = true }
  }, [eventId, signedIn])

  if (startDate && new Date(startDate).getTime() <= Date.now()) return null

  async function onPress() {
    if (busy.current) return
    if (!signedIn) {
      try { await AsyncStorage.setItem(PENDING_GOING_KEY, pendingGoingValue(eventId)) } catch {}
      onRequireAccount?.('evGoingSignIn')
      return
    }
    busy.current = true
    haptic()
    const next = !going
    setGoing(next); setError(null)
    let failed = false
    try {
      const res = next
        ? await supabase.from('event_going').insert({ user_id: uid, event_id: eventId })
        : await supabase.from('event_going').delete().eq('event_id', eventId).eq('user_id', uid)
      // 23505 = already going (another device): the state we wanted is true.
      failed = !!res.error && res.error.code !== '23505'
    } catch { failed = true }
    busy.current = false
    if (failed) { setGoing(!next); setError(t('evGoingFailed', lang)); return }
    loadCount()
    if (next) onGoingAdded?.(startDate)
  }

  return (
    <View style={[s.wrap, style]}>
      <Button
        icon="people-outline"
        title={t(going ? 'evGoingOn' : 'evGoing', lang)}
        variant={going ? 'secondary' : 'outline'}
        onPress={onPress}
        disabled={!goingReady}
        selected={going}
        fullWidth
      />
      <Text style={s.count}>{countReady ? (count != null ? t('evGoingCount', lang).replace('{n}', String(count)) : going ? ' ' : t('evGoingFirst', lang)) : ' '}</Text>
      {!!error && <Text style={s.error} accessibilityLiveRegion="polite">{error}</Text>}
    </View>
  )
}

const s = StyleSheet.create({
  wrap:  { marginTop: 16 },
  count: { ...type.meta, color: colors.textSecondary, textAlign: 'center', marginTop: 8, minHeight: 18 },
  error: { ...type.meta, color: colors.dangerInk, textAlign: 'center', marginTop: 4 },
})
