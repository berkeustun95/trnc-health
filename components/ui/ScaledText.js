import { Platform, StyleSheet, Text, useWindowDimensions } from 'react-native'

// How far ADA's own free-height text on Home and in Düzenle may grow with the phone's text size.
export const HOME_TEXT_CAP = 1.3

// Text larger than the phone's normal size: line limits made for normal text would cut words.
export const useLargeText = () => useWindowDimensions().fontScale > 1

// RN Text whose line height respects maxFontSizeMultiplier. Android caps the font size but grows lineHeight by the
// full system scale (TextAttributeProps.setLineHeight), so at 2x text the second line fell out of a fixed-height tile.
// iOS caps both. Nothing changes until the system scale passes the cap.
export default function ScaledText({ style, maxFontSizeMultiplier: cap, ...rest }) {
  const { fontScale } = useWindowDimensions()
  const lineHeight = Platform.OS === 'android' && cap >= 1 && fontScale > cap && StyleSheet.flatten(style)?.lineHeight
  return (
    <Text {...rest} maxFontSizeMultiplier={cap}
      style={lineHeight ? [style, { lineHeight: lineHeight * cap / fontScale }] : style} />
  )
}
