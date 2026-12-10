import { assert, assertEquals, assertNotEquals } from 'https://deno.land/std@0.177.0/testing/asserts.ts'
import {
  combinedReminderMessage, combinedResultMessage, LANGS, langOf, reminderMessage, resultMessage, teamName,
  type Lang, type MsgFixture,
} from './messages.ts'

const f: MsgFixture = {
  home_team_tr: 'Çetinkaya', home_team_en: 'Cetinkaya SK', away_team_tr: 'Yenicami Ağdelen', away_team_en: null,
  home_score: '2', away_score: '1',
}

Deno.test('Turkish: informal, "Maç sonucu" and KTFF, the time suffix follows the spoken time', () => {
  assertEquals(resultMessage('Turkish', f), { title: 'Maç sonucu (KTFF)', body: 'Çetinkaya 2–1 Yenicami Ağdelen' })
  assertEquals(reminderMessage('Turkish', f, '15:00').body, "Çetinkaya – Yenicami Ağdelen, 15:00'te başlıyor.")
  assertEquals(reminderMessage('Turkish', f, '20:30').body, "Çetinkaya – Yenicami Ağdelen, 20:30'da başlıyor.")
  assertEquals(reminderMessage('Turkish', f, '15:00').title, 'Maça yaklaşık 1 saat var')
  assertEquals(reminderMessage('Turkish', f, '16:00', true), { title: 'Maç saati değişti', body: 'Çetinkaya – Yenicami Ağdelen, yeni saat 16:00.' })
  assertEquals(combinedResultMessage('Turkish', 3, f), { title: '3 maçın sonucu (KTFF)', body: 'Çetinkaya 2–1 Yenicami Ağdelen ve 2 maç daha' })
  assertEquals(combinedReminderMessage('Turkish', 4, f, '15:00'), { title: '4 maç yaklaşıyor', body: "İlki: Çetinkaya – Yenicami Ağdelen, 15:00'te başlıyor." })
})

Deno.test('team names: Turkish uses *_tr, every other language *_en, each falling back to the other', () => {
  assertEquals(teamName('Turkish', 'Çetinkaya', 'Cetinkaya SK'), 'Çetinkaya')
  assertEquals(teamName('English', 'Çetinkaya', 'Cetinkaya SK'), 'Cetinkaya SK')
  assertEquals(teamName('German', 'Yenicami Ağdelen', null), 'Yenicami Ağdelen')
  assertEquals(teamName('Turkish', null, 'Only English'), 'Only English')
  assertEquals(teamName('English', '  ', '  '), '—')
  assertEquals(resultMessage('English', f).body, 'Cetinkaya SK 2–1 Yenicami Ağdelen')
})

Deno.test('unknown or empty language is English; the nine are the app languages by full English name', () => {
  assertEquals([...LANGS], ['English', 'Turkish', 'Arabic', 'Russian', 'Greek', 'French', 'Spanish', 'German', 'Persian'])
  assertEquals(langOf(null), 'English')
  assertEquals(langOf('tr'), 'English')   // an ISO code matches nothing, by design
  assertEquals(resultMessage('tr', f), resultMessage('English', f))
})

// Per language: what never appears (live / goal / half-time), each with a sample the pattern must catch. Short words match as a whole word
// ((?<!\p{L}) / (?!\p{L}) because \b does not know non-Latin letters), so "tor" does not hit "history" and "گل" does not hit a longer Persian word.
const W = (src: string) => new RegExp(`(?<!\\p{L})(?:${src})(?!\\p{L})`, 'iu')
const BANNED: Record<Lang, Array<[RegExp, string]>> = {
  English: [[W('live'), 'Live score'], [W('goals?'), 'Goal for AAA'], [/half[- ]?time/i, 'Half-time 1-0']],
  Turkish: [[/(?<!\p{L})canl[ıi]/iu, 'Canlı skor'], [/(?<!\p{L})gol/iu, 'gol! / golü'], [/(?<!\p{L})devre/iu, 'devre arası']],
  Arabic: [[/مباشر/, 'بث مباشر'], [/هدف/, 'هدف'], [/شوط/, 'الشوط الأول']],
  Russian: [[/прям(?:ой|ом)/i, 'в прямом эфире'], [W('гол(?:ы|ов|а)?'), 'гол!'], [/тайм/i, 'первый тайм']],
  Greek: [[/ζωντανά/, 'ζωντανά'], [/τέρμα/, 'τέρμα'], [/γκολ/, 'γκολ'], [/ημίχρονο/, 'ημίχρονο']],
  French: [[W('direct'), 'en direct'], [/mi-temps/i, 'à la mi-temps'], [W('buts?'), 'un but']],
  Spanish: [[/en vivo/i, 'en vivo'], [W('directo'), 'en directo'], [W('descanso'), 'el descanso'], [/medio tiempo/i, 'medio tiempo'], [/primer tiempo/i, 'primer tiempo'], [W('gol(?:es)?'), 'gol de AAA']],
  German: [[W('tore?'), 'ein Tor'], [W('live'), 'live dabei'], [/halbzeit/i, 'Halbzeit']],
  Persian: [[/زنده/, 'پخش زنده'], [W('گل'), 'گل زد'], [/نیمه/, 'نیمه اول']],
}

