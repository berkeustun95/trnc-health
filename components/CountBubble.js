import { View, Text, StyleSheet, Platform, PixelRatio } from 'react-native'
import { countBubble } from '../utils/partnerClearance'

const ANDROID = Platform.OS === 'android'
const ICON_MIN = 32   // below this an icon and a number no longer fit under each other

// The numbered circle inside a map Marker. style / textStyle carry the look; icon (optional) sits above the number.
export default function CountBubble({ count, size, fontSize, style, textStyle, icon = null }) {
  const b = countBubble(size, count, fontSize, ANDROID, PixelRatio.get())
  const circle = (
    <View style={[style, { width: b.size, height: b.size, borderRadius: b.size / 2 }]} collapsable={false}>
      {(!ANDROID || b.size >= ICON_MIN) && icon}
      <Text style={[textStyle, { fontSize: b.fontSize }, ANDROID && s.tight]} allowFontScaling={!ANDROID}>{count}</Text>
    </View>
  )
  if (!b.box) return circle
  return <View style={[s.box, { width: b.box, height: b.box }]} collapsable={false}>{circle}</View>
}

const s = StyleSheet.create({
  box:   { alignItems: 'center', justifyContent: 'center' },
  tight: { includeFontPadding: false },
})
