import fs from 'fs'
import path from 'path'
import { contrastRatio } from '../constants/theme'
import { BG_DARK } from '../components/home/redesign/OliBar'

const src = fs.readFileSync(path.join(__dirname, '../components/EateryQuiz.js'), 'utf8')
const card = src.slice(src.indexOf('export function QuizEntryCard('), src.indexOf('\n}\n', src.indexOf('export function QuizEntryCard(')))

test('the Ne yesem card is dark teal with white text a reader can see', () => {
  expect(card).toContain('tone={OLI_TEAL}')
  expect(src).toMatch(/entryTitle: \{ \.\.\.scale\.heading, color: '#fff' \}/)
  expect(src).toMatch(/entryBody: +\{ \.\.\.scale\.small, color: '#fff'/)
  expect(contrastRatio('#FFFFFF', BG_DARK)).toBeGreaterThanOrEqual(4.5)
})

test('its texts wrap and grow with the phone setting, never cut', () => {
  expect(card).toContain('eateryQuizCardTitle')
  expect(card).not.toMatch(/numberOfLines|maxFontSizeMultiplier|allowFontScaling|adjustsFontSizeToFit/)
})
