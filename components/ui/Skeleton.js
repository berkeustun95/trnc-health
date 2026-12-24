import { View, StyleSheet } from 'react-native'
import { Skeleton as Bone } from '../Skeleton'
import { colors, radii, elevation, withAlpha } from '../../constants/theme'
import { CARD_BG } from './ModuleScreen'

// Re-uses the pulse from components/Skeleton.js (one animation, not two) and adds presets
// shaped like the new components, so a loading screen has the same geometry as the loaded
// one and nothing jumps.
export { Bone }

// Spread on a loading container: screen readers announce "busy" instead of silence.
export const LOADING_A11Y = { accessible: true, accessibilityRole: 'progressbar', accessibilityState: { busy: true } }

// A bone on a 93% white card: the default grey vanishes where the photo under the card is dark.
function CardBone({ style, ...rest }) {
  return <Bone {...rest} style={[s.cardBone, style]} />
}

// One line of text: takes the real line height, draws a thinner bone in the middle of it.
function Line({ h, w, style }) {
  return <View style={[{ height: h, justifyContent: 'center' }, style]}><CardBone width={w} height={Math.round(h * 0.65)} /></View>
}

export function CardSkeleton({ height = 120, style }) {
  return (
    <View style={[s.card, elevation.card, style]}>
      <Bone width="55%" height={14} />
      <Bone width="80%" height={12} style={{ marginTop: 10 }} />
      <Bone width="40%" height={12} style={{ marginTop: 8 }} />
      <View style={{ height: Math.max(0, height - 80) }} />
    </View>
  )
}

// The duty card's shape: name + hours, district, address, the two buttons.
export function DutyCardSkeleton({ style }) {
  return (
    <View style={[s.card, s.onPhoto, elevation.card, style]}>
      <View style={s.between}>
        <Bone width="58%" height={16} />
        <Bone width={84} height={20} borderRadius={radii.pill} />
      </View>
      <Bone width="34%" height={16} borderRadius={radii.pill} style={{ marginTop: 10 }} />
      <Bone width="82%" height={12} style={{ marginTop: 10 }} />
      <View style={[s.between, { gap: 8, marginTop: 14 }]}>
        <Bone height={44} borderRadius={radii.md} style={{ flex: 1.35 }} />
        <Bone height={44} borderRadius={radii.md} style={{ flex: 1 }} />
      </View>
    </View>
  )
}

// ListCard's shape: the 48pt icon, a two-line title, the source, the date.
export function ListCardSkeleton({ style }) {
  return (
    <View style={[s.card, s.onPhoto, s.lead, elevation.card, style]}>
      <Bone width={48} height={48} borderRadius={radii.tile} />
      <View style={{ flex: 1 }}>
        <Bone width="92%" height={14} />
        <Bone width="64%" height={14} style={{ marginTop: 6 }} />
        <Bone width="48%" height={12} style={{ marginTop: 10 }} />
        <Bone width="36%" height={11} style={{ marginTop: 8 }} />
      </View>
    </View>
  )
}

// The two Konaklama cards (Emlak, Oteller): photo on top, then the text. `photoHeight` and `bodyStyle`
// come from the screen's own card, so the shape follows it. Line heights are the real cards' own.
export function PropertyCardSkeleton({ photoHeight, bodyStyle, style }) {
  return (
    <View style={[s.photoCard, elevation.card, style]}>
      <CardBone width="100%" height={photoHeight} borderRadius={0} />
      <View style={bodyStyle}>
        <View>
          <Line h={20} w="92%" />
          <Line h={20} w="58%" />
        </View>
        <Line h={16} w="52%" />
        <View style={s.chips}>
          <CardBone width={56} height={12} />
          <CardBone width={44} height={22} borderRadius={radii.xs} />
          <CardBone width={64} height={22} borderRadius={radii.xs} />
          <CardBone width={58} height={22} borderRadius={radii.xs} />
        </View>
      </View>
    </View>
  )
}

// With the booking button: bookable hotels come first in the default order.
export function HotelCardSkeleton({ photoHeight, bodyStyle, style }) {
  return (
    <View style={[s.photoCard, elevation.card, style]}>
      <CardBone width="100%" height={photoHeight} borderRadius={0} />
      <View style={bodyStyle}>
        <Line h={22} w="66%" />
        <Line h={20} w="42%" style={{ marginTop: 6 }} />
        <Line h={18} w="74%" style={{ marginTop: 8 }} />
        <Line h={19} w="100%" style={{ marginTop: 10 }} />
        <Line h={19} w="94%" />
        <Line h={19} w="58%" />
        <Line h={16} w="28%" style={{ marginTop: 4 }} />
        <CardBone width="100%" height={44} borderRadius={radii.md} style={{ marginTop: 14 }} />
        <View style={s.buttons}>
          {[0, 1, 2].map(i => <CardBone key={i} height={50} borderRadius={radii.md} style={{ flex: 1 }} />)}
        </View>
      </View>
    </View>
  )
}

