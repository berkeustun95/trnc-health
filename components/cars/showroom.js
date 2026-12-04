import { useState } from 'react'
import { View, StyleSheet } from 'react-native'
import { Ionicons } from '@expo/vector-icons'
import { RemoteImage } from '../ui'
import { smallPhotoPath } from '../../constants/cars'
import { photoUrl } from './VehicleCard'

// Araç Kiralama "Showroom" look (Berke, 2026-12-04): the shared bits of the rental list, firm page and request sheet.

// No theme token for this dark teal: the same two shades DuyurularBanner uses (its TEAL and TEAL_LIGHT, lines 17-18).
// #A9D8D3 on #0B4544 is 6.90:1, white 10.78:1, white at 0.86 is 8.42:1. The accent (#FF8552) is 4.48: icon only, never text.
export const SHOWROOM_TEAL = '#0B4544'
export const SHOWROOM_TEAL_LIGHT = '#A9D8D3'

// Android's text-size setting at or above this (Samsung steps 1.3 / 1.5 / 1.7 / 2.0) switches side-by-side text to stacked,
// so long labels wrap instead of being cut. No cap on the font itself.
export const isLargeText = fontScale => fontScale >= 1.3

// A car photo. `small` (every rental card, firm page cars included, and the request sheet; only the firm page hero keeps the original) serves the small copy made in CI (smallPhotoPath); a demo/legacy photo may
// have no small copy yet, so if it fails to load it switches ONCE to the original (never loops). No Storage image transforms.
export function CarPhoto({ path, small, style, resizeMode = 'cover', ...rest }) {
  const [failedPath, setFailedPath] = useState(null)   // per path: a recycled list cell starts fresh
  if (!path) return null
  const smallPath = small ? smallPhotoPath(path) : null
  const failed = failedPath === path
  const uri = smallPath && !failed ? photoUrl(smallPath) : photoUrl(path)
  return (
    <RemoteImage source={{ uri }} style={style} resizeMode={resizeMode} accessibilityIgnoresInvertColors
      onError={smallPath && !failed ? () => setFailedPath(path) : undefined} {...rest} />
  )
}

// A car with no photo: the dark-teal ground with a drawn glyph, on purpose (not a broken box).
export function NoPhoto({ size = 64, style }) {
  return (
    <View style={[StyleSheet.absoluteFill, { backgroundColor: SHOWROOM_TEAL, alignItems: 'center', justifyContent: 'center' }, style]}>
      <Ionicons name="car-sport-outline" size={size} color={SHOWROOM_TEAL_LIGHT} />
    </View>
  )
}
