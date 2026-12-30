import { useState, useEffect } from 'react'
import { View, TouchableOpacity, StyleSheet } from 'react-native'
import Text, { HOME_TEXT_CAP, useLargeText } from '../../ui/ScaledText'
import { Ionicons } from '@expo/vector-icons'
import { supabase } from '../../../lib/supabase'
import { t, tCount } from '../../../constants/i18n'
import { press, colors, radii, space, type, font, scale } from '../../../constants/theme'
import { closingSoonRange, closingSoonCount } from '../../../constants/duyurular'

// ─── Home: Duyurular banner (Berke 2026-10-11) ──────────────────────────────
// Full width, under the Nöbetçi Eczaneler + Acil Numaralar row. Shown only while DUYURULAR is
// on (HomeScreen decides): production users see nothing until the flag flips. The pill counts
// published, open cards (reposts once, as the list groups them) whose deadline falls in the next 7 TRNC days (RLS already limits the
// read to published, unexpired rows) and hides at 0 — and on a failed read, rather than
// showing a number it does not have.

// Duyurular palette (Berke 2026-10-15): no theme token; contrast: title 10.78, subtitle 6.90, primaryDark on the white pill 7.58.
const TEAL = '#0B4544'
const TEAL_LIGHT = '#A9D8D3'
const WHITE_WELL = 'rgba(255,255,255,0.14)'   // icon well

export default function DuyurularBanner({ lang, onPress }) {
  const [closing, setClosing] = useState(0)
  const large = useLargeText()

  useEffect(() => {
    let alive = true
    const { from, to } = closingSoonRange()
    // Rows, not a head count: the list groups reposts, and the pill must match the list.
    supabase.from('announcements').select('id, title, institution, published_at', { count: 'exact' })
      .eq('kind', 'open').gte('deadline_at', from).lte('deadline_at', to)
      .then(({ data, count, error }) => {
        // A truncated read would undercount: show nothing rather than a wrong number.
        if (alive && !error && data && data.length === count) setClosing(closingSoonCount(data))
      })
    return () => { alive = false }
  }, [])

  const pill = closing > 0 ? tCount('duyBannerSoon', closing, lang) : null
  return (
    <TouchableOpacity style={s.card} onPress={onPress} activeOpacity={press.card} accessibilityRole="button"
      accessibilityLabel={[t('menuDuyurular', lang), t('duyBannerSub', lang), pill].filter(Boolean).join(', ')}>
      <View style={s.icon}>
        <Ionicons name="megaphone-outline" size={24} color={colors.onPrimary} />
      </View>
      <View style={s.text}>
        <Text style={s.title} numberOfLines={large ? undefined : 1} maxFontSizeMultiplier={HOME_TEXT_CAP}>{t('menuDuyurular', lang)}</Text>
        <Text style={s.sub} numberOfLines={large ? undefined : 2} maxFontSizeMultiplier={HOME_TEXT_CAP}>{t('duyBannerSub', lang)}</Text>
        {!!pill && (
          <View style={s.pill}>
            {/* Measured 2026-10-11 (Inter Bold 12; SemiBold since, which is narrower): Turkish needs 161pt and has 150 at 320dp, so
                the text may shrink to 88% rather than truncate — an ellipsis would cut the number. */}
            <Text style={s.pillText} numberOfLines={large ? undefined : 1} adjustsFontSizeToFit={!large} minimumFontScale={0.88} maxFontSizeMultiplier={HOME_TEXT_CAP}>{pill}</Text>
          </View>
        )}
      </View>
      <Ionicons name="chevron-forward" size={20} color={TEAL_LIGHT} />
    </TouchableOpacity>
  )
}

const s = StyleSheet.create({
  card:     { flexDirection: 'row', alignItems: 'center', gap: space[12], backgroundColor: TEAL, borderRadius: radii.widget,
              paddingHorizontal: space[16], paddingVertical: space[16] },
  icon:     { width: 48, height: 48, borderRadius: radii.tile, backgroundColor: WHITE_WELL,
              alignItems: 'center', justifyContent: 'center' },
  text:     { flex: 1, gap: 2 },
  title:    { ...scale.name, color: colors.onPrimary },
  sub:      { ...type.small, color: TEAL_LIGHT },
  pill:     { alignSelf: 'flex-start', maxWidth: '100%', marginTop: 6, backgroundColor: colors.card, borderRadius: radii.pill,
              paddingHorizontal: 8, paddingVertical: 3 },
  pillText: { ...type.meta, fontFamily: font.semibold, color: colors.primaryDark },
})
