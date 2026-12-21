import { monthNames } from '../constants/months'

// "14.05" in Turkish, "14:05" elsewhere. A copy from another day carries its date, or the time alone would read as today's.
export function updatedTime(at, lang, now = new Date()) {
  const d = new Date(at)
  const two = n => String(n).padStart(2, '0')
  const clock = `${two(d.getHours())}${lang === 'Turkish' ? '.' : ':'}${two(d.getMinutes())}`
  return d.toDateString() === now.toDateString() ? clock : `${d.getDate()} ${monthNames(lang)[d.getMonth()]} ${clock}`
}
