// Profile → Etkinliklerim / İşletmem / İşletmeni bağla (EVENTS_ORGANISER). Shown only to a signed-in account the server switch is open
// for (my_event_access() = 'open'; 'none' for guests) and never to a KNOWN under-18. A person who runs places sees one "İşletmem · <place>"
// card per place INSTEAD of the Etkinliklerim row; everyone sees "İşletmeni bağla". No date of birth: the rows show and a tap explains the
// 18+ rule. A banned account still opens the screens (it can see its own events); the screens handle the ban.
import { useEffect, useState } from 'react'
import { View, Text, TouchableOpacity, StyleSheet } from 'react-native'
import { Ionicons } from '@expo/vector-icons'
import { supabase, isGuest } from '../../lib/supabase'
import OrganiserAgeSheet from './OrganiserAgeSheet'
import ProfileSection from '../ProfileSection'
import { colors, type, radii, press, TAP } from '../../constants/theme'
import { t } from '../../constants/i18n'
import { isAdultForOrder } from '../../constants/eatery'

// dob is 'YYYY-MM-DD' or null; `ready` is false until the profile has loaded (nothing is shown before then).
export default function EventsOrganiserRow({ session, lang, drop, dob, ready, sectionStyle, titleStyle, onOpen, onOpenHub, onOpenLink, onAddDob }) {
  const uid = session?.user?.id
  const signedIn = !!uid && !isGuest(session)
  const [open, setOpen] = useState(false)
  const [places, setPlaces] = useState([])     // my_places(): [{ place_id, name, left, limit, used }]
  const [sheet, setSheet] = useState(false)

  useEffect(() => {
    if (!signedIn) return
    let gone = false
    ;(async () => {
      try {
        const { data, error } = await supabase.rpc('my_event_access')
        if (gone) return
        const isOpen = !error && data === 'open'
        setOpen(isOpen)
        if (!isOpen) return
        // Best effort: a failed read just shows the plain Etkinliklerim row.
        const pl = await supabase.rpc('my_places')
        if (!gone) setPlaces(!pl.error && Array.isArray(pl.data) ? pl.data.filter(p => p?.place_id) : [])
      } catch { if (!gone) setOpen(false) }
    })()
    return () => { gone = true }
  }, [uid, signedIn])

  if (!signedIn || !open || !ready) return null
  // Same 18 rule and Cyprus date as the server's is_adult_on (isAdultForOrder); a date it cannot read counts as unknown.
  const hasDob = typeof dob === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(dob)
  if (hasDob && !isAdultForOrder(dob)) return null

  // A tap on a row: with a date of birth it opens, without one it explains the 18+ rule.
  const go = fn => () => (hasDob ? fn() : setSheet(true))

  return (
    <ProfileSection id="events" drop={drop} title={t('evOrgEvents', lang)} sectionStyle={sectionStyle} titleStyle={titleStyle}>
      <View style={s.list}>
      {places.length > 0 ? places.map(p => (
        <TouchableOpacity key={p.place_id} style={s.row} onPress={go(() => onOpenHub?.(p))} activeOpacity={press.small}
          accessibilityRole="button" accessibilityLabel={`${t('evOrgHubRow', lang)} · ${p.name}`}>
          <View style={s.well}><Ionicons name="storefront-outline" size={20} color={colors.primaryDark} /></View>
          <Text style={s.label} numberOfLines={2}>{`${t('evOrgHubRow', lang)} · ${p.name}`}</Text>
          <Ionicons name="chevron-forward" size={18} color={colors.textSecondary} />
        </TouchableOpacity>
      )) : (
        <TouchableOpacity style={s.row} onPress={go(onOpen)} activeOpacity={press.small}
          accessibilityRole="button" accessibilityLabel={t('evOrgRow', lang)}>
          <View style={s.well}><Ionicons name="calendar-outline" size={20} color={colors.primaryDark} /></View>
          <Text style={s.label} numberOfLines={2}>{t('evOrgRow', lang)}</Text>
          <Ionicons name="chevron-forward" size={18} color={colors.textSecondary} />
        </TouchableOpacity>
      )}
      <TouchableOpacity style={s.row} onPress={go(() => onOpenLink?.())} activeOpacity={press.small}
        accessibilityRole="button" accessibilityLabel={t('evOrgLinkRow', lang)}>
        <View style={s.well}><Ionicons name="link-outline" size={20} color={colors.primaryDark} /></View>
        <Text style={s.label} numberOfLines={2}>{t('evOrgLinkRow', lang)}</Text>
        <Ionicons name="chevron-forward" size={18} color={colors.textSecondary} />
      </TouchableOpacity>
      </View>

      <OrganiserAgeSheet kind={sheet === true ? 'nodob' : null} lang={lang} onClose={() => setSheet(false)} onAddDob={() => { setSheet(false); onAddDob?.() }} />
    </ProfileSection>
  )
}

const s = StyleSheet.create({
  list:  { gap: 8 },
  row:   { flexDirection: 'row', alignItems: 'center', gap: 12, minHeight: TAP + 8 },
  well:  { width: 40, height: 40, borderRadius: radii.md, backgroundColor: colors.primaryLight, alignItems: 'center', justifyContent: 'center' },
  label: { flex: 1, ...type.rowTitle, color: colors.textPrimary },
})
