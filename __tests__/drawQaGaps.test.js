/* eslint-env jest */
// The birth date reaches both draw surfaces, and every draw text is there in all 9 languages.
import fs from 'fs'
import path from 'path'
import { t, hasOwnTranslation, LANG_CODES } from '../constants/i18n'

const read = f => fs.readFileSync(path.join(__dirname, '..', f), 'utf8')

test('Profil hands its rows the saved birth date, and undefined until it is read', () => {
  const src = read('screens/ProfileScreen.js')
  expect(src).toMatch(/<DrawProfileRow [^\n]*\bbirthDate=\{savedForm \? savedDob : undefined\} /)
  expect(src).toMatch(/const savedDob = savedForm\?\.dobY && savedForm\?\.dobM && savedForm\?\.dobD \? `\$\{savedForm\.dobY\}-\$\{pad\(savedForm\.dobM\)\}-\$\{pad\(savedForm\.dobD\)\}` : null/)
})

test('App hands the draw screen this account’s birth date, and undefined until it is read', () => {
  expect(read('App.js')).toMatch(/<DrawScreen [^\n]*\bbirthDate=\{profile && profileUid === session\?\.user\?\.id \? profile\.date_of_birth \?\? null : undefined\} /)
  expect(read('App.js')).toMatch(/const PROFILE_COLUMNS = '[^']*\bdate_of_birth\b/)
})

const keys = [...new Set([...read('constants/i18n.js').matchAll(/^\s+(draw[A-Z]\w*)\s*:/gm)].map(m => m[1]))]
const holes = s => (String(s).match(/\{\w+\}/g) || []).sort().join()

test('every draw text exists in all 9 languages with the same placeholders', () => {
  const langs = Object.keys(LANG_CODES)
  expect(langs).toHaveLength(9)
  expect(keys.length).toBeGreaterThan(50)
  const bad = []
  // A one or two form may say the number in words, as Arabic does.
  for (const key of keys.filter(k => typeof t(k, 'English') === 'string' && t(k, 'English') !== k)) {
    for (const lang of langs) {
      if (!hasOwnTranslation(key, lang)) bad.push(`${key} ${lang} missing`)
      else if (!/_(zero|one|two)$/.test(key) && holes(t(key, lang)) !== holes(t(key, 'English'))) bad.push(`${key} ${lang} placeholders`)
    }
  }
  expect(bad).toEqual([])
})
