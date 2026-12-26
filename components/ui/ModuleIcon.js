import { useState } from 'react'
import { Image } from 'react-native'
import { Ionicons } from '@expo/vector-icons'
import images from '../../constants/moduleIconImages'

// Pictures that failed to load since the app opened: later tiles go straight to the Ionicon.
const failed = new Set()

// ADA's own module icons, one picture each. The drawings are assets/icons/modules/*.svg; the pictures and the map are
// generated from them (scripts/build-module-icons.mjs), so never edit either by hand.
// A module ADA has not drawn, or a picture that does not load, shows its Ionicon.
// `bold` = the thicker drawing (<id>-bold.svg) on Home's two big cards; its fallback is the solid Ionicon they had, 15pt for 18.
export default function ModuleIcon({ mod, size = 24, color, bold }) {
  const [, redraw] = useState(0)
  const name = bold && Object.hasOwn(images, `${mod.id}-bold`) ? `${mod.id}-bold` : mod.id
  if (!Object.hasOwn(images, name) || failed.has(name)) {
    return bold
      ? <Ionicons name={mod.icon.replace('-outline', '')} size={Math.round(size * 15 / 18)} color={color} />
      : <Ionicons name={mod.icon} size={size} color={color} />
  }
  return (
    <Image source={images[name]} style={{ width: size, height: size }} tintColor={color} fadeDuration={0}
      onError={() => { failed.add(name); redraw(n => n + 1) }} />
  )
}
