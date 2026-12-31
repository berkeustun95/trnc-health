// Is the sun below the horizon at this place and moment? Works from the absolute time, so the
// phone's time zone and the clock changes do not matter. Low-precision solar position (US Naval
// Observatory formula); __tests__/sunPosition.test.js holds it to MET Norway's published times.
const RAD = Math.PI / 180
const J2000_MS = Date.UTC(2000, 0, 1, 12)
const HORIZON = Math.sin(-0.833 * RAD) // refraction + the sun's radius: the usual sunrise/sunset line

export function isSunDown(latitude, longitude, when = new Date()) {
  const d = (when.getTime() - J2000_MS) / 86400000
  const g = (357.529 + 0.98560028 * d) * RAD
  const L = (280.459 + 0.98564736 * d + 1.915 * Math.sin(g) + 0.02 * Math.sin(2 * g)) * RAD
  const e = 23.439 * RAD
  const ra = Math.atan2(Math.cos(e) * Math.sin(L), Math.cos(L))
  const dec = Math.asin(Math.sin(e) * Math.sin(L))
  const hourAngle = (280.46062 + 360.98564737 * d + longitude) * RAD - ra
  const lat = latitude * RAD
  return Math.sin(lat) * Math.sin(dec) + Math.cos(lat) * Math.cos(dec) * Math.cos(hourAngle) < HORIZON
}
