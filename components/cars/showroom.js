import { useState } from 'react'
import { View, StyleSheet } from 'react-native'
import { Ionicons } from '@expo/vector-icons'
import { supabase } from '../../lib/supabase'
import { RemoteImage } from '../ui'
import { VEHICLE_BUCKET } from '../../constants/cars'
import { photoUrl } from './VehicleCard'

// Araç Kiralama "Showroom" look (Berke, 2026-12-04): the shared bits of the rental list, firm page and request sheet.

// No theme token for this dark teal: the same two shades DuyurularBanner uses (its TEAL and TEAL_LIGHT, lines 17-18).
// #A9D8D3 on #0B4544 is 6.90:1, white 10.78:1, white at 0.86 is 8.42:1. The accent (#FF8552) is 4.48: icon only, never text.
export const SHOWROOM_TEAL = '#0B4544'
export const SHOWROOM_TEAL_LIGHT = '#A9D8D3'

// Firm-page photos (hero + cars): resized by Supabase Storage (width only, so the crop stays in the app). Set to false to
// serve the raw originals there again, one line.
export const FIRM_PAGE_TRANSFORMS = true

// Android's text-size setting at or above this (Samsung steps 1.3 / 1.5 / 1.7 / 2.0) switches side-by-side text to stacked,
// so long labels wrap instead of being cut. No cap on the font itself.
export const isLargeText = fontScale => fontScale >= 1.3

// Transform sizes (Storage image transforms are enabled on this project).
export const COVER_SIZE = { width: 720, height: 418, quality: 60 }   // list card cover
export const THUMB_SIZE = { width: 240, height: 160, quality: 60 }   // request-sheet car thumb
export const BANNER_SIZE = { width: 720, quality: 65 }              // request-sheet car banner (width only, the crop stays in the app)
export const FIRM_SIZE = { width: 1080, quality: 75 }                // firm hero + firm car photos (no server crop)

export function transformedUrl(path, size) {
  if (!path || !size) return photoUrl(path)
  return supabase.storage.from(VEHICLE_BUCKET).getPublicUrl(path, {
    transform: { ...size, ...(size.height ? { resize: 'cover' } : {}) },
  }).data.publicUrl
}

// A car photo from a transformed URL. If it fails to load it switches ONCE to the plain original (never loops).
export function CarPhoto({ path, size, style, resizeMode = 'cover', ...rest }) {
  const [failedPath, setFailedPath] = useState(null)   // per path: a recycled list cell starts fresh
  if (!path) return null
  const failed = failedPath === path
  const uri = failed ? photoUrl(path) : transformedUrl(path, size)
  return (
    <RemoteImage source={{ uri }} style={style} resizeMode={resizeMode} accessibilityIgnoresInvertColors
      onError={failed ? undefined : () => setFailedPath(path)} {...rest} />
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
