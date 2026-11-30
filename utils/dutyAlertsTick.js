import { REGIONS } from '../constants/regions'

// Which "tap it" line on onboarding Screen 2 is true. DutyListScreen hoists the home city only
// when there is no location fix, so a fix wins over a chosen city. One full sentence per district,
// so each language gets its own suffix or case (Girne'deki, Güzelyurt'taki, в Никосии, στα Λεύκα).
export function dutyTickKey({ city, located }) {
  if (located) return 'dutyAlertsTickNear'
  return REGIONS.includes(city) ? `dutyAlertsTickCity_${city}` : 'dutyAlertsTickList'
}
