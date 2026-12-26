import fs from 'fs'
import path from 'path'
import { contrastRatio } from '../constants/theme'

const src = fs.readFileSync(path.join(__dirname, '../components/EateryQuiz.js'), 'utf8')
const oliBar = fs.readFileSync(path.join(__dirname, '../components/home/redesign/OliBar.js'), 'utf8')
const BG_DARK = oliBar.match(/export const BG_DARK = '(#[0-9A-F]{6})'/)[1]
const card = src.slice(src.indexOf('export function QuizEntryCard('), src.indexOf('\n}\n', src.indexOf('export function QuizEntryCard(')))

test('the Ne yesem card is dark teal with white text a reader can see', () => {
  expect(src).toContain("import { BG_DARK as OLI_TEAL } from './home/redesign/OliBar'")
  expect(card).toContain('tone={OLI_TEAL}')
  expect(src).toMatch(/entryTitle: \{ \.\.\.scale\.heading, color: '#fff' \}/)
  expect(src).toMatch(/entryBody: +\{ \.\.\.scale\.small, color: '#fff'/)
  expect(contrastRatio('#FFFFFF', BG_DARK)).toBeGreaterThanOrEqual(4.5)
})

test('its texts wrap and grow with the phone setting, never cut', () => {
  expect(card).toContain('eateryQuizCardTitle')
  expect(card).not.toMatch(/numberOfLines|maxFontSizeMultiplier|allowFontScaling|adjustsFontSizeToFit/)
})
