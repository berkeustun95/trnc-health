import { View, StyleSheet } from 'react-native'
import { Skeleton as Bone } from '../Skeleton'
import { colors, radii, elevation } from '../../constants/theme'
import { CARD_BG } from './ModuleScreen'

// Re-uses the pulse from components/Skeleton.js (one animation, not two) and adds presets
// shaped like the new components, so a loading screen has the same geometry as the loaded
// one and nothing jumps.
export { Bone }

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

// One duty row's shape: name + hours, district, address, the two buttons. The screen's panel draws the ground.
export function DutyCardSkeleton({ style }) {
  return (
    <View style={[s.dutyRow, style]}>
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
  dutyRow: { padding: 16 },
  onPhoto: { backgroundColor: CARD_BG },
  between: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' },
  lead: { flexDirection: 'row', gap: 12 },
  row:  { flexDirection: 'row', alignItems: 'center', gap: 12, paddingVertical: 10 },
})
