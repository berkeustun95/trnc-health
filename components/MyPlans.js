// Profile → Planlarım (EVENTS_SOCIAL): the caller's own going list from my_event_plans (20261261).
// Private to the owner; every row can be removed. Upcoming first (soonest), past after, greyed.
import { useEffect, useState } from 'react'
import { View, Text, TouchableOpacity, StyleSheet } from 'react-native'
import { Ionicons } from '@expo/vector-icons'
import { supabase, isGuest } from '../lib/supabase'
import { IconButton, RemoteImage } from './ui'
import { colors, type } from '../constants/theme'
import { t, tCount } from '../constants/i18n'
import { eventShareDay } from '../constants/eventShare'
import { sortPlans } from '../utils/eventGoing'
import { readableTitle } from '../utils/readableTitle'
import ProfileSection from './ProfileSection'


export default function MyPlans({ session, lang, drop, sectionStyle, titleStyle, hintStyle, onOpenEvent }) {
  const uid = session?.user?.id
  const signedIn = !!uid && !isGuest(session)
  const [rows, setRows] = useState(null)
  const [error, setError] = useState(null)
  const [loadError, setLoadError] = useState(false)
  const [tries, setTries] = useState(0)

  useEffect(() => {
    if (!signedIn) return
    let gone = false
    setLoadError(false)
    ;(async () => {
      try {
        const { data, error: e } = await supabase.rpc('my_event_plans')
        if (gone) return
        if (e) { setLoadError(true); setRows([]); return }
        setRows(sortPlans(data))
      } catch { if (!gone) { setLoadError(true); setRows([]) } }
    })()
    return () => { gone = true }
  }, [uid, signedIn, tries])

  async function remove(row) {
    setError(null)
    const before = rows
    setRows(r => r.filter(x => x.event_id !== row.event_id))
    try {
      const { error: e } = await supabase.from('event_going').delete().eq('event_id', row.event_id).eq('user_id', uid)
      if (e) throw e
    } catch { setRows(before); setError(t('myPlansFailed', lang)) }
  }

  if (!signedIn) return null
  const summary = rows === null || loadError ? null
    : rows.length ? tCount('myPlansCount', rows.length, lang) : t('profileNoneYet', lang)
  return (
    <ProfileSection id="plans" drop={drop} title={t('myPlans', lang)} summary={summary} sectionStyle={sectionStyle} titleStyle={titleStyle}>
      {rows === null
        ? <View style={[s.row, s.skelRow]}><View style={s.thumb} /><View style={s.skelText}><View style={s.skelLine} /><View style={[s.skelLine, s.skelShort]} /></View></View>
        : loadError
        ? (
          <TouchableOpacity onPress={() => { setRows(null); setTries(n => n + 1) }} accessibilityRole="button" activeOpacity={0.7} style={s.retry}>
            <Ionicons name="refresh" size={18} color={colors.textSecondary} />
            <Text style={[hintStyle, s.retryText]}>{t('myPlansLoadFailed', lang)}</Text>
          </TouchableOpacity>
        )
        : rows.length === 0
        ? <Text style={hintStyle}>{t('myPlansEmpty', lang)}</Text>
        : rows.map(r => {
          const past = r.ended === true
          return (
            <View key={r.event_id} style={s.row}>
              <TouchableOpacity style={s.open} disabled={past || !onOpenEvent} onPress={() => onOpenEvent?.(r.event_id)}
                accessibilityRole="button" accessibilityLabel={readableTitle(r.title)} activeOpacity={0.7}>
                {r.image ? <RemoteImage source={{ uri: r.image }} style={s.thumb} /> : <View style={s.thumb} />}
                <View style={s.text}>
                  <Text style={[s.title, past && s.pastText]} numberOfLines={2}>{readableTitle(r.title)}</Text>
                  <Text style={s.meta} numberOfLines={1}>{eventShareDay(r.start_date, lang)}</Text>
                  {!!r.location && <Text style={s.meta} numberOfLines={1}>{r.location}</Text>}
                  {past && <Text style={s.ended}>{t('myPlansEnded', lang)}</Text>}
                </View>
              </TouchableOpacity>
              <IconButton icon="close" color={colors.textSecondary} onPress={() => remove(r)} accessibilityLabel={t('myPlansRemove', lang)} />
            </View>
          )
        })}
      {!!error && <Text style={s.error}>{error}</Text>}
    </ProfileSection>
  )
}

const s = StyleSheet.create({
  row:   { flexDirection: 'row', alignItems: 'center', gap: 12, marginTop: 6,
           borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: colors.border, paddingTop: 6 },
  pastText: { color: colors.textSecondary },
  retry: { minHeight: 44, flexDirection: 'row', alignItems: 'center', gap: 8 },
  retryText: { flex: 1 },
  skelRow: { alignItems: 'center' },
  skelText: { flex: 1, gap: 8 },
  skelLine: { height: 12, borderRadius: 6, backgroundColor: colors.soft, width: '70%' },
  skelShort: { width: '40%' },
  open:  { flex: 1, flexDirection: 'row', alignItems: 'center', gap: 10 },
  thumb: { width: 52, height: 52, borderRadius: 10, backgroundColor: colors.soft },
  text:  { flex: 1 },
  title: { ...type.rowTitle, color: colors.textPrimary },
  meta:  { ...type.meta, color: colors.textSecondary },
  ended: { ...type.meta, color: colors.textSecondary },
  error: { ...type.meta, color: colors.dangerInk, marginTop: 8 },
})
