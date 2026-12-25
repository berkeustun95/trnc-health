import createIconSet from '@expo/vector-icons/createIconSet'
import { Ionicons } from '@expo/vector-icons'
import glyphs from '../../constants/moduleIconGlyphs.json'

// ADA's own module icons. The drawings are assets/icons/modules/*.svg; the font and the map are
// generated from them (scripts/build-module-icons.py), so never edit either by hand.
const AdaModules = createIconSet(glyphs, 'AdaModules', require('../../assets/fonts/AdaModules.ttf'))

// A module ADA has not drawn keeps its Ionicon. `bold` = the thicker drawing (<id>-bold.svg), where there is one.
export default function ModuleIcon({ mod, size = 24, color, bold }) {
  const name = bold && Object.hasOwn(glyphs, `${mod.id}-bold`) ? `${mod.id}-bold` : mod.id
  return Object.hasOwn(glyphs, name)
    ? <AdaModules name={name} size={size} color={color} />
    : <Ionicons name={mod.icon} size={size} color={color} />
}
