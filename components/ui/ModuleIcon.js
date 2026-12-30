import { useEffect, useState } from 'react'
import { Image } from 'react-native'
import { Ionicons } from '@expo/vector-icons'
import images from '../../constants/moduleIconImages'
import { pictureIntact } from '../../utils/pictureIntact'

// Pictures that failed to load since the app opened: later tiles go straight to the Ionicon.
const failed = new Set()
const checks = {}
const check = name => (checks[name] ??= pictureIntact(images[name]))

// ADA's own module icons, one picture each. The drawings are assets/icons/modules/*.svg; the pictures and the map are
// generated from them (scripts/build-module-icons.mjs), so never edit either by hand.
// A module ADA has not drawn, or a picture that is missing or damaged, shows its Ionicon.
// `bold` = the thicker drawing (<id>-bold.svg) on Home's two big cards; its fallback is the solid Ionicon they had, 15pt for 18.
// Above 32pt it takes the larger picture (<id>-big) when there is one.
export default function ModuleIcon({ mod, size = 24, color, bold }) {
  const [, redraw] = useState(0)
  const variant = bold ? `${mod.id}-bold` : size > 32 ? `${mod.id}-big` : mod.id
  const name = Object.hasOwn(images, variant) ? variant : mod.id
  const drawn = Object.hasOwn(images, name)
  const drop = () => { failed.add(name); redraw(n => n + 1) }
  useEffect(() => {
    if (!drawn || failed.has(name)) return
    let alive = true
    check(name).then(ok => {
      if (ok) return
      failed.add(name)
      if (alive) redraw(n => n + 1)
    })
    return () => { alive = false }
  }, [name])
  if (!drawn || failed.has(name)) {
    return bold
      ? <Ionicons name={mod.icon.replace('-outline', '')} size={Math.round(size * 15 / 18)} color={color} />
      : <Ionicons name={mod.icon} size={size} color={color} />
  }
  return (
    <Image source={images[name]} style={{ width: size, height: size }} tintColor={color} fadeDuration={0}
      onError={drop} />
  )
}