// A 64pt logo with a name, a category and one line of facts (the Yeme & İçme list).
export function LogoCardSkeleton({ style }) {
  return (
    <View style={[s.card, s.onPhoto, s.lead, s.middle, elevation.card, style]}>
      <CardBone width={64} height={64} borderRadius={radii.tile} />
      <View style={{ flex: 1 }}>
        <Line h={20} w="58%" />
        <Line h={18} w="36%" style={{ marginTop: 2 }} />
        <Line h={16} w="72%" style={{ marginTop: 6 }} />
      </View>
    </View>
  )
}

// The quiz card above the Yeme & İçme list: the 72pt mascot, a title and its text.
export function QuizCardSkeleton({ style }) {
  return (
    <View style={[s.card, s.onPhoto, s.lead, s.middle, elevation.card, { padding: 12 }, style]}>
      <CardBone width={72} height={72} borderRadius={radii.pill} />
      <View style={{ flex: 1 }}>
        <Line h={20} w="54%" />
        <Line h={18} w="88%" style={{ marginTop: 2 }} />
      </View>
    </View>
  )
}

// ListCard with a 64pt photo, a badge, the save heart and one action button (a place in a Keşfet list).
export function PlaceCardSkeleton({ style }) {
  return (
    <View style={[s.card, s.onPhoto, s.place, elevation.card, style]}>
      <View style={s.lead}>
        <CardBone width={64} height={64} borderRadius={radii.tile} />
        <View style={{ flex: 1 }}>
          <Line h={20} w="80%" />
          <Line h={18} w="100%" style={{ marginTop: 2 }} />
          <Line h={18} w="70%" />
          <Line h={16} w="48%" style={{ marginTop: 6 }} />
        </View>
        <CardBone width={62} height={20} borderRadius={radii.pill} />
      </View>
      <View style={s.heart}><CardBone width={22} height={22} borderRadius={radii.pill} /></View>
      <CardBone width="100%" height={44} borderRadius={radii.md} style={{ marginTop: 12 }} />
    </View>
  )
}

// The Keşfet landing: titled rows of 168pt photo tiles (components/ExploreSections.js).
export function TileRowsSkeleton({ rows = 3 }) {
  return (
    <View style={s.clip} {...LOADING_A11Y}>
      {Array.from({ length: rows }, (_, r) => (
        <View key={r}>
          <SurfaceBone width={132} height={32} style={s.rowTitle} />
          <View style={s.tiles}>
            {[0, 1, 2].map(i => (
              <View key={i} style={[s.tile, elevation.card]}>
                <CardBone width="100%" height={104} borderRadius={0} />
                <View style={s.tileBody}>
                  <CardBone width="84%" height={14} />
                  <CardBone width="56%" height={12} style={{ marginTop: 10 }} />
                </View>
              </View>
            ))}
          </View>
        </View>
      ))}
    </View>
  )
}

// A control that sits straight on the module photo (search box, filter pill, row title): white, not grey.
export function SurfaceBone({ style, ...rest }) {
  return <Bone borderRadius={radii.pill} {...rest} style={[s.surface, style]} />
}

export function RowSkeleton({ count = 3 }) {
  return Array.from({ length: count }, (_, i) => (
    <View key={i} style={s.row}>
      <Bone width={36} height={36} borderRadius={radii.sm} />
      <View style={{ flex: 1, gap: 6 }}>
        <Bone width="60%" height={13} />
        <Bone width="35%" height={11} />
      </View>
    </View>
  ))
}

const s = StyleSheet.create({
  card: { backgroundColor: colors.card, borderRadius: radii.card, padding: 16 },
  onPhoto: { backgroundColor: CARD_BG },
  between: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' },
  lead: { flexDirection: 'row', gap: 12 },
  row:  { flexDirection: 'row', alignItems: 'center', gap: 12, paddingVertical: 10 },
  middle:    { alignItems: 'center' },
  place:     { padding: 14 },
  photoCard: { backgroundColor: CARD_BG, borderRadius: radii.card, overflow: 'hidden' },
  chips:     { flexDirection: 'row', alignItems: 'center', gap: 6 },
  buttons:   { flexDirection: 'row', gap: 8, marginTop: 14 },
  clip:      { flex: 1, overflow: 'hidden' },
  rowTitle:  { marginTop: 24, marginBottom: 12, marginLeft: 16 },
  tiles:     { flexDirection: 'row', gap: 10, paddingHorizontal: 16 },
  tile:      { width: 168, flexShrink: 0, backgroundColor: colors.card, borderRadius: radii.card, overflow: 'hidden' },
  tileBody:  { padding: 10, minHeight: 66 },
  heart:     { height: 44, marginTop: 4, marginBottom: -8, alignItems: 'flex-end', justifyContent: 'center', paddingRight: 11 },
  cardBone:  { backgroundColor: withAlpha(colors.textPrimary, 0.14) },
  surface:   { backgroundColor: colors.card },
})
