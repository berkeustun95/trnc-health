// Profile → Planlarım (EVENTS_SOCIAL): the caller's own going list from my_event_plans (20261261).
// Private to the owner; every row can be removed. Upcoming first (soonest), past after, greyed.
import { useEffect, useState } from 'react'
import { View, Text, TouchableOpacity, StyleSheet } from 'react-native'
import { supabase, isGuest } from '../lib/supabase'
import { IconButton, RemoteImage } from './ui'
import { colors, type } from '../constants/theme'
import { t, dateLocale } from '../constants/i18n'
import { sortPlans } from '../utils/eventGoing'

const TZ = 'Europe/Nicosia'

function whenLabel(iso, lang) {
  const d = new Date(iso)
  try {
    return d.toLocaleString(dateLocale(lang), { timeZone: TZ, day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit', hour12: false })
  } catch {
    return d.toLocaleString(dateLocale(lang), { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit', hour12: false })
  }
}

export default function MyPlans({ session, lang, sectionStyle, titleStyle, hintStyle, onOpenEvent }) {
  const uid = session?.user?.id
  const signedIn = !!uid && !isGuest(session)
  const [rows, setRows] = useState(null)
  const [error, setError] = useState(null)

  useEffect(() => {
    if (!signedIn) return
    let gone = false
    ;(async () => {
      try {
        const { data, error: e } = await supabase.rpc('my_event_plans')
        if (gone) return
        if (e) { setRows([]); return }
        setRows(sortPlans(data))
      } catch { if (!gone) setRows([]) }
    })()
    return () => { gone = true }
  }, [uid, signedIn])

  async function remove(row) {
    setError(null)
    const before = rows
    setRows(r => r.filter(x => x.event_id !== row.event_id))
    try {
      const { error: e } = await supabase.from('event_going').delete().eq('event_id', row.event_id).eq('user_id', uid)
      if (e) throw e
    } catch { setRows(before); setError(t('myPlansFailed', lang)) }
  }

  if (!signedIn || rows === null) return null
  return (
    <View style={sectionStyle}>
      <Text style={titleStyle}>{t('myPlans', lang)}</Text>
      {rows.length === 0
        ? <Text style={hintStyle}>{t('myPlansEmpty', lang)}</Text>
        : rows.map(r => {
          const past = r.ended === true
          return (
            <View key={r.event_id} style={[s.row, past && s.past]}>
              <TouchableOpacity style={s.open} disabled={past || !onOpenEvent} onPress={() => onOpenEvent?.(r.event_id)}
                accessibilityRole="button" accessibilityLabel={r.title} activeOpacity={0.7}>
                {r.image ? <RemoteImage source={{ uri: r.image }} style={s.thumb} /> : <View style={s.thumb} />}
                <View style={s.text}>
                  <Text style={s.title} numberOfLines={2}>{r.title}</Text>
                  <Text style={s.meta} numberOfLines={1}>{whenLabel(r.start_date, lang)}</Text>
                  {!!r.location && <Text style={s.meta} numberOfLines={1}>{r.location}</Text>}
                  {past && <Text style={s.ended}>{t('myPlansEnded', lang)}</Text>}
                </View>
              </TouchableOpacity>
              <IconButton icon="close" color={colors.textSecondary} onPress={() => remove(r)} accessibilityLabel={t('myPlansRemove', lang)} />
            </View>
          )
        })}
      {!!error && <Text style={s.error}>{error}</Text>}
    </View>
  )
}

const s = StyleSheet.create({
  row:   { flexDirection: 'row', alignItems: 'center', gap: 4, marginTop: 6,
           borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: colors.border, paddingTop: 6 },
  past:  { opacity: 0.55 },
  open:  { flex: 1, flexDirection: 'row', alignItems: 'center', gap: 10 },
  thumb: { width: 52, height: 52, borderRadius: 10, backgroundColor: colors.soft },
  text:  { flex: 1 },
  title: { ...type.rowTitle, color: colors.textPrimary },
  meta:  { ...type.meta, color: colors.textSecondary },
  ended: { ...type.meta, color: colors.textSecondary, fontStyle: 'italic' },
  error: { ...type.meta, color: colors.dangerInk, marginTop: 8 },
})