Deno.test('all nine languages: every message has a title and a body, carries both teams, names KTFF on results, and never says live / goal / half-time', () => {
  const plain: MsgFixture = { home_team_tr: 'AAA', home_team_en: 'AAA', away_team_tr: 'BBB', away_team_en: 'BBB', home_score: '3', away_score: '0' }
  for (const L of LANGS) {
    const all = [
      reminderMessage(L, plain, '15:00'), reminderMessage(L, plain, '16:30', true), resultMessage(L, plain),
      combinedReminderMessage(L, 3, plain, '15:00'), combinedResultMessage(L, 3, plain),
    ]
    for (const m of all) {
      assert(m.title.trim().length > 3 && m.body.trim().length > 3, `${L}: empty text`)
      assert(m.body.includes('AAA') && m.body.includes('BBB'), `${L}: teams missing in "${m.body}"`)
      const low = `${m.title} ${m.body}`
      for (const [re] of BANNED[L]) assert(!re.test(low), `${L}: banned pattern ${re} in "${m.title} / ${m.body}"`)
    }
    for (const m of [resultMessage(L, plain), combinedResultMessage(L, 3, plain)]) assert(m.title.includes('KTFF'), `${L}: result title lacks KTFF`)
    assert(resultMessage(L, plain).body.includes('3') && resultMessage(L, plain).body.includes('0'), `${L}: score missing`)
    assert(reminderMessage(L, plain, '15:00').body.includes('15:00'), `${L}: time missing`)
    assert(combinedResultMessage(L, 5, plain).title.includes('5') && combinedResultMessage(L, 5, plain).body.includes('4'), `${L}: counts missing`)
    assertNotEquals(reminderMessage(L, plain, '15:00').title, reminderMessage(L, plain, '15:00', true).title)
  }
})

Deno.test('Arabic and Persian scores are wrapped so the digits stay left-to-right', () => {
  assert(resultMessage('Arabic', f).body.includes('\u200E2–1\u200E'))
  assert(resultMessage('Persian', f).body.includes('\u200E2–1\u200E'))
  assert(!resultMessage('English', f).body.includes('\u200E'))
})

Deno.test('red check of the checker: in every language each banned pattern fires on its sample', () => {
  for (const L of LANGS) {
    assert(BANNED[L].length > 0, `${L}: no banned patterns`)
    for (const [re, sample] of BANNED[L]) assert(re.test(sample), `${L}: ${re} did not fire on "${sample}"`)
  }
  assert(!W('tore?').test('Storen Autorennen'), 'a whole-word pattern must not hit inside a word')
  assert(!W('گل').test('گلدان'), 'the Persian word گل must not hit a longer word')
})

Deno.test('Arabic combined titles: 3-10 take the plural, 11 and more the singular noun', () => {
  const plain: MsgFixture = { home_team_tr: 'AAA', home_team_en: 'AAA', away_team_tr: 'BBB', away_team_en: 'BBB', home_score: '3', away_score: '0' }
  assertEquals(combinedReminderMessage('Arabic', 3, plain, '15:00').title, '3 مباريات تقترب')
  assertEquals(combinedReminderMessage('Arabic', 11, plain, '15:00').title, '11 مباراة تقترب')
  assertEquals(combinedResultMessage('Arabic', 10, plain).title, 'نتائج 10 مباريات (KTFF)')
  assertEquals(combinedResultMessage('Arabic', 12, plain).title, 'نتائج 12 مباراة (KTFF)')
})

Deno.test('Greek reminder title and the French non-breaking space', () => {
  assertEquals(reminderMessage('Greek', f, '15:00').title, 'Ο αγώνας ξεκινά σε περίπου μία ώρα')
  assert(combinedReminderMessage('French', 3, f, '15:00').body.startsWith('Premier\u00A0: '))
})
