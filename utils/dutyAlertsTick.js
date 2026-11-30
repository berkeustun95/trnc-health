// Which "tap it" line on onboarding Screen 2 is true. DutyListScreen hoists the home city only
// when there is no location fix, so a fix wins over a chosen city.
export function dutyTickKey({ city, located }) {
  if (located) return 'dutyAlertsTickNear'
  return city ? 'dutyAlertsTickCity' : 'dutyAlertsTickList'
}
