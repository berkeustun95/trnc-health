// The Android "Şimdi" label pictures (MAP_NOW), one per app language; made by scripts/gen-live-labels.mjs, whose manifest.json records the
// text baked into each. Static requires so Metro bundles them; the @2x / @3x / @4x files beside each are picked by screen density.
// A language without a picture falls back to English, the same rule as t().
import { Image } from 'react-native'

const IMAGES = {
  English: require('../assets/map/live-labels/now-english.png'),
  Turkish: require('../assets/map/live-labels/now-turkish.png'),
  Arabic:  require('../assets/map/live-labels/now-arabic.png'),
  Russian: require('../assets/map/live-labels/now-russian.png'),
  Greek:   require('../assets/map/live-labels/now-greek.png'),
  French:  require('../assets/map/live-labels/now-french.png'),
  Spanish: require('../assets/map/live-labels/now-spanish.png'),
  German:  require('../assets/map/live-labels/now-german.png'),
  Persian: require('../assets/map/live-labels/now-persian.png'),
}
export const liveLabelImage = lang => IMAGES[lang] ?? IMAGES.English
export const liveLabelWidth = lang => Image.resolveAssetSource(liveLabelImage(lang)).width   // dp, at scale 1
