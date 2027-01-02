import { isSunDown } from '../utils/sunPosition'
import { isNightNow } from '../constants/weatherPhotos'

// Lefkoşa sunrise / sunset in UTC, read from api.met.no sunrise/3.0 (35.19, 33.38) on 2026-12-31.
// 27-31 March and 30-31 October sit around the clock changes.
const MET = [
  ['2027-01-01', '04:54', '14:44'], ['2027-02-15', '04:33', '15:28'], ['2027-03-27', '03:40', '16:03'],
  ['2027-03-31', '03:35', '16:06'], ['2027-05-15', '02:42', '16:43'], ['2027-06-21', '02:32', '17:04'],
  ['2027-08-15', '03:05', '16:35'], ['2027-09-22', '03:34', '15:43'], ['2027-10-30', '04:05', '14:54'],
  ['2027-10-31', '04:06', '14:53'], ['2027-12-21', '04:50', '14:37'],
]
const at = (day, time, minutes) => new Date(Date.parse(`${day}T${time}:00Z`) + minutes * 60000)

test.each(MET)('%s switches within 3 minutes of the real sunrise and sunset', (day, rise, set) => {
  const down = (time, minutes) => isSunDown(35.19, 33.38, at(day, time, minutes))
  expect([down(rise, -3), down(rise, 3), down(set, -3), down(set, 3)]).toEqual([true, false, false, true])
})

test('night follows the place the weather is for, and Lefkoşa without one', () => {
  const now = new Date('2027-06-21T17:30:00Z')
  expect(isNightNow({ point: { latitude: 35.2, longitude: 33.4 } }, now)).toBe(true)
  expect(isNightNow({ point: { latitude: 51.5, longitude: -0.1 } }, now)).toBe(false)
  expect(isNightNow(null, now)).toBe(true)
})
