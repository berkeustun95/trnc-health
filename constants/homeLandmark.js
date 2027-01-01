// The landmark photo at the top of Home (HOME_LANDMARK): the user's district, day and night.
// Baked from the originals by scripts/bake-home-landmarks.mjs; geometry and status-bar looks in utils/landmarkFrame.js.
// The place, its name and the photo rules come from constants/homeHero.js. Güzelyurt and Lefke have no
// licence-clean photo and stay plain (Berke, 2026-12-31): no entry here = no photo.
import { HOME_HERO, creditIsComplete } from './homeHero'
import { LANDMARK_LOOK } from '../utils/landmarkFrame'

const PHOTOS = {
  nicosia:   { day: require('../assets/landmark/nicosia-day.webp'),   night: require('../assets/landmark/nicosia-night.webp') },
  // A different photo from the old hero's: the Queen's Window (Berke's pick, 2026-12-31).
  kyrenia:   { day: require('../assets/landmark/kyrenia-day.webp'),   night: require('../assets/landmark/kyrenia-night.webp'),
    credit: {
      author:     'Maris Teteris',
      license:    'CC BY 3.0',
      licenseUrl: 'https://creativecommons.org/licenses/by/3.0/',
      sourceUrl:  'https://commons.wikimedia.org/wiki/File:Saint_Hilarion_Castle,_Northern_Cyprus_-_panoramio_(1).jpg',
      source:     'commons',
    } },
  famagusta: { day: require('../assets/landmark/famagusta-day.webp'), night: require('../assets/landmark/famagusta-night.webp') },
  iskele:    { day: require('../assets/landmark/iskele-day.webp'),    night: require('../assets/landmark/iskele-night.webp') },
  karpaz:    { day: require('../assets/landmark/karpaz-day.webp'),    night: require('../assets/landmark/karpaz-night.webp') },
}

// null = plain Home. A photo never shows without a complete credit, a place to open and a measured look.
export function resolveLandmark(region, night) {
  const photo = region ? PHOTOS[region] : null
  const place = photo && HOME_HERO[region]
  const look = photo && LANDMARK_LOOK[region]
  const c = photo && (photo.credit ?? place?.credit)
  if (!photo || !place?.placeId || !place.landmark || !look || !creditIsComplete(c)) return null
  return {
    source: night ? photo.night : photo.day,
    bar: night ? 'light' : look.dayBar,
    shade: night ? 0 : look.shade,
    placeId: place.placeId,
    name: place.landmark,
    credit: { credit: c.author, license: c.license, licenseUrl: c.licenseUrl, sourceUrl: c.sourceUrl, source: c.source, edited: true },
  }
}
