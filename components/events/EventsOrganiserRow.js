// Profile → Etkinliklerim (EVENTS_ORGANISER): the row that opens the organiser's own events. Shown only to a signed-in account the server
// switch is open for (my_event_access() = 'open'; 'none' for guests) and never to a KNOWN under-18. No date of birth: the row shows and a tap
// explains the 18+ rule. A banned account still opens the screen (it can see its own events); the screen handles the ban.
import { useEffect, useState } from 'react'
import { View, Text, TouchableOpacity, StyleSheet } from 'react-native'
import { Ionicons } from '@expo/vector-icons'
import { supabase, isGuest } from '../../lib/supabase'
import { BottomSheet, Button } from '../ui'
import { colors, type, radii, press, TAP } from '../../constants/theme'
import { t } from '../../constants/i18n'
import { isAdultForOrder } from '../../constants/eatery'

// dob is 'YYYY-MM-DD' or null; `ready` is false until the profile has loaded (nothing is shown before then).
export default function EventsOrganiserRow({ session, lang, dob, ready, sectionStyle, onOpen, onAddDob }) {
  const uid = session?.user?.id
  const signedIn = !!uid && !isGuest(session)
  const [open, setOpen] = useState(false)
  const [sheet, setSheet] = useState(false)

  useEffect(() => {
    if (!signedIn) return
    let gone = false
    ;(async () => {
      try {
        const { data, error } = await supabase.rpc('my_event_access')
        if (!gone) setOpen(!error && data === 'open')
      } catch { if (!gone) setOpen(false) }
    })()
    return () => { gone = true }
  }, [uid, signedIn])

  if (!signedIn || !open || !ready) return null
  // Same 18 rule and Cyprus date as the server's is_adult_on (isAdultForOrder); a date it cannot read counts as unknown.
  const hasDob = typeof dob === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(dob)
  if (hasDob && !isAdultForOrder(dob)) return null

  return (
    <View style={sectionStyle}>
      <TouchableOpacity style={s.row} onPress={() => (hasDob ? onOpen() : setSheet(true))} activeOpacity={press.small}
        accessibilityRole="button" accessibilityLabel={t('evOrgRow', lang)}>
        <View style={s.well}><Ionicons name="calendar-outline" size={20} color={colors.primaryDark} /></View>
        <Text style={s.label} numberOfLines={2}>{t('evOrgRow', lang)}</Text>
        <Ionicons name="chevron-forward" size={18} color={colors.textSecondary} />
      </TouchableOpacity>

      <BottomSheet visible={sheet === true} onClose={() => setSheet(false)} title={t('evOrgRow', lang)} lang={lang}>
        <Text style={s.body}>{t('evOrgAdultOnly', lang)}</Text>
        <Button title={t('evOrgAddDob', lang)} onPress={() => { setSheet(false); onAddDob?.() }} fullWidth style={{ marginTop: 16 }} />
        <Button title={t('done', lang)} variant="text" onPress={() => setSheet(false)} fullWidth style={{ marginTop: 4 }} />
      </BottomSheet>
    </View>
  )
}

const s = StyleSheet.create({
  row:   { flexDirection: 'row', alignItems: 'center', gap: 12, minHeight: TAP + 8 },
  well:  { width: 40, height: 40, borderRadius: radii.md, backgroundColor: colors.primaryLight, alignItems: 'center', justifyContent: 'center' },
  label: { flex: 1, ...type.rowTitle, color: colors.textPrimary },
  body:  { ...type.body, color: colors.textPrimary, marginTop: 4 },
})
