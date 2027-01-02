import { useEffect, useState } from 'react'
import { View, TouchableOpacity, StyleSheet } from 'react-native'
import Text from '../../ui/ScaledText'
import { Ionicons } from '@expo/vector-icons'
import { colors, type, radii, press } from '../../../constants/theme'
import { t } from '../../../constants/i18n'
import { thirdTileLabelKey, thirdTileFit } from '../../../constants/homeFavourites'
import { useLiveScoreTile } from '../../../utils/useLiveScoreTile'
import { matchStatus, teamName } from '../../../utils/matchTileText'
import { RemoteImage } from '../../ui'
import { Tile } from './Widgets'

// Home's changeable third tile: any module in teal, or, for Canlı Skor, the match the user follows.
export const MATCH_LINE = 14
export const MATCH_BAND_TOP = 4
export const MATCH_BAND_BOTTOM = 7
export const STATUS_SHRINK = 0.9   // the longest statuses (Persian, Spanish) shrink a little at 320dp instead of being cut
export const EMBLEM = 44
export const EMBLEM_PAIR = 38
export const EMBLEM_PAIR_NARROW = 36

export default function ThirdTile({ mod, lang, onPress, height, trio, userId }) {
  if (!mod) return <View style={[s.card, { height, backgroundColor: colors.primary }]} />   // the choice is still being read
  return mod.id === 'liveScores'
    ? <ScoreTile mod={mod} lang={lang} onPress={onPress} height={height} trio={trio} userId={userId} />
    : <ModuleThird mod={mod} lang={lang} onPress={onPress} height={height} trio={trio} />
}

function ModuleThird({ mod, lang, onPress, height, trio }) {
  const title = t(thirdTileLabelKey(mod, lang), lang), name = t(mod.labelKey, lang)
  const fit = thirdTileFit(lang, mod.id, trio.narrow)
  return (
    <Tile bg={colors.primary} mod={mod} iconColor={colors.primary} title={title} a11y={title === name ? name : `${title}, ${name}`}
      onPress={() => onPress(mod)} height={height} trio={trio} titleSize={fit ? Math.min(fit, trio.title) : undefined} />
  )
}

function ScoreTile({ mod, lang, onPress, height, trio, userId }) {
  const { tile, now } = useLiveScoreTile(userId)
  if (tile.state === 'plain') return <ModuleThird mod={mod} lang={lang} onPress={onPress} height={height} trio={trio} />
  const status = matchStatus(tile, lang, now)
  const home = teamName(tile.match, 'home', lang), away = teamName(tile.match, 'away', lang)
  const pair = tile.emblems.length > 1
  const size = pair ? (trio.gap < 12 ? EMBLEM_PAIR_NARROW : EMBLEM_PAIR) : EMBLEM
  const spoken = tile.state === 'countdown' ? t('htSpokenStart', lang).replace('{time}', status) : status
  const a11y = [t(mod.labelKey, lang), spoken, tile.score ? `${home} ${tile.score.home}, ${away} ${tile.score.away}` : `${home} - ${away}`].join(', ')
  return (
    <TouchableOpacity onPress={() => onPress(mod)} activeOpacity={press.card} accessibilityRole="button" accessibilityLabel={a11y}
      style={[s.card, s.match, { height }]}>
      <View style={[s.emblems, { gap: trio.gap < 12 ? 4 : 8 }]}>
        {tile.emblems.map(e => <Emblem key={e.side} uri={e.uri} size={size} />)}
      </View>
      <View style={[s.band, { paddingHorizontal: trio.pad }, tile.state === 'live' && s.bandLive]}>
        <Text style={[s.line, s.status]} numberOfLines={1} adjustsFontSizeToFit minimumFontScale={STATUS_SHRINK}
          maxFontSizeMultiplier={trio.cap}>{status}</Text>
        <Team name={home} goals={tile.score?.home} cap={trio.cap} />
        <Team name={away} goals={tile.score?.away} cap={trio.cap} />
      </View>
    </TouchableOpacity>
  )
}

function Emblem({ uri, size }) {
  const [failed, setFailed] = useState(false)
  useEffect(() => { setFailed(false) }, [uri])
  return (
    <View style={[s.emblem, { width: size, height: size }]}>
      {uri && !failed
        ? <RemoteImage source={{ uri }} style={{ width: size, height: size }} resizeMode="contain" placeholderColor="transparent"
            onError={() => setFailed(true)} accessibilityIgnoresInvertColors />
        : <Ionicons name="football" size={34} color={colors.primaryDark} />}
    </View>
  )
}

function Team({ name, goals, cap }) {
  return (
    <View style={s.team}>
      <Text style={[s.line, s.name]} numberOfLines={1} maxFontSizeMultiplier={cap}>{name}</Text>
      {goals != null && goals !== '' && <Text style={[s.line, s.status]} maxFontSizeMultiplier={cap}>{goals}</Text>}
    </View>
  )
}

const s = StyleSheet.create({
  card:     { borderRadius: radii.widget, overflow: 'hidden' },
  match:    { backgroundColor: colors.card },
  emblems:  { flex: 1, flexDirection: 'row', alignItems: 'center', justifyContent: 'center' },
  emblem:   { alignItems: 'center', justifyContent: 'center' },
  band:     { backgroundColor: colors.primaryDark, paddingTop: MATCH_BAND_TOP, paddingBottom: MATCH_BAND_BOTTOM },
  bandLive: { backgroundColor: colors.dangerInk },
  line:     { ...type.caption, lineHeight: MATCH_LINE, color: '#FFFFFF' },
  status:   { fontFamily: 'Inter_700Bold' },
  // Without letterSpacing, Android clips the last dot of the "…" (test phone, 2026-12-30).
  name:     { letterSpacing: 0.01, flex: 1, fontFamily: 'Inter_600SemiBold' },
  team:     { flexDirection: 'row', gap: 4 },
})
