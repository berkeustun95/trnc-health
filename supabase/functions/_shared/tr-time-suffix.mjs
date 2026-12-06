// The Turkish locative ("-de/-da/-te/-ta") for a clock time, chosen by how the time is SPOKEN, not by its digits:
//   20:00 "yirmi" → 20:00'de    20:30 "yirmi otuz" → 20:30'da    21:00 "yirmi bir" → 21:00'de
//   19:00 "on dokuz" → 19:00'da  13:00 "on üç" → 13:00'te         15:45 "on beş kırk beş" → 15:45'te
//   00:00 "sıfır" → 00:00'da
// The suffix follows the LAST spoken word: the minutes when they are not 00, else the hour. A word ending in a hard
// consonant (ç f h k p s ş t) takes -te/-ta, any other ending -de/-da; its last vowel decides front (e i ö ü → e) or
// back (a ı o u → a). Pure and dependency-free: the edge function and its jest test both import it.

// [last word of the number, locative suffix without the apostrophe]
const ONES = { 1: 'de', 2: 'de', 3: 'te', 4: 'te', 5: 'te', 6: 'da', 7: 'de', 8: 'de', 9: 'da' }   // bir iki üç dört beş altı yedi sekiz dokuz
const TENS = { 1: 'da', 2: 'de', 3: 'da', 4: 'ta', 5: 'de' }                                         // on yirmi otuz kırk elli
const ZERO = 'da'                                                                                   // sıfır

// The suffix of ONE number 0..59 spoken on its own: its last word decides.
function suffixOfNumber(n) {
  if (n === 0) return ZERO
  return n % 10 !== 0 ? ONES[n % 10] : TENS[n / 10]
}

// "20:00" | "20:30" → "de" | "da". Throws on anything that is not HH:MM, so a bad time never ships a wrong suffix.
export function trTimeSuffix(hhmm) {
  const m = /^([01]\d|2[0-3]):([0-5]\d)$/.exec(String(hhmm))
  if (!m) throw new Error(`trTimeSuffix: not an HH:MM time: ${hhmm}`)
  const hour = Number(m[1]), minute = Number(m[2])
  return suffixOfNumber(minute !== 0 ? minute : hour)
}

// "20:00" → "20:00'de"
export function trTimeAt(hhmm) {
  return `${hhmm}'${trTimeSuffix(hhmm)}`
}
