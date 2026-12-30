// Home: the way to a waiting prize. Never prints the code. Guest, nothing to announce or any error renders
// nothing, so Home keeps no gap. Mounted only behind CHECKIN_DRAW.
import { View, Text, TouchableOpacity, StyleSheet } from 'react-native'
import { Ionicons } from '@expo/vector-icons'
import { supabase } from '../../lib/supabase'
import { colors, type, radii, space, press, TAP } from '../../constants/theme'
import { t } from '../../constants/i18n'
import { loadMyPrizes, prizeToAnnounce } from '../../utils/checkinDraw'
import { useServerRead } from './draw/useServerRead'
import { Settle } from './draw/common'

export default function DrawWinnerCard({ session, lang, onOpen }) {
  const uid = session?.user?.id ?? null
  if (!uid || session.user.is_anonymous) return null
  return <Card key={uid} uid={uid} lang={lang} onOpen={onOpen} />
}

function Card({ uid, lang, onOpen }) {
  const [read] = useServerRead(() => loadMyPrizes(supabase, lang), `${uid} ${lang}`)
  const prize = read?.ok ? prizeToAnnounce(read.prizes) : null
  if (!prize) return null
  const title = t(prize.role === 'guardian' ? 'drawWonChild' : 'drawWon', lang)
  return (
    <Settle beat={1} rise={8}>
      <TouchableOpacity style={s.card} onPress={() => onOpen('prize')} activeOpacity={press.small}
        accessibilityRole="button" accessibilityLabel={`${title} ${prize.prize}. ${t('drawSeePrize', lang)}`}>
        <View style={s.icon}><Ionicons name="gift-outline" size={22} color={colors.onPrimary} /></View>
        <View style={s.text}>
          <Text style={s.title}>{title}</Text>
          <Text style={s.sub}>{prize.prize}</Text>
          <Text style={s.link}>{t('drawSeePrize', lang)}</Text>
        </View>
        <Ionicons name="chevron-forward" size={20} color={colors.onPrimary} />
      </TouchableOpacity>
    </Settle>
  )
}

const s = StyleSheet.create({
  card:  { flexDirection: 'row', alignItems: 'center', gap: space[12], marginTop: space[12], padding: space[16],
           minHeight: TAP, borderRadius: radii.widget, backgroundColor: colors.primaryDark },
  icon:  { width: TAP, height: TAP, borderRadius: TAP / 2, alignItems: 'center', justifyContent: 'center',
           backgroundColor: 'rgba(255,255,255,0.18)' },
  text:  { flex: 1, gap: 2 },
  title: { ...type.rowTitle, color: colors.onPrimary },
  sub:   { ...type.body, color: colors.onPrimary },
  link:  { ...type.meta, color: colors.onPrimary, textDecorationLine: 'underline' },
})
